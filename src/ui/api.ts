// Typed-ish REST client for the Mailforge API (see docs/SPEC.md).
export class ApiError extends Error {
  status: number; data: any;
  constructor(status: number, message: string, data?: any) { super(message); this.status = status; this.data = data; }
}

const KEY = 'mf_account';
export function getAccountId(): number {
  try { return Number(localStorage.getItem(KEY) || 0) || 0; } catch { return 0; }
}
export function setAccountId(id: number) {
  try { localStorage.setItem(KEY, String(id)); } catch { /* storage may be blocked */ }
}

type Listener = (msg: string, kind: 'ok' | 'error') => void;
const toastListeners = new Set<Listener>();
export const onToast = (fn: Listener) => { toastListeners.add(fn); return () => { toastListeners.delete(fn); }; };
export const toast = (msg: string, kind: 'ok' | 'error' = 'ok') => toastListeners.forEach((f) => f(msg, kind));
let unauthHandler: (() => void) | null = null;
export const onUnauth = (fn: () => void) => { unauthHandler = fn; };

export async function raw(method: string, path: string, body?: any): Promise<{ status: number; ok: boolean; data: any; text: string }> {
  const headers: Record<string, string> = {};
  const aid = getAccountId();
  if (aid) headers['X-Account-Id'] = String(aid);
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (typeof body === 'string') { payload = body; headers['Content-Type'] = 'text/plain'; }
    else { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  }
  const res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
  const text = await res.text();
  let data: any = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { status: res.status, ok: res.ok, data, text };
}

async function call<T = any>(method: string, path: string, body?: any, quiet = false): Promise<T> {
  let r;
  try { r = await raw(method, path, body); }
  catch (e: any) { throw new ApiError(0, 'Network error: ' + (e?.message ?? e)); }
  if (!r.ok) {
    const msg = (r.data && typeof r.data === 'object' && (r.data.error || r.data.message)) || (typeof r.data === 'string' && r.data.slice(0, 200)) || `HTTP ${r.status}`;
    if (r.status === 401 && !path.startsWith('/api/auth/') && unauthHandler) unauthHandler();
    throw new ApiError(r.status, String(msg), r.data);
  }
  return r.data as T;
}

export const qs = (o: Record<string, any>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? '?' + s : '';
};

export const api = {
  get: <T = any>(p: string) => call<T>('GET', p),
  post: <T = any>(p: string, b?: any) => call<T>('POST', p, b ?? {}),
  put: <T = any>(p: string, b?: any) => call<T>('PUT', p, b ?? {}),
  patch: <T = any>(p: string, b?: any) => call<T>('PATCH', p, b ?? {}),
  del: <T = any>(p: string) => call<T>('DELETE', p),
};

/** Normalise list responses: {items,total} | array | {Data} */
export function items<T = any>(d: any): T[] {
  if (Array.isArray(d)) return d;
  if (d && Array.isArray(d.items)) return d.items;
  if (d && Array.isArray(d.Data)) return d.Data;
  return [];
}
export const totalOf = (d: any) => (d && typeof d.total === 'number' ? d.total : items(d).length);

export async function download(path: string, filename: string) {
  const headers: Record<string, string> = {};
  const aid = getAccountId();
  if (aid) headers['X-Account-Id'] = String(aid);
  const res = await fetch(path, { headers, credentials: 'same-origin' });
  if (!res.ok) throw new ApiError(res.status, `Download failed (HTTP ${res.status})`);
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export const rank: Record<string, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };

// ---- minimal entity types (loose on purpose: other modules evolve in parallel) ----
export interface Contact { id: number; email: string; name: string; status: string; props: Record<string, any>; created_at: string; updated_at: string; lists?: { id: number; name: string; status: string }[] }
export interface ListT { id: number; name: string; double_opt_in: number; counts?: { subscribed: number; pending: number; unsubscribed: number }; subscribed?: number }
export interface Block { id: string; type: string; props: Record<string, any>; children?: Block[][] }
export interface Design { version: 1; settings: Record<string, any>; blocks: Block[] }
