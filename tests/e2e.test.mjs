// End-to-end: boots the BUILT server (dist/server.mjs) and exercises all modules together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';

const PORT = 3300 + Math.floor(Math.random() * 300);
const SMTP = PORT + 1000, INB = PORT + 2000;
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), 'mf-e2e-'));
let proc, cookie = '', keyAuth = '';

const call = async (method, path, body, headers = {}) => {
  const r = await fetch(base + path, {
    method, redirect: 'manual',
    headers: { 'content-type': 'application/json', cookie, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status === 201 ? 200 : r.status, body: j, headers: r.headers };
};
const until = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 200)); } };

test('boot', async () => {
  proc = spawn('node', ['--no-warnings', (process.env.MF_DIST ?? 'dist') + '/server.mjs'], {
    env: { ...process.env, PORT, DATA_DIR: dir, SMTP_PORT: SMTP, INBOUND_SMTP_PORT: INB, MF_TIME_SCALE: '1000', MF_CAMPAIGN_TICK_MS: '300' }, stdio: 'ignore' });
  await until(async () => { try { return (await fetch(base + '/api/health')).ok; } catch { return false; } });
  const r = await call('POST', '/api/auth/setup', { email: 'me@test.io', password: 'secret12', account: 'T' });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie').split(';')[0];
  const k = await call('POST', '/api/api-keys', { name: 'e2e' });
  keyAuth = 'Basic ' + Buffer.from(`${k.body.public_key}:${k.body.secret_key}`).toString('base64');
});

let listId, tplId, campId;
test('contacts + list + segment', async () => {
  listId = (await call('POST', '/api/lists', { name: 'News' })).body.id;
  for (const [e, n, city] of [['a@x.io', 'Ann', 'Paris'], ['b@x.io', 'Bob', 'Rome'], ['c@x.io', 'Cy', 'Paris']]) {
    const c = await call('POST', '/api/contacts', { email: e, name: n, props: { city }, lists: [listId] });
    assert.equal(c.status, 200, JSON.stringify(c.body));
  }
  const seg = await call('POST', '/api/segments/preview', { rules: { op: 'and', conditions: [{ field: 'prop:city', cmp: 'eq', value: 'Paris' }] } });
  assert.equal(seg.body.count, 2);
});

test('template language + render', async () => {
  const r = await call('POST', '/api/render', { html: '<p>Hi {{var:name:"friend"}} {% if var:n > 1 %}many{% else %}one{% endif %}</p>', vars: { name: 'Zed', n: 3 } });
  assert.match(r.body.html, /Hi Zed many/);
  const g = await call('GET', '/api/template-gallery');
  assert.ok(g.body.length >= 8 || g.body.items?.length >= 8);
  const t = await call('POST', '/api/templates', { name: 'T1', subject: 'Hello {{var:name:"x"}}', gallery: 'newsletter' });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  tplId = t.body.id;
});

