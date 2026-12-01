# <img src="src/ui/assets/icon-180.png" width="40" align="top" alt=""> Mailforge

A local-first email platform: campaigns, transactional API, SMTP, automation, tracking, templates and a web UI.
Runs entirely on your machine. No cloud account. Data lives in one SQLite file.

Mailforge is an independent project. It follows the public feature set of hosted email services (it is not affiliated with any of them and uses none of their code or branding).

## Run

Needs Node.js 22.13 or newer.

    git clone <this repository>
    cd mailforge
    npm install
    npm run build
    npm start

Open http://localhost:3000 and create your account on first run (password: at least 8 characters).
After the build, `npm start` needs nothing else: `dist/` is self-contained.

Every screen has a **"? How it works"** button with steps and a worked example.

| Setting | Env var | Default |
|---|---|---|
| Web UI + API | `PORT`, `HOST` | 3000, 127.0.0.1 |
| SMTP submission | `SMTP_PORT` | 2525 |
| Inbound parse SMTP | `INBOUND_SMTP_PORT` | 2526 |
| Data folder | `DATA_DIR` | ./data |
| Public URL for tracking/unsubscribe links | `BASE_URL` | http://localhost:PORT |

By default only this computer can open Mailforge. To use it from other devices on your network, start it with `HOST=0.0.0.0`
(PowerShell: `$env:HOST="0.0.0.0"; npm start`), and only on a network you trust. See [SECURITY.md](SECURITY.md).

To rebuild after editing source: `npm run build`. Dev server: `npm run dev`.
Tests: run `npm run build`, then `npm test`. Browser tests need Playwright installed; they skip if it is missing.

## Local mode vs real sending

By default **delivery mode is local**: messages are stored and shown in the Local Inbox, but nothing leaves your computer.
That is safe for development. To send real email, open Settings, switch to **relay**, and enter any SMTP server you control or use
(your own server, Gmail app password, Amazon SES, etc.). Tracking links only work for readers who can reach `BASE_URL`,
so for real campaigns set `BASE_URL` to an address your recipients can open.

## What is included

- Contacts, custom properties, CSV import/export, lists, double opt-in, preference center, one-click unsubscribe, suppression list, GDPR export/erase
- Segments with nested and/or rules, including engagement rules (opened/clicked in the last N days)
- Signup forms (hosted page and embeddable script) and landing pages
- Drag-and-drop email editor producing responsive, Outlook-safe HTML; template language with variables, defaults, if/else, loops, filters; dynamic sections; template gallery; versions; comments; live co-editing on your network
- Campaigns: schedule, approval flow, A/B tests (up to 10 variants, automatic winner), reports
- Automation workflows: triggers, waits, conditions, send email, update contact, lists, webhook
- Send API compatible with the common v3/v3.1 JSON shape, SMTP submission server, sandbox mode, retries, message log
- Open and click tracking, bounce handling, event webhooks with signed payloads, inbound parse
- Sender and domain management with generated DKIM keys, SPF/DKIM/DMARC checker, DKIM signing on relay
- Workspaces and sub-accounts, roles (owner/admin/editor/viewer), API keys

## Sending a test email (and fixing errors)

Settings -> Delivery: pick a preset (Gmail, Outlook, Amazon SES, Zoho, Mailtrap, Custom), fill user and password, then press
**Test connection**. It checks each step (connect, TLS, login) and tells you how to fix a failure. **Send test** shows the real
error right on the page. Gmail needs 2-Step Verification and an App Password, not your normal password.

## Build your own templates

Templates -> New: Blank canvas, gallery (19 designs), import your own HTML, or duplicate. Every block has full style controls
(fonts, colors, spacing, borders, backgrounds). Save blocks to reuse them, set a Brand Kit, and check accessibility and spam hints in the Checks panel.

## Connect your domain (SPF, DKIM, DMARC)

Settings -> Domains -> add your domain -> **Connect (step by step)**. The wizard detects where your DNS is managed
(Hostinger, GoDaddy, Cloudflare, Vercel, ...), gives the 3 TXT records with copy buttons, and **Check DNS** explains each
failure in plain words. Only SPF uses the name `@`; DKIM uses `mailforge._domainkey` and DMARC uses `_dmarc`.

## What a local app cannot do

Dedicated IPs, shared sending reputation, inbox-provider rendering previews and hosted uptime need outside infrastructure, so they are not included.
Your deliverability depends on the SMTP service you relay through and on your domain's SPF, DKIM and DMARC records (the Domains page tells you what to publish).

## Use the API

Create an API key in Developer, then:

    curl -u PUBLIC:SECRET http://localhost:3000/v3.1/send -H 'content-type: application/json' -d '{
      "Messages":[{"From":{"Email":"you@example.com"},"To":[{"Email":"them@example.com"}],
                   "Subject":"Hello","TextPart":"Hi!"}]}'

SMTP: host `localhost`, port 2525, username = API public key, password = API secret.

Full contract: `docs/SPEC.md`.

## Security

Passwords are hashed (scrypt), sessions and API secrets are stored only as hashes, sign-in is rate limited, and untrusted
email HTML is sandboxed. **Your `data/` folder holds your SMTP password and DKIM private keys: never commit or share it.**
Details and how to report a vulnerability: [SECURITY.md](SECURITY.md).

## Contributing

Pull requests are welcome. Run `npm run build` and `npm test` before opening one; CI runs the same on every push.

## License

[MIT](LICENSE). "Mailjet" and other service names are trademarks of their owners; Mailforge is not affiliated with them.
