import type { Ctx, Req, ContactRow } from '../../core/types.ts';
import { HttpError } from '../../core/types.ts';
import { parseJson, isEmail, nowIso } from '../../core/util.ts';
import { need } from '../../core/auth.ts';
import { loadTemplate, renderRow } from './service.ts';
import type { TplRow } from './service.ts';

const body = (req: Req): any => (req.body && typeof req.body === 'object' ? req.body : {});
const toDb = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const parseTime = (v: any): number | null => {
  if (v === undefined || v === null || v === '') return null;
  let s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) s = s.replace(' ', 'T') + (s.length === 16 ? ':00' : '') + 'Z';
  const ms = Date.parse(s);
  return isNaN(ms) ? null : ms;
};
const dbMs = (s: string | null) => (s ? Date.parse(s.replace(' ', 'T') + 'Z') : NaN);

interface Variant { id: number; campaign_id: number; label: string; subject: string | null; sender_name: string | null; template_id: number | null; is_winner: number }
interface Camp { id: number; account_id: number; name: string; status: string; list_id: number | null; segment_id: number | null; sender_id: number | null; subject: string; preheader: string; template_id: number | null; ab: string; scheduled_at: string | null; created_by: number | null; approved_by: number | null; require_approval: number; created_at: string; sent_at: string | null }
interface Run { audience: ContactRow[]; sent: Set<number>; tpl: Map<number, TplRow>; from?: { email: string; name: string }; errors: number }

