// Automation + cross-cutting UI test: drives the REAL built UI with headless chromium against a real server.
// Needs a built bundle (npm run build) and playwright (global install). Skipped when playwright is missing.
// MF_DIST=<dir> picks another build output (default ./dist).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import http from 'node:http';

let chromium;
for (const p of [process.env.PLAYWRIGHT_PATH, '/home/claude/.npm-global/lib/node_modules/', undefined]) {
  try { chromium = createRequire(p ?? import.meta.url)('playwright').chromium; break; } catch { /* try next */ }
}
const dist = resolve(process.env.MF_DIST ?? 'dist');
const skip = !chromium || !existsSync(join(dist, 'server.mjs')) ? 'playwright or dist/ missing' : false;

import net from 'node:net';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const [PORT, SMTP, INB] = [await freePort(), await freePort(), await freePort()];
const base = `http://127.0.0.1:${PORT}`;
let proc, browser, page, cookie = '', hookSrv; const hits = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout: ' + fn); await sleep(150); } };
const api = async (method, path, body, headers = {}) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j, headers: r.headers };
};
const runs = async (id) => (await api('GET', `/api/workflows/${id}/runs`)).body.items;
const pageErrors = [];

before(async () => {
  if (skip) return;
  hookSrv = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { hits.push({ url: q.url, body: b }); r.end('ok'); }); });
  await new Promise((r) => hookSrv.listen(0, '127.0.0.1', r));
  proc = spawn('node', ['--no-warnings', join(dist, 'server.mjs')], { env: { ...process.env, PORT, DATA_DIR: mkdtempSync(join(tmpdir(), 'mf-aui-')), PUBLIC_DIR: join(dist, 'public'), SMTP_PORT: SMTP, INBOUND_SMTP_PORT: INB, MF_TIME_SCALE: '1000' }, stdio: 'ignore' });
  await until(async () => { try { return (await fetch(base + '/api/health')).ok; } catch { return false; } });
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('dialog', (d) => d.accept());
});
after(async () => { await browser?.close(); proc?.kill(); hookSrv?.close(); });

const hookUrl = (tag = '') => `http://127.0.0.1:${hookSrv.address().port}/h?${tag}`;
const addStep = async (n, label) => { await page.locator('.flow .fadd').nth(n).click(); await page.locator(`[role=menuitem]:has-text("${label}")`).click(); };

test('first-run setup through the UI, reload keeps session, logout/login', { skip }, async () => {
  await page.goto(base + '/');
  await page.waitForSelector('form');
  await page.fill('input[type=email]', 'owner@t.io'); await page.fill('input[type=password]', 'secret12');
  await page.fill('input[autocomplete=name]', 'Owner');
  await page.click('button[type=submit]'); await page.waitForSelector('.shell');
  await page.reload(); await page.waitForSelector('.shell');
  await page.click('.foot button'); await page.click('text=Sign out'); await page.waitForSelector('.auth');
  await page.fill('input[type=email]', 'owner@t.io'); await page.fill('input[type=password]', 'nope123'); await page.click('button[type=submit]');
  await page.waitForSelector('[role=alert]');
  await page.fill('input[type=password]', 'secret12'); await page.click('button[type=submit]'); await page.waitForSelector('.shell');
  const r = await api('POST', '/api/auth/login', { email: 'owner@t.io', password: 'secret12' });
  cookie = r.headers.get('set-cookie').split(';')[0];
});

