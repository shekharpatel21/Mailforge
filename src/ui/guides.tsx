// "How it works / Example" help for every screen. One <HelpButton topic="..."/> opens a guide:
// what the screen does, step-by-step, a worked example you can copy, and tips.
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Button, CopyBox, Modal } from './ui';

export interface Guide { title: string; what: string; steps: ReactNode[]; example?: { label: string; body: ReactNode }; tips?: ReactNode[] }

const code = (t: string) => <CopyBox text={t} />;
const table = (head: string[], rows: string[][]) => <table className="t guide-t"><thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={j ? 'mono' : ''}>{c}</td>)}</tr>)}</tbody></table>;
const go = (href: string, label: string) => <a href={href}>{label}</a>;

export const GUIDES: Record<string, Guide> = {
  dashboard: {
    title: 'Dashboard',
    what: 'A summary of the last 30 days: emails sent, delivered, opened, clicked, bounced and unsubscribed.',
    steps: ['Send some email first (a campaign, an automation, or the API). Numbers appear here right away.', 'Open rate = opens ÷ delivered. Click rate = clicks ÷ delivered.', 'Click a campaign in Campaigns to see its own report.'],
    example: { label: 'Example: reading the numbers', body: table(['Metric', 'Value', 'Meaning'], [['Sent', '1,000', 'Mailforge handed 1,000 emails to the relay'], ['Delivered', '980', '20 bounced (bad address)'], ['Opened', '343', '35% open rate: good'], ['Clicked', '49', '5% click rate'], ['Unsubscribed', '3', 'Removed from future sends automatically']]) },
    tips: ['Opens are counted with a tiny image. Some apps block images, so the real open rate is usually higher.', 'In Local mode, open/click tracking works when you open the mail from the Local inbox.'],
  },
  contacts: {
    title: 'Contacts',
    what: 'Everyone you can email. Each contact has an email, a name, custom properties (city, plan, birthday…) and a history.',
    steps: ['Click "Add contact" for one person, or "Import CSV" for many.', 'In the import, match each CSV column to a property (email is required).', 'Pick a list to add them to, so you can send campaigns to that list.', 'Open a contact to see their emails, opens, clicks and to export or erase their data (GDPR).'],
    example: { label: 'Example CSV file (save as contacts.csv)', body: <>{code('email,first_name,last_name,city,plan\nanita@example.com,Anita,Shah,Pune,pro\nrahul@example.com,Rahul,Mehta,Mumbai,free\nsara@example.com,Sara,Khan,Delhi,pro')}<div className="muted sm mt">Then in a template write <span className="mono">Hello {'{{data:first_name:"there"}}'}</span> → each person sees their own name.</div></> },
    tips: ['Comma or semicolon separated files both work. Save from Excel as "CSV UTF-8".', 'People who unsubscribed stay unsubscribed, even if you import them again.'],
  },
  audience: {
    title: 'Audiences: lists, segments, forms',
    what: 'Group your contacts. A list is a fixed group you add people to. A segment is a rule that picks contacts automatically. A form lets people sign up themselves.',
    steps: [<><b>Lists:</b> create "Newsletter", then fill it: import a CSV into it, use Contacts → select → Add to list, or open <b>Members → Add many…</b> and paste addresses. <b>More</b> lets you export the list or view it in Contacts.</>, <><b>Segments:</b> make a rule such as <i>plan = pro AND city = Pune</i>, or pick a <b>Quick start</b> (e.g. "No opens in 90 days"). The live count shows who matches, and it updates by itself as contacts change.</>, <><b>Forms:</b> create a form for a list, then use <b>Copy link</b> (share on WhatsApp, Instagram, a QR code) or <b>Copy embed code</b> (paste into your website). Use a double opt-in list so people confirm by email.</>, <><b>Suppressions:</b> addresses that will never be emailed (unsubscribed, bounced, spam complaints, or added by you). Filter by reason, or paste many at once with <b>Add many…</b>.</>],
    example: { label: 'Example: signup form on your website', body: <>{code('<form action="http://localhost:3000/f/YOUR-FORM-ID/submit" method="post">\n  <input name="email" type="email" placeholder="Your email" required>\n  <input name="first_name" placeholder="First name">\n  <button>Subscribe</button>\n</form>')}<div className="muted sm mt">Copy the real code from Forms → your form. If the website is public, set BASE_URL so the link works outside your PC.</div></> },
  },
  templates: {
    title: 'Templates & landing pages',
    what: 'Design emails once and reuse them in campaigns, automations and the API.',
    steps: ['Gallery: pick a starter design (or "Blank") → it opens in the editor.', 'Drag blocks (text, image, button, columns…) from the left, click a block to style it on the right.', 'Set your Brand Kit once (logo, colours, font) and apply it to any template.', 'Use Preview to see phone and desktop, and Checks for spam/accessibility warnings.', 'Pages tab: build landing pages the same way.'],
    example: { label: 'Example: personalised text with the template language', body: <>{code('Hi {{data:first_name:"there"}},\n\n{% if data:plan == "pro" %}\n  Thanks for being a Pro member!\n{% else %}\n  Upgrade to Pro and save 20%.\n{% endif %}\n\nYour orders:\n{% for item in var:orders %}- {{var:item.name}}: ₹{{var:item.price}}\n{% endfor %}')}<div className="muted sm mt"><span className="mono">data:</span> = a contact property (fallback in quotes). <span className="mono">var:</span> = a value passed in the API "Variables". The editor's {'{}'} menu inserts them for you.</div></> },
    tips: ['Every email must contain an unsubscribe link. The footer block adds one; or write {{unsubscribe}}.'],
  },
  editor: {
    title: 'Email editor',
    what: 'Build the email visually. Everything you see is turned into email-safe HTML that works in Gmail, Outlook and phones.',
    steps: ['Drag a block from the left panel onto the canvas.', 'Click it: the right panel shows content and style (font, colour, spacing, border, background).', 'Insert personal fields with the {} variables menu, e.g. {{data:first_name:"there"}}.', 'Save a block you like ("Save block") to reuse it in other templates.', 'Preview → phone/desktop. Checks → fix warnings before sending.'],
    example: { label: 'Example: a simple sale email', body: table(['Block', 'Content'], [['Image', 'Your logo, width 160px'], ['Heading', 'Diwali sale: 30% off'], ['Text', 'Hi {{data:first_name:"there"}}, our biggest sale ends Sunday.'], ['Button', '"Shop now" → https://yourshop.com/sale'], ['Footer', 'Company address + unsubscribe link']]) },
  },
  campaigns: {
    title: 'Campaigns',
    what: 'A one-off email to a list or segment: newsletters, offers, announcements.',
    steps: ['New campaign → name, subject, From address (a verified sender or domain).', 'Choose the audience: a list or a segment.', 'Choose a template (or design one).', 'Optional: A/B test up to 10 versions of subject, sender or content. Mailforge sends to a test %, waits, then sends the winner to everyone else.', 'Send now or schedule. If "require approval" is ticked, an admin must approve before it can send.', 'After sending, open the campaign to see its report.'],
    example: { label: 'Example: A/B test setup', body: table(['Setting', 'Value'], [['Version A subject', 'Diwali sale: 30% off everything'], ['Version B subject', '{{data:first_name:"Friend"}}, your 30% coupon is inside'], ['Test size', '20% of the list'], ['Winner by', 'Open rate after 4 hours'], ['Result', 'Remaining 80% get the winning subject']]) },
    tips: ['Send a test to yourself first (button in the campaign editor).', 'In Local mode nothing leaves your PC: check the Local inbox.'],
  },
  automations: {
    title: 'Automations',
    what: 'Emails that send themselves when something happens: a welcome series, a birthday mail, a follow-up after a click.',
    steps: ['New automation → pick a trigger (contact added to list, property changed, date, API event…).', 'Add steps: Send email, Wait, Condition (yes/no branch), Update contact.', 'Save, then switch it On. Each contact moves through the steps on their own timeline.', 'Open the automation to see how many people are at each step.'],
    example: { label: 'Example: 3-email welcome series', body: table(['Step', 'Setting'], [['Trigger', 'Contact added to list "Newsletter"'], ['Send email', 'Template "Welcome"'], ['Wait', '2 days'], ['Condition', 'Opened the welcome email?'], ['  Yes →', 'Send "Our best products"'], ['  No →', 'Send "Did you miss this?" (new subject)']]) },
  },
  inbox: {
    title: 'Local inbox',
    what: 'Every email Mailforge handled, with its full content and status. In Local mode this is where mail goes instead of the internet.',
    steps: ['Send anything (test, campaign, API). It appears here instantly ("live" badge).', 'Click a message to see HTML, text, headers and events (open, click, bounce).', 'Filter by status (failed, bounced…) or source (campaign, api, smtp).', 'For a failed message, the error text tells you what went wrong with the relay.'],
    example: { label: 'Example: status meanings', body: table(['Status', 'Meaning'], [['queued', 'Waiting to be sent'], ['delivered', 'Kept locally (Local mode)'], ['sent', 'Accepted by your relay (Gmail, Zoho, SES…)'], ['failed', 'Relay refused it: read the error'], ['sandbox', 'Sandbox mode is on: stored, never sent']]) },
  },
  developer: {
    title: 'Developer: API, SMTP, webhooks',
    what: 'Send email from your own website or app, and get notified about opens, clicks and bounces. The API uses the same JSON shape as Mailjet Send API v3.1.',
    steps: [<><b>API keys:</b> create a key. Use the key as username and the secret as password (Basic auth).</>, <><b>Send playground:</b> try a send in the browser before writing code.</>, <><b>SMTP:</b> point any app (WordPress, a CRM) at host localhost, port 2525 with the API key and secret.</>, <><b>Webhooks:</b> give a URL; Mailforge POSTs events (sent, open, click, bounce, unsub) there, signed.</>, <><b>Inbound parse:</b> receive incoming email as JSON at your URL.</>],
    example: { label: 'Example: send one email with curl', body: code('curl -u "API_KEY:API_SECRET" http://localhost:3000/v3.1/send \\\n  -H "Content-Type: application/json" \\\n  -d \'{"Messages":[{\n    "From":{"Email":"hello@yourdomain.com","Name":"Your Shop"},\n    "To":[{"Email":"anita@example.com","Name":"Anita"}],\n    "Subject":"Your order is confirmed",\n    "HTMLPart":"<h1>Thanks Anita!</h1><p>Order #1234 is on its way.</p>"\n  }]}\'') },
    tips: ['Code samples tab has the same example in Node.js and Python.', 'Use Settings → General → Sandbox mode to test code without sending anything.'],
  },
  'settings-delivery': {
    title: 'Delivery: send real email',
    what: 'Local mode keeps every email on this PC. Relay mode sends real email through an SMTP server you already have (Gmail, Zoho, Outlook, Amazon SES…).',
    steps: ['Choose "SMTP relay".', 'Pick your provider in "Provider preset": host, port and security fill in.', 'Username = your full email address. Password = an App Password (not your normal login password).', 'Click "Test connection". Each step shows ✓ or ✗ with a fix.', 'Save, then "Send test" to your own address. Check inbox and spam.', <>Then add your domain in {go('#/settings/domains', 'Settings → Domains')} so mail is signed and does not land in spam.</>],
    example: { label: 'Example settings by provider', body: table(['Provider', 'Host', 'Port / security', 'Password'], [['Gmail / Google Workspace', 'smtp.gmail.com', '587 STARTTLS', 'App Password (needs 2-Step Verification)'], ['Zoho Mail (India accounts)', 'smtp.zoho.in', '465 TLS', 'Zoho App Password'], ['Zoho Mail (other)', 'smtp.zoho.com', '465 TLS', 'Zoho App Password'], ['Outlook / Microsoft 365', 'smtp.office365.com', '587 STARTTLS', 'Account or app password; SMTP AUTH must be on'], ['Amazon SES', 'email-smtp.REGION.amazonaws.com', '587 STARTTLS', 'SES SMTP credentials']]) },
    tips: ['"Authentication failed" almost always means: use an App Password.', 'Gmail sends max ~500/day (Workspace ~2,000). For bigger lists use SES, Zoho or Brevo.'],
  },
  'settings-senders': {
    title: 'Senders',
    what: 'The From addresses you are allowed to use. Once you add any sender or domain, only those are accepted.',
    steps: ['Add an address, e.g. hello@yourdomain.com.', 'Click "Send verification": the confirm email goes to the Local inbox; open it and click the link.', 'Or verify the whole domain in Domains, then any address @yourdomain.com works.'],
    example: { label: 'Example', body: table(['Sender', 'Use for'], [['hello@yourdomain.com', 'Newsletters'], ['orders@yourdomain.com', 'Order emails via the API'], ['no-reply@yourdomain.com', 'Password resets']]) },
    tips: ['With a relay like Gmail or Zoho, the From should be that mailbox (or an alias you added there), otherwise the provider may rewrite or refuse it.'],
  },
  'settings-domains': {
    title: 'Domains: connect your domain with DNS',
    what: 'Adding 3 TXT records at your DNS provider proves you own the domain and stops your email from going to spam. Click "Connect (step by step)" on a domain for a wizard with your exact values.',
    steps: ['Set your relay first (Settings → Delivery), so the SPF record includes your provider.', 'Add your domain here, e.g. yourdomain.com (no www, no http).', 'Click "Connect (step by step)" and copy the 3 records.', 'Log in where your DNS is managed (Hostinger, GoDaddy, Cloudflare…) → DNS → Add record → TXT, once per record. Each record has its OWN Name: only SPF uses "@".', 'Wait 5–30 minutes, then click "Check DNS". Each record shows ✓ or a clear fix.'],
    example: { label: 'Example for yourdomain.com with Zoho Mail (India) relay', body: table(['Type', 'Name / Host', 'Value'], [['TXT', '@', 'v=spf1 a mx include:zoho.in ~all'], ['TXT', 'mailforge._domainkey', 'v=DKIM1; k=rsa; p=MIIBIjANBgkqh…(your long key)'], ['TXT', '_dmarc', 'v=DMARC1; p=none; rua=mailto:dmarc@yourdomain.com']]) },
    tips: ['The most common mistake: putting all 3 records on Name "@". Only SPF goes on "@". DKIM goes on "mailforge._domainkey", DMARC on "_dmarc".', 'Type only the short Name. If you type mailforge._domainkey.yourdomain.com most panels add the domain again and the check fails.', 'Only ONE SPF record per domain. Edit the existing one instead of adding a second.'],
  },
  'settings-team': {
    title: 'Team',
    what: 'Invite people to this workspace and decide what they can do.',
    steps: ['Add member → email, name, password, role.', <>To let them log in from your office network, start Mailforge with <span className="mono">HOST=0.0.0.0</span> and share http://YOUR-PC-IP:3000. Only do this on a network you trust; by default Mailforge is reachable from this PC only.</>],
    example: { label: 'Roles', body: table(['Role', 'Can do'], [['owner', 'Everything; cannot be removed'], ['admin', 'Everything incl. settings, domains, team'], ['editor', 'Contacts, templates, campaigns, automations'], ['viewer', 'Look only, cannot change anything']]) },
  },
  'settings-accounts': {
    title: 'Sub-accounts',
    what: 'Fully separate workspaces (own contacts, templates, keys, settings) under your main account: one per client or brand.',
    steps: ['Type a name and Create.', 'Switch to it from here or from the workspace button at the top-left.', 'Set its own delivery relay and domains inside it.'],
    example: { label: 'Example', body: table(['Workspace', 'Used for'], [['Main', 'Your own company'], ['Client: Sharma Sweets', 'Their newsletter, their domain'], ['Brand: Outlet store', 'A second brand with its own list']]) },
  },
  'settings-general': {
    title: 'General',
    what: 'Sandbox mode and appearance.',
    steps: ['Sandbox mode ON: every email is stored as "sandbox" and never sent, even in relay mode. Perfect for testing API code or a big campaign.', 'Theme: light, dark, or match your system.'],
    example: { label: 'Example use', body: <div>Turn sandbox ON → send your campaign to the full list → check the Local inbox that names and links look right → turn sandbox OFF → send for real.</div> },
  },
};

export function GuideBody({ g }: { g: Guide }) {
  return <div className="col guide">
    <p className="guide-what">{g.what}</p>
    <b>Step by step</b>
    <ol className="guide-steps">{g.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
    {g.example && <><b>{g.example.label}</b><div>{g.example.body}</div></>}
    {g.tips?.length ? <div className="guide-tips"><b>Tips</b><ul>{g.tips.map((t, i) => <li key={i}>{t}</li>)}</ul></div> : null}
  </div>;
}

/** The "How it works" button. Put it in any page header or toolbar. */
export function HelpButton({ topic, label = 'How it works', size }: { topic: string; label?: string; size?: string }) {
  const [open, setOpen] = useState(false);
  const g = GUIDES[topic];
  if (!g) return null;
  return <>
    <Button size={size} className="help-btn" onClick={() => setOpen(true)} aria-label={`How it works: ${g.title}`} title="Step-by-step guide with an example">? {label}</Button>
    {open && <Modal title={g.title} size="wide" onClose={() => setOpen(false)} footer={<Button variant="primary" onClick={() => setOpen(false)}>Got it</Button>}><GuideBody g={g} /></Modal>}
  </>;
}
