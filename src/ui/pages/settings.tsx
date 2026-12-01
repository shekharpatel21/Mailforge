import { useEffect, useState } from 'react';
import { api, items, toast } from '../api';
import { Async, Badge, Button, Check, Confirm, CopyBox, Empty, Input, Modal, PageHead, Select, StatusBadge, Tabs, act, errMsg, fmtDate, nav, parse, useApp, useAsync } from '../ui';
import { HelpButton } from '../guides';
import { Domains } from './domains';

const TABS: [string, string][] = [['delivery', 'Delivery'], ['senders', 'Senders'], ['domains', 'Domains'], ['team', 'Team'], ['accounts', 'Sub-accounts'], ['general', 'General']];
export function SettingsPage({ tab }: { tab?: string }) {
  const t = tab || 'delivery';
  return <><PageHead title="Settings"><HelpButton topic={'settings-' + t} label={'How to: ' + (TABS.find((x) => x[0] === t)?.[1] ?? '')} /></PageHead><Tabs tabs={TABS} value={t} onChange={(v) => nav('/settings/' + v)} />
    {t === 'delivery' && <Delivery />}{t === 'senders' && <Senders />}{t === 'domains' && <Domains />}{t === 'team' && <Team />}{t === 'accounts' && <SubAccounts />}{t === 'general' && <General />}</>;
}

const PRESETS: [string, string, { host: string; port: string; secure: string }?][] = [
  ['gmail', 'Gmail', { host: 'smtp.gmail.com', port: '587', secure: 'starttls' }],
  ['outlook', 'Outlook / Office 365', { host: 'smtp.office365.com', port: '587', secure: 'starttls' }],
  ['ses', 'Amazon SES', { host: 'email-smtp.us-east-1.amazonaws.com', port: '587', secure: 'starttls' }],
  ['zoho', 'Zoho', { host: 'smtp.zoho.com', port: '465', secure: 'tls' }],
  ['brevo', 'Brevo / generic relay', { host: 'smtp-relay.brevo.com', port: '587', secure: 'starttls' }],
  ['mailtrap', 'Mailtrap', { host: 'sandbox.smtp.mailtrap.io', port: '2525', secure: 'starttls' }],
  ['custom', 'Custom'],
];
const MASK = '********';

function TestResult({ r }: { r: any }) {
  if (!r) return null;
  const ok = r.ok ?? (r.status && !r.error && ['sent', 'delivered'].includes(r.status));
  return <div className={ok ? 'ok-box' : 'err'} role={ok ? 'status' : 'alert'} data-testid="smtp-result" style={{ display: 'block', padding: 12, borderRadius: 8, border: `1px solid ${ok ? 'var(--ok, #2f9e44)' : 'var(--bad, #e03131)'}` }}>
    <b>{ok ? (r.status ? `Test email ${r.status}${r.from ? ` (from ${r.from})` : ''}` : 'Connection works') : r.error ? `Failed: ${r.error}` : `Failed (${r.status})`}</b>
    {r.steps?.length > 0 && <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0 }}>{r.steps.map((st: any, i: number) => <li key={i} className="sm"><span style={{ color: st.ok ? 'var(--ok, #2f9e44)' : 'var(--bad, #e03131)' }}>{st.ok ? '✓' : '✗'}</span> <b>{st.step}</b> <span className="muted mono">{st.detail}</span></li>)}</ul>}
    {!ok && r.hint && <div style={{ marginTop: 8 }} data-testid="smtp-hint"><b>How to fix:</b> {r.hint}</div>}
  </div>;
}