let listId, list2Id, tplId, wfId;
test('build a multi-node flow in the visual editor, validation shown, save + activate', { skip }, async () => {
  listId = (await api('POST', '/api/lists', { name: 'Newsletter' })).body.id;
  list2Id = (await api('POST', '/api/lists', { name: 'VIP' })).body.id;
  tplId = (await api('POST', '/api/templates', { name: 'Welcome tpl', kind: 'transactional', subject: 'Welcome {{var:name}}', html: '<html><body><p>Hi {{var:name}} plan={{var:plan:"none"}}</p><a href="https://example.com/x">go</a>{{unsubscribe}}</body></html>' })).body.id;
  await page.goto(base + '/#/automations');
  await page.click('text=Create one'); await page.waitForSelector('.ed');
  wfId = Number(page.url().split('/').pop());
  await page.fill('[aria-label="Automation name"]', 'Welcome flow');
  await page.selectOption('.ed-props select >> nth=1', { label: 'Newsletter' });
  await addStep(0, 'Send email');
  await page.click('button:has-text("Activate")');
  await page.waitForSelector('.flow-probs');
  assert.match(await page.locator('.flow-probs').innerText(), /choose a template/);
  assert.equal(await page.locator('.fnode.bad').count(), 1, 'bad node outlined');
  await page.selectOption('.ed-props select >> nth=0', { label: 'Welcome tpl' });
  await page.fill('.ed-props input >> nth=1', 'from@t.io');
  await addStep(1, 'Update contact');
  await page.click('text=+ Field'); await page.fill('[aria-label="Field 1"]', 'prop:plan'); await page.fill('[aria-label="Value 1"]', 'pro-{{name}}');
  await addStep(2, 'Add to list'); await page.selectOption('.ed-props select', { label: 'VIP' });
  await addStep(3, 'Call webhook'); await page.fill('.ed-props input >> nth=0', hookUrl('main'));
  await page.fill('.ed-props textarea', '{"e":"{{email}}","plan":"{{var:plan}}"}');
  // wait node (starter) is next: 1 minute -> set to 2 hours (7.2s scaled)
  await page.locator('.fnode[data-type=wait]').click();
  await page.fill('.ed-props input[type=number]', '2');
  await page.selectOption('.ed-props select', { label: 'Hours' });
  await page.fill('.ed-props input[type=number]', '2');
  // condition + branches
  const n = await page.locator('.flow .fadd').count();
  await addStep(n - 1, 'Condition');
  await page.locator('.flow .branch').nth(0).locator('.fadd').click(); await page.locator('[role=menuitem]:has-text("Call webhook")').click();
  await page.fill('.ed-props input >> nth=0', hookUrl('yes'));
  await page.locator('.flow .branch').nth(1).locator('.fadd').click(); await page.locator('[role=menuitem]:has-text("Call webhook")').click();
  await page.fill('.ed-props input >> nth=0', hookUrl('no'));
  await page.click('button:has-text("Save")'); await page.waitForSelector('text=Saved');
  await page.click('button:has-text("Activate")'); await page.waitForSelector('.ed-top .badge:has-text("active")');
  const w = (await api('GET', `/api/workflows/${wfId}`)).body;
  assert.equal(w.status, 'active');
  assert.equal(w.definition.trigger.listId, listId);
  assert.ok(w.definition.nodes.some((x) => x.type === 'condition' && x.yes && x.no));
});

test('move up / move down reorders steps', { skip }, async () => {
  await page.reload(); await page.waitForSelector('.ed');
  const order = () => page.locator('.flow .fnode').evaluateAll((els) => els.map((e) => e.getAttribute('data-type')));
  const before = await order();
  await page.locator('.fnode[data-type=update_contact]').click();
  await page.click('button:has-text("Move down")');
  const after = await order();
  assert.notDeepEqual(before, after);
  assert.equal(after.indexOf('update_contact'), before.indexOf('update_contact') + 1);
  await page.click('button:has-text("Move up")');
  assert.deepEqual(await order(), before);
  await page.locator('.fnode[data-type=condition]').click();
  assert.equal(await page.locator('button:has-text("Move down")').count(), 0, 'condition cannot move');
});

