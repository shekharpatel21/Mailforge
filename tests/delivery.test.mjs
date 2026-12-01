// Delivery diagnostics: test-smtp, send-test wait:true, hints, failed-message detail. Uses local fake SMTP relays only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = new URL('../src/server/', import.meta.url).href;
const { openDb } = await import(root + 'core/db.ts');
const { createRouter, startHttp } = await import(root + 'core/http.ts');
const { makeResolveAuth, registerAuthRoutes } = await import(root + 'core/auth.ts');
const { register } = await import(root + 'modules/sending/index.ts');
const { hintFor } = await import(root + 'modules/sending/smtp-probe.ts');

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
let ctx, server, base, auth, dir, certPath, keyPath; const bounced = [];
const sha = (s) => createHash('sha256').update(s).digest('hex');
async function api(method, path, body) {
  const r = await fetch(base + path, { method, headers: { authorization: auth, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j };
}
const setRelay = async (port, secure, extra = {}) => { const r = await api('PUT', '/api/settings', { 'delivery.mode': 'relay', 'smtp.host': '127.0.0.1', 'smtp.port': String(port), 'smtp.secure': secure, 'smtp.user': extra.user ?? 'me@x.com', 'smtp.pass': extra.pass ?? 'p', 'smtp.allow_self_signed': extra.self ?? '1' }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r; };

function fakeRelay({ mode = 'none', user = 'me@x.com', pass = 'p', sender = () => '250 ok' } = {}) {
  const got = [];
  const attach = (s, state) => {
    let buf = '', data = null;
    s.on('data', (d) => {
      buf += d.toString('latin1');
      for (;;) {
        if (data !== null) { const all = data + buf; const i = all.indexOf('\r\n.\r\n'); if (i < 0) { data = all; buf = ''; return; } got.push({ from: state.from, data: all.slice(0, i + 2) }); buf = all.slice(i + 5); data = null; s.write('250 queued\r\n'); continue; }
        const i = buf.indexOf('\r\n'); if (i < 0) return; const line = buf.slice(0, i); buf = buf.slice(i + 2); const u = line.toUpperCase();
        if (u.startsWith('EHLO')) s.write(`250-fake\r\n${mode === 'starttls' && !state.tls ? '250-STARTTLS\r\n' : ''}250 AUTH PLAIN LOGIN\r\n`);
        else if (u === 'STARTTLS') { s.write('220 go\r\n'); s.removeAllListeners('data'); const ts = new tls.TLSSocket(s, { isServer: true, key: readFileSync(keyPath), cert: readFileSync(certPath) }); attach(ts, { ...state, tls: true }); return; }
        else if (u.startsWith('AUTH PLAIN')) { const [, uu, pp] = Buffer.from(line.split(' ')[2], 'base64').toString().split('\0'); state.authed = uu === user && pp === pass; s.write(state.authed ? '235 ok\r\n' : '535 5.7.8 Username and Password not accepted\r\n'); }
        else if (u.startsWith('MAIL FROM')) { const f = line.slice(10).replace(/[<>]/g, ''); const r = sender(f); if (r.startsWith('250')) state.from = f; s.write(r + '\r\n'); }
        else if (u.startsWith('RCPT TO')) s.write('250 ok\r\n');
        else if (u === 'DATA') { data = ''; s.write('354 go\r\n'); }
        else if (u === 'QUIT') { s.write('221 bye\r\n'); s.end(); }
        else s.write('250 ok\r\n');
      }
    });
    s.on('error', () => {});
  };
  const srv = mode === 'tls' ? tls.createServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (s) => { s.write('220 fake\r\n'); attach(s, { tls: true }); })
    : net.createServer((s) => { s.on('error', () => {}); s.write('220 fake\r\n'); attach(s, {}); });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ srv, port: srv.address().port, got })));
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mf-deliv-'));
  certPath = join(dir, 'c.pem'); keyPath = join(dir, 'k.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-subj', '/CN=localhost', '-days', '1'], { stdio: 'ignore' });
  const port = await freePort(); const smtpPort = await freePort(); const inPort = await freePort();
  base = `http://127.0.0.1:${port}`;
  const config = { dataDir: dir, port, host: '127.0.0.1', baseUrl: base, smtpPort, inboundSmtpPort: inPort, publicDir: join(dir, 'public') };
  const db = openDb(dir);
  ctx = { db, bus: new EventEmitter(), router: createRouter(), services: {}, config, log: () => {} };
  db.run("INSERT INTO accounts (name) VALUES ('t')");
  db.run("INSERT INTO api_keys (account_id, public_key, secret_hash, role) VALUES (1,'pubkey1',?, 'admin')", sha('secret1'));
  auth = 'Basic ' + Buffer.from('pubkey1:secret1').toString('base64');
  ctx.services.markContactBounced = (_a, email) => bounced.push(email);
  registerAuthRoutes(ctx); register(ctx);
  server = startHttp(ctx, ctx.router, makeResolveAuth(ctx));
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
});
after(() => { ctx.bus.emit('shutdown'); server.close(); server.closeAllConnections?.(); try { ctx.db.raw?.close?.(); } catch {} try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows keeps the db file locked; temp dir is cleaned by the OS */ } });

