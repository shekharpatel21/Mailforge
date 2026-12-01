import { useState } from 'react';
import { api, items, raw, totalOf, toast } from '../api';
import { Area, Async, Badge, Button, Confirm, CopyBox, Empty, ErrorBox, Field, Input, Modal, PageHead, Pager, Select, StatusBadge, Tabs, act, copy, errMsg, fmtDate, nav, parse, useApp, useAsync } from '../ui';
import { HelpButton } from '../guides';

const TABS: [string, string][] = [['keys', 'API keys'], ['playground', 'Send playground'], ['webhooks', 'Webhooks'], ['parse', 'Inbound parse'], ['smtp', 'SMTP'], ['samples', 'Code samples']];
export function DeveloperPage({ tab }: { tab?: string }) {
  const t = tab || 'keys';
  return <><PageHead title="Developer" sub="API keys, sending, webhooks and inbound email"><HelpButton topic="developer" /></PageHead>
    <Tabs tabs={TABS} value={t} onChange={(v) => nav('/developer/' + v)} />
    {t === 'keys' && <Keys />}{t === 'playground' && <Playground />}{t === 'webhooks' && <Webhooks />}{t === 'parse' && <Parse />}{t === 'smtp' && <Smtp />}{t === 'samples' && <Samples />}</>;
}

