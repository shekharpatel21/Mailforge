# Security

## Reporting a vulnerability

Please do **not** open a public issue for security problems. Use GitHub's
**"Report a vulnerability"** button (Security tab → Advisories) on this repository.
Include steps to reproduce, the affected version or commit, and the impact you expect.
We aim to reply within 7 days.

## Security model

Mailforge is a self-hosted app. It is designed to run on your own machine or a server you control.

| Area | What Mailforge does |
|---|---|
| Network exposure | Listens on `127.0.0.1` by default: only this computer can reach it. Set `HOST=0.0.0.0` only on a network you trust, and put it behind HTTPS (a reverse proxy such as Caddy or nginx) if it is reachable from the internet. |
| Passwords | Hashed with scrypt and a random salt. Minimum 8 characters. |
| Sign-in | 5 failed attempts per email or 10 per IP lock sign-in for 15 minutes. |
| Sessions | Random 256-bit tokens in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` when `BASE_URL` is `https://`). Only a SHA-256 hash of each token is stored. Sessions expire after 30 days. |
| CSRF | Cookie-authenticated writes from another website are rejected (`Origin` / `Sec-Fetch-Site` checks) on top of `SameSite=Lax`. |
| API keys | The secret is shown once and stored as a SHA-256 hash, compared in constant time. Failed key attempts are rate limited per IP. |
| SMTP submission | Requires an API key. Failed logins are rate limited per IP. |
| Roles | owner > admin > editor > viewer, enforced on every API route. Workspaces and sub-accounts are isolated by account id. |
| Untrusted HTML | Email HTML (including inbound mail) is shown in sandboxed iframes with scripts disabled. Landing pages and "view in browser" pages are served with a CSP sandbox (no scripts, opaque origin). The editor strips scripts and event handlers. |
| Browser hardening | The app is served with a Content-Security-Policy (`script-src 'self'`), `X-Frame-Options: DENY`, `nosniff` and a strict referrer policy. |
| Errors | Internal errors return a generic message; details go to the server log only. |
| SQL | All queries use bound parameters; sort and filter fields are whitelisted. |

## Things you must protect yourself

- **The `data/` folder** contains your database: contacts, messages, the relay **SMTP password** and **DKIM private keys** in plain form, because the app needs them to send mail. Keep it out of Git (it is in `.gitignore`), back it up privately, and restrict file permissions on servers.
- **Webhooks and inbound-parse URLs** are called from your server. Admins can point them at any address, including internal ones. Only give the admin role to people you trust.
- **`BASE_URL`**: tracking, unsubscribe and form links contain it. Use `https://` when it is public.
- **Relay limits**: your SMTP provider (Gmail, SES...) enforces its own sending limits and anti-spam rules.
