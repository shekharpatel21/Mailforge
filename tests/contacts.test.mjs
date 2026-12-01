import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
let proc, base, dir, cookie = '', basic = '';
const call = async (method, path, body, headers = {}) => {
  const h = { cookie, ...headers };
  let b = body;
  if (body !== undefined && typeof body !== 'string') { b = JSON.stringify(body); h['content-type'] = 'application/json'; }
  const r = await fetch(base + path, { method, headers: h, body: b, redirect: 'manual' });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, headers: r.headers };
};
const db = () => new DatabaseSync(join(dir, 'mailforge.db'), { readOnly: true });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mf-contacts-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const root = fileURLToPath(new URL('..', import.meta.url));
  // Boot only core + contacts (other modules may be absent/in flux) with fake sending services.
  const boot = join(dir, 'boot.ts');
  writeFileSync(boot, `
import { EventEmitter } from 'node:events';
import { appendFileSync } from 'node:fs';
import { openDb } from '${pathToFileURL(root).href}src/server/core/db.ts';
import { createRouter, startHttp } from '${pathToFileURL(root).href}src/server/core/http.ts';
import { makeResolveAuth, registerAuthRoutes } from '${pathToFileURL(root).href}src/server/core/auth.ts';
import { register } from '${pathToFileURL(root).href}src/server/modules/contacts/index.ts';
const port = Number(process.env.PORT);
const config: any = { dataDir: process.env.DATA_DIR, port, host: '127.0.0.1', baseUrl: 'http://127.0.0.1:' + port, smtpPort: 0, inboundSmtpPort: 0, publicDir: '/nonexistent' };
const db = openDb(config.dataDir); const router = createRouter(); const bus = new EventEmitter();
const ctx: any = { db, bus, router, services: {}, config, log: () => {} };
const q = (name: string) => (x: any) => { appendFileSync(config.dataDir + '/' + name + '.jsonl', JSON.stringify(x) + '\\n'); return 1; };
ctx.services.queueMessage = q('queue'); ctx.services.recordEvent = (e: any) => { q('events')(e); bus.emit('message.event', { ...e, accountId: e.accountId }); return 1; };
for (const ev of ['contact.created','contact.updated','list.joined','list.left']) bus.on(ev, q('bus'+'-'+ev));
registerAuthRoutes(ctx); register(ctx);
startHttp(ctx, router, makeResolveAuth(ctx)).listen(port, '127.0.0.1');
`);
  proc = spawn(process.execPath, ['--import', 'tsx', '--no-warnings', boot], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, SMTP_PORT: String(await freePort()), INBOUND_SMTP_PORT: String(await freePort()) },
    stdio: process.env.MF_DEBUG ? 'inherit' : 'ignore',
  });
  for (let i = 0; i < 100; i++) { try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
  const r = await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.co', password: 'secret12' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
  const k = await call('POST', '/api/api-keys', { name: 't' });
  if (k.json?.public_key) basic = 'Basic ' + Buffer.from(`${k.json.public_key}:${k.json.secret_key}`).toString('base64');
});
const jsonl = (n) => (existsSync(join(dir, n + '.jsonl')) ? readFileSync(join(dir, n + '.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
after(() => { proc?.kill(); try { rmSync(dir, { recursive: true, force: true }); } catch {} });

test('contacts CRUD + validation', async () => {
  assert.equal((await call('POST', '/api/contacts', { email: 'bad' })).status, 400);
  await call('POST', '/api/contact-properties', { name: 'age', type: 'int' });
  assert.equal((await call('POST', '/api/contact-properties', { name: 'age', type: 'int' })).status, 409);
  const c = await call('POST', '/api/contacts', { email: 'Alice@Example.com', name: 'Alice', props: { age: '30', city: 'Paris' } });
  assert.equal(c.status, 201);
  assert.equal(c.json.email, 'alice@example.com');
  assert.equal(c.json.props.age, 30);
  assert.equal((await call('POST', '/api/contacts', { email: 'alice@example.com' })).status, 409);
  assert.equal((await call('POST', '/api/contacts', { email: 'x@example.com', props: { age: 'abc' } })).status, 400);
  const p = await call('PATCH', `/api/contacts/${c.json.id}`, { name: 'Alice B', props: { city: null, vip: true } });
  assert.equal(p.json.name, 'Alice B'); assert.equal(p.json.props.city, undefined); assert.equal(p.json.props.vip, true);
  const g = await call('GET', `/api/contacts/${c.json.id}`);
  assert.ok(Array.isArray(g.json.lists));
  const l = await call('GET', '/api/contacts?q=alice');
  assert.equal(l.json.total, 1);
  assert.equal((await call('GET', '/api/contacts/99999')).status, 404);
  assert.equal((await call('DELETE', `/api/contacts/${c.json.id}`)).status, 200);
});

test('import / export CSV', async () => {
  const csv = 'Email,Name,Company\r\nu1@x.com,"Smith, Jo",Acme\r\nu2@x.com,Bob,"Big ""Co"""\r\nnot-an-email,Z,Q\r\n=cmd@x.com,Evil,=1+1\r\n';
  const list = (await call('POST', '/api/lists', { name: 'Imp' })).json;
  const r = await call('POST', '/api/contacts/import', { csv, listId: list.id });
  assert.equal(r.json.created, 3); assert.equal(r.json.errors.length, 1); assert.equal(r.json.errors[0].row, 4);
  const r2 = await call('POST', '/api/contacts/import', { csv, listId: list.id });
  assert.equal(r2.json.created, 0); assert.equal(r2.json.skipped, 3);
  const r3 = await call('POST', '/api/contacts/import', { csv: 'e,n\nu1@x.com,New Name', mapping: { e: 'email', n: 'name' }, updateExisting: true });
  assert.equal(r3.json.updated, 1);
  assert.equal((await call('GET', `/api/lists/${list.id}`)).json.counts.subscribed, 3);
  const ex = await call('GET', `/api/contacts/export?list=${list.id}`);
  assert.match(ex.headers.get('content-type'), /text\/csv/);
  assert.match(ex.text, /^email,name,status,created_at,Company/);
  const raw = Buffer.from(await (await fetch(base + `/api/contacts/export?list=${list.id}`, { headers: { cookie } })).arrayBuffer());
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'export has UTF-8 BOM for Excel');
  assert.match(ex.text, /"Big ""Co"""/);
  assert.ok(ex.text.includes("'=1+1"), "formula injection neutralised");
  const rows = await call('POST', '/api/contacts/import', { rows: [{ email: 'r1@x.com', name: 'R' }] });
  assert.equal(rows.json.created, 1);
});

test('lists, double opt-in, confirm, unsubscribe, preferences', async () => {
  const events = [];
  const list = (await call('POST', '/api/lists', { name: 'DOI', double_opt_in: true })).json;
  const r = await call('POST', `/api/lists/${list.id}/members`, { emails: ['doi@x.com'], action: 'add' });
  assert.equal(r.json.changed, 1);
  let d = db();
  const m = d.prepare('SELECT * FROM list_members WHERE list_id=?').get(list.id);
  d.close();
  assert.equal(m.status, 'pending');
  assert.equal((await call('GET', `/api/lists/${list.id}`)).json.counts.pending, 1);
  const q = jsonl('queue').find((x) => x.to.email === 'doi@x.com');
  assert.ok(q && q.text.includes('/confirm/' + m.token), 'confirmation message queued');
  assert.ok(jsonl('bus-contact.created').some((x) => x.contact.email === 'doi@x.com'));
  assert.equal((await call('GET', `/confirm/${m.token}`)).status, 200);
  assert.equal((await call('GET', `/api/lists/${list.id}/members?status=subscribed`)).json.total, 1);
  assert.equal((await call('GET', '/confirm/nope')).status, 404);
  const c = (await call('GET', '/api/contacts?q=doi@x.com')).json.items[0];
  d = db(); const tok = d.prepare('SELECT token FROM contacts WHERE id=?').get(c.id).token; d.close();
  // GET does not unsubscribe
  const g = await call('GET', `/unsubscribe/${tok}`);
  assert.match(g.text, /Yes, unsubscribe/);
  assert.equal((await call('GET', `/api/contacts/${c.id}`)).json.status, 'active');
  const pref = await call('GET', `/preferences/${tok}`);
  assert.match(pref.text, new RegExp(`list_${list.id}`));
  await call('POST', `/preferences/${tok}`, `name=Dee`, { 'content-type': 'application/x-www-form-urlencoded' });
  const after = (await call('GET', `/api/contacts/${c.id}`)).json;
  assert.equal(after.name, 'Dee'); assert.equal(after.lists[0].status, 'unsubscribed');
  await call('POST', `/preferences/${tok}`, `name=Dee&list_${list.id}=1`, { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal((await call('GET', `/api/contacts/${c.id}`)).json.lists[0].status, 'subscribed');
  const u = await call('POST', `/unsubscribe/${tok}`, 'List-Unsubscribe=One-Click', { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(u.status, 200);
  assert.ok(jsonl('bus-list.joined').some((x) => x.listId === list.id));
  assert.ok(jsonl('bus-list.left').some((x) => x.listId === list.id));
  const done = (await call('GET', `/api/contacts/${c.id}`)).json;
  assert.equal(done.status, 'unsubscribed'); assert.equal(done.lists[0].status, 'unsubscribed');
  const sup = await call('GET', '/api/suppressions?q=doi@');
  assert.equal(sup.json.total, 1);
  assert.equal((await call('DELETE', '/api/suppressions/doi@x.com')).status, 200);
  assert.equal((await call('GET', `/api/contacts/${c.id}`)).json.status, 'active');
});

test('segments rules + preview', async () => {
  for (const [e, props] of [['s1@x.com', { plan: 'pro', n: 5 }], ['s2@x.com', { plan: 'free', n: 20 }], ['s3@x.com', {}]])
    await call('POST', '/api/contacts', { email: e, props });
  const rules = (cs, op = 'and') => ({ rules: { op, conditions: cs } });
  const pv = (cs, op) => call('POST', '/api/segments/preview', rules(cs, op));
  assert.equal((await pv([{ field: 'prop:plan', cmp: 'eq', value: 'PRO' }])).json.count, 1);
  assert.equal((await pv([{ field: 'prop:n', cmp: 'gt', value: 6 }])).json.count, 1);
  assert.equal((await pv([{ field: 'prop:plan', cmp: 'not_exists' }, { field: 'email', cmp: 'starts', value: 's' }])).json.count, 1);
  assert.equal((await pv([{ field: 'prop:plan', cmp: 'eq', value: 'pro' }, { field: 'prop:plan', cmp: 'eq', value: 'free' }], 'or')).json.count, 2);
  assert.equal((await pv([{ op: 'or', conditions: [{ field: 'email', cmp: 'ends', value: 's3@x.com' }, { field: 'prop:n', cmp: 'lte', value: 5 }] }])).json.count, 2);
  assert.equal((await pv([{ field: 'engagement', cmp: 'opened_last_days', value: 30 }])).json.count, 0);
  assert.equal((await pv([{ field: 'engagement', cmp: 'not_opened_last_days', value: 30 }, { field: 'email', cmp: 'contains', value: 's2@' }])).json.count, 1);
  assert.equal((await pv([{ field: 'bogus', cmp: 'eq', value: 1 }])).status, 400);
  const seg = await call('POST', '/api/segments', { name: 'Pro', ...rules([{ field: 'prop:plan', cmp: 'eq', value: 'pro' }]) });
  assert.equal(seg.status, 201);
  const sc = await call('GET', `/api/segments/${seg.json.id}/contacts`);
  assert.equal(sc.json.total, 1);
  assert.equal((await call('GET', `/api/contacts?segment=${seg.json.id}`)).json.total, 1);
  const list = (await call('POST', '/api/lists', { name: 'S' })).json;
  const ids = (await call('GET', '/api/contacts?q=s')).json.items.map((c) => c.id);
  await call('POST', `/api/lists/${list.id}/members`, { contactIds: ids, action: 'add' });
  const pvl = await pv([{ field: 'list', cmp: 'in_list', value: list.id }]);
  assert.equal(pvl.json.count, ids.length);
  assert.equal((await call('DELETE', `/api/segments/${seg.json.id}`)).status, 200);
});

test('forms: hosted page, embed.js, submit (+DOI)', async () => {
  const list = (await call('POST', '/api/lists', { name: 'Form list', double_opt_in: true })).json;
  const f = await call('POST', '/api/forms', { name: 'F', list_id: list.id, config: { title: 'Join <us>', fields: [{ name: 'email', required: true }, { name: 'name' }, { name: 'prop:company', label: 'Company' }], consentRequired: true, successMessage: 'Yay' } });
  assert.equal(f.status, 201);
  const page = await call('GET', `/f/${f.json.id}`);
  assert.match(page.text, /Join &lt;us&gt;/); assert.match(page.text, /name="prop:company"/);
  const js = await call('GET', `/f/${f.json.id}/embed.js`);
  assert.match(js.headers.get('content-type'), /javascript/); assert.equal(js.headers.get('access-control-allow-origin'), '*');
  const jh = { 'content-type': 'application/json' };
  assert.equal((await call('POST', `/f/${f.json.id}/submit`, { email: 'nope' }, jh)).status, 400);
  assert.equal((await call('POST', `/f/${f.json.id}/submit`, { email: 'new@x.com' }, jh)).status, 400); // consent
  const ok = await call('POST', `/f/${f.json.id}/submit`, { email: 'New@x.com', name: 'N', 'prop:company': 'Co', 'prop:evil': 'no', consent: 'true' }, jh);
  assert.equal(ok.status, 200); assert.equal(ok.json.pending, true);
  assert.equal(ok.headers.get('access-control-allow-origin'), '*');
  const c = (await call('GET', '/api/contacts?q=new@x.com')).json.items[0];
  assert.equal(c.status, 'pending'); assert.equal(c.props.company, 'Co'); assert.equal(c.props.evil, undefined);
  const d = db(); const m = d.prepare('SELECT token FROM list_members WHERE list_id=?').get(list.id); d.close();
  await call('GET', `/confirm/${m.token}`);
  assert.equal((await call('GET', `/api/contacts/${c.id}`)).json.status, 'active');
  const o = await call('OPTIONS', `/f/${f.json.id}/submit`);
  assert.equal(o.status, 204);
});

test('suppressions + bounce + GDPR', async () => {
  const c = (await call('POST', '/api/contacts', { email: 'gd@x.com', name: 'G' })).json;
  assert.equal((await call('POST', '/api/suppressions', { email: 'gd@x.com', reason: 'manual' })).status, 201);
  assert.equal((await call('GET', `/api/contacts/${c.id}`)).json.status, 'blocked');
  await call('DELETE', '/api/suppressions/gd@x.com');
  const exp = await call('GET', `/api/contacts/${c.id}/gdpr-export`);
  assert.equal(exp.json.contact.email, 'gd@x.com');
  const tl = await call('GET', `/api/contacts/${c.id}/timeline`);
  assert.ok(Array.isArray(tl.json.events));
  const er = await call('DELETE', `/api/contacts/${c.id}/gdpr`);
  assert.equal(er.json.ok, true);
  assert.equal((await call('GET', `/api/contacts/${c.id}`)).status, 404);
});

test('mailjet compat (basic auth)', async () => {
  assert.ok(basic, 'api key created');
  const h = { authorization: basic, cookie: '' };
  const saved = cookie; cookie = '';
  try {
    const l = await call('POST', '/v3/REST/contactslist', { Name: 'MJ' }, h);
    assert.equal(l.status, 201); const lid = l.json.Data[0].ID;
    const m = await call('POST', `/v3/REST/contactslist/${lid}/managecontact`, { Email: 'mj@x.com', Name: 'MJ', Action: 'addforce', Properties: { plan: 'x' } }, h);
    assert.equal(m.status, 201); assert.equal(m.json.Data[0].Email, 'mj@x.com');
    const cs = await call('GET', '/v3/REST/contact?Limit=5&ContactsList=' + lid, undefined, h);
    assert.equal(cs.json.Total, 1); assert.equal(cs.json.Data[0].IsExcludedFromCampaigns, false);
    assert.equal((await call('GET', '/v3/REST/contact/mj@x.com', undefined, h)).json.Data[0].Name, 'MJ');
    await call('POST', `/v3/REST/contactslist/${lid}/managecontact`, { Email: 'mj@x.com', Action: 'unsub' }, h);
    assert.equal((await call('GET', '/v3/REST/contactslist/' + lid, undefined, h)).json.Data[0].SubscriberCount, 0);
    assert.equal((await call('POST', '/v3/REST/contact', { Email: 'mj@x.com' }, h)).status, 400);
    const many = await call('POST', '/v3/REST/contact/managemanycontacts', { Contacts: [{ Email: 'm1@x.com' }, { Email: 'm2@x.com' }], ContactsLists: [{ ListID: lid, Action: 'addforce' }] }, h);
    assert.equal(many.status, 201);
    assert.equal((await call('GET', '/v3/REST/contactslist/' + lid, undefined, h)).json.Data[0].SubscriberCount, 2);
    assert.equal((await call('GET', '/v3/REST/contact')).status, 401);
  } finally { cookie = saved; }
});

test('isolation: other accounts cannot see data', async () => {
  const k = await call('POST', '/api/contacts', { email: 'iso@x.com' });
  assert.equal(k.status, 201);
  // second account via sub-account header is a different workspace for the same user
  const acc = await call('POST', '/api/accounts', { name: 'Other' });
  assert.equal(acc.status, 200);
  const other = await call('GET', '/api/contacts?q=iso@x.com', undefined, { 'x-account-id': String(acc.json.id) });
  assert.equal(other.json.total, 0);
  assert.equal((await call('GET', `/api/contacts/${k.json.id}`, undefined, { 'x-account-id': String(acc.json.id) })).status, 404);
});

test('csv: BOM + semicolon + dup + bad rows; import never resurrects a list unsubscribe', async () => {
  const list = (await call('POST', '/api/lists', { name: 'Semi' })).json;
  const csv = '\uFEFFE-mail;Name;Plan\r\nsemi1@x.com;Semi One;pro\r\nsemi2@x.com;"Two; Semi";free\r\nbad;X;y\r\nSEMI1@x.com;Dup;pro\r\n';
  const r = await call('POST', '/api/contacts/import', { csv, listId: list.id });
  assert.deepEqual([r.json.created, r.json.skipped, r.json.errors.length], [2, 1, 1]);
  const c = (await call('GET', '/api/contacts?q=semi2@')).json.items[0];
  assert.equal(c.name, 'Two; Semi');
  await call('POST', `/api/lists/${list.id}/members`, { contactIds: [c.id], action: 'unsubscribe' });
  await call('POST', '/api/contacts/import', { csv, listId: list.id, updateExisting: true });
  const m = (await call('GET', `/api/lists/${list.id}/members?status=unsubscribed`)).json;
  assert.equal(m.total, 1, 'unsubscribed member stays unsubscribed after re-import');
});

test('csv: messy real-world files (title rows, odd headers, first/last name, status words, no header)', async () => {
  const csv = 'Customer list 2026\r\n\r\nSr No,First Name,Last Name,E-mail ID,Mobile/WhatsApp,Company (Name),Status,\r\n' +
    '1,Asha,Rao,Asha Rao <ASHA@messy.test>,98200,Acme,Subscribed,\r\n2,Ben,,mailto:ben@messy.test,,Big,Opted Out,\r\n3,Cy,,not an email,,,,\r\n';
  const r = await call('POST', '/api/contacts/import', { csv });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.created, 2); assert.equal(r.json.errors.length, 1);
  assert.equal(r.json.errors[0].row, 6, 'error row = line number in the file');
  const a = (await call('GET', '/api/contacts?q=asha@messy')).json.items[0];
  assert.equal(a.name, 'Asha Rao'); assert.equal(a.status, 'active');
  assert.equal(a.props.Mobile_WhatsApp, '98200'); assert.equal(a.props.Company_Name, 'Acme'); assert.equal(a.props.firstname, 'Asha');
  assert.equal(a.props.Sr_No, undefined, 'serial-number column skipped');
  const b = (await call('GET', '/api/contacts?q=ben@messy')).json.items[0];
  assert.equal(b.status, 'unsubscribed');
  // no header row at all
  const h = await call('POST', '/api/contacts/import', { csv: 'nohead1@messy.test,One\nnohead2@messy.test,Two\n' });
  assert.equal(h.json.created, 2);
  // explicit mapping with an awkward property name no longer fails the whole import
  const m = await call('POST', '/api/contacts/import', { csv: 'mail,Phone #\nmap@messy.test,1\n', mapping: { mail: 'email', 'Phone #': 'prop:Phone #' } });
  assert.equal(m.json.created, 1);
});

test('audiences: segment list counts and bulk suppressions', async () => {
  await call('POST', '/api/contacts/import', { csv: 'email,tier\nbulk1@aud.test,gold\nbulk2@aud.test,gold\nbulk3@aud.test,silver\n' });
  const seg = (await call('POST', '/api/segments', { name: 'Gold tier', rules: { op: 'and', conditions: [{ field: 'prop:tier', cmp: 'eq', value: 'gold' }] } })).json;
  const plain = (await call('GET', '/api/segments')).json.items.find((s) => s.id === seg.id);
  assert.equal(plain.count, undefined, 'counts only when asked');
  const counted = (await call('GET', '/api/segments?counts=1')).json.items.find((s) => s.id === seg.id);
  assert.equal(counted.count, 2);
  const r = await call('POST', '/api/suppressions', { emails: ['bulk1@aud.test', 'NEW@aud.test', 'not-an-email', ''], reason: 'spam' });
  assert.equal(r.status, 201); assert.equal(r.json.added, 2); assert.equal(r.json.invalidCount, 1);
  const c = (await call('GET', '/api/contacts?q=bulk1@aud')).json.items[0];
  assert.equal(c.status, 'unsubscribed', 'spam suppression unsubscribes the contact');
  const found = (await call('GET', '/api/suppressions?q=aud.test&reason=spam')).json;
  assert.equal(found.total, 2);
  assert.equal((await call('POST', '/api/suppressions', { email: 'nope' })).status, 400, 'single add still validates');
});

test('segments: nested groups, engagement, viewer can preview', async () => {
  const list = (await call('POST', '/api/lists', { name: 'Eng' })).json;
  await call('POST', `/api/lists/${list.id}/members`, { emails: ['e1@eng.test', 'e2@eng.test'], action: 'add' });
  const d = new DatabaseSync(join(dir, 'mailforge.db'));
  const ids = d.prepare("SELECT id, account_id FROM contacts WHERE email LIKE '%@eng.test' ORDER BY id").all();
  const mid = d.prepare("INSERT INTO messages (account_id, uuid, to_email, from_email, subject, status, contact_id) VALUES (?,?,?,?,?,?,?)").run(ids[0].account_id, 'uuid-eng-1', 'e1@eng.test', 'a@b.co', 's', 'delivered', ids[0].id).lastInsertRowid;
  d.prepare("INSERT INTO events (account_id, message_id, contact_id, type) VALUES (?,?,?,?)").run(ids[0].account_id, mid, ids[0].id, 'open');
  d.close();
  const prev = async (cond) => (await call('POST', '/api/segments/preview', { rules: { op: 'and', conditions: [{ field: 'list', cmp: 'in_list', value: list.id }, cond] } })).json.count;
  assert.equal(await prev({ field: 'engagement', cmp: 'opened_last_days', value: 7 }), 1);
  assert.equal(await prev({ field: 'engagement', cmp: 'not_opened_last_days', value: 7 }), 1);
  assert.equal(await prev({ field: 'engagement', cmp: 'received_last_days', value: 7 }), 1);
  assert.equal(await prev({ op: 'or', conditions: [{ field: 'email', cmp: 'starts', value: 'e2' }, { op: 'and', conditions: [{ field: 'email', cmp: 'ends', value: '.test' }, { field: 'engagement', cmp: 'clicked_last_days', value: 7 }] }] }), 1);
  await call('POST', '/api/members', { email: 'view@b.co', password: 'secret12', role: 'viewer' });
  const lr = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'view@b.co', password: 'secret12' }) });
  const vh = { cookie: lr.headers.get('set-cookie').split(';')[0], 'content-type': 'application/json' };
  assert.equal((await fetch(base + '/api/segments/preview', { method: 'POST', headers: vh, body: JSON.stringify({ rules: { op: 'and', conditions: [] } }) })).status, 200);
  assert.equal((await fetch(base + '/api/contacts', { method: 'POST', headers: vh, body: JSON.stringify({ email: 'v@v.co' }) })).status, 403);
  assert.equal((await fetch(base + '/api/contacts/1/gdpr-export', { headers: vh })).status, 403);
});

test('forms: builder config aliases (consent, theme.primary) + honeypot', async () => {
  const list = (await call('POST', '/api/lists', { name: 'Alias' })).json;
  const f = (await call('POST', '/api/forms', { name: 'A', list_id: list.id, config: { title: 'T', consent: true, consentText: 'I agree', theme: { primary: '#123456' }, fields: [{ name: 'email', required: true }] } })).json;
  const page = await call('GET', `/f/${f.id}`);
  assert.match(page.text, /name="consent"[^>]*required/); assert.match(page.text, /#123456/); assert.match(page.text, /Email \*/);
  const jh = { 'content-type': 'application/json' };
  assert.equal((await call('POST', `/f/${f.id}/submit`, { email: 'noc@x.com' }, jh)).status, 400);
  await call('POST', `/f/${f.id}/submit`, { email: 'bot@x.com', website: 'http://spam', consent: 'true' }, jh);
  assert.equal((await call('GET', '/api/contacts?q=bot@x.com')).json.total, 0);
  const g = (await call('POST', '/api/forms', { name: 'NoConsent', list_id: list.id, config: { consent: false, consentText: 'leftover', fields: [{ name: 'email' }] } })).json;
  assert.doesNotMatch((await call('GET', `/f/${g.id}`)).text, /name="consent"/);
});
