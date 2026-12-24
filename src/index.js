const ALLOWED_ORIGINS = new Set([
  'https://jtcoop.com',
  'https://www.jtcoop.com',
]);

const MAX_BODY_BYTES = 8 * 1024; // 8 KB
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REQUESTS_PER_IP = 5;
const MAX_URLS_IN_MESSAGE = 2;

// Best-effort per-isolate sliding window maps (pair with a Cloudflare WAF Rate Limiting rule for global enforcement)
const ipRequestLog = new Map();
const autoReplyLog = new Map();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/submit') {
      if (request.method !== 'POST') {
        return Response.json({ ok: false, error: 'Method not allowed' }, { status: 405 });
      }
      return handleFormSubmit(request, env, url);
    }

    return env.ASSETS.fetch(request);
  },
};

function isAllowedOrigin(origin, requestUrl) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (origin === requestUrl.origin) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  return false;
}

function checkRateLimit(map, key, maxRequests, windowMs, now) {
  const timestamps = (map.get(key) || []).filter((ts) => now - ts < windowMs);
  if (timestamps.length >= maxRequests) {
    map.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  map.set(key, timestamps);

  // Prevent unbounded map growth on long-lived isolates
  if (map.size > 1000) {
    for (const [k, list] of map.entries()) {
      const fresh = list.filter((ts) => now - ts < windowMs);
      if (fresh.length === 0) map.delete(k);
      else map.set(k, fresh);
    }
  }
  return true;
}

function stripHeaderNewlines(str) {
  return str.replace(/[\r\n]+/g, ' ').trim();
}

function countUrls(text) {
  const matches = text.match(/(?:https?:\/\/|www\.)\S+/gi);
  return matches ? matches.length : 0;
}

async function handleFormSubmit(request, env, requestUrl) {
  const now = Date.now();

  // 1. Strict Origin check (blocks direct cross-origin POST abuse while allowing same-origin browser & AI-agent form submits)
  const origin = request.headers.get('Origin') || '';
  if (!isAllowedOrigin(origin, requestUrl)) {
    console.warn(JSON.stringify({ event: 'submit_blocked', reason: 'invalid_origin', origin }));
    return Response.json({ ok: false, error: 'Forbidden origin.' }, { status: 403 });
  }

  // 2. Per-IP burst rate limiting
  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (!checkRateLimit(ipRequestLog, clientIp, MAX_REQUESTS_PER_IP, RATE_LIMIT_WINDOW_MS, now)) {
    console.warn(JSON.stringify({ event: 'submit_blocked', reason: 'rate_limited' }));
    return Response.json(
      { ok: false, error: 'Too many requests. Please wait a few minutes and try again.' },
      { status: 429, headers: { 'Retry-After': '600' } }
    );
  }

  // 3. Payload size cap (before JSON parsing)
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader && Number(contentLengthHeader) > MAX_BODY_BYTES) {
    return Response.json({ ok: false, error: 'Payload too large.' }, { status: 413 });
  }

  let rawBody;
  try {
    rawBody = await request.text();
  } catch {
    return Response.json({ ok: false, error: 'Unable to read request body.' }, { status: 400 });
  }

  if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
    return Response.json({ ok: false, error: 'Payload too large.' }, { status: 413 });
  }

  let data;
  try {
    data = JSON.parse(rawBody);
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON payload.' }, { status: 400 });
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return Response.json({ ok: false, error: 'Invalid payload format.' }, { status: 400 });
  }

  // 4. Honeypot check: silently succeed for bots without sending email
  if (data.website && String(data.website).trim() !== '') {
    console.info(JSON.stringify({ event: 'spam_dropped', reason: 'honeypot' }));
    return Response.json({ ok: true }, { status: 200 });
  }

  const name = stripHeaderNewlines(String(data.name || ''));
  const company = stripHeaderNewlines(String(data.company || ''));
  const tradeSpecialty = stripHeaderNewlines(String(data.trade_specialty || ''));
  const domainUrl = stripHeaderNewlines(String(data.domain_url || ''));
  const contactInfo = stripHeaderNewlines(String(data.contact_info || data.email || ''));
  const message = String(data.project_details || data.message || '').trim();

  // 5. Required fields & length caps
  if (!name || !contactInfo || !message) {
    return Response.json({ ok: false, error: 'Missing required fields.' }, { status: 400 });
  }

  if (
    name.length > 120 ||
    company.length > 160 ||
    tradeSpecialty.length > 60 ||
    domainUrl.length > 250 ||
    contactInfo.length > 160 ||
    message.length > 4000
  ) {
    return Response.json({ ok: false, error: 'One or more fields exceed the maximum allowed length.' }, { status: 400 });
  }

  // 6. Link-spam heuristic: silently drop messages stuffed with multiple URLs
  if (countUrls(message) > MAX_URLS_IN_MESSAGE) {
    console.info(JSON.stringify({ event: 'spam_dropped', reason: 'excessive_links' }));
    return Response.json({ ok: true }, { status: 200 });
  }

  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactInfo);

  if (!env.RESEND_API_KEY) {
    console.error(JSON.stringify({ event: 'submit_error', reason: 'missing_resend_api_key' }));
    return Response.json({ ok: false, error: 'Server email configuration missing.' }, { status: 500 });
  }

  const fromAddress = env.CONTACT_FROM_EMAIL || 'JTCOOP <hello@jtcoop.com>';
  const toAddress = env.CONTACT_TO_EMAIL || 'hello@jtcoop.com';
  const replyAddress = env.CONTACT_REPLY_TO_EMAIL || 'hello@jtcoop.com';

  // 7. Send internal notification to site owner
  const notifyPayload = {
    from: fromAddress,
    to: [toAddress],
    subject: `New Inquiry from ${name}${company ? ` (${company})` : ''}`,
    text: [
      `Name: ${name}`,
      company ? `Company: ${company}` : null,
      tradeSpecialty ? `Trade / Specialty: ${tradeSpecialty}` : null,
      domainUrl ? `Existing Domain URL: ${domainUrl}` : null,
      `Phone or Email: ${contactInfo}`,
      '',
      'Project / Question Details:',
      message,
    ]
      .filter((line) => line !== null)
      .join('\n'),
  };

  if (isEmail) {
    notifyPayload.reply_to = contactInfo;
  }

  const notifyRes = await sendResendEmail(env.RESEND_API_KEY, notifyPayload);

  if (!notifyRes.ok) {
    const errText = await notifyRes.text();
    console.error(JSON.stringify({ event: 'resend_notify_error', status: notifyRes.status, detail: errText }));
    return Response.json({ ok: false, error: 'Failed to deliver notification.' }, { status: 502 });
  }

  // 8. Send confirmation auto-reply when submitter provided an email, guarded against email-bombing
  let autoReplySent = false;
  const autoReplyEnabled = String(env.DISABLE_AUTO_REPLY || '').toLowerCase() !== 'true';
  if (isEmail && autoReplyEnabled) {
    const normalizedEmail = contactInfo.toLowerCase();
    const canAutoReply = checkRateLimit(autoReplyLog, normalizedEmail, 1, RATE_LIMIT_WINDOW_MS, now);

    if (canAutoReply) {
      const safeName = escapeHtml(name);
      const autoReplyRes = await sendResendEmail(env.RESEND_API_KEY, {
        from: fromAddress,
        to: [contactInfo],
        reply_to: replyAddress,
        subject: 'We received your inquiry — JTCOOP.com',
        text: [
          `Hi ${name},`,
          '',
          'Thank you for reaching out to JTCOOP.com. We have received your inquiry and will review it and follow up with you shortly.',
          '',
          'Best regards,',
          'JTCOOP.com',
          'https://jtcoop.com',
        ].join('\n'),
        html: [
          `<p>Hi ${safeName},</p>`,
          '<p>Thank you for reaching out to JTCOOP.com. We have received your inquiry and will review it and follow up with you shortly.</p>',
          '<p>Best regards,<br>JTCOOP.com<br><a href="https://jtcoop.com">jtcoop.com</a></p>',
        ].join('\n'),
      });

      autoReplySent = autoReplyRes.ok;
      if (!autoReplyRes.ok) {
        const replyErrText = await autoReplyRes.text();
        console.warn(JSON.stringify({ event: 'resend_autoreply_error', status: autoReplyRes.status, detail: replyErrText }));
      }
    } else {
      console.info(JSON.stringify({ event: 'autoreply_throttled' }));
    }
  }

  console.log(JSON.stringify({ event: 'submit_success', hasCompany: Boolean(company), hasTrade: Boolean(tradeSpecialty), autoReplySent }));
  return Response.json({ ok: true, autoReplySent }, { status: 200 });
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sendResendEmail(apiKey, payload) {
  return fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
}
