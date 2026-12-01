import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let proc, base, dir, cookie = '', root, port;
const call = async (method, path, body, headers = {}) => {
  const h = { cookie, ...headers };
  let b = body;
  if (body !== undefined && typeof body !== 'string') { b = JSON.stringify(body); h['content-type'] = 'application/json'; }
  const r = await fetch(base + path, { method, headers: h, body: b, redirect: 'manual' });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, headers: r.headers };
};
const wdb = () => { const d = new DatabaseSync(join(dir, 'mailforge.db')); d.exec('PRAGMA busy_timeout=5000'); return d; };
const queued = () => (existsSync(join(dir, 'queue.jsonl')) ? readFileSync(join(dir, 'queue.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function waitFor(fn, ms = 8000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(100); } throw new Error('timeout waiting'); }

async function boot() {
  const bootFile = join(dir, 'boot.ts');
  writeFileSync(bootFile, `
import { EventEmitter } from 'node:events';
import { appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { openDb } from '${pathToFileURL(root).href}src/server/core/db.ts';
import { createRouter, startHttp } from '${pathToFileURL(root).href}src/server/core/http.ts';
import { makeResolveAuth, registerAuthRoutes } from '${pathToFileURL(root).href}src/server/core/auth.ts';
import { register } from '${pathToFileURL(root).href}src/server/modules/content/index.ts';
const port = Number(process.env.PORT);
const config: any = { dataDir: process.env.DATA_DIR, port, host: '127.0.0.1', baseUrl: 'http://127.0.0.1:' + port, smtpPort: 0, inboundSmtpPort: 0, publicDir: '/nonexistent' };
const db = openDb(config.dataDir); const router = createRouter(); const bus = new EventEmitter();
const ctx: any = { db, bus, router, services: {}, config, log: (...a: any[]) => { if (process.env.MF_DEBUG) console.log(...a); } };
ctx.services.queueMessage = (m: any) => {
  appendFileSync(config.dataDir + '/queue.jsonl', JSON.stringify(m) + '\\n');
  return db.run('INSERT INTO messages (account_id, uuid, source, campaign_id, variant_id, contact_id, to_email, from_email, subject, html, text, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    m.accountId, randomBytes(8).toString('hex'), m.source, m.campaignId, m.variantId, m.contactId, m.to.email, m.from.email, m.subject, m.html, m.text ?? '', 'delivered').lastInsertRowid;
};
ctx.services.resolveAudience = (a: number, q: any) => {
  const rows = q.listId
    ? db.all("SELECT c.* FROM contacts c JOIN list_members lm ON lm.contact_id = c.id WHERE c.account_id = ? AND lm.list_id = ? AND lm.status = 'subscribed' AND c.status = 'active'", a, q.listId)
    : db.all("SELECT * FROM contacts WHERE account_id = ? AND status = 'active'", a);
  return rows.map((c: any) => ({ ...c, props: JSON.parse(c.props) }));
};
bus.on('campaign.sent', (p: any) => appendFileSync(config.dataDir + '/sent.jsonl', JSON.stringify(p) + '\\n'));
registerAuthRoutes(ctx); register(ctx);
startHttp(ctx, router, makeResolveAuth(ctx)).listen(port, '127.0.0.1');
`);
  proc = spawn(process.execPath, ['--import', 'tsx', '--no-warnings', bootFile], {
    cwd: root, stdio: process.env.MF_DEBUG ? 'inherit' : 'ignore',
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, MF_CAMPAIGN_TICK_MS: '150', MF_CAMPAIGN_CHUNK: '3' },
  });
  await waitFor(async () => { try { return (await fetch(base + '/api/health')).ok; } catch { return false; } }, 20000);
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mf-content-'));
  port = await freePort(); base = `http://127.0.0.1:${port}`;
  root = fileURLToPath(new URL('..', import.meta.url));
  await boot();
  const r = await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.co', password: 'secret12', name: 'Ada' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => { proc?.kill(); try { rmSync(dir, { recursive: true, force: true }); } catch {} });

const render = async (html, vars, subject = '') => (await call('POST', '/api/render', { html, vars, subject })).json;

test('template language: variables, defaults, filters, escaping', async () => {
  let r = await render('Hi {{var:name:"friend"}}! {{data:city:"Paris"}} [[data:zip:"000"]] {{var:user.address.city}}', { user: { address: { city: 'Rome' } }, data: { zip: '123' } });
  assert.equal(r.html, 'Hi friend! Paris 123 Rome');
  assert.deepEqual(r.errors, []);
  r = await render('{{var:x|upper}} {{var:x|lower}} {{var:t|title}} {{var:d|date:"%Y-%m-%d"}} {{var:m|default:"zz"}} {{var:h}} {{var:h|escape}}', { x: 'MiXed', t: 'hello big world', d: '2024-03-09T10:00:00Z', h: '<b>&' });
  assert.equal(r.html, 'MIXED mixed Hello Big World 2024-03-09 zz &lt;b&gt;&amp; &lt;b&gt;&amp;');
  r = await render('{{var:nope}}|{{email}}|{{name}}|{{unsubscribe}}|{{view_in_browser}}', { email: 'a@x.io', name: 'Al' });
  assert.equal(r.html, '|a@x.io|Al|{{unsubscribe}}|{{view_in_browser}}');
  assert.ok(r.errors.some((e) => /nope/.test(e)));
  r = await call('POST', '/api/render', { html: 'Hi {{var:n}}', subject: 'A <{{var:n}}>', vars: { n: '<i>' } }).then((x) => x.json);
  assert.equal(r.subject, 'A <<i>>'); assert.equal(r.html, 'Hi &lt;i&gt;');
});

test('template language: conditionals and loops, errors collected not thrown', async () => {
  const t = '{% if var:x == "a" and var:n > 3 %}A{% elseif var:x == "b" or not var:flag %}B{% elseif var:tags contains "vip" %}V{% else %}Z{% endif %}';
  assert.equal((await render(t, { x: 'a', n: 5 })).html, 'A');
  assert.equal((await render(t, { x: 'a', n: 1, flag: true })).html, 'Z');
  assert.equal((await render(t, { x: 'q', flag: true, tags: ['vip'] })).html, 'V');
  assert.equal((await render(t, { x: 'b', flag: true })).html, 'B');
  assert.equal((await render('{% if var:c in var:list %}in{% else %}out{% endif %}', { c: 2, list: [1, 2] })).html, 'in');
  assert.equal((await render('{% if (var:a == 1 or var:b == 1) and var:c != 3 %}ok{% endif %}', { a: 0, b: 1, c: 2 })).html, 'ok');
  const l = await render('{% for i in var:items %}{{loop.index}}:{{var:i.name}}{% if loop.last %}.{% else %},{% endif %}{% endfor %}', { items: [{ name: 'a' }, { name: 'b' }, { name: '<c>' }] });
  assert.equal(l.html, '1:a,2:b,3:&lt;c&gt;.');
  const bad = await call('POST', '/api/render', { html: 'a\nb {% if x %}open\n{% endfor %} {{var:}} {% bogus %}' });
  assert.equal(bad.status, 200);
  assert.ok(bad.json.errors.length >= 3, JSON.stringify(bad.json.errors));
  assert.ok(bad.json.errors.some((e) => /line 3/.test(e)));
  assert.ok(typeof bad.json.html === 'string');
});

test('design renderer: responsive, mso fallbacks, dynamic sections, text part', async () => {
  const design = { version: 1, settings: { preheader: 'Pre {{var:n:"x"}}' }, blocks: [
    { id: '1', type: 'header', props: { text: 'Hello {{var:n:"you"}}' } },
    { id: '2', type: 'text', props: { html: '<p>Body <a href="https://e.com/x">link</a></p>' } },
    { id: '3', type: 'button', props: { text: 'Go', href: 'https://e.com' } },
    { id: '4', type: 'columns', props: { cols: 2 }, children: [[{ id: '5', type: 'text', props: { html: 'Left' } }], [{ id: '6', type: 'text', props: { html: 'Right' } }]] },
    { id: '7', type: 'dynamic', props: { variants: [{ when: 'var:plan == "pro"', blocks: [{ id: '8', type: 'text', props: { html: 'PRO-ONLY' } }] }], fallback: [{ id: '9', type: 'text', props: { html: 'FREE-ONLY' } }] } },
    { id: '10', type: 'text', props: { html: 'mobile hidden', hideOnMobile: true } },
    { id: '11', type: 'social', props: { items: [{ network: 'twitter', url: 'https://t.co/x' }] } },
    { id: '12', type: 'footer', props: { text: 'Acme Inc' } },
  ] };
  const pro = (await call('POST', '/api/render', { design, vars: { plan: 'pro', n: 'Ann' }, subject: 'S' })).json;
  assert.match(pro.html, /<!--\[if mso\]>/); assert.match(pro.html, /@media only screen/); assert.match(pro.html, /mf-col/);
  assert.match(pro.html, /v:roundrect/); assert.match(pro.html, /PRO-ONLY/); assert.doesNotMatch(pro.html, /FREE-ONLY/);
  assert.match(pro.html, /Hello Ann/); assert.match(pro.html, /mf-hide/);
  assert.match(pro.html, /\{\{unsubscribe\}\}/, 'footer auto-adds unsubscribe');
  assert.match(pro.text, /Hello Ann/); assert.match(pro.text, /link \(https:\/\/e\.com\/x\)/); assert.doesNotMatch(pro.text, /<|@media/);
  const free = (await call('POST', '/api/render', { design, vars: { plan: 'free' } })).json;
  assert.match(free.html, /FREE-ONLY/); assert.doesNotMatch(free.html, /PRO-ONLY/);
});

test('gallery has >= 8 starters and all render cleanly', async () => {
  const g = (await call('GET', '/api/template-gallery')).json;
  assert.ok(g.length >= 8);
  for (const k of ['newsletter', 'welcome', 'order-confirmation', 'password-reset', 'promo', 'product-launch', 'event-invite', 'receipt']) assert.ok(g.find((x) => x.key === k), k);
  for (const s of g) {
    assert.ok(s.name && s.kind && s.design.blocks.length);
    const r = (await call('POST', '/api/render', { design: s.design, vars: { items: [{ name: 'Pen', qty: 2, price: '$3' }], lines: [{ description: 'Plan', amount: '$9' }] } })).json;
    assert.deepEqual(r.errors, [], s.key + JSON.stringify(r.errors));
    assert.ok(r.html.length > 1500 && r.text.length > 40, s.key);
  }
});

let tplId;
test('template CRUD, versions, restore, duplicate, test-send', async () => {
  let r = await call('POST', '/api/templates', { name: 'T1', subject: 'Hello {{var:n:"x"}}', design: { version: 1, settings: {}, blocks: [{ id: 'a', type: 'text', props: { html: 'V1 body' } }] } });
  assert.equal(r.status, 201); tplId = r.json.id;
  assert.equal(r.json.version, 1); assert.match(r.json.html, /V1 body/); assert.match(r.json.text, /V1 body/);
  r = await call('PUT', `/api/templates/${tplId}`, { design: { version: 1, settings: {}, blocks: [{ id: 'a', type: 'text', props: { html: 'V2 body' } }] } });
  assert.equal(r.json.version, 2); assert.match(r.json.html, /V2 body/);
  const vs = (await call('GET', `/api/templates/${tplId}/versions`)).json;
  assert.deepEqual(vs.map((v) => v.version), [2, 1]);
  r = await call('POST', `/api/templates/${tplId}/restore`, { version: 1 });
  assert.equal(r.json.version, 3); assert.match(r.json.html, /V1 body/);
  r = await call('POST', `/api/templates/${tplId}/duplicate`);
  assert.equal(r.status, 201); assert.equal(r.json.name, 'T1 (copy)');
  const list = (await call('GET', '/api/templates?q=T1')).json; assert.equal(list.total, 2);
  assert.equal((await call('GET', '/api/templates?kind=transactional')).json.total, 0);
  r = await call('POST', `/api/templates/${tplId}/test-send`, { to: 'x@y.io', vars: { n: 'Bob' } });
  assert.equal(r.status, 200);
  const q = queued().at(-1); assert.equal(q.source, 'test'); assert.equal(q.to.email, 'x@y.io'); assert.match(q.subject, /Hello Bob/); assert.match(q.html, /V1 body/);
  assert.equal((await call('POST', '/api/templates', { name: 'g', gallery: 'welcome' })).json.has_design, true);
  assert.equal((await call('GET', '/api/templates/99999')).status, 404);
  assert.equal((await call('POST', '/api/templates', {})).status, 400);
  assert.equal((await call('POST', '/api/templates', { name: 'x', design: 'not json' })).status, 400);
});

test('renderTemplate via templateId and html-kind templates', async () => {
  const t = (await call('POST', '/api/templates', { name: 'H', subject: 'S {{var:a}}', html: '<p>Hi {{var:a}} {{unsubscribe}}</p>' })).json;
  const r = (await call('POST', '/api/render', { templateId: t.id, vars: { a: 'Z' } })).json;
  assert.equal(r.subject, 'S Z'); assert.match(r.html, /Hi Z \{\{unsubscribe\}\}/); assert.match(r.text, /Hi Z/);
  assert.equal((await call('POST', '/api/render', {})).status, 400);
});

test('comments CRUD', async () => {
  let r = await call('POST', '/api/comments', { target_type: 'template', target_id: tplId, body: 'Looks good', block_id: 'a' });
  assert.equal(r.status, 201); const id = r.json.id; assert.equal(r.json.user_name, 'Ada');
  assert.equal((await call('GET', `/api/comments?target_type=template&target_id=${tplId}`)).json.items.length, 1);
  r = await call('PATCH', `/api/comments/${id}`, { resolved: true }); assert.equal(r.json.resolved, true);
  r = await call('PATCH', `/api/comments/${id}`, { body: 'edited' }); assert.equal(r.json.body, 'edited');
  assert.equal((await call('POST', '/api/comments', { target_type: 'template', target_id: 9999, body: 'x' })).status, 404);
  assert.equal((await call('DELETE', `/api/comments/${id}`)).status, 200);
  assert.equal((await call('GET', `/api/comments?target_type=template&target_id=${tplId}`)).json.items.length, 0);
});

test('live collaboration SSE: presence + patches', async () => {
  const events = [];
  const req = http.get(`${base}/api/templates/${tplId}/live?clientId=c1&name=Ann`, { headers: { cookie } }, (res) => {
    res.setEncoding('utf8'); let buf = '';
    res.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /event: (\w+)/.exec(chunk)?.[1]; const data = /data: (.*)/.exec(chunk)?.[1]; if (ev) events.push({ ev, data: JSON.parse(data) }); } });
  });
  await waitFor(() => events.find((e) => e.ev === 'presence'));
  const req2 = http.get(`${base}/api/templates/${tplId}/live?clientId=c2&name=Bob`, { headers: { cookie } }, (res) => res.resume());
  await waitFor(() => events.find((e) => e.ev === 'join' && e.data.clientId === 'c2'));
  const p = await call('POST', `/api/templates/${tplId}/live`, { clientId: 'c2', name: 'Bob', type: 'patch', data: { blockId: 'a', props: { html: 'live!' } } });
  assert.equal(p.json.ok, true);
  const patch = await waitFor(() => events.find((e) => e.ev === 'patch'));
  assert.equal(patch.data.data.props.html, 'live!');
  await call('POST', `/api/templates/${tplId}/live`, { clientId: 'c2', type: 'cursor', data: { x: 1 } });
  await waitFor(() => events.find((e) => e.ev === 'cursor'));
  req2.destroy();
  await waitFor(() => events.find((e) => e.ev === 'leave' && e.data.clientId === 'c2'));
  req.destroy();
});

