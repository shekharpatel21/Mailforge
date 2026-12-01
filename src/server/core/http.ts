import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize, sep } from 'node:path';
import { HttpError, ROLE_RANK } from './types.ts';
import type { Handler, Req, Res, Router, RouteOpts, Ctx, Role } from './types.ts';

interface Route { method: string; re: RegExp; keys: string[]; handler: Handler; opts: RouteOpts }

export function createRouter(): Router & { routes: Route[] } {
  const routes: Route[] = [];
  const add = (method: string, pattern: string, handler: Handler, opts: RouteOpts = {}) => {
    const keys: string[] = [];
    const src = pattern
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/:([A-Za-z_]+)\*/g, (_m, k) => { keys.push(k); return '(.+)'; })
      .replace(/:([A-Za-z_]+)/g, (_m, k) => { keys.push(k); return '([^/]+)'; });
    routes.push({ method: method.toUpperCase(), re: new RegExp('^' + src + '/?$'), keys, handler, opts });
  };
  const r: any = { routes, add };
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) r[m] = (p: string, h: Handler, o?: RouteOpts) => add(m, p, h, o);
  return r;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.gif': 'image/gif',
};

// The app UI only runs its own bundled script. Email HTML shown inside it is in sandboxed iframes.
export const APP_CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https:", "img-src * data: blob:", "font-src * data:",
  "connect-src 'self'", "frame-src 'self' blob: data:", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'",
].join('; ');

/** True when a cookie-authenticated request comes from another website (CSRF). API keys are not affected. */
function crossSite(raw: http.IncomingMessage): boolean {
  if (String(raw.headers['sec-fetch-site'] ?? '') === 'cross-site') return true;
  const origin = String(raw.headers.origin ?? '');
  if (!origin) return false;
  try { return new URL(origin).host !== String(raw.headers.host ?? ''); } catch { return true; }
}

function makeRes(raw: http.ServerResponse): Res {
  const res: Res = {
    raw, sent: false,
    send(status, body, headers = {}) {
      if (res.sent) return;
      res.sent = true;
      raw.writeHead(status, headers);
      raw.end(body);
    },
    json(data, status = 200) { res.send(status, JSON.stringify(data), { 'content-type': 'application/json; charset=utf-8' }); },
    text(s, status = 200, ct = 'text/plain; charset=utf-8') { res.send(status, s, { 'content-type': ct }); },
    html(s, status = 200) { res.send(status, s, { 'content-type': 'text/html; charset=utf-8' }); },
    redirect(url, status = 302) { res.send(status, '', { location: url }); },
    setCookie(name, value, o = {}) {
      const prev = raw.getHeader('set-cookie');
      const c = `${name}=${encodeURIComponent(value)}; Path=${o.path ?? '/'}; HttpOnly; SameSite=Lax${o.maxAge !== undefined ? `; Max-Age=${o.maxAge}` : ''}${o.secure ? '; Secure' : ''}`;
      raw.setHeader('set-cookie', prev ? [...(Array.isArray(prev) ? prev : [String(prev)]), c] : [c]);
    },
  };
  return res;
}

async function readBody(raw: http.IncomingMessage, limit = 50 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of raw) {
    n += c.length;
    if (n > limit) throw new HttpError(413, 'body too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

function parseBody(buf: Buffer, ct: string): any {
  if (!buf.length) return undefined;
  const s = buf.toString('utf8');
  if (ct.includes('json')) { try { return JSON.parse(s); } catch { throw new HttpError(400, 'invalid JSON body'); } }
  if (ct.includes('x-www-form-urlencoded')) {
    const o: Record<string, any> = {};
    for (const [k, v] of new URLSearchParams(s)) o[k] = k in o ? [].concat(o[k], v as any) : v;
    return o;
  }
  if (ct.startsWith('text/')) return s;
  return undefined; // use rawBody
}

export function startHttp(ctx: Ctx, router: ReturnType<typeof createRouter>, resolveAuth: (req: Req) => Req['auth']) {
  const server = http.createServer(async (raw, rawRes) => {
    const res = makeRes(rawRes);
    rawRes.setHeader('x-content-type-options', 'nosniff');
    rawRes.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
    try {
      const url = new URL(raw.url ?? '/', 'http://x');
      const method = (raw.method ?? 'GET').toUpperCase();
      const path = decodeURIComponent(url.pathname);
      let route: Route | undefined; let params: Record<string, string> = {};
      for (const r of router.routes) {
        if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) continue;
        const m = r.re.exec(path);
        if (m) { route = r; r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1]))); break; }
      }
      if (!route) {
        if ((method === 'GET' || method === 'HEAD') && serveStatic(ctx, path, res)) return;
        throw new HttpError(404, 'not found');
      }
      const body = ['GET', 'HEAD'].includes(method) ? Buffer.alloc(0) : await readBody(raw);
      const req: Req = {
        method, path, query: url.searchParams, params, headers: raw.headers, rawBody: body,
        body: parseBody(body, String(raw.headers['content-type'] ?? '')),
        ip: raw.socket.remoteAddress ?? '', auth: null, raw,
      };
      if ((route.opts.auth ?? 'required') === 'required') {
        req.auth = resolveAuth(req);
        if (!req.auth) throw new HttpError(401, 'authentication required');
        if (req.auth.via === 'session' && !['GET', 'HEAD', 'OPTIONS'].includes(method) && crossSite(raw)) throw new HttpError(403, 'cross-site request blocked');
        const need: Role = route.opts.role ?? (method === 'GET' || method === 'HEAD' ? 'viewer' : 'editor');
        if (ROLE_RANK[req.auth.role] < ROLE_RANK[need]) throw new HttpError(403, `requires role ${need}`);
      } else {
        req.auth = resolveAuth(req); // optional
      }
      const out = await route.handler(req, res);
      if (!res.sent) {
        if (out === undefined) res.send(204, '');
        else res.json(out);
      }
    } catch (e: any) {
      if (res.sent) return;
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) ctx.log('http error', e?.stack ?? e);
      // never leak internal details (paths, SQL) to the client; they are in the server log
      res.json({ error: status === 500 ? 'internal server error' : e?.message ?? 'error' }, status);
    }
  });
  return server;
}

function serveStatic(ctx: Ctx, path: string, res: Res): boolean {
  const root = ctx.config.publicDir;
  if (!existsSync(root)) return false;
  let file = normalize(join(root, path));
  if (file !== root && !file.startsWith(root.endsWith(sep) ? root : root + sep)) return false;
  if (!existsSync(file) || statSync(file).isDirectory()) {
    // SPA fallback for UI routes only
    if (/^\/(api|v3|v3\.1|t|f|p|confirm|preferences|unsubscribe)(\/|$)/.test(path) || extname(path)) return false;
    file = join(root, 'index.html');
    if (!existsSync(file)) return false;
  }
  const headers: Record<string, string> = { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' };
  if (extname(file) === '.html') { headers['content-security-policy'] = APP_CSP; headers['x-frame-options'] = 'DENY'; }
  res.send(200, readFileSync(file), headers);
  return true;
}
