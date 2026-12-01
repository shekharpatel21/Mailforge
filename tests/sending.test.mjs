// Sending module tests: boots core + sending in-process (no network beyond localhost).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, createVerify } from 'node:crypto';

process.env.MF_RETRY_SCALE = '300';
const root = new URL('../src/server/', import.meta.url).href;
const { openDb } = await import(root + 'core/db.ts');
const { createRouter, startHttp } = await import(root + 'core/http.ts');
const { makeResolveAuth } = await import(root + 'core/auth.ts');
const { register } = await import(root + 'modules/sending/index.ts');
const { buildMime, parseMessage } = await import(root + 'modules/sending/mime.ts');

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('waitFor timeout'); await sleep(50); } }

let ctx, server, base, auth, dir, smtpPort, inPort;
const suppressed = new Set(); const bounced = [];
const sha = (s) => createHash('sha256').update(s).digest('hex');

async function api(method, path, body, headers = {}) {
  const r = await fetch(base + path, { method, redirect: 'manual', headers: { authorization: auth, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j, headers: r.headers };
}
const setSetting = (k, v) => ctx.db.run('INSERT INTO settings (account_id,key,value) VALUES (1,?,?) ON CONFLICT(account_id,key) DO UPDATE SET value=excluded.value', k, v);
const msg = (id) => ctx.db.get('SELECT * FROM messages WHERE id = ?', id);
const sendOne = (extra = {}) => api('POST', '/v3.1/send', { Messages: [{ From: { Email: 'me@x.com', Name: 'Me' }, To: [{ Email: 'you@y.com', Name: 'You' }], Subject: 'Hello', HTMLPart: '<p><a href="https://example.com/p?a=1&amp;b=2">link</a></p>', ...extra }] });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mf-send-'));
  const port = await freePort(); smtpPort = await freePort(); inPort = await freePort();
  base = `http://127.0.0.1:${port}`;
  const config = { dataDir: dir, port, host: '127.0.0.1', baseUrl: base, smtpPort, inboundSmtpPort: inPort, publicDir: join(dir, 'public') };
  const db = openDb(dir);
  ctx = { db, bus: new EventEmitter(), router: createRouter(), services: {}, config, log: () => {} };
  db.run("INSERT INTO accounts (name) VALUES ('t')");
  db.run("INSERT INTO accounts (name) VALUES ('other')");
  db.run("INSERT INTO api_keys (account_id, public_key, secret_hash, role) VALUES (1,'pubkey1',?, 'admin')", sha('secret1'));
  db.run("INSERT INTO api_keys (account_id, public_key, secret_hash, role) VALUES (2,'pubkey2',?, 'admin')", sha('secret2'));
  auth = 'Basic ' + Buffer.from('pubkey1:secret1').toString('base64');
  ctx.services.isSuppressed = (_a, email) => suppressed.has(email);
  ctx.services.markContactBounced = (_a, email, reason) => bounced.push({ email, reason });
  ctx.services.renderTemplate = (_a, src, vars) => {
    const f = (s) => (s ?? '').replace(/\{\{var:(\w+)\}\}/g, (_m, k) => vars[k] ?? '');
    return { subject: f(src.subject), html: f(src.html), text: f(src.text), errors: [] };
  };
  register(ctx);
  server = startHttp(ctx, ctx.router, makeResolveAuth(ctx));
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
});
after(() => { ctx.bus.emit('shutdown'); server.close(); server.closeAllConnections?.(); setTimeout(() => process.exit(0), 100).unref(); try { rmSync(dir, { recursive: true, force: true }); } catch {} });

// ---------------- MIME ----------------
test('mime build/parse roundtrip (utf-8, attachments, inline)', () => {
  const raw = buildMime({
    from: { email: 'a@x.com', name: 'Ünï Sender' }, to: [{ email: 'b@y.com', name: 'B, "Quoted"' }], subject: 'Grüße 日本語 — a very long subject that needs folding across multiple encoded words ok',
    html: '<p>héllo =3D wörld</p>\n.dotline', text: 'héllo\n.dotline', attachments: [{ filename: 'f ü.txt', contentType: 'text/plain', base64: Buffer.from('data').toString('base64') }, { filename: 'i.png', contentType: 'image/png', base64: 'AAAA', cid: 'cid1' }],
    messageId: 'id@x.com',
  });
  assert.ok(/^[\x00-\x7f]*$/.test(raw), 'wire format is 7-bit');
  const p = parseMessage(raw);
  assert.equal(p.subject, 'Grüße 日本語 — a very long subject that needs folding across multiple encoded words ok');
  assert.equal(p.from.name, 'Ünï Sender');
  assert.equal(p.to[0].email, 'b@y.com');
  assert.equal(p.html, '<p>héllo =3D wörld</p>\n.dotline');
  assert.equal(p.text, 'héllo\n.dotline');
  assert.equal(p.attachments.length, 2);
  assert.equal(p.attachments.find((a) => a.filename === 'f ü.txt').base64, Buffer.from('data').toString('base64'));
  assert.equal(p.attachments.find((a) => a.cid === 'cid1').contentType, 'image/png');
});