function Delivery() {
  const { settings, reloadSettings, isAdmin } = useApp();
  const [s, setS] = useState<any>(null); const [busy, setBusy] = useState(false); const [to, setTo] = useState('');
  const [pw, setPw] = useState<string | null>(null); const [preset, setPreset] = useState('custom');
  const [res, setRes] = useState<any>(null); const [working, setWorking] = useState('');
  useEffect(() => { setS({ 'delivery.mode': 'local', 'smtp.port': '587', 'smtp.secure': 'starttls', ...settings }); setPw(null); }, [settings]);
  if (!s) return null;
  const set = (k: string) => (v: any) => { setS({ ...s, [k]: v }); setRes(null); };
  const relay = s['delivery.mode'] === 'relay';
  const hasSaved = settings['smtp.pass'] === MASK;
  const passValue = pw ?? (hasSaved ? MASK : '');
  const smtp = () => ({ host: (s['smtp.host'] ?? '').trim(), port: Number(s['smtp.port']) || 587, secure: s['smtp.secure'] || 'starttls', user: (s['smtp.user'] ?? '').trim(), pass: pw ?? MASK, allow_self_signed: ['1', 'true'].includes(String(s['smtp.allow_self_signed'])) });
  const applyPreset = (k: string) => {
    setPreset(k); const p = PRESETS.find((x) => x[0] === k)?.[2];
    if (p) { setS({ ...s, 'smtp.host': p.host, 'smtp.port': p.port, 'smtp.secure': p.secure }); setRes(null); }
  };
  const save = async () => {
    setBusy(true);
    const body: any = { 'delivery.mode': s['delivery.mode'], 'smtp.host': (s['smtp.host'] ?? '').trim(), 'smtp.port': s['smtp.port'] ?? '', 'smtp.secure': s['smtp.secure'] ?? '', 'smtp.user': (s['smtp.user'] ?? '').trim(), 'smtp.allow_self_signed': ['1', 'true'].includes(String(s['smtp.allow_self_signed'])) ? '1' : '0' };
    if (pw !== null) body['smtp.pass'] = pw; // never write the masked placeholder back
    const r = await act(() => api.put('/api/settings', body), 'Delivery settings saved'); setBusy(false); if (r) reloadSettings();
  };
  const testConn = async () => {
    setWorking('conn'); setRes(null);
    try { setRes(await api.post('/api/settings/test-smtp', { ...smtp(), from: isEmail(smtp().user) ? smtp().user : undefined })); } catch (e) { setRes({ ok: false, error: errMsg(e), steps: [], hint: '' }); }
    setWorking('');
  };
  const sendTest = async () => {
    setWorking('send'); setRes(null);
    try {
      const r = await api.post('/api/send-test', { to, wait: true, subject: 'Mailforge test', html: '<h1>It works</h1><p>This is a test message from Mailforge.</p>', text: 'It works', ...(relay ? { smtp: smtp() } : {}) });
      setRes(r); if (!r.error) toast(relay ? 'Test email sent through your relay' : 'Test sent. See the Local inbox.');
    } catch (e) { setRes({ ok: false, error: errMsg(e), steps: [], hint: '' }); }
    setWorking('');
  };
  return <div className="card"><div className="card-h"><h3>Delivery mode</h3></div><div className="card-b col" style={{ maxWidth: 680 }}>
    <fieldset disabled={!isAdmin} style={{ border: 0, padding: 0, margin: 0 }} className="col">
      <div className="row">{[['local', 'Local (nothing leaves this machine)'], ['relay', 'SMTP relay']].map(([v, l]) => <label key={v} className="chk"><input type="radio" name="mode" checked={s['delivery.mode'] === v} onChange={() => set('delivery.mode')(v)} />{l}</label>)}</div>
      {relay && <><Select label="Provider preset" value={preset} onChange={applyPreset} options={PRESETS.map(([k, l]) => [k, l])} aria-label="Provider preset" />
        <div className="grid g2"><Input label="SMTP host" value={s['smtp.host']} onChange={set('smtp.host')} placeholder="smtp.example.com" /><Input label="Port" type="number" value={s['smtp.port']} onChange={set('smtp.port')} hint="587 = STARTTLS, 465 = TLS, 25 = often blocked" /><Select label="Security" value={s['smtp.secure']} onChange={set('smtp.secure')} options={[['starttls', 'STARTTLS'], ['tls', 'TLS (implicit)'], ['none', 'None']]} /><span /><Input label="Username" value={s['smtp.user']} onChange={set('smtp.user')} autoComplete="off" /><Input label="Password" type="password" value={passValue} onChange={(v: string) => { setPw(v); setRes(null); }} onFocus={(e: any) => { if (pw === null && hasSaved) e.target.select(); }} autoComplete="new-password" hint={hasSaved ? 'A password is saved. Type a new one to replace it.' : undefined} /></div>
        <Check label="Allow self-signed certificates (only for servers you trust)" checked={['1', 'true'].includes(String(s['smtp.allow_self_signed']))} onChange={(v: boolean) => set('smtp.allow_self_signed')(v ? '1' : '0')} />
        {preset === 'gmail' && <div className="muted sm">Gmail needs 2-Step Verification and an App Password (myaccount.google.com/apppasswords). Your normal password will not work.</div>}</>}
      <div className="row"><Button variant="primary" onClick={save} disabled={busy}>Save</Button>{relay && <Button onClick={testConn} disabled={!!working || !s['smtp.host']}>{working === 'conn' ? 'Testing...' : 'Test connection'}</Button>}</div></fieldset>
    {relay && working !== 'send' && res && !('status' in res) && <TestResult r={res} />}
    <div className="hr" />
    <h3>Send a test email</h3>
    <div className="row"><Input type="email" placeholder="you@example.com" aria-label="Test recipient" value={to} onChange={(v: string) => { setTo(v); setRes(null); }} /><Button disabled={!to || !!working} onClick={sendTest}>{working === 'send' ? 'Sending...' : 'Send test'}</Button></div>
    {relay && <div className="muted sm">The From address is your SMTP username{isEmail(s['smtp.user'] ?? '') ? ` (${s['smtp.user']})` : ' (use a full email address as username)'}. Unsaved changes above are used for the test.</div>}
    {res && 'status' in res && <TestResult r={res} />}
    {!relay && res && !('status' in res) && <TestResult r={res} />}
  </div></div>;
}
const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