test('landing pages: CRUD, publish, public render', async () => {
  const design = { version: 1, settings: {}, blocks: [{ id: 'a', type: 'header', props: { text: 'Join {{var:x:"us"}}' } }, { id: 'f', type: 'form', props: { formId: 7 } }] };
  let r = await call('POST', '/api/pages', { name: 'Launch Page', slug: 'launch', design });
  assert.equal(r.status, 201); const id = r.json.id; assert.equal(r.json.published, false);
  assert.equal((await call('POST', '/api/pages', { name: 'dup', slug: 'launch' })).status, 409);
  assert.equal((await fetch(`${base}/p/launch`)).status, 404);
  await call('POST', `/api/pages/${id}/publish`);
  const pub = await fetch(`${base}/p/launch`); const html = await pub.text();
  assert.equal(pub.status, 200); assert.match(html, /Join us/); assert.match(html, /\/f\/7\/embed\.js/);
  r = await call('PUT', `/api/pages/${id}`, { name: 'Launch 2' }); assert.equal(r.json.name, 'Launch 2');
  await call('POST', `/api/pages/${id}/unpublish`);
  assert.equal((await fetch(`${base}/p/launch`)).status, 404);
  assert.equal((await call('GET', '/api/pages')).json.total, 1);
  assert.equal((await call('DELETE', `/api/pages/${id}`)).status, 200);
});

