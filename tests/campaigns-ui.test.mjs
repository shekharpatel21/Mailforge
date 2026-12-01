// Campaigns UI tests: drives the real built UI with headless Chromium (Playwright) against a real server.
// Skipped when Playwright is not installed. Builds the UI into a temp dir (never touches dist/).
// Run: node --no-warnings --test tests/campaigns-ui.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import net from 'node:net';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PW = process.env.PLAYWRIGHT_DIR || '/home/claude/.npm-global/lib/node_modules/';
let chromium = null;
try { chromium = createRequire(PW)('playwright').chromium; } catch { /* not installed */ }
const skip = !chromium || !existsSync(PW) ? 'playwright not available' : false;

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let proc, dir, out, base, browser; const ck = {};
const api = (who = 'admin') => async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { cookie: ck[who] ?? '', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j };
};
let A;
async function waitFor(fn, ms = 20000, step = 200) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout waiting'); await sleep(step); } }
const waitStatus = (id, st, ms = 40000) => waitFor(async () => { const g = (await A('GET', `/api/campaigns/${id}`)).j; return (Array.isArray(st) ? st.includes(g.status) : g.status === st) ? g : null; }, ms);

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'mf-campui-'));
  out = join(dir, 'out');
  execFileSync('node', ['scripts/build.mjs'], { cwd: root, stdio: 'pipe', env: { ...process.env, OUT_DIR: out } });
  const ports = [await freePort(), await freePort(), await freePort()];
  proc = spawn(process.execPath, ['--import', 'tsx', '--no-warnings', 'src/server/server.ts'], { cwd: root, stdio: 'ignore', env: { ...process.env, PORT: String(ports[0]), SMTP_PORT: String(ports[1]), INBOUND_SMTP_PORT: String(ports[2]), DATA_DIR: join(dir, 'data'), PUBLIC_DIR: join(out, 'public'), MF_CAMPAIGN_TICK_MS: '200' } });
  base = `http://127.0.0.1:${ports[0]}`;
  for (let i = 0; i < 120; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* booting */ } await sleep(250); }
  await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@x.io', password: 'password123', name: 'Admin' }) });
  const login = async (who, email) => { const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'password123' }) }); ck[who] = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; '); };
  await login('admin', 'admin@x.io'); A = api('admin');
  for (const [e, r] of [['ed@x.io', 'editor'], ['vw@x.io', 'viewer']]) await A('POST', '/api/members', { email: e, name: e, password: 'password123', role: r });
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  try { await browser?.close(); } catch { /* ignore */ }
  if (proc) { const p = proc; await new Promise((res) => { p.once('exit', res); p.kill('SIGTERM'); setTimeout(res, 4000); }); }
  if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
});

async function session(email, vp = { width: 1360, height: 1000 }) {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: 'America/New_York' });
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/401|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.goto(base + '/'); await page.locator('input[type=password]').waitFor();
  await page.locator('input[type=email], input[name=email]').first().fill(email); await page.locator('input[type=password]').first().fill('password123'); await page.keyboard.press('Enter');
  await page.getByText('Dashboard').first().waitFor();
  return { ctx, page, errors };
}
const noOverflow = async (page, what) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, m: (document.querySelector('main') || document.body).scrollWidth, mc: (document.querySelector('main') || document.body).clientWidth })); assert.ok(o.sw <= o.iw + 1, `${what}: page overflows horizontally (${o.sw} > ${o.iw})`); assert.ok(o.m <= o.mc + 1, `${what}: main content overflows (${o.m} > ${o.mc})`); };
const sel = (page, label) => page.locator('label.f', { hasText: new RegExp('^' + label) }).locator('select');
const statNum = async (page, label) => Number((await page.locator('.stat', { has: page.locator('.l', { hasText: new RegExp('^' + label + '$', 'i') }) }).locator('.v').first().innerText()).replace(/,/g, '').replace('%', ''));
const toLocalInput = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(ms)).replace(' ', 'T');

