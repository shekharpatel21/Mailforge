import type { Ctx, Req, Res } from '../../core/types.ts';
import { HttpError } from '../../core/types.ts';
import { parseJson, esc, isEmail } from '../../core/util.ts';
import { getSetting } from '../../core/auth.ts';
import { renderString } from './lang.ts';
import { htmlToText } from './render.ts';
import { gallery } from './gallery.ts';
import { designToHtml, loadTemplate, renderSource, evaluate } from './service.ts';
import type { TplRow } from './service.ts';
import { registerCampaigns } from './campaigns.ts';

export { renderString, evalCondition } from './lang.ts';
export { renderDesign, htmlToText } from './render.ts';

const acct = (req: Req) => req.auth!.accountId;
const body = (req: Req): any => (req.body && typeof req.body === 'object' ? req.body : {});
const paging = (req: Req) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.get('limit')) || 50));
  const page = Math.max(1, Number(req.query.get('page')) || 1);
  return { limit, offset: (page - 1) * limit };
};
const asDesign = (d: any): any => {
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { throw new HttpError(400, 'design must be valid JSON'); } }
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new HttpError(400, 'design must be an object');
  if (d.blocks !== undefined && !Array.isArray(d.blocks)) throw new HttpError(400, 'design.blocks must be an array');
  return d;
};

export function defaultFrom(ctx: Ctx, accountId: number, senderId?: number | null): { email: string; name: string } {
  try {
    if (senderId) { const s = ctx.db.get<any>('SELECT email, name FROM senders WHERE id = ? AND account_id = ?', senderId, accountId); if (s) return { email: s.email, name: s.name }; }
    const v = ctx.db.get<any>("SELECT email, name FROM senders WHERE account_id = ? AND status = 'verified' ORDER BY id LIMIT 1", accountId);
    if (v) return { email: v.email, name: v.name };
  } catch { /* senders table always exists; ignore */ }
  const email = getSetting(ctx, accountId, 'from.email') || getSetting(ctx, accountId, 'default_from_email') || 'no-reply@mailforge.local';
  return { email, name: getSetting(ctx, accountId, 'from.name') || 'Mailforge' };
}

