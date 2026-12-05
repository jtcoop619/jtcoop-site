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

  const fromAddress = env.CONTACT_FROM_EMAIL || 'JTCoop Alerts <alerts@jtcoop.com>';
  const toAddress = env.CONTACT_TO_EMAIL || 'hello@jtcoop.com';

  const resendRes = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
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
    }),
  });

  if (!resendRes.ok) {
    const errText = await resendRes.text();
    console.error(JSON.stringify({ event: 'resend_error', status: resendRes.status, detail: errText }));
    return Response.json({ ok: false, error: 'Failed to deliver notification.' }, { status: 502 });
  }

  console.log(JSON.stringify({ event: 'submit_success', hasCompany: Boolean(company) }));
  return Response.json({ ok: true }, { status: 200 });
}
