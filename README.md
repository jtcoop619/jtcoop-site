# jtcoop.com

Static landing page and accessible intake form hosted on **Cloudflare Workers + Static Assets**, sending notifications via **Resend**.

## Structure

- `wrangler.jsonc` — Cloudflare Worker & Static Assets configuration
- `src/index.js` — Worker entrypoint handling `POST /api/submit` and serving static assets via `env.ASSETS`
- `public/index.html` — Main landing page with WCAG 2.1 AA form validation (`aria-invalid`, `aria-describedby`, honeypot)
- `public/privacy.html`, `public/terms.html`, `public/accessibility.html` — Legal & accessibility compliance pages

## Deploy to Cloudflare Workers

1. Push this repository to GitHub (`main` branch).
2. In **Cloudflare Dashboard → Workers & Pages → jtcoop-site → Settings → Variables and Secrets**, add:
   - `RESEND_API_KEY` *(secret, required)* — your Resend API key
   - `CONTACT_FROM_EMAIL` *(optional)* — defaults to `JTCoop Alerts <alerts@jtcoop.com>`
   - `CONTACT_TO_EMAIL` *(optional)* — defaults to `hello@jtcoop.com`
3. Verify `jtcoop.com` in **Resend → Domains** and attach `jtcoop.com` under **Settings → Domains & Routes** on the Worker.
