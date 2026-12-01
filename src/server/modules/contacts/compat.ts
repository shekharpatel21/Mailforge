import { HttpError } from '../../core/types.ts';
import type { Ctx, ContactRow } from '../../core/types.ts';
import { isEmail } from '../../core/util.ts';
import type { Store } from './store.ts';

const iso = (s: string | null | undefined) => (s ? s.replace(' ', 'T') + 'Z' : '');

export function registerCompat(ctx: Ctx, S: Store) {
  const { db, router: r } = ctx;
  const A = (req: any) => req.auth!.accountId as number;
  const wrap = (data: any[], total = data.length) => ({ Count: data.length, Data: data, Total: total });
  const page = (req: any) => ({ limit: Math.min(1000, Math.max(1, Number(req.query.get('Limit') ?? 10) || 10)), offset: Math.max(0, Number(req.query.get('Offset') ?? 0) || 0) });

  const mjContact = (c: any) => ({
    ID: c.id, Email: c.email, Name: c.name, IsExcludedFromCampaigns: c.status !== 'active' && c.status !== 'pending',
    IsOptInPending: c.status === 'pending', CreatedAt: iso(c.created_at), LastUpdateAt: iso(c.updated_at), LastActivityAt: iso(c.updated_at),
    DeliveredCount: 0, UnsubscribedAt: c.status === 'unsubscribed' ? iso(c.updated_at) : '', UnsubscribedBy: c.status === 'unsubscribed' ? 'contact' : '',
  });
  const mjList = (l: any) => ({
    ID: l.id, Name: l.name, Address: `list-${l.id}`, IsDeleted: false, CreatedAt: iso(l.created_at), IsOptInPending: !!l.double_opt_in,
    SubscriberCount: db.get<any>("SELECT COUNT(*) n FROM list_members WHERE list_id=? AND status='subscribed'", l.id)!.n,
  });
  const findContact = (accountId: number, idOrEmail: string): ContactRow => {
    const c = /^\d+$/.test(idOrEmail) ? S.getContact(accountId, Number(idOrEmail)) : S.getByEmail(accountId, decodeURIComponent(idOrEmail));
    if (!c) throw new HttpError(404, 'Object not found');
    return c;
  };
  const props = (p: any) => {
    if (Array.isArray(p)) return Object.fromEntries(p.filter((x) => x?.Name).map((x) => [x.Name, x.Value]));
    return p && typeof p === 'object' ? p : {};
  };
  const getList = (accountId: number, id: any) => { const l = S.getList(accountId, Number(id)); if (!l) throw new HttpError(404, 'Object not found'); return l; };

  r.get('/v3/REST/contact', (req) => {
    const a = A(req); const { limit, offset } = page(req);
    const where = ['c.account_id=?']; const p: any[] = [a];
    const em = req.query.get('Email'); if (em) { where.push('c.email=?'); p.push(em.toLowerCase()); }
    const ex = req.query.get('IsExcludedFromCampaigns'); if (ex) where.push(ex === 'true' ? "c.status NOT IN ('active','pending')" : "c.status IN ('active','pending')");
    const cl = req.query.get('ContactsList'); let join = '';
    if (cl) { join = 'JOIN list_members lm ON lm.contact_id=c.id'; where.push('lm.list_id=?'); p.push(Number(cl)); }
    const total = db.get<any>(`SELECT COUNT(*) n FROM contacts c ${join} WHERE ${where.join(' AND ')}`, ...p)!.n;
    const rows = db.all(`SELECT c.* FROM contacts c ${join} WHERE ${where.join(' AND ')} ORDER BY c.id LIMIT ? OFFSET ?`, ...p, limit, offset);
    return wrap(rows.map(mjContact), total);
  });
  r.get('/v3/REST/contact/:id', (req) => wrap([mjContact(findContact(A(req), req.params.id))]));
  r.post('/v3/REST/contact', (req, res) => {
    const a = A(req); const b = req.body ?? {};
    const email = String(b.Email ?? '').trim().toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, 'Invalid Email');
    if (S.getByEmail(a, email)) throw new HttpError(400, `Object already exists: ${email}`);
    const c = S.upsertContact(a, { email, name: b.Name, status: b.IsExcludedFromCampaigns ? 'blocked' : undefined });
    res.json(wrap([mjContact(c)]), 201);
  });
  r.put('/v3/REST/contact/:id', (req) => {
    const a = A(req); const c = findContact(a, req.params.id); const b = req.body ?? {};
    const st = b.IsExcludedFromCampaigns === true ? (c.status === 'active' ? 'blocked' : undefined) : b.IsExcludedFromCampaigns === false && c.status !== 'pending' ? 'active' : undefined;
    return wrap([mjContact(S.upsertContact(a, { email: c.email, name: b.Name, status: st }))]);
  });

  r.get('/v3/REST/contactdata/:id', (req) => {
    const c = findContact(A(req), req.params.id);
    return wrap([{ ID: c.id, ContactID: c.id, Data: Object.entries(c.props).map(([Name, Value]) => ({ Name, Value })) }]);
  });
  r.put('/v3/REST/contactdata/:id', (req, res) => {
    const a = A(req); const c = findContact(a, req.params.id);
    const out = S.upsertContact(a, { email: c.email, props: props(req.body?.Data) });
    res.json(wrap([{ ID: out.id, ContactID: out.id, Data: Object.entries(out.props).map(([Name, Value]) => ({ Name, Value })) }]), 200);
  });

  r.get('/v3/REST/contactmetadata', (req) => {
    const rows = db.all<any>('SELECT * FROM contact_properties WHERE account_id=? ORDER BY id', A(req));
    return wrap(rows.map((p) => ({ ID: p.id, Name: p.name, Datatype: p.type, NameSpace: 'static' })));
  });
  r.post('/v3/REST/contactmetadata', (req, res) => {
    const b = req.body ?? {}; const name = String(b.Name ?? '');
    if (!/^[A-Za-z_][\w]{0,63}$/.test(name)) throw new HttpError(400, 'Invalid Name');
    const type = ['str', 'int', 'float', 'bool', 'datetime'].includes(b.Datatype) ? b.Datatype : 'str';
    if (db.get('SELECT 1 FROM contact_properties WHERE account_id=? AND name=?', A(req), name)) throw new HttpError(400, 'Object already exists');
    const id = db.run('INSERT INTO contact_properties (account_id,name,type) VALUES (?,?,?)', A(req), name, type).lastInsertRowid;
    res.json(wrap([{ ID: id, Name: name, Datatype: type, NameSpace: 'static' }]), 201);
  });

  r.get('/v3/REST/contactslist', (req) => {
    const { limit, offset } = page(req); const a = A(req);
    const total = db.get<any>('SELECT COUNT(*) n FROM lists WHERE account_id=?', a)!.n;
    return wrap(db.all('SELECT * FROM lists WHERE account_id=? ORDER BY id LIMIT ? OFFSET ?', a, limit, offset).map(mjList), total);
  });
  r.get('/v3/REST/contactslist/:id', (req) => wrap([mjList(getList(A(req), req.params.id))]));
  r.post('/v3/REST/contactslist', (req, res) => {
    const name = String(req.body?.Name ?? '').trim();
    if (!name) throw new HttpError(400, 'Name is required');
    const id = db.run('INSERT INTO lists (account_id,name,double_opt_in) VALUES (?,?,?)', A(req), name, req.body?.IsOptInPending ? 1 : 0).lastInsertRowid;
    res.json(wrap([mjList(db.get('SELECT * FROM lists WHERE id=?', id))]), 201);
  });

  const manage = (a: number, list: any, b: any) => {
    const email = String(b.Email ?? '').trim().toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, 'Invalid Email');
    const action = String(b.Action ?? 'addforce').toLowerCase();
    if (!['addforce', 'addnoforce', 'remove', 'unsub'].includes(action)) throw new HttpError(400, `Invalid Action: ${b.Action}`);
    const existing = S.getByEmail(a, email);
    if ((action === 'remove' || action === 'unsub') && !existing) throw new HttpError(404, 'Object not found');
    const c = S.upsertContact(a, { email, name: b.Name, props: props(b.Properties) });
    const mem = db.get<any>('SELECT status FROM list_members WHERE list_id=? AND contact_id=?', list.id, c.id);
    if (action === 'addforce') {
      if (c.status === 'unsubscribed' || c.status === 'pending') S.setStatus(a, c, 'active');
      S.addToList(a, list.id, c.id, { status: 'subscribed' });
    } else if (action === 'addnoforce') {
      if (mem?.status !== 'unsubscribed' && c.status !== 'unsubscribed') S.addToList(a, list.id, c.id);
    } else if (action === 'remove') S.removeFromList(a, list.id, c.id);
    else S.unsubscribeFromList(a, list.id, c.id);
    return { Email: email, Name: c.name, ContactID: c.id, Properties: c.props, Action: action };
  };
  r.post('/v3/REST/contactslist/:id/managecontact', (req, res) => {
    const a = A(req); const list = getList(a, req.params.id);
    res.json(wrap([manage(a, list, req.body ?? {})]), 201);
  });
  const jobs = new Map<number, any>(); let jobSeq = 1;
  const runMany = (a: number, contacts: any[], lists: { ListID: any; Action: string }[]) => {
    const job = { ID: jobSeq++, Status: 'Completed', Count: 0, Errors: [] as any[] };
    db.tx(() => contacts.forEach((c: any, i: number) => {
      try {
        if (!lists.length) S.upsertContact(a, { email: String(c.Email ?? '').toLowerCase(), name: c.Name, props: props(c.Properties) });
        for (const l of lists) manage(a, getList(a, l.ListID), { ...c, Action: l.Action ?? 'addforce' });
        job.Count++;
      } catch (e: any) { job.Errors.push({ Index: i, Email: c?.Email, Error: e.message }); }
    }));
    jobs.set(job.ID, job);
    if (jobs.size > 200) jobs.delete(jobs.keys().next().value!);
    return job;
  };
  r.post('/v3/REST/contact/managemanycontacts', (req, res) => {
    const b = req.body ?? {};
    if (!Array.isArray(b.Contacts)) throw new HttpError(400, 'Contacts array required');
    const job = runMany(A(req), b.Contacts, Array.isArray(b.ContactsLists) ? b.ContactsLists : []);
    res.json(wrap([{ JobID: job.ID }]), 201);
  });
  r.post('/v3/REST/contactslist/:id/managemanycontacts', (req, res) => {
    const a = A(req); const list = getList(a, req.params.id); const b = req.body ?? {};
    if (!Array.isArray(b.Contacts)) throw new HttpError(400, 'Contacts array required');
    const job = runMany(a, b.Contacts, [{ ListID: list.id, Action: b.Action ?? 'addforce' }]);
    res.json(wrap([{ JobID: job.ID }]), 201);
  });
  const jobGet = (req: any) => { const j = jobs.get(Number(req.params.jobId)); if (!j) throw new HttpError(404, 'Object not found'); return wrap([{ ...j, JobEnd: '', Error: j.Errors.length ? JSON.stringify(j.Errors) : '', ErrorFile: '', Status: j.Status }]); };
  r.get('/v3/REST/contact/managemanycontacts/:jobId', jobGet);
  r.get('/v3/REST/contactslist/:id/managemanycontacts/:jobId', jobGet);

  r.get('/v3/REST/listrecipient', (req) => {
    const a = A(req); const { limit, offset } = page(req);
    const where = ['l.account_id=?']; const p: any[] = [a];
    const cl = req.query.get('ContactsList') ?? req.query.get('ListID'); if (cl) { where.push('lm.list_id=?'); p.push(Number(cl)); }
    const ct = req.query.get('Contact'); if (ct) { where.push('lm.contact_id=?'); p.push(Number(ct)); }
    const base = `FROM list_members lm JOIN lists l ON l.id=lm.list_id JOIN contacts c ON c.id=lm.contact_id WHERE ${where.join(' AND ')}`;
    const total = db.get<any>(`SELECT COUNT(*) n ${base}`, ...p)!.n;
    const rows = db.all<any>(`SELECT lm.*, c.email, c.status cstatus ${base} ORDER BY lm.list_id, lm.contact_id LIMIT ? OFFSET ?`, ...p, limit, offset);
    return wrap(rows.map((m) => ({ ID: m.list_id * 1000000 + m.contact_id, ContactID: m.contact_id, ListID: m.list_id, Email: m.email, IsActive: m.status === 'subscribed', IsUnsubscribed: m.status === 'unsubscribed', UnsubscribedAt: m.status === 'unsubscribed' ? '' : '', SubscribedAt: iso(m.subscribed_at) })), total);
  });
}
