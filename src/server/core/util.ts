import { randomBytes, createHash, scryptSync, timingSafeEqual } from 'node:crypto';

export const token = (bytes = 18) => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const nowIso = () => new Date().toISOString().replace('T', ' ').slice(0, 19); // matches sqlite datetime('now') (UTC)
export const addSeconds = (s: number, from = Date.now()) => new Date(from + s * 1000).toISOString().replace('T', ' ').slice(0, 19);

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(pw, salt, 32).toString('hex')}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [, saltHex, hashHex] = stored.split('$');
  if (!saltHex || !hashHex) return false;
  const h = scryptSync(pw, Buffer.from(saltHex, 'hex'), 32);
  const want = Buffer.from(hashHex, 'hex');
  return h.length === want.length && timingSafeEqual(h, want);
}

export const isEmail = (s: unknown): s is string => typeof s === 'string' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s);
export const parseJson = <T = any>(s: string | null | undefined, fallback: T): T => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Counts failures per key (IP, email...) and blocks after `max` failures within `windowMs`. In memory only. */
export function makeFailLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  const live = (k: string) => { const h = hits.get(k); if (h && h.until < Date.now()) { hits.delete(k); return undefined; } return h; };
  return {
    blocked: (k: string) => (live(k)?.n ?? 0) >= max,
    fail: (k: string) => {
      const h = live(k) ?? { n: 0, until: Date.now() + windowMs };
      h.n++; hits.set(k, h);
      if (hits.size > 10000) for (const [key, v] of hits) if (v.until < Date.now()) hits.delete(key);
    },
    reset: (k: string) => { hits.delete(k); },
  };
}

/** Constant-time comparison of two strings (for secrets / hashes). */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