// ---------- campaigns ----------
let acct = 1, listId, tplA, tplB;
function seedContacts(n, tag = 'c') {
  const d = wdb();
  d.prepare("INSERT INTO lists (account_id, name) VALUES (?, ?)").run(acct, 'L' + tag);
  const lid = Number(d.prepare('SELECT last_insert_rowid() id').get().id);
  for (let i = 0; i < n; i++) {
    d.prepare('INSERT INTO contacts (account_id,email,name,props,token) VALUES (?,?,?,?,?)').run(acct, `${tag}${i}@ex.com`, `Name${i}`, JSON.stringify({ city: 'Oslo' }), `tok-${tag}-${i}`);
    const cid = Number(d.prepare('SELECT last_insert_rowid() id').get().id);
    d.prepare('INSERT INTO list_members (list_id, contact_id, status, token) VALUES (?,?,?,?)').run(lid, cid, 'subscribed', `lm-${tag}-${i}`);
  }
  d.close(); return lid;
}
const campStatus = async (id) => (await call('GET', `/api/campaigns/${id}`)).json;

test('campaign: chunked send, personalization, campaign.sent event', async () => {
  listId = seedContacts(8, 'a');
  tplA = (await call('POST', '/api/templates', { name: 'CA', subject: 'Hello {{name}}', html: '<p>Hi {{name}} from {{data:city:"?"}}</p><a href="{{unsubscribe}}">u</a>' })).json.id;
  let r = await call('POST', '/api/campaigns', { name: 'Camp A', subject: 'Hey {{name}}', preheader: 'pre', list_id: listId, template_id: tplA });
  assert.equal(r.status, 201); const id = r.json.id;
  assert.equal((await call('GET', `/api/campaigns/${id}/audience-count`)).json.count, 8);
  assert.equal((await call('POST', '/api/campaigns', { name: 'x', list_id: 9999 })).status, 400);
  const before = queued().length;
  r = await call('POST', `/api/campaigns/${id}/send-now`); assert.equal(r.status, 200); assert.equal(r.json.status, 'sending');
  const c = await waitFor(async () => { const x = await campStatus(id); return x.status === 'sent' && x; });
  assert.ok(c.sent_at);
  const q = queued().slice(before).filter((m) => m.campaignId === id);
  assert.equal(q.length, 8);
  assert.equal(new Set(q.map((m) => m.to.email)).size, 8);
  const m0 = q.find((m) => m.to.email === 'a0@ex.com');
  assert.equal(m0.subject, 'Hey Name0'); assert.match(m0.html, /Hi Name0 from Oslo/); assert.equal(m0.unsubscribeToken, 'tok-a-0'); assert.equal(m0.source, 'campaign');
  assert.match(m0.html, /\{\{unsubscribe\}\}/); assert.match(m0.html, /display:none/); // preheader
  assert.equal(readFileSync(join(dir, 'sent.jsonl'), 'utf8').trim().split('\n').filter((l) => JSON.parse(l).campaignId === id).length, 1);
  assert.equal(c.counts.recipients, 8);
  assert.equal((await call('PUT', `/api/campaigns/${id}`, { name: 'n' })).status, 409);
  const rep = (await call('GET', `/api/campaigns/${id}/report`)).json;
  assert.equal(rep.totals.recipients, 8); assert.ok(Array.isArray(rep.timeline)); assert.ok(Array.isArray(rep.links));
});

