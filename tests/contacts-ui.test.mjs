// Browser test for the contacts + audience UI (needs Playwright; skipped when it is not installed).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { createRequire } from 'node:module';

const PW = ['/home/claude/.npm-global/lib/node_modules/', process.cwd() + '/node_modules/'].find((p) => existsSync(p + 'playwright'));
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
let proc, base, dir, out, browser, ctx, page, cookie = '';
const api = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); try { return JSON.parse(t); } catch { return t; }
};
const go = async (h) => { await page.goto(`${base}/#${h}`); await page.waitForTimeout(500); };

before(async () => {
  if (!PW) return;
  dir = mkdtempSync(join(tmpdir(), 'mf-cui-')); out = mkdtempSync(join(tmpdir(), 'mf-cui-out-'));
  execFileSync('node', ['scripts/build.mjs'], { stdio: 'pipe', env: { ...process.env, OUT_DIR: out } });
  const port = await freePort(); base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, ['--import', 'tsx', '--no-warnings', 'src/server/server.ts'], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, PUBLIC_DIR: join(out, 'public'), SMTP_PORT: String(await freePort()), INBOUND_SMTP_PORT: String(await freePort()) }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
  const r = await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'qa@example.com', password: 'password123' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
  const { chromium } = createRequire(PW)('playwright');
  browser = await chromium.launch(); ctx = await browser.newContext({ viewport: { width: 1360, height: 860 } }); page = await ctx.newPage();
  await page.goto(base); await page.waitForTimeout(500);
  await page.getByLabel('Email').fill('qa@example.com'); await page.getByLabel('Password').first().fill('password123');
  await page.getByRole('button', { name: /sign in|log in|continue|create/i }).first().click(); await page.waitForTimeout(800);
});
after(async () => { await browser?.close(); proc?.kill(); for (const d of [dir, out]) try { rmSync(d, { recursive: true, force: true }); } catch {} });
const t = (name, fn) => test(name, { skip: !PW && 'playwright not installed', timeout: 120000 }, fn);

t('import wizard: BOM + semicolon file, bad row reported, long names clamp', async () => {
  const f = join(dir, 'semi.csv');
  writeFileSync(f, '\uFEFFE-mail;Name;Plan\r\nsemi1@imp.test;Semi One;pro\r\nsemi2@imp.test;"Two; Semi";free\r\nbad-email;Bad;free\r\n' + `long@imp.test;${'Wolfeschlegelsteinhausen '.repeat(12)};x\r\n`);
  await go('/contacts');
  await page.getByRole('button', { name: 'Import CSV' }).click();
  await page.locator('input[type=file]').setInputFiles(f);
  await page.getByRole('button', { name: /Next: map/ }).click();
  assert.ok(await page.getByText('Semi One').count());
  await page.getByRole('button', { name: /Next: preview/ }).click();
  await page.getByRole('button', { name: /^Import 4 rows/ }).click();
  await page.getByText('Skipped').waitFor();
  assert.match(await page.locator('.modal, [role=dialog]').first().innerText(), /row 4: invalid email/);
  await page.getByRole('button', { name: 'Done' }).click();
  assert.equal((await api('GET', '/api/contacts?q=imp.test')).total, 3);
  const h = await page.locator('.cx-name').first().evaluate((e) => e.getBoundingClientRect().height);
  assert.ok(h < 80, 'long names are clamped, not exploding the row: ' + h);
});

t('add contact, duplicate error, 1000+ contacts paginate, keyboard opens drawer', async () => {
  let csv = 'email,name\n'; for (let i = 0; i < 1100; i++) csv += `p${i}@page.test,P ${i}\n`;
  assert.equal((await api('POST', '/api/contacts/import', { csv })).created, 1100);
  await go('/contacts');
  await page.getByRole('button', { name: 'Add contact' }).click();
  await page.getByLabel('Email').fill('added@ui.test'); await page.getByLabel('Name').fill('Added 😀');
  await page.getByRole('button', { name: 'Save' }).click(); await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Add contact' }).click(); await page.getByLabel('Email').fill('added@ui.test'); await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('contact already exists').waitFor(); await page.getByRole('button', { name: 'Cancel' }).click();
  assert.match(await page.locator('text=/Page \\d+ \\/ \\d+/').innerText(), /Page 1 \/ 4\d/);
  await page.getByRole('button', { name: 'Next' }).click(); await page.waitForTimeout(400);
  assert.match(await page.locator('text=/Page \\d+ \\/ \\d+/').innerText(), /Page 2 /);
  await page.getByLabel('Search contacts').fill('added@ui');
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'added@ui.test' }).focus(); await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Save changes' }).waitFor();
});

