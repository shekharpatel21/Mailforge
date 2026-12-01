// Smoke test for the UI bundle: build it, boot the server, check shell + SPA fallback + bundle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('ui bundle builds and is served', async () => {
  execFileSync('node', ['scripts/build.mjs'], { stdio: 'pipe' });
  const js = readFileSync('dist/public/app.js', 'utf8');
  assert.ok(js.length > 100_000, 'bundle has content');
  const port = 3300 + Math.floor(Math.random() * 400);
  const dir = mkdtempSync(join(tmpdir(), 'mf-ui-'));
  const child = spawn('node', ['--no-warnings', 'dist/server.mjs'], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, SMTP_PORT: String(port + 1000), INBOUND_SMTP_PORT: String(port + 2000) }, stdio: 'ignore',
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* booting */ } await new Promise((r) => setTimeout(r, 250)); }
    const html = await (await fetch(base + '/')).text();
    assert.match(html, /app\.js/);
    assert.equal((await fetch(base + '/app.js')).status, 200);
    assert.equal((await fetch(base + '/app.css')).status, 200);
    const spa = await fetch(base + '/contacts/whatever');
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /id="root"/);
    assert.deepEqual(await (await fetch(base + '/api/auth/status')).json(), { needsSetup: true });
  } finally { child.kill(); }
});