test('campaign: resumable (contacts already messaged are skipped)', async () => {
  const lid = seedContacts(6, 'r');
  const id = (await call('POST', '/api/campaigns', { name: 'Resume', subject: 's', list_id: lid, template_id: tplA })).json.id;
  const d = wdb();
  const cs = d.prepare("SELECT id, email FROM contacts WHERE email LIKE 'r%@ex.com' ORDER BY id LIMIT 2").all();
  for (const c of cs) d.prepare("INSERT INTO messages (account_id, uuid, source, campaign_id, contact_id, to_email, from_email, status) VALUES (?,?,?,?,?,?,?,?)").run(acct, 'pre-' + c.id, 'campaign', id, c.id, c.email, 'f@x.io', 'delivered');
  d.prepare("UPDATE campaigns SET status = 'sending' WHERE id = ?").run(id); d.close(); // as if the server died mid-send
  const before = queued().length;
  await waitFor(async () => (await campStatus(id)).status === 'sent');
  const q = queued().slice(before).filter((m) => m.campaignId === id);
  assert.equal(q.length, 4);
  assert.ok(!q.some((m) => cs.some((c) => c.email === m.to.email)));
});

test('campaign: schedule, cancel, approval flow', async () => {
  const lid = seedContacts(2, 's');
  const id = (await call('POST', '/api/campaigns', { name: 'Sched', subject: 's', list_id: lid, template_id: tplA, require_approval: true })).json.id;
  assert.equal((await call('POST', `/api/campaigns/${id}/send-now`)).status, 409); // approval required
  assert.equal((await call('POST', `/api/campaigns/${id}/approve`)).status, 409);  // not pending
  assert.equal((await call('POST', `/api/campaigns/${id}/submit-approval`)).json.status, 'pending_approval');
  let r = await call('POST', `/api/campaigns/${id}/reject`, { reason: 'typo' }); assert.equal(r.json.status, 'draft');
  assert.match((await call('GET', `/api/comments?target_type=campaign&target_id=${id}`)).json.items[0].body, /typo/);
  await call('POST', `/api/campaigns/${id}/submit-approval`);
  assert.equal((await call('POST', `/api/campaigns/${id}/approve`)).json.status, 'approved');
  const future = new Date(Date.now() + 3600e3).toISOString();
  r = await call('POST', `/api/campaigns/${id}/schedule`, { at: future }); assert.equal(r.json.status, 'scheduled');
  assert.equal((await call('POST', `/api/campaigns/${id}/schedule`, { at: 'garbage' })).status, 400);
  assert.equal((await call('POST', `/api/campaigns/${id}/cancel`)).json.status, 'canceled');
  // due schedule is picked up by the scheduler tick
  const id2 = (await call('POST', '/api/campaigns', { name: 'Soon', subject: 's', list_id: lid, template_id: tplA })).json.id;
  await call('POST', `/api/campaigns/${id2}/schedule`, { at: new Date(Date.now() + 1200).toISOString() });
  await sleep(300); assert.equal((await campStatus(id2)).status, 'scheduled');
  await waitFor(async () => (await campStatus(id2)).status === 'sent');
  // validation
  const bad = (await call('POST', '/api/campaigns', { name: 'bad' })).json.id;
  assert.equal((await call('POST', `/api/campaigns/${bad}/send-now`)).status, 400);
  assert.equal((await call('DELETE', `/api/campaigns/${bad}`)).status, 200);
});