// ---------------- send API + tracking ----------------
test('POST /v3.1/send in local mode: tracking, events, stats', async () => {
  const r = await sendOne({ CustomID: 'cid-1', EventPayload: 'pl' });
  assert.equal(r.status, 200);
  const item = r.body.Messages[0];
  assert.equal(item.Status, 'success'); assert.equal(item.CustomID, 'cid-1');
  const id = item.To[0].MessageID; const uuid = item.To[0].MessageUUID;
  await waitFor(() => msg(id).status === 'delivered');
  const full = (await api('GET', `/api/messages/${id}`)).body;
  assert.ok(full.html.includes(`/t/o/${uuid}.gif`), 'pixel inserted');
  assert.equal(full.links.length, 1);
  assert.equal(full.links[0].url, 'https://example.com/p?a=1&b=2');
  assert.ok(full.html.includes(`/t/c/${uuid}/${full.links[0].id}`));
  assert.ok(full.text.includes('link (https://example.com/p?a=1&b=2)'));
  assert.deepEqual(full.events.map((e) => e.type), ['sent', 'delivered']);
  // pixel
  const px = await fetch(`${base}/t/o/${uuid}.gif`);
  assert.equal(px.headers.get('content-type'), 'image/gif');
  assert.equal(Buffer.from(await px.arrayBuffer()).subarray(0, 6).toString(), 'GIF89a');
  // click
  const c = await fetch(`${base}/t/c/${uuid}/${full.links[0].id}`, { redirect: 'manual' });
  assert.equal(c.status, 302); assert.equal(c.headers.get('location'), 'https://example.com/p?a=1&b=2');
  assert.equal((await fetch(`${base}/t/c/${uuid}/99999`, { redirect: 'manual' })).status, 404);
  const st = (await api('GET', '/api/stats/overview')).body;
  assert.equal(st.totals.opened, 1); assert.equal(st.totals.clicked, 1); assert.equal(st.totals.sent >= 1, true);
  assert.equal(st.openRate, 100);
  const links = (await api('GET', '/api/stats/links')).body;
  assert.equal(links[0].url, 'https://example.com/p?a=1&b=2'); assert.equal(links[0].uniqueClicks, 1);
  const doms = (await api('GET', '/api/stats/domains')).body;
  assert.equal(doms[0].domain, 'y.com');
  // account isolation
  const other = await fetch(`${base}/api/messages/${id}`, { headers: { authorization: 'Basic ' + Buffer.from('pubkey2:secret2').toString('base64') } });
  assert.equal(other.status, 404);
  // Mailjet REST view
  const mj = (await api('GET', `/v3/REST/message/${id}`)).body;
  assert.equal(mj.Data[0].Status, 'clicked'); assert.equal(mj.Data[0].CustomID, 'cid-1');
  const sc = (await api('GET', '/v3/REST/statcounters?CounterSource=APIKey&CounterTiming=Message&CounterResolution=Lifetime')).body;
  assert.equal(sc.Data[0].MessageClickedCount, 1);
});