test('test-smtp succeeds over none/starttls/tls and reports steps', async () => {
  for (const mode of ['none', 'starttls', 'tls']) {
    const r = await fakeRelay({ mode }); await setRelay(r.port, mode);
    const t = await api('POST', '/api/settings/test-smtp', {});
    assert.equal(t.body.ok, true, mode + JSON.stringify(t.body));
    const names = t.body.steps.map((s) => s.step);
    for (const n of ['dns', 'connect', 'greeting', 'ehlo', 'auth']) assert.ok(names.includes(n), `${mode} has ${n}`);
    if (mode === 'starttls') assert.ok(names.includes('starttls'));
    assert.equal(r.got.length, 0, 'nothing sent');
    r.srv.close();
  }
});

test('test-smtp: wrong password -> auth step failed with hint; masked password is used from saved', async () => {
  const r = await fakeRelay({ pass: 'right' }); await setRelay(r.port, 'none', { pass: 'right' });
  assert.equal((await api('POST', '/api/settings/test-smtp', {})).body.ok, true);
  // masked posted password must fall back to the saved one
  assert.equal((await api('POST', '/api/settings/test-smtp', { pass: '********' })).body.ok, true);
  const bad = await api('POST', '/api/settings/test-smtp', { pass: 'wrong' });
  assert.equal(bad.body.ok, false);
  const au = bad.body.steps.find((s) => s.step === 'auth'); assert.equal(au.ok, false); assert.match(au.detail, /535/);
  assert.match(bad.body.hint, /password/i);
  // saved password untouched by failed test; GET masks; PUT with mask does not overwrite
  assert.equal((await api('GET', '/api/settings')).body['smtp.pass'], '********');
  await api('PUT', '/api/settings', { 'smtp.pass': '********', 'smtp.host': '127.0.0.1' });
  assert.equal(ctx.db.get("SELECT value FROM settings WHERE key='smtp.pass'").value, 'right');
  r.srv.close();
});

test('test-smtp: connection refused, DNS failure, timeout, wrong TLS mode, untrusted cert', async () => {
  const dead = await freePort();
  let t = await api('POST', '/api/settings/test-smtp', { host: '127.0.0.1', port: dead, secure: 'starttls', user: 'a', pass: 'b' });
  assert.equal(t.body.ok, false); assert.equal(t.body.steps.at(-1).step, 'connect'); assert.match(t.body.hint, /listening|port/i);
  t = await api('POST', '/api/settings/test-smtp', { host: 'no-such-host.invalid', port: 587 });
  assert.equal(t.body.steps.at(-1).step, 'dns'); assert.match(t.body.hint, /DNS|not found/i);
  // silent server -> timeout
  const mute = net.createServer(() => {}); await new Promise((r) => mute.listen(0, '127.0.0.1', r));
  t = await api('POST', '/api/settings/test-smtp', { host: '127.0.0.1', port: mute.address().port, secure: 'none', timeoutMs: 600 });
  assert.equal(t.body.ok, false); assert.match(t.body.error, /timeout/i); mute.close(); mute.closeAllConnections?.();
  // TLS server but client says starttls on an implicit-TLS port (465-like): garbage/closed
  const r = await fakeRelay({ mode: 'tls' });
  t = await api('POST', '/api/settings/test-smtp', { host: '127.0.0.1', port: r.port, secure: 'none', timeoutMs: 800 });
  assert.equal(t.body.ok, false);
  // self-signed cert is rejected unless allowed
  t = await api('POST', '/api/settings/test-smtp', { host: '127.0.0.1', port: r.port, secure: 'tls', user: 'me@x.com', pass: 'p', allow_self_signed: false });
  assert.equal(t.body.ok, false); assert.match(t.body.hint, /self-signed/i); assert.match(JSON.stringify(t.body.hint), /Allow self-signed/);
  t = await api('POST', '/api/settings/test-smtp', { host: '127.0.0.1', port: r.port, secure: 'tls', user: 'me@x.com', pass: 'p', allow_self_signed: true });
  assert.equal(t.body.ok, true); r.srv.close();
});

