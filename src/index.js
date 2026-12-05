export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/submit') {
      if (request.method !== 'POST') {
        return Response.json({ ok: false, error: 'Method not allowed' }, { status: 405 });
      }
      return handleFormSubmit(request, env);
    }

    return env.ASSETS.fetch(request);
  },
};

async function handleFormSubmit(request, env) {
  let data;
  try {
    data = await request.json();
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
  }

  // Honeypot check: silently succeed for bots without sending email
  if (data.website && String(data.website).trim() !== '') {
    return Response.json({ ok: true }, { status: 200 });
  }

  const name = (data.name || '').trim();
  const email = (data.email || '').trim();
  const company = (data.company || '').trim();
  const message = (data.message || '').trim();

  if (!name || !email || !message || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ ok: false, error: 'Missing or invalid required fields.' }, { status: 400 });
  }

  if (!env.RESEND_API_KEY) {
    console.error(JSON.stringify({ event: 'submit_error', reason: 'missing_resend_api_key' }));
    return Response.json({ ok: false, error: 'Server email configuration missing.' }, { status: 500 });
  }

  const fromAddress = env.CONTACT_FROM_EMAIL || 'JTCoop <hello@jtcoop.com>';
  const toAddress = env.CONTACT_TO_EMAIL || 'hello@jtcoop.com';
  const replyAddress = env.CONTACT_REPLY_TO_EMAIL || 'hello@jtcoop.com';

  // 1. Send internal notification to site owner
  const notifyRes = await sendResendEmail(env.RESEND_API_KEY, {
    from: fromAddress,
    to: [toAddress],
    reply_to: email,
    subject: `New Inquiry from ${name}${company ? ` (${company})` : ''}`,
    text: [
      `Name: ${name}`,
      `Email: ${email}`,
      company ? `Company: ${company}` : null,
      '',
      'Message:',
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

  // 2. Send confirmation auto-reply to the submitter (best-effort)
  const safeName = escapeHtml(name);
  const autoReplyRes = await sendResendEmail(env.RESEND_API_KEY, {
    from: fromAddress,
    to: [email],
    reply_to: replyAddress,
    subject: 'We received your inquiry — JTCoop',
    text: [
      `Hi ${name},`,
      '',
      'Thank you for reaching out to JTCoop. We have received your inquiry and will review it and follow up with you shortly.',
      '',
      'Best regards,',
      'JTCoop',
      'https://jtcoop.com',
    ].join('\n'),
    html: [
      `<p>Hi ${safeName},</p>`,
      '<p>Thank you for reaching out to JTCoop. We have received your inquiry and will review it and follow up with you shortly.</p>',
      '<p>Best regards,<br>JTCoop<br><a href="https://jtcoop.com">jtcoop.com</a></p>',
    ].join('\n'),
  });

  if (!autoReplyRes.ok) {
    const replyErrText = await autoReplyRes.text();
    console.warn(JSON.stringify({ event: 'resend_autoreply_error', status: autoReplyRes.status, detail: replyErrText }));
  }

  console.log(JSON.stringify({ event: 'submit_success', hasCompany: Boolean(company), autoReplySent: autoReplyRes.ok }));
  return Response.json({ ok: true }, { status: 200 });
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