function Senders() {
  const { isAdmin, canEdit } = useApp();
  const q = useAsync(() => api.get('/api/senders'), []); const [f, setF] = useState({ email: '', name: '' });
  return <div className="card"><div className="card-h"><h3 className="grow">Sender addresses</h3><span className="muted sm">Verification mail goes to the Local inbox</span></div>
    {canEdit && <div className="toolbar"><input className="inp" placeholder="hello@example.com" aria-label="Sender email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /><input className="inp" placeholder="Display name" aria-label="Sender name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /><Button variant="primary" disabled={!f.email} onClick={async () => { if (await act(() => api.post('/api/senders', f), 'Sender added')) { setF({ email: '', name: '' }); q.reload(); } }}>Add sender</Button></div>}
    <Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title="No senders">Without verified senders any From address is accepted (local-first default).</Empty> : <table className="t"><tbody>{items(d).map((s: any) => <tr key={s.id}><td><b>{s.email}</b><div className="muted sm">{s.name}</div></td><td><StatusBadge s={s.status} /></td><td className="right"><div className="row wrap" style={{ justifyContent: 'flex-end' }}>{s.status !== 'verified' && canEdit && <><Button size="sm" onClick={async () => { await act(() => api.post(`/api/senders/${s.id}/verify`), 'Verification email sent to Local inbox'); q.reload(); }}>Send verification</Button>{isAdmin && <Button size="sm" onClick={async () => { await act(() => api.post(`/api/senders/${s.id}/verify`, { force: true }), 'Verified'); q.reload(); }}>Force verify</Button>}</>}{canEdit && <Button size="sm" className="danger" onClick={async () => { await act(() => api.del(`/api/senders/${s.id}`)); q.reload(); }}>Delete</Button>}</div></td></tr>)}</tbody></table>}</Async></div>;
}