function Keys() {
  const { isAdmin } = useApp();
  const q = useAsync(() => api.get('/api/api-keys'), []);
  const [nw, setNw] = useState(false); const [name, setName] = useState(''); const [role, setRole] = useState('editor'); const [created, setCreated] = useState<any>(null); const [del, setDel] = useState<any>(null);
  return <div className="card">
    <div className="card-h"><h3 className="grow">API keys</h3>{isAdmin && <Button variant="primary" onClick={() => setNw(true)}>Create key</Button>}</div>
    <Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title="No API keys">Create a key to use the REST API or SMTP submission.</Empty> :
      <table className="t"><thead><tr><th>Name</th><th>Public key</th><th>Role</th><th>Last used</th><th /></tr></thead><tbody>{items(d).map((k: any) => <tr key={k.id}><td><b>{k.name || '(unnamed)'}</b></td><td className="mono">{k.public_key} <Button size="sm" variant="ghost" onClick={() => copy(k.public_key)}>copy</Button></td><td><Badge>{k.role}</Badge></td><td className="muted">{fmtDate(k.last_used_at)}</td><td className="right">{isAdmin && <Button size="sm" className="danger" onClick={() => setDel(k)}>Revoke</Button>}</td></tr>)}</tbody></table>}</Async>
    {nw && <Modal title="Create API key" onClose={() => setNw(false)} footer={<><Button onClick={() => setNw(false)}>Cancel</Button><Button variant="primary" onClick={async () => { const r = await act(() => api.post('/api/api-keys', { name, role })); if (r) { setNw(false); setCreated(r); setName(''); q.reload(); } }}>Create</Button></>}>
      <Input label="Name" value={name} onChange={setName} autoFocus /><Select label="Role" value={role} onChange={setRole} options={['viewer', 'editor', 'admin']} /></Modal>}
    {created && <Modal title="Your new API key" onClose={() => setCreated(null)} footer={<Button variant="primary" onClick={() => setCreated(null)}>I have saved it</Button>}>
      <div className="err" style={{ color: 'var(--warn)', background: 'rgba(230,119,0,.08)', borderColor: 'rgba(230,119,0,.3)' }}>The secret is shown only once. Copy it now.</div>
      <Field label="Public key"><CopyBox text={created.public_key} /></Field><Field label="Secret key"><CopyBox text={created.secret_key} /></Field></Modal>}
    {del && <Confirm title="Revoke key" yes="Revoke" text={`Revoke "${del.name || del.public_key}"? Apps using it will stop working.`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/api-keys/${del.id}`), 'Revoked'); setDel(null); q.reload(); }} />}
  </div>;
}

const SAMPLE = { Messages: [{ From: { Email: 'hello@example.com', Name: 'Mailforge' }, To: [{ Email: 'ada@example.com', Name: 'Ada' }], Subject: 'Hello {{var:name:"friend"}}', TextPart: 'Hi there!', HTMLPart: '<h1>Hi {{var:name:"friend"}}</h1><p>Sent from the playground. <a href="https://example.com">Visit</a></p>', TemplateLanguage: true, Variables: { name: 'Ada' }, CustomID: 'playground-1' }] };
function Playground() {
  const { canEdit } = useApp();
  const [body, setBody] = useState(JSON.stringify(SAMPLE, null, 2));
  const [res, setRes] = useState<any>(null); const [busy, setBusy] = useState(false);
  const send = async () => {
    let j: any; try { j = JSON.parse(body); } catch (e) { toast('Invalid JSON: ' + errMsg(e), 'error'); return; }
    setBusy(true); const t0 = performance.now();
    try { const r = await raw('POST', '/v3.1/send', j); setRes({ status: r.status, ms: Math.round(performance.now() - t0), body: r.data }); }
    catch (e) { setRes({ status: 0, body: errMsg(e) }); } finally { setBusy(false); }
  };
  return <div className="grid g2" style={{ alignItems: 'start' }}>
    <div className="card"><div className="card-h"><h3 className="grow">POST /v3.1/send</h3><Button size="sm" onClick={() => setBody(JSON.stringify(SAMPLE, null, 2))}>Reset</Button><Button variant="primary" disabled={busy || !canEdit} onClick={send}>{busy ? 'Sending…' : 'Send'}</Button></div>
      <div className="card-b"><Area code rows={22} value={body} onChange={setBody} aria-label="Request JSON" spellCheck={false} /><div className="muted sm mt">Uses your session. Add <code>"SandboxMode": true</code> to validate without delivering.</div></div></div>
    <div className="card"><div className="card-h"><h3 className="grow">Response</h3>{res && <><Badge kind={res.status >= 200 && res.status < 300 ? 'ok' : 'bad'}>HTTP {res.status}</Badge>{res.ms !== undefined && <span className="muted sm">{res.ms} ms</span>}</>}</div>
      <div className="card-b">{res ? <pre data-testid="playground-response" style={{ maxHeight: 520 }}>{typeof res.body === 'string' ? res.body : JSON.stringify(res.body, null, 2)}</pre> : <div className="muted">Send a request to see the response. Sent messages appear in the <a href="#/inbox">Local inbox</a>.</div>}</div></div></div>;
}

const EVENTS = ['*', 'sent', 'delivered', 'open', 'click', 'bounce', 'blocked', 'spam', 'unsub', 'failed'];
function Webhooks() {
  const { isAdmin, canEdit } = useApp();
  const q = useAsync(() => api.get('/api/webhooks'), []);
  const [edit, setEdit] = useState<any>(null); const [view, setView] = useState<any>(null); const [del, setDel] = useState<any>(null);
  return <div className="card">
    <div className="card-h"><h3 className="grow">Webhooks</h3><span className="muted sm">Signed with X-Mailforge-Signature (HMAC SHA-256)</span>{canEdit && <Button variant="primary" onClick={() => setEdit({ url: '', event_type: '*', secret: '' })}>Add webhook</Button>}</div>
    <Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title="No webhooks" /> : <table className="t"><thead><tr><th>URL</th><th>Event</th><th>Active</th><th /></tr></thead><tbody>{items(d).map((w: any) => <tr key={w.id}><td className="mono" style={{ wordBreak: 'break-all' }}>{w.url}</td><td><Badge>{w.event_type}</Badge></td><td>{w.active ? <Badge kind="ok">on</Badge> : <Badge>off</Badge>}</td>
      <td className="right"><div className="row wrap" style={{ justifyContent: 'flex-end' }}><Button size="sm" onClick={() => setView(w)}>Deliveries</Button>{canEdit && <><Button size="sm" onClick={async () => { await act(() => api.post(`/api/webhooks/${w.id}/test`), 'Test event queued'); }}>Test</Button><Button size="sm" onClick={async () => { await act(() => api.patch(`/api/webhooks/${w.id}`, { active: w.active ? 0 : 1 })); q.reload(); }}>{w.active ? 'Disable' : 'Enable'}</Button><Button size="sm" className="danger" onClick={() => setDel(w)}>Delete</Button></>}</div></td></tr>)}</tbody></table>}</Async>
    {edit && <Modal title="Add webhook" onClose={() => setEdit(null)} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" disabled={!edit.url} onClick={async () => { if (await act(() => api.post('/api/webhooks', { ...edit, secret: edit.secret || undefined }), 'Webhook added')) { setEdit(null); q.reload(); } }}>Save</Button></>}>
      <Input label="Endpoint URL" value={edit.url} onChange={(v: string) => setEdit({ ...edit, url: v })} placeholder="https://example.com/hook" autoFocus /><Select label="Event" value={edit.event_type} onChange={(v: string) => setEdit({ ...edit, event_type: v })} options={EVENTS} /><Input label="Signing secret (optional)" value={edit.secret} onChange={(v: string) => setEdit({ ...edit, secret: v })} /></Modal>}
    {view && <Deliveries w={view} onClose={() => setView(null)} />}
    {del && <Confirm title="Delete webhook" text={`Delete ${del.url}?`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/webhooks/${del.id}`), 'Deleted'); setDel(null); q.reload(); }} />}
    {isAdmin && null}
  </div>;
}
function Deliveries({ w, onClose }: { w: any; onClose: () => void }) {
  const q = useAsync(() => api.get(`/api/webhooks/${w.id}/deliveries`), [w.id]); const [open, setOpen] = useState<any>(null);
  return <Modal title={`Deliveries: ${w.url}`} size="wide" onClose={onClose}><div className="row"><Button size="sm" onClick={q.reload}>Refresh</Button></div>
    <Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title="No deliveries yet" /> : <table className="t"><thead><tr><th>When</th><th>Status</th><th>HTTP</th><th>Attempts</th><th /></tr></thead><tbody>{items(d).map((x: any) => <tr key={x.id}><td>{fmtDate(x.created_at)}</td><td><StatusBadge s={x.status} /></td><td>{x.response_code ?? '–'}</td><td>{x.attempts}</td><td className="right"><Button size="sm" onClick={() => setOpen(x)}>Payload</Button></td></tr>)}</tbody></table>}</Async>
    {open && <pre>{typeof open.payload === 'string' ? open.payload : JSON.stringify(open.payload, null, 2)}{open.response_body ? `\n\n--- response ---\n${open.response_body}` : ''}</pre>}</Modal>;
}