test('campaign: A/B test picks winner by open rate and sends it to the rest', async () => {
  const lid = seedContacts(20, 'ab');
  tplB = (await call('POST', '/api/templates', { name: 'CB', subject: 'B', html: '<p>Variant B {{name}}</p>' })).json.id;
  const id = (await call('POST', '/api/campaigns', { name: 'AB', subject: 'base', list_id: lid, template_id: tplA, ab: { enabled: true, testPercent: 40, metric: 'open', waitMinutes: 0.04 } })).json.id;
  let r = await call('PUT', `/api/campaigns/${id}/variants`, [{ label: 'A', subject: 'Subject A', template_id: tplA }, { label: 'B', subject: 'Subject B', template_id: tplB }]);
  assert.equal(r.json.length, 2);
  assert.equal((await call('PUT', `/api/campaigns/${id}/variants`, Array.from({ length: 11 }, (_, i) => ({ label: 'v' + i })))).status, 400);
  const before = queued().length;
  await call('POST', `/api/campaigns/${id}/send-now`);
  await waitFor(() => queued().slice(before).filter((m) => m.campaignId === id).length >= 8);
  await sleep(300);
  assert.equal(queued().slice(before).filter((m) => m.campaignId === id).length, 8); // only the 40% test group so far
  assert.equal((await campStatus(id)).status, 'sending');
  // B gets opens
  const d = wdb();
  const vB = r.json[1].id;
  for (const m of d.prepare('SELECT id FROM messages WHERE campaign_id = ? AND variant_id = ?').all(id, vB)) d.prepare("INSERT INTO events (account_id, message_id, campaign_id, variant_id, type) VALUES (?,?,?,?,'open')").run(acct, m.id, id, vB);
  d.close();
  const c = await waitFor(async () => { const x = await campStatus(id); return x.status === 'sent' && x; }, 15000);
  const all = queued().slice(before).filter((m) => m.campaignId === id);
  assert.equal(all.length, 20);
  const rest = all.slice(8);
  assert.ok(rest.every((m) => m.variantId === vB), 'winner variant sent to remaining audience');
  assert.equal(c.variants.find((v) => v.id === vB).is_winner, 1);
  const rep = (await call('GET', `/api/campaigns/${id}/report`)).json;
  assert.equal(rep.winner.label, 'B'); assert.equal(rep.byVariant.length, 2);
  assert.equal(rep.byVariant.find((v) => v.label === 'B').opened, 4);
  assert.equal(rep.totals.opened, 4);
});

