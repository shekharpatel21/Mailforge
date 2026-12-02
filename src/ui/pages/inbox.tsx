import { useEffect, useRef, useState } from 'react';
import { api, items, qs, totalOf } from '../api';
import { Area, Badge, Button, Empty, ErrorBox, Input, Loading, Pager, Select, StatusBadge, Tabs, act, fmtDate, nav, parse, useApp, useAsync, useDebounced } from '../ui';
import { HelpButton } from '../guides';

export function InboxPage({ id }: { id?: string }) {
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [source, setSource] = useState(''); const [page, setPage] = useState(1);
  const dq = useDebounced(q); const limit = 30;
  const list = useAsync(() => api.get('/api/messages' + qs({ q: dq, status, source, page, limit })), [dq, status, source, page]);
  const [fresh, setFresh] = useState<Set<number>>(new Set()); const [live, setLive] = useState(false);
  const reloadRef = useRef(list.reload); reloadRef.current = list.reload;
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/mailbox/stream');
    es.onopen = () => setLive(true); es.onerror = () => setLive(false);
    const h = (ev: MessageEvent) => { try { const m = JSON.parse(ev.data); const mid = m.id ?? m.message?.id; if (mid) setFresh((f) => new Set(f).add(mid)); } catch { /* keepalive */ } reloadRef.current(); };
    es.onmessage = h; es.addEventListener('message', h as any); es.addEventListener('new', h as any);
    return () => es.close();
  }, []);
  const rows = items(list.data);
  const selId = id ? Number(id) : rows[0]?.id;
  return <>
    <div className="page-h"><div className="grow"><h1>Local inbox</h1><div className="muted">Every message Mailforge handled <Badge kind={live ? 'ok' : ''}>{live ? 'live' : 'offline'}</Badge></div></div><HelpButton topic="inbox" /></div>
    <div className={`card inbox-card ${id ? 'has-sel' : ''}`}><div className="toolbar"><input className="inp" placeholder="Search recipient / subject…" aria-label="Search messages" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      <select className="inp" aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{['queued', 'sent', 'delivered', 'failed', 'bounced', 'blocked', 'sandbox'].map((s) => <option key={s}>{s}</option>)}</select>
      <select className="inp" aria-label="Source" value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }}><option value="">All sources</option>{['api', 'smtp', 'campaign', 'automation', 'test'].map((s) => <option key={s}>{s}</option>)}</select>
      <Button size="sm" onClick={list.reload}>Refresh</Button></div>
      <div className={`split ${id ? 'has-sel' : ''}`}>
        <div className="lst">{list.error && !list.data ? <div style={{ padding: 12 }}><ErrorBox error={list.error} onRetry={list.reload} /></div> : !list.data ? <Loading /> : rows.length === 0 ? <Empty title="No messages yet">Send from the Developer playground or a campaign.</Empty> :
          <>{rows.map((m: any) => <div key={m.id} className={`mrow ${m.id === selId ? 'sel' : ''} ${fresh.has(m.id) ? 'fresh' : ''}`} role="button" tabIndex={0} onClick={() => nav(`/inbox/${m.id}`)} onKeyDown={(e) => e.key === 'Enter' && nav(`/inbox/${m.id}`)}>
            <div className="row"><b className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.to_email}</b><StatusBadge s={m.status} /></div>
            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.subject || '(no subject)'}</div><div className="muted sm">{m.source} · {fmtDate(m.created_at)}</div></div>)}
            <Pager page={page} limit={limit} total={totalOf(list.data)} onPage={setPage} /></>}</div>
        <div className="det"><button type="button" className="btn sm m-only det-back" onClick={() => nav('/inbox')}>← All messages</button>{selId ? <Detail id={selId} onChanged={list.reload} /> : <Empty title="Select a message" />}</div>
      </div></div></>;
}

function Detail({ id, onChanged }: { id: number; onChanged: () => void }) {
  const { canEdit } = useApp();
  const q = useAsync(() => api.get(`/api/messages/${id}`), [id]);
  const [tab0, setTab] = useState('html');
  useEffect(() => { const t = setInterval(q.reload, 8000); return () => clearInterval(t); }, [q.reload]);
  if (q.error && !q.data) return <div style={{ padding: 14 }}><ErrorBox error={q.error} onRetry={q.reload} /></div>;
  const m = q.data; if (!m) return <Loading />;
  const tab = tab0 === 'html' && !m.html && m.text ? 'text' : tab0;
  const events: any[] = m.events ?? []; const links: any[] = m.links ?? []; const headers = parse(m.headers, {});
  const sim = async (event: string) => { if (await act(() => api.post(`/api/messages/${id}/simulate`, { event }), `Simulated ${event}`)) { q.reload(); onChanged(); } };
  return <div style={{ padding: 16 }} className="col">
    <div className="row wrap"><h2 className="grow">{m.subject || '(no subject)'}</h2><StatusBadge s={m.status} /></div>
    <dl className="kv"><dt>From</dt><dd>{m.from_name} &lt;{m.from_email}&gt;</dd><dt>To</dt><dd>{m.to_name} &lt;{m.to_email}&gt;</dd><dt>When</dt><dd>{fmtDate(m.created_at)} · {m.source}{m.attempts ? ` · ${m.attempts} attempts` : ''}</dd>{m.error && <><dt>Error</dt><dd style={{ color: 'var(--bad)' }} data-testid="msg-error">{m.error}{m.hint && <div style={{ color: 'inherit', marginTop: 4 }} data-testid="msg-hint"><b>How to fix:</b> {m.hint}</div>}</dd></>}</dl>
    {canEdit && <div className="row wrap"><span className="muted sm">Simulate:</span>{['open', 'click', 'bounce', 'spam', 'unsub'].map((e) => <Button key={e} size="sm" onClick={() => sim(e)}>{e}</Button>)}{['failed', 'bounced', 'queued'].includes(m.status) && <Button size="sm" variant="primary" onClick={async () => { if (await act(() => api.post(`/api/messages/${id}/retry`), 'Retry queued')) { q.reload(); onChanged(); } }}>Retry</Button>}</div>}
    <Tabs tabs={[['html', 'Rendered'], ['text', 'Text'], ['headers', 'Headers'], ['events', `Events (${events.length})`], ['links', `Links (${links.length})`]]} value={tab} onChange={setTab} />
    {tab === 'html' && (m.html ? <iframe className="frame" sandbox="" title="Message HTML" srcDoc={m.html} style={{ height: 480 }} /> : <div className="muted">No HTML part.</div>)}
    {tab === 'text' && <pre>{m.text || '(empty)'}</pre>}
    {tab === 'headers' && <pre>{Object.keys(headers).length ? Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n') : '(no custom headers)'}</pre>}
    {tab === 'events' && (events.length === 0 ? <div className="muted">No events yet.</div> : <div className="tl">{events.map((e) => <div key={e.id}><div className="row"><StatusBadge s={e.type} /><span className="muted sm">{fmtDate(e.created_at)}</span></div>{e.data && <div className="mono sm muted">{typeof e.data === 'string' ? e.data : JSON.stringify(e.data)}</div>}</div>)}</div>)}
    {tab === 'links' && (links.length === 0 ? <div className="muted">No tracked links.</div> : <table className="t"><tbody>{links.map((l, i) => <tr key={i}><td className="mono" style={{ wordBreak: 'break-all' }}>{l.url}</td></tr>)}</tbody></table>)}
  </div>;
}
void Area; void Input; void Select;