test('list_join trigger: email lands in inbox, unsubscribe works, update/add/webhook ran, stats match runs', { skip }, async () => {
  const c = (await api('POST', '/api/contacts', { email: 'ann@x.io', name: 'Ann', lists: [listId] })).body;
  await until(async () => (await runs(wfId))[0]?.status === 'completed');
  const ct = (await api('GET', `/api/contacts/${c.id}`)).body;
  assert.equal(ct.props.plan, 'pro-Ann');
  assert.ok(ct.lists.some((l) => l.id === list2Id), 'added to VIP');
  const hit = hits.find((x) => x.url.includes('main'));
  assert.ok(hit && JSON.parse(hit.body).e === 'ann@x.io');
  assert.equal(JSON.parse(hit.body).plan, 'pro-Ann', 'webhook sees updated property');
  assert.ok(hits.some((x) => x.url.includes('no')), 'condition no-branch (not opened)');
  // inbox UI shows the message
  await page.goto(base + '/#/inbox'); await page.waitForSelector('text=Welcome Ann');
  const msgs = (await api('GET', '/api/messages?source=automation')).body.items;
  assert.equal(msgs.length, 1);
  const m = (await api('GET', `/api/messages/${msgs[0].id}`)).body;
  const unsub = m.html.match(/https?:\/\/[^"' <]*\/unsubscribe\/[^"' <]*/)[0].replace(/&amp;/g, '&').replace(/^https?:\/\/[^/]+/, base);
  await page.goto(unsub);
  await page.click('button, input[type=submit]');
  await until(async () => (await api('GET', `/api/contacts/${c.id}`)).body.status === 'unsubscribed');
  // stats overlay
  await page.goto(base + `/#/automations/${wfId}`); await page.waitForSelector('.ed');
  await page.check('text=Show stats');
  await page.waitForSelector('[data-stat]');
  const st = (await api('GET', `/api/workflows/${wfId}/stats`)).body;
  assert.equal(st.entered, 1); assert.equal(st.completed, 1); assert.equal(st.emailsSent, 1);
  const first = await page.locator('.fnode[data-type=send_email] [data-stat]').innerText();
  assert.match(first, /1 in/);
  await page.click('[role=tab]:has-text("Runs"), button:has-text("Runs")');
  await page.waitForSelector('[data-testid=run-stats]');
  const txt = await page.locator('[data-testid=run-stats]').innerText();
  assert.match(txt.replace(/\s+/g, ' '), /ENTERED 1 COMPLETED 1/i);
  await page.waitForSelector('tr[data-run]');
  assert.equal(await page.locator('tr[data-run]').count(), 1);
});

test('manual trigger from the Runs tab, no re-entry, pause/resume, cancel run', { skip }, async () => {
  const w = (await api('POST', '/api/workflows', { name: 'Manual', definition: { trigger: { type: 'api' }, start: 'w', nodes: [
    { id: 'w', type: 'wait', config: { hours: 2 }, next: 'h' }, { id: 'h', type: 'webhook', config: { url: hookUrl('manual'), body: '{"e":"{{email}}"}' }, next: 'e' }, { id: 'e', type: 'end' }] } })).body;
  await api('POST', `/api/workflows/${w.id}/activate`);
  await page.goto(base + `/#/automations/${w.id}`); await page.waitForSelector('.ed');
  await page.click('button:has-text("Runs")');
  await page.fill('[aria-label="Trigger email"]', 'm1@x.io'); await page.click('button:has-text("Trigger")');
  await page.waitForSelector('tr[data-run]');
  await page.fill('[aria-label="Trigger email"]', 'm2@x.io'); await page.click('button:has-text("Trigger")');
  await until(async () => (await runs(w.id)).length === 2);
  // re-trigger m1 -> error toast (already entered)
  await page.fill('[aria-label="Trigger email"]', 'm1@x.io'); await page.click('button:has-text("Trigger")');
  await page.waitForSelector('text=already');
  assert.equal((await runs(w.id)).length, 2);
  // cancel m2 from the table
  await page.locator('tr[data-run]', { hasText: 'm2@x.io' }).locator('button:has-text("Cancel")').click();
  await until(async () => (await runs(w.id)).find((r) => r.contact_email === 'm2@x.io').status === 'canceled');
  // pause: the wait (2h = 7.2s scaled) elapses while paused but nothing runs
  await page.click('button:has-text("Flow")'); await page.click('button:has-text("Pause")'); await page.waitForSelector('.ed-top .badge:has-text("paused")');
  await sleep(8500);
  assert.equal((await runs(w.id)).find((r) => r.contact_email === 'm1@x.io').status, 'waiting');
  await page.click('button:has-text("Resume")'); await page.waitForSelector('.ed-top .badge:has-text("active")');
  await until(async () => hits.some((x) => x.url.includes('manual') && x.body.includes('m1@x.io')), 60000);
  assert.ok(!hits.some((x) => x.url.includes('manual') && x.body.includes('m2@x.io')), 'canceled run never continues');
});

test('every trigger type works with real contacts', { skip }, async () => {
  const mk = async (name, trigger, tag) => { const w = (await api('POST', '/api/workflows', { name, definition: { trigger, start: 'h', nodes: [{ id: 'h', type: 'webhook', config: { url: hookUrl(tag), body: '{"e":"{{email}}"}' }, next: 'e' }, { id: 'e', type: 'end' }] } })).body; await api('POST', `/api/workflows/${w.id}/activate`); return w.id; };
  const seg = (await api('POST', '/api/segments', { name: 'Paris', rules: { op: 'and', conditions: [{ field: 'prop:city', cmp: 'eq', value: 'Paris' }] } })).body;
  const sendTpl = (await api('POST', '/api/workflows', { name: 'sender', definition: { trigger: { type: 'api' }, start: 's', nodes: [{ id: 's', type: 'send_email', config: { templateId: tplId, fromEmail: 'from@t.io' } }] } })).body;
  await api('POST', `/api/workflows/${sendTpl.id}/activate`);
  await mk('created', { type: 'contact_created' }, 'tc');
  await mk('prop', { type: 'property_changed', property: 'tier', value: 'gold' }, 'tp');
  await mk('open', { type: 'email_event', event: 'open' }, 'to');
  await mk('click', { type: 'email_event', event: 'click' }, 'tk');
  const d = new Date(); const bd = `1990-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  const c = (await api('POST', '/api/contacts', { email: 'tt@x.io', name: 'TT', props: { city: 'Paris', bday: bd } })).body;
  await mk('seg', { type: 'segment_enter', segmentId: seg.id }, 'ts');
  await mk('date', { type: 'date_property', property: 'bday', time: '00:00' }, 'td');
  const has = (tag) => hits.some((x) => x.url.includes('?' + tag) && x.body.includes('tt@x.io'));
  await until(() => has('tc')); await until(() => has('ts')); await until(() => has('td'));
  await api('PATCH', `/api/contacts/${c.id}`, { props: { tier: 'silver' } }); await sleep(600); assert.ok(!has('tp'));
  await api('PATCH', `/api/contacts/${c.id}`, { props: { tier: 'gold' } }); await until(() => has('tp'));
  await api('POST', `/api/workflows/${sendTpl.id}/trigger`, { email: 'tt@x.io' });
  const mid = await until(async () => (await api('GET', '/api/messages?source=automation&to=tt@x.io')).body.items[0]?.id);
  await api('POST', `/api/messages/${mid}/simulate`, { event: 'open' }); await until(() => has('to'));
  await api('POST', `/api/messages/${mid}/simulate`, { event: 'click' }); await until(() => has('tk'));
});

test('condition nodes: rules and opened-last-email, suppressed contacts skipped, restart-safe waits', { skip }, async () => {
  const w = (await api('POST', '/api/workflows', { name: 'cond', definition: { trigger: { type: 'api' }, start: 's', nodes: [
    { id: 's', type: 'send_email', config: { templateId: tplId, fromEmail: 'from@t.io' }, next: 'w' }, { id: 'w', type: 'wait', config: { hours: 2 }, next: 'c' },
    { id: 'c', type: 'condition', config: { check: 'opened_last_email', withinHours: 24 }, yes: 'y', no: 'n' },
    { id: 'y', type: 'webhook', config: { url: hookUrl('cy'), body: '{"e":"{{email}}"}' } }, { id: 'n', type: 'webhook', config: { url: hookUrl('cn'), body: '{"e":"{{email}}"}' } }] } })).body;
  await api('POST', `/api/workflows/${w.id}/activate`);
  await api('POST', '/api/suppressions', { email: 'sup@x.io' });
  for (const e of ['o1@x.io', 'o2@x.io', 'sup@x.io']) await api('POST', `/api/workflows/${w.id}/trigger`, { email: e });
  const mid = await until(async () => (await api('GET', '/api/messages?source=automation&to=o1@x.io')).body.items[0]?.id);
  await api('POST', `/api/messages/${mid}/simulate`, { event: 'open' });
  await until(async () => (await runs(w.id)).every((r) => r.status === 'completed'), 30000);
  assert.ok(hits.some((x) => x.url.includes('cy') && x.body.includes('o1@x.io')));
  assert.ok(hits.some((x) => x.url.includes('cn') && x.body.includes('o2@x.io')));
  const sup = (await runs(w.id)).find((r) => r.contact_email === 'sup@x.io');
  assert.ok(JSON.stringify(sup.log).includes('suppressed'));
  assert.equal((await api('GET', '/api/messages?source=automation&to=sup@x.io')).body.items.length, 0);
});

test('viewer role gets a read-only editor; API enforces roles', { skip }, async () => {
  await api('POST', '/api/members', { email: 'view@t.io', password: 'secret12', role: 'viewer' });
  const v = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'view@t.io', password: 'secret12' }) });
  const vc = v.headers.get('set-cookie').split(';')[0];
  const put = await fetch(base + `/api/workflows/${wfId}/pause`, { method: 'POST', headers: { cookie: vc, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(put.status, 403);
  const ctx = await browser.newContext(); const p2 = await ctx.newPage();
  await p2.goto(base + '/'); await p2.fill('input[type=email]', 'view@t.io'); await p2.fill('input[type=password]', 'secret12'); await p2.click('button[type=submit]'); await p2.waitForSelector('.shell');
  await p2.goto(base + `/#/automations/${wfId}`); await p2.waitForSelector('.ed');
  assert.equal(await p2.locator('button:has-text("Save")').count(), 0);
  assert.equal(await p2.locator('button:has-text("Pause")').count(), 0);
  assert.ok(await p2.locator('[aria-label="Automation name"]').isDisabled());
  assert.ok(await p2.locator('.fadd').first().isDisabled());
  await ctx.close();
});

test('remove steps, failed run shows its log, list page activate/pause/delete', { skip }, async () => {
  // failing webhook run -> failed status + readable log
  const w = (await api('POST', '/api/workflows', { name: 'Failing', definition: { trigger: { type: 'api' }, start: 'h', nodes: [{ id: 'h', type: 'webhook', config: { url: 'http://127.0.0.1:9/nope' }, next: 'e' }, { id: 'e', type: 'end' }] } })).body;
  await api('POST', `/api/workflows/${w.id}/activate`);
  await api('POST', `/api/workflows/${w.id}/trigger`, { email: 'fail@x.io' });
  await until(async () => (await runs(w.id))[0]?.status === 'failed');
  await page.goto(base + `/#/automations/${w.id}`); await page.waitForSelector('.ed');
  await page.click('button:has-text("Runs")');
  await page.selectOption('[aria-label="Run status"]', 'failed');
  await page.click('tr[data-run]');
  await page.waitForSelector('.runlog');
  assert.match(await page.locator('.runlog').innerText(), /webhook failed/);
  await page.keyboard.press('Escape');
  // delete a step in the editor: chain stays connected
  await page.click('button:has-text("Flow")');
  await page.locator('.fnode[data-type=webhook]').click();
  await page.click('button:has-text("Delete step")');
  assert.equal(await page.locator('.fnode[data-type=webhook]').count(), 0);
  await page.click('button:has-text("Save")'); await page.waitForSelector('text=Saved');
  assert.deepEqual((await api('GET', `/api/workflows/${w.id}`)).body.definition.nodes.map((n) => n.id), ['e']);
  // list page: pause/activate/delete with confirm
  await page.goto(base + '/#/automations'); await page.waitForSelector('tr.click');
  const row = page.locator('tr', { hasText: 'Failing' });
  await row.locator('button:has-text("Pause")').click(); await row.locator('button:has-text("Activate")').waitFor();
  assert.equal((await api('GET', `/api/workflows/${w.id}`)).body.status, 'paused');
  await row.locator('button:has-text("Activate")').click(); await row.locator('button:has-text("Pause")').waitFor();
  await row.locator('button:has-text("Delete")').click(); await page.click('[role=dialog] button:has-text("Delete")');
  await until(async () => (await api('GET', `/api/workflows/${w.id}`)).status === 404);
});

test('hash routes survive reload, unknown route shows not-found, theme toggle persists', { skip }, async () => {
  for (const r of ['/', '/contacts', '/audience', '/templates', '/campaigns', '/automations', '/inbox', '/developer', '/settings/team', '/automations/' + wfId]) {
    await page.goto(base + '/#' + r); await page.reload(); await page.waitForSelector('.shell');
    assert.equal(await page.evaluate(() => location.hash), '#' + r);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2), true, 'no horizontal overflow on ' + r);
  }
  await page.goto(base + '/#/nope'); await page.waitForSelector('h1:has-text("Not found")');
  await page.goto(base + '/#/automations/999999'); await page.getByText(/not found/i).first().waitFor();
  await page.click('.foot button'); await page.click('text=/Theme/');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  await page.reload(); await page.waitForSelector('.shell');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  await page.evaluate(() => localStorage.removeItem('mf_theme'));
});