test('send validation, templates, suppression, sandbox, unsubscribe headers', async () => {
  const bad = await api('POST', '/v3.1/send', { Messages: [{ From: { Email: 'nope' }, To: [], Subject: 's' }] });
  assert.equal(bad.status, 400); assert.equal(bad.body.Messages[0].Status, 'error');
  assert.ok(bad.body.Messages[0].Errors.length >= 2);
  // template service guarded + used
  const t = await sendOne({ TemplateLanguage: true, Subject: 'Hi {{var:name}}', HTMLPart: '<b>{{var:name}}</b>', Variables: {} });
  const tm = ctx.db.get('SELECT * FROM messages WHERE id = ?', t.body.Messages[0].To[0].MessageID);
  assert.equal(tm.subject, 'Hi You');
  // suppression
  suppressed.add('blocked@y.com');
  const s = await sendOne({ To: [{ Email: 'blocked@y.com' }] });
  const sm = msg(s.body.Messages[0].To[0].MessageID);
  assert.equal(sm.status, 'blocked');
  assert.equal(ctx.db.get("SELECT COUNT(*) c FROM events WHERE message_id = ? AND type = 'blocked'", sm.id).c, 1);
  // sandbox
  const sb = await api('POST', '/v3.1/send', { SandboxMode: true, Messages: [{ From: { Email: 'me@x.com' }, To: [{ Email: 'sb@y.com' }], Subject: 's', TextPart: 'x' }] });
  assert.equal(msg(sb.body.Messages[0].To[0].MessageID).status, 'sandbox');
  // unsubscribe token + text generation + list-unsubscribe
  const id = ctx.services.queueMessage({ accountId: 1, source: 'campaign', to: { email: 'u@y.com' }, from: { email: 'me@x.com' }, subject: 'c', html: '<p>hi <a href="{{unsubscribe}}">unsub</a> <a href="https://e.com">e</a></p>', unsubscribeToken: 'TOK123' });
  const m = msg(id); const h = JSON.parse(m.headers);
  assert.ok(h['List-Unsubscribe'].includes('/unsubscribe/TOK123?m=' + m.uuid));
  assert.equal(h['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.ok(m.html.includes(`href="${base}/unsubscribe/TOK123?m=${m.uuid}"`), 'unsubscribe link not tracked');
  assert.equal(ctx.db.all('SELECT * FROM message_links WHERE message_id = ?', id).length, 1);
  assert.ok(m.text.length > 0);
  // sandbox account setting
  setSetting('sandbox', '1');
  const sid = ctx.services.queueMessage({ accountId: 1, source: 'api', to: { email: 'q@y.com' }, from: { email: 'me@x.com' }, subject: 's', text: 't' });
  assert.equal(msg(sid).status, 'sandbox');
  setSetting('sandbox', '0');
});

test('simulate events, retry, send-test, legacy /v3/send', async () => {
  const r = await api('POST', '/api/send-test', { from: 'me@x.com', to: 'sim@y.com', subject: 'T', html: '<a href="https://e.com/x">x</a>' });
  assert.equal(r.status, 200);
  await waitFor(() => msg(r.body.id).status === 'delivered');
  for (const event of ['open', 'click', 'spam']) assert.equal((await api('POST', `/api/messages/${r.body.id}/simulate`, { event })).status, 200);
  assert.equal((await api('POST', `/api/messages/${r.body.id}/simulate`, { event: 'bounce' })).status, 200);
  assert.equal(msg(r.body.id).status, 'bounced');
  assert.deepEqual(bounced.at(-1).email, 'sim@y.com');
  assert.equal((await api('POST', `/api/messages/${r.body.id}/simulate`, { event: 'nope' })).status, 400);
  assert.equal((await api('POST', `/api/messages/${r.body.id}/retry`)).status, 200);
  await waitFor(() => msg(r.body.id).status === 'delivered');
  const list = (await api('GET', '/api/messages?source=test&q=sim@&status=delivered')).body;
  assert.ok(list.total >= 1); assert.equal(list.items[0].html, undefined);
  const leg = await api('POST', '/v3/send', { FromEmail: 'me@x.com', FromName: 'Me', Subject: 'legacy', 'Text-part': 'hello', Recipients: [{ Email: 'l1@y.com' }, { Email: 'l2@y.com' }] });
  assert.equal(leg.body.Sent.length, 2);
});

test('SSE mailbox stream', async () => {
  const ac = new AbortController();
  const res = await fetch(base + '/api/mailbox/stream', { headers: { authorization: auth }, signal: ac.signal });
  assert.equal(res.headers.get('content-type').startsWith('text/event-stream'), true);
  const reader = res.body.getReader(); let got = '';
  const p = (async () => { for (;;) { const { value, done } = await reader.read(); if (done) return; got += Buffer.from(value).toString(); if (got.includes('sse@y.com')) return; } })();
  await sleep(100);
  await api('POST', '/api/send-test', { to: 'sse@y.com', subject: 'live', text: 'x' });
  await Promise.race([p, sleep(5000)]);
  ac.abort();
  assert.ok(got.includes('sse@y.com'));
});

// ---------------- SMTP submission ----------------
function smtpClient(port) {
  const sock = net.connect(port, '127.0.0.1'); let buf = ''; const waiters = [];
  sock.on('data', (d) => { buf += d; flush(); });
  const flush = () => { for (;;) { const m = /^(?:\d{3}-.*\r\n)*\d{3} .*\r\n/.exec(buf); if (!m || !waiters.length) return; buf = buf.slice(m[0].length); waiters.shift()(m[0].trim()); } };
  const read = () => new Promise((r) => { waiters.push(r); flush(); });
  return { sock, read, cmd: async (l) => { sock.write(l + '\r\n'); return read(); }, raw: (s) => sock.write(s) };
}

test('SMTP submission: auth required, bad creds, success with attachment', async () => {
  const c = smtpClient(smtpPort);
  assert.match(await c.read(), /^220 /);
  const ehlo = await c.cmd('EHLO test');
  assert.match(ehlo, /AUTH PLAIN LOGIN/); assert.match(ehlo, /SIZE 26214400/);
  assert.match(await c.cmd('MAIL FROM:<me@x.com>'), /^530/);
  assert.match(await c.cmd('AUTH PLAIN ' + Buffer.from('\0pubkey1\0wrong').toString('base64')), /^535/);
  assert.match(await c.cmd('AUTH LOGIN'), /^334/);
  assert.match(await c.cmd(Buffer.from('pubkey1').toString('base64')), /^334/);
  assert.match(await c.cmd(Buffer.from('secret1').toString('base64')), /^235/);
  assert.match(await c.cmd('MAIL FROM:<me@x.com> SIZE=100'), /^250/);
  assert.match(await c.cmd('RCPT TO:<r1@y.com>'), /^250/);
  assert.match(await c.cmd('RCPT TO:<r2@y.com>'), /^250/);
  assert.match(await c.cmd('DATA'), /^354/);
  const wire = buildMime({ from: { email: 'me@x.com', name: 'Me' }, to: [{ email: 'r1@y.com' }], subject: 'Smtp ✓ subject', html: '<p>.hello <a href="https://e.com/q">q</a></p>\n.', text: 'plain\n.\nend', attachments: [{ filename: 'a.txt', contentType: 'text/plain', base64: Buffer.from('att').toString('base64') }], headers: { 'X-MJ-CustomID': 'smtp-cid' }, messageId: 'x@x.com' });
  c.raw(wire.replace(/\r\n\./g, '\r\n..') + '.\r\n');
  assert.match(await c.read(), /^250 /);
  assert.match(await c.cmd('QUIT'), /^221/);
  const rows = await waitFor(() => { const r = ctx.db.all("SELECT * FROM messages WHERE source = 'smtp' ORDER BY id"); return r.length === 2 && r; });
  assert.deepEqual(rows.map((r) => r.to_email), ['r1@y.com', 'r2@y.com']);
  assert.equal(rows[0].subject, 'Smtp ✓ subject'); assert.equal(rows[0].custom_id, 'smtp-cid');
  assert.ok(rows[0].html.includes('.hello')); assert.equal(JSON.parse(rows[0].attachments)[0].filename, 'a.txt');
  assert.equal(rows[0].text, 'plain\n.\nend');
  await waitFor(() => msg(rows[0].id).status === 'delivered');
  // RSET/NOOP and empty DATA
  const d = smtpClient(smtpPort); await d.read(); await d.cmd('EHLO t');
  await d.cmd('AUTH PLAIN ' + Buffer.from('\0pubkey1\0secret1').toString('base64'));
  assert.match(await d.cmd('NOOP'), /^250/); assert.match(await d.cmd('DATA'), /^503/);
  await d.cmd('MAIL FROM:<me@x.com>'); assert.match(await d.cmd('RSET'), /^250/); assert.match(await d.cmd('RCPT TO:<a@b.com>'), /^503/);
  d.sock.destroy();
});

// ---------------- relay (fake SMTP servers) ----------------
let certPath, keyPath;
function fakeRelay({ mode = 'none', user = 'u', pass = 'p', rcpt = () => '250 ok', hold = () => null }) {
  const got = []; const conns = { n: 0 };
  const attach = (s, state) => {
    let buf = ''; let data = null;
    s.on('data', (d) => {
      buf += d.toString('latin1');
      for (;;) {
        if (data !== null) { const i = (data + buf).indexOf('\r\n.\r\n'); if (i < 0) { data += buf; buf = ''; return; } const all = data + buf; const body = all.slice(0, i + 2); buf = all.slice(i + 5); data = null; state.msgs.push({ from: state.from, rcpts: state.rcpts, data: body.replace(/\r\n\.\./g, '\r\n.') }); got.push(state.msgs.at(-1)); s.write('250 queued\r\n'); continue; }
        const i = buf.indexOf('\r\n'); if (i < 0) return; const line = buf.slice(0, i); buf = buf.slice(i + 2);
        const u = line.toUpperCase();
        if (u.startsWith('EHLO')) s.write(`250-fake\r\n${mode === 'starttls' && !state.tls ? '250-STARTTLS\r\n' : ''}250 AUTH PLAIN LOGIN\r\n`);
        else if (u === 'STARTTLS') { s.write('220 go\r\n'); s.removeAllListeners('data'); const ts = new tls.TLSSocket(s, { isServer: true, key: readFileSync(keyPath), cert: readFileSync(certPath) }); attach(ts, { ...state, tls: true }); return; }
        else if (u.startsWith('AUTH PLAIN')) { const [, uu, pp] = Buffer.from(line.split(' ')[2], 'base64').toString().split('\0'); s.write(uu === user && pp === pass ? '235 ok\r\n' : '535 bad\r\n'); state.authed = uu === user && pp === pass; }
        else if (u.startsWith('MAIL FROM')) { if (!state.authed) s.write('530 auth\r\n'); else { state.from = line.slice(10).replace(/[<>]/g, ''); state.rcpts = []; s.write('250 ok\r\n'); } }
        else if (u.startsWith('RCPT TO')) { const a = line.slice(8).replace(/[<>]/g, ''); const r = rcpt(a, conns); if (r.startsWith('250')) state.rcpts.push(a); s.write(r + '\r\n'); }
        else if (u === 'DATA') { data = ''; s.write('354 go\r\n'); }
        else if (u === 'QUIT') { s.write('221 bye\r\n'); s.end(); }
        else s.write('250 ok\r\n');
      }
    });
    s.on('error', () => {});
  };
  const onConn = (s) => { conns.n++; s.on('error', () => {}); if (mode !== 'tls') s.write('220 fake\r\n'); attach(s, { msgs: [], rcpts: [] }); };
  const srv = mode === 'tls' ? tls.createServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (s) => { s.write('220 fake\r\n'); conns.n++; attach(s, { msgs: [], rcpts: [], tls: true }); }) : net.createServer(onConn);
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ srv, port: srv.address().port, got, conns })));
}