let listId, tplId, tpl2Id;
const DESIGN = { version: 1, settings: { width: 600, bg: '#f4f4f7', contentBg: '#fff', font: 'Arial', textColor: '#222', linkColor: '#2563eb', preheader: '' }, blocks: [
  { id: 'a', type: 'text', props: { html: '<p>Hello {{var:name:"friend"}}</p>' } },
  { id: 'd', type: 'dynamic', props: { variants: [{ when: 'var:plan == "pro"', blocks: [{ id: 'p', type: 'text', props: { html: '<p>PRO-SECTION</p>' } }] }], fallback: [{ id: 'f', type: 'text', props: { html: '<p>FREE-SECTION</p>' } }] } },
  { id: 'b', type: 'button', props: { text: 'Go', href: 'https://example.com/go' } },
  { id: 'ft', type: 'footer', props: { text: 'Bye' } }] };

test('seed data', { skip }, async () => {
  const l = (await A('POST', '/api/lists', { name: 'Subscribers' })).j; listId = l.id;
  const rows = Array.from({ length: 40 }, (_, i) => ({ email: `u${i}@ex.com`, name: i % 5 === 0 ? '' : `User ${i}`, plan: i % 2 ? 'pro' : 'free' }));
  assert.equal((await A('POST', '/api/contacts/import', { rows, listId })).j.created, 40);
  for (let i = 0; i < 4; i++) await A('POST', '/api/suppressions', { email: `u${i}@ex.com` });
  tplId = (await A('POST', '/api/templates', { name: 'Promo', kind: 'marketing', subject: 'Promo', design: DESIGN })).j.id;
  tpl2Id = (await A('POST', '/api/templates', { name: 'Plain', kind: 'marketing', subject: 'Plain', html: '<html><body><p>Plain variant {{name}}</p><a href="https://example.com/plain">x</a></body></html>' })).j.id;
  await A('POST', '/api/senders', { email: 'news@brand.io', name: 'Brand' });
});

