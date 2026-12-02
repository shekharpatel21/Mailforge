import { useCallback, useEffect, useLayoutEffect, useRef, useState, createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type React from 'react';
import { ApiError, onToast, toast } from './api';

export const I = {
  forge: <svg width="26" height="26" viewBox="0 0 32 32"><defs><linearGradient id="fg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffa94d"/><stop offset="1" stopColor="#e8590c"/></linearGradient></defs><path d="M3 9h22c0 4-3 6-7 6v3h5v4H9v-4h5v-3C9 15 5 13 3 9z" fill="url(#fg)"/><path d="M25 9h4c-1 2-2 3-4 3z" fill="#ffa94d"/><path d="M24 2l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" fill="#ffd8a8"/></svg>,
  empty: <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4M12 11v10"/></svg>,
};
const ico = (d: string) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
export const NavIcons: Record<string, ReactNode> = {
  dashboard: ico('M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z'),
  contacts: ico('M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8M22 21v-2a4 4 0 00-3-3.9M16 3.1a4 4 0 010 7.8'),
  audience: ico('M4 6h16M4 12h16M4 18h10'),
  templates: ico('M4 4h16v16H4zM4 9h16M9 9v11'),
  campaigns: ico('M22 2L11 13M22 2l-7 20-4-9-9-4z'),
  automations: ico('M6 3v6M6 15v6M18 9v6M6 9a3 3 0 100-.01M6 21a3 3 0 100-.01M18 3a3 3 0 100-.01M18 21a3 3 0 100-.01M9 6h6M9 18h6'),
  inbox: ico('M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13L22 12v7H2v-7z'),
  developer: ico('M16 18l6-6-6-6M8 6l-6 6 6 6'),
  settings: ico('M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z'),
};

export const errMsg = (e: any) => (e instanceof ApiError ? e.message : e?.message ?? String(e));

// ---------- data hook ----------
export function useAsync<T>(fn: () => Promise<T>, deps: any[] = []) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const seq = useRef(0);
  const run = useCallback(() => {
    const my = ++seq.current;
    setState((s) => ({ data: s.data, loading: true }));
    fn().then((data) => { if (my === seq.current) setState({ data, loading: false }); })
      .catch((e) => { if (my === seq.current) setState({ error: errMsg(e), loading: false }); });
    // eslint-disable-next-line
  }, deps);
  useEffect(() => { run(); }, [run]);
  return { ...state, reload: run };
}

export function useDebounced<T>(v: T, ms = 300): T {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

/** run an async action with toast on error */
export async function act<T>(fn: () => Promise<T>, okMsg?: string): Promise<T | undefined> {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; }
  catch (e) { toast(errMsg(e), 'error'); return undefined; }
}

// ---------- layout bits ----------
export function Loading() { return <div className="loading" role="status" aria-label="Loading"><span className="spin" /></div>; }
export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return <div className="err" role="alert"><span className="grow">Could not load: {error}</span>{onRetry && <Button size="sm" onClick={onRetry}>Retry</Button>}</div>;
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty">{I.empty}<div><b>{title}</b></div><div className="mt">{children}</div></div>;
}
/** Renders loading / error / data states */
export function Async<T>({ q, children, empty }: { q: { data?: T; error?: string; loading: boolean; reload: () => void }; children: (d: T) => ReactNode; empty?: (d: T) => boolean }) {
  if (q.error && q.data === undefined) return <ErrorBox error={q.error} onRetry={q.reload} />;
  if (q.data === undefined) return <Loading />;
  void empty;
  return <>{children(q.data)}</>;
}

