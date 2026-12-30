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

const CANONICAL_HOST = 'jtcoop.com';
const REDIRECT_HOSTS = new Set(['www.jtcoop.com']);

function getCanonicalRedirectUrl(url) {
  let needsRedirect = false;
  const target = new URL(url.toString());

  // 1. Consolidate www.jtcoop.com -> https://jtcoop.com
  if (REDIRECT_HOSTS.has(target.hostname.toLowerCase())) {
    target.protocol = 'https:';
    target.hostname = CANONICAL_HOST;
    needsRedirect = true;
  }

  // 2. Standardize clean URLs (no /index.html, no .html extension, no trailing slash on subpages)
  let pathname = target.pathname;
  if (pathname === '/index.html' || pathname === '/index') {
    pathname = '/';
    needsRedirect = true;
  } else if (pathname.endsWith('.html')) {
    pathname = pathname.slice(0, -5) || '/';
    needsRedirect = true;
  }

  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.replace(/\/+$/, '') || '/';
    needsRedirect = true;
  }

  if (!needsRedirect) return null;
  target.pathname = pathname;
  return target.toString();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/submit') {
      if (request.method !== 'POST') {
        return Response.json({ ok: false, error: 'Method not allowed' }, { status: 405 });
      }
      return handleFormSubmit(request, env, url);
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      const redirectTo = getCanonicalRedirectUrl(url);
      if (redirectTo) {
        return Response.redirect(redirectTo, 301);
      }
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

  // 1. Strict Origin check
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
  const email = stripHeaderNewlines(String(data.email || data.contact_info || ''));
  const rawPhone = stripHeaderNewlines(String(data.phone || ''));
  let phone = rawPhone;
  if (rawPhone) {
    const phoneDigits = rawPhone.replace(/\D/g, '');
    if (phoneDigits.length < 10 || phoneDigits.length > 15) {
      return Response.json({ ok: false, error: 'Please enter a valid 10-digit phone number, or leave it blank.' }, { status: 400 });
    }
    if (!rawPhone.startsWith('+')) {
      const normalizedDigits = phoneDigits.length === 11 && phoneDigits.startsWith('1') ? phoneDigits.slice(1) : phoneDigits;
      if (normalizedDigits.length === 10) {
        phone = `(${normalizedDigits.slice(0, 3)}) ${normalizedDigits.slice(3, 6)}-${normalizedDigits.slice(6)}`;
      }
    }
  }
  const message = String(data.project_details || data.message || '').trim();

  // 5. Required fields, email format, & length caps
  if (!name || !email || !message || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ ok: false, error: 'Please provide your name, a valid email address, and project details.' }, { status: 400 });
  }

  if (
    name.length > 120 ||
    company.length > 160 ||
    tradeSpecialty.length > 60 ||
    domainUrl.length > 250 ||
    email.length > 160 ||
    phone.length > 40 ||
    message.length > 4000
  ) {
    return Response.json({ ok: false, error: 'One or more fields exceed the maximum allowed length.' }, { status: 400 });
  }

  // 6. Link-spam heuristic: silently drop messages stuffed with multiple URLs
  if (countUrls(message) > MAX_URLS_IN_MESSAGE) {
    console.info(JSON.stringify({ event: 'spam_dropped', reason: 'excessive_links' }));
    return Response.json({ ok: true }, { status: 200 });
  }

  if (!env.RESEND_API_KEY) {
    console.error(JSON.stringify({ event: 'submit_error', reason: 'missing_resend_api_key' }));
    return Response.json({ ok: false, error: 'Server email configuration missing.' }, { status: 500 });
  }

  const fromAddress = env.CONTACT_FROM_EMAIL || 'JTCOOP <hello@jtcoop.com>';
  const toAddress = env.CONTACT_TO_EMAIL || 'hello@jtcoop.com';
  const replyAddress = env.CONTACT_REPLY_TO_EMAIL || 'hello@jtcoop.com';

  // 7. Send internal notification to site owner
  const notifyRes = await sendResendEmail(env.RESEND_API_KEY, {
    from: fromAddress,
    to: [toAddress],
    reply_to: email,
    subject: `New Inquiry from ${name}${company ? ` (${company})` : ''}`,
    text: [
      `Name: ${name}`,
      company ? `Company: ${company}` : null,
      tradeSpecialty ? `Trade / Specialty: ${tradeSpecialty}` : null,
      domainUrl ? `Existing Domain URL: ${domainUrl}` : null,
      `Email: ${email}`,
      phone ? `Phone: ${phone}` : null,
      '',
      'Project / Question Details:',
      message,
    ]
      .filter((line) => line !== null)
      .join('\n'),
  });

  if (!notifyRes.ok) {
    const errText = await notifyRes.text();
    console.error(JSON.stringify({ event: 'resend_notify_error', status: notifyRes.status, detail: errText }));
    return Response.json({ ok: false, error: 'Failed to deliver notification.' }, { status: 502 });
  }

  // 8. Send confirmation auto-reply to submitter letting them know their message was received
  let autoReplySent = false;
  const autoReplyEnabled = String(env.DISABLE_AUTO_REPLY || '').toLowerCase() !== 'true';
  if (autoReplyEnabled) {
    const normalizedEmail = email.toLowerCase();
    const canAutoReply = checkRateLimit(autoReplyLog, normalizedEmail, 1, RATE_LIMIT_WINDOW_MS, now);

    if (canAutoReply) {
      const safeName = escapeHtml(name);
      const safeCompany = company ? escapeHtml(company) : '';
      const companyLineText = company ? ` regarding ${company}` : '';
      const companyLineHtml = safeCompany ? ` regarding <strong>${safeCompany}</strong>` : '';

      const autoReplyRes = await sendResendEmail(env.RESEND_API_KEY, {
        from: fromAddress,
        to: [email],
        reply_to: replyAddress,
        headers: {
          'Auto-Submitted': 'auto-replied',
          'X-Auto-Response-Suppress': 'OOF, AutoReply',
        },
        subject: 'Message Received — JTCOOP.com',
        text: [
          `Hi ${name},`,
          '',
          `This is a quick note to let you know your message${companyLineText} was received by JTCOOP.com.`,
          'I will review your details and follow up with you shortly.',
          '',
          'Best regards,',
          'Jason Theodore Cooper',
          'JTCOOP.com',
          'https://jtcoop.com',
        ].join('\n'),
        html: [
          '<!DOCTYPE html>',
          '<html lang="en">',
          '<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>',
          '<body style="margin:0;padding:24px;background-color:#F6F4EF;color:#161A1F;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;font-size:15px;line-height:1.6;">',
          '<div style="max-width:560px;margin:0 auto;background-color:#FFFFFF;border:1px solid #DED9CF;padding:28px;">',
          `<p style="margin:0 0 16px;">Hi ${safeName},</p>`,
          `<p style="margin:0 0 16px;">This is a quick note to let you know your message${companyLineHtml} was received by <strong>JTCOOP.com</strong>. I will review your details and follow up with you shortly.</p>`,
          '<p style="margin:0;color:#3F4852;">Best regards,<br><strong style="color:#161A1F;">Jason Theodore Cooper</strong><br><a href="https://jtcoop.com" style="color:#8F3E0B;text-decoration:underline;">JTCOOP.com</a></p>',
          '</div>',
          '</body>',
          '</html>',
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

  console.log(JSON.stringify({ event: 'submit_success', hasCompany: Boolean(company), hasPhone: Boolean(phone), hasTrade: Boolean(tradeSpecialty), autoReplySent }));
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