test('empty state, wizard, personalisation, schedule 1 minute ahead fires, send now with confirmation, report matches inbox', { skip, timeout: 240000 }, async () => {
  const { ctx, page, errors } = await session('admin@x.io');
  try {
    await page.goto(base + '/#/campaigns');
    await page.getByText('No campaigns yet').waitFor();
    await noOverflow(page, 'campaign list (empty)');
    await page.getByRole('button', { name: 'Create your first campaign' }).click();
    // ---- details
    await page.getByLabel('Campaign name (internal)').fill('Autumn promo');
    await page.getByLabel('Subject line').fill('Hey {{var:name:"friend"}}, {{var:plan}} deals');
    await page.getByLabel('Preheader').fill('For {{var:plan}} plans');
    await sel(page, 'Sender').selectOption({ index: 1 });
    await page.getByRole('button', { name: /Save & continue/ }).click();
    await page.getByText('recipients.', { exact: false }).first().waitFor();
    assert.match(page.url(), /#\/campaigns\/\d+\/edit/, 'URL switches to the saved draft');
    const cid = Number(page.url().match(/campaigns\/(\d+)/)[1]);
    // ---- audience: selecting a list saves + recounts automatically (4 suppressed excluded)
    await sel(page, 'List').selectOption({ label: 'Subscribers (40)' });
    await page.getByText('36', { exact: true }).first().waitFor({ timeout: 8000 });
    assert.equal((await A('GET', `/api/campaigns/${cid}/audience-count`)).j.count, 36);
    assert.equal((await A('GET', `/api/campaigns/${cid}`)).j.list_id, listId, 'list autosaved');
    await noOverflow(page, 'audience step');
    await page.getByRole('button', { name: /Save & continue/ }).click();
    // ---- content
    await page.getByText('Pick the template').waitFor();
    await page.locator('.sheet-card', { hasText: 'Promo' }).click();
    await page.getByRole('button', { name: 'Preview' }).click();
    const frame = page.frameLocator('iframe[title="Template preview"]');
    await frame.getByText('Hello Ada').waitFor();
    await page.getByRole('button', { name: 'Close' }).last().click();
    await page.getByRole('button', { name: /Save & continue/ }).click();
    // ---- A/B off by default; go to review
    await page.getByText('Off: everyone receives').waitFor();
    await page.getByRole('button', { name: /Save & continue/ }).click();
    await page.getByText('Before you can send').count(); // present only when something is missing
    assert.equal(await page.getByText('Before you can send').count(), 0, 'no blocking issues');
    await noOverflow(page, 'review step');
    // ---- test send
    await page.getByLabel('Test recipient').fill('qa@example.com');
    await page.getByRole('button', { name: 'Send test' }).click();
    const tm = await waitFor(async () => (await A('GET', '/api/messages?to=qa@example.com')).j.items[0]);
    assert.match(tm.subject, /^\[TEST\] Hey Test Recipient, +deals/);
    // ---- schedule one minute ahead (in the browser's local zone, America/New_York)
    const when = Date.now() + 65000;
    await page.getByLabel('Schedule time').fill(toLocalInput(when));
    await page.getByRole('button', { name: 'Schedule', exact: true }).click();
    await page.getByText('Scheduled to send at').waitFor();
    const sc = (await A('GET', `/api/campaigns/${cid}`)).j; assert.equal(sc.status, 'scheduled');
    const schedMs = Date.parse(sc.scheduled_at.replace(' ', 'T') + 'Z');
    assert.ok(Math.abs(schedMs - when) < 61000, `scheduled_at is the picked local time converted to UTC (${sc.scheduled_at})`);
    // ---- meanwhile: list page shows it as scheduled; second campaign sent right now with the confirm dialog
    await page.goto(base + '/#/campaigns');
    await page.getByText(/^Scheduled \d{4}-\d{2}-\d{2} \d{2}:\d{2}/).waitFor();
    const c2 = (await A('POST', '/api/campaigns', { name: 'Now campaign', subject: 'Now {{var:name:"pal"}}', preheader: 'pre', list_id: listId, template_id: tplId })).j;
    await page.goto(base + `/#/campaigns/${c2.id}/edit`);
    await page.getByRole('button', { name: '5. Review & send' }).click();
    await page.getByRole('button', { name: 'Send now' }).click();
    await page.getByRole('dialog', { name: 'Send campaign now' }).getByText('36 recipients').waitFor();
    await page.getByRole('button', { name: 'Send now' }).last().click();
    await page.waitForURL(new RegExp(`#/campaigns/${c2.id}$`));
    await waitStatus(c2.id, 'sent');
    await page.getByText('sent', { exact: true }).first().waitFor();
    // report numbers on screen == API == inbox
    const ms = (await A('GET', `/api/messages?campaign=${c2.id}&limit=100`)).j;
    assert.equal(ms.total, 36);
    assert.equal(await statNum(page, 'Recipients'), 36); assert.equal(await statNum(page, 'Delivered'), 36);
    // personalisation + dynamic sections + tracking + unsubscribe in the actual mail
    for (const m of ms.items.slice(0, 12)) {
      const f = (await A('GET', `/api/messages/${m.id}`)).j; const i = Number(m.to_email.match(/u(\d+)@/)[1]);
      assert.equal(f.subject, `Now ${i % 5 === 0 ? 'pal' : `User ${i}`}`);
      assert.equal(f.html.includes('PRO-SECTION'), i % 2 === 1); assert.equal(f.html.includes('FREE-SECTION'), i % 2 === 0);
      assert.match(f.html, /\/t\/o\/.+\.gif/); assert.match(f.html, /\/t\/c\//); assert.match(f.html, /\/unsubscribe\//);
    }
    // opens/clicks happen -> numbers on the report page follow
    const sorted = ms.items.sort((a, b) => a.id - b.id);
    for (let i = 0; i < 9; i++) { await fetch(`${base}/t/o/${sorted[i].uuid}.gif`); if (i < 2) await fetch(`${base}/t/o/${sorted[i].uuid}.gif`); }
    for (let i = 0; i < 4; i++) { const f = (await A('GET', `/api/messages/${sorted[i].id}`)).j; await fetch(`${base}/t/c/${sorted[i].uuid}/${f.links.find((l) => l.url.endsWith('/go')).id}`, { redirect: 'manual' }); }
    await page.getByRole('button', { name: 'Refresh' }).click();
    await waitFor(async () => (await statNum(page, 'Opened')) === 9, 8000);
    assert.equal(await statNum(page, 'Clicked'), 4);
    assert.equal(await statNum(page, 'Open rate'), 25); assert.equal(await statNum(page, 'Click rate'), 11.1);
    await page.getByText('11 total opens').waitFor();
    assert.ok(await page.getByText('https://example.com/go').first().isVisible(), 'link row visible');
    await noOverflow(page, 'report');
    await page.screenshot({ path: join(dir, 'report.png'), fullPage: true });
    // ---- the scheduled campaign fires on time and sends to the right people
    const done = await waitStatus(cid, ['sending', 'sent'], 90000);
    assert.ok(Date.now() - schedMs < 6000 + 1000, 'fired within a few seconds of the scheduled minute');
    void done;
    await waitStatus(cid, 'sent');
    const sm = (await A('GET', `/api/messages?campaign=${cid}&limit=100`)).j; assert.equal(sm.total, 36);
    const one = (await A('GET', `/api/messages/${sm.items[0].id}`)).j;
    assert.equal(one.from_email, 'news@brand.io'); assert.match(one.html, /For (pro|free) plans/);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('A/B wizard with 3 variants, cancel mid-test from the report, resume, duplicate and delete from the list', { skip, timeout: 120000 }, async () => {
  const { ctx, page, errors } = await session('admin@x.io');
  try {
    await page.goto(base + '/#/campaigns/new');
    await page.getByLabel('Campaign name (internal)').fill('Subject test');
    await page.getByLabel('Subject line').fill('Base subject');
    await page.getByRole('button', { name: /Save & continue/ }).click();
    await sel(page, 'List').selectOption({ label: 'Subscribers (40)' });
    await page.getByText('36', { exact: true }).first().waitFor({ timeout: 8000 });
    await page.getByRole('button', { name: /Save & continue/ }).click();
    await page.locator('.sheet-card', { hasText: 'Promo' }).click();
    await page.getByRole('button', { name: /Save & continue/ }).click();
    // ---- A/B: review blocked until 2 variants exist
    await page.getByLabel(/Enable A\/B/).check();
    assert.equal(await page.getByText(/^Variant /).count(), 2, 'two variants are pre-created');
    await page.getByRole('button', { name: '+ Add variant (2/10)' }).click();
    assert.equal(await page.getByText(/^Variant /).count(), 3);
    const cards = page.locator('.card.card-b', { hasText: /^Variant/ });
    const sub = (i) => cards.nth(i).locator('label.f', { hasText: /^Subject/ }).locator('input');
    await sub(0).fill('Subject A'); await sub(1).fill('Subject B'); await sub(2).fill('Subject C');
    await cards.nth(1).locator('label.f', { hasText: /^Sender name/ }).locator('input').fill('Bee Sender');
    await cards.nth(2).locator('label.f', { hasText: /^Template/ }).locator('select').selectOption({ label: 'Plain' });
    await page.getByLabel(/Test group size/).fill('30');
    await page.getByLabel(/Wait before picking winner/).fill('600');
    await page.getByText('11 of 36 contacts get the test').waitFor();
    await page.getByRole('button', { name: /Save & continue/ }).click();
    await page.getByText('3 variants, 30% test group, winner by open rate after 600 min').waitFor();
    const cid = Number(page.url().match(/campaigns\/(\d+)/)[1]);
    const g0 = (await A('GET', `/api/campaigns/${cid}`)).j;
    assert.deepEqual(g0.variants.map((v) => [v.label, v.subject, v.sender_name, v.template_id]), [['A', 'Subject A', null, null], ['B', 'Subject B', 'Bee Sender', null], ['C', 'Subject C', null, tpl2Id]]);
    assert.equal(g0.ab.waitMinutes, 600);
    await page.getByRole('button', { name: 'Send now' }).click();
    await page.getByRole('button', { name: 'Send now' }).last().click();
    await page.waitForURL(new RegExp(`#/campaigns/${cid}$`));
    // test group goes out (11 = 30% of 36 rounded up), then the campaign waits for the winner
    await waitFor(async () => (await A('GET', `/api/campaigns/${cid}`)).j.counts.recipients === 11, 15000);
    await page.getByText('Waiting for test results').waitFor();
    assert.equal(await page.locator('table.t tbody tr').count() >= 3, true);
    const ms = (await A('GET', `/api/messages?campaign=${cid}&limit=100`)).j.items;
    const by = {}; for (const m of ms) { const f = (await A('GET', `/api/messages/${m.id}`)).j; (by[f.subject] ??= []).push(f); }
    assert.deepEqual(Object.keys(by).sort(), ['Subject A', 'Subject B', 'Subject C']);
    assert.ok(by['Subject B'].every((f) => f.from_name === 'Bee Sender')); assert.ok(by['Subject C'].every((f) => f.html.includes('Plain variant')));
    // ---- cancel mid-send from the report page
    await page.getByRole('button', { name: 'Cancel sending' }).click();
    await page.getByRole('button', { name: 'Cancel campaign' }).click();
    await page.getByRole('button', { name: 'Resume sending' }).waitFor();
    assert.equal((await A('GET', `/api/campaigns/${cid}`)).j.status, 'canceled');
    await sleep(800); assert.equal((await A('GET', `/api/campaigns/${cid}`)).j.counts.recipients, 11, 'nothing else goes out after cancel');
    await page.getByText('Sending was canceled').waitFor();
    // ---- duplicate from the report page -> opens the copy in the wizard
    await page.getByRole('button', { name: 'Duplicate' }).click();
    await page.getByText('Copy of Subject test').waitFor();
    const copyId = Number(page.url().match(/campaigns\/(\d+)\/edit/)[1]);
    const cp = (await A('GET', `/api/campaigns/${copyId}`)).j; assert.equal(cp.status, 'draft'); assert.equal(cp.variants.length, 3);
    // ---- list: delete the copy
    await page.goto(base + '/#/campaigns');
    const row = page.locator('tr', { hasText: 'Copy of Subject test' });
    await row.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await row.waitFor({ state: 'detached' });
    assert.equal((await A('GET', `/api/campaigns/${copyId}`)).s, 404);
    await noOverflow(page, 'campaign list');
    // narrower window: no horizontal overflow either
    await page.setViewportSize({ width: 900, height: 900 });
    await noOverflow(page, 'campaign list at 900px');
    await page.goto(base + `/#/campaigns/${cid}`); await page.getByRole('button', { name: 'Resume sending' }).waitFor();
    await noOverflow(page, 'A/B report at 900px');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('approval flow in the UI: editor submits, send is blocked, admin rejects with a reason then approves, roles are respected', { skip, timeout: 90000 }, async () => {
  const ed = await session('ed@x.io'); const ad = await session('admin@x.io'); const vw = await session('vw@x.io');
  try {
    const p = ed.page;
    await p.goto(base + '/#/campaigns/new');
    await p.getByLabel('Campaign name (internal)').fill('Needs approval');
    await p.getByLabel('Subject line').fill('Approve me');
    await p.getByLabel('Require approval before sending').check();
    await p.getByRole('button', { name: /Save & continue/ }).click();
    await sel(p, 'List').selectOption({ label: 'Subscribers (40)' });
    await p.getByText('36', { exact: true }).first().waitFor({ timeout: 8000 });
    await p.getByRole('button', { name: /Save & continue/ }).click();
    await p.locator('.sheet-card', { hasText: 'Promo' }).click();
    await p.getByRole('button', { name: /Save & continue/ }).click();
    await p.getByRole('button', { name: /Save & continue/ }).click();
    const id = Number(p.url().match(/campaigns\/(\d+)/)[1]);
    await p.getByText('Approval required').waitFor();
    assert.equal(await p.getByRole('button', { name: 'Send now' }).isDisabled(), true, 'send blocked until approved');
    assert.equal(await p.getByRole('button', { name: 'Approve' }).count(), 0);
    await p.getByRole('button', { name: 'Submit for approval' }).click();
    await p.getByText('Waiting for an admin to approve.').waitFor();
    assert.equal(await p.getByRole('button', { name: 'Send now' }).isDisabled(), true);
    assert.equal((await A('GET', `/api/campaigns/${id}`)).j.status, 'pending_approval');
    // admin rejects with a reason from the report page
    const a = ad.page; await a.goto(base + `/#/campaigns/${id}`);
    await a.getByRole('button', { name: 'Reject' }).click();
    await a.getByLabel(/Reason/).fill('Please fix the subject');
    await a.getByRole('dialog').getByRole('button', { name: 'Reject' }).click();
    await a.getByText('Please fix the subject').waitFor();
    assert.equal((await A('GET', `/api/campaigns/${id}`)).j.status, 'draft');
    // editor sees the reason, resubmits; admin approves
    await p.reload(); await p.getByRole('button', { name: '5. Review & send' }).click();
    await p.getByText('Please fix the subject').waitFor();
    await p.getByRole('button', { name: 'Submit for approval' }).click(); await p.getByText('Waiting for an admin to approve.').waitFor();
    await a.goto(base + `/#/campaigns/${id}`); await a.reload();
    await a.getByRole('button', { name: 'Approve' }).click();
    await a.getByText('approved', { exact: true }).first().waitFor();
    assert.equal((await A('GET', `/api/campaigns/${id}`)).j.status, 'approved');
    // the editor can now send
    await p.reload(); await p.getByRole('button', { name: '5. Review & send' }).click();
    await p.getByText('Approved', { exact: true }).waitFor();
    assert.equal(await p.getByRole('button', { name: 'Send now' }).isEnabled(), true);
    await p.getByRole('button', { name: 'Send now' }).click(); await p.getByRole('button', { name: 'Send now' }).last().click();
    await waitStatus(id, 'sent');
    // viewer: read-only everywhere
    const v = vw.page; await v.goto(base + '/#/campaigns');
    await v.getByText('Needs approval').waitFor();
    assert.equal(await v.getByRole('button', { name: 'New campaign' }).count(), 0);
    assert.equal(await v.getByRole('button', { name: 'Delete' }).count(), 0);
    await v.goto(base + `/#/campaigns/${id}`); await v.getByText('Recipients').first().waitFor();
    assert.equal(await v.getByRole('button', { name: 'Duplicate' }).count(), 0);
    assert.equal(await v.getByLabel('New comment').count(), 0);
    await v.goto(base + `/#/campaigns/${id}/edit`); await v.getByText('read-only access').waitFor();
    assert.equal(await v.getByLabel('Campaign name (internal)').isDisabled(), true);
    for (const s of [ed, ad, vw]) assert.deepEqual(s.errors, []);
  } finally { for (const s of [ed, ad, vw]) await s.ctx.close(); }
});