function Parse() {
  const { canEdit } = useApp();
  const routes = useAsync(() => api.get('/api/parse-routes'), []);
  const [page, setPage] = useState(1);
  const inbound = useAsync(() => api.get(`/api/inbound?page=${page}`), [page]);
  const [f, setF] = useState({ address: '', url: '' }); const [sim, setSim] = useState({ to: '', from: 'sender@example.com', subject: 'Inbound test', text: 'Hello inbound!' }); const [open, setOpen] = useState<any>(null);
  return <div className="col" style={{ gap: 16 }}>
    <div className="card"><div className="card-h"><h3>Parse routes</h3><span className="muted sm">Inbound mail to the address is POSTed as JSON to the URL. Use <code>*@domain</code> for catch-all.</span></div>
      {canEdit && <div className="toolbar"><input className="inp" placeholder="support@example.com or *@example.com" aria-label="Route address" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /><input className="inp" placeholder="https://your.app/inbound" aria-label="Route URL" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /><Button variant="primary" disabled={!f.address || !f.url} onClick={async () => { if (await act(() => api.post('/api/parse-routes', f), 'Route added')) { setF({ address: '', url: '' }); routes.reload(); } }}>Add route</Button></div>}
      <Async q={routes}>{(d: any) => items(d).length === 0 ? <Empty title="No routes" /> : <table className="t"><tbody>{items(d).map((r: any) => <tr key={r.id}><td className="mono">{r.address}</td><td className="mono" style={{ wordBreak: 'break-all' }}>{r.url}</td><td className="right">{canEdit && <Button size="sm" className="danger" onClick={async () => { await act(() => api.del(`/api/parse-routes/${r.id}`)); routes.reload(); }}>Delete</Button>}</td></tr>)}</tbody></table>}</Async></div>
    <div className="card"><div className="card-h"><h3>Simulate inbound message</h3></div><div className="card-b col">
      <div className="grid g3"><Input label="To" value={sim.to} onChange={(v: string) => setSim({ ...sim, to: v })} placeholder="support@example.com" /><Input label="From" value={sim.from} onChange={(v: string) => setSim({ ...sim, from: v })} /><Input label="Subject" value={sim.subject} onChange={(v: string) => setSim({ ...sim, subject: v })} /></div>
      <Area label="Text" value={sim.text} onChange={(v: string) => setSim({ ...sim, text: v })} rows={3} /><div><Button variant="primary" disabled={!sim.to || !canEdit} onClick={async () => { if (await act(() => api.post('/api/inbound/simulate', sim), 'Inbound simulated')) inbound.reload(); }}>Simulate</Button></div></div></div>
    <div className="card"><div className="card-h"><h3 className="grow">Inbound log</h3><Button size="sm" onClick={inbound.reload}>Refresh</Button></div>
      <Async q={inbound}>{(d: any) => items(d).length === 0 ? <Empty title="Nothing received yet" /> : <table className="t"><thead><tr><th>When</th><th>From</th><th>To</th><th>Subject</th><th>Forwarded</th></tr></thead><tbody>{items(d).map((m: any) => <tr key={m.id} className="click" onClick={() => setOpen(m)}><td>{fmtDate(m.created_at)}</td><td>{m.from_email}</td><td>{m.to_email}</td><td>{m.subject}</td><td>{m.delivered ? <Badge kind="ok">yes</Badge> : <Badge>no</Badge>}</td></tr>)}</tbody></table>}</Async>
      {inbound.data && <Pager page={page} limit={50} total={totalOf(inbound.data)} onPage={setPage} />}</div>
    {open && <Modal title={open.subject || 'Inbound message'} onClose={() => setOpen(null)}><pre>{open.text || '(no text part)'}</pre></Modal>}
  </div>;
}