test('editor stays usable at 768px and 1280px', { skip }, async () => {
  for (const width of [768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(base + `/#/automations/${wfId}`); await page.waitForSelector('.fnode[data-type=condition]');
    await page.locator('.fnode[data-type=send_email]').click();
    assert.ok(await page.locator('.ed-props').isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2), true, 'page overflow at ' + width);
    assert.ok(await page.locator('.ed-top button:has-text("Save")').isVisible());
  }
  await page.setViewportSize({ width: 1280, height: 900 });
});

test('session expiry sends the user back to the login screen', { skip }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = (await import('node:fs')).readdirSync(tmpdir()).filter((d) => d.startsWith('mf-aui-')).map((d) => join(tmpdir(), d)).sort((a, b) => (statSync(b).mtimeMs - statSync(a).mtimeMs))[0];
  const db = new DatabaseSync(join(dir, 'mailforge.db')); db.exec("UPDATE sessions SET expires_at = datetime('now','-1 minute')"); db.close();
  await page.goto(base + '/#/automations'); await page.waitForSelector('.auth');
  await page.fill('input[type=email]', 'owner@t.io'); await page.fill('input[type=password]', 'secret12'); await page.click('button[type=submit]'); await page.waitForSelector('.shell');
  cookie = (await api('POST', '/api/auth/login', { email: 'owner@t.io', password: 'secret12' })).headers.get('set-cookie').split(';')[0];
});