function setRelay(port, secure, extra = {}) {
  setSetting('delivery.mode', 'relay'); setSetting('smtp.host', '127.0.0.1'); setSetting('smtp.port', String(port)); setSetting('smtp.secure', secure);
  setSetting('smtp.user', extra.user ?? 'u'); setSetting('smtp.pass', extra.pass ?? 'p'); setSetting('smtp.allow_self_signed', '1');
}

test('relay delivery over plain, STARTTLS and implicit TLS with AUTH + DKIM', async (t) => {
  try {
    certPath = join(dir, 'c.pem'); keyPath = join(dir, 'k.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-subj', '/CN=localhost', '-days', '1'], { stdio: 'ignore' });
  } catch { certPath = null; }
  // domain with DKIM key
  const dom = await api('POST', '/api/domains', { domain: 'x.com' });
  assert.equal(dom.status, 200);
  assert.equal(dom.body.records.length, 3); assert.ok(dom.body.records[1].value.startsWith('v=DKIM1; k=rsa; p='));
  assert.equal(dom.body.dkim_private, undefined);
  const modes = ['none', ...(certPath ? ['starttls', 'tls'] : [])];
  for (const mode of modes) {
    const relay = await fakeRelay({ mode });
    setRelay(relay.port, mode);
    const r = await sendOne({ To: [{ Email: `rel-${mode}@y.com`, Name: 'Rel' }], Cc: [{ Email: 'cc@y.com' }], Bcc: [{ Email: 'bcc@y.com' }], Subject: 'Relay ✓', TextPart: 'text body', Attachments: [{ ContentType: 'text/plain', Filename: 'a.txt', Base64Content: Buffer.from('hi').toString('base64') }] });
    const id = r.body.Messages[0].To[0].MessageID;
    await waitFor(() => msg(id).status === 'sent');
    assert.equal(relay.got.length, 1, mode);
    const g = relay.got[0];
    assert.equal(g.from, 'me@x.com'); assert.deepEqual(g.rcpts.sort(), ['bcc@y.com', 'cc@y.com', `rel-${mode}@y.com`]);
    const p = parseMessage(g.data);
    assert.equal(p.subject, 'Relay ✓'); assert.equal(p.attachments[0].filename, 'a.txt');
    assert.ok(!/^Bcc:/mi.test(g.data));
    // DKIM verification (independent of signer)
    const sig = /^DKIM-Signature: ([\s\S]*?)\r\n(?=[A-Z][A-Za-z-]*:)/m.exec(g.data)[1].replace(/\r\n\s+/g, ' ');
    const tag = (k) => new RegExp(`(?:^|; ?)${k}=([^;]*)`).exec(sig)[1].replace(/\s+/g, '');
    assert.equal(tag('d'), 'x.com'); assert.equal(tag('a'), 'rsa-sha256');
    const bodyRaw = g.data.slice(g.data.indexOf('\r\n\r\n') + 4);
    const lines = bodyRaw.split('\r\n').map((l) => l.replace(/[ \t]+$/, '').replace(/[ \t]+/g, ' ')); while (lines.at(-1) === '') lines.pop();
    assert.equal(createHash('sha256').update(lines.join('\r\n') + '\r\n').digest('base64'), tag('bh'));
    const hdrBlock = g.data.slice(0, g.data.indexOf('\r\n\r\n')).replace(/\r\n(?=[ \t])/g, ' ').split('\r\n');
    let canon = '';
    for (const h of tag('h').split(':')) { const line = hdrBlock.filter((x) => x.toLowerCase().startsWith(h + ':')).at(-1); const v = line.slice(line.indexOf(':') + 1).replace(/[ \t]+/g, ' ').trim(); canon += `${h}:${v}\r\n`; }
    const sigLine = hdrBlock.find((x) => x.startsWith('DKIM-Signature:'));
    const sigNoB = sigLine.replace(/b=[^;]*$/, 'b=');
    canon += 'dkim-signature:' + sigNoB.slice(sigNoB.indexOf(':') + 1).replace(/[ \t]+/g, ' ').trim();
    const pub = `-----BEGIN PUBLIC KEY-----\n${dom.body.dkim_public.match(/.{1,64}/g).join('\n')}\n-----END PUBLIC KEY-----`;
    assert.ok(createVerify('RSA-SHA256').update(canon).verify(pub, tag('b'), 'base64'), 'DKIM signature verifies');
    relay.srv.close();
  }
});

