import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useState } from 'react';
import './styles.css';
import { api, onUnauth, rank, setAccountId, getAccountId, items, toast } from './api';
import { AppContext, Badge, Button, Input, Loading, NavIcons, Toasts, useHash, errMsg, Menu, Modal, nav, useTableLabels } from './ui';
import { Dashboard } from './pages/dashboard';
import { ContactsPage } from './pages/contacts';
import { AudiencePage } from './pages/audience';
import { TemplatesPage } from './pages/templates';
import { EditorPage } from './pages/editor';
import { CampaignsPage } from './pages/campaigns';
import { AutomationsPage } from './pages/automations';
import { InboxPage } from './pages/inbox';
import { DeveloperPage } from './pages/developer';
import { SettingsPage } from './pages/settings';

function AuthScreen({ needsSetup, onDone }: { needsSetup: boolean; onDone: () => void }) {
  const [f, setF] = useState({ email: '', name: '', password: '', account: '' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const set = (k: string) => (v: string) => setF({ ...f, [k]: v });
  const submit = async (e: any) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      if (needsSetup) await api.post('/api/auth/setup', { email: f.email, name: f.name, password: f.password, account: f.account || undefined });
      else await api.post('/api/auth/login', { email: f.email, password: f.password });
      onDone();
    } catch (e2) { setErr(errMsg(e2)); } finally { setBusy(false); }
  };
  return (
    <div className="auth"><form className="card col" onSubmit={submit} style={{ gap: 14 }}>
      <h1 className="auth-logo"><img src="/assets/icon-64.png" width={44} height={44} alt="" /><span>Mail<span className="logo-forge">forge</span></span></h1>
      <div className="muted">{needsSetup ? 'Welcome. Create the owner account to get started. Everything stays on this machine.' : 'Sign in to your workspace.'}</div>
      {needsSetup && <Input label="Your name" value={f.name} onChange={set('name')} autoComplete="name" />}
      {needsSetup && <Input label="Workspace name" value={f.account} onChange={set('account')} placeholder="My Workspace" />}
      <Input label="Email" type="email" required value={f.email} onChange={set('email')} autoComplete="username" />
      <Input label="Password" type="password" required minLength={8} value={f.password} onChange={set('password')} autoComplete={needsSetup ? 'new-password' : 'current-password'} hint={needsSetup ? 'At least 8 characters' : undefined} />
      {err && <div className="err" role="alert">{err}</div>}
      <Button variant="primary" type="submit" disabled={busy}>{busy ? 'Please wait…' : needsSetup ? 'Create account' : 'Sign in'}</Button>
    </form></div>);
}

const NAV: [string, string, string][] = [
  ['/', 'Dashboard', 'dashboard'], ['/contacts', 'Contacts', 'contacts'], ['/audience', 'Audiences', 'audience'], ['/templates', 'Templates', 'templates'],
  ['/campaigns', 'Campaigns', 'campaigns'], ['/automations', 'Automations', 'automations'], ['/inbox', 'Local inbox', 'inbox'],
  ['/developer', 'Developer', 'developer'], ['/settings', 'Settings', 'settings'],
];

function Route({ hash }: { hash: string }) {
  const seg = hash.split('?')[0].split('/').filter(Boolean);
  const [a, b, c] = seg;
  if (!a) return <Dashboard />;
  if (a === 'contacts') return <ContactsPage />;
  if (a === 'audience') return <AudiencePage tab={b} />;
  if (a === 'templates' && b && b !== 'gallery' && b !== 'pages') return <EditorPage kind="template" id={Number(b)} />;
  if (a === 'templates') return <TemplatesPage tab={b} />;
  if (a === 'pages' && b) return <EditorPage kind="page" id={Number(b)} />;
  if (a === 'campaigns') return <CampaignsPage id={b} mode={c} />;
  if (a === 'automations') return <AutomationsPage id={b} />;
  if (a === 'inbox') return <InboxPage id={b} />;
  if (a === 'developer') return <DeveloperPage tab={b} />;
  if (a === 'settings') return <SettingsPage tab={b} />;
  return <div className="card card-b col"><h1>Page not found</h1><p className="muted">This screen does not exist. Check the address, or go back to the dashboard.</p><div><a className="btn primary" href="#/">Back to dashboard</a></div></div>;
}

