// Automation module tests: in-process ctx with tiny fake services (no shared files touched).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.MF_TIME_SCALE = '1000'; // 1 hour wait = 3.6s, tick = 100ms
const root = resolve(import.meta.dirname, '..');
const { register: registerTsx } = await import('tsx/esm/api');
registerTsx();
const imp = (p) => import(pathToFileURL(join(root, p)).href);
const { openDb } = await imp('src/server/core/db.ts');
const { createRouter, startHttp } = await imp('src/server/core/http.ts');
const { makeResolveAuth, registerAuthRoutes } = await imp('src/server/core/auth.ts');
const { register } = await imp('src/server/modules/automation/index.ts');

let ctx, server, base, cookie = '', hooks = [], hookServer, hookUrl;
const sent = [];
const api = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(50); } throw new Error('timeout'); };
const def = (nodes, start, trigger = { type: 'api' }) => ({ trigger, nodes, start });
const mkContact = (email, props = {}, status = 'active') => {
  const id = ctx.db.run('INSERT INTO contacts (account_id,email,name,props,token,status) VALUES (1,?,?,?,?,?)', email, 'N ' + email, JSON.stringify(props), 'tok' + email, status).lastInsertRowid;
  return ctx.db.get('SELECT * FROM contacts WHERE id=?', id);
};
const mkWf = async (name, d, activate = true) => {
  const r = await api('POST', '/api/workflows', { name, definition: d });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  if (activate) await api('POST', `/api/workflows/${r.body.id}/activate`);
  return r.body.id;
};
const runs = (id) => api('GET', `/api/workflows/${id}/runs`).then((r) => r.body.items);

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'automation-test-'));
  const db = openDb(dir);
  const router = createRouter();
  ctx = { db, bus: new EventEmitter(), router, services: {}, config: { baseUrl: 'http://x' }, log: () => {} };
  registerAuthRoutes(ctx);
  // fakes
  ctx.services.renderTemplate = (a, src, vars) => ({ subject: String(src.subject ?? 'S').replace(/\{\{var:(\w+)\}\}/g, (_m, k) => vars[k] ?? ''), html: '<p>hi</p>', text: 'hi', errors: [] });
  ctx.services.queueMessage = (q) => { sent.push(q); return db.run("INSERT INTO messages (account_id,uuid,source,workflow_id,contact_id,to_email,from_email,subject) VALUES (?,?,?,?,?,?,?,?)", q.accountId, 'u' + sent.length + Math.random(), q.source, q.workflowId, q.contactId, q.to.email, q.from.email, q.subject).lastInsertRowid; };
  ctx.services.matchesSegment = (a, rules, c) => rules.conditions.every((x) => x.cmp === 'eq' ? c.props[x.field.replace('prop:', '')] === x.value : false);
  ctx.services.addToList = (a, l, c) => db.run("INSERT OR REPLACE INTO list_members (list_id,contact_id,status,token) VALUES (?,?,'subscribed','t')", l, c);
  ctx.services.removeFromList = (a, l, c) => db.run('DELETE FROM list_members WHERE list_id=? AND contact_id=?', l, c);
  register(ctx);
  server = startHttp(ctx, router, makeResolveAuth(ctx));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const s = await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.co', password: 'secret12' }) });
  cookie = s.headers.get('set-cookie').split(';')[0];
  db.run("INSERT INTO lists (id,account_id,name) VALUES (7,1,'L'),(8,1,'M')");
  db.run("INSERT INTO templates (id,account_id,name,kind,subject,html,text) VALUES (1,1,'T','transactional','S','<p>x</p>','x')");
  hookServer = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { hooks.push({ url: req.url, body: b }); res.end('ok'); }); });
  await new Promise((r) => hookServer.listen(0, '127.0.0.1', r));
  hookUrl = `http://127.0.0.1:${hookServer.address().port}/h`;
});
after(() => { ctx.bus.emit('shutdown'); server.close(); hookServer.close(); });

