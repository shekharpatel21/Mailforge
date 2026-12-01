import { HttpError, ROLE_RANK } from './types.ts';
import type { Ctx, Req, Auth, Role } from './types.ts';
import { token, sha256, hashPassword, verifyPassword, isEmail, addSeconds, nowIso, makeFailLimiter, safeEqual } from './util.ts';

export const MIN_PASSWORD = 8;
// Brute-force protection: 10 failed logins per IP, or 5 per email address, locks for 15 minutes.
const loginByIp = makeFailLimiter(10, 15 * 60 * 1000);
const loginByEmail = makeFailLimiter(5, 15 * 60 * 1000);
const apiKeyByIp = makeFailLimiter(30, 15 * 60 * 1000);

const COOKIE = 'mf_session';
const SESSION_SECONDS = 30 * 24 * 3600;

function parseCookies(h: string | undefined): Record<string, string> {
  const o: Record<string, string> = {};
  for (const part of (h ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) o[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return o;
}

export function makeResolveAuth(ctx: Ctx) {
  const { db } = ctx;
  return (req: Req): Auth | null => {
    const authz = String(req.headers.authorization ?? '');
    // API key: "Basic base64(public:secret)" (Mailjet style) or "Bearer public:secret"
    let pub = '', sec = '';
    if (authz.startsWith('Basic ')) {
      const [a, ...b] = Buffer.from(authz.slice(6), 'base64').toString().split(':');
      pub = a; sec = b.join(':');
    } else if (authz.startsWith('Bearer ')) {
      const [a, ...b] = authz.slice(7).split(':'); pub = a; sec = b.join(':');
    }
    if (pub && sec) {
      const k = db.get<any>('SELECT * FROM api_keys WHERE public_key = ?', pub);
      if (apiKeyByIp.blocked(req.ip)) return null;
      if (k && safeEqual(k.secret_hash, sha256(sec))) {
        db.run("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?", k.id);
        return { accountId: k.account_id, role: k.role as Role, via: 'apikey' };
      }
      apiKeyByIp.fail(req.ip);
      return null;
    }
    const sess = parseCookies(String(req.headers.cookie ?? ''))[COOKIE];
    if (!sess) return null;
    const s = db.get<any>("SELECT * FROM sessions WHERE token = ? AND expires_at > datetime('now')", sha256(sess));
    if (!s) return null;
    const want = Number(req.headers['x-account-id'] ?? 0);
    const rows = db.all<any>('SELECT account_id, role FROM memberships WHERE user_id = ? ORDER BY account_id', s.user_id);
    if (!rows.length) return null;
    const m = (want && rows.find((r) => r.account_id === want)) || rows[0];
    return { accountId: m.account_id, role: m.role, userId: s.user_id, via: 'session' };
  };
}

export function need(req: Req, role: Role): Auth {
  if (!req.auth) throw new HttpError(401, 'authentication required');
  if (ROLE_RANK[req.auth.role] < ROLE_RANK[role]) throw new HttpError(403, `requires role ${role}`);
  return req.auth;
}

export function registerAuthRoutes(ctx: Ctx) {
  const { db, router: r } = ctx;
  const secure = /^https:/i.test(ctx.config.baseUrl);
  const startSession = (res: any, userId: number) => {
    const t = token(32);
    db.run("DELETE FROM sessions WHERE expires_at <= datetime('now')");
    db.run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)', sha256(t), userId, addSeconds(SESSION_SECONDS));
    res.setCookie(COOKIE, t, { maxAge: SESSION_SECONDS, secure });
  };

  r.get('/api/health', () => ({ ok: true, time: nowIso(), smtpPort: ctx.config.smtpPort, inboundSmtpPort: ctx.config.inboundSmtpPort, baseUrl: ctx.config.baseUrl }), { auth: 'none' });
  r.get('/api/auth/status', () => ({ needsSetup: db.get<any>('SELECT COUNT(*) c FROM users')!.c === 0 }), { auth: 'none' });

  r.post('/api/auth/setup', (req, res) => {
    if (db.get<any>('SELECT COUNT(*) c FROM users')!.c > 0) throw new HttpError(409, 'already set up');
    const { email, name, password, account } = req.body ?? {};
    if (!isEmail(email)) throw new HttpError(400, 'valid email required');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new HttpError(400, `password min ${MIN_PASSWORD} chars`);
    const uid = db.tx(() => {
      const aid = db.run('INSERT INTO accounts (name) VALUES (?)', account || 'My Workspace').lastInsertRowid;
      const uid = db.run('INSERT INTO users (email, name, password_hash) VALUES (?,?,?)', email.toLowerCase(), name || '', hashPassword(password)).lastInsertRowid;
      db.run("INSERT INTO memberships (user_id, account_id, role) VALUES (?,?, 'owner')", uid, aid);
      return uid;
    });
    startSession(res, uid);
    return { ok: true };
  }, { auth: 'none' });

  r.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body ?? {};
    const em = String(email ?? '').toLowerCase();
    if (loginByIp.blocked(req.ip) || loginByEmail.blocked(em)) throw new HttpError(429, 'too many failed sign-in attempts, try again in 15 minutes');
    const u = db.get<any>('SELECT * FROM users WHERE email = ?', em);
    if (!u || !verifyPassword(String(password ?? ''), u.password_hash)) { loginByIp.fail(req.ip); loginByEmail.fail(em); throw new HttpError(401, 'wrong email or password'); }
    loginByEmail.reset(em);
    startSession(res, u.id);
    return { ok: true };
  }, { auth: 'none' });

  r.post('/api/auth/logout', (req, res) => {
    const t = parseCookies(String(req.headers.cookie ?? ''))[COOKIE];
    if (t) db.run('DELETE FROM sessions WHERE token = ?', sha256(t));
    res.setCookie(COOKIE, '', { maxAge: 0, secure });
    return { ok: true };
  }, { auth: 'none' });

  r.get('/api/me', (req) => {
    const a = req.auth!;
    const user = a.userId ? db.get<any>('SELECT id, email, name FROM users WHERE id = ?', a.userId) : null;
    const accounts = a.userId
      ? db.all('SELECT a.id, a.name, a.parent_id, m.role FROM memberships m JOIN accounts a ON a.id = m.account_id WHERE m.user_id = ? ORDER BY a.id', a.userId)
      : db.all('SELECT id, name, parent_id FROM accounts WHERE id = ?', a.accountId);
    const account = db.get('SELECT id, name, parent_id FROM accounts WHERE id = ?', a.accountId);
    return { user, account, accounts, role: a.role, via: a.via };
  });

  // sub-accounts: a new workspace owned by the caller, linked to current account
  r.post('/api/accounts', (req) => {
    const a = need(req, 'admin');
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw new HttpError(400, 'name required');
    if (!a.userId) throw new HttpError(403, 'sessions only');
    return db.tx(() => {
      const id = db.run('INSERT INTO accounts (name, parent_id) VALUES (?,?)', name, a.accountId).lastInsertRowid;
      db.run("INSERT INTO memberships (user_id, account_id, role) VALUES (?,?, 'owner')", a.userId, id);
      return { id, name, parent_id: a.accountId };
    });
  });

  r.get('/api/members', (req) =>
    db.all('SELECT u.id, u.email, u.name, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.account_id = ? ORDER BY u.id', req.auth!.accountId));

  r.post('/api/members', (req) => {
    const a = need(req, 'admin');
    const { email, name, password, role } = req.body ?? {};
    if (!isEmail(email)) throw new HttpError(400, 'valid email required');
    if (!['admin', 'editor', 'viewer'].includes(role)) throw new HttpError(400, 'role must be admin|editor|viewer');
    return db.tx(() => {
      let u = db.get<any>('SELECT * FROM users WHERE email = ?', email.toLowerCase());
      if (!u) {
        if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new HttpError(400, `password min ${MIN_PASSWORD} chars for new user`);
        const id = db.run('INSERT INTO users (email, name, password_hash) VALUES (?,?,?)', email.toLowerCase(), name || '', hashPassword(password)).lastInsertRowid;
        u = { id };
      }
      const existing = db.get<any>('SELECT role FROM memberships WHERE user_id = ? AND account_id = ?', u.id, a.accountId);
      if (existing?.role === 'owner') throw new HttpError(403, 'cannot change the owner');
      db.run('INSERT INTO memberships (user_id, account_id, role) VALUES (?,?,?) ON CONFLICT(user_id, account_id) DO UPDATE SET role = excluded.role', u.id, a.accountId, role);
      return { id: u.id, email, role };
    });
  });

  r.patch('/api/members/:userId', (req) => {
    const a = need(req, 'admin');
    const role = req.body?.role;
    if (!['admin', 'editor', 'viewer'].includes(role)) throw new HttpError(400, 'bad role');
    const cur = db.get<any>('SELECT role FROM memberships WHERE user_id = ? AND account_id = ?', req.params.userId, a.accountId);
    if (!cur) throw new HttpError(404, 'member not found');
    if (cur.role === 'owner') throw new HttpError(403, 'cannot change owner');
    db.run('UPDATE memberships SET role = ? WHERE user_id = ? AND account_id = ?', role, req.params.userId, a.accountId);
    return { ok: true };
  });

  r.delete('/api/members/:userId', (req) => {
    const a = need(req, 'admin');
    const cur = db.get<any>('SELECT role FROM memberships WHERE user_id = ? AND account_id = ?', req.params.userId, a.accountId);
    if (!cur) throw new HttpError(404, 'member not found');
    if (cur.role === 'owner') throw new HttpError(403, 'cannot remove owner');
    db.run('DELETE FROM memberships WHERE user_id = ? AND account_id = ?', req.params.userId, a.accountId);
    return { ok: true };
  });

  r.get('/api/api-keys', (req) => db.all('SELECT id, name, public_key, role, created_at, last_used_at FROM api_keys WHERE account_id = ?', req.auth!.accountId));
  r.post('/api/api-keys', (req) => {
    const a = need(req, 'admin');
    const pub = token(12), secret = token(24);
    const role: Role = ['viewer', 'editor', 'admin'].includes(req.body?.role) ? req.body.role : 'editor';
    const id = db.run('INSERT INTO api_keys (account_id, name, public_key, secret_hash, role) VALUES (?,?,?,?,?)', a.accountId, req.body?.name ?? '', pub, sha256(secret), role).lastInsertRowid;
    return { id, public_key: pub, secret_key: secret, role, note: 'secret is shown once' }; // secret is never stored in clear
  });
  r.delete('/api/api-keys/:id', (req) => { need(req, 'admin'); db.run('DELETE FROM api_keys WHERE id = ? AND account_id = ?', req.params.id, req.auth!.accountId); return { ok: true }; });

  // account settings: key/value (strings or JSON). Secret values (smtp.pass) are masked on read.
  r.get('/api/settings', (req) => {
    const o: Record<string, any> = {};
    for (const row of db.all<any>('SELECT key, value FROM settings WHERE account_id = ?', req.auth!.accountId)) {
      o[row.key] = row.key.endsWith('.pass') && row.value ? '********' : row.value;
    }
    return o;
  });
  r.put('/api/settings', (req) => {
    const a = need(req, 'admin');
    for (const [k, v] of Object.entries(req.body ?? {})) {
      if (typeof k !== 'string' || !/^[a-z0-9_.]+$/i.test(k)) continue;
      if (v === '********') continue; // masked, unchanged
      db.run('INSERT INTO settings (account_id, key, value) VALUES (?,?,?) ON CONFLICT(account_id, key) DO UPDATE SET value = excluded.value', a.accountId, k, v === null ? null : String(v));
    }
    return { ok: true };
  });
}

/** helper for modules: read one setting */
export function getSetting(ctx: Ctx, accountId: number, key: string, fallback = ''): string {
  return ctx.db.get<any>('SELECT value FROM settings WHERE account_id = ? AND key = ?', accountId, key)?.value ?? fallback;
}
