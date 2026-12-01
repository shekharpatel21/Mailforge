// Native Mailforge sending API: messages, stats, senders, domains, webhooks, parse routes, inbound, tracking, SSE.
import dns from 'node:dns';
import type { Ctx, Req } from '../../core/types.ts';
import { HttpError } from '../../core/types.ts';
import { need, getSetting } from '../../core/auth.ts';
import { esc, isEmail, nowIso, parseJson, token } from '../../core/util.ts';
import { generateDkimKeys } from './dkim.ts';
import type { Core } from './core.ts';
import { probeSmtp, hintFor } from './smtp-probe.ts';
import type { Inbound } from './inbound.ts';

export const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export function page(req: Req) {
  const limit = Math.min(500, Math.max(1, Number(req.query.get('limit')) || 50));
  const pg = Math.max(1, Number(req.query.get('page')) || 1);
  return { limit, offset: (pg - 1) * limit, page: pg };
}

export function messageRow(m: any, full = false) {
  const o: any = { ...m, cc: parseJson(m.cc, []), bcc: parseJson(m.bcc, []), track_opens: !!m.track_opens, track_clicks: !!m.track_clicks };
  const headers = parseJson<Record<string, any>>(m.headers, {});
  delete headers.__meta;
  if (full) {
    o.headers = headers;
    o.attachments = parseJson<any[]>(m.attachments, []).map((a) => ({ filename: a.filename, contentType: a.contentType, cid: a.cid, size: Math.floor((a.base64?.length ?? 0) * 0.75) }));
  } else { delete o.html; delete o.text; delete o.headers; delete o.attachments; }
  return o;
}

// ---------- sending domains: DNS records + checker ----------
// Known relay providers -> the SPF include they need. Matched against the relay SMTP host.
const SPF_PROVIDERS: [RegExp, string, string][] = [
  [/(^|\.)gmail\.com$|(^|\.)google(mail)?\.com$/i, 'include:_spf.google.com', 'Google / Gmail'],
  [/office365\.com$|outlook\.com$|hotmail\.com$/i, 'include:spf.protection.outlook.com', 'Microsoft 365 / Outlook'],
  [/amazonaws\.com$/i, 'include:amazonses.com', 'Amazon SES'],
  [/zoho\.in$/i, 'include:zoho.in', 'Zoho Mail (India)'],
  [/zoho\.(com|eu|com\.au)$/i, 'include:zoho.com', 'Zoho Mail'],
  [/brevo\.com$|sendinblue\.com$/i, 'include:spf.brevo.com', 'Brevo'],
  [/sendgrid\.net$/i, 'include:sendgrid.net', 'SendGrid'],
  [/mailgun\.org$/i, 'include:mailgun.org', 'Mailgun'],
  [/hostinger\.com$/i, 'include:_spf.mail.hostinger.com', 'Hostinger'],
  [/secureserver\.net$/i, 'include:secureserver.net', 'GoDaddy'],
];
export function spfProvider(relayHost: string): { include: string; name: string } | null {
  const h = String(relayHost || '').trim().toLowerCase();
  for (const [re, inc, name] of SPF_PROVIDERS) if (re.test(h)) return { include: inc, name };
  return null;
}
/** Relay SMTP host for an account, or '' when it delivers locally. */
export function relayHostOf(ctx: Ctx, accountId: number): string {
  return getSetting(ctx, accountId, 'delivery.mode', 'local') === 'relay' ? getSetting(ctx, accountId, 'smtp.host', '') : '';
}

/** The 3 records a sending domain needs. `name` is what you type in most DNS panels; `host` is the full name. */
export function domainRecords(d: any, relayHost = '') {
  const dom = d.domain;
  const prov = spfProvider(relayHost);
  const dkimName = `${d.dkim_selector}._domainkey`;
  return [
    { type: 'TXT', purpose: 'SPF', name: '@', host: dom, value: `v=spf1 a mx${prov ? ' ' + prov.include : ''} ~all`, ttl: 3600, required: true,
      why: 'Lists the servers allowed to send email for your domain.',
      note: prov ? `Includes ${prov.name} because your relay is ${relayHost}. Only ONE SPF record is allowed: if you already have one starting with v=spf1, edit it and add "${prov.include}" instead of making a second record.`
        : 'Only ONE SPF record is allowed. If you already have one starting with v=spf1, merge into it. If you send through a relay (Gmail, Zoho, SES...), set it in Settings → Delivery first so the right include: is added here.' },
    { type: 'TXT', purpose: 'DKIM', name: dkimName, host: `${dkimName}.${dom}`, value: `v=DKIM1; k=rsa; p=${d.dkim_public}`, ttl: 3600, required: true,
      why: 'A public key. Receivers use it to check the signature Mailforge puts on every email.',
      note: `Name must be "${dkimName}", NOT "@". Paste the value as ONE line, without quotes.` },
    { type: 'TXT', purpose: 'DMARC', name: '_dmarc', host: `_dmarc.${dom}`, value: `v=DMARC1; p=none; rua=mailto:dmarc@${dom}`, ttl: 3600, required: true,
      why: 'Tells receivers what to do when SPF/DKIM fail. p=none only sends reports; it never blocks your mail.',
      note: 'Name must be "_dmarc", NOT "@". Keep only one _dmarc record.' },
  ];
}
const domainJson = (d: any, relayHost = '') => ({ id: d.id, domain: d.domain, dkim_selector: d.dkim_selector, dkim_public: d.dkim_public, status: d.status, checked_at: d.checked_at, check_result: parseJson(d.check_result, null), created_at: d.created_at, records: domainRecords(d, relayHost) });