t('lists: double opt-in add shows pending, confirm mail lands in inbox, link confirms', async () => {
  await go('/audience/lists');
  await page.getByRole('button', { name: 'New list' }).click(); await page.getByLabel('Name').fill('DOI 📬');
  await page.getByLabel(/Double opt-in/).check(); await page.getByRole('button', { name: 'Save' }).click(); await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'DOI 📬' }).click();
  await page.getByLabel('Email to add').fill('doi@ui.test'); await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByText('pending').first().waitFor(); await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  const lists = await api('GET', '/api/lists'); assert.equal(lists.items.find((l) => l.name === 'DOI 📬').counts.pending, 1);
  assert.match(await page.locator('tbody tr', { hasText: 'DOI 📬' }).innerText(), /1/);
  const msgs = await api('GET', '/api/messages?q=doi@ui.test'); assert.equal(msgs.items.length, 1);
  const full = await api('GET', '/api/messages/' + msgs.items[0].id);
  const link = full.text.match(/https?:\/\/\S+\/confirm\/\S+/)[0].replace(/^https?:\/\/[^/]+/, base);
  const p2 = await ctx.newPage(); await p2.goto(link); assert.match(await p2.locator('body').innerText(), /confirmed/i); await p2.close();
  assert.equal((await api('GET', '/api/lists')).items.find((l) => l.name === 'DOI 📬').counts.subscribed, 1);
});

t('segments: live count for nested group + engagement rule; used as campaign audience; unsubscribe from real email', async () => {
  await api('POST', '/api/contact-properties', { name: 'plan', type: 'str' });
  await api('POST', '/api/contacts/import', { csv: 'email,plan\ns1@seg.test,pro\ns2@seg.test,pro\ns3@seg.test,free\n' });
  await go('/audience/segments');
  await page.getByRole('button', { name: 'New segment' }).click();
  await page.getByLabel('Segment name').fill('Seg test');
  await page.getByLabel('Value').first().fill('@seg.test'); await page.waitForTimeout(800);
  assert.equal(await page.getByTestId('seg-count').innerText(), '3');
  await page.getByRole('button', { name: '+ Group' }).click();
  const g = page.locator('.grp .grp');
  await g.getByLabel('Field').selectOption('prop:'); await g.getByLabel('Property name').fill('plan'); await g.getByLabel('Comparison').selectOption('eq'); await g.getByLabel('Value').fill('pro'); await page.waitForTimeout(800);
  assert.equal(await page.getByTestId('seg-count').innerText(), '2');
  await g.getByRole('button', { name: '+ Condition' }).click();
  const c = g.locator('.cond').last(); await c.getByLabel('Field').selectOption('engagement'); await c.getByLabel('Comparison').selectOption('not_opened_last_days'); await c.getByLabel('Value').fill('7'); await page.waitForTimeout(800);
  assert.equal(await page.getByTestId('seg-count').innerText(), '2');
  await page.getByRole('button', { name: 'Save' }).click(); await page.waitForTimeout(500);
  const seg = (await api('GET', '/api/segments')).items[0];
  // campaign to the segment, then unsubscribe from the real mail
  const list = await api('POST', '/api/lists', { name: 'Seg audience' });
  await api('POST', `/api/lists/${list.id}/members`, { emails: ['s1@seg.test', 's2@seg.test', 's3@seg.test'], action: 'add' });
  const tpl = await api('POST', '/api/templates', { name: 'T', kind: 'marketing', subject: 'Hello', html: '<html><body><p>Hi</p><p>{{unsubscribe}}</p></body></html>' });
  const camp = await api('POST', '/api/campaigns', { name: 'C', subject: 'Hello', list_id: list.id, segment_id: seg.id, template_id: tpl.id });
  assert.equal((await api('GET', `/api/campaigns/${camp.id}/audience-count`)).count, 2);
  await api('POST', `/api/campaigns/${camp.id}/send-now`);
  let msgs; for (let i = 0; i < 30; i++) { msgs = await api('GET', '/api/messages?campaign=' + camp.id); if (msgs.items?.length === 2) break; await new Promise((r) => setTimeout(r, 300)); }
  assert.equal(msgs.items.length, 2);
  const m = await api('GET', '/api/messages/' + msgs.items[0].id);
  const link = m.text.match(/https?:\/\/\S+\/unsubscribe\/[\w-]+\?m=[\w-]+/)[0].replace(/^https?:\/\/[^/]+/, base);
  const up = await ctx.newPage(); await up.goto(link);
  await up.getByRole('button', { name: /unsubscribe me/ }).click(); await up.waitForTimeout(400);
  assert.match(await up.locator('body').innerText(), /unsubscribed/i); await up.close();
  assert.equal((await api('GET', `/api/campaigns/${camp.id}/audience-count`)).count, 1);
  const who = msgs.items[0].to_email; const ct = (await api('GET', '/api/contacts?q=' + who)).items[0];
  assert.equal(ct.status, 'unsubscribed');
  assert.ok((await api('GET', `/api/contacts/${ct.id}/timeline`)).events.some((e) => e.type === 'unsub'), 'unsub event recorded against the campaign message');
  assert.equal((await api('GET', '/api/suppressions?q=' + who)).total, 1);
});

