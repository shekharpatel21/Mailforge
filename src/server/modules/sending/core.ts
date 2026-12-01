// Sending service layer: queueMessage, recordEvent, delivery worker, webhook delivery.
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { createHmac } from 'node:crypto';
import type { Ctx, QueueInput } from '../../core/types.ts';
import { HttpError } from '../../core/types.ts';
import { getSetting } from '../../core/auth.ts';
import { addSeconds, isEmail, nowIso, parseJson, token } from '../../core/util.ts';
import { buildMime, htmlToText } from './mime.ts';
import { dkimSign } from './dkim.ts';
import { smtpSend, SmtpError } from './smtp-client.ts';
import { hintFor } from './smtp-probe.ts';

export type QueueInputX = QueueInput & { eventPayload?: string; customCampaign?: string; localOnly?: boolean };
export const BACKOFF = [60, 300, 1800, 7200];
export const MAX_ATTEMPTS = 5;
const WEBHOOK_BACKOFF = [10, 60, 300];
const WEBHOOK_MAX = 4;

export const toDbTime = (iso?: string): string => {
  if (!iso) return nowIso();
  const d = new Date(iso);
  return isNaN(d.getTime()) ? nowIso() : d.toISOString().replace('T', ' ').slice(0, 19);
};

export function createCore(ctx: Ctx) {
  const { db, config } = ctx;
  const base = config.baseUrl;
  const mailbox = new EventEmitter();
  mailbox.setMaxListeners(500);
  const scale = Number(process.env.MF_RETRY_SCALE ?? 1) || 1;
  const bound = (s: number) => Math.max(1, Math.round(s / scale));

  // ---------- sender enforcement ----------
  function checkSender(accountId: number, email: string): void {
    const senders = db.all<any>("SELECT email FROM senders WHERE account_id = ? AND status = 'verified'", accountId);
    const domains = db.all<any>("SELECT domain FROM domains WHERE account_id = ? AND status = 'verified'", accountId);
    if (!senders.length && !domains.length) return;
    const e = email.toLowerCase();
    if (senders.some((s) => s.email.toLowerCase() === e) || domains.some((d) => e.endsWith('@' + d.domain.toLowerCase()))) return;
    throw new HttpError(403, `sender ${email} is not a verified sender or domain`);
  }

  // ---------- link tracking ----------
  function rewriteLinks(html: string, messageId: number, uuid: string): string {
    const seen = new Map<string, number>();
    return html.replace(/(<a\b[^>]*?\bhref\s*=\s*)(["'])(.*?)\2/gis, (full, pre, q, href) => {
      const url = href.replace(/&amp;/g, '&').trim();
      if (!/^https?:\/\//i.test(url) || url.includes('{{') || /\/(unsubscribe|preferences|confirm)\//.test(url)) return full;
      let id = seen.get(url);
      if (!id) { id = db.run('INSERT INTO message_links (message_id, url) VALUES (?,?)', messageId, url).lastInsertRowid; seen.set(url, id); }
      return `${pre}${q}${base}/t/c/${uuid}/${id}${q}`;
    });
  }

  // ---------- queueMessage ----------
  function queueMessage(input: QueueInputX): number {
    const to = { email: String(input.to?.email ?? '').trim().toLowerCase(), name: input.to?.name ?? '' };
    const from = { email: String(input.from?.email ?? '').trim().toLowerCase(), name: input.from?.name ?? '' };
    if (!isEmail(to.email)) throw new Error(`invalid recipient: ${input.to?.email}`);
    if (!isEmail(from.email)) throw new Error(`invalid sender: ${input.from?.email}`);
    const acct = input.accountId;
    const uuid = token(16);
    const sandbox = !!input.sandbox || ['1', 'true'].includes(getSetting(ctx, acct, 'sandbox'));
    let suppressed = false;
    try { suppressed = !!ctx.services.isSuppressed?.(acct, to.email); } catch { /* contacts module unavailable */ }
    const status = suppressed ? 'blocked' : sandbox ? 'sandbox' : 'queued';

    let html = input.html ?? '';
    let text = input.text ?? '';
    const unsubUrl = input.unsubscribeToken ? `${base}/unsubscribe/${input.unsubscribeToken}?m=${uuid}` : '';
    const repl = (s: string) => s.replace(/\{\{\s*unsubscribe\s*\}\}/g, unsubUrl || '#');
    html = repl(html); text = repl(text);
    if (!text && html) text = htmlToText(html);

    const headers: Record<string, any> = { ...(input.headers ?? {}) };
    if (unsubUrl) {
      headers['List-Unsubscribe'] = `<${unsubUrl}>`;
      headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }
    headers['X-Mailforge-Message'] = uuid;
    headers.__meta = { eventPayload: input.eventPayload ?? '', customCampaign: input.customCampaign ?? '', ...(input.localOnly ? { localOnly: true } : {}) };
    const trackOpens = input.trackOpens !== false, trackClicks = input.trackClicks !== false;

    const id = db.tx(() => {
      const mid = db.run(
        `INSERT INTO messages (account_id, uuid, source, campaign_id, variant_id, workflow_id, contact_id, custom_id, to_email, to_name,
          from_email, from_name, cc, bcc, reply_to, subject, html, text, headers, attachments, track_opens, track_clicks, status, next_attempt_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        acct, uuid, input.source ?? 'api', input.campaignId ?? null, input.variantId ?? null, input.workflowId ?? null, input.contactId ?? null,
        input.customId ?? null, to.email, to.name, from.email, from.name,
        input.cc?.length ? JSON.stringify(input.cc) : null, input.bcc?.length ? JSON.stringify(input.bcc) : null, input.replyTo ?? null,
        input.subject ?? '', '', text, JSON.stringify(headers), input.attachments?.length ? JSON.stringify(input.attachments) : null,
        trackOpens, trackClicks, status, toDbTime(input.sendAt)).lastInsertRowid;
      if (html) {
        if (trackClicks) {
          html = rewriteLinks(html, mid, uuid);
        }
        if (trackOpens) {
          const pixel = `<img src="${base}/t/o/${uuid}.gif" width="1" height="1" alt="" style="display:none;border:0">`;
          html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, pixel + '</body>') : html + pixel;
        }
        db.run('UPDATE messages SET html = ? WHERE id = ?', html, mid);
      }
      return mid;
    });
    if (suppressed) recordEvent({ accountId: acct, type: 'blocked', messageId: id, data: { reason: 'suppressed' } });
    mailbox.emit('message', { accountId: acct, message: { id, uuid, source: input.source, to_email: to.email, to_name: to.name, from_email: from.email, subject: input.subject ?? '', status, created_at: nowIso() } });
    if (status === 'queued') kick();
    return id;
  }

  // ---------- events + webhooks ----------
  function messageMeta(m: any) { return parseJson<any>(m?.headers, {}).__meta ?? {}; }

  function recordEvent(e: { accountId: number; type: string; messageId?: number; campaignId?: number; variantId?: number; contactId?: number; data?: any; ip?: string; userAgent?: string }): number {
    const msg: any = e.messageId ? db.get('SELECT * FROM messages WHERE id = ? AND account_id = ?', e.messageId, e.accountId) : undefined;
    const campaignId = e.campaignId ?? msg?.campaign_id ?? null;
    const variantId = e.variantId ?? msg?.variant_id ?? null;
    const contactId = e.contactId ?? msg?.contact_id ?? null;
    const id = db.run('INSERT INTO events (account_id, message_id, campaign_id, variant_id, contact_id, type, data, ip, user_agent) VALUES (?,?,?,?,?,?,?,?,?)',
      e.accountId, msg?.id ?? e.messageId ?? null, campaignId, variantId, contactId, e.type, e.data === undefined ? null : JSON.stringify(e.data), e.ip ?? null, e.userAgent ?? null).lastInsertRowid;
    const hard = e.type === 'bounce' && e.data?.hard_bounce !== false && e.data?.hard_bounce !== 0;
    if (msg && e.type === 'bounce' && hard) db.run("UPDATE messages SET status = 'bounced', error = COALESCE(?, error) WHERE id = ?", e.data?.error ?? null, msg.id);
    try {
      ctx.bus.emit('message.event', { accountId: e.accountId, type: e.type, messageId: msg?.id ?? e.messageId, campaignId, variantId, contactId, data: e.data });
    } catch (err: any) { ctx.log('message.event listener error', err?.message); }
    try {
      if (hard && msg) ctx.services.markContactBounced?.(e.accountId, msg.to_email, String(e.data?.error ?? 'hard bounce'));
      if (e.type === 'spam' && contactId) ctx.services.unsubscribeContact?.(e.accountId, contactId, { reason: 'spam' });
    } catch (err: any) { ctx.log('contacts hook error', err?.message); }
    if (msg) mailbox.emit('update', { accountId: e.accountId, update: { id: msg.id, uuid: msg.uuid, event: e.type } });
    enqueueWebhooks(e.accountId, id, e.type, msg, { campaignId, contactId, data: e.data, ip: e.ip, userAgent: e.userAgent });
    return id;
  }

  function webhookPayload(type: string, msg: any, x: { campaignId?: any; contactId?: any; data?: any; ip?: string; userAgent?: string }) {
    const meta = messageMeta(msg);
    const d = x.data && typeof x.data === 'object' ? x.data : {};
    return {
      ...d,
      event: type, time: Math.floor(Date.now() / 1000), MessageID: msg?.id ?? null, Message_GUID: msg?.uuid ?? null,
      email: msg?.to_email ?? d.email ?? '', campaign_id: x.campaignId ?? null, mj_campaign_id: x.campaignId ?? null, mj_contact_id: x.contactId ?? null,
      customcampaign: meta.customCampaign ?? '', CustomID: msg?.custom_id ?? '', Payload: meta.eventPayload ?? '',
      ip: x.ip ?? d.ip ?? '', geo: '', agent: x.userAgent ?? d.userAgent ?? '',
      ...(d.url ? { url: d.url } : {}),
    };
  }

  function enqueueWebhooks(accountId: number, eventId: number, type: string, msg: any, x: any) {
    const hooks = db.all<any>('SELECT * FROM webhooks WHERE account_id = ? AND active = 1', accountId);
    let payload: string | undefined;
    for (const h of hooks) {
      const types = String(h.event_type || '*').split(',').map((s) => s.trim());
      if (!types.includes('*') && !types.includes(type)) continue;
      payload ??= JSON.stringify(webhookPayload(type, msg, x));
      db.run("INSERT INTO webhook_deliveries (webhook_id, event_id, status, payload, next_attempt_at) VALUES (?,?, 'pending', ?, ?)", h.id, eventId, payload, nowIso());
    }
    if (payload) kick();
  }

  function postJson(url: string, body: string, headers: Record<string, string>, timeoutMs = 10000): Promise<{ code: number; body: string }> {
    return new Promise((resolve, reject) => {
      let u: URL;
      try { u = new URL(url); } catch { return reject(new Error('invalid url')); }
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.request(u, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'user-agent': 'Mailforge/0.1', ...headers }, timeout: timeoutMs }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => { if (chunks.length < 64) chunks.push(c); });
        res.on('end', () => resolve({ code: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8').slice(0, 2000) }));
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end(body);
    });
  }

  const sign = (secret: string, body: string) => 'sha256=' + createHmac('sha256', secret ?? '').update(body).digest('hex');

  async function attemptWebhook(d: any): Promise<void> {
    const h = db.get<any>('SELECT * FROM webhooks WHERE id = ?', d.webhook_id);
    const attempts = d.attempts + 1;
    if (!h) { db.run("UPDATE webhook_deliveries SET status = 'failed' WHERE id = ?", d.id); return; }
    try {
      const r = await postJson(h.url, d.payload, { 'X-Mailforge-Signature': sign(h.secret ?? '', d.payload), 'X-Mailforge-Event': String(parseJson<any>(d.payload, {}).event ?? '') });
      if (r.code >= 200 && r.code < 300) {
        db.run("UPDATE webhook_deliveries SET status = 'delivered', attempts = ?, response_code = ?, response_body = ?, next_attempt_at = NULL WHERE id = ?", attempts, r.code, r.body, d.id);
        return;
      }
      throw Object.assign(new Error(`HTTP ${r.code}`), { code: r.code, body: r.body });
    } catch (e: any) {
      const code = typeof e.code === 'number' ? e.code : null;
      if (attempts >= WEBHOOK_MAX) db.run("UPDATE webhook_deliveries SET status = 'failed', attempts = ?, response_code = ?, response_body = ?, next_attempt_at = NULL WHERE id = ?", attempts, code, e.body ?? e.message, d.id);
      else db.run("UPDATE webhook_deliveries SET status = 'pending', attempts = ?, response_code = ?, response_body = ?, next_attempt_at = ? WHERE id = ?", attempts, code, e.body ?? e.message, addSeconds(bound(WEBHOOK_BACKOFF[attempts - 1] ?? 300)), d.id);
    }
  }

  // ---------- delivery ----------
  function relaySettings(acct: number) {
    const g = (k: string) => getSetting(ctx, acct, k);
    return { host: g('smtp.host'), port: Number(g('smtp.port')) || 587, secure: (g('smtp.secure') || 'starttls') as any, user: g('smtp.user'), pass: g('smtp.pass'), allowSelfSigned: ['1', 'true'].includes(g('smtp.allow_self_signed')) };
  }

  /** Build the exact wire message for a stored row (DKIM signed when a key exists for the From domain). */
  function buildRaw(m: any): string {
    const headers = parseJson<Record<string, any>>(m.headers, {});
    const atts = parseJson<any[]>(m.attachments, []);
    const cc = parseJson<any[]>(m.cc, []);
    let raw = buildMime({
      from: { email: m.from_email, name: m.from_name }, to: [{ email: m.to_email, name: m.to_name }], cc, replyTo: m.reply_to ?? undefined,
      subject: m.subject, html: m.html || undefined, text: m.text || undefined, headers, attachments: atts, messageId: `${m.uuid}@${m.from_email.split('@')[1]}`,
    });
    const dom = m.from_email.split('@')[1];
    const d = db.get<any>('SELECT * FROM domains WHERE account_id = ? AND domain = ? AND dkim_private IS NOT NULL', m.account_id, dom);
    if (d) { try { raw = dkimSign(raw, { domain: d.domain, selector: d.dkim_selector, privateKey: d.dkim_private }); } catch (e: any) { ctx.log('dkim error', e.message); } }
    return raw;
  }

  async function deliver(id: number, opts: { noRetry?: boolean; relay?: any } = {}): Promise<void> {
    const m = db.get<any>('SELECT * FROM messages WHERE id = ?', id);
    if (!m) return;
    const noRetry = opts.noRetry || m.source === 'test';
    const attempts = m.attempts + 1;
    const mode = getSetting(ctx, m.account_id, 'delivery.mode', 'local');
    if (mode !== 'relay' || messageMeta(m).localOnly) {
      db.run("UPDATE messages SET status = 'delivered', attempts = ?, sent_at = ?, error = NULL WHERE id = ?", attempts, nowIso(), id);
      recordEvent({ accountId: m.account_id, type: 'sent', messageId: id, data: { mode: 'local' } });
      recordEvent({ accountId: m.account_id, type: 'delivered', messageId: id, data: { mode: 'local' } });
      return;
    }
    const rs = opts.relay ?? relaySettings(m.account_id);
    try {
      if (!rs.host) throw new SmtpError('relay not configured (smtp.host)', false, undefined, 'config');
      const rcpts = [m.to_email, ...parseJson<any[]>(m.cc, []).map((x) => x.email), ...parseJson<any[]>(m.bcc, []).map((x) => x.email)];
      const r = await smtpSend({ host: rs.host, port: rs.port, secure: rs.secure, user: rs.user || undefined, pass: rs.pass || undefined, from: m.from_email, rcpts, data: buildRaw(m), rejectUnauthorized: !rs.allowSelfSigned });
      db.run("UPDATE messages SET status = 'sent', attempts = ?, sent_at = ?, error = NULL WHERE id = ?", attempts, nowIso(), id);
      recordEvent({ accountId: m.account_id, type: 'sent', messageId: id, data: { mode: 'relay', response: r.response, rejected: r.rejected } });
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      const stage = e instanceof SmtpError ? (e.stage === 'mail' ? 'sender' : e.stage) : 'connect';
      if (e instanceof SmtpError && e.permanent && e.stage === 'rcpt') {
        db.run("UPDATE messages SET status = 'bounced', attempts = ?, error = ? WHERE id = ?", attempts, msg, id);
        recordEvent({ accountId: m.account_id, type: 'bounce', messageId: id, data: { hard_bounce: true, error: msg, error_related_to: 'recipient', comment: msg } });
      } else if (noRetry || attempts >= MAX_ATTEMPTS || (e instanceof SmtpError && e.permanent)) {
        // relay-level problem (sender rejected, bad config, etc): not the recipient's fault, do not hard-bounce the contact
        db.run("UPDATE messages SET status = 'failed', attempts = ?, error = ?, next_attempt_at = NULL WHERE id = ?", attempts, msg, id);
        recordEvent({ accountId: m.account_id, type: 'failed', messageId: id, data: { error: msg, attempts, hint: hintFor(rs, stage, msg, m.from_email) } });
      } else {
        db.run("UPDATE messages SET status = 'queued', attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?", attempts, msg, addSeconds(bound(BACKOFF[attempts - 1] ?? 7200)), id);
      }
    }
  }

  // ---------- worker ----------
  let busy = false, kicked: any = null, timer: any = null;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const due = db.all<any>("SELECT id FROM messages WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY id LIMIT 25", nowIso());
      const claimed = due.filter((r) => db.run("UPDATE messages SET status = 'sending' WHERE id = ? AND status = 'queued'", r.id).changes === 1);
      await Promise.all(claimed.map((r) => deliver(r.id).catch((e) => {
        ctx.log('deliver crash', e?.message);
        db.run("UPDATE messages SET status = 'queued', next_attempt_at = ? WHERE id = ? AND status = 'sending'", addSeconds(bound(60)), r.id);
      })));
      const wh = db.all<any>("SELECT * FROM webhook_deliveries WHERE status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY id LIMIT 25", nowIso());
      const w2 = wh.filter((r) => db.run("UPDATE webhook_deliveries SET status = 'sending' WHERE id = ? AND status = 'pending'", r.id).changes === 1);
      await Promise.all(w2.map((r) => attemptWebhook(r).catch(() => db.run("UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = ? WHERE id = ?", addSeconds(30), r.id))));
    } catch (e: any) { ctx.log('queue tick error', e?.message); }
    finally { busy = false; }
    // more mail due? keep draining now instead of waiting for the 1s timer
    try { if (db.get<any>("SELECT 1 x FROM messages WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) LIMIT 1", nowIso())) kick(); } catch { /* ignore */ }
  }
  function kick() { if (kicked) return; kicked = setTimeout(() => { kicked = null; tick(); }, 5); }
  function start() {
    db.run("UPDATE messages SET status = 'queued' WHERE status = 'sending'");
    db.run("UPDATE webhook_deliveries SET status = 'pending' WHERE status = 'sending'");
    timer = setInterval(tick, 1000);
    ctx.bus.on('shutdown', () => clearInterval(timer));
  }

  return { relaySettings, queueMessage, recordEvent, checkSender, deliver, buildRaw, mailbox, start, kick, postJson, sign, webhookPayload, bound, messageMeta, enqueueWebhooks };
}
export type Core = ReturnType<typeof createCore>;
