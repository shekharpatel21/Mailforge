// Mailjet-compatible endpoints: /v3.1/send, /v3/send, /v3/REST/*
import type { Ctx, Req, Res } from '../../core/types.ts';
import { HttpError } from '../../core/types.ts';
import { isEmail, nowIso, parseJson, token } from '../../core/util.ts';
import type { Core } from './core.ts';
import { page } from './api.ts';

const fallbackRender = (s: string, vars: Record<string, any>) =>
  s.replace(/\{\{\s*(?:var|data):([\w.]+)(?::"([^"]*)")?[^}]*\}\}|\[\[data:([\w.]+)(?::"([^"]*)")?\]\]/g, (_m, p1, d1, p2, d2) => {
    const path = (p1 ?? p2) as string; const def = d1 ?? d2 ?? '';
    const v = path.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), vars);
    return v === undefined || v === null || v === '' ? def : String(v);
  });

const trackFlag = (v: any) => (v === 'disabled' || v === false ? false : true);

interface Resolved { subject: string; html?: string; text?: string }

export function registerCompat(ctx: Ctx, core: Core) {
  const { db, router: r, config } = ctx;
  const A = (req: Req) => req.auth!.accountId;
  const href = (id: number) => `${config.baseUrl}/v3/REST/message/${id}`;
  const addr = (a: any) => (a && typeof a === 'object' ? { email: String(a.Email ?? a.email ?? '').trim(), name: a.Name ?? a.name ?? '' } : { email: String(a ?? '').trim(), name: '' });

  function render(accountId: number, m: any, to: { email: string; name?: string }): { r?: Resolved; errors: string[] } {
    const vars = { ...(m.Variables ?? {}), email: to.email, name: to.name ?? '' };
    const useTpl = m.TemplateID !== undefined && m.TemplateID !== null && m.TemplateID !== '';
    const lang = m.TemplateLanguage === true;
    if (useTpl) {
      if (!ctx.services.renderTemplate) return { errors: ['template service unavailable'] };
      const out = ctx.services.renderTemplate(accountId, { templateId: Number(m.TemplateID), html: m.HTMLPart, text: m.TextPart, subject: m.Subject }, vars);
      return { r: { subject: out.subject || m.Subject || '', html: out.html, text: out.text }, errors: out.errors ?? [] };
    }
    if (lang) {
      if (ctx.services.renderTemplate) {
        const out = ctx.services.renderTemplate(accountId, { html: m.HTMLPart, text: m.TextPart, subject: m.Subject }, vars);
        return { r: { subject: out.subject, html: out.html, text: out.text }, errors: out.errors ?? [] };
      }
      return { r: { subject: fallbackRender(m.Subject ?? '', vars), html: m.HTMLPart && fallbackRender(m.HTMLPart, vars), text: m.TextPart && fallbackRender(m.TextPart, vars) }, errors: [] };
    }
    return { r: { subject: m.Subject ?? '', html: m.HTMLPart, text: m.TextPart }, errors: [] };
  }

  function sendOne(req: Req, m: any, sandboxTop: boolean) {
    const errors: { ErrorCode: string; ErrorMessage: string }[] = [];
    const fail = (code: string, msg: string) => { errors.push({ ErrorCode: code, ErrorMessage: msg }); };
    const from = addr(m.From);
    if (!isEmail(from.email)) fail('mj-0004', 'Type mismatch. Expected type "email".');
    const toList = (Array.isArray(m.To) ? m.To : []).map(addr);
    if (!toList.length) fail('mj-0005', 'Property "To" is required and must contain at least one recipient.');
    for (const t of toList) if (!isEmail(t.email)) fail('mj-0004', `Invalid recipient email: ${t.email}`);
    const cc = (Array.isArray(m.Cc) ? m.Cc : []).map(addr), bcc = (Array.isArray(m.Bcc) ? m.Bcc : []).map(addr);
    for (const t of [...cc, ...bcc]) if (!isEmail(t.email)) fail('mj-0004', `Invalid recipient email: ${t.email}`);
    if (!m.TextPart && !m.HTMLPart && (m.TemplateID === undefined || m.TemplateID === null)) fail('mj-0007', 'At least "HTMLPart", "TextPart" or "TemplateID" must be provided.');
    if (isEmail(from.email)) { try { core.checkSender(A(req), from.email); } catch (e: any) { fail('mj-0013', e.message); } }
    if (errors.length) return { Status: 'error', CustomID: m.CustomID ?? '', To: [], Errors: errors };

    const atts: any[] = [];
    for (const a of Array.isArray(m.Attachments) ? m.Attachments : []) atts.push({ filename: a.Filename ?? 'file', contentType: a.ContentType ?? 'application/octet-stream', base64: a.Base64Content ?? '' });
    for (const a of Array.isArray(m.InlinedAttachments) ? m.InlinedAttachments : []) atts.push({ filename: a.Filename ?? 'inline', contentType: a.ContentType ?? 'application/octet-stream', base64: a.Base64Content ?? '', cid: a.ContentID ?? a.Filename });
    const sandbox = sandboxTop || m.SandboxMode === true;
    const out: any[] = [];
    const replyTo = m.ReplyTo ? addr(m.ReplyTo).email : undefined;
    let first = true;
    for (const t of toList) {
      const rr = render(A(req), m, t);
      if (!rr.r) { errors.push(...rr.errors.map((x) => ({ ErrorCode: 'mj-0010', ErrorMessage: x }))); continue; }
      if (rr.errors.length && m.TemplateErrorDeliver !== true) {
        errors.push(...rr.errors.map((x) => ({ ErrorCode: 'mj-0010', ErrorMessage: `Template error: ${x}` })));
        continue;
      }
      if (rr.errors.length) errors.push(...rr.errors.map((x) => ({ ErrorCode: 'mj-0010', ErrorMessage: `Template warning: ${x}` })));
      if (!rr.r.html && !rr.r.text) { errors.push({ ErrorCode: 'mj-0007', ErrorMessage: 'Rendered message has no content.' }); continue; }
      try {
        const id = core.queueMessage({
          accountId: A(req), source: 'api', to: t, from: { email: from.email, name: from.name }, cc: first ? cc : [], bcc: first ? bcc : [], replyTo,
          subject: rr.r.subject, html: rr.r.html, text: rr.r.text, headers: m.Headers && typeof m.Headers === 'object' ? m.Headers : undefined,
          attachments: atts.length ? atts : undefined, customId: m.CustomID, trackOpens: trackFlag(m.TrackOpens), trackClicks: trackFlag(m.TrackClicks),
          sandbox, eventPayload: m.EventPayload, customCampaign: m.CustomCampaign,
        });
        first = false;
        const row = db.get<any>('SELECT uuid FROM messages WHERE id = ?', id)!;
        out.push({ Email: t.email, MessageUUID: row.uuid, MessageID: id, MessageHref: href(id) });
      } catch (e: any) { errors.push({ ErrorCode: 'mj-0002', ErrorMessage: e.message }); }
    }
    const status = out.length && out.length === toList.length ? 'success' : 'error';
    return { Status: status, CustomID: m.CustomID ?? '', To: out, ...(errors.length ? { Errors: errors } : {}) };
  }

  r.post('/v3.1/send', (req, res) => {
    const msgs = req.body?.Messages;
    if (!Array.isArray(msgs) || !msgs.length) throw new HttpError(400, 'Messages array required');
    if (msgs.length > 100) throw new HttpError(400, 'Maximum 100 messages per call');
    const results = msgs.map((m: any) => { try { return sendOne(req, m ?? {}, req.body?.SandboxMode === true); } catch (e: any) { return { Status: 'error', Errors: [{ ErrorCode: 'mj-0002', ErrorMessage: e.message }], To: [] }; } });
    const allFail = results.every((x: any) => x.Status === 'error');
    res.json({ Messages: results }, allFail ? 400 : 200);
  });

  // legacy
  r.post('/v3/send', (req, res) => {
    const b = req.body ?? {};
    if (!isEmail(b.FromEmail)) throw new HttpError(400, 'FromEmail is required and must be a valid email');
    const recips: any[] = Array.isArray(b.Recipients) ? b.Recipients : [];
    const plain = (s: any) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => ({ Email: x }));
    const to = recips.length ? recips : plain(b.To);
    if (!to.length) throw new HttpError(400, 'Recipients required');
    const m = {
      From: { Email: b.FromEmail, Name: b.FromName }, To: to.map((x: any) => ({ Email: x.Email, Name: x.Name })), Cc: plain(b.Cc), Bcc: plain(b.Bcc), Subject: b.Subject,
      TextPart: b['Text-part'], HTMLPart: b['Html-part'], Headers: b.Headers, CustomID: b['Mj-CustomID'], EventPayload: b['Mj-EventPayload'],
      Attachments: (b.Attachments ?? []).map((a: any) => ({ ContentType: a['Content-type'], Filename: a.Filename, Base64Content: a.Content })),
      InlinedAttachments: (b.Inline_attachments ?? []).map((a: any) => ({ ContentType: a['Content-type'], Filename: a.Filename, Base64Content: a.Content, ContentID: a.Filename })),
      TrackOpens: b['Mj-trackopen'] === 0 ? 'disabled' : undefined, CustomCampaign: b['Mj-campaign'],
    };
    const x: any = sendOne(req, m, false);
    if (x.Status !== 'success' && !x.To.length) { res.json({ ErrorMessage: x.Errors?.[0]?.ErrorMessage ?? 'send failed', StatusCode: 400 }, 400); return; }
    res.json({ Sent: x.To.map((t: any) => ({ Email: t.Email, MessageID: t.MessageID })) });
  });

  // ---------- REST: message ----------
  const mjStatus = (m: any, opened: number, clicked: number) => (clicked ? 'clicked' : opened ? 'opened' : m.status === 'delivered' ? 'sent' : m.status === 'queued' || m.status === 'sending' ? 'queued' : m.status === 'bounced' ? 'bounced' : m.status);
  const msgRest = (m: any) => {
    const o = (db.get<any>("SELECT SUM(type='open') o, SUM(type='click') c FROM events WHERE message_id = ?", m.id)) ?? {};
    return {
      ID: m.id, UUID: m.uuid, ArrivedAt: m.created_at, AttachmentCount: parseJson<any[]>(m.attachments, []).length, CampaignID: m.campaign_id ?? 0, ContactID: m.contact_id ?? 0,
      CustomID: m.custom_id ?? '', FromEmail: m.from_email, ToEmail: m.to_email, Subject: m.subject, IsClickTracked: !!m.track_clicks, IsOpenTracked: !!m.track_opens,
      IsHTMLPartIncluded: !!m.html, IsTextPartIncluded: !!m.text, MessageSize: (m.html?.length ?? 0) + (m.text?.length ?? 0), SpamassassinScore: 0,
      StatePermanent: m.status === 'bounced', Status: mjStatus(m, o.o ?? 0, o.c ?? 0), Error: m.error ?? '',
    };
  };
  r.get('/v3/REST/message', (req) => {
    const q = req.query; const limit = Math.min(1000, Number(q.get('Limit')) || 10), offset = Number(q.get('Offset')) || 0;
    const w = ['account_id = ?']; const a: any[] = [A(req)];
    if (q.get('CustomID')) { w.push('custom_id = ?'); a.push(q.get('CustomID')); }
    if (q.get('Campaign')) { w.push('campaign_id = ?'); a.push(Number(q.get('Campaign'))); }
    if (q.get('ContactAlt')) { w.push('to_email = ?'); a.push(String(q.get('ContactAlt')).toLowerCase()); }
    const total = db.get<any>(`SELECT COUNT(*) c FROM messages WHERE ${w.join(' AND ')}`, ...a)!.c;
    const rows = db.all<any>(`SELECT * FROM messages WHERE ${w.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`, ...a, limit, offset);
    return { Count: rows.length, Data: rows.map(msgRest), Total: total };
  });
  r.get('/v3/REST/message/:id', (req) => {
    const m = db.get<any>('SELECT * FROM messages WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!m) throw new HttpError(404, 'Object not found');
    return { Count: 1, Data: [msgRest(m)], Total: 1 };
  });

  // ---------- REST: sender ----------
  const sRest = (s: any) => ({ ID: s.id, Email: s.email, Name: s.name, Status: s.status === 'verified' ? 'Active' : 'Inactive', IsDeleted: false, CreatedAt: s.created_at, DNS: 0, EmailType: 'transactional', Filename: '', Filtering: 0 });
  r.get('/v3/REST/sender', (req) => {
    const rows = db.all<any>('SELECT * FROM senders WHERE account_id = ? ORDER BY id', A(req));
    return { Count: rows.length, Data: rows.map(sRest), Total: rows.length };
  });
  r.get('/v3/REST/sender/:id', (req) => {
    const s = db.get<any>('SELECT * FROM senders WHERE (id = ? OR email = ?) AND account_id = ?', Number(req.params.id) || 0, req.params.id.toLowerCase(), A(req));
    if (!s) throw new HttpError(404, 'Object not found');
    return { Count: 1, Data: [sRest(s)], Total: 1 };
  });
  r.post('/v3/REST/sender', (req, res) => {
    const email = String(req.body?.Email ?? '').trim().toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, 'Email is required');
    if (db.get('SELECT 1 FROM senders WHERE account_id = ? AND email = ?', A(req), email)) throw new HttpError(400, 'Sender already exists');
    const tok = token(16);
    const id = db.run("INSERT INTO senders (account_id, email, name, status, token) VALUES (?,?,?,'pending',?)", A(req), email, String(req.body?.Name ?? ''), tok).lastInsertRowid;
    const s = db.get<any>('SELECT * FROM senders WHERE id = ?', id);
    try {
      const url = `${config.baseUrl}/api/senders/verify/${tok}`;
      core.queueMessage({ accountId: A(req), source: 'test', to: { email }, from: { email: 'noreply@mailforge.local', name: 'Mailforge' }, subject: 'Confirm your sender address', localOnly: true, trackClicks: false, trackOpens: false, html: `<p><a href="${url}">Confirm sender ${email}</a></p>`, text: `Confirm sender: ${url}` });
    } catch { /* ignore */ }
    res.json({ Count: 1, Data: [sRest(s)], Total: 1 }, 201);
  });
  r.post('/v3/REST/sender/:id/validate', (req) => {
    const s = db.get<any>('SELECT * FROM senders WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!s) throw new HttpError(404, 'Object not found');
    return { Count: 1, Data: [{ GlobalError: '', Errors: {} }], Total: 1 };
  });
  r.delete('/v3/REST/sender/:id', (req, res) => { db.run('DELETE FROM senders WHERE id = ? AND account_id = ?', req.params.id, A(req)); res.send(204, ''); });

  // ---------- REST: eventcallbackurl ----------
  const hRest = (h: any) => ({ ID: h.id, EventType: h.event_type, Url: h.url, Status: h.active ? 'alive' : 'dead', IsBackup: false, Version: 1, APIKeyALT: '', Secret: h.secret ?? '' });
  r.get('/v3/REST/eventcallbackurl', (req) => { const rows = db.all<any>('SELECT * FROM webhooks WHERE account_id = ? ORDER BY id', A(req)); return { Count: rows.length, Data: rows.map(hRest), Total: rows.length }; });
  r.get('/v3/REST/eventcallbackurl/:id', (req) => {
    const h = db.get<any>('SELECT * FROM webhooks WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!h) throw new HttpError(404, 'Object not found');
    return { Count: 1, Data: [hRest(h)], Total: 1 };
  });
  r.post('/v3/REST/eventcallbackurl', (req, res) => {
    const b = req.body ?? {};
    try { if (!/^https?:$/.test(new URL(String(b.Url)).protocol)) throw 0; } catch { throw new HttpError(400, 'Url is required'); }
    const id = db.run('INSERT INTO webhooks (account_id, url, event_type, secret, active) VALUES (?,?,?,?,?)', A(req), b.Url, String(b.EventType || '*'), b.Secret || token(18), b.Status === 'dead' ? 0 : 1).lastInsertRowid;
    res.json({ Count: 1, Data: [hRest(db.get('SELECT * FROM webhooks WHERE id = ?', id))], Total: 1 }, 201);
  });
  r.put('/v3/REST/eventcallbackurl/:id', (req) => {
    const h = db.get<any>('SELECT * FROM webhooks WHERE id = ? AND account_id = ?', req.params.id, A(req));
    if (!h) throw new HttpError(404, 'Object not found');
    const b = req.body ?? {};
    db.run('UPDATE webhooks SET url = ?, event_type = ?, active = ? WHERE id = ?', b.Url ?? h.url, b.EventType ?? h.event_type, b.Status ? (b.Status === 'dead' ? 0 : 1) : h.active, h.id);
    return { Count: 1, Data: [hRest(db.get('SELECT * FROM webhooks WHERE id = ?', h.id))], Total: 1 };
  });
  r.delete('/v3/REST/eventcallbackurl/:id', (req, res) => { db.run('DELETE FROM webhooks WHERE id = ? AND account_id = ?', req.params.id, A(req)); res.send(204, ''); });

  // ---------- REST: statcounters ----------
  r.get('/v3/REST/statcounters', (req) => {
    const rows = db.all<any>('SELECT type, COUNT(*) n, COUNT(DISTINCT message_id) u FROM events WHERE account_id = ? GROUP BY type', A(req));
    const n = (t: string, u = false) => { const x = rows.find((y) => y.type === t); return x ? (u ? x.u : x.n) : 0; };
    const queued = db.get<any>('SELECT COUNT(*) c FROM messages WHERE account_id = ?', A(req))!.c;
    const hard = db.get<any>("SELECT COUNT(*) c FROM events WHERE account_id = ? AND type = 'bounce' AND COALESCE(json_extract(data, '$.hard_bounce'), 1) != 0", A(req))!.c;
    const d = {
      APIKeyID: 0, EventClickDelay: 0, EventClickedCount: n('click'), EventOpenDelay: 0, EventOpenedCount: n('open'), EventSpamCount: n('spam'), EventUnsubscribedCount: n('unsub'),
      EventWorkflowExitedCount: 0, MessageBlockedCount: n('blocked'), MessageClickedCount: n('click', true), MessageDeferredCount: 0, MessageHardBouncedCount: hard,
      MessageOpenedCount: n('open', true), MessageQueuedCount: queued, MessageSentCount: n('sent'), MessageSoftBouncedCount: n('bounce') - hard, MessageSpamCount: n('spam'),
      MessageUnsubscribedCount: n('unsub'), SourceId: 0, Timeslice: String(req.query.get('CounterResolution') ?? 'Lifetime'), Total: n('sent'),
    };
    return { Count: 1, Data: [d], Total: 1 };
  });
  void page; void nowIso;
}