// Ask public resolvers first (fresh answers, not this PC's cache), then fall back to the system resolver.
const PUBLIC_DNS = ['1.1.1.1', '8.8.8.8'];
const NOT_FOUND = new Set(['ENOTFOUND', 'ENODATA']);
async function lookup<T>(fn: (r: InstanceType<typeof dns.promises.Resolver>) => Promise<T>): Promise<T> {
  const ask = (servers?: string[]) => { const r = new dns.promises.Resolver({ timeout: 3000, tries: 2 }); if (servers) r.setServers(servers); return fn(r); };
  try { return await ask(PUBLIC_DNS); }
  catch (e: any) { if (NOT_FOUND.has(e?.code)) throw e; return await ask(); } // public DNS unreachable: use the system resolver
}
const txt = (name: string) => lookup((r) => r.resolveTxt(name)).then((rows) => rows.map((c) => c.join('')));

// Where is the domain's DNS managed? Records must be added THERE (not always where the domain was bought).
const NS_PROVIDERS: [RegExp, string][] = [
  [/domaincontrol\.com$/i, 'GoDaddy'], [/vercel-dns\.com$/i, 'Vercel'], [/netlify/i, 'Netlify'],[/cloudflare\.com$/i, 'Cloudflare'], [/dns-parking\.com$|hostinger/i, 'Hostinger'],
  [/registrar-servers\.com$/i, 'Namecheap'], [/bigrock/i, 'BigRock'], [/awsdns/i, 'Amazon Route 53'], [/azure-dns/i, 'Microsoft Azure DNS'],
  [/googledomains\.com$|google\.com$/i, 'Google'], [/zoho/i, 'Zoho'], [/digitalocean\.com$/i, 'DigitalOcean'], [/wixdns\.net$/i, 'Wix'],
  [/squarespacedns|squarespace/i, 'Squarespace'], [/hostgator/i, 'HostGator'], [/bluehost/i, 'Bluehost'], [/name-services\.com$/i, 'Enom'],
];
export async function nameservers(domain: string): Promise<{ ns: string[]; provider: string | null; error?: string }> {
  const parts = domain.split('.');
  let lastErr = '';
  for (let i = 0; i <= parts.length - 2; i++) { // walk up from a subdomain to the registered domain
    try {
      const ns = (await lookup((r) => r.resolveNs(parts.slice(i).join('.')))).map((x) => x.toLowerCase()).sort();
      const hit = NS_PROVIDERS.find(([re]) => ns.some((n) => re.test(n)));
      return { ns, provider: hit ? hit[1] : null };
    } catch (e: any) { lastErr = String(e?.code ?? e?.message ?? e); }
  }
  return { ns: [], provider: null, error: lastErr };
}