test('relay: permanent rejection bounces, temporary failure retries, bad auth retries', async () => {
  const relay = await fakeRelay({ rcpt: (a, c) => (a.startsWith('bad') ? '550 5.1.1 no such user' : a.startsWith('temp') && c.n < 3 ? '451 try later' : '250 ok') });
  setRelay(relay.port, 'none');
  const b = await sendOne({ To: [{ Email: 'bad@y.com' }], TextPart: 'x' });
  const bid = b.body.Messages[0].To[0].MessageID;
  await waitFor(() => msg(bid).status === 'bounced');
  assert.ok(msg(bid).error.includes('550'));
  assert.ok(bounced.some((x) => x.email === 'bad@y.com'));
  assert.equal(ctx.db.get("SELECT COUNT(*) c FROM events WHERE message_id = ? AND type = 'bounce'", bid).c, 1);
  const t = await sendOne({ To: [{ Email: 'temp@y.com' }], TextPart: 'x' });
  const tid = t.body.Messages[0].To[0].MessageID;
  await waitFor(() => msg(tid).attempts >= 1 && msg(tid).status === 'queued');
  assert.ok(msg(tid).error.includes('451'));
  await waitFor(() => msg(tid).status === 'sent', 15000);
  assert.ok(msg(tid).attempts >= 2);
  // exhausting attempts -> failed + failed event
  setRelay(relay.port, 'none', { pass: 'wrong' });
  const f = await sendOne({ To: [{ Email: 'fail@y.com' }], TextPart: 'x' });
  const fid = f.body.Messages[0].To[0].MessageID;
  await waitFor(() => msg(fid).status === 'queued' && msg(fid).attempts >= 1);
  ctx.db.run('UPDATE messages SET attempts = 4, next_attempt_at = ? WHERE id = ?', '2000-01-01 00:00:00', fid);
  await waitFor(() => msg(fid).status === 'failed');
  assert.equal(ctx.db.get("SELECT COUNT(*) c FROM events WHERE message_id = ? AND type = 'failed'", fid).c, 1);
  relay.srv.close();
  setSetting('delivery.mode', 'local');
});