function App() {
  const [boot, setBoot] = useState<'loading' | 'setup' | 'login' | 'ready' | 'down'>('loading');
  const [me, setMe] = useState<any>(null);
  const [settings, setSettings] = useState<Record<string, any>>({});
  const [theme, setThemeState] = useState(() => { try { return localStorage.getItem('mf_theme') || 'auto'; } catch { return 'auto'; } });
  const [showAcc, setShowAcc] = useState(false);
  const [navOpen, setNavOpen] = useState(false); // phone menu (slide-in sidebar)
  const hash = useHash();
  useTableLabels();
  useEffect(() => { setNavOpen(false); }, [hash]);
  useEffect(() => { if (!navOpen) return; const k = (e: KeyboardEvent) => e.key === 'Escape' && setNavOpen(false); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [navOpen]);

  const setTheme = (t: string) => { setThemeState(t); try { localStorage.setItem('mf_theme', t); } catch { /* ignore */ } };
  useEffect(() => { const r = document.documentElement; if (theme === 'auto') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', theme); }, [theme]);

  const load = useCallback(async () => {
    try {
      const st = await api.get('/api/auth/status');
      if (st.needsSetup) { setBoot('setup'); return; }
    } catch { setBoot('down'); return; }
    try {
      const m = await api.get('/api/me');
      const ids = (m.accounts ?? []).map((a: any) => a.id);
      const want = getAccountId();
      if (want && ids.length && !ids.includes(want)) setAccountId(0);
      setMe(m); setBoot('ready');
      if (/^#\/(login|setup)/.test(location.hash)) location.hash = '#/';
      api.get('/api/settings').then(setSettings).catch(() => setSettings({}));
    } catch { setBoot('login'); }
  }, []);
  useEffect(() => { onUnauth(() => { setMe(null); setBoot((b) => (b === 'ready' ? 'login' : b)); }); load(); }, [load]);

  if (boot === 'loading') return <><Loading /><Toasts /></>;
  if (boot === 'down') return <div className="auth"><div className="card col"><h1>Server unreachable</h1><div className="muted">Could not reach the Mailforge API.</div><Button variant="primary" onClick={() => { setBoot('loading'); load(); }}>Retry</Button></div></div>;
  if (boot === 'setup' || boot === 'login') return <><AuthScreen needsSetup={boot === 'setup'} onDone={() => { setBoot('loading'); load(); }} /><Toasts /></>;

  const role: string = me?.role ?? 'viewer';
  const ctx = {
    me, role, canEdit: rank[role] >= 1, isAdmin: rank[role] >= 2, accountId: me?.account?.id ?? 0, settings, theme, setTheme,
    refresh: load, reloadSettings: () => api.get('/api/settings').then(setSettings).catch(() => {}),
    switchAccount: (id: number) => { setAccountId(id); location.hash = '#/'; location.reload(); },
    logout: async () => { try { await api.post('/api/auth/logout'); } catch { /* ignore */ } setMe(null); setBoot('login'); },
  };
  const local = (settings['delivery.mode'] || 'local') !== 'relay';
  const accounts: any[] = me?.accounts ?? [];
  const cur = '/' + (hash.split('/')[1] || '');
  const full = /^\/(templates|pages)\/\d+/.test(hash) || /^\/automations\/\d+/.test(hash);

  return (
    <AppContext.Provider value={ctx}>
      <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
        <header className="mtop">
          <button type="button" className="mtop-btn" aria-label={navOpen ? 'Close menu' : 'Open menu'} aria-expanded={navOpen} onClick={() => setNavOpen(!navOpen)}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">{navOpen ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}</svg>
          </button>
          <a className="mtop-brand" href="#/"><img src="/assets/icon-64.png" width={26} height={26} alt="" /><span>Mail<b className="logo-forge">forge</b></span></a>
          <span className="mtop-page">{NAV.find(([p]) => p === cur)?.[1] ?? ''}</span>
        </header>
        {navOpen && <div className="side-backdrop" onClick={() => setNavOpen(false)} aria-hidden="true" />}
        <aside className="side" aria-label="Main navigation">
          <div className="brand"><img src="/assets/icon-64.png" width={30} height={30} alt="" /><span>Mail<b className="logo-forge">forge</b></span></div>
          <button className="ws" onClick={() => setShowAcc(true)} aria-label="Switch workspace">
            <span className="avatar" style={{ borderRadius: 6 }}>{(me?.account?.name ?? '?').slice(0, 1).toUpperCase()}</span>
            <div className="grow"><b style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{me?.account?.name}</b><small>{role} · switch ▾</small></div>
          </button>
          <nav className="nav">
            {NAV.map(([p, l, ic]) => <a key={p} href={'#' + p} title={l} className={cur === p ? 'on' : ''} aria-current={cur === p ? 'page' : undefined} onClick={() => setNavOpen(false)}>{NavIcons[ic]}<span className="lbl">{l}</span></a>)}
          </nav>
          <div className="foot">
            <span className="avatar">{(me?.user?.name || me?.user?.email || '?').slice(0, 1).toUpperCase()}</span>
            <div className="who grow" style={{ minWidth: 0, fontSize: 12 }}><div style={{ color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis' }}>{me?.user?.name || me?.user?.email || 'API key'}</div></div>
            <Menu label="⋯" items={[[`Theme: ${theme === 'auto' ? 'auto' : theme}  (click to cycle)`, () => setTheme(theme === 'auto' ? 'dark' : theme === 'dark' ? 'light' : 'auto')], ['Sign out', ctx.logout]]} />
          </div>
        </aside>
        <main className="main">
          {local && <div className="banner" role="status"><span><b>Local mode:</b> emails stay on this machine<span className="banner-long">. They appear in the <a href="#/inbox">Local inbox</a></span>.</span><a className="right" href="#/settings/delivery">Configure relay</a></div>}
          <div className={full ? 'page full' : 'page'} style={full ? { flex: 1, minHeight: 0 } : undefined}><Route hash={hash} /></div>
        </main>
      </div>
      {showAcc && <Modal title="Workspaces" onClose={() => setShowAcc(false)}>
        {accounts.map((a) => <button key={a.id} className="btn" style={{ justifyContent: 'flex-start' }} onClick={() => ctx.switchAccount(a.id)}>
          <span className="avatar" style={{ borderRadius: 6 }}>{a.name.slice(0, 1).toUpperCase()}</span><b>{a.name}</b>{a.parent_id ? <Badge>sub-account</Badge> : null}<span className="right"><Badge kind={a.id === me?.account?.id ? 'hot' : ''}>{a.role ?? ''}{a.id === me?.account?.id ? ' · current' : ''}</Badge></span></button>)}
        <div className="muted sm">Create sub-accounts under Settings → Sub-accounts.</div>
      </Modal>}
      <Toasts />
    </AppContext.Provider>);
}

void items; void toast; void nav;
createRoot(document.getElementById('root')!).render(<App />);