test('validation rejects bad definitions', async () => {
  const bad = async (d, re) => { const r = await api('POST', '/api/workflows', { name: 'x', definition: d }); assert.equal(r.status, 400); assert.match(r.body.error, re); };
  await bad({ trigger: { type: 'api' }, nodes: [{ id: 'a', type: 'end' }] }, /start/);
  await bad(def([{ id: 'a', type: 'end' }], 'zzz'), /unknown node "zzz"/);
  await bad(def([{ id: 'a', type: 'add_to_list', config: { listId: 7 }, next: 'ghost' }], 'a'), /ghost/);
  await bad(def([{ id: 'a', type: 'add_to_list', config: { listId: 7 }, next: 'b' }, { id: 'b', type: 'update_contact', config: { set: { name: 'x' } }, next: 'a' }], 'a'), /cycle without a wait/);
  await bad(def([{ id: 'a', type: 'bogus' }], 'a'), /unknown type/);
  // cycle with wait is fine
  const ok = await api('POST', '/api/workflows', { name: 'loop', definition: def([{ id: 'a', type: 'add_to_list', config: { listId: 7 }, next: 'w' }, { id: 'w', type: 'wait', config: { days: 1 }, next: 'a' }], 'a') });
  assert.equal(ok.status, 200);
  const g = await api('GET', `/api/workflows/${ok.body.id}`);
  assert.equal(g.body.definition.start, 'a');
  assert.equal((await api('PUT', `/api/workflows/${ok.body.id}`, { definition: { trigger: { type: 'api' }, nodes: [] } })).status, 400);
  assert.equal((await api('DELETE', `/api/workflows/${ok.body.id}`)).status, 200);
  assert.equal((await api('GET', `/api/workflows/${ok.body.id}`)).status, 404);
});

test('api trigger: email -> wait -> condition -> branches, stats, no re-entry', async () => {
  const d = def([
    { id: 'e1', type: 'send_email', config: { templateId: 1, subject: 'Hello {{var:name}}', fromEmail: 'f@x.co', fromName: 'F' }, next: 'w' },
    { id: 'w', type: 'wait', config: { hours: 1 }, next: 'c' },
    { id: 'c', type: 'condition', config: { check: 'opened_last_email' }, yes: 'ya', no: 'na' },
    { id: 'ya', type: 'add_to_list', config: { listId: 7 }, next: 'end' },
    { id: 'na', type: 'add_to_list', config: { listId: 8 }, next: 'end' },
    { id: 'end', type: 'end' },
  ], 'e1');
  const id = await mkWf('main', d);
  const sendsBefore = sent.length;
  const t = await api('POST', `/api/workflows/${id}/trigger`, { email: 'New@Example.com' });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const cid = t.body.contactId;
  await until(() => sent.length > sendsBefore);
  const q = sent.at(-1);
  assert.equal(q.source, 'automation'); assert.equal(q.workflowId, id); assert.equal(q.to.email, 'new@example.com'); assert.ok(q.unsubscribeToken);
  const mid = ctx.db.get('SELECT id FROM messages WHERE workflow_id=? ORDER BY id DESC', id).id;
  ctx.db.run("INSERT INTO events (account_id,message_id,contact_id,type) VALUES (1,?,?,'open')", mid, cid);
  await until(async () => (await runs(id))[0].status === 'completed');
  assert.ok(ctx.db.get('SELECT 1 FROM list_members WHERE list_id=7 AND contact_id=?', cid), 'yes branch');
  assert.ok(!ctx.db.get('SELECT 1 FROM list_members WHERE list_id=8 AND contact_id=?', cid));
  const st = (await api('GET', `/api/workflows/${id}/stats`)).body;
  assert.equal(st.entered, 1); assert.equal(st.completed, 1); assert.equal(st.emailsSent, 1); assert.equal(st.opens, 1);
  assert.equal(st.perNode.e1.entered, 1); assert.equal(st.perNode.na.entered, 0);
  const again = await api('POST', `/api/workflows/${id}/trigger`, { email: 'new@example.com' });
  assert.equal(again.status, 409);
});