export function registerCampaigns(ctx: Ctx, h: { defaultFrom(accountId: number, senderId?: number | null): { email: string; name: string } }) {
  const { db, router: r } = ctx;
  const CHUNK = Math.max(1, Number(process.env.MF_CAMPAIGN_CHUNK) || 200);
  const TICK = Math.max(100, Number(process.env.MF_CAMPAIGN_TICK_MS) || 1000);
  const runs = new Map<number, Run>();

  const getC = (req: Req): Camp => {
    const c = db.get<Camp>('SELECT * FROM campaigns WHERE id = ? AND account_id = ?', Number(req.params.id), req.auth!.accountId);
    if (!c) throw new HttpError(404, 'campaign not found');
    return c;
  };
  const variantsOf = (id: number) => db.all<Variant>('SELECT * FROM campaign_variants WHERE campaign_id = ? ORDER BY id', id);
  const out = (c: Camp, extra: any = {}) => ({ ...c, ab: parseJson(c.ab, {}), require_approval: !!c.require_approval, ...extra });
  const counts = (id: number) => {
    const o: any = { recipients: 0, queued: 0, sent: 0, delivered: 0, failed: 0, bounced: 0, blocked: 0, opened: 0, clicked: 0 };
    for (const row of db.all<any>('SELECT status, COUNT(*) c FROM messages WHERE campaign_id = ? GROUP BY status', id)) {
      o.recipients += row.c;
      if (row.status === 'queued' || row.status === 'sending') o.queued += row.c;
      else if (row.status in o) o[row.status] += row.c;
      if (['sent', 'delivered', 'bounced'].includes(row.status)) o.sent += row.c;
    }
    for (const row of db.all<any>(`SELECT e.type, COUNT(DISTINCT e.message_id) c FROM events e JOIN messages m ON m.id = e.message_id WHERE m.campaign_id = ? AND e.type IN ('open','click') GROUP BY e.type`, id)) {
      if (row.type === 'open') o.opened = row.c; else o.clicked = row.c;
    }
    return o;
  };

  const normAb = (input: any, prev: any = {}) => {
    const a = input && typeof input === 'object' ? input : {};
    const o: any = {};
    for (const k of Object.keys(prev)) if (k.startsWith('_')) o[k] = prev[k]; // engine state
    o.enabled = !!a.enabled;
    o.testPercent = Math.min(100, Math.max(1, Number(a.testPercent ?? 20) || 20));
    o.metric = a.metric === 'click' ? 'click' : 'open';
    if (a.waitMinutes !== undefined && a.waitMinutes !== null && a.waitMinutes !== '') o.waitMinutes = Math.max(0, Number(a.waitMinutes) || 0);
    o.waitHours = Math.max(0, Number(a.waitHours ?? 24) || 0);
    return o;
  };
  const checkRefs = (a: number, b: any) => {
    const chk = (table: string, v: any, label: string) => {
      if (v === undefined || v === null || v === '') return;
      if (!db.get(`SELECT 1 x FROM ${table} WHERE id = ? AND account_id = ?`, Number(v), a)) throw new HttpError(400, `${label} ${v} not found`);
    };
    chk('lists', b.list_id, 'list_id'); chk('segments', b.segment_id, 'segment_id'); chk('senders', b.sender_id, 'sender_id'); chk('templates', b.template_id, 'template_id');
  };
  const nul = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));

  // ---------- CRUD ----------
  r.get('/api/campaigns', (req) => {
    const a = req.auth!.accountId;
    const limit = Math.min(500, Math.max(1, Number(req.query.get('limit')) || 50)); const page = Math.max(1, Number(req.query.get('page')) || 1);
    const w = ['c.account_id = ?']; const p: any[] = [a];
    const st = req.query.get('status'); if (st) { w.push('c.status = ?'); p.push(st); }
    const q = req.query.get('q'); if (q) { w.push('(c.name LIKE ? OR c.subject LIKE ?)'); p.push(`%${q}%`, `%${q}%`); }
    const total = db.get<any>(`SELECT COUNT(*) c FROM campaigns c WHERE ${w.join(' AND ')}`, ...p)!.c;
    const items = db.all<any>(`SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id) AS recipients FROM campaigns c WHERE ${w.join(' AND ')} ORDER BY c.id DESC LIMIT ? OFFSET ?`, ...p, limit, (page - 1) * limit)
      .map((c) => out(c));
    return { items, total };
  });
  r.post('/api/campaigns', (req, res) => {
    const a = req.auth!.accountId; const b = body(req);
    if (!b.name || typeof b.name !== 'string') throw new HttpError(400, 'name is required');
    checkRefs(a, b);
    const id = db.run('INSERT INTO campaigns (account_id,name,subject,preheader,list_id,segment_id,sender_id,template_id,ab,require_approval,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      a, b.name.trim(), String(b.subject ?? ''), String(b.preheader ?? ''), nul(b.list_id), nul(b.segment_id), nul(b.sender_id), nul(b.template_id), JSON.stringify(normAb(b.ab)), b.require_approval ? 1 : 0, req.auth!.userId ?? null).lastInsertRowid;
    const c = db.get<Camp>('SELECT * FROM campaigns WHERE id = ?', id)!;
    res.json(out(c, { variants: [], counts: counts(id) }), 201);
  });
  r.get('/api/campaigns/:id', (req) => { const c = getC(req); return out(c, { variants: variantsOf(c.id), counts: counts(c.id) }); });
  r.put('/api/campaigns/:id', (req) => {
    const c = getC(req); const b = body(req);
    if (['sending', 'sent'].includes(c.status)) throw new HttpError(409, `cannot edit a campaign that is ${c.status}`);
    checkRefs(c.account_id, b);
    const has = (k: string) => b[k] !== undefined;
    const nextAb = has('ab') ? JSON.stringify(normAb(b.ab, parseJson(c.ab, {}))) : c.ab;
    const nv = { name: has('name') ? String(b.name).trim() || c.name : c.name, subject: has('subject') ? String(b.subject ?? '') : c.subject, preheader: has('preheader') ? String(b.preheader ?? '') : c.preheader,
      list_id: has('list_id') ? nul(b.list_id) : c.list_id, segment_id: has('segment_id') ? nul(b.segment_id) : c.segment_id, sender_id: has('sender_id') ? nul(b.sender_id) : c.sender_id, template_id: has('template_id') ? nul(b.template_id) : c.template_id };
    const changed = (Object.keys(nv) as (keyof typeof nv)[]).some((k) => nv[k] !== (c as any)[k]) || nextAb !== c.ab;
    const reset = changed && !!(c.require_approval || b.require_approval) && c.approved_by !== null;
    db.run('UPDATE campaigns SET name=?, subject=?, preheader=?, list_id=?, segment_id=?, sender_id=?, template_id=?, ab=?, require_approval=?, approved_by=?, status=? WHERE id=?',
      has('name') ? String(b.name).trim() || c.name : c.name, has('subject') ? String(b.subject ?? '') : c.subject, has('preheader') ? String(b.preheader ?? '') : c.preheader,
      has('list_id') ? nul(b.list_id) : c.list_id, has('segment_id') ? nul(b.segment_id) : c.segment_id, has('sender_id') ? nul(b.sender_id) : c.sender_id, has('template_id') ? nul(b.template_id) : c.template_id,
      nextAb, has('require_approval') ? (b.require_approval ? 1 : 0) : c.require_approval,
      reset ? null : c.approved_by, reset ? 'draft' : c.status, c.id);
    const n = db.get<Camp>('SELECT * FROM campaigns WHERE id = ?', c.id)!;
    return out(n, { variants: variantsOf(c.id), counts: counts(c.id) });
  });
  r.delete('/api/campaigns/:id', (req) => {
    const c = getC(req);
    if (c.status === 'sending') throw new HttpError(409, 'cancel the campaign before deleting it');
    runs.delete(c.id);
    db.tx(() => {
      db.run('DELETE FROM comments WHERE account_id = ? AND target_type = ? AND target_id = ?', c.account_id, 'campaign', c.id);
      db.run('DELETE FROM campaigns WHERE id = ? AND account_id = ?', c.id, c.account_id);
    });
    return { ok: true };
  });

  r.post('/api/campaigns/:id/duplicate', (req, res) => {
    const c = getC(req);
    const ab = parseJson<any>(c.ab, {}); for (const k of Object.keys(ab)) if (k.startsWith('_')) delete ab[k];
    const id = db.tx(() => {
      const nid = db.run('INSERT INTO campaigns (account_id,name,subject,preheader,list_id,segment_id,sender_id,template_id,ab,require_approval,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        c.account_id, `Copy of ${c.name}`.slice(0, 200), c.subject, c.preheader, c.list_id, c.segment_id, c.sender_id, c.template_id, JSON.stringify(ab), c.require_approval, req.auth!.userId ?? null).lastInsertRowid;
      for (const v of variantsOf(c.id)) db.run('INSERT INTO campaign_variants (campaign_id,label,subject,sender_name,template_id) VALUES (?,?,?,?,?)', nid, v.label, v.subject, v.sender_name, v.template_id);
      return nid;
    });
    res.json(out(db.get<Camp>('SELECT * FROM campaigns WHERE id = ?', id)!, { variants: variantsOf(id), counts: counts(id) }), 201);
  });

  // ---------- variants ----------
  r.get('/api/campaigns/:id/variants', (req) => variantsOf(getC(req).id));
  r.put('/api/campaigns/:id/variants', (req) => {
    const c = getC(req); const b = body(req);
    const list: any[] = Array.isArray(b) ? b : Array.isArray(b.variants) ? b.variants : [];
    if (list.length > 10) throw new HttpError(400, 'at most 10 variants');
    if (['sending', 'sent'].includes(c.status)) throw new HttpError(409, `cannot edit variants of a ${c.status} campaign`);
    for (const v of list) {
      if (!v || typeof v !== 'object' || !v.label) throw new HttpError(400, 'each variant needs a label');
      if (v.template_id) checkRefs(c.account_id, { template_id: v.template_id });
    }
    const existing = new Map(variantsOf(c.id).map((v) => [v.id, v]));
    db.tx(() => {
      const keep = new Set<number>();
      for (const v of list) {
        const vid = Number(v.id);
        if (vid && existing.has(vid)) {
          keep.add(vid);
          db.run('UPDATE campaign_variants SET label=?, subject=?, sender_name=?, template_id=? WHERE id=?', String(v.label), v.subject ?? null, v.sender_name ?? null, nul(v.template_id), vid);
        } else {
          keep.add(db.run('INSERT INTO campaign_variants (campaign_id,label,subject,sender_name,template_id) VALUES (?,?,?,?,?)', c.id, String(v.label), v.subject ?? null, v.sender_name ?? null, nul(v.template_id)).lastInsertRowid);
        }
      }
      for (const id of existing.keys()) if (!keep.has(id)) db.run('DELETE FROM campaign_variants WHERE id = ?', id);
    });
    return variantsOf(c.id);
  });

  // ---------- approval ----------
  const setStatus = (id: number, status: string, extra = '') => db.run(`UPDATE campaigns SET status = ?${extra} WHERE id = ?`, status, id);
  r.post('/api/campaigns/:id/submit-approval', (req) => {
    const c = getC(req);
    if (!['draft', 'canceled'].includes(c.status)) throw new HttpError(409, `cannot submit a ${c.status} campaign for approval`);
    setStatus(c.id, 'pending_approval', ', approved_by = NULL');
    return out(db.get<Camp>('SELECT * FROM campaigns WHERE id = ?', c.id)!);
  });
  r.post('/api/campaigns/:id/approve', (req) => {
    need(req, 'admin'); const c = getC(req);
    if (c.status !== 'pending_approval') throw new HttpError(409, 'campaign is not pending approval');
    db.run("UPDATE campaigns SET status='approved', approved_by=? WHERE id=?", req.auth!.userId ?? -1, c.id);
    return out(db.get<Camp>('SELECT * FROM campaigns WHERE id = ?', c.id)!);
  }, { role: 'admin' });
  r.post('/api/campaigns/:id/reject', (req) => {
    need(req, 'admin'); const c = getC(req); const b = body(req);
    if (c.status !== 'pending_approval') throw new HttpError(409, 'campaign is not pending approval');
    db.run("UPDATE campaigns SET status='draft', approved_by=NULL WHERE id=?", c.id);
    if (b.reason) db.run('INSERT INTO comments (account_id,target_type,target_id,user_id,body) VALUES (?,?,?,?,?)', c.account_id, 'campaign', c.id, req.auth!.userId ?? null, `Rejected: ${String(b.reason)}`);
    return out(db.get<Camp>('SELECT * FROM campaigns WHERE id = ?', c.id)!);
  }, { role: 'admin' });

  // ---------- scheduling ----------
  const ready = (c: Camp) => {
    if (!ctx.services.queueMessage || !ctx.services.resolveAudience) throw new HttpError(503, 'sending/contacts services unavailable');
    if (!c.list_id && !c.segment_id) throw new HttpError(400, 'campaign needs a list or segment');
    const vs = parseJson<any>(c.ab, {}).enabled ? variantsOf(c.id) : [];
    const abOn = vs.length >= 2;
    if (parseJson<any>(c.ab, {}).enabled && !abOn) throw new HttpError(400, 'A/B test needs at least 2 variants (or turn A/B off)');
    if (!abOn && !c.template_id) throw new HttpError(400, 'campaign needs a template');
    if (!abOn && !c.subject.trim()) throw new HttpError(400, 'campaign needs a subject');
    const tpls = abOn ? vs.map((v) => v.template_id ?? c.template_id) : [c.template_id];
    for (const t of tpls) { if (!t || !loadTemplate(ctx, c.account_id, t)) throw new HttpError(400, `template ${t ?? '(none)'} not found`); }
    if (abOn && vs.some((v) => !(v.subject || c.subject).trim())) throw new HttpError(400, 'every variant needs a subject');
    if (c.require_approval && c.approved_by === null) throw new HttpError(409, 'approval required before sending');
  };
  const canStart = (c: Camp) => {
    if (!['draft', 'approved', 'scheduled', 'canceled', 'pending_approval'].includes(c.status)) throw new HttpError(409, `campaign is ${c.status}`);
    if (c.status === 'pending_approval' && c.require_approval) throw new HttpError(409, 'approval required before sending');
  };
  r.post('/api/campaigns/:id/schedule', (req) => {
    const c = getC(req); const b = body(req); canStart(c); ready(c);
    const ms = parseTime(b.at);
    if (ms === null) throw new HttpError(400, 'valid "at" datetime required');
    if (ms < Date.now() - 60000) throw new HttpError(400, '"at" is in the past');
    db.run("UPDATE campaigns SET status='scheduled', scheduled_at=? WHERE id=?", toDb(ms), c.id);
    return out(db.get<Camp>('SELECT * FROM campaigns WHERE id = ?', c.id)!);
  });
  r.post('/api/campaigns/:id/send-now', (req) => {
    const c = getC(req); canStart(c); ready(c);
    db.run("UPDATE campaigns SET status='sending', scheduled_at=NULL WHERE id=?", c.id);
    setImmediate(() => tick());
    return out(db.get<Camp>('SELECT * FROM campaigns WHERE id = ?', c.id)!);
  });
  r.post('/api/campaigns/:id/cancel', (req) => {
    const c = getC(req);
    if (['sent', 'canceled'].includes(c.status)) throw new HttpError(409, `campaign is already ${c.status}`);
    runs.delete(c.id);
    db.tx(() => {
      db.run("UPDATE campaigns SET status='canceled', scheduled_at=NULL WHERE id=?", c.id);
      // messages the queue has not touched yet are withdrawn (they never left), so a later resume starts clean and the report stays honest
      if (c.status === 'sending') {
        db.run("DELETE FROM message_links WHERE message_id IN (SELECT id FROM messages WHERE campaign_id=? AND account_id=? AND status='queued' AND attempts=0)", c.id, c.account_id);
        db.run("DELETE FROM messages WHERE campaign_id=? AND account_id=? AND status='queued' AND attempts=0", c.id, c.account_id);
        db.run("UPDATE messages SET status='failed', error='campaign canceled' WHERE campaign_id=? AND account_id=? AND status='queued'", c.id, c.account_id);
      }
    });
    return out(db.get<Camp>('SELECT * FROM campaigns WHERE id = ?', c.id)!);
  });
  r.post('/api/campaigns/:id/test-send', (req) => {
    const c = getC(req); const b = body(req);
    if (!isEmail(b.to)) throw new HttpError(400, 'valid "to" email required');
    if (!ctx.services.queueMessage) throw new HttpError(503, 'sending service unavailable');
    const vs = variantsOf(c.id);
    const v = (b.variantId && vs.find((x) => x.id === Number(b.variantId))) || vs[0];
    const tid = v?.template_id ?? c.template_id;
    const row = tid ? loadTemplate(ctx, c.account_id, tid) : undefined;
    if (!row) throw new HttpError(400, 'campaign has no template');
    const vars = { email: b.to, name: 'Test Recipient', props: {}, data: {}, campaign_name: c.name, campaign_id: c.id, view_in_browser: `${ctx.config.baseUrl}/cv/${c.id}/test`, ...(b.vars ?? {}) };
    const res = renderRow(ctx, row, vars, { subject: (v?.subject || c.subject) || undefined, preheader: c.preheader });
    const from = h.defaultFrom(c.account_id, c.sender_id); if (v?.sender_name) from.name = v.sender_name;
    const messageId = ctx.services.queueMessage({ accountId: c.account_id, source: 'test', to: { email: b.to }, from, subject: `[TEST] ${res.subject}`, html: res.html, text: res.text });
    return { ok: true, messageId, errors: res.errors };
  });
  r.get('/api/campaigns/:id/audience-count', (req) => {
    const c = getC(req);
    if (!ctx.services.resolveAudience) throw new HttpError(503, 'contacts service unavailable');
    if (!c.list_id && !c.segment_id) return { count: 0 };
    return { count: new Set(ctx.services.resolveAudience(c.account_id, { listId: c.list_id, segmentId: c.segment_id }).map((x) => x.id)).size };
  });

  // ---------- view in browser (public) ----------
  r.get('/cv/:cid/:token', (req, res) => {
    const c = db.get<Camp>('SELECT * FROM campaigns WHERE id = ?', Number(req.params.cid));
    const ct = c && db.get<ContactRow>('SELECT * FROM contacts WHERE token = ? AND account_id = ?', String(req.params.token), c.account_id);
    const notFound = () => res.html('<!doctype html><meta charset="utf-8"><title>Not found</title><body style="font-family:system-ui;text-align:center;padding:4rem"><h1>Not found</h1><p>This message is not available.</p>', 404);
    if (!c || !ct) return notFound();
    const m = db.get<any>('SELECT html FROM messages WHERE campaign_id = ? AND contact_id = ? AND account_id = ? ORDER BY id DESC LIMIT 1', c.id, ct.id, c.account_id);
    if (!m?.html) return notFound();
    const html = String(m.html).replace(/<img[^>]*\/t\/o\/[^>]*>/gi, '');
    res.send(200, html, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'content-security-policy': "sandbox allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation; script-src 'none'; object-src 'none'" });
  }, { auth: 'none' });

  // ---------- report ----------
  r.get('/api/campaigns/:id/report', (req) => {
    const c = getC(req); const a = c.account_id;
    const uniq = (type: string, variantId?: number) => db.get<any>(
      `SELECT COUNT(DISTINCT e.message_id) c FROM events e JOIN messages m ON m.id = e.message_id WHERE m.campaign_id = ? AND m.account_id = ? AND e.type = ? ${variantId ? 'AND m.variant_id = ?' : ''}`,
      ...[c.id, a, type, ...(variantId ? [variantId] : [])])!.c as number;
    const total = (type: string) => db.get<any>('SELECT COUNT(*) c FROM events e JOIN messages m ON m.id = e.message_id WHERE m.campaign_id = ? AND m.account_id = ? AND e.type = ?', c.id, a, type)!.c as number;
    const cnt = counts(c.id);
    const t = {
      recipients: cnt.recipients, queued: cnt.queued,
      sent: Math.max(uniq('sent'), cnt.sent), delivered: Math.max(uniq('delivered'), cnt.delivered),
      opened: uniq('open'), clicked: uniq('click'), bounced: Math.max(uniq('bounce'), cnt.bounced), blocked: Math.max(uniq('blocked'), cnt.blocked),
      unsubscribed: uniq('unsub'), spam: uniq('spam'), failed: Math.max(uniq('failed'), cnt.failed), opens: total('open'), clicks: total('click'),
    };
    const rate = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 10000) / 10000 : 0);
    const base = t.delivered || t.sent || t.recipients;
    const rates = { open: rate(t.opened, base), click: rate(t.clicked, base), clickToOpen: rate(t.clicked, t.opened), bounce: rate(t.bounced, t.sent || t.recipients), unsubscribe: rate(t.unsubscribed, base), spam: rate(t.spam, base) };
    const variants = variantsOf(c.id);
    const byVariant = variants.map((v) => {
      const rec = db.get<any>('SELECT COUNT(*) c, SUM(CASE WHEN status IN (\'sent\',\'delivered\',\'bounced\') THEN 1 ELSE 0 END) s, SUM(CASE WHEN status = \'delivered\' THEN 1 ELSE 0 END) d FROM messages WHERE campaign_id = ? AND variant_id = ?', c.id, v.id)!;
      const opened = uniq('open', v.id), clicked = uniq('click', v.id);
      const b = rec.d || rec.s || rec.c;
      return { id: v.id, label: v.label, subject: v.subject, template_id: v.template_id, is_winner: !!v.is_winner, recipients: rec.c, sent: rec.s ?? 0, opened, clicked, openRate: rate(opened, b), clickRate: rate(clicked, b) };
    });
    const w = variants.find((v) => v.is_winner);
    const winner = w ? { id: w.id, label: w.label, metric: parseJson<any>(c.ab, {}).metric ?? 'open' } : null;
    // links
    const linkMap = new Map<string, { url: string; clicks: number; uniq: Set<number> }>();
    for (const e of db.all<any>("SELECT e.message_id, e.data FROM events e JOIN messages m ON m.id = e.message_id WHERE m.campaign_id = ? AND m.account_id = ? AND e.type = 'click' LIMIT 100000", c.id, a)) {
      const d = parseJson<any>(e.data, {});
      let url = d.url as string | undefined;
      if (!url && d.linkId) url = db.get<any>('SELECT url FROM message_links WHERE id = ?', Number(d.linkId))?.url;
      if (!url) url = '(unknown)';
      const l = linkMap.get(url) ?? { url, clicks: 0, uniq: new Set() };
      l.clicks++; l.uniq.add(e.message_id); linkMap.set(url, l);
    }
    const links = [...linkMap.values()].map((l) => ({ url: l.url, clicks: l.clicks, uniqueClicks: l.uniq.size })).sort((x, y) => y.clicks - x.clicks);
    // timeline: bucket size adapts to the span of activity (minute <= 3h, hour <= 3 days, else day)
    const span = db.get<any>("SELECT MIN(e.created_at) lo, MAX(e.created_at) hi FROM events e JOIN messages m ON m.id = e.message_id WHERE m.campaign_id = ? AND m.account_id = ? AND e.type IN ('sent','open','click','bounce')", c.id, a)!;
    const spanMs = span.lo ? dbMs(span.hi) - dbMs(span.lo) : 0;
    const bucket = spanMs <= 3 * 3600e3 ? 'minute' : spanMs <= 3 * 86400e3 ? 'hour' : 'day';
    const fmt = bucket === 'minute' ? '%Y-%m-%d %H:%M' : bucket === 'hour' ? '%Y-%m-%d %H:00' : '%Y-%m-%d';
    const tl = new Map<string, any>();
    for (const e of db.all<any>(`SELECT strftime('${fmt}', e.created_at) t, e.type, COUNT(*) c FROM events e JOIN messages m ON m.id = e.message_id WHERE m.campaign_id = ? AND m.account_id = ? AND e.type IN ('sent','open','click','bounce') GROUP BY t, e.type ORDER BY t`, c.id, a)) {
      const row = tl.get(e.t) ?? { t: e.t, sent: 0, opened: 0, clicked: 0, bounced: 0 };
      row[{ sent: 'sent', open: 'opened', click: 'clicked', bounce: 'bounced' }[e.type as 'sent']] = e.c;
      tl.set(e.t, row);
    }
    return { campaign: { id: c.id, name: c.name, status: c.status, sent_at: c.sent_at, scheduled_at: c.scheduled_at }, totals: t, rates, byVariant, winner, links, timeline: [...tl.values()].sort((x, y) => x.t.localeCompare(y.t)), timelineBucket: bucket };
  });

  // ---------- sending engine ----------
  const chooseWinner = (c: Camp, ab: any, vs: Variant[]): Variant => {
    const evType = ab.metric === 'click' ? 'click' : 'open';
    let best: Variant = vs[0]; let bestRate = -1; let bestCnt = -1;
    for (const v of vs) {
      const n = db.get<any>('SELECT COUNT(*) c FROM messages WHERE campaign_id = ? AND variant_id = ?', c.id, v.id)!.c as number;
      const k = db.get<any>('SELECT COUNT(DISTINCT e.message_id) c FROM events e JOIN messages m ON m.id = e.message_id WHERE m.campaign_id = ? AND m.variant_id = ? AND e.type = ?', c.id, v.id, evType)!.c as number;
      const rt = n ? k / n : 0;
      if (rt > bestRate || (rt === bestRate && k > bestCnt)) { best = v; bestRate = rt; bestCnt = k; }
    }
    db.run('UPDATE campaign_variants SET is_winner = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE campaign_id = ?', best.id, c.id);
    return best;
  };

  const deliver = (c: Camp, run: Run, contact: ContactRow, v: Variant | null) => {
    const tid = v?.template_id ?? c.template_id;
    let row = tid ? run.tpl.get(tid) : undefined;
    if (!row && tid) { row = loadTemplate(ctx, c.account_id, tid); if (row) run.tpl.set(tid, row); }
    if (!row) throw new Error(`template ${tid} not found`);
    const props = contact.props ?? {};
    const vars = { ...props, email: contact.email, name: contact.name, data: props, props, contact_id: contact.id, campaign_name: c.name, campaign_id: c.id, view_in_browser: `${ctx.config.baseUrl}/cv/${c.id}/${contact.token}` };
    const res = renderRow(ctx, row, vars, { subject: (v?.subject || c.subject) || undefined, preheader: c.preheader });
    const from = { ...(run.from ??= h.defaultFrom(c.account_id, c.sender_id)) };
    if (v?.sender_name) from.name = v.sender_name;
    ctx.services.queueMessage!({
      accountId: c.account_id, source: 'campaign', to: { email: contact.email, name: contact.name || undefined }, from,
      subject: res.subject, html: res.html, text: res.text, campaignId: c.id, variantId: v?.id, contactId: contact.id, unsubscribeToken: contact.token,
    });
  };

  /** true once the sending queue has had a first go at every message of the campaign (retries do not hold the campaign open) */
  const drained = (c: Camp) => !db.get("SELECT 1 x FROM messages WHERE campaign_id = ? AND status IN ('queued','sending') AND attempts = 0 LIMIT 1", c.id);
  const finish = (c: Camp) => {
    runs.delete(c.id);
    const done = db.run("UPDATE campaigns SET status='sent', sent_at=? WHERE id=? AND status='sending'", nowIso(), c.id);
    if (done.changes) ctx.bus.emit('campaign.sent', { accountId: c.account_id, campaignId: c.id });
  };

  const processCampaign = (c: Camp) => {
    let run = runs.get(c.id);
    if (!run) {
      const seen = new Set<number>(); const audience: ContactRow[] = [];
      for (const x of ctx.services.resolveAudience!(c.account_id, { listId: c.list_id, segmentId: c.segment_id })) if (!seen.has(x.id)) { seen.add(x.id); audience.push(x); }
      audience.sort((x, y) => x.id - y.id);
      const sent = new Set(db.all<any>("SELECT contact_id FROM messages WHERE campaign_id = ? AND contact_id IS NOT NULL AND NOT (status = 'failed' AND error = 'campaign canceled')", c.id).map((m) => m.contact_id as number));
      run = { audience, sent, tpl: new Map(), errors: 0 };
      runs.set(c.id, run);
    }
    const ab = parseJson<any>(c.ab, {});
    const vs = ab.enabled ? variantsOf(c.id) : [];
    const abOn = vs.length >= 2;
    const N = run.audience.length;
    let batch: { contact: ContactRow; v: Variant | null }[] = [];

    if (!abOn) {
      for (const x of run.audience) { if (batch.length >= CHUNK) break; if (!run.sent.has(x.id)) batch.push({ contact: x, v: null }); }
    } else {
      const testCount = Math.min(N, Math.max(vs.length, Math.ceil((N * (ab.testPercent ?? 20)) / 100)));
      let winner = ab._winnerId ? vs.find((v) => v.id === ab._winnerId) : undefined;
      if (!winner) {
        for (let i = 0; i < testCount && batch.length < CHUNK; i++) { const x = run.audience[i]; if (!run.sent.has(x.id)) batch.push({ contact: x, v: vs[i % vs.length] }); }
        if (!batch.length) {
          if (!ab._testDoneAt) { ab._testDoneAt = Date.now(); db.run('UPDATE campaigns SET ab = ? WHERE id = ?', JSON.stringify(ab), c.id); }
          const waitMin = ab.waitMinutes !== undefined ? Number(ab.waitMinutes) : Number(ab.waitHours ?? 24) * 60;
          if (Date.now() < ab._testDoneAt + waitMin * 60000) return; // still waiting for results
          winner = chooseWinner(c, ab, vs);
          ab._winnerId = winner.id; ab._winnerAt = Date.now();
          db.run('UPDATE campaigns SET ab = ? WHERE id = ?', JSON.stringify(ab), c.id);
        }
      }
      if (winner) for (const x of run.audience) { if (batch.length >= CHUNK) break; if (!run.sent.has(x.id)) batch.push({ contact: x, v: winner }); }
    }

    if (!batch.length) { if (drained(c)) finish(c); return; }
    for (const { contact, v } of batch) {
      run.sent.add(contact.id); // never retry within this run
      try { deliver(c, run, contact, v); }
      catch (e: any) {
        run.errors++;
        ctx.log(`campaign ${c.id}: failed for ${contact.email}: ${e?.message ?? e}`);
        if (/template .* not found/.test(String(e?.message))) { db.run("UPDATE campaigns SET status='canceled' WHERE id=?", c.id); runs.delete(c.id); return; }
      }
    }
    // finish eagerly if nothing remains and no A/B wait pending
    if (!abOn && run.audience.every((x) => run.sent.has(x.id)) && drained(c)) finish(c);
  };

  let busy = false; let warned = false;
  const tick = () => {
    if (busy) return; busy = true;
    try {
      const now = toDb(Date.now());
      for (const c of db.all<Camp>("SELECT * FROM campaigns WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ?", now)) {
        if (c.require_approval && c.approved_by === null) { db.run("UPDATE campaigns SET status='draft' WHERE id=?", c.id); continue; }
        db.run("UPDATE campaigns SET status='sending' WHERE id=? AND status='scheduled'", c.id);
      }
      const active = db.all<Camp>("SELECT * FROM campaigns WHERE status = 'sending' ORDER BY id");
      if (active.length && (!ctx.services.queueMessage || !ctx.services.resolveAudience)) { if (!warned) { warned = true; ctx.log('campaigns: waiting for sending/contacts services'); } return; }
      for (const c of active) {
        try { processCampaign(c); } catch (e: any) { ctx.log(`campaign ${c.id} error: ${e?.stack ?? e}`); }
      }
    } catch (e: any) { ctx.log('campaign tick error', e?.stack ?? e); }
    finally { busy = false; }
  };
  const timer = setInterval(tick, TICK);
  timer.unref?.();
  void dbMs;
}