test('campaign test-send and cross-account isolation', async () => {
  const id = (await call('POST', '/api/campaigns', { name: 'TS', subject: 'Hi', template_id: tplA })).json.id;
  const r = await call('POST', `/api/campaigns/${id}/test-send`, { to: 't@t.io' });
  assert.equal(r.status, 200); assert.equal(queued().at(-1).to.email, 't@t.io'); assert.match(queued().at(-1).subject, /^\[TEST\]/);
  // second account via API key must not see account 1 data
  const d = wdb(); d.prepare("INSERT INTO accounts (name) VALUES ('Other')").run();
  const aid = Number(d.prepare('SELECT last_insert_rowid() id').get().id);
  const { createHash } = await import('node:crypto');
  d.prepare("INSERT INTO api_keys (account_id,name,public_key,secret_hash,role) VALUES (?,?,?,?,?)").run(aid, 'k', 'pubk', createHash('sha256').update('sec').digest('hex'), 'editor'); d.close();
  const auth = { authorization: 'Basic ' + Buffer.from('pubk:sec').toString('base64'), cookie: '' };
  assert.equal((await call('GET', `/api/campaigns/${id}`, undefined, auth)).status, 404);
  assert.equal((await call('GET', `/api/templates/${tplA}`, undefined, auth)).status, 404);
  assert.equal((await call('GET', '/api/templates', undefined, auth)).json.total, 0);
  assert.equal((await call('POST', `/api/campaigns/${id}/approve`, {}, auth)).status, 403);
});

// ---------------- template builder: styles, new blocks, saved blocks, brand kit ----------------
const rd = async (design, vars = {}, extra = {}) => (await call('POST', '/api/render', { design, vars, ...extra })).json;
const blk = (type, props = {}, children) => ({ id: 'x' + Math.random().toString(36).slice(2, 6), type, props, ...(children ? { children } : {}) });
const doc = (blocks, settings = {}) => ({ version: 1, settings, blocks });

test('gallery has at least 16 distinct designs covering the required categories', async () => {
  const g = (await call('GET', '/api/template-gallery')).json;
  assert.ok(g.length >= 16, `only ${g.length}`);
  for (const k of ['newsletter', 'welcome', 'ecommerce-new-arrivals', 'event-invite', 'restaurant-menu', 'saas-onboarding', 'nonprofit-appeal', 'real-estate-listing', 'webinar-invite', 'holiday-sale', 'feedback-survey', 'receipt']) assert.ok(g.find((x) => x.key === k), k);
  assert.equal(new Set(g.map((x) => x.key)).size, g.length);
  const sigs = new Set(g.map((x) => JSON.stringify([x.design.settings.bg, x.design.settings.contentBg, x.design.settings.font, x.design.settings.linkColor])));
  assert.ok(sigs.size >= 14, 'designs should look different: ' + sigs.size);
});