test('no branch when unopened; suppression skips send; allowReentry', async () => {
  const d = def([
    { id: 'e1', type: 'send_email', config: { templateId: 1, fromEmail: 'f@x.co' }, next: 'w' },
    { id: 'w', type: 'wait', config: { seconds: 1 }, next: 'c' },
    { id: 'c', type: 'condition', config: { check: 'opened_last_email' }, yes: 'ya', no: 'na' },
    { id: 'ya', type: 'add_to_list', config: { listId: 7 } },
    { id: 'na', type: 'add_to_list', config: { listId: 8 } },
  ], 'e1', { type: 'api', allowReentry: true });
  const id = await mkWf('reentry', d);
  const c1 = mkContact('plain@x.co'), c2 = mkContact('unsub@x.co', {}, 'unsubscribed');
  const n = sent.length;
  await api('POST', `/api/workflows/${id}/trigger`, { email: c1.email });
  await api('POST', `/api/workflows/${id}/trigger`, { email: c2.email });
  await until(async () => (await runs(id)).every((r) => r.status === 'completed') && (await runs(id)).length === 2);
  assert.equal(sent.length, n + 1, 'suppressed contact not mailed');
  assert.ok(ctx.db.get('SELECT 1 FROM list_members WHERE list_id=8 AND contact_id=?', c1.id));
  const r2 = (await runs(id)).find((r) => r.contact_id === c2.id);
  assert.ok(r2.log.some((l) => l.msg === 'suppressed'));
  // re-entry once finished
  assert.equal((await api('POST', `/api/workflows/${id}/trigger`, { email: c1.email })).status, 200);
  await until(async () => (await runs(id)).length === 3 && (await runs(id)).every((r) => r.status === 'completed'));
});

test('bus triggers: list.joined, contact.created, message.event; update_contact; webhook; cancel; pause', async () => {
  const lj = await mkWf('lj', def([
    { id: 'u', type: 'update_contact', config: { set: { name: 'Joined', 'prop:tier': 'gold' } }, next: 'h' },
    { id: 'h', type: 'webhook', config: { url: hookUrl, method: 'POST', body: { who: '{{var:email}}' } }, next: 'rm' },
    { id: 'rm', type: 'remove_from_list', config: { listId: 8 }, next: 'end' },
    { id: 'end', type: 'end' },
  ], 'u', { type: 'list_join', listId: 7 }));
  const c = mkContact('lj@x.co');
  ctx.services.addToList(1, 8, c.id);
  ctx.bus.emit('list.joined', { accountId: 1, listId: 99, contactId: c.id }); // other list: ignored
  await sleep(300);
  assert.equal((await runs(lj)).length, 0);
  ctx.bus.emit('list.joined', { accountId: 1, listId: 7, contactId: c.id });
  await until(async () => (await runs(lj))[0]?.status === 'completed');
  const row = ctx.db.get('SELECT * FROM contacts WHERE id=?', c.id);
  assert.equal(row.name, 'Joined'); assert.equal(JSON.parse(row.props).tier, 'gold');
  assert.equal(hooks.length, 1);
  assert.ok(!ctx.db.get('SELECT 1 FROM list_members WHERE list_id=8 AND contact_id=?', c.id));

  const cc = await mkWf('cc', def([{ id: 'w', type: 'wait', config: { days: 5 }, next: 'end' }, { id: 'end', type: 'end' }], 'w', { type: 'contact_created' }));
  const c2 = mkContact('cc@x.co');
  ctx.bus.emit('contact.created', { accountId: 1, contact: { ...c2, props: {} } });
  const run = await until(async () => (await runs(cc))[0]?.status === 'waiting' && (await runs(cc))[0]);
  assert.ok(run.wake_at);
  const cx = await api('POST', `/api/workflows/${cc}/runs/${run.id}/cancel`);
  assert.equal(cx.body.status, 'canceled');
  assert.equal((await api('POST', `/api/workflows/${cc}/runs/${run.id}/cancel`)).status, 409);
  await api('POST', `/api/workflows/${cc}/pause`);
  ctx.bus.emit('contact.created', { accountId: 1, contact: { ...mkContact('cc2@x.co'), props: {} } });
  await sleep(300);
  assert.equal((await runs(cc)).length, 1, 'paused workflow does not trigger');

  const ev = await mkWf('ev', def([{ id: 'a', type: 'add_to_list', config: { listId: 8 } }], 'a', { type: 'email_event', event: 'click' }));
  const c3 = mkContact('ev@x.co');
  ctx.bus.emit('message.event', { accountId: 1, type: 'open', contactId: c3.id });
  ctx.bus.emit('message.event', { accountId: 1, type: 'click', contactId: c3.id });
  await until(async () => (await runs(ev))[0]?.status === 'completed');
  assert.equal((await runs(ev)).length, 1);
});

