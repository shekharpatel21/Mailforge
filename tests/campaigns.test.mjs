// Campaigns end-to-end API tests: boots the real server (tsx, all modules) on free ports with a temp data dir.
// Run: node --no-warnings --test tests/campaigns.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let proc, dir, base, ports;
const cookies = {};
const call = (who = 'admin') => async (method, path, body, raw) => {
  const h = { cookie: cookies[who] ?? '' };
  if (body !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; }
  return raw ? { s: r.status, j, headers: r.headers } : { s: r.status, j };
};
let A; // admin/owner caller
async function login(who, email, password = 'password123') {
  const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  cookies[who] = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
}
async function boot(extraEnv = {}) {
  ports = ports ?? [await freePort(), await freePort(), await freePort()];
  proc = spawn(process.execPath, ['--import', 'tsx', '--no-warnings', 'src/server/server.ts'], {
    cwd: root, stdio: 'ignore',
    env: { ...process.env, PORT: String(ports[0]), SMTP_PORT: String(ports[1]), INBOUND_SMTP_PORT: String(ports[2]), DATA_DIR: dir, MF_CAMPAIGN_TICK_MS: '200', ...extraEnv },
  });
  base = `http://127.0.0.1:${ports[0]}`;
  for (let i = 0; i < 120; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch { /* booting */ } await sleep(250); }
  throw new Error('server did not start');
}
async function stop() {
  if (!proc) return;
  const p = proc; proc = null;
  await new Promise((res) => { p.once('exit', res); p.kill('SIGTERM'); setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } res(); }, 4000); });
  await sleep(300);
}
async function waitFor(fn, ms = 20000, step = 150) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout waiting'); await sleep(step); } }
const waitStatus = (id, st, ms = 30000) => waitFor(async () => { const g = (await A('GET', `/api/campaigns/${id}`)).j; return (Array.isArray(st) ? st.includes(g.status) : g.status === st) ? g : null; }, ms);
const msgs = async (cid, extra = '') => { const out = []; for (let p = 1; ; p++) { const r = (await A('GET', `/api/messages?campaign=${cid}&limit=500&page=${p}${extra}`)).j; out.push(...r.items); if (out.length >= r.total || !r.items.length) return out; } };
const getMsg = async (id) => (await A('GET', `/api/messages/${id}`)).j;
const rowsOf = (n, pre, extra = () => ({})) => Array.from({ length: n }, (_, i) => ({ email: `${pre}${i}@ex.com`, name: i % 4 === 0 ? '' : `${pre} ${i}`, plan: i % 2 ? 'pro' : 'free', city: 'Paris', ...extra(i) }));
async function mkList(name, n, pre, extra) {
  const l = (await A('POST', '/api/lists', { name })).j;
  const imp = (await A('POST', '/api/contacts/import', { rows: rowsOf(n, pre, extra), listId: l.id })).j;
  assert.equal(imp.created, n);
  return l.id;
}
const DESIGN = {
  version: 1, settings: { width: 600, bg: '#f4f4f7', contentBg: '#fff', font: 'Arial', textColor: '#222', linkColor: '#2563eb', preheader: '' },
  blocks: [
    { id: 'h', type: 'text', props: { html: '<p>Hello {{var:name:"friend"}} from {{var:city:"nowhere"}}</p>' } },
    { id: 'd', type: 'dynamic', props: { variants: [{ when: 'var:plan == "pro"', blocks: [{ id: 'p', type: 'text', props: { html: '<p>PRO-ONLY-SECTION</p>' } }] }], fallback: [{ id: 'f', type: 'text', props: { html: '<p>FREE-FALLBACK-SECTION</p>' } }] } },
    { id: 'b1', type: 'button', props: { text: 'Shop', href: 'https://example.com/shop' } },
    { id: 'b2', type: 'button', props: { text: 'Blog', href: 'https://example.com/blog' } },
    { id: 'f', type: 'footer', props: { text: 'Bye <a href="{{unsubscribe}}">Unsubscribe</a> <a href="{{view_in_browser}}">View</a>' } },
  ],
};
let tplId, tpl2Id, senderId;
const mkCamp = async (o = {}) => { const r = await A('POST', '/api/campaigns', { name: 'T', subject: 'Subj', list_id: o.list_id, template_id: tplId, ...o }); assert.equal(r.s, 201, JSON.stringify(r.j)); return r.j; };

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mf-camp-'));
  await boot();
  assert.equal((await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@x.io', password: 'password123', name: 'Admin' }) })).status, 200);
  await login('admin', 'admin@x.io');
  A = call('admin');
  for (const [e, r] of [['ed@x.io', 'editor'], ['vw@x.io', 'viewer'], ['ad@x.io', 'admin']]) assert.equal((await A('POST', '/api/members', { email: e, name: e, password: 'password123', role: r })).s, 200);
  await login('editor', 'ed@x.io'); await login('viewer', 'vw@x.io'); await login('adm2', 'ad@x.io');
  tplId = (await A('POST', '/api/templates', { name: 'T1', kind: 'marketing', subject: 'Template subject', design: DESIGN })).j.id;
  tpl2Id = (await A('POST', '/api/templates', { name: 'T2', kind: 'marketing', subject: 'Other', html: '<html><body><p>Variant template {{name}}</p><a href="https://example.com/v2">v2</a></body></html>' })).j.id;
  senderId = (await A('POST', '/api/senders', { email: 'news@brand.io', name: 'Brand News' })).j.id;
});
after(async () => { await stop(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

test('validation and CRUD', async () => {
  assert.equal((await A('POST', '/api/campaigns', {})).s, 400);
  assert.equal((await A('POST', '/api/campaigns', { name: 'x', list_id: 99999 })).s, 400);
  assert.equal((await A('POST', '/api/campaigns', { name: 'x', template_id: 99999 })).s, 400);
  const c = await mkCamp({ name: ' Draft ', preheader: 'P' });
  assert.equal(c.name, 'Draft'); assert.equal(c.status, 'draft'); assert.deepEqual(c.variants, []);
  const u = (await A('PUT', `/api/campaigns/${c.id}`, { subject: 'New', sender_id: senderId })).j;
  assert.equal(u.subject, 'New'); assert.equal(u.sender_id, senderId); assert.equal(u.name, 'Draft');
  // cannot send without audience / without subject
  assert.equal((await A('POST', `/api/campaigns/${c.id}/send-now`)).s, 400);
  const l = await mkList('crud', 2, 'crud');
  await A('PUT', `/api/campaigns/${c.id}`, { list_id: l, subject: '' });
  const r = await A('POST', `/api/campaigns/${c.id}/send-now`); assert.equal(r.s, 400); assert.match(r.j.error, /subject/);
  const lst = (await A('GET', '/api/campaigns?q=Draft')).j; assert.ok(lst.total >= 1);
  assert.equal((await A('GET', '/api/campaigns/999999')).s, 404);
  assert.equal((await A('DELETE', `/api/campaigns/${c.id}`)).s, 200);
  assert.equal((await A('GET', `/api/campaigns/${c.id}`)).s, 404);
});

test('send-now: personalised subject/preheader, dynamic sections, tracking, unsubscribe, from, view-in-browser', async () => {
  const lid = await mkList('main', 8, 'main');
  const c = await mkCamp({ list_id: lid, name: 'Main', subject: 'Hi {{var:name:"friend"}} ({{var:plan}})', preheader: 'Pre {{var:plan}}', sender_id: senderId });
  const t0 = Date.now();
  assert.equal((await A('POST', `/api/campaigns/${c.id}/send-now`)).j.status, 'sending');
  assert.ok(Date.now() - t0 < 1500, 'send-now returns immediately');
  const done = await waitStatus(c.id, 'sent');
  assert.equal(done.counts.recipients, 8); assert.equal(done.counts.delivered, 8);
  assert.ok(done.sent_at);
  const ms = await msgs(c.id);
  assert.equal(ms.length, 8);
  for (const m of ms) {
    const full = await getMsg(m.id);
    const i = Number(m.to_email.match(/main(\d+)@/)[1]);
    const plan = i % 2 ? 'pro' : 'free';
    assert.equal(full.subject, `Hi ${i % 4 === 0 ? 'friend' : `main ${i}`} (${plan})`);
    assert.equal(full.from_email, 'news@brand.io'); assert.equal(full.from_name, 'Brand News');
    assert.ok(full.html.includes(`Pre ${plan}`), 'preheader personalised');
    assert.ok(full.html.includes('Hello ' + (i % 4 === 0 ? 'friend' : `main ${i}`) + ' from Paris'));
    assert.equal(full.html.includes('PRO-ONLY-SECTION'), plan === 'pro', 'dynamic section for ' + plan);
    assert.equal(full.html.includes('FREE-FALLBACK-SECTION'), plan === 'free');
    assert.match(full.html, new RegExp(`/t/o/${full.uuid}\\.gif`), 'tracking pixel');
    assert.ok(full.links.some((l) => l.url === 'https://example.com/shop') && full.links.some((l) => l.url === 'https://example.com/blog'), 'links tracked');
    assert.ok(!full.html.replace(/<!--[\s\S]*?-->/g, '').includes('href="https://example.com/shop"'), 'link rewritten (outside Outlook conditional comments)');
    assert.match(full.html, /\/unsubscribe\/[A-Za-z0-9_-]+\?m=/, 'unsubscribe link');
    assert.ok(full.headers['List-Unsubscribe']);
    assert.ok(!/\{\{\s*(unsubscribe|view_in_browser)\s*\}\}/.test(full.html), 'no unresolved special tags');
    assert.equal(full.source, 'campaign'); assert.equal(full.campaign_id, c.id);
  }
  // view in browser: link tracked, redirects to /cv/... which serves the stored message without the pixel
  const f0 = await getMsg(ms[0].id);
  const vl = f0.links.find((l) => l.url.includes('/cv/'));
  assert.ok(vl, 'view-in-browser link present');
  const redir = await fetch(`${base}/t/c/${f0.uuid}/${vl.id}`, { redirect: 'manual' });
  assert.equal(redir.status, 302);
  const view = await fetch(redir.headers.get('location'));
  assert.equal(view.status, 200); const vt = await view.text(); assert.ok(vt.includes('Hello ')); assert.ok(!vt.includes('/t/o/'));
  assert.equal((await fetch(`${base}/cv/${c.id}/not-a-token`)).status, 404);
  // editing/deleting after send
  assert.equal((await A('PUT', `/api/campaigns/${c.id}`, { name: 'zzz' })).s, 409);
  assert.equal((await A('POST', `/api/campaigns/${c.id}/send-now`)).s, 409);
});

test('audience count excludes suppressed / unsubscribed / bounced and matches what is sent; unsubscribe link works', async () => {
  const lid = await mkList('aud', 30, 'aud');
  const c = await mkCamp({ list_id: lid, name: 'Aud' });
  assert.equal((await A('GET', `/api/campaigns/${c.id}/audience-count`)).j.count, 30);
  for (let i = 0; i < 3; i++) assert.equal((await A('POST', '/api/suppressions', { email: `aud${i}@ex.com`, reason: 'manual' })).s, 201);
  const cl = (await A('GET', '/api/contacts?q=aud3@ex.com')).j.items[0];
  await A('PATCH', `/api/contacts/${cl.id}`, { status: 'unsubscribed' });
  const cb = (await A('GET', '/api/contacts?q=aud4@ex.com')).j.items[0];
  await A('PATCH', `/api/contacts/${cb.id}`, { status: 'bounced' });
  assert.equal((await A('GET', `/api/campaigns/${c.id}/audience-count`)).j.count, 25);
  assert.equal((await A('GET', `/api/campaigns/${c.id}/audience-count`)).j.count, 25);
  await A('POST', `/api/campaigns/${c.id}/send-now`);
  await waitStatus(c.id, 'sent');
  const ms = await msgs(c.id);
  assert.equal(ms.length, 25);
  const set = new Set(ms.map((m) => m.to_email));
  for (const e of ['aud0', 'aud1', 'aud2', 'aud3', 'aud4']) assert.ok(!set.has(`${e}@ex.com`), e + ' excluded');
  // recipient clicks the unsubscribe link in the real mail
  const full = await getMsg(ms[0].id);
  const u = full.html.match(/href="([^"]*\/unsubscribe\/[^"]*)"/)[1];
  assert.equal((await fetch(u)).status, 200);
  assert.equal((await fetch(u, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' })).status, 200);
  assert.equal((await A('GET', `/api/campaigns/${c.id}/audience-count`)).j.count, 24, 'unsubscribed contact leaves the audience');
  const rep = (await A('GET', `/api/campaigns/${c.id}/report`)).j;
  assert.equal(rep.totals.unsubscribed, 1);
  // segment-only audience
  const seg = await A('POST', '/api/segments', { name: 'pro', rules: { op: 'and', conditions: [{ field: 'prop:plan', op: 'eq', value: 'pro' }] } });
  if (seg.s === 201 || seg.s === 200) {
    const c2 = await mkCamp({ list_id: lid, segment_id: seg.j.id, name: 'AudSeg' });
    const n = (await A('GET', `/api/campaigns/${c2.id}/audience-count`)).j.count;
    assert.ok(n > 0 && n < 24, `segment narrows the list (got ${n})`);
  }
});

test('report numbers match messages and events (opens, clicks, links, timeline)', async () => {
  const lid = await mkList('rep', 20, 'rep');
  const c = await mkCamp({ list_id: lid, name: 'Rep' });
  await A('POST', `/api/campaigns/${c.id}/send-now`); await waitStatus(c.id, 'sent');
  const ms = (await msgs(c.id)).sort((a, b) => a.id - b.id);
  let hitPixel = 0, hitClicks = 0;
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i]; const full = await getMsg(m.id);
    if (i < 10) { await fetch(`${base}/t/o/${m.uuid}.gif`); hitPixel++; if (i < 3) await fetch(`${base}/t/o/${m.uuid}.gif`); }
    if (i < 6) {
      const shop = full.links.find((l) => l.url.endsWith('/shop')); const blog = full.links.find((l) => l.url.endsWith('/blog'));
      const r = await fetch(`${base}/t/c/${m.uuid}/${shop.id}`, { redirect: 'manual' }); assert.equal(r.status, 302); assert.equal(r.headers.get('location'), 'https://example.com/shop'); hitClicks++;
      if (i < 2) await fetch(`${base}/t/c/${m.uuid}/${shop.id}`, { redirect: 'manual' });
      if (i < 4) await fetch(`${base}/t/c/${m.uuid}/${blog.id}`, { redirect: 'manual' });
    }
  }
  const rep = (await A('GET', `/api/campaigns/${c.id}/report`)).j;
  assert.equal(rep.totals.recipients, 20); assert.equal(rep.totals.sent, 20); assert.equal(rep.totals.delivered, 20);
  assert.equal(rep.totals.opened, hitPixel); assert.equal(rep.totals.opens, 13);
  assert.equal(rep.totals.clicked, 6); assert.equal(rep.totals.clicks, 6 + 2 + 4);
  assert.equal(rep.rates.open, 0.5); assert.equal(rep.rates.click, 0.3);
  const shop = rep.links.find((l) => l.url === 'https://example.com/shop'); const blog = rep.links.find((l) => l.url === 'https://example.com/blog');
  assert.deepEqual([shop.clicks, shop.uniqueClicks, blog.clicks, blog.uniqueClicks], [8, 6, 4, 4]);
  assert.equal(rep.timelineBucket, 'minute');
  assert.equal(rep.timeline.reduce((s, r) => s + r.sent, 0), 20);
  assert.equal(rep.timeline.reduce((s, r) => s + r.opened, 0), 13);
  assert.equal(rep.timeline.reduce((s, r) => s + r.clicked, 0), 12);
  // cross-check with the stats endpoints and the message list
  const ov = (await A('GET', `/api/stats/overview?campaign=${c.id}`)).j;
  assert.equal(ov.totals.opened, rep.totals.opened); assert.equal(ov.totals.clicked, rep.totals.clicked); assert.equal(ov.totals.sent, 20);
  const sl = (await A('GET', `/api/stats/links?campaign=${c.id}`)).j;
  assert.equal(sl.find((l) => l.url.endsWith('/shop')).clicks, 8);
  const opened = (await msgs(c.id)).filter((m) => m.opens > 0).length; assert.equal(opened, hitPixel);
  // simulated events show up too
  await A('POST', `/api/messages/${ms[19].id}/simulate`, { event: 'bounce' });
  const rep2 = (await A('GET', `/api/campaigns/${c.id}/report`)).j; assert.equal(rep2.totals.bounced, 1);
});

test('duplicate and delete', async () => {
  const lid = await mkList('dup', 3, 'dup');
  const c = await mkCamp({ list_id: lid, name: 'Orig', ab: { enabled: true, testPercent: 50, metric: 'click', waitMinutes: 1 }, require_approval: true, sender_id: senderId });
  await A('PUT', `/api/campaigns/${c.id}/variants`, [{ label: 'A', subject: 'a' }, { label: 'B', subject: 'b', sender_name: 'Bee' }]);
  const d = await A('POST', `/api/campaigns/${c.id}/duplicate`); assert.equal(d.s, 201);
  assert.equal(d.j.name, 'Copy of Orig'); assert.equal(d.j.status, 'draft'); assert.equal(d.j.list_id, lid); assert.equal(d.j.sender_id, senderId); assert.equal(d.j.template_id, tplId);
  assert.equal(d.j.variants.length, 2); assert.equal(d.j.ab.metric, 'click'); assert.equal(d.j.require_approval, true);
  assert.notEqual(d.j.variants[0].id, (await A('GET', `/api/campaigns/${c.id}`)).j.variants[0].id);
  await A('POST', '/api/comments', { target_type: 'campaign', target_id: d.j.id, body: 'note' });
  assert.equal((await A('DELETE', `/api/campaigns/${d.j.id}`)).s, 200);
  assert.equal((await A('GET', `/api/campaigns/${d.j.id}/variants`)).s, 404);
  assert.equal((await A('GET', `/api/campaigns/${c.id}`)).j.variants.length, 2, 'original untouched');
});

test('approval flow and roles', async () => {
  const lid = await mkList('appr', 3, 'appr');
  const ED = call('editor'), VW = call('viewer'), AD = call('adm2');
  const r = await ED('POST', '/api/campaigns', { name: 'Appr', subject: 'S', list_id: lid, template_id: tplId, require_approval: true }); assert.equal(r.s, 201);
  const id = r.j.id;
  assert.equal((await VW('GET', '/api/campaigns')).s, 200);
  for (const [m, p, b] of [['POST', '/api/campaigns', { name: 'x' }], ['PUT', `/api/campaigns/${id}`, { name: 'z' }], ['DELETE', `/api/campaigns/${id}`], ['POST', `/api/campaigns/${id}/send-now`], ['POST', `/api/campaigns/${id}/submit-approval`], ['POST', `/api/campaigns/${id}/schedule`, { at: new Date(Date.now() + 9e5).toISOString() }], ['POST', `/api/campaigns/${id}/cancel`], ['POST', `/api/campaigns/${id}/duplicate`]]) {
    assert.equal((await VW(m, p, b)).s, 403, `viewer ${m} ${p}`);
  }
  assert.equal((await ED('POST', `/api/campaigns/${id}/send-now`)).s, 409, 'blocked before approval');
  assert.equal((await ED('POST', `/api/campaigns/${id}/schedule`, { at: new Date(Date.now() + 9e5).toISOString() })).s, 409);
  assert.equal((await AD('POST', `/api/campaigns/${id}/approve`)).s, 409, 'cannot approve a draft');
  assert.equal((await ED('POST', `/api/campaigns/${id}/submit-approval`)).j.status, 'pending_approval');
  assert.equal((await ED('POST', `/api/campaigns/${id}/send-now`)).s, 409, 'blocked while pending');
  assert.equal((await ED('POST', `/api/campaigns/${id}/approve`)).s, 403, 'editor cannot approve');
  assert.equal((await VW('POST', `/api/campaigns/${id}/approve`)).s, 403);
  assert.equal((await ED('POST', `/api/campaigns/${id}/reject`, { reason: 'x' })).s, 403);
  const rj = await AD('POST', `/api/campaigns/${id}/reject`, { reason: 'typo in subject' }); assert.equal(rj.j.status, 'draft');
  const cm = (await ED('GET', `/api/comments?target_type=campaign&target_id=${id}`)).j.items; assert.ok(cm.some((c) => /typo in subject/.test(c.body)), 'reject reason recorded as comment');
  await ED('POST', `/api/campaigns/${id}/submit-approval`);
  const ap = (await AD('POST', `/api/campaigns/${id}/approve`)).j; assert.equal(ap.status, 'approved'); assert.ok(ap.approved_by);
  // a no-op save keeps the approval, a real edit voids it
  assert.equal((await ED('PUT', `/api/campaigns/${id}`, { name: 'Appr', subject: 'S' })).j.status, 'approved');
  assert.equal((await ED('PUT', `/api/campaigns/${id}`, { subject: 'S2' })).j.status, 'draft');
  assert.equal((await ED('POST', `/api/campaigns/${id}/send-now`)).s, 409, 'edit voided approval');
  await ED('POST', `/api/campaigns/${id}/submit-approval`); await AD('POST', `/api/campaigns/${id}/approve`);
  assert.equal((await ED('POST', `/api/campaigns/${id}/send-now`)).j.status, 'sending');
  await waitStatus(id, 'sent');
  // approval not required: send directly
  const c2 = await ED('POST', '/api/campaigns', { name: 'NoAppr', subject: 'S', list_id: lid, template_id: tplId });
  assert.equal((await ED('POST', `/api/campaigns/${c2.j.id}/send-now`)).j.status, 'sending');
  await waitStatus(c2.j.id, 'sent');
});

test('schedule: past rejected, fires on time, cancel a scheduled campaign', async () => {
  const lid = await mkList('sch', 5, 'sch');
  const c = await mkCamp({ list_id: lid, name: 'Sched' });
  assert.equal((await A('POST', `/api/campaigns/${c.id}/schedule`, { at: 'garbage' })).s, 400);
  assert.equal((await A('POST', `/api/campaigns/${c.id}/schedule`, { at: '2020-01-01 00:00:00' })).s, 400);
  const at = new Date(Date.now() + 4000);
  const s = (await A('POST', `/api/campaigns/${c.id}/schedule`, { at: at.toISOString() })).j; assert.equal(s.status, 'scheduled');
  assert.equal(s.scheduled_at, at.toISOString().slice(0, 19).replace('T', ' '));
  await sleep(1500);
  assert.equal((await A('GET', `/api/campaigns/${c.id}`)).j.status, 'scheduled', 'not before its time');
  assert.equal((await msgs(c.id)).length, 0);
  const t = Date.now();
  await waitStatus(c.id, ['sending', 'sent'], 15000); const late = Date.now() - at.getTime();
  assert.ok(late < 3000, `fired within ~tick of the schedule (late by ${late}ms)`);
  await waitStatus(c.id, 'sent'); assert.equal((await msgs(c.id)).length, 5); void t;
  // cancel before it fires
  const c2 = await mkCamp({ list_id: lid, name: 'Sched2' });
  await A('POST', `/api/campaigns/${c2.id}/schedule`, { at: new Date(Date.now() + 3000).toISOString() });
  assert.equal((await A('POST', `/api/campaigns/${c2.id}/cancel`)).j.status, 'canceled');
  await sleep(1800);
  assert.equal((await A('GET', `/api/campaigns/${c2.id}`)).j.status, 'canceled'); assert.equal((await msgs(c2.id)).length, 0);
});

test('A/B: three variants (subject, sender name, template), winner by open rate, rollout to the rest', async () => {
  const lid = await mkList('ab', 100, 'ab');
  const c = await mkCamp({ list_id: lid, name: 'AB3', subject: 'Base', ab: { enabled: true, testPercent: 30, metric: 'open', waitMinutes: 0.08 } });
  assert.equal((await A('PUT', `/api/campaigns/${c.id}/variants`, Array.from({ length: 11 }, (_, i) => ({ label: 'V' + i })))).s, 400, 'max 10 variants');
  const vs = (await A('PUT', `/api/campaigns/${c.id}/variants`, [{ label: 'A', subject: 'Subj A' }, { label: 'B', subject: 'Subj B', sender_name: 'Bee' }, { label: 'C', subject: 'Subj C', template_id: tpl2Id }])).j;
  assert.equal(vs.length, 3);
  await A('POST', `/api/campaigns/${c.id}/send-now`);
  await waitFor(async () => (await msgs(c.id)).length >= 30, 10000);
  await sleep(600);
  let ms = await msgs(c.id);
  assert.equal(ms.length, 30, 'only the test group is sent first');
  const per = {}; for (const m of ms) per[m.variant_id] = (per[m.variant_id] || 0) + 1;
  assert.deepEqual(Object.values(per), [10, 10, 10]);
  assert.equal((await A('GET', `/api/campaigns/${c.id}`)).j.status, 'sending');
  // B's test recipients open, A gets one open, C none; also check variant content
  const [vA, vB, vC] = vs.map((v) => v.id);
  let aOpened = false;
  for (const m of ms) {
    const full = await getMsg(m.id);
    if (m.variant_id === vB) { assert.equal(full.from_name, 'Bee'); assert.match(full.subject, /^Subj B/); await fetch(`${base}/t/o/${m.uuid}.gif`); }
    if (m.variant_id === vA) { assert.equal(full.from_name, 'Mailforge'); assert.equal(full.subject, 'Subj A'); if (!aOpened) { await fetch(`${base}/t/o/${m.uuid}.gif`); aOpened = true; } }
    if (m.variant_id === vC) { assert.ok(full.html.includes('Variant template'), 'variant template used'); }
  }
  await waitStatus(c.id, 'sent', 30000);
  ms = await msgs(c.id); assert.equal(ms.length, 100);
  const g = (await A('GET', `/api/campaigns/${c.id}`)).j;
  assert.deepEqual(g.variants.map((v) => [v.label, !!v.is_winner]), [['A', false], ['B', true], ['C', false]]);
  const perV = {}; for (const m of ms) perV[m.variant_id] = (perV[m.variant_id] || 0) + 1;
  assert.deepEqual([perV[vA], perV[vB], perV[vC]], [10, 80, 10], 'winner goes to the remaining 70');
  const rep = (await A('GET', `/api/campaigns/${c.id}/report`)).j;
  assert.equal(rep.winner.label, 'B'); assert.equal(rep.winner.metric, 'open');
  assert.equal(rep.byVariant.length, 3);
  const bv = rep.byVariant.find((v) => v.label === 'B'); assert.equal(bv.opened, 10); assert.equal(rep.byVariant.find((v) => v.label === 'A').opened, 1);
  assert.equal(rep.totals.opened, 11);
  assert.equal(new Set(ms.map((m) => m.to_email)).size, 100, 'nobody gets two copies');
  // enabling A/B with <2 variants is refused at send time
  const bad = await mkCamp({ list_id: lid, name: 'AB bad', ab: { enabled: true } });
  assert.equal((await A('POST', `/api/campaigns/${bad.id}/send-now`)).s, 400);
});

test('A/B: click metric wins over open metric; 2 variants; 10 variants', async () => {
  const lid = await mkList('ab2', 40, 'abx');
  const c = await mkCamp({ list_id: lid, name: 'AB click', ab: { enabled: true, testPercent: 50, metric: 'click', waitMinutes: 0.05 } });
  await A('PUT', `/api/campaigns/${c.id}/variants`, [{ label: 'A', subject: 'one' }, { label: 'B', subject: 'two' }]);
  await A('POST', `/api/campaigns/${c.id}/send-now`);
  await waitFor(async () => (await msgs(c.id)).length >= 20, 10000); await sleep(400);
  const ms = await msgs(c.id); const vs = (await A('GET', `/api/campaigns/${c.id}/variants`)).j;
  for (const m of ms) {
    if (m.variant_id === vs[0].id) await fetch(`${base}/t/o/${m.uuid}.gif`); // A: all open, no click
    else { const full = await getMsg(m.id); await fetch(`${base}/t/c/${m.uuid}/${full.links[0].id}`, { redirect: 'manual' }); } // B: clicks
  }
  await waitStatus(c.id, 'sent', 30000);
  const rep = (await A('GET', `/api/campaigns/${c.id}/report`)).j; assert.equal(rep.winner.label, 'B'); assert.equal(rep.winner.metric, 'click');
  // ten variants, tiny audience: every variant gets at least one test recipient
  const lid2 = await mkList('ab10', 30, 'abt');
  const c10 = await mkCamp({ list_id: lid2, name: 'AB10', ab: { enabled: true, testPercent: 40, metric: 'open', waitMinutes: 0.03 } });
  assert.equal((await A('PUT', `/api/campaigns/${c10.id}/variants`, Array.from({ length: 10 }, (_, i) => ({ label: String.fromCharCode(65 + i), subject: 'S' + i })))).j.length, 10);
  await A('POST', `/api/campaigns/${c10.id}/send-now`);
  await waitStatus(c10.id, 'sent', 30000);
  const rep10 = (await A('GET', `/api/campaigns/${c10.id}/report`)).j; assert.equal(rep10.byVariant.length, 10);
  assert.equal(rep10.totals.recipients, 30); assert.ok(rep10.byVariant.every((v) => v.recipients >= 1));
});

test('cancel mid-send stops sending, resume sends only the rest', async () => {
  const lid = await mkList("cancel", 300, "cn");
  const c = await mkCamp({ list_id: lid, name: 'Cancel' });
  await A('POST', `/api/campaigns/${c.id}/send-now`);
  await waitFor(async () => (await msgs(c.id)).length >= 60, 10000, 20);
  assert.equal((await A('DELETE', `/api/campaigns/${c.id}`)).s, 409, 'cannot delete while sending');
  assert.equal((await A('POST', `/api/campaigns/${c.id}/cancel`)).j.status, 'canceled');
  await sleep(1500);
  const n1 = (await msgs(c.id)).length; assert.ok(n1 < 300, `stopped early (${n1})`);
  await sleep(800); assert.equal((await msgs(c.id)).length, n1, 'nothing more is sent after cancel');
  assert.equal((await A('POST', `/api/campaigns/${c.id}/cancel`)).s, 409);
  await A('POST', `/api/campaigns/${c.id}/send-now`);
  await waitStatus(c.id, 'sent', 60000);
  const all = await msgs(c.id); const to = all.map((m) => m.to_email);
  assert.equal(new Set(to).size, 300); assert.equal(to.length, 300, 'no duplicates after resume');
  assert.ok(all.every((m) => m.status !== 'failed'));
});

test('large audience: 3000 contacts, server stays responsive, nothing duplicated', async () => {
  const lid = await mkList('big', 3000, 'big');
  for (let i = 0; i < 20; i++) await A('POST', '/api/suppressions', { email: `big${i}@ex.com` });
  const c = await mkCamp({ list_id: lid, name: 'Big' });
  const t0 = Date.now();
  assert.equal((await A('GET', `/api/campaigns/${c.id}/audience-count`)).j.count, 2980);
  assert.ok(Date.now() - t0 < 2000, 'audience count is fast');
  await A('POST', `/api/campaigns/${c.id}/send-now`);
  let worst = 0, enqueued = 0; const t1 = Date.now();
  while (Date.now() - t1 < 60000) {  // enqueue phase
    const t = Date.now(); const g = (await A('GET', `/api/campaigns/${c.id}`)).j; worst = Math.max(worst, Date.now() - t);
    enqueued = g.counts.recipients; if (enqueued >= 2980 || g.status === 'sent') break; await sleep(150);
  }
  assert.equal(enqueued, 2980, 'every audience member is enqueued');
  assert.ok(worst < 1500, `API stayed responsive while sending (worst ${worst}ms)`);
  const rep = (await A('GET', `/api/campaigns/${c.id}/report`)).j; assert.equal(rep.totals.recipients, 2980);
  const to = new Set(); for (let p = 1; p <= 7; p++) for (const m of (await A('GET', `/api/messages?campaign=${c.id}&limit=500&page=${p}`)).j.items) to.add(m.to_email);
  assert.equal(to.size, 2980, 'nobody duplicated, suppressed contacts excluded');
  for (let i = 0; i < 20; i++) assert.ok(!to.has(`big${i}@ex.com`));
  await A('POST', `/api/campaigns/${c.id}/cancel`); // do not wait for the (rate limited) delivery queue to drain
});

test('landing pages and comments', async () => {
  const design = { version: 1, settings: {}, blocks: [{ id: '1', type: 'text', props: { html: '<h1>Welcome {{var:who:"world"}}</h1>' } }] };
  const p = await A('POST', '/api/pages', { name: 'LP', slug: 'lp-qa', design }); assert.equal(p.s, 201);
  assert.equal((await fetch(`${base}/p/lp-qa`)).status, 404, 'unpublished page is not public');
  assert.equal((await A('POST', `/api/pages/${p.j.id}/publish`)).j.published, true);
  const pub = await fetch(`${base}/p/lp-qa`); assert.equal(pub.status, 200); assert.ok((await pub.text()).includes('Welcome world'));
  assert.equal((await A('POST', '/api/pages', { name: 'LP2', slug: 'lp-qa', design })).s, 409);
  await A('POST', `/api/pages/${p.j.id}/unpublish`); assert.equal((await fetch(`${base}/p/lp-qa`)).status, 404);
  assert.equal((await A('DELETE', `/api/pages/${p.j.id}`)).s, 200);
  const lid = await mkList('cm', 1, 'cm'); const c = await mkCamp({ list_id: lid });
  const cm = await A('POST', '/api/comments', { target_type: 'campaign', target_id: c.id, body: 'looks good' }); assert.equal(cm.s, 201);
  assert.equal((await A('GET', `/api/comments?target_type=campaign&target_id=${c.id}`)).j.total, 1);
  assert.equal((await A('PATCH', `/api/comments/${cm.j.id}`, { resolved: true })).j.resolved, true);
  assert.equal((await A('POST', '/api/comments', { target_type: 'campaign', target_id: 999999, body: 'x' })).s, 404);
  assert.equal((await A('DELETE', `/api/comments/${cm.j.id}`)).s, 200);
});

test('resume after server restart mid-send (no duplicates)', async () => {
  const lid = await mkList("restart", 300, "rs");
  const c = await mkCamp({ list_id: lid, name: 'Restart' });
  await A('POST', `/api/campaigns/${c.id}/send-now`);
  await waitFor(async () => { const n = (await A('GET', `/api/campaigns/${c.id}`)).j.counts.recipients; return n >= 50 && n < 300; }, 10000, 30);
  await stop();
  await boot({ MF_CAMPAIGN_CHUNK: '50' });
  await login('admin', 'admin@x.io'); await login('editor', 'ed@x.io'); await login('viewer', 'vw@x.io'); await login('adm2', 'ad@x.io');
  const g = await waitStatus(c.id, 'sent', 60000);
  assert.equal(g.counts.recipients, 300);
  const to = (await msgs(c.id)).map((m) => m.to_email);
  assert.equal(to.length, 300); assert.equal(new Set(to).size, 300, 'no duplicates after restart');
  assert.equal(g.counts.queued, 0);
});