test('Mailjet-style send API + tracking + stats', async () => {
  const r = await call('POST', '/v3.1/send', { Messages: [{ From: { Email: 'app@x.io', Name: 'App' }, To: [{ Email: 'u@y.io', Name: 'U' }], Subject: 'Hi {{var:n}}', HTMLPart: '<p>Hi <a href="https://example.com/a">link</a></p>', TemplateLanguage: true, Variables: { n: 'Q' }, CustomID: 'c1' }] }, { authorization: keyAuth, cookie: '' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.Messages[0].Status, 'success');
  const uuid = r.body.Messages[0].To[0].MessageUUID;
  const m = await until(async () => { const l = await call('GET', '/api/messages?to=u@y.io'); return l.body.items?.[0]?.status === 'delivered' && l.body.items[0]; });
  const full = await call('GET', `/api/messages/${m.id}`);
  assert.match(full.body.subject, /Hi Q/);
  const pixel = await fetch(`${base}/t/o/${uuid}.gif`); assert.equal(pixel.status, 200);
  const link = /\/t\/c\/[^"'\s]+/.exec(full.body.html)?.[0];
  assert.ok(link, 'click link rewritten');
  const click = await fetch(base + link, { redirect: 'manual' });
  assert.equal(click.status, 302);
  assert.equal(click.headers.get('location'), 'https://example.com/a');
  const st = await call('GET', '/api/stats/overview');
  assert.ok(st.body.totals.sent >= 1 && st.body.totals.opened >= 1 && st.body.totals.clicked >= 1, JSON.stringify(st.body.totals));
});

test('campaign send with A/B, tracking, unsubscribe suppresses', async () => {
  const sender = await call('POST', '/api/senders', { email: 'news@x.io', name: 'News' });
  const c = await call('POST', '/api/campaigns', { name: 'C1', subject: 'Camp {{var:name}}', list_id: listId, sender_id: sender.body.id, template_id: tplId });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  campId = c.body.id;
  const cnt = await call('GET', `/api/campaigns/${campId}/audience-count`);
  assert.equal(cnt.body.count, 3);
  const s = await call('POST', `/api/campaigns/${campId}/send-now`);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  await until(async () => (await call('GET', `/api/campaigns/${campId}`)).body.status === 'sent');
  const msgs = await call('GET', `/api/messages?campaign=${campId}`);
  assert.equal(msgs.body.total, 3);
  const one = await call('GET', `/api/messages/${msgs.body.items[0].id}`);
  const unsub = /\/unsubscribe\/[A-Za-z0-9_-]+/.exec(one.body.html + JSON.stringify(one.body.headers))?.[0];
  assert.ok(unsub, 'unsubscribe link present');
  const page = await fetch(base + unsub); assert.equal(page.status, 200);
  const post = await fetch(base + unsub, { method: 'POST' }); assert.ok(post.status < 400);
  const c2 = await call('GET', `/api/contacts?q=${encodeURIComponent(one.body.to_email)}`);
  assert.equal(c2.body.items[0].status, 'unsubscribed');
  const again = await call('POST', '/v3.1/send', { Messages: [{ From: { Email: 'a@x.io' }, To: [{ Email: one.body.to_email }], Subject: 's', TextPart: 't' }] }, { authorization: keyAuth, cookie: '' });
  const m2 = await call('GET', `/api/messages?to=${one.body.to_email}&source=api`);
  assert.ok(m2.body.items.some((m) => m.status === 'blocked'), 'suppressed recipient blocked');
});

test('SMTP submission', async () => {
  const k = await call('POST', '/api/api-keys', { name: 'smtp' });
  const sock = net.connect(SMTP, '127.0.0.1');
  const lines = [];
  sock.on('data', (d) => lines.push(d.toString()));
  const send = async (s) => { sock.write(s + '\r\n'); await new Promise((r) => setTimeout(r, 150)); };
  await new Promise((r) => sock.once('connect', r)); await new Promise((r) => setTimeout(r, 150));
  await send('EHLO t');
  await send('AUTH PLAIN ' + Buffer.from(`\0${k.body.public_key}\0${k.body.secret_key}`).toString('base64'));
  await send('MAIL FROM:<s@x.io>'); await send('RCPT TO:<smtp-rcpt@y.io>'); await send('DATA');
  await send('Subject: via smtp\r\nFrom: s@x.io\r\nTo: smtp-rcpt@y.io\r\n\r\nbody here\r\n.');
  await send('QUIT'); sock.end();
  await until(async () => (await call('GET', '/api/messages?to=smtp-rcpt@y.io')).body.total === 1);
});

test('webhook + parse', async () => {
  const got = [];
  const http = await import('node:http');
  const srv = http.createServer((q, s) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { got.push({ h: q.headers, b }); s.end('ok'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/hook`;
  await call('POST', '/api/webhooks', { url, event_type: '*' });
  await call('POST', '/api/parse-routes', { address: 'reply@in.test', url });
  await call('POST', '/v3.1/send', { Messages: [{ From: { Email: 'a@x.io' }, To: [{ Email: 'hook@y.io' }], Subject: 'wh', TextPart: 't' }] }, { authorization: keyAuth, cookie: '' });
  await call('POST', '/api/inbound/simulate', { to: 'reply@in.test', from: 'cust@z.io', subject: 'inbound!', text: 'hello' });
  await until(() => got.some((g) => g.h['x-mailforge-signature']) && got.some((g) => /inbound!/.test(g.b)));
  srv.close();
});

test('automation: list join -> wait -> email', async () => {
  const l2 = (await call('POST', '/api/lists', { name: 'Welcome' })).body.id;
  const t = (await call('POST', '/api/templates', { name: 'W', subject: 'Welcome {{var:name}}', html: '<p>Welcome</p>' })).body.id;
  const wf = await call('POST', '/api/workflows', { name: 'WF', definition: { trigger: { type: 'list_join', listId: l2 }, start: 'n1', nodes: [
    { id: 'n1', type: 'wait', config: { seconds: 5 }, next: 'n2' },
    { id: 'n2', type: 'send_email', config: { templateId: t, fromEmail: 'w@x.io', fromName: 'W' }, next: 'n3' },
    { id: 'n3', type: 'end', config: {} }] } });
  assert.equal(wf.status, 200, JSON.stringify(wf.body));
  assert.equal((await call('POST', `/api/workflows/${wf.body.id}/activate`)).status, 200);
  const c = await call('POST', '/api/contacts', { email: 'new@wf.io', name: 'Neo', lists: [l2] });
  assert.equal(c.status, 200);
  await until(async () => (await call('GET', '/api/messages?to=new@wf.io')).body.total === 1, 20000);
  const m = (await call('GET', '/api/messages?to=new@wf.io')).body.items[0];
  assert.equal(m.source, 'automation');
});

test('automation: stats match runs, cancel, no re-entry, suppressed skipped, activate rejects missing template', async () => {
  const t = (await call('POST', '/api/templates', { name: 'W2', kind: 'transactional', subject: 'Hi', html: '<p>Hi</p>{{unsubscribe}}' })).body.id;
  const wf = (await call('POST', '/api/workflows', { name: 'WF2', definition: { trigger: { type: 'api' }, start: 'a', nodes: [
    { id: 'a', type: 'send_email', config: { templateId: t, fromEmail: 'w@x.io' }, next: 'w' }, { id: 'w', type: 'wait', config: { hours: 4 }, next: 'e' }, { id: 'e', type: 'end' }] } })).body.id;
  const bad = (await call('POST', '/api/workflows', { name: 'bad', definition: { trigger: { type: 'api' }, start: 'a', nodes: [{ id: 'a', type: 'send_email', config: { templateId: 98765 } }] } })).body.id;
  assert.equal((await call('POST', `/api/workflows/${bad}/activate`)).status, 400);
  await call('POST', `/api/workflows/${wf}/activate`);
  await call('POST', '/api/suppressions', { email: 'sup@wf.io' });
  for (const e of ['r1@wf.io', 'r2@wf.io', 'sup@wf.io']) assert.equal((await call('POST', `/api/workflows/${wf}/trigger`, { email: e })).status, 200);
  assert.equal((await call('POST', `/api/workflows/${wf}/trigger`, { email: 'r1@wf.io' })).status, 409);
  await until(async () => (await call('GET', `/api/workflows/${wf}/stats`)).body.waiting === 3);
  const runs = (await call('GET', `/api/workflows/${wf}/runs`)).body.items;
  assert.equal((await call('POST', `/api/workflows/${wf}/runs/${runs[0].id}/cancel`)).body.status, 'canceled');
  const st = (await call('GET', `/api/workflows/${wf}/stats`)).body;
  assert.equal(st.entered, 3); assert.equal(st.canceled, 1); assert.equal(st.waiting, 2); assert.equal(st.emailsSent, 2, 'suppressed contact got no email');
  await until(async () => (await call('GET', `/api/workflows/${wf}/stats`)).body.completed === 2, 20000);
});

test('accounts + roles + api keys: isolation and enforcement', async () => {
  const sub = (await call('POST', '/api/accounts', { name: 'Sub' })).body;
  await call('POST', '/api/contacts', { email: 'only-sub@x.io' }, { 'x-account-id': String(sub.id) });
  assert.ok(!(await call('GET', '/api/contacts?q=only-sub')).body.items.length, 'main does not see sub contact');
  assert.equal((await call('GET', '/api/contacts?q=only-sub', undefined, { 'x-account-id': String(sub.id) })).body.items.length, 1);
  const wsub = (await call('POST', '/api/workflows', { name: 'in sub' }, { 'x-account-id': String(sub.id) })).body.id;
  assert.equal((await call('GET', `/api/workflows/${wsub}`)).status, 404);
  for (const role of ['admin', 'editor', 'viewer']) assert.equal((await call('POST', '/api/members', { email: `${role}@roles.io`, password: 'secret12', role })).status, 200);
  const login = async (email) => (await call('POST', '/api/auth/login', { email, password: 'secret12' }, { cookie: '' })).headers.get('set-cookie').split(';')[0];
  const [admin, editor, viewer] = [await login('admin@roles.io'), await login('editor@roles.io'), await login('viewer@roles.io')];
  assert.equal((await call('POST', '/api/workflows', { name: 'v' }, { cookie: viewer })).status, 403);
  assert.equal((await call('GET', '/api/workflows', undefined, { cookie: viewer })).status, 200);
  assert.equal((await call('POST', '/api/workflows', { name: 'e' }, { cookie: editor })).status, 200);
  assert.equal((await call('POST', '/api/api-keys', {}, { cookie: editor })).status, 403);
  assert.equal((await call('POST', '/api/api-keys', { name: 'x' }, { cookie: admin })).status, 200);
  // an admin may not demote or remove the owner
  const owner = (await call('GET', '/api/members')).body.find((m) => m.role === 'owner');
  assert.equal((await call('POST', '/api/members', { email: owner.email, role: 'viewer' }, { cookie: admin })).status, 403);
  assert.equal((await call('DELETE', `/api/members/${owner.id}`, undefined, { cookie: admin })).status, 403);
  assert.equal((await call('GET', '/api/members')).body.find((m) => m.id === owner.id).role, 'owner');
  // key roles
  const vk = (await call('POST', '/api/api-keys', { name: 'ro', role: 'viewer' })).body;
  const ba = 'Basic ' + Buffer.from(`${vk.public_key}:${vk.secret_key}`).toString('base64');
  assert.equal((await call('GET', '/api/contacts', undefined, { authorization: ba, cookie: '' })).status, 200);
  assert.equal((await call('POST', '/api/contacts', { email: 'k@k.io' }, { authorization: ba, cookie: '' })).status, 403);
  await call('DELETE', `/api/api-keys/${vk.id}`);
  assert.equal((await call('GET', '/api/contacts', undefined, { authorization: ba, cookie: '' })).status, 401);
  // logout kills the session
  await call('POST', '/api/auth/logout', {}, { cookie: viewer });
  assert.equal((await call('GET', '/api/contacts', undefined, { cookie: viewer })).status, 401);
});

test('shutdown', () => { proc.kill(); });
