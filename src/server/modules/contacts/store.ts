import { HttpError } from '../../core/types.ts';
import type { Ctx, ContactRow, Segment } from '../../core/types.ts';
import { token, isEmail, parseJson, esc } from '../../core/util.ts';
import { makeMatcher, validateRules } from './segments.ts';

export const STATUSES = ['active', 'unsubscribed', 'bounced', 'blocked', 'pending'];
const SUPPRESSED = new Set(['unsubscribed', 'bounced', 'blocked']);
export const PROP_TYPES = ['str', 'int', 'float', 'bool', 'datetime'];

export const toApi = (c: ContactRow) => ({ id: c.id, email: c.email, name: c.name, status: c.status, props: c.props, created_at: c.created_at, updated_at: c.updated_at });

export function createStore(ctx: Ctx) {
  const { db, bus } = ctx;
  const matcher = makeMatcher(db);
  const toContact = (r: any): ContactRow => ({ ...r, props: parseJson(r.props, {}) });

  const getContact = (accountId: number, id: number): ContactRow | undefined => {
    const r = db.get('SELECT * FROM contacts WHERE id=? AND account_id=?', id, accountId);
    return r ? toContact(r) : undefined;
  };
  const getByEmail = (accountId: number, email: string): ContactRow | undefined => {
    const r = db.get('SELECT * FROM contacts WHERE account_id=? AND email=?', accountId, String(email).trim().toLowerCase());
    return r ? toContact(r) : undefined;
  };
  const getByToken = (t: string): ContactRow | undefined => {
    const r = db.get('SELECT * FROM contacts WHERE token=?', t);
    return r ? toContact(r) : undefined;
  };
  const getList = (accountId: number, id: number) => db.get<any>('SELECT * FROM lists WHERE id=? AND account_id=?', id, accountId);

  // ---------- properties ----------
  function propDefs(accountId: number): Record<string, string> {
    const o: Record<string, string> = {};
    for (const r of db.all<any>('SELECT name, type FROM contact_properties WHERE account_id=?', accountId)) o[r.name] = r.type;
    return o;
  }
  /** Validate + coerce props. null values are kept (meaning delete when merging). */
  function coerceProps(accountId: number, props: any): Record<string, any> {
    if (props === undefined || props === null) return {};
    if (typeof props !== 'object' || Array.isArray(props)) throw new HttpError(400, 'props must be an object');
    const defs = propDefs(accountId);
    const out: Record<string, any> = {};
    for (const [k, v0] of Object.entries(props)) {
      if (!/^[\w][\w .-]{0,63}$/.test(k)) throw new HttpError(400, `invalid property name "${k}"`);
      let v: any = v0;
      if (v === null) { out[k] = null; continue; }
      const t = defs[k];
      if (typeof v === 'object') throw new HttpError(400, `property "${k}" must be a scalar`);
      if (t === 'int') { if (v === '' || !Number.isInteger(Number(v))) throw new HttpError(400, `property "${k}" must be an integer`); v = Number(v); }
      else if (t === 'float') { if (v === '' || !isFinite(Number(v))) throw new HttpError(400, `property "${k}" must be a number`); v = Number(v); }
      else if (t === 'bool') {
        const s = String(v).toLowerCase();
        if (['true', '1', 'yes', 'on'].includes(s)) v = true; else if (['false', '0', 'no', 'off'].includes(s)) v = false;
        else throw new HttpError(400, `property "${k}" must be a boolean`);
      } else if (t === 'datetime') { if (isNaN(Date.parse(String(v)))) throw new HttpError(400, `property "${k}" must be a date`); v = String(v); }
      else if (t === 'str') v = String(v);
      out[k] = v;
    }
    return out;
  }
  const mergeProps = (cur: Record<string, any>, add: Record<string, any>) => {
    const o = { ...cur };
    for (const [k, v] of Object.entries(add)) { if (v === null) delete o[k]; else o[k] = v; }
    return o;
  };

  // ---------- status / suppression ----------
  const reasonFor = (status: string) => (status === 'unsubscribed' ? 'unsubscribe' : status === 'bounced' ? 'bounce' : 'manual');
  function setStatus(accountId: number, c: { id: number; email: string }, status: string, reason?: string) {
    if (!STATUSES.includes(status)) throw new HttpError(400, `invalid status "${status}"`);
    db.run("UPDATE contacts SET status=?, updated_at=datetime('now') WHERE id=? AND account_id=?", status, c.id, accountId);
    if (SUPPRESSED.has(status)) {
      db.run("INSERT INTO suppressions (account_id,email,reason) VALUES (?,?,?) ON CONFLICT(account_id,email) DO UPDATE SET reason=excluded.reason, created_at=datetime('now')",
        accountId, c.email, reason || reasonFor(status));
    } else db.run('DELETE FROM suppressions WHERE account_id=? AND email=?', accountId, c.email);
  }

  // ---------- contacts ----------
  function upsertContact(accountId: number, c: { email: string; name?: string; props?: Record<string, any>; status?: string }): ContactRow {
    const email = String(c?.email ?? '').trim().toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, 'valid email required');
    if (c.status !== undefined && !STATUSES.includes(c.status)) throw new HttpError(400, `invalid status "${c.status}"`);
    if (c.name !== undefined && c.name !== null && typeof c.name !== 'string') throw new HttpError(400, 'name must be a string');
    const props = coerceProps(accountId, c.props);
    return db.tx(() => {
      const ex = getByEmail(accountId, email);
      if (ex) {
        let changed = false;
        const sets: string[] = []; const vals: any[] = [];
        if (c.name) { if (c.name !== ex.name) { sets.push('name=?'); vals.push(c.name); } }
        const merged = mergeProps(ex.props, props);
        if (JSON.stringify(merged) !== JSON.stringify(ex.props)) { sets.push('props=?'); vals.push(JSON.stringify(merged)); }
        if (sets.length) { db.run(`UPDATE contacts SET ${sets.join(', ')}, updated_at=datetime('now') WHERE id=?`, ...vals, ex.id); changed = true; }
        if (c.status && c.status !== ex.status) { setStatus(accountId, ex, c.status); changed = true; }
        const out = getContact(accountId, ex.id)!;
        if (changed) bus.emit('contact.updated', { accountId, contact: out });
        return out;
      }
      let status = c.status;
      let supReason: string | undefined;
      if (!status) {
        const sup = db.get<any>('SELECT reason FROM suppressions WHERE account_id=? AND email=?', accountId, email);
        if (sup) { status = /^bounce/.test(sup.reason) ? 'bounced' : /unsub|spam/.test(sup.reason) ? 'unsubscribed' : 'blocked'; supReason = sup.reason; }
      }
      status = status ?? 'active';
      const clean = mergeProps({}, props);
      const id = db.run('INSERT INTO contacts (account_id,email,name,status,props,token) VALUES (?,?,?,?,?,?)',
        accountId, email, c.name ?? '', status, JSON.stringify(clean), token(18)).lastInsertRowid;
      if (SUPPRESSED.has(status) && !supReason) setStatus(accountId, { id, email }, status);
      const out = getContact(accountId, id)!;
      bus.emit('contact.created', { accountId, contact: out });
      return out;
    });
  }

  function isSuppressed(accountId: number, email: string): boolean {
    const e = String(email ?? '').trim().toLowerCase();
    if (db.get('SELECT 1 FROM suppressions WHERE account_id=? AND email=?', accountId, e)) return true;
    const c = db.get<any>('SELECT status FROM contacts WHERE account_id=? AND email=?', accountId, e);
    return !!c && SUPPRESSED.has(c.status);
  }

  // ---------- confirm message (double opt-in) ----------
  function pickFrom(accountId: number): { email: string; name?: string } {
    const s = db.get<any>("SELECT email, name FROM senders WHERE account_id=? ORDER BY (status='verified') DESC, id LIMIT 1", accountId);
    if (s) return { email: s.email, name: s.name || undefined };
    return { email: 'no-reply@mailforge.local', name: 'Mailforge' };
  }
  function sendConfirm(accountId: number, list: any, contact: ContactRow, memberToken: string) {
    const q = ctx.services.queueMessage;
    if (!q) { ctx.log('contacts: queueMessage unavailable, confirmation not sent for', contact.email); return; }
    const link = `${ctx.config.baseUrl}/confirm/${memberToken}`;
    const subject = `Please confirm your subscription to ${list.name}`;
    const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto"><h2>Confirm your subscription</h2><p>Please confirm that you want to join <b>${esc(list.name)}</b>.</p><p><a href="${esc(link)}" style="background:#e8590c;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">Confirm subscription</a></p><p style="color:#666;font-size:13px">Or open this link: ${esc(link)}<br>If you did not ask for this, ignore this email.</p></div>`;
    const text = `Please confirm your subscription to ${list.name}:\n${link}\n\nIf you did not ask for this, ignore this email.`;
    try {
      q({ accountId, source: 'api', to: { email: contact.email, name: contact.name || undefined }, from: pickFrom(accountId), subject, html, text, contactId: contact.id, trackOpens: false, trackClicks: false });
    } catch (e: any) { ctx.log('contacts: confirm message failed', e?.message); }
  }

  // ---------- lists ----------
  function addToList(accountId: number, listId: number, contactId: number, opts?: { status?: 'subscribed' | 'pending' | 'unsubscribed' }) {
    const list = getList(accountId, listId);
    if (!list) throw new HttpError(404, 'list not found');
    const contact = getContact(accountId, contactId);
    if (!contact) throw new HttpError(404, 'contact not found');
    const want = opts?.status ?? (list.double_opt_in ? 'pending' : 'subscribed');
    const ex = db.get<any>('SELECT * FROM list_members WHERE list_id=? AND contact_id=?', listId, contactId);
    let mtoken: string;
    if (ex) {
      if (ex.status === want) return;
      if (!opts?.status && ex.status === 'subscribed') return;
      mtoken = ex.token;
      db.run("UPDATE list_members SET status=?, subscribed_at=datetime('now') WHERE list_id=? AND contact_id=?", want, listId, contactId);
    } else {
      mtoken = token(18);
      db.run('INSERT INTO list_members (list_id,contact_id,status,token) VALUES (?,?,?,?)', listId, contactId, want, mtoken);
    }
    if (want === 'pending') sendConfirm(accountId, list, contact, mtoken);
    if (want === 'subscribed' && ex?.status !== 'subscribed') bus.emit('list.joined', { accountId, listId, contactId });
    if (want === 'unsubscribed' && ex?.status === 'subscribed') bus.emit('list.left', { accountId, listId, contactId });
  }
  function removeFromList(accountId: number, listId: number, contactId: number) {
    if (!getList(accountId, listId)) throw new HttpError(404, 'list not found');
    if (!getContact(accountId, contactId)) throw new HttpError(404, 'contact not found');
    const r = db.run('DELETE FROM list_members WHERE list_id=? AND contact_id=?', listId, contactId);
    if (r.changes) bus.emit('list.left', { accountId, listId, contactId });
  }
  function unsubscribeFromList(accountId: number, listId: number, contactId: number) {
    const ex = db.get<any>('SELECT status FROM list_members WHERE list_id=? AND contact_id=?', listId, contactId);
    if (!ex || ex.status === 'unsubscribed') return;
    db.run("UPDATE list_members SET status='unsubscribed' WHERE list_id=? AND contact_id=?", listId, contactId);
    bus.emit('list.left', { accountId, listId, contactId });
  }
  function confirmMember(mtoken: string): { ok: boolean; list?: any; already?: boolean } {
    const m = db.get<any>('SELECT lm.*, l.account_id, l.name lname FROM list_members lm JOIN lists l ON l.id=lm.list_id WHERE lm.token=?', mtoken);
    if (!m) return { ok: false };
    if (m.status === 'subscribed') return { ok: true, already: true, list: { id: m.list_id, name: m.lname } };
    if (m.status !== 'pending') return { ok: false };
    db.run("UPDATE list_members SET status='subscribed', subscribed_at=datetime('now') WHERE list_id=? AND contact_id=?", m.list_id, m.contact_id);
    const c = getContact(m.account_id, m.contact_id);
    if (c && (c.status === 'pending' || c.status === 'unsubscribed')) { setStatus(m.account_id, c, 'active'); bus.emit('contact.updated', { accountId: m.account_id, contact: getContact(m.account_id, c.id) }); }
    bus.emit('list.joined', { accountId: m.account_id, listId: m.list_id, contactId: m.contact_id });
    return { ok: true, list: { id: m.list_id, name: m.lname } };
  }

  function unsubscribeContact(accountId: number, contactId: number, opts?: { listId?: number; reason?: string }) {
    const c = getContact(accountId, contactId);
    if (!c) throw new HttpError(404, 'contact not found');
    if (opts?.listId) {
      if (!getList(accountId, opts.listId)) throw new HttpError(404, 'list not found');
      unsubscribeFromList(accountId, opts.listId, contactId);
      return;
    }
    const was = c.status;
    if (was !== 'bounced' && was !== 'blocked') setStatus(accountId, c, 'unsubscribed', opts?.reason === 'spam' ? 'spam' : 'unsubscribe');
    for (const m of db.all<any>("SELECT lm.list_id FROM list_members lm JOIN lists l ON l.id=lm.list_id WHERE lm.contact_id=? AND l.account_id=? AND lm.status IN ('subscribed','pending')", contactId, accountId)) {
      unsubscribeFromList(accountId, m.list_id, contactId);
    }
    if (was !== 'unsubscribed') bus.emit('contact.updated', { accountId, contact: getContact(accountId, contactId) });
  }

  function markContactBounced(accountId: number, email: string, reason: string) {
    const e = String(email ?? '').trim().toLowerCase();
    if (!e) return;
    const r = reason ? `bounce: ${String(reason).slice(0, 200)}` : 'bounce';
    const c = getByEmail(accountId, e);
    if (!c) {
      db.run("INSERT INTO suppressions (account_id,email,reason) VALUES (?,?,?) ON CONFLICT(account_id,email) DO UPDATE SET reason=excluded.reason", accountId, e, r);
      return;
    }
    if (c.status === 'bounced') return;
    setStatus(accountId, c, 'bounced', r);
    bus.emit('contact.updated', { accountId, contact: getContact(accountId, c.id) });
  }

  // ---------- segments / audience ----------
  const matchesSegment = (accountId: number, rules: Segment, contact: ContactRow) => matcher(accountId, rules, contact);
  const segmentRules = (accountId: number, id: number): Segment | undefined => {
    const s = db.get<any>('SELECT rules FROM segments WHERE id=? AND account_id=?', id, accountId);
    return s ? validateSafe(parseJson(s.rules, {})) : undefined;
  };
  function validateSafe(r: any): Segment { try { return validateRules(r); } catch { return { op: 'and', conditions: [] }; } }

  function resolveAudience(accountId: number, a: { listId?: number | null; segmentId?: number | null }): ContactRow[] {
    if (!a?.listId && !a?.segmentId) return [];
    let rows: any[];
    if (a.listId) {
      rows = db.all("SELECT c.* FROM list_members lm JOIN contacts c ON c.id=lm.contact_id JOIN lists l ON l.id=lm.list_id WHERE lm.list_id=? AND l.account_id=? AND c.account_id=? AND lm.status='subscribed' AND c.status='active' ORDER BY c.id", a.listId, accountId, accountId);
    } else rows = db.all("SELECT * FROM contacts WHERE account_id=? AND status='active' ORDER BY id", accountId);
    let out = rows.map(toContact);
    if (a.segmentId) {
      const rules = segmentRules(accountId, a.segmentId);
      if (!rules) return [];
      out = out.filter((c) => matcher(accountId, rules, c));
    }
    const sup = new Set(db.all<any>('SELECT email FROM suppressions WHERE account_id=?', accountId).map((r) => r.email));
    const seen = new Set<number>();
    return out.filter((c) => !sup.has(c.email) && !seen.has(c.id) && (seen.add(c.id), true));
  }

  /** All contacts in account matching rules (optionally pre-restricted by SQL filter). */
  function segmentContacts(accountId: number, rules: Segment, base?: ContactRow[]): ContactRow[] {
    const all = base ?? db.all('SELECT * FROM contacts WHERE account_id=? ORDER BY id', accountId).map(toContact);
    return all.filter((c) => matcher(accountId, rules, c));
  }

  return {
    toContact, getContact, getByEmail, getByToken, getList, propDefs, coerceProps, mergeProps, setStatus,
    upsertContact, isSuppressed, addToList, removeFromList, unsubscribeFromList, confirmMember, sendConfirm,
    unsubscribeContact, markContactBounced, matchesSegment, resolveAudience, segmentContacts, segmentRules, validateSafe,
  };
}
export type Store = ReturnType<typeof createStore>;
