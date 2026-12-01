import { HttpError } from '../../core/types.ts';
import type { Ctx, Req, ContactRow } from '../../core/types.ts';
import { isEmail, parseJson } from '../../core/util.ts';
import { need } from '../../core/auth.ts';
import { createStore, toApi, STATUSES, PROP_TYPES } from './store.ts';
import { parseCsvWithLines, prepareCsv, guessMapping, resolvePropName, extractEmail, normalizeStatus, toCsv } from './csv.ts';
import type { PreparedCsv } from './csv.ts';
import { validateRules } from './segments.ts';
import { registerPages, formFields } from './pages.ts';
import { registerCompat } from './compat.ts';

const A = (req: Req) => req.auth!.accountId;
const paging = (req: Req) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.get('limit') ?? 50) || 50));
  const page = Math.max(1, Number(req.query.get('page') ?? 1) || 1);
  return { limit, page, offset: (page - 1) * limit };
};
const idParam = (req: Req, k = 'id') => { const n = Number(req.params[k]); if (!Number.isInteger(n)) throw new HttpError(400, 'invalid id'); return n; };
const SORTS = new Set(['id', 'email', 'name', 'status', 'created_at', 'updated_at']);

export function register(ctx: Ctx): void {
  const { db, router: r, bus } = ctx;
  const S = createStore(ctx);

  // ---------- services ----------
  const sv = ctx.services;
  sv.upsertContact = S.upsertContact;
  sv.getContact = S.getContact;
  sv.resolveAudience = S.resolveAudience;
  sv.matchesSegment = S.matchesSegment;
  sv.addToList = S.addToList;
  sv.removeFromList = S.removeFromList;
  sv.unsubscribeContact = S.unsubscribeContact;
  sv.markContactBounced = S.markContactBounced;
  sv.isSuppressed = S.isSuppressed;

  // spam complaints / simulated unsubscribes recorded by sending also suppress the contact
  bus.on('message.event', (e: any) => {
    try {
      if (!e?.contactId || !e.accountId) return;
      if (e.type === 'spam') S.unsubscribeContact(e.accountId, e.contactId, { reason: 'spam' });
      else if (e.type === 'unsub' && e.data?.via !== 'contacts') S.unsubscribeContact(e.accountId, e.contactId, { reason: 'unsubscribe' });
    } catch (err: any) { ctx.log('contacts: event handler', err?.message); }
  });

  // ---------- contacts ----------
  function contactFilterSql(req: Req) {
    const where = ['c.account_id=?']; const p: any[] = [A(req)]; let join = '';
    const q = req.query.get('q')?.trim();
    if (q) { where.push("(c.email LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')"); const l = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'; p.push(l, l); }
    const st = req.query.get('status'); if (st) { where.push('c.status=?'); p.push(st); }
    const list = req.query.get('list');
    if (list) {
      join = ' JOIN list_members lm ON lm.contact_id=c.id JOIN lists l ON l.id=lm.list_id';
      where.push('lm.list_id=? AND l.account_id=?'); p.push(Number(list), A(req));
      const ls = req.query.get('list_status'); if (ls) { where.push('lm.status=?'); p.push(ls); }
    }
    return { where: where.join(' AND '), p, join };
  }
  function sortSql(req: Req) {
    let s = req.query.get('sort') ?? '-id'; let dir = 'ASC';
    if (s.startsWith('-')) { dir = 'DESC'; s = s.slice(1); }
    const m = s.split(':'); if (m[1]?.toLowerCase() === 'desc') dir = 'DESC'; else if (m[1]?.toLowerCase() === 'asc') dir = 'ASC';
    const f = SORTS.has(m[0]) ? m[0] : 'id';
    return `c.${f} ${dir}, c.id ${dir}`;
  }
  function queryContacts(req: Req, pg: { limit: number; offset: number } | null): { rows: ContactRow[]; total: number } {
    const f = contactFilterSql(req);
    const seg = req.query.get('segment');
    if (seg) {
      const rules = S.segmentRules(A(req), Number(seg));
      if (!rules) throw new HttpError(404, 'segment not found');
      const all = db.all(`SELECT c.* FROM contacts c${f.join} WHERE ${f.where} ORDER BY ${sortSql(req)}`, ...f.p).map(S.toContact);
      const m = S.segmentContacts(A(req), rules, all);
      return { rows: pg ? m.slice(pg.offset, pg.offset + pg.limit) : m, total: m.length };
    }
    const total = db.get<any>(`SELECT COUNT(*) n FROM contacts c${f.join} WHERE ${f.where}`, ...f.p)!.n;
    const sql = `SELECT c.* FROM contacts c${f.join} WHERE ${f.where} ORDER BY ${sortSql(req)}` + (pg ? ' LIMIT ? OFFSET ?' : '');
    return { rows: db.all(sql, ...f.p, ...(pg ? [pg.limit, pg.offset] : [])).map(S.toContact), total };
  }

  r.get('/api/contacts', (req) => {
    const pg = paging(req);
    const { rows, total } = queryContacts(req, pg);
    return { items: rows.map(toApi), total, page: pg.page, limit: pg.limit };
  });

  const checkLists = (a: number, ids: any): number[] => {
    if (ids === undefined) return [];
    if (!Array.isArray(ids)) throw new HttpError(400, 'lists must be an array of list ids');
    return ids.map((x) => { const n = Number(x); if (!S.getList(a, n)) throw new HttpError(400, `list ${x} not found`); return n; });
  };

  r.post('/api/contacts', (req, res) => {
    const a = A(req); const b = req.body ?? {};
    const email = String(b.email ?? '').trim().toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, 'valid email required');
    if (S.getByEmail(a, email)) throw new HttpError(409, 'contact already exists');
    const lists = checkLists(a, b.lists);
    const c = db.tx(() => {
      const c = S.upsertContact(a, { email, name: b.name, props: b.props, status: b.status });
      for (const l of lists) S.addToList(a, l, c.id);
      return c;
    });
    res.json(withLists(c), 201);
  });

  r.post('/api/contacts/import', (req) => importContacts(req));
  r.get('/api/contacts/export', (req, res) => {
    const { rows } = queryContacts(req, null);
    const keys: string[] = []; const seen = new Set<string>();
    for (const c of rows) for (const k of Object.keys(c.props)) if (!seen.has(k)) { seen.add(k); keys.push(k); }
    const out: unknown[][] = [['email', 'name', 'status', 'created_at', ...keys.map((k) => k)]];
    for (const c of rows) out.push([c.email, c.name, c.status, c.created_at, ...keys.map((k) => c.props[k])]);
    res.send(200, '\uFEFF' + toCsv(out), { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="contacts.csv"' });
  });

  const withLists = (c: ContactRow) => ({
    ...toApi(c),
    lists: db.all("SELECT l.id, l.name, lm.status FROM list_members lm JOIN lists l ON l.id=lm.list_id WHERE lm.contact_id=? AND l.account_id=? ORDER BY l.name", c.id, c.account_id),
  });
  const mustContact = (req: Req) => { const c = S.getContact(A(req), idParam(req)); if (!c) throw new HttpError(404, 'contact not found'); return c; };

  r.get('/api/contacts/:id', (req) => withLists(mustContact(req)));
  r.patch('/api/contacts/:id', (req) => {
    const c = mustContact(req); const b = req.body ?? {};
    if (b.status !== undefined && !STATUSES.includes(b.status)) throw new HttpError(400, `invalid status "${b.status}"`);
    if (b.name !== undefined && typeof b.name !== 'string') throw new HttpError(400, 'name must be a string');
    if (b.props !== undefined && (typeof b.props !== 'object' || b.props === null || Array.isArray(b.props))) throw new HttpError(400, 'props must be an object');
    const a = A(req);
    db.tx(() => {
      if (b.name !== undefined && b.name !== c.name) db.run("UPDATE contacts SET name=?, updated_at=datetime('now') WHERE id=?", b.name, c.id);
      // upsert handles props merge, status + events
      S.upsertContact(a, { email: c.email, props: b.props, status: b.status });
    });
    const out = S.getContact(a, c.id)!;
    if (b.name !== undefined && b.name !== c.name && b.props === undefined && (b.status === undefined || b.status === c.status)) bus.emit('contact.updated', { accountId: a, contact: out });
    return withLists(out);
  });
  r.delete('/api/contacts/:id', (req) => {
    const c = mustContact(req);
    db.tx(() => {
      db.run('DELETE FROM workflow_runs WHERE contact_id=?', c.id);
      db.run('DELETE FROM contacts WHERE id=? AND account_id=?', c.id, A(req));
    });
    return { ok: true };
  });

  r.get('/api/contacts/:id/timeline', (req) => {
    const c = mustContact(req); const a = A(req);
    const events = db.all<any>(`SELECT e.id, e.type, e.message_id, e.campaign_id, e.data, e.created_at, m.subject FROM events e LEFT JOIN messages m ON m.id=e.message_id WHERE e.account_id=? AND e.contact_id=? ORDER BY e.id DESC LIMIT 200`, a, c.id)
      .map((e) => ({ ...e, data: parseJson(e.data, null) }));
    const messages = db.all(`SELECT id, uuid, source, campaign_id, workflow_id, subject, status, from_email, to_email, created_at, sent_at FROM messages WHERE account_id=? AND (contact_id=? OR to_email=?) ORDER BY id DESC LIMIT 200`, a, c.id, c.email);
    return { events, messages };
  });

  r.get('/api/contacts/:id/gdpr-export', (req, res) => {
    need(req, 'editor');
    const c = mustContact(req); const a = A(req);
    const data = {
      exported_at: new Date().toISOString(),
      contact: toApi(c),
      lists: db.all('SELECT l.id, l.name, lm.status, lm.subscribed_at FROM list_members lm JOIN lists l ON l.id=lm.list_id WHERE lm.contact_id=?', c.id),
      suppression: db.get('SELECT email, reason, created_at FROM suppressions WHERE account_id=? AND email=?', a, c.email) ?? null,
      messages: db.all('SELECT id, uuid, source, campaign_id, workflow_id, from_email, to_email, subject, text, html, status, created_at, sent_at FROM messages WHERE account_id=? AND (contact_id=? OR to_email=?) ORDER BY id', a, c.id, c.email),
      events: db.all('SELECT id, type, message_id, campaign_id, data, ip, user_agent, created_at FROM events WHERE account_id=? AND (contact_id=? OR message_id IN (SELECT id FROM messages WHERE account_id=? AND to_email=?)) ORDER BY id', a, c.id, a, c.email).map((e: any) => ({ ...e, data: parseJson(e.data, null) })),
      workflow_runs: db.all('SELECT id, workflow_id, status, current_node, created_at FROM workflow_runs WHERE contact_id=?', c.id),
    };
    res.send(200, JSON.stringify(data, null, 2), { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="contact-${c.id}-gdpr.json"` });
  });
  r.delete('/api/contacts/:id/gdpr', (req) => {
    need(req, 'admin');
    const c = mustContact(req); const a = A(req);
    return db.tx(() => {
      const msgIds = db.all<any>('SELECT id FROM messages WHERE account_id=? AND (contact_id=? OR to_email=?)', a, c.id, c.email).map((m) => m.id);
      let events = db.run('DELETE FROM events WHERE account_id=? AND contact_id=?', a, c.id).changes;
      for (const id of msgIds) events += db.run('DELETE FROM events WHERE message_id=?', id).changes;
      for (const id of msgIds) { db.run('DELETE FROM message_links WHERE message_id=?', id); db.run('DELETE FROM messages WHERE id=?', id); }
      db.run('DELETE FROM workflow_runs WHERE contact_id=?', c.id);
      db.run('DELETE FROM suppressions WHERE account_id=? AND email=?', a, c.email);
      db.run('DELETE FROM contacts WHERE id=? AND account_id=?', c.id, a);
      return { ok: true, erased: { contact: 1, messages: msgIds.length, events } };
    });
  });

  // ---------- import ----------
  function importContacts(req: Req) {
    const a = A(req); const b = req.body ?? {};
    let p: PreparedCsv;
    if (typeof b.csv === 'string') {
      const { rows, lines } = parseCsvWithLines(b.csv);
      if (rows.length < 1) throw new HttpError(400, 'the CSV file is empty');
      p = prepareCsv(rows, lines);
    } else if (Array.isArray(b.rows)) {
      if (b.rows.length && Array.isArray(b.rows[0])) p = prepareCsv(b.rows.map((r: any[]) => r.map((x) => (x === null || x === undefined ? '' : String(x)))));
      else {
        const keys: string[] = [];
        for (const row of b.rows) if (row && !Array.isArray(row)) for (const k of Object.keys(row)) if (!keys.includes(k)) keys.push(k);
        p = { header: keys, data: b.rows.map((row: any) => keys.map((k) => row?.[k])), lines: b.rows.map((_: any, i: number) => i + 1), headerLine: 0, headerless: false };
      }
    } else throw new HttpError(400, 'csv string or rows array required');
    const { header, data } = p;
    if (data.length > 200000) throw new HttpError(413, 'too many rows (max 200000)');
    let listId: number | null = null;
    if (b.listId !== undefined && b.listId !== null && b.listId !== '') { listId = Number(b.listId); if (!S.getList(a, listId)) throw new HttpError(400, 'list not found'); }
    const defs = S.propDefs(a);
    const given = b.mapping && typeof b.mapping === 'object' ? b.mapping : null;
    const guessed = guessMapping(p, Object.keys(defs));
    const cols = header.map((h, i) => {
      let m: string | undefined = given ? given[h] : guessed[h];
      if (!m || m === 'skip' || m === 'ignore') return undefined;
      m = String(m);
      if (m.startsWith('prop:')) {
        // tidy names like "Mobile/WhatsApp" or "Phone #" instead of failing the whole import
        return 'prop:' + resolvePropName(m.slice(5), Object.keys(defs), i);
      }
      if (!['email', 'name', 'firstname', 'lastname', 'status'].includes(m)) throw new HttpError(400, `invalid mapping target "${m}" for column "${h}"`);
      return m;
    });
    if (!cols.includes('email')) throw new HttpError(400, `no column is mapped to Email (columns found: ${header.slice(0, 10).join(', ') || 'none'})`);
    // auto-register new custom properties (first/last name are kept as properties too, for personalisation)
    const newProps = new Set(cols.filter((m): m is string => !!m?.startsWith('prop:')).map((m) => m.slice(5)));
    if (cols.includes('firstname')) newProps.add('firstname');
    if (cols.includes('lastname')) newProps.add('lastname');
    for (const n of newProps) if (!defs[n]) db.run('INSERT OR IGNORE INTO contact_properties (account_id,name,type) VALUES (?,?,?)', a, n, 'str');
    const result = { created: 0, updated: 0, skipped: 0, errors: [] as { row: number; error: string }[], header: p.headerless ? null : p.headerLine };
    const update = b.updateExisting === true || b.updateExisting === 'true';
    const list = listId ? S.getList(a, listId) : null;
    db.tx(() => {
      data.forEach((row, i) => {
        const rowNo = p.lines[i] ?? i + 2;
        try {
          if (!Array.isArray(row) || row.every((x) => x === null || x === undefined || String(x).trim() === '')) return;
          const o: any = { props: {} }; let first = '', last = '';
          cols.forEach((m, j) => {
            if (!m) return; const v = row[j];
            if (v === undefined || v === null || String(v).trim() === '') return;
            const s = typeof v === 'string' ? v.replace(/[​-‍⁠﻿]/g, '').trim() : v;
            if (s === '') return;
            if (m === 'email') { if (!o.email) o.email = extractEmail(s); }
            else if (m === 'name') o.name = String(s);
            else if (m === 'firstname') { first = String(s); o.props.firstname = first; }
            else if (m === 'lastname') { last = String(s); o.props.lastname = last; }
            else if (m === 'status') { const st = normalizeStatus(s); if (st) o.status = st; }
            else o.props[m.slice(5)] = s;
          });
          if (!o.name && (first || last)) o.name = [first, last].filter(Boolean).join(' ');
          if (!isEmail(o.email)) { result.errors.push({ row: rowNo, error: o.email ? `invalid email "${o.email}"` : 'missing email' }); return; }
          if (o.status && !STATUSES.includes(o.status)) delete o.status;
          const ex = S.getByEmail(a, o.email);
          let c: ContactRow;
          if (ex) {
            if (update) { c = S.upsertContact(a, o); result.updated++; } else { c = ex; result.skipped++; }
          } else { c = S.upsertContact(a, o); result.created++; }
          if (list) {
            const prev = db.get<any>('SELECT status FROM list_members WHERE list_id=? AND contact_id=?', list.id, c.id)?.status;
            if (prev !== 'unsubscribed') S.addToList(a, list.id, c.id, { status: b.doubleOptIn ? undefined : 'subscribed' } as any); // never resurrect a list unsubscribe
          }
        } catch (e: any) { result.errors.push({ row: rowNo, error: e.message }); }
      });
    });
    return result;
  }

  // ---------- custom properties ----------
  r.get('/api/contact-properties', (req) => {
    const items = db.all('SELECT id, name, type FROM contact_properties WHERE account_id=? ORDER BY name', A(req));
    return { items, total: items.length };
  });
  r.post('/api/contact-properties', (req, res) => {
    const b = req.body ?? {}; const name = String(b.name ?? '').trim(); const type = String(b.type ?? 'str');
    if (!/^[A-Za-z_][\w]{0,63}$/.test(name)) throw new HttpError(400, 'name must be letters, digits, underscore (max 64)');
    if (!PROP_TYPES.includes(type)) throw new HttpError(400, `type must be one of ${PROP_TYPES.join(', ')}`);
    if (db.get('SELECT 1 FROM contact_properties WHERE account_id=? AND name=?', A(req), name)) throw new HttpError(409, 'property already exists');
    const id = db.run('INSERT INTO contact_properties (account_id,name,type) VALUES (?,?,?)', A(req), name, type).lastInsertRowid;
    res.json({ id, name, type }, 201);
  });
  r.delete('/api/contact-properties/:id', (req) => {
    const n = db.run('DELETE FROM contact_properties WHERE id=? AND account_id=?', idParam(req), A(req)).changes;
    if (!n) throw new HttpError(404, 'property not found');
    return { ok: true };
  });

  // ---------- lists ----------
  const listApi = (l: any) => {
    const counts = { subscribed: 0, pending: 0, unsubscribed: 0 } as Record<string, number>;
    for (const c of db.all<any>('SELECT status, COUNT(*) n FROM list_members WHERE list_id=? GROUP BY status', l.id)) counts[c.status] = c.n;
    return { id: l.id, name: l.name, double_opt_in: !!l.double_opt_in, created_at: l.created_at, counts, ...counts };
  };
  const mustList = (req: Req) => { const l = S.getList(A(req), idParam(req)); if (!l) throw new HttpError(404, 'list not found'); return l; };
  r.get('/api/lists', (req) => {
    const items = db.all('SELECT * FROM lists WHERE account_id=? ORDER BY name', A(req)).map(listApi);
    return { items, total: items.length };
  });
  r.post('/api/lists', (req, res) => {
    const b = req.body ?? {}; const name = String(b.name ?? '').trim();
    if (!name) throw new HttpError(400, 'name required');
    const id = db.run('INSERT INTO lists (account_id,name,double_opt_in) VALUES (?,?,?)', A(req), name, b.double_opt_in ? 1 : 0).lastInsertRowid;
    res.json(listApi(S.getList(A(req), id)), 201);
  });
  r.get('/api/lists/:id', (req) => listApi(mustList(req)));
  r.patch('/api/lists/:id', (req) => {
    const l = mustList(req); const b = req.body ?? {};
    const name = b.name !== undefined ? String(b.name).trim() : l.name;
    if (!name) throw new HttpError(400, 'name required');
    db.run('UPDATE lists SET name=?, double_opt_in=? WHERE id=?', name, b.double_opt_in !== undefined ? (b.double_opt_in ? 1 : 0) : l.double_opt_in, l.id);
    return listApi(S.getList(A(req), l.id));
  });
  r.delete('/api/lists/:id', (req) => {
    const l = mustList(req);
    db.tx(() => { db.run('DELETE FROM list_members WHERE list_id=?', l.id); db.run('UPDATE forms SET list_id=NULL WHERE list_id=? AND account_id=?', l.id, A(req)); db.run('DELETE FROM lists WHERE id=?', l.id); });
    return { ok: true };
  });
  r.get('/api/lists/:id/members', (req) => {
    const l = mustList(req); const pg = paging(req);
    const where = ['lm.list_id=?', 'c.account_id=?']; const p: any[] = [l.id, A(req)];
    const st = req.query.get('status'); if (st) { where.push('lm.status=?'); p.push(st); }
    const q = req.query.get('q')?.trim(); if (q) { where.push("(c.email LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')"); const x = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'; p.push(x, x); }
    const base = `FROM list_members lm JOIN contacts c ON c.id=lm.contact_id WHERE ${where.join(' AND ')}`;
    const total = db.get<any>(`SELECT COUNT(*) n ${base}`, ...p)!.n;
    const rows = db.all<any>(`SELECT c.*, lm.status list_status, lm.subscribed_at FROM list_members lm JOIN contacts c ON c.id=lm.contact_id WHERE ${where.join(' AND ')} ORDER BY c.id DESC LIMIT ? OFFSET ?`, ...p, pg.limit, pg.offset);
    return { items: rows.map((x) => ({ ...toApi(S.toContact(x)), list_status: x.list_status, subscribed_at: x.subscribed_at })), total, page: pg.page, limit: pg.limit };
  });
  r.post('/api/lists/:id/members', (req) => {
    const l = mustList(req); const a = A(req); const b = req.body ?? {};
    const action = String(b.action ?? 'add');
    if (!['add', 'remove', 'unsubscribe'].includes(action)) throw new HttpError(400, 'action must be add|remove|unsubscribe');
    const ids = new Set<number>();
    for (const x of Array.isArray(b.contactIds) ? b.contactIds : []) { const n = Number(x); if (S.getContact(a, n)) ids.add(n); }
    let changed = 0;
    db.tx(() => {
      for (const e of Array.isArray(b.emails) ? b.emails : []) {
        const email = String(e ?? '').trim().toLowerCase();
        if (!isEmail(email)) continue;
        if (action === 'add') ids.add(S.upsertContact(a, { email }).id);
        else { const c = S.getByEmail(a, email); if (c) ids.add(c.id); }
      }
      for (const id of ids) {
        const before = db.get<any>('SELECT status FROM list_members WHERE list_id=? AND contact_id=?', l.id, id)?.status;
        if (action === 'add') S.addToList(a, l.id, id);
        else if (action === 'remove') S.removeFromList(a, l.id, id);
        else S.unsubscribeFromList(a, l.id, id);
        const after = db.get<any>('SELECT status FROM list_members WHERE list_id=? AND contact_id=?', l.id, id)?.status;
        if (before !== after) changed++;
      }
    });
    return { changed };
  });

  // ---------- segments ----------
  const segApi = (s: any) => ({ id: s.id, name: s.name, rules: parseJson(s.rules, { op: 'and', conditions: [] }), created_at: s.created_at });
  const mustSeg = (req: Req) => { const s = db.get<any>('SELECT * FROM segments WHERE id=? AND account_id=?', idParam(req), A(req)); if (!s) throw new HttpError(404, 'segment not found'); return s; };
  r.get('/api/segments', (req) => {
    const withCounts = req.query.get('counts') === '1';
    const items = db.all('SELECT * FROM segments WHERE account_id=? ORDER BY name', A(req)).map((s: any) => {
      const o: any = segApi(s);
      if (withCounts) { try { o.count = S.segmentContacts(A(req), S.validateSafe(o.rules)).length; } catch { o.count = null; } }
      return o;
    });
    return { items, total: items.length };
  });
  r.post('/api/segments', (req, res) => {
    const b = req.body ?? {}; const name = String(b.name ?? '').trim();
    if (!name) throw new HttpError(400, 'name required');
    const rules = validateRules(b.rules ?? { op: 'and', conditions: [] });
    const id = db.run('INSERT INTO segments (account_id,name,rules) VALUES (?,?,?)', A(req), name, JSON.stringify(rules)).lastInsertRowid;
    res.json(segApi(db.get('SELECT * FROM segments WHERE id=?', id)), 201);
  });
  r.post('/api/segments/preview', (req) => {
    const rules = validateRules(req.body?.rules ?? { op: 'and', conditions: [] });
    const m = S.segmentContacts(A(req), rules);
    return { count: m.length, sample: m.slice(0, 10).map(toApi) };
  }, { role: 'viewer' });
  r.get('/api/segments/:id', (req) => segApi(mustSeg(req)));
  r.patch('/api/segments/:id', (req) => {
    const s = mustSeg(req); const b = req.body ?? {};
    const name = b.name !== undefined ? String(b.name).trim() : s.name;
    if (!name) throw new HttpError(400, 'name required');
    const rules = b.rules !== undefined ? JSON.stringify(validateRules(b.rules)) : s.rules;
    db.run('UPDATE segments SET name=?, rules=? WHERE id=?', name, rules, s.id);
    return segApi(db.get('SELECT * FROM segments WHERE id=?', s.id));
  });
  r.delete('/api/segments/:id', (req) => { const s = mustSeg(req); db.run('DELETE FROM segments WHERE id=?', s.id); return { ok: true }; });
  r.get('/api/segments/:id/contacts', (req) => {
    const s = mustSeg(req); const pg = paging(req);
    const m = S.segmentContacts(A(req), S.validateSafe(parseJson(s.rules, {})));
    return { items: m.slice(pg.offset, pg.offset + pg.limit).map(toApi), total: m.length, page: pg.page, limit: pg.limit };
  });

  // ---------- forms ----------
  const formApi = (f: any) => ({
    id: f.id, name: f.name, list_id: f.list_id, config: parseJson(f.config, {}), created_at: f.created_at,
    url: `${ctx.config.baseUrl}/f/${f.id}`, embed_url: `${ctx.config.baseUrl}/f/${f.id}/embed.js`,
    embed_code: `<script src="${ctx.config.baseUrl}/f/${f.id}/embed.js" async></script>`,
  });
  const mustForm = (req: Req) => { const f = db.get<any>('SELECT * FROM forms WHERE id=? AND account_id=?', idParam(req), A(req)); if (!f) throw new HttpError(404, 'form not found'); return f; };
  const checkForm = (a: number, b: any, cur?: any) => {
    const name = b.name !== undefined ? String(b.name).trim() : cur?.name;
    if (!name) throw new HttpError(400, 'name required');
    let list_id = b.list_id !== undefined ? b.list_id : cur?.list_id ?? null;
    if (list_id === '' ) list_id = null;
    if (list_id !== null && list_id !== undefined) { list_id = Number(list_id); if (!S.getList(a, list_id)) throw new HttpError(400, 'list not found'); }
    let cfg = b.config !== undefined ? b.config : parseJson(cur?.config, {});
    if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) throw new HttpError(400, 'config must be an object');
    if (cfg.fields !== undefined && !Array.isArray(cfg.fields)) throw new HttpError(400, 'config.fields must be an array');
    for (const f of cfg.fields ?? []) if (!f || !/^(email|name|prop:[\w][\w .-]{0,63})$/.test(String(f.name))) throw new HttpError(400, `invalid field name "${f?.name}" (use email, name or prop:<name>)`);
    if (!cfg.fields) cfg = { ...cfg, fields: formFields(cfg) };
    if (cfg.redirectUrl && !/^https?:\/\//i.test(String(cfg.redirectUrl))) throw new HttpError(400, 'redirectUrl must be http(s)');
    return { name, list_id: list_id ?? null, config: JSON.stringify(cfg) };
  };
  r.get('/api/forms', (req) => { const items = db.all('SELECT * FROM forms WHERE account_id=? ORDER BY id DESC', A(req)).map(formApi); return { items, total: items.length }; });
  r.post('/api/forms', (req, res) => {
    const v = checkForm(A(req), req.body ?? {});
    const id = db.run('INSERT INTO forms (account_id,name,list_id,config) VALUES (?,?,?,?)', A(req), v.name, v.list_id, v.config).lastInsertRowid;
    res.json(formApi(db.get('SELECT * FROM forms WHERE id=?', id)), 201);
  });
  r.get('/api/forms/:id', (req) => formApi(mustForm(req)));
  r.patch('/api/forms/:id', (req) => {
    const f = mustForm(req); const v = checkForm(A(req), req.body ?? {}, f);
    db.run('UPDATE forms SET name=?, list_id=?, config=? WHERE id=?', v.name, v.list_id, v.config, f.id);
    return formApi(db.get('SELECT * FROM forms WHERE id=?', f.id));
  });
  r.delete('/api/forms/:id', (req) => { const f = mustForm(req); db.run('DELETE FROM forms WHERE id=?', f.id); return { ok: true }; });

  // ---------- suppressions ----------
  r.get('/api/suppressions', (req) => {
    const pg = paging(req); const where = ['account_id=?']; const p: any[] = [A(req)];
    const q = req.query.get('q')?.trim(); if (q) { where.push("email LIKE ? ESCAPE '\\'"); p.push('%' + q.replace(/[\\%_]/g, '\\$&') + '%'); }
    const rs = req.query.get('reason'); if (rs) { where.push('reason LIKE ?'); p.push(rs + '%'); }
    const total = db.get<any>(`SELECT COUNT(*) n FROM suppressions WHERE ${where.join(' AND ')}`, ...p)!.n;
    const items = db.all(`SELECT email, reason, created_at FROM suppressions WHERE ${where.join(' AND ')} ORDER BY created_at DESC, email LIMIT ? OFFSET ?`, ...p, pg.limit, pg.offset);
    return { items, total, page: pg.page, limit: pg.limit };
  });
  const suppress = (a: number, email: string, reason: string) => {
    db.run('INSERT INTO suppressions (account_id,email,reason) VALUES (?,?,?) ON CONFLICT(account_id,email) DO UPDATE SET reason=excluded.reason', a, email, reason);
    const c = S.getByEmail(a, email);
    if (c && (c.status === 'active' || c.status === 'pending')) {
      db.run("UPDATE contacts SET status=?, updated_at=datetime('now') WHERE id=?", /^bounce/.test(reason) ? 'bounced' : /^(unsub|spam)/.test(reason) ? 'unsubscribed' : 'blocked', c.id);
      bus.emit('contact.updated', { accountId: a, contact: S.getContact(a, c.id) });
    }
  };
  r.post('/api/suppressions', (req, res) => {
    const b = req.body ?? {}; const a = A(req);
    const reason = String(b.reason || 'manual').slice(0, 200);
    if (Array.isArray(b.emails)) {
      // bulk: { emails: [...], reason } -> { added, invalid }
      if (b.emails.length > 100000) throw new HttpError(413, 'too many emails (max 100000)');
      const invalid: string[] = []; let added = 0;
      db.tx(() => { for (const e of b.emails) { const email = String(e ?? '').trim().toLowerCase(); if (!email) continue; if (!isEmail(email)) { invalid.push(email); continue; } suppress(a, email, reason); added++; } });
      return res.json({ added, invalid: invalid.slice(0, 100), invalidCount: invalid.length }, 201);
    }
    const email = String(b.email ?? '').trim().toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, 'valid email required');
    db.tx(() => suppress(a, email, reason));
    res.json(db.get('SELECT email, reason, created_at FROM suppressions WHERE account_id=? AND email=?', a, email), 201);
  });
  r.delete('/api/suppressions/:email', (req) => {
    const a = A(req); const email = req.params.email.trim().toLowerCase();
    const n = db.run('DELETE FROM suppressions WHERE account_id=? AND email=?', a, email).changes;
    const c = S.getByEmail(a, email);
    if (c && ['unsubscribed', 'bounced', 'blocked'].includes(c.status)) { S.setStatus(a, c, 'active'); bus.emit('contact.updated', { accountId: a, contact: S.getContact(a, c.id) }); }
    else if (!n) throw new HttpError(404, 'suppression not found');
    return { ok: true };
  });

  registerPages(ctx, S);
  registerCompat(ctx, S);
}