// ---------------- webhooks ----------------
test('webhooks: signature, filtering, retries, deliveries log, test endpoint', async () => {
  const received = []; let fails = 1;
  const hs = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { received.push({ body: b, sig: req.headers['x-mailforge-signature'] }); if (fails > 0 && JSON.parse(b).event === 'open') { fails--; res.writeHead(500); res.end('boom'); } else { res.writeHead(200); res.end('ok'); } }); });
  await new Promise((r) => hs.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${hs.address().port}/hook`;
  const wh = (await api('POST', '/api/webhooks', { url, event_type: 'open,click', secret: 'shh' })).body;
  assert.equal(wh.secret, 'shh');
  const tst = (await api('POST', `/api/webhooks/${wh.id}/test`)).body;
  assert.equal(tst.ok, true);
  assert.equal(received[0].sig, 'sha256=' + createHmac('sha256', 'shh').update(received[0].body).digest('hex'));
  received.length = 0;
  const r = await sendOne({ CustomID: 'wh-1', EventPayload: 'payload-x' });
  const id = r.body.Messages[0].To[0].MessageID; const uuid = r.body.Messages[0].To[0].MessageUUID;
  await waitFor(() => msg(id).status === 'delivered');
  await sleep(150);
  assert.equal(received.length, 0, 'sent/delivered events filtered out');
  await fetch(`${base}/t/o/${uuid}.gif`, { headers: { 'user-agent': 'UA/1' } });
  await waitFor(() => received.length >= 2, 10000); // 500 then retry ok
  const ev = JSON.parse(received.at(-1).body);
  assert.equal(ev.event, 'open'); assert.equal(ev.email, 'you@y.com'); assert.equal(ev.CustomID, 'wh-1'); assert.equal(ev.Payload, 'payload-x'); assert.equal(ev.agent, 'UA/1');
  assert.equal(received.at(-1).sig, 'sha256=' + createHmac('sha256', 'shh').update(received.at(-1).body).digest('hex'));
  const dl = (await waitFor(async () => { const d = (await api('GET', `/api/webhooks/${wh.id}/deliveries`)).body; return d.items.find((x) => x.status === 'delivered' && x.attempts === 2) && d; }));
  assert.ok(dl.total >= 2);
  // patch/disable
  assert.equal((await api('PATCH', `/api/webhooks/${wh.id}`, { active: false })).body.active, false);
  // Mailjet eventcallbackurl compat
  const mj = await api('POST', '/v3/REST/eventcallbackurl', { EventType: 'bounce', Url: url, Status: 'alive', Version: 2 });
  assert.equal(mj.status, 201); assert.equal(mj.body.Data[0].EventType, 'bounce');
  const lst = (await api('GET', '/v3/REST/eventcallbackurl')).body; assert.equal(lst.Count, 2);
  assert.equal((await api('PUT', `/v3/REST/eventcallbackurl/${mj.body.Data[0].ID}`, { Url: url + '2' })).body.Data[0].Url, url + '2');
  await api('DELETE', `/api/webhooks/${wh.id}`);
  await api('DELETE', `/api/webhooks/${mj.body.Data[0].ID}`);
  hs.close(); hs.closeAllConnections?.();
});

// ---------------- inbound parse ----------------
test('inbound parse: SMTP + simulate -> JSON POST to route, retries', async () => {
  const received = []; let first = true;
  const hs = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { received.push(JSON.parse(b)); if (first) { first = false; res.writeHead(503); res.end(); } else { res.writeHead(200); res.end(); } }); });
  await new Promise((r) => hs.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${hs.address().port}/in`;
  assert.equal((await api('POST', '/api/parse-routes', { address: '*@parse.test', url })).status, 200);
  assert.equal((await api('POST', '/api/parse-routes', { address: 'bad', url })).status, 400);
  const c = smtpClient(inPort); await c.read(); await c.cmd('EHLO t');
  assert.match(await c.cmd('MAIL FROM:<sender@ext.com>'), /^250/);
  assert.match(await c.cmd('RCPT TO:<nobody@unknown.test>'), /^550/);
  assert.match(await c.cmd('RCPT TO:<Help@Parse.test>'), /^250/);
  assert.match(await c.cmd('DATA'), /^354/);
  c.raw(buildMime({ from: { email: 'sender@ext.com', name: 'Ext' }, to: [{ email: 'help@parse.test' }], subject: 'Inbound ✓', text: 'hello inbound', html: '<p>hello</p>', attachments: [{ filename: 'z.bin', contentType: 'application/octet-stream', base64: 'AAEC' }], messageId: 'i@ext.com' }) + '.\r\n');
  assert.match(await c.read(), /^250/); await c.cmd('QUIT');
  await waitFor(() => received.length >= 2, 10000);
  const p = received.at(-1);
  assert.equal(p.Sender, 'sender@ext.com'); assert.equal(p.Recipient, 'help@parse.test'); assert.equal(p.Subject, 'Inbound ✓');
  assert.equal(p['Text-part'], 'hello inbound'); assert.equal(p['Html-part'], '<p>hello</p>'); assert.equal(p.SpamAssassinScore, 0);
  assert.ok(p.Parts.some((x) => x.Filename === 'z.bin'));
  const inb = (await api('GET', '/api/inbound')).body;
  assert.equal(inb.total, 1); await waitFor(async () => (await api('GET', '/api/inbound')).body.items[0].delivered);
  const sim = await api('POST', '/api/inbound/simulate', { to: 'x@parse.test', from: 'a@b.com', subject: 'sim', text: 'hi' });
  assert.equal(sim.status, 200);
  await waitFor(() => received.some((x) => x.Subject === 'sim'));
  assert.equal((await api('POST', '/api/inbound/simulate', { to: 'x@nomatch.test' })).status, 404);
  hs.close(); hs.closeAllConnections?.();
});