function Smtp() {
  const host = location.hostname || 'localhost';
  const keys = useAsync(() => api.get('/api/api-keys'), []);
  const health = useAsync(() => api.get('/api/health'), []);
  const sp = health.data?.smtpPort ?? 2525, ip = health.data?.inboundSmtpPort ?? 2526;
  return <div className="grid g2" style={{ alignItems: 'start' }}>
    <div className="card"><div className="card-h"><h3>SMTP submission</h3></div><div className="card-b col">
      <dl className="kv"><dt>Host</dt><dd className="mono">{host}</dd><dt>Port</dt><dd className="mono">{sp} <span className="muted">(set via SMTP_PORT)</span></dd><dt>Security</dt><dd>None (plain, no STARTTLS; use on localhost or behind a tunnel)</dd><dt>Username</dt><dd>API key <b>public</b> key{items(keys.data)[0] && <>, e.g. <code>{items(keys.data)[0].public_key}</code></>}</dd><dt>Password</dt><dd>API key <b>secret</b> key</dd></dl>
      <div className="muted sm">Messages submitted over SMTP are tracked like API sends and show up in the Local inbox with source “smtp”.</div>
      <CopyBox text={`swaks --server ${host}:${sp} --auth PLAIN --auth-user <PUBLIC_KEY> --auth-password <SECRET_KEY> \\\n  --from hello@example.com --to ada@example.com --header "Subject: Hi" --body "Hello"`} /></div></div>
    <div className="card"><div className="card-h"><h3>Inbound parse SMTP</h3></div><div className="card-b col"><dl className="kv"><dt>Host</dt><dd className="mono">{host}</dd><dt>Port</dt><dd className="mono">{ip} <span className="muted">(set via INBOUND_SMTP_PORT)</span></dd><dt>Auth</dt><dd>None. Only addresses matching a parse route are accepted.</dd></dl></div></div></div>;
}

function Samples() {
  const origin = location.origin;
  const [lang, setLang] = useState('curl');
  const health = useAsync(() => api.get('/api/health'), []); const sp = health.data?.smtpPort ?? 2525;
  const body = JSON.stringify({ Messages: [{ From: { Email: 'hello@example.com', Name: 'Mailforge' }, To: [{ Email: 'ada@example.com' }], Subject: 'Hello', TextPart: 'Hi there', HTMLPart: '<p>Hi there</p>' }] }, null, 2);
  const S: Record<string, string> = {
    curl: `curl -X POST ${origin}/v3.1/send \\\n  -u "$MF_PUBLIC_KEY:$MF_SECRET_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(JSON.parse(body))}'`,
    node: `const auth = Buffer.from(\`\${process.env.MF_PUBLIC_KEY}:\${process.env.MF_SECRET_KEY}\`).toString('base64');\nconst res = await fetch('${origin}/v3.1/send', {\n  method: 'POST',\n  headers: { 'Content-Type': 'application/json', Authorization: \`Basic \${auth}\` },\n  body: JSON.stringify(${body.replace(/\n/g, '\n  ')}),\n});\nconsole.log(res.status, await res.json());`,
    python: `import os, requests\n\nres = requests.post(\n    "${origin}/v3.1/send",\n    auth=(os.environ["MF_PUBLIC_KEY"], os.environ["MF_SECRET_KEY"]),\n    json=${body.replace(/\n/g, '\n    ').replace(/true/g, 'True').replace(/false/g, 'False')},\n)\nprint(res.status_code, res.json())`,
    smtp: `# Node (nodemailer) over SMTP\nconst t = nodemailer.createTransport({ host: '${location.hostname}', port: ${sp}, secure: false, ignoreTLS: true, auth: { user: MF_PUBLIC_KEY, pass: MF_SECRET_KEY } });\nawait t.sendMail({ from: 'hello@example.com', to: 'ada@example.com', subject: 'Hello', html: '<p>Hi</p>' });`,
    webhook: `// Verify a webhook (Node)\nimport { createHmac } from 'node:crypto';\nconst sig = 'sha256=' + createHmac('sha256', SECRET).update(rawBody).digest('hex');\nif (sig !== req.headers['x-mailforge-signature']) throw new Error('bad signature');`,
  };
  return <div className="card"><div className="card-h"><h3 className="grow">Code samples</h3></div><div className="card-b"><Tabs tabs={[['curl', 'curl'], ['node', 'Node.js'], ['python', 'Python'], ['smtp', 'SMTP'], ['webhook', 'Verify webhook']]} value={lang} onChange={setLang} /><CopyBox text={S[lang]} /></div></div>;
}
void ErrorBox;