export async function checkDomain(d: any, relayHost = '') {
  const res: Record<string, any> = {};
  const dom = d.domain;
  const probe = async (key: string, host: string, test: (v: string) => boolean, label: string) => {
    try {
      const vals = await txt(host);
      res[key] = { ok: vals.some(test), host, found: vals };
    } catch (e: any) {
      const code = String(e?.code ?? e?.message ?? e);
      res[key] = { ok: false, host, found: [], error: code,
        fix: code === 'ENOTFOUND' && host === dom ? `The domain ${dom} was not found in DNS. Check the spelling, and that the domain is registered and active.`
          : NOT_FOUND.has(code) ? `No ${label} record found at ${host}. Add it, then wait 5–30 minutes (sometimes up to 24 hours) and check again.`
            : `Could not look up DNS (${code}). Check your internet connection and try again.` };
    }
  };
  const dkimName = `${d.dkim_selector}._domainkey`;
  await Promise.all([
    probe('spf', dom, (v) => /^v=spf1\b/i.test(v), 'SPF'),
    probe('dkim', `${dkimName}.${dom}`, (v) => v.replace(/\s+/g, '').includes('p=' + d.dkim_public), 'DKIM'),
    probe('dmarc', `_dmarc.${dom}`, (v) => /^v=DMARC1\b/i.test(v), 'DMARC'),
  ]);

  // ---- explain the common mistakes in plain words ----
  const root: string[] = res.spf.found ?? [];
  const spfs = root.filter((v) => /^v=spf1\b/i.test(v));
  const prov = spfProvider(relayHost);
  if (spfs.length > 1) { res.spf.ok = false; res.spf.fix = `You have ${spfs.length} SPF records (v=spf1...). Only one is allowed, so receivers ignore all of them. Delete the extra ones and keep one.`; }
  else if (res.spf.ok && prov && !spfs[0].toLowerCase().includes(prov.include.toLowerCase())) {
    const cur = spfs[0].trim();
    const merged = /\s[~?+-]?all\s*$/i.test(cur) ? cur.replace(/\s([~?+-]?all)\s*$/i, ` ${prov.include} $1`) : `${cur} ${prov.include}`;
    res.spf.ok = false; res.spf.fix = `Your SPF record exists but does not allow ${prov.name}, which sends your mail. Edit it (do not add a second one) and change the value to: ${merged}`;
  } else if (!res.spf.ok && root.length && !res.spf.error) res.spf.fix = 'Your domain has TXT records, but none starts with v=spf1. Add the SPF record with Name "@".';
  if (!res.dkim.ok && (res.dkim.found as string[]).some((v) => /p=/i.test(v))) {
    res.dkim.fix = 'A DKIM record exists but the key does not match. Delete it and paste the value again in one piece (no quotes, no added spaces or line breaks).';
  }
  if (!res.dmarc.ok && res.dmarc.found.length) res.dmarc.fix = 'A record exists at _dmarc but it does not start with v=DMARC1. Fix its value.';
  // Mistake: DKIM / DMARC added with Name "@", so they sit on the domain itself.
  if (!res.dkim.ok && root.some((v) => v.replace(/\s+/g, '').includes('p=' + d.dkim_public))) {
    res.dkim.fix = `Your DKIM record was added with Name "@", so it sits on ${dom} itself. Delete that TXT record (the one starting v=DKIM1) and add it again with Name = "${dkimName}" and the same value.`;
  }
  if (!res.dmarc.ok && root.some((v) => /^v=DMARC1\b/i.test(v))) {
    res.dmarc.fix = `Your DMARC record was added with Name "@", so it sits on ${dom} itself. Delete that TXT record (the one starting v=DMARC1) and add it again with Name = "_dmarc" and the same value.`;
  }
  // Mistake: full name typed in a panel that adds the domain itself.
  await Promise.all((['dkim', 'dmarc'] as const).filter((k) => !res[k].ok).map(async (k) => {
    const short = k === 'dkim' ? dkimName : '_dmarc';
    const doubled = `${short}.${dom}.${dom}`;
    try { if ((await txt(doubled)).length) res[k].fix = `Found the record at "${doubled}": your DNS panel added the domain twice. Edit the record and set Name to just "${short}".`; } catch { /* not there */ }
  }));
  for (const k of ['spf', 'dkim', 'dmarc']) if (res[k].ok) delete res[k].fix;

  // Nothing at all found: the records were almost certainly saved somewhere that is not the live DNS.
  const none = (['spf', 'dkim', 'dmarc'] as const).every((k) => !res[k].ok && !res[k].found?.length && NOT_FOUND.has(res[k].error));
  if (none) {
    const ns = await nameservers(dom).catch(() => null);
    const where = ns?.ns?.length ? `${ns.provider ?? 'the provider at'} (${ns.ns.join(', ')})` : 'your DNS provider';
    res.summary = `Your live DNS has NO TXT records at all for ${dom}. Your DNS is managed at ${where}, so the records must be added THERE. `
      + 'If you added them at the place where you bought the domain, they are ignored. If you did add them there, make sure each record was saved ("Add"/"Save" clicked) for this exact domain.';
  }

  const ok = res.spf.ok && res.dkim.ok && res.dmarc.ok;
  return { result: res, status: ok ? 'verified' : res.dkim.ok ? 'partial' : 'failed' };
}