export function Button({ variant, size, icon, children, ...p }: any) {
  return <button type="button" {...p} className={`btn ${variant ?? ''} ${size ?? ''} ${icon ? 'icon' : ''} ${p.className ?? ''}`}>{children}</button>;
}
export function Badge({ kind, children }: { kind?: string; children: ReactNode }) { return <span className={`badge ${kind ?? ''}`}>{children}</span>; }
const STATUS_KIND: Record<string, string> = { active: 'ok', subscribed: 'ok', delivered: 'ok', sent: 'ok', verified: 'ok', completed: 'ok', published: 'ok', approved: 'info', open: 'info', click: 'hot', pending: 'warn', queued: 'warn', draft: '', paused: 'warn', scheduled: 'info', sending: 'hot', unsubscribed: 'warn', bounced: 'bad', bounce: 'bad', failed: 'bad', blocked: 'bad', canceled: '', sandbox: 'info', running: 'hot', waiting: 'warn', pending_approval: 'warn', spam: 'bad', unsub: 'warn' };
export const StatusBadge = ({ s }: { s: string }) => <Badge kind={STATUS_KIND[s]}>{String(s ?? '').replace('_', ' ')}</Badge>;

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="f">{label}{children}{hint && <span className="hint">{hint}</span>}</label>;
}
export function Input({ label, hint, value, onChange, ...p }: any) {
  const el = <input className="inp" value={value ?? ''} onChange={(e) => onChange?.(e.target.value)} {...p} />;
  return label ? <Field label={label} hint={hint}>{el}</Field> : el;
}
export function Area({ label, hint, value, onChange, code, rows = 4, ...p }: any) {
  const el = <textarea className={`inp ${code ? 'code' : ''}`} rows={rows} value={value ?? ''} onChange={(e) => onChange?.(e.target.value)} {...p} />;
  return label ? <Field label={label} hint={hint}>{el}</Field> : el;
}
export function Select({ label, hint, value, onChange, options, ...p }: any) {
  const el = (
    <select className="inp" value={value ?? ''} onChange={(e) => onChange?.(e.target.value)} {...p}>
      {options.map((o: any) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return <option key={v} value={v}>{l}</option>; })}
    </select>);
  return label ? <Field label={label} hint={hint}>{el}</Field> : el;
}
export function Check({ label, checked, onChange, ...p }: any) {
  return <label className="chk"><input type="checkbox" checked={!!checked} onChange={(e) => onChange?.(e.target.checked)} {...p} />{label}</label>;
}

export function Modal({ title, onClose, children, footer, size }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; size?: 'wide' | 'xl' }) {
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${size ?? ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-h"><span className="grow">{title}</span><Button variant="ghost" icon onClick={onClose} aria-label="Close">✕</Button></div>
        <div className="modal-b">{children}</div>
        {footer && <div className="modal-f">{footer}</div>}
      </div>
    </div>);
}
export function Drawer({ title, onClose, children, footer }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  return (
    <>
      <div className="overlay" style={{ background: 'rgba(10,14,20,.3)' }} onMouseDown={onClose} />
      <aside className="drawer" role="dialog" aria-label="Details">
        <div className="modal-h"><span className="grow">{title}</span><Button variant="ghost" icon onClick={onClose} aria-label="Close">✕</Button></div>
        <div className="modal-b">{children}</div>
        {footer && <div className="modal-f">{footer}</div>}
      </aside>
    </>);
}
export function Confirm({ title, text, onYes, onNo, yes = 'Delete' }: { title: string; text: string; onYes: () => void; onNo: () => void; yes?: string }) {
  return <Modal title={title} onClose={onNo} footer={<><Button onClick={onNo}>Cancel</Button><Button variant="primary" onClick={onYes}>{yes}</Button></>}><div>{text}</div></Modal>;
}
export function Tabs({ tabs, value, onChange }: { tabs: [string, ReactNode][]; value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLDivElement>(null); const [more, setMore] = useState('');
  const check = useCallback(() => { const el = ref.current; if (!el) return; const l = el.scrollLeft > 2, r = el.scrollLeft + el.clientWidth < el.scrollWidth - 2; setMore(l && r ? 'more-l more-r' : l ? 'more-l' : r ? 'more-r' : ''); }, []);
  useEffect(() => { const el = ref.current; const on = el?.querySelector<HTMLElement>('[aria-selected=true]'); if (el && on && (on.offsetLeft < el.scrollLeft || on.offsetLeft + on.offsetWidth > el.scrollLeft + el.clientWidth)) el.scrollLeft = on.offsetLeft - 16; check(); }, [value, check]);
  useEffect(() => { window.addEventListener('resize', check); return () => window.removeEventListener('resize', check); }, [check]);
  return <div className={`tabs ${more}`} role="tablist" ref={ref} onScroll={check}>{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={k === value} className={k === value ? 'on' : ''} onClick={() => onChange(k)}>{l}</button>)}</div>;
}

/**
 * Copies each table column header into its cells (data-label) so phones can show tables as
 * labelled cards (see "stacked tables" in styles.css). Runs for every table the app renders.
 */