test('periodic: segment_enter and date_property', async () => {
  const seg = ctx.db.run("INSERT INTO segments (account_id,name,rules) VALUES (1,'vip',?)", JSON.stringify({ op: 'and', conditions: [{ field: 'prop:vip', cmp: 'eq', value: 'yes' }] })).lastInsertRowid;
  const id = await mkWf('seg', def([{ id: 'a', type: 'add_to_list', config: { listId: 8 } }], 'a', { type: 'segment_enter', segmentId: seg }));
  const c = mkContact('seg@x.co', { vip: 'yes' }); mkContact('noseg@x.co', { vip: 'no' });
  await until(async () => (await runs(id)).some((r) => r.contact_id === c.id && r.status === 'completed'), 8000);
  assert.equal((await runs(id)).length, 1);

  const today = new Date().toISOString().slice(0, 10).replace(/^\d{4}/, '1990');
  const bd = await mkWf('bday', def([{ id: 'a', type: 'add_to_list', config: { listId: 7 } }], 'a', { type: 'date_property', property: 'birthday', time: '00:00' }));
  const b = mkContact('bday@x.co', { birthday: today }); mkContact('other@x.co', { birthday: '1990-01-01' === today ? '1990-02-02' : '1990-01-01' });
  await until(async () => (await runs(bd)).some((r) => r.contact_id === b.id && r.status === 'completed'), 8000);
  assert.equal((await runs(bd)).length, 1);
});

test('wait until property date and workflow isolation per account', async () => {
  const id = await mkWf('until', def([{ id: 'w', type: 'wait', config: { until: 'property:renew' }, next: 'a' }, { id: 'a', type: 'add_to_list', config: { listId: 7 } }], 'w'));
  const c = mkContact('until@x.co', { renew: '2000-01-01' });
  await api('POST', `/api/workflows/${id}/trigger`, { email: c.email });
  const r = await until(async () => (await runs(id))[0]?.status === 'waiting' && (await runs(id))[0]);
  assert.ok(r.wake_at > new Date().toISOString().slice(0, 10)); // next anniversary in the future
  ctx.db.run("INSERT INTO accounts (id,name) VALUES (2,'other')");
  ctx.db.run("INSERT INTO workflows (account_id,name,definition) VALUES (2,'theirs','{}')");
  const theirs = ctx.db.get("SELECT id FROM workflows WHERE account_id=2").id;
  assert.equal((await api('GET', `/api/workflows/${theirs}`)).status, 404);
});

test('activation checks that referenced template/list/segment exist in this account', async () => {
  const mk = async (d) => (await api('POST', '/api/workflows', { name: 'refs', definition: d })).body.id;
  const w1 = await mk(def([{ id: 'a', type: 'send_email', config: { templateId: 999, fromEmail: 'f@x.co' } }], 'a'));
  const r1 = await api('POST', `/api/workflows/${w1}/activate`);
  assert.equal(r1.status, 400); assert.match(r1.body.error, /template 999 does not exist/);
  const w2 = await mk(def([{ id: 'a', type: 'add_to_list', config: { listId: 4242 } }], 'a', { type: 'list_join', listId: 4243 }));
  const r2 = await api('POST', `/api/workflows/${w2}/activate`);
  assert.equal(r2.status, 400); assert.match(r2.body.error, /list 4242 does not exist/); assert.match(r2.body.error, /list 4243/);
  // another account's list is not usable
  ctx.db.run("INSERT INTO accounts (id,name) VALUES (50,'other')"); ctx.db.run("INSERT INTO lists (id,account_id,name) VALUES (60,50,'theirs')");
  const w3 = await mk(def([{ id: 'a', type: 'add_to_list', config: { listId: 60 } }], 'a'));
  assert.equal((await api('POST', `/api/workflows/${w3}/activate`)).status, 400);
});