export function registerApi(ctx: Ctx, core: Core, inbound: Inbound) {
  const { db, router: r, config } = ctx;
  const A = (req: Req) => req.auth!.accountId;

  // ---------- tracking (public) ----------
  const find = (uuid: string) => db.get<any>('SELECT id, account_id FROM messages WHERE uuid = ?', uuid);
  r.get('/t/o/:uuid.gif', (req, res) => {
    try {
      const m = find(req.params.uuid);
      if (m) core.recordEvent({ accountId: m.account_id, type: 'open', messageId: m.id, ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') });
    } catch (e: any) { ctx.log('open track', e.message); }
    res.send(200, GIF, { 'content-type': 'image/gif', 'cache-control': 'no-store, no-cache, must-revalidate', 'content-length': String(GIF.length) });
  }, { auth: 'none' });

  r.get('/t/c/:uuid/:linkId', (req, res) => {
    const m = find(req.params.uuid);
    const link = m && db.get<any>('SELECT * FROM message_links WHERE id = ? AND message_id = ?', req.params.linkId, m.id);
    if (!link) throw new HttpError(404, 'link not found');
    if (!/^(https?:|mailto:)/i.test(link.url)) throw new HttpError(400, 'unsupported link target');
    try { core.recordEvent({ accountId: m.account_id, type: 'click', messageId: m.id, data: { url: link.url, linkId: link.id }, ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') }); } catch (e: any) { ctx.log('click track', e.message); }
    res.redirect(link.url, 302);
  }, { auth: 'none' });

  // ---------- messages ----------
  r.get('/api/messages', (req) => {
    const q = req.query; const p = page(req);
    const w = ['m.account_id = ?']; const a: any[] = [A(req)];
    if (q.get('status')) { w.push('m.status = ?'); a.push(q.get('status')); }
    if (q.get('campaign')) { w.push('m.campaign_id = ?'); a.push(Number(q.get('campaign'))); }
    if (q.get('source')) { w.push('m.source = ?'); a.push(q.get('source')); }
    if (q.get('to')) { w.push('m.to_email LIKE ?'); a.push('%' + q.get('to')!.toLowerCase() + '%'); }
    if (q.get('q')) { w.push('(m.to_email LIKE ? OR m.from_email LIKE ? OR m.subject LIKE ?)'); const l = `%${q.get('q')}%`; a.push(l, l, l); }
    const where = w.join(' AND ');
    const total = db.get<any>(`SELECT COUNT(*) c FROM messages m WHERE ${where}`, ...a)!.c;
    const items = db.all<any>(`SELECT m.id,m.uuid,m.source,m.campaign_id,m.variant_id,m.workflow_id,m.contact_id,m.custom_id,m.to_email,m.to_name,m.from_email,m.from_name,m.cc,m.bcc,m.reply_to,m.subject,m.status,m.error,m.attempts,m.track_opens,m.track_clicks,m.next_attempt_at,m.created_at,m.sent_at,
      (SELECT COUNT(*) FROM events e WHERE e.message_id = m.id AND e.type = 'open') AS opens,
      (SELECT COUNT(*) FROM events e WHERE e.message_id = m.id AND e.type = 'click') AS clicks
      FROM messages m WHERE ${where} ORDER BY m.id DESC LIMIT ? OFFSET ?`, ...a, p.limit, p.offset).map((m) => messageRow(m));
    return { items, total };
  });

  r.get('/api/messages/:id', (req) => {
    const m = db.get<any>('SELECT * FROM messages WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!m) throw new HttpError(404, 'message not found');
    const events = db.all<any>('SELECT * FROM events WHERE message_id = ? ORDER BY id', m.id).map((e) => ({ ...e, data: parseJson(e.data, null) }));
    const links = db.all<any>('SELECT l.id, l.url, (SELECT COUNT(*) FROM events e WHERE e.message_id = l.message_id AND e.type = \'click\' AND json_extract(e.data, \'$.linkId\') = l.id) AS clicks FROM message_links l WHERE l.message_id = ?', m.id);
    let hint = '';
    if (m.error && ['failed', 'bounced', 'queued'].includes(m.status)) {
      const st = /^(\w+):/.exec(m.error)?.[1];
      hint = hintFor(core.relaySettings(A(req)), st === 'mail' ? 'sender' : st ?? 'connect', m.error, m.from_email);
    }
    return { ...messageRow(m, true), html: m.html, text: m.text, events, links, hint };
  });

  r.post('/api/messages/:id/retry', (req) => {
    const m = db.get<any>('SELECT * FROM messages WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!m) throw new HttpError(404, 'message not found');
    if (['sandbox', 'blocked'].includes(m.status)) throw new HttpError(409, `cannot retry a ${m.status} message`);
    if (m.status === 'sending') throw new HttpError(409, 'message is being sent');
    db.run("UPDATE messages SET status = 'queued', attempts = 0, error = NULL, next_attempt_at = ? WHERE id = ?", nowIso(), m.id);
    core.kick();
    return { ok: true, id: m.id, status: 'queued' };
  });

  r.post('/api/messages/:id/simulate', (req) => {
    const m = db.get<any>('SELECT * FROM messages WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!m) throw new HttpError(404, 'message not found');
    const ev = String(req.body?.event ?? '');
    if (!['open', 'click', 'bounce', 'spam', 'unsub'].includes(ev)) throw new HttpError(400, 'event must be open|click|bounce|spam|unsub');
    let data: any = { simulated: true };
    if (ev === 'click') {
      const link = db.get<any>('SELECT * FROM message_links WHERE message_id = ? ORDER BY id LIMIT 1', m.id);
      if (!link) throw new HttpError(409, 'message has no tracked links');
      data = { ...data, url: link.url, linkId: link.id };
    }
    if (ev === 'bounce') data = { ...data, hard_bounce: req.body?.hard === false ? false : true, error: 'simulated bounce', comment: 'simulated bounce' };
    if (ev === 'unsub' && m.contact_id) { try { ctx.services.unsubscribeContact?.(A(req), m.contact_id, { reason: 'simulated' }); } catch { /* ignore */ } }
    const id = core.recordEvent({ accountId: A(req), type: ev, messageId: m.id, data, ip: req.ip, userAgent: 'mailforge-simulator' });
    return { ok: true, eventId: id };
  });

  /** saved relay settings, optionally overridden by a posted {host,port,secure,user,pass,allow_self_signed}. A masked/empty-masked password never overrides. */
  function resolveRelay(req: Req) {
    const saved = core.relaySettings(A(req));
    const o = req.body?.smtp ?? req.body ?? {};
    const has = (k: string) => o[k] !== undefined && o[k] !== null;
    const secure = String(has('secure') ? o.secure : saved.secure);
    const pass = has('pass') && o.pass !== '********' ? String(o.pass) : saved.pass;
    return {
      host: String(has('host') ? o.host : saved.host).trim(), port: Number(has('port') ? o.port : saved.port) || 587,
      secure: (['starttls', 'tls', 'none'].includes(secure) ? secure : 'starttls') as 'starttls' | 'tls' | 'none',
      user: String(has('user') ? o.user : saved.user).trim(), pass,
      allowSelfSigned: has('allow_self_signed') ? ['1', 'true', true, 1].includes(o.allow_self_signed) : saved.allowSelfSigned,
    };
  }

  r.post('/api/settings/test-smtp', async (req) => {
    need(req, 'editor');
    const cfg = resolveRelay(req);
    const from = String(req.body?.from ?? '').trim();
    const tmo = Math.min(30000, Math.max(300, Number(req.body?.timeoutMs) || 10000));
    const res = await probeSmtp(cfg, { timeoutMs: tmo, from: isEmail(from) ? from : (isEmail(cfg.user) && req.body?.checkSender ? cfg.user : undefined) });
    return { ok: res.ok, steps: res.steps, hint: res.hint, error: res.error ?? null };
  });

  r.post('/api/send-test', async (req) => {
    const b = req.body ?? {};
    const acct = A(req);
    const to = String(b.to ?? '').trim();
    const relayMode = (b.smtp ? 'relay' : getSetting(ctx, acct, 'delivery.mode', 'local')) === 'relay';
    const cfg = relayMode ? resolveRelay(req) : null;
    let from = String(b.from ?? '').trim();
    // relays (Gmail, Outlook, SES...) want From == authenticated user; use it unless an explicit different From was posted
    if (cfg && isEmail(cfg.user) && (!from || b.useSmtpUser)) from = cfg.user;
    if (!from) from = 'test@mailforge.local';
    if (!isEmail(to)) throw new HttpError(400, 'valid "to" required');
    if (!isEmail(from)) throw new HttpError(400, 'valid "from" required');
    const html = b.html ?? (b.text ? undefined : '<h1>It works</h1><p>This is a test message from Mailforge.</p>');
    const id = core.queueMessage({ accountId: acct, source: 'test', to: { email: to }, from: { email: from, name: b.fromName }, subject: String(b.subject ?? 'Mailforge test'), html, text: b.text ?? (html ? undefined : 'It works'), sendAt: b.wait ? '2999-01-01T00:00:00Z' : undefined });
    let m = db.get<any>('SELECT uuid, status FROM messages WHERE id = ?', id)!;
    if (!b.wait || m.status !== 'queued') return { id, uuid: m.uuid, status: m.status, from, error: null, hint: '', steps: [] };
    // synchronous delivery: claim the row so the worker ignores it, deliver once, report the real outcome
    db.run("UPDATE messages SET status = 'sending', next_attempt_at = ? WHERE id = ?", nowIso(), id);
    const steps: any[] = [];
    if (cfg) {
      const pr = await probeSmtp(cfg, { from, timeoutMs: Math.min(30000, Math.max(300, Number(b.timeoutMs) || 15000)) });
      steps.push(...pr.steps);
      if (!pr.ok) {
        db.run("UPDATE messages SET status = 'failed', attempts = 1, error = ?, next_attempt_at = NULL WHERE id = ?", pr.error, id);
        core.recordEvent({ accountId: acct, type: 'failed', messageId: id, data: { error: pr.error, hint: pr.hint } });
        return { id, uuid: m.uuid, status: 'failed', from, error: pr.error, hint: pr.hint, steps };
      }
    }
    await core.deliver(id, { noRetry: true, relay: cfg ?? undefined });
    m = db.get<any>('SELECT uuid, status, error FROM messages WHERE id = ?', id)!;
    const err = m.error ?? null;
    if (!err && cfg) steps.push({ step: 'send', ok: true, detail: 'message accepted by the relay' });
    if (err) steps.push({ step: 'send', ok: false, detail: err });
    return { id, uuid: m.uuid, status: m.status, from, error: err, hint: err ? hintFor(cfg ?? {}, /^(\w+):/.exec(err)?.[1] === 'mail' ? 'sender' : /^(\w+):/.exec(err)?.[1], err, from) : '', steps };
  });

  // ---------- stats ----------
  function eventFilter(req: Req, alias = 'e') {
    const w = [`${alias}.account_id = ?`]; const a: any[] = [A(req)];
    const f = req.query.get('from'), t = req.query.get('to'), c = req.query.get('campaign');
    if (f) { w.push(`${alias}.created_at >= ?`); a.push(f.length <= 10 ? f + ' 00:00:00' : f.replace('T', ' ').slice(0, 19)); }
    if (t) { w.push(`${alias}.created_at <= ?`); a.push(t.length <= 10 ? t + ' 23:59:59' : t.replace('T', ' ').slice(0, 19)); }
    if (c) { w.push(`${alias}.campaign_id = ?`); a.push(Number(c)); }
    return { where: w.join(' AND '), args: a };
  }
  const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 10000) / 100 : 0);

  r.get('/api/stats/overview', (req) => {
    const f = eventFilter(req);
    const rows = db.all<any>(`SELECT e.type, COUNT(*) n, COUNT(DISTINCT e.message_id) u FROM events e WHERE ${f.where} GROUP BY e.type`, ...f.args);
    const g = (t: string, uniq = false) => { const x = rows.find((y) => y.type === t); return x ? (uniq ? x.u : x.n) : 0; };
    const totals = { sent: g('sent'), delivered: g('delivered'), opened: g('open', true), clicked: g('click', true), bounced: g('bounce'), blocked: g('blocked'), unsubscribed: g('unsub'), spam: g('spam'), failed: g('failed') };
    const denom = totals.delivered || totals.sent;
    const fmt = req.query.get('group') === 'hour' ? '%Y-%m-%d %H:00' : '%Y-%m-%d';
    const series = db.all<any>(`SELECT strftime('${fmt}', e.created_at) t,
      SUM(e.type = 'sent') sent, COUNT(DISTINCT CASE WHEN e.type = 'open' THEN e.message_id END) opened,
      COUNT(DISTINCT CASE WHEN e.type = 'click' THEN e.message_id END) clicked, SUM(e.type = 'bounce') bounced
      FROM events e WHERE ${f.where} GROUP BY t ORDER BY t`, ...f.args).map((s) => ({ t: s.t, sent: s.sent ?? 0, opened: s.opened ?? 0, clicked: s.clicked ?? 0, bounced: s.bounced ?? 0 }));
    return { totals, openRate: pct(totals.opened, denom), clickRate: pct(totals.clicked, denom), bounceRate: pct(totals.bounced, totals.sent || denom), series };
  });

  r.get('/api/stats/links', (req) => {
    const f = eventFilter(req);
    const rows = db.all<any>(`SELECT e.message_id, e.data FROM events e WHERE ${f.where} AND e.type = 'click'`, ...f.args);
    const map = new Map<string, { url: string; clicks: number; msgs: Set<number> }>();
    for (const x of rows) {
      const url = parseJson<any>(x.data, {}).url; if (!url) continue;
      const o = map.get(url) ?? { url, clicks: 0, msgs: new Set<number>() };
      o.clicks++; o.msgs.add(x.message_id); map.set(url, o);
    }
    return [...map.values()].map((o) => ({ url: o.url, clicks: o.clicks, uniqueClicks: o.msgs.size })).sort((a, b) => b.clicks - a.clicks);
  });

  r.get('/api/stats/domains', (req) => db.all(`SELECT substr(m.to_email, instr(m.to_email, '@') + 1) AS domain, COUNT(*) AS messages,
      SUM(m.status IN ('sent','delivered')) AS delivered, SUM(m.status = 'bounced') AS bounced,
      (SELECT COUNT(DISTINCT e.message_id) FROM events e JOIN messages m2 ON m2.id = e.message_id WHERE e.type = 'open' AND m2.account_id = m.account_id AND substr(m2.to_email, instr(m2.to_email, '@') + 1) = substr(m.to_email, instr(m.to_email, '@') + 1)) AS opened
    FROM messages m WHERE m.account_id = ? GROUP BY domain ORDER BY messages DESC LIMIT 25`, A(req)));

  // ---------- senders ----------
  const confirmMessage = (accountId: number, s: any) => {
    const url = `${config.baseUrl}/api/senders/verify/${s.token}`;
    return core.queueMessage({
      accountId, source: 'test', to: { email: s.email, name: s.name }, from: { email: 'noreply@mailforge.local', name: 'Mailforge' },
      subject: 'Confirm your sender address', localOnly: true, trackClicks: false, trackOpens: false,
      html: `<p>Confirm that <b>${esc(s.email)}</b> may be used as a sender address in Mailforge.</p><p><a href="${url}">Confirm sender</a></p><p>${url}</p>`,
      text: `Confirm that ${s.email} may be used as a sender address:\n${url}\n`,
    });
  };
  const senderJson = (s: any) => ({ id: s.id, email: s.email, name: s.name, status: s.status, created_at: s.created_at });
  r.get('/api/senders', (req) => db.all<any>('SELECT * FROM senders WHERE account_id = ? ORDER BY id', A(req)).map(senderJson));
  r.post('/api/senders', (req) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, 'valid email required');
    if (db.get('SELECT 1 FROM senders WHERE account_id = ? AND email = ?', A(req), email)) throw new HttpError(409, 'sender already exists');
    const force = req.body?.force === true && ['admin', 'owner'].includes(req.auth!.role);
    const id = db.run('INSERT INTO senders (account_id, email, name, status, token) VALUES (?,?,?,?,?)', A(req), email, String(req.body?.name ?? ''), force ? 'verified' : 'pending', token(16)).lastInsertRowid;
    const s = db.get<any>('SELECT * FROM senders WHERE id = ?', id);
    if (!force) confirmMessage(A(req), s);
    return senderJson(s);
  });
  r.delete('/api/senders/:id', (req) => { db.run('DELETE FROM senders WHERE id = ? AND account_id = ?', req.params.id, A(req)); return { ok: true }; });
  r.post('/api/senders/:id/verify', (req) => {
    const s = db.get<any>('SELECT * FROM senders WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!s) throw new HttpError(404, 'sender not found');
    if (req.body?.force) { need(req, 'admin'); db.run("UPDATE senders SET status = 'verified' WHERE id = ?", s.id); return { ...senderJson(s), status: 'verified' }; }
    if (req.body?.token) {
      if (req.body.token !== s.token) throw new HttpError(400, 'invalid token');
      db.run("UPDATE senders SET status = 'verified' WHERE id = ?", s.id); return { ...senderJson(s), status: 'verified' };
    }
    confirmMessage(A(req), s);
    return { ...senderJson(s), note: 'confirmation message re-sent' };
  });
  r.get('/api/senders/verify/:token', (req, res) => {
    const s = db.get<any>('SELECT * FROM senders WHERE token = ?', req.params.token);
    if (!s) return res.html('<!doctype html><meta charset=utf-8><title>Mailforge</title><body style="font-family:system-ui;padding:3rem"><h2>Link invalid or expired</h2>', 404);
    db.run("UPDATE senders SET status = 'verified' WHERE id = ?", s.id);
    res.html(`<!doctype html><meta charset=utf-8><title>Sender verified</title><body style="font-family:system-ui;padding:3rem"><h2>Sender verified</h2><p>${esc(s.email)} can now be used as a sender.</p>`);
  }, { auth: 'none' });

  // ---------- domains ----------
  r.get('/api/domains', (req) => db.all<any>('SELECT * FROM domains WHERE account_id = ? ORDER BY id', A(req)).map((d: any) => domainJson(d, relayHostOf(ctx, A(req)))));
  r.post('/api/domains', (req) => {
    // accept what people paste: "https://www.Example.com/", "@example.com", "example.com."
    const domain = String(req.body?.domain ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^.*@/, '').replace(/^www\./, '').replace(/[/?#].*$/, '').replace(/\.$/, '');
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) throw new HttpError(400, 'valid domain required');
    if (db.get('SELECT 1 FROM domains WHERE account_id = ? AND domain = ?', A(req), domain)) throw new HttpError(409, 'domain already exists');
    const k = generateDkimKeys();
    const id = db.run('INSERT INTO domains (account_id, domain, dkim_private, dkim_public) VALUES (?,?,?,?)', A(req), domain, k.privatePem, k.publicB64).lastInsertRowid;
    return domainJson(db.get('SELECT * FROM domains WHERE id = ?', id), relayHostOf(ctx, A(req)));
  });
  r.delete('/api/domains/:id', (req) => { db.run('DELETE FROM domains WHERE id = ? AND account_id = ?', req.params.id, A(req)); return { ok: true }; });
  r.get('/api/domains/:id/records', (req) => {
    const d = db.get<any>('SELECT * FROM domains WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!d) throw new HttpError(404, 'domain not found');
    return domainRecords(d, relayHostOf(ctx, A(req)));
  });
  r.get('/api/domains/:id/nameservers', async (req) => {
    const d = db.get<any>('SELECT * FROM domains WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!d) throw new HttpError(404, 'domain not found');
    return nameservers(d.domain);
  });
  r.post('/api/domains/:id/check', async (req) => {
    const d = db.get<any>('SELECT * FROM domains WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!d) throw new HttpError(404, 'domain not found');
    let out: { result: any; status: string };
    if (req.body?.force) { need(req, 'admin'); out = { result: { forced: true }, status: 'verified' }; }
    else out = await checkDomain(d, relayHostOf(ctx, A(req)));
    db.run('UPDATE domains SET status = ?, checked_at = ?, check_result = ? WHERE id = ?', out.status, nowIso(), JSON.stringify(out.result), d.id);
    return domainJson(db.get('SELECT * FROM domains WHERE id = ?', d.id), relayHostOf(ctx, A(req)));
  });

  // ---------- webhooks ----------
  const hookJson = (h: any) => ({ ...h, active: !!h.active });
  const checkUrl = (u: any) => { try { const x = new URL(String(u)); if (!/^https?:$/.test(x.protocol)) throw 0; } catch { throw new HttpError(400, 'valid http(s) url required'); } };
  r.get('/api/webhooks', (req) => db.all<any>('SELECT * FROM webhooks WHERE account_id = ? ORDER BY id', A(req)).map(hookJson));
  r.post('/api/webhooks', (req) => {
    checkUrl(req.body?.url);
    const id = db.run('INSERT INTO webhooks (account_id, url, event_type, secret) VALUES (?,?,?,?)', A(req), req.body.url, String(req.body.event_type || '*'), req.body.secret || token(18)).lastInsertRowid;
    return hookJson(db.get('SELECT * FROM webhooks WHERE id = ?', id));
  });
  const ownHook = (req: Req) => { const h = db.get<any>('SELECT * FROM webhooks WHERE id = ? AND account_id = ?', req.params.id, A(req)); if (!h) throw new HttpError(404, 'webhook not found'); return h; };
  r.patch('/api/webhooks/:id', (req) => {
    const h = ownHook(req); const b = req.body ?? {};
    if (b.url !== undefined) checkUrl(b.url);
    db.run('UPDATE webhooks SET url = ?, event_type = ?, secret = ?, active = ? WHERE id = ?', b.url ?? h.url, b.event_type ?? h.event_type, b.secret ?? h.secret, b.active === undefined ? h.active : b.active, h.id);
    return hookJson(db.get('SELECT * FROM webhooks WHERE id = ?', h.id));
  });
  r.delete('/api/webhooks/:id', (req) => { const h = ownHook(req); db.run('DELETE FROM webhooks WHERE id = ?', h.id); return { ok: true }; });
  r.post('/api/webhooks/:id/test', async (req) => {
    const h = ownHook(req);
    const payload = JSON.stringify({ event: 'test', time: Math.floor(Date.now() / 1000), MessageID: 0, email: 'test@example.com', campaign_id: null, customcampaign: '', CustomID: '', Payload: '' });
    const did = db.run("INSERT INTO webhook_deliveries (webhook_id, status, payload) VALUES (?, 'sending', ?)", h.id, payload).lastInsertRowid;
    try {
      const x = await core.postJson(h.url, payload, { 'X-Mailforge-Signature': core.sign(h.secret ?? '', payload), 'X-Mailforge-Event': 'test' });
      const ok = x.code >= 200 && x.code < 300;
      db.run('UPDATE webhook_deliveries SET status = ?, attempts = 1, response_code = ?, response_body = ? WHERE id = ?', ok ? 'delivered' : 'failed', x.code, x.body, did);
      return { ok, status: x.code, body: x.body, deliveryId: did };
    } catch (e: any) {
      db.run("UPDATE webhook_deliveries SET status = 'failed', attempts = 1, response_body = ? WHERE id = ?", e.message, did);
      return { ok: false, error: e.message, deliveryId: did };
    }
  });
  r.get('/api/webhooks/:id/deliveries', (req) => {
    const h = ownHook(req); const p = page(req);
    const total = db.get<any>('SELECT COUNT(*) c FROM webhook_deliveries WHERE webhook_id = ?', h.id)!.c;
    const items = db.all<any>('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', h.id, p.limit, p.offset).map((d) => ({ ...d, payload: parseJson(d.payload, null) }));
    return { items, total };
  });

  // ---------- parse routes + inbound ----------
  r.get('/api/parse-routes', (req) => db.all('SELECT * FROM parse_routes WHERE account_id = ? ORDER BY id', A(req)));
  r.post('/api/parse-routes', (req) => {
    const address = String(req.body?.address ?? '').trim().toLowerCase();
    if (!/^(\*|[^\s@]+)@[^\s@]+\.[^\s@]+$/.test(address)) throw new HttpError(400, 'address must be user@domain or *@domain');
    checkUrl(req.body?.url);
    if (db.get('SELECT 1 FROM parse_routes WHERE lower(address) = ?', address)) throw new HttpError(409, 'address already routed');
    const id = db.run('INSERT INTO parse_routes (account_id, address, url) VALUES (?,?,?)', A(req), address, req.body.url).lastInsertRowid;
    return db.get('SELECT * FROM parse_routes WHERE id = ?', id);
  });
  r.delete('/api/parse-routes/:id', (req) => { db.run('DELETE FROM parse_routes WHERE id = ? AND account_id = ?', req.params.id, A(req)); return { ok: true }; });
  r.get('/api/inbound', (req) => {
    const p = page(req);
    const total = db.get<any>('SELECT COUNT(*) c FROM inbound_messages WHERE account_id = ?', A(req))!.c;
    const items = db.all<any>('SELECT id, route_id, from_email, to_email, subject, text, html, headers, delivered, created_at FROM inbound_messages WHERE account_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', A(req), p.limit, p.offset)
      .map((x) => ({ ...x, headers: parseJson(x.headers, {}), delivered: x.delivered === 1 }));
    return { items, total };
  });
  r.post('/api/inbound/simulate', (req) => {
    const b = req.body ?? {};
    if (!isEmail(b.to)) throw new HttpError(400, 'valid "to" required');
    const route = db.get<any>('SELECT account_id FROM parse_routes WHERE lower(address) = ? OR lower(address) = ?', String(b.to).toLowerCase(), '*@' + String(b.to).toLowerCase().split('@')[1]);
    if (!route || route.account_id !== A(req)) throw new HttpError(404, 'no parse route matches this address');
    const res = inbound.receive({ from: String(b.from ?? 'sender@example.com'), to: b.to, subject: String(b.subject ?? ''), text: String(b.text ?? ''), html: b.html ? String(b.html) : '', headers: { from: String(b.from ?? ''), to: b.to, subject: String(b.subject ?? '') } });
    return { ok: true, ...res };
  });

  // ---------- SSE mailbox ----------
  r.get('/api/mailbox/stream', (req, res) => {
    const acct = A(req);
    res.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.sent = true;
    res.raw.write(': connected\n\n');
    const onMsg = (e: any) => { if (e.accountId === acct) res.raw.write(`data: ${JSON.stringify(e.message)}\n\n`); };
    const onUpd = (e: any) => { if (e.accountId === acct) res.raw.write(`event: update\ndata: ${JSON.stringify(e.update)}\n\n`); };
    core.mailbox.on('message', onMsg); core.mailbox.on('update', onUpd);
    const hb = setInterval(() => res.raw.write(': ping\n\n'), 25000);
    req.raw.on('close', () => { clearInterval(hb); core.mailbox.off('message', onMsg); core.mailbox.off('update', onUpd); });
  });
}