// ---------------- senders + domains ----------------
test('senders: local verification flow and enforcement; domains DNS check is graceful', async () => {
  const s = (await api('POST', '/api/senders', { email: 'boss@x.com', name: 'Boss' })).body;
  assert.equal(s.status, 'pending');
  const conf = await waitFor(() => ctx.db.get("SELECT * FROM messages WHERE to_email = 'boss@x.com'"));
  const m = /\/api\/senders\/verify\/([\w-]+)/.exec(conf.text);
  assert.ok(m, 'confirmation link in local inbox');
  assert.equal((await api('POST', `/api/senders/${s.id}/verify`, { token: 'wrong' })).status, 400);
  // not enforced yet (no verified senders): anything goes
  assert.equal((await sendOne({ From: { Email: 'anyone@z.com' }, TextPart: 'x' })).status, 200);
  const v = await fetch(`${base}/api/senders/verify/${m[1]}`);
  assert.equal(v.status, 200);
  assert.equal((await api('GET', '/api/senders')).body[0].status, 'verified');
  const denied = await sendOne({ From: { Email: 'anyone@z.com' }, TextPart: 'x' });
  assert.equal(denied.status, 400); assert.match(denied.body.Messages[0].Errors[0].ErrorMessage, /not a verified/);
  assert.equal((await sendOne({ From: { Email: 'boss@x.com' }, TextPart: 'x' })).status, 200);
  // Mailjet sender REST
  const ms = await api('POST', '/v3/REST/sender', { Email: 'mj@x.com', Name: 'MJ' });
  assert.equal(ms.status, 201); assert.equal(ms.body.Data[0].Status, 'Inactive');
  assert.equal((await api('GET', '/v3/REST/sender')).body.Count, 2);
  // force verify -> domain-less
  assert.equal((await api('POST', `/api/senders/${ms.body.Data[0].ID}/verify`, { force: true })).body.status, 'verified');
  // domains
  const doms = (await api('GET', '/api/domains')).body;
  const chk = await api('POST', `/api/domains/${doms[0].id}/check`);
  assert.equal(chk.status, 200); assert.ok(['failed', 'partial', 'verified'].includes(chk.body.status));
  assert.ok('spf' in chk.body.check_result && 'dkim' in chk.body.check_result && 'dmarc' in chk.body.check_result);
  assert.equal((await api('POST', `/api/domains/${doms[0].id}/check`, { force: true })).body.status, 'verified');
  assert.equal((await api('GET', `/api/domains/${doms[0].id}/records`)).body.length, 3);
  assert.equal((await api('POST', '/api/domains', { domain: 'not a domain' })).status, 400);
  // records carry the short Name most DNS panels want, plus the full host
  const recs = (await api('GET', `/api/domains/${doms[0].id}/records`)).body;
  assert.deepEqual(recs.map((r) => r.name), ['@', 'mailforge._domainkey', '_dmarc']);
  assert.equal(recs[1].host, `mailforge._domainkey.${doms[0].domain}`);
  // pasted URLs / www are cleaned up
  const pasted = await api('POST', '/api/domains', { domain: 'https://www.Pasted-Example.com/contact' });
  assert.equal(pasted.status, 200); assert.equal(pasted.body.domain, 'pasted-example.com');
  await api('DELETE', `/api/domains/${pasted.body.id}`);
  // SPF include follows the relay provider
  const { spfProvider, domainRecords } = await import(root + 'modules/sending/api.ts');
  assert.equal(spfProvider('smtp.gmail.com').include, 'include:_spf.google.com');
  assert.equal(spfProvider('smtp.zoho.in').include, 'include:zoho.in');
  assert.equal(domainRecords({ domain: 'a.com', dkim_selector: 'mailforge', dkim_public: 'K' }, 'email-smtp.us-east-1.amazonaws.com')[0].value, 'v=spf1 a mx include:amazonses.com ~all');
  // verified domain permits any local part
  assert.equal((await sendOne({ From: { Email: 'whoever@x.com' }, TextPart: 'x' })).status, 200);
});