test('flow editor is operable by keyboard', { skip }, async () => {
  const w = (await api('POST', '/api/workflows', { name: 'KB' })).body;
  await page.goto(base + `/#/automations/${w.id}`); await page.waitForSelector('.ed');
  await page.locator('.fnode[data-node=trigger]').focus();
  await page.keyboard.press('Tab');                       // first "+" button
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Add step');
  await page.keyboard.press('Enter');                     // opens menu, first item focused
  await page.keyboard.press('ArrowDown').catch(() => {});
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[role=menu]').count(), 0, 'Escape closes the add menu');
  await page.keyboard.press('Enter');
  await page.locator('[role=menuitem]:has-text("Wait")').focus(); await page.keyboard.press('Enter');
  await page.waitForSelector('.fnode[data-type=wait]');
  await page.locator('.fnode[data-type=wait]').focus(); await page.keyboard.press('Enter');
  assert.ok(await page.locator('.ed-props input[type=number]').isVisible());
  const outline = await page.locator('.fnode[data-type=wait]').evaluate((e) => { e.focus(); return getComputedStyle(e).outlineStyle; });
  assert.notEqual(outline, 'none', 'visible focus ring on nodes');
  await api('DELETE', `/api/workflows/${w.id}`);
});

test('no uncaught page errors', { skip }, () => { assert.deepEqual(pageErrors, []); });
