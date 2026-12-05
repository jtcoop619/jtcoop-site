export async function onRequestPost(context) {
  const { request, env } = context;

  const jsonHeaders = { 'Content-Type': 'application/json' };

  let data;
  try {
    data = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid JSON payload' }), {
      status: 400,
      headers: jsonHeaders,
    });
  }

  // Honeypot check: silently succeed for bots without sending email
  if (data.website && String(data.website).trim() !== '') {
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: jsonHeaders,
    });
  }

  const name = (data.name || '').trim();
  const email = (data.email || '').trim();
  const company = (data.company || '').trim();
  const message = (data.message || '').trim();

  if (!name || !email || !message || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return new Response(JSON.stringify({ ok: false, error: 'Missing or invalid required fields.' }), {
      status: 400,
      headers: jsonHeaders,
    });
  }

  if (!env.RESEND_API_KEY) {
    return new Response(JSON.stringify({ ok: false, error: 'Server email configuration missing.' }), {
      status: 500,
      headers: jsonHeaders,
    });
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
    return new Response(JSON.stringify({ ok: false, error: 'Failed to deliver notification.', detail: errText }), {
      status: 502,
      headers: jsonHeaders,
    });
  }

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: jsonHeaders,
  });
}