function Team() {
  const { isAdmin, me } = useApp();
  const q = useAsync(() => api.get('/api/members'), []); const [nw, setNw] = useState<any>(null); const [del, setDel] = useState<any>(null);
  return <div className="card"><div className="card-h"><h3 className="grow">Team members</h3>{isAdmin && <Button variant="primary" onClick={() => setNw({ email: '', name: '', password: '', role: 'editor' })}>Add member</Button>}</div>
    <Async q={q}>{(d: any) => <table className="t"><thead><tr><th>Member</th><th>Role</th><th /></tr></thead><tbody>{items(d).map((m: any) => <tr key={m.id}><td><b>{m.name || m.email}</b><div className="muted sm">{m.email}{m.id === me?.user?.id ? ' (you)' : ''}</div></td>
      <td>{m.role === 'owner' || !isAdmin ? <Badge kind="hot">{m.role}</Badge> : <select className="inp" style={{ width: 130 }} aria-label={`Role of ${m.email}`} value={m.role} onChange={async (e) => { await act(() => api.patch(`/api/members/${m.id}`, { role: e.target.value }), 'Role updated'); q.reload(); }}>{['admin', 'editor', 'viewer'].map((r) => <option key={r}>{r}</option>)}</select>}</td>
      <td className="right">{isAdmin && m.role !== 'owner' && <Button size="sm" className="danger" onClick={() => setDel(m)}>Remove</Button>}</td></tr>)}</tbody></table>}</Async>
    {nw && <Modal title="Add team member" onClose={() => setNw(null)} footer={<><Button onClick={() => setNw(null)}>Cancel</Button><Button variant="primary" disabled={!nw.email} onClick={async () => { if (await act(() => api.post('/api/members', { ...nw, password: nw.password || undefined }), 'Member added')) { setNw(null); q.reload(); } }}>Add</Button></>}>
      <Input label="Email" type="email" value={nw.email} onChange={(v: string) => setNw({ ...nw, email: v })} autoFocus /><Input label="Name" value={nw.name} onChange={(v: string) => setNw({ ...nw, name: v })} /><Input label="Password" type="password" hint="Required for new users (min 8 characters). Leave empty to add an existing user." value={nw.password} onChange={(v: string) => setNw({ ...nw, password: v })} autoComplete="new-password" /><Select label="Role" value={nw.role} onChange={(v: string) => setNw({ ...nw, role: v })} options={['admin', 'editor', 'viewer']} /></Modal>}
    {del && <Confirm title="Remove member" yes="Remove" text={`Remove ${del.email} from this workspace?`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/members/${del.id}`), 'Removed'); setDel(null); q.reload(); }} />}</div>;
}

function SubAccounts() {
  const { me, isAdmin, switchAccount, accountId, refresh } = useApp();
  const [name, setName] = useState('');
  const subs = (me?.accounts ?? []).filter((a: any) => a.parent_id);
  return <div className="card"><div className="card-h"><h3>Sub-accounts</h3></div><div className="card-b col">
    <div className="muted">Separate workspaces (contacts, templates, keys) for clients or brands, linked to “{me?.account?.name}”.</div>
    {isAdmin && <div className="row"><Input placeholder="New sub-account name" aria-label="Sub-account name" value={name} onChange={setName} /><Button variant="primary" disabled={!name} onClick={async () => { if (await act(() => api.post('/api/accounts', { name }), 'Sub-account created')) { setName(''); refresh(); } }}>Create</Button></div>}
    {subs.length === 0 ? <div className="muted">No sub-accounts yet.</div> : <table className="t"><tbody>{subs.map((a: any) => <tr key={a.id}><td><b>{a.name}</b></td><td><Badge>{a.role}</Badge></td><td className="right">{a.id === accountId ? <Badge kind="hot">current</Badge> : <Button size="sm" onClick={() => switchAccount(a.id)}>Switch to</Button>}</td></tr>)}</tbody></table>}</div></div>;
}

function General() {
  const { settings, reloadSettings, isAdmin, theme, setTheme, me } = useApp();
  return <div className="card"><div className="card-b col" style={{ maxWidth: 560 }}>
    <h3>Sandbox mode</h3><div className="muted">When on, every message is stored with status “sandbox” and never sent, even in relay mode.</div>
    <Check label="Sandbox mode" checked={settings.sandbox === '1'} onChange={async (v: boolean) => { if (isAdmin) { await act(() => api.put('/api/settings', { sandbox: v ? '1' : '0' }), v ? 'Sandbox on' : 'Sandbox off'); reloadSettings(); } }} disabled={!isAdmin} />
    <div className="hr" /><h3>Appearance</h3><Select label="Theme" value={theme} onChange={setTheme} options={[['auto', 'Match system'], ['light', 'Light'], ['dark', 'Dark']]} />
    <div className="hr" /><h3>Workspace</h3><dl className="kv"><dt>Name</dt><dd>{me?.account?.name}</dd><dt>Your role</dt><dd>{me?.role}</dd><dt>Signed in as</dt><dd>{me?.user?.email}</dd></dl></div></div>;
}
void toast; void errMsg;