test('per-block style controls render as inline, email-safe CSS', async () => {
  const r = await rd(doc([blk('text', { html: '<p>Styled <a href="https://e.com">link</a></p>', fontFamily: "Georgia,'Times New Roman',serif", fontSize: 21, fontWeight: 'bold', fontStyle: 'italic', letterSpacing: 2, lineHeight: '1.8', color: '#112233', bg: '#ffeedd', padding: '4px 8px 12px 16px', margin: '10 20', borderWidth: '1 0 2 3', borderStyle: 'dashed', borderColor: '#ff0000', borderRadius: '8 8 0 0', textTransform: 'uppercase', linkColor: '#00aa00', linkDecoration: 'none', blockWidth: '80%', maxWidth: 480, align: 'center', hideOnDesktop: true, hideOnMobile: true })]));
  const h = r.html;
  assert.match(h, /font-family:Georgia,'Times New Roman',serif/); assert.match(h, /font-size:21px/); assert.match(h, /font-weight:bold/); assert.match(h, /font-style:italic/);
  assert.match(h, /letter-spacing:2px/); assert.match(h, /line-height:1\.8/); assert.match(h, /color:#112233/); assert.match(h, /text-transform:uppercase/);
  assert.match(h, /background-color:#ffeedd/); assert.match(h, /padding:4px 8px 12px 16px/); assert.match(h, /padding:10px 20px 10px 20px/);
  assert.match(h, /border-top:1px dashed #ff0000/); assert.match(h, /border-bottom:2px dashed #ff0000/); assert.match(h, /border-left:3px dashed #ff0000/); assert.doesNotMatch(h, /border-right:/);
  assert.match(h, /border-radius:8px 8px 0px 0px/); assert.match(h, /color:#00aa00;text-decoration:none/); assert.match(h, /width:80%;max-width:480px/);
  assert.match(h, /class="mf-hide mf-mob"/); assert.match(h, /\.mf-mob\{display:none/); assert.doesNotMatch(h, /box-shadow/);
  assert.match(r.text, /Styled link \(https:\/\/e\.com\)/);
});

test('background image gets VML fallback and is sanitised; global settings apply', async () => {
  const r = await rd(doc([blk('text', { html: 'x', bgImage: "https://e.com/a.png');color:red;x:url('", bgSize: 'contain' }), blk('button', { text: 'Go', href: 'https://e.com' }), blk('heading', { text: 'Title', level: 1 }), blk('text', { html: '<h2>Sub</h2><ul><li>a</li></ul><a href="https://z.io">z</a>' })],
    { width: 640, font: 'Verdana,Geneva,sans-serif', fontSize: 17, lineHeight: '1.7', headingFont: 'Georgia,serif', buttonBg: '#0a7c66', buttonRadius: 20, linkColor: '#0a7c66', bgImage: 'https://e.com/page.png', contentBorder: '2px solid #333', contentRadius: 12, linkUnderline: false }));
  const h = r.html;
  assert.match(h, /<v:rect/); assert.match(h, /v:fill type="frame"/); assert.match(h, /background-size:contain/); assert.match(h, /background-image:url\('https:\/\/e\.com\/a\.png%3Bcolor:red%3Bx:url'\)/);
  assert.match(h, /max-width:640px/); assert.match(h, /font-size:17px/); assert.match(h, /font-family:Georgia,serif/); assert.match(h, /background-color:#0a7c66/); assert.match(h, /border-radius:20px/);
  assert.match(h, /background="https:\/\/e\.com\/page\.png"/); assert.match(h, /border:2px solid #333/); assert.match(h, /<h1[^>]*font-size:32px/); assert.match(h, /<h2 style="margin:0 0 \.5em;font-size:26px/); assert.match(h, /<ul style="margin:0 0 1em;padding-left:24px/);
  assert.match(h, /<a href="https:\/\/z\.io" style="color:#0a7c66;text-decoration:none">/);
});

test('every new block type renders without errors and with expected markup', async () => {
  const items = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const blocks = [
    blk('heading', { text: 'Hello {{var:n:"you"}}', level: 3 }),
    blk('hero', { bgImage: 'https://e.com/h.jpg', overlay: 'rgba(0,0,0,0.5)', title: 'Big', subtitle: 'Sub', buttonText: 'Go', href: 'https://e.com' }),
    blk('gallery', { cols: 3, items: items(6, (i) => ({ src: `https://e.com/${i}.png`, alt: `Img ${i}` })) }),
    blk('products', { cols: 2, buttonText: 'Buy', items: items(4, (i) => ({ title: `P${i}`, price: '$1', href: 'https://e.com/p', oldPrice: '$2' })) }),
    blk('buttongroup', { items: [{ text: 'One', href: 'https://e.com/1' }, { text: 'Two', href: 'https://e.com/2' }] }),
    blk('iconlist', { items: [{ icon: '1', title: 'First', text: 'Because' }, { icon: '2', title: 'Second', text: 'Why not' }] }),
    blk('quote', { text: 'Great stuff', author: 'Ann', role: 'CEO', stars: 4, quoteStyle: 'card' }),
    blk('pricing', { items: [{ name: 'Basic', price: '$9', features: 'A\nB', buttonText: 'Pick', href: 'https://e.com' }, { name: 'Pro', price: '$29', highlight: true, badge: 'Best', features: ['X', 'Y'], buttonText: 'Pick', href: 'https://e.com' }] }),
    blk('countdown', { label: 'Ends in', units: [{ value: '02', label: 'Days' }, { value: '10', label: 'Hours' }] }),
    blk('coupon', { code: 'SAVE20', headline: 'Deal', buttonText: 'Use it', href: 'https://e.com' }),
    blk('table', { rows: [['H1', 'H2'], ['a', 'b']], striped: true }),
    blk('faq', { items: [{ q: 'Why?', a: 'Because.' }], numbered: true }),
    blk('social', { items: [{ network: 'github', url: 'https://g.com' }], shape: 'rounded', size: 40 }),
    blk('menu', { items: [{ text: 'A', href: 'https://e.com/a' }, { text: 'B', href: 'https://e.com/b' }], itemBg: '#eee' }),
    blk('divider', { style: 'dotted', lineWidth: '50%', thickness: 3 }),
    blk('footer', { company: 'Acme', address: '1 Road\nTown', viewInBrowser: true, copyright: '(c) Acme' }),
    blk('columns', { cols: 3, ratio: [20, 60, 20], gap: 10, colBgs: ['#eee', '', '#ddd'] }, [[blk('text', { html: 'L' })], [blk('columns', { cols: 2 }, [[blk('text', { html: 'NestedA' })], [blk('text', { html: 'NestedB' })]])], [blk('text', { html: 'R' })]]),
  ];
  const r = await rd(doc(blocks));
  assert.deepEqual(r.errors, []);
  for (const re of [/<h3[^>]*>Hello you<\/h3>/, /Big/, /rgba\(0,0,0,0\.5\)/, /mf-g2/, /Img 5/, /\$2/, /Buy/, /Second/, /★★★★☆/, /Best/, /&#10003;/, /Ends in/, /SAVE20/, /<th /, /1\. Why\?/, /GH/, /border-top:3px dotted/, /Acme/, /View in browser/, /Unsubscribe/, /max-width:115px/, /NestedB/]) assert.match(r.html, re, String(re));
  assert.match(r.text, /Because/); assert.match(r.text, /SAVE20/); assert.match(r.text, /NestedA/); assert.match(r.text, /Unsubscribe \(\{\{unsubscribe\}\}\)|Unsubscribe/);
});

test('dark mode: opt-in css and forced preview', async () => {
  const d = doc([blk('text', { html: 'dark me' })], { darkMode: true, darkBg: '#000011' });
  const r = await rd(d);
  assert.match(r.html, /prefers-color-scheme:dark/); assert.match(r.html, /#000011/); assert.match(r.html, /color-scheme" content="light dark"/);
  const f = await rd(doc([blk('text', { html: 'x' })]), {}, { dark: true });
  assert.match(f.html, /@media all\{body,\.mf-dbg/);
  assert.doesNotMatch((await rd(doc([blk('text', { html: 'x' })]))).html, /prefers-color-scheme:dark/);
});

test('saved blocks API wraps templates kind=saved_block', async () => {
  let r = await call('POST', '/api/saved-blocks', { name: 'My CTA', block: blk('button', { text: 'Reusable', href: 'https://e.com' }) });
  assert.equal(r.status, 201); const id = r.json.id;
  assert.equal(r.json.block.type, 'button'); assert.equal(r.json.design.version, 1); assert.equal(r.json.design.blocks.length, 1);
  const row = wdb().prepare('SELECT kind, design FROM templates WHERE id = ?').get(id);
  assert.equal(row.kind, 'saved_block'); assert.equal(JSON.parse(row.design).blocks[0].props.text, 'Reusable');
  const list = (await call('GET', '/api/saved-blocks')).json;
  assert.ok(list.items.find((x) => x.id === id && x.name === 'My CTA'));
  assert.ok(!(await call('GET', '/api/templates')).json.items.some((t) => t.id === id), 'hidden from template list');
  assert.equal((await call('POST', '/api/saved-blocks', { name: 'x' })).status, 400);
  assert.equal((await call('POST', '/api/saved-blocks', { block: { type: 'text' } })).status, 400);
  assert.equal((await call('DELETE', `/api/saved-blocks/${id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/saved-blocks/${id}`)).status, 404);
  assert.ok(!(await call('GET', '/api/saved-blocks')).json.items.some((x) => x.id === id));
});

test('brand kit is stored per account in settings key brand.kit', async () => {
  assert.deepEqual((await call('GET', '/api/brand-kit')).json, {});
  const r = await call('PUT', '/api/brand-kit', { name: 'Acme', logo: 'https://e.com/l.png', primary: '#0a7c66', colors: ['#111111', '#eeeeee'], headingFont: 'Georgia,serif', bodyFont: 'Arial,sans-serif', buttonRadius: 12, company: 'Acme Inc', address: '1 Road' });
  assert.equal(r.status, 200); assert.equal(r.json.primary, '#0a7c66');
  const g = (await call('GET', '/api/brand-kit')).json;
  assert.equal(g.name, 'Acme'); assert.deepEqual(g.colors, ['#111111', '#eeeeee']); assert.equal(g.buttonRadius, 12);
  const row = wdb().prepare("SELECT value FROM settings WHERE key = 'brand.kit'").get();
  assert.equal(JSON.parse(row.value).company, 'Acme Inc');
});