t('forms: builder saves consent + accent, hosted page, embed.js on a plain page, honeypot', async () => {
  const list = (await api('GET', '/api/lists')).items.find((l) => l.name === 'DOI 📬');
  await go('/audience/forms');
  await page.getByRole('button', { name: 'New form' }).click();
  await page.getByLabel('Form name').fill('Signup'); await page.getByLabel('Add subscribers to').selectOption({ label: 'DOI 📬' });
  await page.getByRole('checkbox', { name: /Require consent/ }).check();
  await page.getByRole('button', { name: '+ Field' }).click(); await page.getByRole('button', { name: 'Save' }).click(); // empty property name must be refused
  await page.getByText(/needs a property name/).waitFor();
  await page.locator('.cond').last().getByLabel('Remove field').click();
  await page.getByRole('button', { name: 'Save' }).click(); await page.waitForTimeout(600);
  const f = (await api('GET', '/api/forms')).items[0];
  assert.equal(f.config.consentRequired, true);
  const hp = await ctx.newPage(); await hp.goto(`${base}/f/${f.id}`);
  assert.ok(await hp.locator('input[name=consent][required]').count(), 'consent checkbox is required on hosted page');
  await hp.fill('input[name=email]', 'hosted@ui.test'); await hp.locator('input[name=consent]').check(); await hp.getByRole('button', { name: /Subscribe/ }).click();
  await hp.getByText(/check your inbox/i).waitFor(); await hp.close();
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<!doctype html><body><h1>Blog</h1>${f.embed_code}</body>`); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const ep = await ctx.newPage(); await ep.goto(`http://127.0.0.1:${srv.address().port}/`);
  await ep.getByLabel(/Email/).fill('embed@ui.test'); await ep.getByLabel(/I agree/).check(); await ep.getByRole('button', { name: /Subscribe/ }).click();
  await ep.getByText(/check your inbox/i).waitFor(); await ep.close(); srv.close();
  const members = (await api('GET', `/api/lists/${list.id}/members`)).items.map((m) => m.email);
  assert.ok(members.includes('hosted@ui.test') && members.includes('embed@ui.test'));
  const r = await fetch(`${base}/f/${f.id}/submit`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=bot@ui.test&website=x&consent=true' });
  assert.equal(r.status, 200); assert.equal((await api('GET', '/api/contacts?q=bot@ui.test')).total, 0);
});

t('bulk actions, export download, GDPR erase, suppression list', async () => {
  await go('/contacts');
  await page.getByLabel('Search contacts').fill('@page.test'); await page.waitForTimeout(600);
  await page.getByLabel('Select all').check();
  await page.getByRole('button', { name: /Add to list/ }).click(); await page.getByRole('menuitem', { name: 'Seg audience' }).click(); await page.waitForTimeout(800);
  assert.equal((await api('GET', '/api/lists')).items.find((l) => l.name === 'Seg audience').counts.subscribed >= 25, true);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  assert.equal(dl.suggestedFilename(), 'contacts.csv');
  await page.getByLabel('Search contacts').fill('added@ui'); await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'added@ui.test' }).click();
  await page.getByRole('button', { name: 'Erase (GDPR)' }).click(); await page.getByRole('button', { name: 'Erase permanently' }).click(); await page.waitForTimeout(600);
  assert.equal((await api('GET', '/api/contacts?q=added@ui')).total, 0);
  await go('/audience/suppressions');
  await page.getByLabel('Email', { exact: true }).fill('nope'); await page.getByRole('button', { name: 'Add', exact: true }).click(); await page.getByText('valid email required').waitFor();
  await page.getByLabel('Email', { exact: true }).fill('sup@ui.test'); await page.getByRole('button', { name: 'Add', exact: true }).click(); await page.getByText('sup@ui.test').waitFor();
});

t('viewer sees no edit actions', async () => {
  await api('POST', '/api/members', { email: 'viewer@example.com', name: 'V', password: 'password123', role: 'viewer' });
  const vctx = await browser.newContext({ viewport: { width: 1360, height: 860 } }); const vp = await vctx.newPage();
  await vp.goto(base); await vp.waitForTimeout(500);
  await vp.getByLabel('Email').fill('viewer@example.com'); await vp.getByLabel('Password').first().fill('password123');
  await vp.getByRole('button', { name: /sign in|log in|continue|create/i }).first().click(); await vp.waitForTimeout(800);
  await vp.goto(`${base}/#/contacts`); await vp.waitForTimeout(600);
  assert.equal(await vp.getByRole('button', { name: 'Add contact' }).count(), 0);
  assert.equal(await vp.getByRole('button', { name: 'Import CSV' }).count(), 0);
  await vp.goto(`${base}/#/audience/lists`); await vp.waitForTimeout(600);
  assert.equal(await vp.getByRole('button', { name: 'New list' }).count(), 0);
  await vctx.close();
});
