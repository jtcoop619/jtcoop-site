# jtcoop.com

Static landing page and accessible intake form hosted on **Cloudflare Pages** with **Cloudflare Pages Functions** + **Resend**.

## Structure

- `index.html` — Main landing page with WCAG 2.1 AA form validation (`aria-invalid`, `aria-describedby`, honeypot)
- `functions/api/submit.js` — Edge endpoint (`POST /api/submit`) that validates submissions and sends email via Resend
- `privacy.html`, `terms.html`, `accessibility.html` — Legal & accessibility compliance pages

## Deploy to Cloudflare Pages

1. Push this repository to GitHub.
2. In **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**, select the repository:
   - **Build command:** *(leave blank)*
   - **Build output directory:** `.`
3. Under **Settings → Environment variables**, add:
   - `RESEND_API_KEY` *(required)* — your Resend API key
   - `CONTACT_FROM_EMAIL` *(optional)* — defaults to `JTCoop Alerts <alerts@jtcoop.com>`
   - `CONTACT_TO_EMAIL` *(optional)* — defaults to `hello@jtcoop.com`
4. Verify `jtcoop.com` in **Resend → Domains** and attach `jtcoop.com` under **Custom domains** in Cloudflare Pages.