test('provider hints', () => {
  assert.match(hintFor({ host: 'smtp.gmail.com', port: 587, secure: 'starttls' }, 'auth', 'auth: 535 5.7.8 bad'), /App Password.*2-Step|2-Step.*App Password/s);
  assert.match(hintFor({ host: 'smtp.gmail.com', port: 465, secure: 'starttls' }, 'connect', 'closed'), /TLS/);
  assert.match(hintFor({ host: 'h', port: 25, secure: 'none' }, 'connect', 'ETIMEDOUT'), /Port 25.*blocked/);
  assert.match(hintFor({ host: 'h', port: 587, secure: 'tls' }, 'connect', 'wrong version number'), /STARTTLS/);
  assert.match(hintFor({ host: 'smtp.office365.com', port: 587, user: 'a@b.c' }, 'sender', 'mail: 553 5.7.1 Sender not allowed', 'x@y.z'), /matches the authenticated user/);
  assert.match(hintFor({ host: 'email-smtp.eu-west-1.amazonaws.com', port: 587 }, 'sender', 'mail: 554 Email address is not verified'), /verified identity/);
});

test('send-test wait:true: success uses smtp.user as From; failures return error+hint and mark message failed (not bounced)', async () => {
  const r = await fakeRelay({ sender: (f) => (f === 'me@x.com' ? '250 ok' : '553 5.7.1 Sender address rejected: not owned by user') });
  await setRelay(r.port, 'none');
  let t = await api('POST', '/api/send-test', { to: 'dest@y.com', wait: true });
  assert.equal(t.status, 200); assert.equal(t.body.status, 'sent'); assert.equal(t.body.from, 'me@x.com'); assert.equal(t.body.error, null);
  assert.equal(r.got.length, 1); assert.equal(r.got[0].from, 'me@x.com');
  // explicit bad From -> sender rejected
  t = await api('POST', '/api/send-test', { to: 'dest@y.com', from: 'stranger@y.com', wait: true });
  assert.equal(t.body.status, 'failed'); assert.match(t.body.error, /553/); assert.ok(t.body.hint.length > 10);
  assert.ok(t.body.steps.some((s) => s.step === 'sender' && !s.ok));
  const m = (await api('GET', '/api/messages/' + t.body.id)).body;
  assert.equal(m.status, 'failed'); assert.match(m.error, /553/); assert.ok(m.hint); assert.equal(m.attempts, 1);
  assert.deepEqual(bounced, [], 'relay problems must not bounce the contact');
  // auth failure
  await setRelay(r.port, 'none', { pass: 'nope' });
  t = await api('POST', '/api/send-test', { to: 'dest@y.com', wait: true });
  assert.equal(t.body.status, 'failed'); assert.match(t.body.error, /535/); assert.match(t.body.hint, /password/i);
  // unsaved overrides are honoured and the saved password is kept
  t = await api('POST', '/api/send-test', { to: 'dest@y.com', wait: true, smtp: { host: '127.0.0.1', port: r.port, secure: 'none', user: 'me@x.com', pass: 'p' } });
  assert.equal(t.body.status, 'sent');
  assert.equal(ctx.db.get("SELECT value FROM settings WHERE key='smtp.pass'").value, 'nope');
  // connection refused
  r.srv.close();
  t = await api('POST', '/api/send-test', { to: 'dest@y.com', wait: true });
  assert.equal(t.body.status, 'failed'); assert.match(t.body.hint, /listening|port/i);
  // no automatic retry for test messages
  await new Promise((r2) => setTimeout(r2, 1300));
  assert.equal(ctx.db.get('SELECT status FROM messages WHERE id = ?', t.body.id).status, 'failed');
});

test('send-test without wait queues; local mode wait delivers', async () => {
  await api('PUT', '/api/settings', { 'delivery.mode': 'local' });
  let t = await api('POST', '/api/send-test', { to: 'a@b.com', from: 'f@b.com', html: '<p>x</p>', wait: true });
  assert.equal(t.body.status, 'delivered');
  t = await api('POST', '/api/send-test', { to: 'a@b.com', from: 'f@b.com', text: 'x' });
  assert.equal(t.status, 200); assert.ok(['queued', 'delivered'].includes(t.body.status));
  assert.equal((await api('POST', '/api/send-test', { to: 'bad', wait: true })).status, 400);
});

test('system mail (sender verification) stays local even in relay mode', async () => {
  await setRelay(await freePort(), 'none'); // relay points at a dead port
  const s = await api('POST', '/api/senders', { email: 'verify-me@x.com' });
  assert.equal(s.status, 200);
  await new Promise((r) => setTimeout(r, 1500));
  const m = ctx.db.get("SELECT status, error FROM messages WHERE to_email = 'verify-me@x.com'");
  assert.equal(m.status, 'delivered'); assert.equal(m.error, null);
});