export function useTableLabels() {
  useEffect(() => {
    let raf = 0;
    const run = () => {
      raf = 0;
      Array.from(document.querySelectorAll('table.t')).forEach((t) => {
        const heads = Array.from(t.querySelectorAll(':scope > thead th')).map((th) => (th.textContent ?? '').trim());
        if (!heads.length) return;
        Array.from(t.querySelectorAll(':scope > tbody > tr')).forEach((tr) => {
          Array.from((tr as HTMLTableRowElement).cells).forEach((td, i) => { const l = heads[i] ?? ''; if (td.getAttribute('data-label') !== l) td.setAttribute('data-label', l); });
        });
      });
    };
    const mo = new MutationObserver(() => { if (!raf) raf = requestAnimationFrame(run); });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    run();
    return () => { mo.disconnect(); if (raf) cancelAnimationFrame(raf); };
  }, []);
}
export function Pager({ page, limit, total, onPage }: { page: number; limit: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  return <div className="pager"><span>{total} total</span><Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Prev</Button><span>Page {page} / {pages}</span><Button size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button></div>;
}
export function PageHead({ title, children, sub }: { title: string; children?: ReactNode; sub?: ReactNode }) {
  return <div className="page-h"><div className="grow"><h1>{title}</h1>{sub && <div className="muted">{sub}</div>}</div><div className="row wrap">{children}</div></div>;
}
export function Menu({ label, items, disabled }: { label: ReactNode; items: [string, () => void][]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties>({ visibility: 'hidden' });
  const ref = useRef<HTMLDivElement>(null); const mref = useRef<HTMLDivElement>(null);
  // place the menu with position:fixed next to its button, flipping up / left so it always stays on screen
  useLayoutEffect(() => {
    if (!open) return;
    const b = ref.current?.getBoundingClientRect(); const m = mref.current; if (!b || !m) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.min(Math.max(200, b.width, m.scrollWidth), vw - 16); const h = m.offsetHeight;
    const left = Math.min(Math.max(8, b.right - w), vw - w - 8);
    const up = vh - b.bottom < h + 12 && b.top > vh - b.bottom;
    setPos(up ? { left, width: w, bottom: vh - b.top + 4, maxHeight: b.top - 12 } : { left, width: w, top: b.bottom + 4, maxHeight: vh - b.bottom - 12 });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { const t = e.target as Node; if (!ref.current?.contains(t) && !mref.current?.contains(t)) setOpen(false); };
    const away = (e: Event) => { if (!mref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', out); document.addEventListener('touchstart', out); window.addEventListener('resize', away); window.addEventListener('scroll', away, true); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('touchstart', out); window.removeEventListener('resize', away); window.removeEventListener('scroll', away, true); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <div className="pop" ref={ref}>
      <Button disabled={disabled} onClick={() => { setPos({ visibility: 'hidden' }); setOpen(!open); }} aria-haspopup="menu" aria-expanded={open}>{label} ▾</Button>
      {open && <div className="menu menu-fixed" role="menu" ref={mref} style={pos}>{items.map(([l, f]) => <button key={l} role="menuitem" onClick={() => { setOpen(false); f(); }}>{l}</button>)}</div>}
    </div>);
}

export function Toasts() {
  const [list, setList] = useState<{ id: number; msg: string; kind: string }[]>([]);
  useEffect(() => onToast((msg, kind) => {
    const id = Math.random();
    setList((l) => [...l, { id, msg, kind }]);
    setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3000);
  }), []);
  return <div className="toasts" aria-live="polite">{list.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>)}</div>;
}

export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); }
  catch {
    const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); toast('Copied'); } catch { toast('Copy failed', 'error'); }
    t.remove();
  }
}
export function CopyBox({ text }: { text: string }) {
  return <div className="copybox"><pre>{text}</pre><Button size="sm" onClick={() => copy(text)}>Copy</Button></div>;
}

// ---------- app context ----------
export interface AppCtx { me: any; role: string; canEdit: boolean; isAdmin: boolean; accountId: number; settings: Record<string, any>; refresh: () => void; reloadSettings: () => void; switchAccount: (id: number) => void; logout: () => void; theme: string; setTheme: (t: string) => void }
export const AppContext = createContext<AppCtx>(null as any);
export const useApp = () => useContext(AppContext);

// ---------- routing (hash) ----------
export function useHash(): string {
  const [h, setH] = useState(() => location.hash.slice(1) || '/');
  useEffect(() => { const f = () => setH(location.hash.slice(1) || '/'); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  return h;
}
export const nav = (p: string) => { location.hash = p; };

export const fmtDate = (s?: string | null) => (s ? String(s).replace('T', ' ').slice(0, 16) : '–');
export const pct = (n: number) => (isFinite(n) ? (n <= 1 ? (n * 100).toFixed(1) : n.toFixed(1)) + '%' : '–');
export const num = (n: any) => (typeof n === 'number' ? n.toLocaleString() : n ?? '–');
export const parse = (v: any, fb: any = {}) => { if (v && typeof v === 'object') return v; try { return v ? JSON.parse(v) : fb; } catch { return fb; } };
export const uid = () => Math.random().toString(36).slice(2, 9);