export function register(ctx: Ctx): void {
  const { db, router: r } = ctx;

  // ---------- service ----------
  ctx.services.renderTemplate = (accountId, src, vars) => renderSource(ctx, accountId, src, vars);

  // ---------- gallery ----------
  r.get('/api/template-gallery', () => gallery().map((g) => ({ key: g.key, name: g.name, kind: g.kind, subject: g.subject, description: g.description, design: g.design })));

  // ---------- templates ----------
  const apiTpl = (t: any, full = true) => {
    const o: any = { id: t.id, name: t.name, kind: t.kind, subject: t.subject, version: t.version, has_design: !!t.design, created_at: t.created_at, updated_at: t.updated_at, created_by: t.created_by };
    if (full) { o.design = parseJson(t.design, null); o.html = t.html; o.text = t.text; }
    return o;
  };
  const snapshot = (t: any, userId?: number) => db.run('INSERT INTO template_versions (template_id, version, subject, design, html, user_id) VALUES (?,?,?,?,?,?)', t.id, t.version, t.subject, t.design, t.html, userId ?? null);
  const getTpl = (req: Req): TplRow => {
    const t = loadTemplate(ctx, acct(req), Number(req.params.id));
    if (!t) throw new HttpError(404, 'template not found');
    return t;
  };
  const kindOf = (k: any, d = 'marketing') => { if (k === undefined || k === null) return d; if (!['marketing', 'transactional'].includes(k)) throw new HttpError(400, 'kind must be marketing or transactional'); return k; };
  const materialize = (b: any, prev?: TplRow) => {
    // returns {design(json|null), html, text}
    let design: any = b.design;
    if (design === undefined && b.html === undefined && prev) return { design: prev.design, html: prev.html, text: b.text ?? prev.text };
    if (design !== undefined && design !== null) {
      design = asDesign(design);
      const html = designToHtml(ctx, design, { subject: b.subject ?? prev?.subject });
      return { design: JSON.stringify(design), html, text: htmlToText(html) };
    }
    const html = String(b.html ?? '');
    return { design: null, html, text: b.text !== undefined ? String(b.text) : htmlToText(html) };
  };

  r.get('/api/templates', (req) => {
    const a = acct(req); const { limit, offset } = paging(req);
    const w = ['account_id = ?']; const p: any[] = [a];
    const kind = req.query.get('kind'); if (kind) { w.push('kind = ?'); p.push(kind); } else w.push("kind != 'saved_block'");
    const q = req.query.get('q'); if (q) { w.push('(name LIKE ? OR subject LIKE ?)'); p.push(`%${q}%`, `%${q}%`); }
    const total = db.get<any>(`SELECT COUNT(*) c FROM templates WHERE ${w.join(' AND ')}`, ...p)!.c;
    const items = db.all(`SELECT id,name,kind,subject,version,design IS NOT NULL AS has_design,created_by,created_at,updated_at FROM templates WHERE ${w.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`, ...p, limit, offset)
      .map((t: any) => ({ ...t, has_design: !!t.has_design }));
    return { items, total };
  });
  r.post('/api/templates', (req, res) => {
    const a = acct(req); const b = body(req);
    if (!b.name || typeof b.name !== 'string') throw new HttpError(400, 'name is required');
    let src = b;
    if (b.design === undefined && b.html === undefined && b.gallery) {
      const g = gallery().find((x) => x.key === b.gallery);
      if (!g) throw new HttpError(400, 'unknown gallery key');
      src = { ...b, design: g.design, subject: b.subject ?? g.subject, kind: b.kind ?? g.kind };
    }
    const m = materialize(src);
    const id = db.run('INSERT INTO templates (account_id,name,kind,subject,design,html,text,version,created_by) VALUES (?,?,?,?,?,?,?,1,?)',
      a, b.name.trim(), kindOf(src.kind), String(src.subject ?? ''), m.design, m.html, m.text, req.auth!.userId ?? null).lastInsertRowid;
    snapshot(db.get('SELECT * FROM templates WHERE id = ?', id), req.auth!.userId);
    res.json(apiTpl(db.get('SELECT * FROM templates WHERE id = ?', id)), 201);
  });
  r.get('/api/templates/:id', (req) => apiTpl(getTpl(req)));
  r.put('/api/templates/:id', (req) => {
    const prev = getTpl(req); const b = body(req);
    const m = materialize({ ...b, subject: b.subject ?? prev.subject }, prev);
    const ver = prev.version + 1;
    db.tx(() => {
      db.run("UPDATE templates SET name=?, kind=?, subject=?, design=?, html=?, text=?, version=?, updated_at=datetime('now') WHERE id=? AND account_id=?",
        b.name !== undefined ? String(b.name).trim() || prev.name : prev.name, kindOf(b.kind, prev.kind), b.subject !== undefined ? String(b.subject) : prev.subject, m.design, m.html, m.text, ver, prev.id, prev.account_id);
      snapshot(db.get('SELECT * FROM templates WHERE id = ?', prev.id), req.auth!.userId);
    });
    return apiTpl(db.get('SELECT * FROM templates WHERE id = ?', prev.id));
  });
  r.delete('/api/templates/:id', (req) => {
    const t = getTpl(req);
    const used = db.get<any>("SELECT COUNT(*) c FROM campaigns WHERE account_id = ? AND template_id = ? AND status IN ('scheduled','sending')", t.account_id, t.id)!.c;
    if (used) throw new HttpError(409, 'template is used by a scheduled or sending campaign');
    db.run('DELETE FROM templates WHERE id = ? AND account_id = ?', t.id, t.account_id);
    return { ok: true };
  });
  r.post('/api/templates/:id/duplicate', (req, res) => {
    const t = getTpl(req);
    const id = db.run('INSERT INTO templates (account_id,name,kind,subject,design,html,text,version,created_by) VALUES (?,?,?,?,?,?,?,1,?)',
      t.account_id, `${t.name} (copy)`, t.kind, t.subject, t.design, t.html, t.text, req.auth!.userId ?? null).lastInsertRowid;
    snapshot(db.get('SELECT * FROM templates WHERE id = ?', id), req.auth!.userId);
    res.json(apiTpl(db.get('SELECT * FROM templates WHERE id = ?', id)), 201);
  });
  r.get('/api/templates/:id/versions', (req) => {
    const t = getTpl(req);
    return db.all(`SELECT v.id, v.version, v.subject, v.user_id, u.name AS user_name, v.created_at, (v.version = ?) AS current
      FROM template_versions v LEFT JOIN users u ON u.id = v.user_id WHERE v.template_id = ? ORDER BY v.version DESC`, t.version, t.id)
      .map((v: any) => ({ ...v, current: !!v.current }));
  });
  r.get('/api/templates/:id/versions/:version', (req) => {
    const t = getTpl(req);
    const v = db.get<any>('SELECT * FROM template_versions WHERE template_id = ? AND version = ?', t.id, Number(req.params.version));
    if (!v) throw new HttpError(404, 'version not found');
    return { ...v, design: parseJson(v.design, null) };
  });
  r.post('/api/templates/:id/restore', (req) => {
    const t = getTpl(req); const b = body(req);
    const v = db.get<any>('SELECT * FROM template_versions WHERE template_id = ? AND version = ?', t.id, Number(b.version));
    if (!v) throw new HttpError(404, 'version not found');
    const design = parseJson<any>(v.design, null);
    const html = design ? designToHtml(ctx, design, { subject: v.subject ?? '' }) : v.html ?? '';
    const ver = t.version + 1;
    db.tx(() => {
      db.run("UPDATE templates SET subject=?, design=?, html=?, text=?, version=?, updated_at=datetime('now') WHERE id=?", v.subject ?? '', v.design, html, htmlToText(html), ver, t.id);
      snapshot(db.get('SELECT * FROM templates WHERE id = ?', t.id), req.auth!.userId);
    });
    return apiTpl(db.get('SELECT * FROM templates WHERE id = ?', t.id));
  });
  r.post('/api/templates/:id/test-send', (req) => {
    const t = getTpl(req); const b = body(req);
    if (!isEmail(b.to)) throw new HttpError(400, 'valid "to" email required');
    if (!ctx.services.queueMessage) throw new HttpError(503, 'sending service unavailable');
    const vars = { email: b.to, name: 'Test Recipient', ...(b.vars ?? {}) };
    const out = renderSource(ctx, t.account_id, { templateId: t.id }, vars);
    const subject = (b.subject ? String(b.subject) : out.subject) || '(no subject)';
    const messageId = ctx.services.queueMessage({
      accountId: t.account_id, source: 'test', to: { email: b.to }, from: defaultFrom(ctx, t.account_id, b.senderId),
      subject: `[TEST] ${subject}`, html: out.html, text: out.text,
    });
    return { ok: true, messageId, errors: out.errors };
  });

  // ---------- render ----------
  r.post('/api/render', (req) => {
    const b = body(req); const a = acct(req);
    const src: any = { subject: b.subject, text: b.text, preheader: b.preheader };
    if (b.templateId !== undefined && b.templateId !== null) src.templateId = Number(b.templateId);
    else if (b.design) { src.design = asDesign(b.design); src.dark = !!b.dark; }
    else if (b.html !== undefined) src.html = String(b.html);
    else throw new HttpError(400, 'templateId, design or html required');
    return renderSource(ctx, a, src, b.vars && typeof b.vars === 'object' ? b.vars : {});
  }, { role: 'viewer' });

  // ---------- saved (reusable) blocks: rows in `templates` with kind='saved_block' ----------
  const savedOut = (t: any) => ({ id: t.id, name: t.name, design: parseJson(t.design, null), block: parseJson<any>(t.design, null)?.blocks?.[0] ?? null, created_at: t.created_at, updated_at: t.updated_at });
  r.get('/api/saved-blocks', (req) => {
    const rows = db.all("SELECT * FROM templates WHERE account_id = ? AND kind = 'saved_block' ORDER BY id DESC LIMIT 500", acct(req));
    return { items: rows.map(savedOut), total: rows.length };
  }, { role: 'viewer' });
  r.post('/api/saved-blocks', (req, res) => {
    const b = body(req);
    if (!b.name || typeof b.name !== 'string' || !b.name.trim()) throw new HttpError(400, 'name is required');
    let block = b.block ?? (b.design && Array.isArray(b.design.blocks) ? b.design.blocks[0] : null);
    if (!block || typeof block !== 'object' || typeof block.type !== 'string') throw new HttpError(400, 'block (with a type) is required');
    const design = { version: 1, settings: b.settings && typeof b.settings === 'object' ? b.settings : {}, blocks: [block] };
    let html = ''; try { html = designToHtml(ctx, design); } catch { /* preview only */ }
    const id = db.run("INSERT INTO templates (account_id,name,kind,subject,design,html,text,version,created_by) VALUES (?,?,'saved_block','',?,?,'',1,?)",
      acct(req), b.name.trim().slice(0, 120), JSON.stringify(design), html, req.auth!.userId ?? null).lastInsertRowid;
    res.json(savedOut(db.get('SELECT * FROM templates WHERE id = ?', id)), 201);
  });
  r.delete('/api/saved-blocks/:id', (req) => {
    const t = db.get<any>("SELECT id FROM templates WHERE id = ? AND account_id = ? AND kind = 'saved_block'", Number(req.params.id), acct(req));
    if (!t) throw new HttpError(404, 'saved block not found');
    db.run('DELETE FROM templates WHERE id = ?', t.id);
    return { ok: true };
  });

  // ---------- brand kit (settings key brand.kit) ----------
  r.get('/api/brand-kit', (req) => parseJson(getSetting(ctx, acct(req), 'brand.kit', ''), {}), { role: 'viewer' });
  r.put('/api/brand-kit', (req) => {
    const b = body(req);
    const kit = {
      name: String(b.name ?? '').slice(0, 80), logo: String(b.logo ?? '').slice(0, 400000), logoWidth: Number(b.logoWidth) || 140,
      colors: (Array.isArray(b.colors) ? b.colors : []).map((c: any) => String(c).slice(0, 30)).slice(0, 16),
      primary: String(b.primary ?? '').slice(0, 30), secondary: String(b.secondary ?? '').slice(0, 30), accent: String(b.accent ?? '').slice(0, 30),
      text: String(b.text ?? '').slice(0, 30), background: String(b.background ?? '').slice(0, 30), contentBg: String(b.contentBg ?? '').slice(0, 30),
      headingFont: String(b.headingFont ?? '').slice(0, 200), bodyFont: String(b.bodyFont ?? '').slice(0, 200),
      buttonRadius: Number.isFinite(Number(b.buttonRadius)) ? Number(b.buttonRadius) : 6,
      address: String(b.address ?? '').slice(0, 400), company: String(b.company ?? '').slice(0, 120),
    };
    db.run('INSERT INTO settings (account_id,key,value) VALUES (?,?,?) ON CONFLICT(account_id,key) DO UPDATE SET value = excluded.value', acct(req), 'brand.kit', JSON.stringify(kit));
    return kit;
  });

  // ---------- comments ----------
  const targetOk = (a: number, type: string, id: number) => {
    if (type === 'template') return !!db.get('SELECT 1 x FROM templates WHERE id = ? AND account_id = ?', id, a);
    if (type === 'campaign') return !!db.get('SELECT 1 x FROM campaigns WHERE id = ? AND account_id = ?', id, a);
    return false;
  };
  r.get('/api/comments', (req) => {
    const a = acct(req); const type = req.query.get('target_type') ?? ''; const id = Number(req.query.get('target_id'));
    if (!['template', 'campaign'].includes(type) || !id) throw new HttpError(400, 'target_type and target_id required');
    if (!targetOk(a, type, id)) throw new HttpError(404, 'target not found');
    const items = db.all(`SELECT c.*, u.name AS user_name, u.email AS user_email FROM comments c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.account_id = ? AND c.target_type = ? AND c.target_id = ? ORDER BY c.id`, a, type, id).map((c: any) => ({ ...c, resolved: !!c.resolved }));
    return { items, total: items.length };
  });
  r.post('/api/comments', (req, res) => {
    const a = acct(req); const b = body(req); const id = Number(b.target_id);
    if (!['template', 'campaign'].includes(b.target_type) || !id) throw new HttpError(400, 'target_type and target_id required');
    if (!b.body || typeof b.body !== 'string' || !b.body.trim()) throw new HttpError(400, 'body required');
    if (!targetOk(a, b.target_type, id)) throw new HttpError(404, 'target not found');
    const cid = db.run('INSERT INTO comments (account_id,target_type,target_id,user_id,body,block_id) VALUES (?,?,?,?,?,?)', a, b.target_type, id, req.auth!.userId ?? null, b.body.trim(), b.block_id ?? null).lastInsertRowid;
    res.json(commentOut(cid, a), 201);
  });
  const commentOut = (id: number, a: number) => {
    const c = db.get<any>('SELECT c.*, u.name AS user_name FROM comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ? AND c.account_id = ?', id, a);
    if (!c) throw new HttpError(404, 'comment not found');
    return { ...c, resolved: !!c.resolved };
  };
  r.patch('/api/comments/:id', (req) => {
    const a = acct(req); const b = body(req); const id = Number(req.params.id);
    const c = commentOut(id, a);
    if (b.body !== undefined) {
      if (c.user_id && req.auth!.userId && c.user_id !== req.auth!.userId && req.auth!.role === 'editor') throw new HttpError(403, 'only the author can edit a comment');
      if (typeof b.body !== 'string' || !b.body.trim()) throw new HttpError(400, 'body cannot be empty');
      db.run('UPDATE comments SET body = ? WHERE id = ? AND account_id = ?', b.body.trim(), id, a);
    }
    if (b.resolved !== undefined) db.run('UPDATE comments SET resolved = ? WHERE id = ? AND account_id = ?', b.resolved ? 1 : 0, id, a);
    return commentOut(id, a);
  });
  r.delete('/api/comments/:id', (req) => {
    const a = acct(req); const c = commentOut(Number(req.params.id), a);
    if (c.user_id && req.auth!.userId && c.user_id !== req.auth!.userId && (req.auth!.role === 'editor')) throw new HttpError(403, 'only the author can delete a comment');
    db.run('DELETE FROM comments WHERE id = ? AND account_id = ?', c.id, a);
    return { ok: true };
  });

  // ---------- live collaboration (SSE) ----------
  interface Peer { clientId: string; name: string; color: string; res: Res; userId?: number; select?: any; cursor?: any }
  interface Room { peers: Map<string, Peer>; blocks: Map<string, any>; seq: number }
  const rooms = new Map<string, Room>();
  const COLORS = ['#e8590c', '#2563eb', '#16a34a', '#9333ea', '#db2777', '#0891b2', '#ca8a04', '#475569'];
  const send = (p: Peer, event: string, data: any) => { try { p.res.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* closed */ } };
  const bcast = (room: Room, event: string, data: any, except?: string) => { for (const p of room.peers.values()) if (p.clientId !== except) send(p, event, data); };
  const presence = (room: Room) => [...room.peers.values()].map((p) => ({ clientId: p.clientId, name: p.name, color: p.color, select: p.select ?? null, cursor: p.cursor ?? null }));

  r.get('/api/templates/:id/live', (req, res) => {
    const t = getTpl(req);
    const key = `${t.account_id}:${t.id}`;
    const room = rooms.get(key) ?? { peers: new Map(), blocks: new Map(), seq: 0 };
    rooms.set(key, room);
    const clientId = (req.query.get('clientId') || `c${Math.random().toString(36).slice(2, 10)}`).slice(0, 64);
    const user = req.auth!.userId ? db.get<any>('SELECT name, email FROM users WHERE id = ?', req.auth!.userId) : null;
    const name = (req.query.get('name') || user?.name || user?.email || 'Guest').slice(0, 60);
    const old = room.peers.get(clientId); if (old) { try { old.res.raw.end(); } catch { /* */ } }
    const peer: Peer = { clientId, name, color: COLORS[room.peers.size % COLORS.length], res, userId: req.auth!.userId };
    res.sent = true;
    res.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.raw.write('retry: 3000\n\n');
    room.peers.set(clientId, peer);
    send(peer, 'hello', { clientId, name, color: peer.color, version: t.version });
    send(peer, 'presence', { peers: presence(room) });
    if (room.blocks.size) send(peer, 'sync', { patches: [...room.blocks.values()] });
    bcast(room, 'join', { clientId, name, color: peer.color }, clientId);
    const ka = setInterval(() => { try { res.raw.write(': ping\n\n'); } catch { /* */ } }, 20000);
    const done = () => {
      clearInterval(ka);
      if (room.peers.get(clientId) === peer) {
        room.peers.delete(clientId);
        bcast(room, 'leave', { clientId, name });
        if (!room.peers.size) rooms.delete(key);
      }
    };
    req.raw.on('close', done);
    res.raw.on('close', done);
  });
  r.post('/api/templates/:id/live', (req) => {
    const t = getTpl(req); const b = body(req);
    const room = rooms.get(`${t.account_id}:${t.id}`);
    const type = String(b.type ?? '');
    if (!['cursor', 'patch', 'select'].includes(type)) throw new HttpError(400, 'type must be cursor, patch or select');
    if (!b.clientId) throw new HttpError(400, 'clientId required');
    if (!room) return { ok: true, peers: 0 };
    const peer = room.peers.get(String(b.clientId));
    const name = b.name ?? peer?.name ?? 'Guest';
    const msg: any = { clientId: b.clientId, name, color: peer?.color, data: b.data ?? null, at: Date.now() };
    if (type === 'patch') {
      msg.seq = ++room.seq;
      const key = String(b.data?.blockId ?? b.data?.id ?? `_doc`);
      room.blocks.set(key, { ...msg, type });
      if (room.blocks.size > 500) room.blocks.delete(room.blocks.keys().next().value!);
    } else if (peer) { if (type === 'select') peer.select = b.data; else peer.cursor = b.data; }
    bcast(room, type, msg, String(b.clientId));
    return { ok: true, seq: msg.seq, peers: room.peers.size };
  });

  // ---------- landing pages ----------
  const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  const pageOut = (p: any, full = true) => {
    const o: any = { id: p.id, name: p.name, slug: p.slug, published: !!p.published, url: `${ctx.config.baseUrl.replace(/\/$/, '')}/p/${p.slug}`, created_at: p.created_at, updated_at: p.updated_at };
    if (full) { o.design = parseJson(p.design, null); o.html = p.html; }
    return o;
  };
  const getPage = (req: Req) => {
    const p = db.get<any>('SELECT * FROM pages WHERE id = ? AND account_id = ?', Number(req.params.id), acct(req));
    if (!p) throw new HttpError(404, 'page not found');
    return p;
  };
  const pageHtml = (design: any, name: string) => designToHtml(ctx, design, { kind: 'page', subject: name });
  r.get('/api/pages', (req) => {
    const { limit, offset } = paging(req); const a = acct(req);
    const total = db.get<any>('SELECT COUNT(*) c FROM pages WHERE account_id = ?', a)!.c;
    return { items: db.all('SELECT * FROM pages WHERE account_id = ? ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?', a, limit, offset).map((p) => pageOut(p, false)), total };
  });
  r.post('/api/pages', (req, res) => {
    const b = body(req); const a = acct(req);
    if (!b.name || typeof b.name !== 'string') throw new HttpError(400, 'name is required');
    const design = asDesign(b.design ?? { version: 1, settings: {}, blocks: [] });
    const slug = slugify(String(b.slug || b.name));
    if (!slug) throw new HttpError(400, 'invalid slug');
    if (db.get('SELECT 1 x FROM pages WHERE slug = ?', slug)) throw new HttpError(409, 'slug already in use');
    const id = db.run('INSERT INTO pages (account_id,name,slug,design,html,published) VALUES (?,?,?,?,?,0)', a, b.name.trim(), slug, JSON.stringify(design), pageHtml(design, b.name)).lastInsertRowid;
    res.json(pageOut(db.get('SELECT * FROM pages WHERE id = ?', id)), 201);
  });
  r.get('/api/pages/:id', (req) => pageOut(getPage(req)));
  r.put('/api/pages/:id', (req) => {
    const p = getPage(req); const b = body(req);
    const design = b.design !== undefined ? asDesign(b.design) : parseJson(p.design, { blocks: [] });
    const name = b.name !== undefined ? String(b.name).trim() || p.name : p.name;
    let slug = p.slug;
    if (b.slug !== undefined) {
      slug = slugify(String(b.slug)); if (!slug) throw new HttpError(400, 'invalid slug');
      if (slug !== p.slug && db.get('SELECT 1 x FROM pages WHERE slug = ? AND id != ?', slug, p.id)) throw new HttpError(409, 'slug already in use');
    }
    db.run("UPDATE pages SET name=?, slug=?, design=?, html=?, updated_at=datetime('now') WHERE id=?", name, slug, JSON.stringify(design), pageHtml(design, name), p.id);
    return pageOut(db.get('SELECT * FROM pages WHERE id = ?', p.id));
  });
  r.delete('/api/pages/:id', (req) => { const p = getPage(req); db.run('DELETE FROM pages WHERE id = ?', p.id); return { ok: true }; });
  r.post('/api/pages/:id/publish', (req) => { const p = getPage(req); db.run("UPDATE pages SET published=1, updated_at=datetime('now') WHERE id=?", p.id); return pageOut({ ...p, published: 1 }); });
  r.post('/api/pages/:id/unpublish', (req) => { const p = getPage(req); db.run("UPDATE pages SET published=0, updated_at=datetime('now') WHERE id=?", p.id); return pageOut({ ...p, published: 0 }); });
  r.get('/p/:slug', (req, res) => {
    const p = db.get<any>('SELECT * FROM pages WHERE slug = ? AND published = 1', req.params.slug);
    if (!p) return res.html('<!doctype html><meta charset="utf-8"><title>Not found</title><body style="font-family:system-ui;text-align:center;padding:4rem"><h1>Page not found</h1><p>This page does not exist or is not published.</p>', 404);
    const out = renderString(p.html, {}, { escape: true });
    res.send(200, out.out, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache',
      'content-security-policy': "sandbox allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation; script-src 'none'; object-src 'none'" });
  }, { auth: 'none' });

  // ---------- campaigns ----------
  registerCampaigns(ctx, { defaultFrom: (a, s) => defaultFrom(ctx, a, s) });
  void esc; void evaluate;
}
