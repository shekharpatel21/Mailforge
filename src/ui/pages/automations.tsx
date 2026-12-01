import { useEffect, useRef, useState } from 'react';
import './automations.css';
import { api, items, qs, toast } from '../api';
import { Area, Async, Badge, Button, Check, Confirm, Empty, ErrorBox, Field, Input, Loading, Modal, PageHead, Pager, Select, StatusBadge, Tabs, act, errMsg, fmtDate, nav, num, parse, uid, useApp, useAsync } from '../ui';
import { RuleGroup } from './audience';
import { clone } from './editor-model';
import { HelpButton } from '../guides';

const TYPES: Record<string, string> = { send_email: 'Send email', wait: 'Wait', condition: 'Condition (yes / no)', update_contact: 'Update contact', add_to_list: 'Add to list', remove_from_list: 'Remove from list', webhook: 'Call webhook', end: 'End' };
const TRIGGERS: Record<string, string> = { list_join: 'Contact joins a list', contact_created: 'Contact is created', segment_enter: 'Contact enters a segment', property_changed: 'Property changes', date_property: 'Date property (e.g. birthday)', email_event: 'Email event (open / click…)', api: 'Manual / API' };
const defCfg = (t: string): any => ({ send_email: { templateId: '', subject: '', fromEmail: '', fromName: '' }, wait: { hours: 1 }, condition: { check: 'opened_last_email', withinHours: 24 }, update_contact: { set: {} }, add_to_list: { listId: '' }, remove_from_list: { listId: '' }, webhook: { url: '', method: 'POST', body: '' }, end: {} }[t] ?? {});
const starter = () => ({ trigger: { type: 'list_join', allowReentry: false }, nodes: [{ id: 'n1', type: 'wait', config: { minutes: 1 }, next: 'n2' }, { id: 'n2', type: 'end', config: {} }], start: 'n1' });

export function AutomationsPage({ id }: { id?: string }) {
  return id ? <FlowEditor id={Number(id)} /> : <FlowList />;
}

function FlowList() {
  const { canEdit } = useApp();
  const q = useAsync(() => api.get('/api/workflows'), []);
  const [del, setDel] = useState<any>(null);
  const create = async () => { const r = await act(() => api.post('/api/workflows', { name: 'New automation', definition: starter() })); if (r?.id) nav(`/automations/${r.id}`); };
  return <>
    <PageHead title="Automations" sub="Event-driven email flows"><HelpButton topic="automations" />{canEdit && <Button variant="primary" onClick={create}>New automation</Button>}</PageHead>
    <div className="card"><Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title="No automations yet">{canEdit && <Button variant="primary" onClick={create}>Create one</Button>}</Empty> :
      <table className="t"><thead><tr><th>Name</th><th>Status</th><th>Trigger</th><th>Updated</th><th /></tr></thead><tbody>{items(d).map((w: any) => { const df = parse(w.definition, {}); return <tr key={w.id} className="click" onClick={() => nav(`/automations/${w.id}`)}><td><b>{w.name}</b></td><td><StatusBadge s={w.status} /></td><td className="muted">{TRIGGERS[df.trigger?.type] ?? df.trigger?.type ?? '–'}</td><td className="muted">{fmtDate(w.updated_at)}</td>
        <td className="right" onClick={(e) => e.stopPropagation()}>{canEdit && <>{w.status === 'active' ? <Button size="sm" onClick={async () => { await act(() => api.post(`/api/workflows/${w.id}/pause`), 'Paused'); q.reload(); }}>Pause</Button> : <Button size="sm" variant="primary" onClick={async () => { await act(() => api.post(`/api/workflows/${w.id}/activate`), 'Activated'); q.reload(); }}>Activate</Button>} <Button size="sm" className="danger" onClick={() => setDel(w)}>Delete</Button></>}</td></tr>; })}</tbody></table>}</Async></div>
    {del && <Confirm title="Delete automation" text={`Delete "${del.name}" and its runs?`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/workflows/${del.id}`), 'Deleted'); setDel(null); q.reload(); }} />}
  </>;
}

// ---- definition helpers ----
const getPtr = (d: any, p: { from: string; key?: string }) => (p.from === 'start' ? d.start : d.nodes.find((n: any) => n.id === p.from)?.[p.key!]);
const setPtr = (d: any, p: { from: string; key?: string }, v: any) => { if (p.from === 'start') d.start = v; else { const n = d.nodes.find((x: any) => x.id === p.from); if (n) n[p.key!] = v; } };
function insertAt(d: any, p: any, type: string): string {
  let n = 1; while (d.nodes.some((x: any) => x.id === 'n' + n)) n++;
  const node: any = { id: 'n' + n, type, config: defCfg(type) };
  const old = getPtr(d, p);
  setPtr(d, p, node.id);
  if (type === 'condition') node.yes = old; else if (type !== 'end') node.next = old;
  d.nodes.push(node);
  return node.id;
}
function removeNode(d: any, id: string) {
  const node = d.nodes.find((n: any) => n.id === id); if (!node) return;
  const rep = node.type === 'condition' ? node.yes : node.next;
  const fix = (v: any) => (v === id ? rep : v);
  d.start = fix(d.start);
  for (const n of d.nodes) { if (n.id === id) continue; for (const k of ['next', 'yes', 'no']) if (n[k] === id) { if (rep) n[k] = rep; else delete n[k]; } }
  if (d.start === id || !d.start) d.start = rep ?? '';
  d.nodes = d.nodes.filter((n: any) => n.id !== id);
}

function reachable(d: any): Set<string> {
  const seen = new Set<string>(); const stack = [d.start];
  while (stack.length) { const id = stack.pop(); if (!id || seen.has(id)) continue; const n = d.nodes.find((x: any) => x.id === id); if (!n) continue; seen.add(id); stack.push(n.next, n.yes, n.no); }
  return seen;
}
function prune(d: any) { const r = reachable(d); d.nodes = d.nodes.filter((n: any) => r.has(n.id)); }
/** can the node move one place down/up inside its straight chain? */
function parentOf(d: any, id: string): { from: string; key?: string } | null {
  if (d.start === id) return { from: 'start' };
  for (const n of d.nodes) for (const k of ['next', 'yes', 'no']) if (n[k] === id) return { from: n.id, key: k };
  return null;
}
function canMoveDown(d: any, id: string): boolean {
  const x = d.nodes.find((n: any) => n.id === id); if (!x || x.type === 'condition' || x.type === 'end' || !x.next) return false;
  const y = d.nodes.find((n: any) => n.id === x.next); return !!y && y.type !== 'condition' && y.type !== 'end';
}
function canMoveUp(d: any, id: string): boolean {
  const p = parentOf(d, id); if (!p || p.from === 'start' || p.key !== 'next') return false;
  return canMoveDown(d, p.from);
}
function moveDown(d: any, id: string) {
  if (!canMoveDown(d, id)) return;
  const x = d.nodes.find((n: any) => n.id === id); const y = d.nodes.find((n: any) => n.id === x.next);
  const p = parentOf(d, id)!; setPtr(d, p, y.id); x.next = y.next; y.next = x.id;
}
function moveUp(d: any, id: string) { const p = parentOf(d, id); if (p && p.from !== 'start' && p.key === 'next') moveDown(d, p.from); }

interface Problem { node: string; msg: string }
/** mirrors the server validation so errors show before saving, attached to the step that caused them */
function problems(d: any): Problem[] {
  const out: Problem[] = []; const t = d.trigger ?? {};
  if (t.type === 'segment_enter' && !t.segmentId) out.push({ node: 'trigger', msg: 'Choose a segment for the trigger' });
  if ((t.type === 'property_changed' || t.type === 'date_property') && !String(t.property ?? '').trim()) out.push({ node: 'trigger', msg: 'Enter the property name for the trigger' });
  if (t.time !== undefined && t.time !== '' && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(t.time))) out.push({ node: 'trigger', msg: 'Trigger time must look like 09:00' });
  if (!d.start || !d.nodes.length) out.push({ node: 'trigger', msg: 'The flow has no steps; add at least one' });
  const reach = reachable(d);
  for (const n of d.nodes) {
    if (!reach.has(n.id)) continue;
    const c = n.config ?? {}; const L = TYPES[n.type];
    const bad = (m: string) => out.push({ node: n.id, msg: `${L}: ${m}` });
    if (n.type === 'send_email' && !c.templateId) bad('choose a template');
    if (n.type === 'send_email' && c.fromEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.fromEmail)) bad('"From email" is not a valid address');
    if (n.type === 'wait') {
      if (c.until !== undefined) { if (!/^property:.+/.test(String(c.until))) bad('"Until" must look like property:birthday'); }
      else { const v = ['seconds', 'minutes', 'hours', 'days'].map((k) => c[k]).find((x) => x !== undefined); if (v === undefined || v === '' || !(Number(v) >= 0)) bad('enter a non-negative duration'); }
    }
    if (n.type === 'condition' && c.check && c.withinHours !== undefined && c.withinHours !== '' && !(Number(c.withinHours) > 0)) bad('"Within hours" must be a positive number');
    if (n.type === 'update_contact' && !Object.keys(c.set ?? {}).filter((k) => k).length) bad('add at least one field to set');
    if (n.type === 'update_contact' && Object.keys(c.set ?? {}).some((k) => k === 'prop:' || k === 'prop:fieldname')) bad('give every field a property name');
    if ((n.type === 'add_to_list' || n.type === 'remove_from_list') && !c.listId) bad('choose a list');
    if (n.type === 'webhook' && !/^https?:\/\/.+/i.test(String(c.url ?? '').trim())) bad('URL must start with http:// or https://');
    if (n.type === 'condition' && !n.yes && !n.no) out.push({ node: n.id, msg: `${L}: add a step to the YES or NO branch (otherwise the flow just ends here)` });
  }
  return out;
}

function summary(n: any, ctx: any): string {
  const c = n.config ?? {};
  switch (n.type) {
    case 'send_email': return c.templateId ? `Template: ${ctx.templates.find((t: any) => String(t.id) === String(c.templateId))?.name ?? '#' + c.templateId}` : 'No template chosen';
    case 'wait': return c.until ? `Until ${c.until}` : Object.entries(c).filter(([k]) => ['seconds', 'minutes', 'hours', 'days'].includes(k)).map(([k, v]) => `${v} ${Number(v) === 1 ? k.replace(/s$/, '') : k}`).join(', ') || 'No delay';
    case 'condition': return c.rules ? 'Segment rules' : `${String(c.check ?? '').replace(/_/g, ' ')} (${c.withinHours ?? 24}h)`;
    case 'add_to_list': case 'remove_from_list': return ctx.lists.find((l: any) => String(l.id) === String(c.listId))?.name ?? 'No list chosen';
    case 'webhook': return c.url ? `${c.method ?? 'POST'} ${c.url}` : 'No URL set';
    case 'update_contact': return Object.keys(c.set ?? {}).join(', ') || 'No fields';
    default: return '';
  }
}

function AddBtn({ onPick, disabled }: { onPick: (t: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); ref.current?.querySelector('button')?.focus(); } };
    document.addEventListener('mousedown', down); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);
  return <div ref={ref} style={{ position: 'relative' }}><button className="fadd" disabled={disabled} aria-label="Add step" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>+</button>
    {open && <div className="menu fmenu" role="menu">{Object.entries(TYPES).map(([k, l], i) => <button key={k} role="menuitem" autoFocus={i === 0} onClick={() => { setOpen(false); onPick(k); }}>{l}</button>)}</div>}</div>;
}

function Chain({ ptr, d, ctx, seen }: { ptr: { from: string; key?: string }; d: any; ctx: any; seen: Set<string> }) {
  const id = getPtr(d, ptr);
  const node = id ? d.nodes.find((n: any) => n.id === id) : null;
  return <>
    <div className="fline" /><AddBtn disabled={!ctx.canEdit} onPick={(t) => ctx.insert(ptr, t)} />
    {node && (seen.has(node.id) ? <><div className="fline" /><span className="badge warn">continues at {node.id}</span></> : (() => {
      seen.add(node.id);
      const st = ctx.stats?.perNode?.[node.id];
      return <>
        <div className="fline" />
        <div className={`fnode ${ctx.sel === node.id ? 'sel' : ''} ${ctx.bad.has(node.id) ? 'bad' : ''}`} data-node={node.id} data-type={node.type} role="button" tabIndex={0} onClick={() => ctx.select(node.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ctx.select(node.id); } }}>
          {st && <span className="stat-b badge hot" data-stat={node.id} title="people who entered this step / currently waiting here">{st.entered ?? 0} in · {st.waiting ?? 0} waiting</span>}
          {ctx.bad.has(node.id) && <span className="warn-b" title={ctx.bad.get(node.id)} aria-label="Needs attention">!</span>}
          <div className="k">{TYPES[node.type] ?? node.type}</div><div className="muted sm" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{summary(node, ctx) || '—'}</div></div>
        {node.type === 'condition' ? <div className="branches" style={{ marginTop: 0 }}>
          {(['yes', 'no'] as const).map((k) => <div key={k} className="branch"><span className="badge" style={{ marginTop: 6, background: k === 'yes' ? 'rgba(47,158,68,.15)' : 'rgba(224,49,49,.12)', color: k === 'yes' ? 'var(--ok)' : 'var(--bad)' }}>{k.toUpperCase()}</span><Chain ptr={{ from: node.id, key: k }} d={d} ctx={ctx} seen={seen} /></div>)}</div>
          : node.type !== 'end' ? <Chain ptr={{ from: node.id, key: 'next' }} d={d} ctx={ctx} seen={seen} /> : null}</>;
    })())}
  </>;
}

function FlowEditor({ id }: { id: number }) {
  const { canEdit } = useApp();
  const q = useAsync(() => api.get(`/api/workflows/${id}`), [id]);
  const lists = useAsync(() => api.get('/api/lists?limit=500'), []);
  const templates = useAsync(() => api.get('/api/templates?limit=500'), []);
  const segs = useAsync(() => api.get('/api/segments?limit=500'), []);
  const [name, setName] = useState(''); const [d, setD] = useState<any>(null); const [status, setStatus] = useState('draft');
  const [sel, setSel] = useState<string>('trigger'); const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState('flow'); const [showStats, setShowStats] = useState(false);
  const [serverErr, setServerErr] = useState(''); const [showProblems, setShowProblems] = useState(false);
  const stats = useAsync(() => api.get(`/api/workflows/${id}/stats`), [id]);
  useEffect(() => { const w = q.data; if (!w) return; setName(w.name); setStatus(w.status); const df = parse(w.definition, null); setD(df && df.nodes ? df : starter()); setDirty(false); }, [q.data]);
  // keep the numbers fresh while they are on screen
  useEffect(() => { if (!showStats && tab !== 'runs') return; const t = setInterval(() => stats.reload(), 3000); return () => clearInterval(t); }, [showStats, tab, id]); // eslint-disable-line
  useEffect(() => { if (!dirty) return; const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; }; window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h); }, [dirty]);
  if (q.error) return <div className="page"><ErrorBox error={q.error} onRetry={q.reload} /></div>;
  if (!d) return <Loading />;
  const probs = problems(d);
  const bad = new Map<string, string>(); for (const p of probs) if (p.node !== 'trigger' && !bad.has(p.node)) bad.set(p.node, p.msg);
  const edit = (fn: (x: any) => void) => { const x = clone(d); fn(x); setD(x); setDirty(true); setServerErr(''); };
  const save = async (): Promise<boolean> => {
    if (!name.trim()) { setServerErr('Give the automation a name'); return false; }
    const def = clone(d); prune(def);
    try {
      await api.put(`/api/workflows/${id}`, { name: name.trim(), definition: def });
      toast('Saved'); setDirty(false); setServerErr(''); q.reload(); return true;
    } catch (e) { setServerErr(errMsg(e)); toast(errMsg(e), 'error'); return false; }
  };
  const activate = async () => {
    if (probs.length) { setShowProblems(true); toast(`Fix ${probs.length} problem${probs.length === 1 ? '' : 's'} before activating`, 'error'); return; }
    if (dirty && !(await save())) return;
    try { await api.post(`/api/workflows/${id}/activate`); toast('Activated'); setStatus('active'); setServerErr(''); }
    catch (e) { setServerErr(errMsg(e)); toast(errMsg(e), 'error'); }
  };
  const ctx = { canEdit, sel, select: setSel, bad, lists: items(lists.data), templates: items(templates.data), stats: showStats ? stats.data : null,
    insert: (ptr: any, t: string) => edit((x) => { const nid = insertAt(x, ptr, t); setSel(nid); }) };
  const node = d.nodes.find((n: any) => n.id === sel);
  const nodeProbs = probs.filter((p) => p.node === (node ? node.id : 'trigger'));
  const goBack = () => { if (dirty && !window.confirm('You have unsaved changes. Leave without saving?')) return; nav('/automations'); };
  return <div className="ed">
    <div className="ed-top">
      <Button size="sm" onClick={goBack}>← Back</Button>
      <input className="inp" style={{ width: 240 }} aria-label="Automation name" value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} disabled={!canEdit} />
      <StatusBadge s={status} /><div className="grow" />
      <Check label="Show stats" checked={showStats} onChange={(v: boolean) => { setShowStats(v); if (v) stats.reload(); }} />
      <span className="muted sm" role="status">{dirty ? 'Unsaved changes' : ''}</span>
      {probs.length > 0 && canEdit && <button className="btn sm probs-btn" onClick={() => setShowProblems(!showProblems)} aria-expanded={showProblems}>{probs.length} problem{probs.length === 1 ? '' : 's'}</button>}
      {canEdit && <>
        <HelpButton topic="automations" size="sm" /><Button size="sm" variant="primary" disabled={!dirty} onClick={save}>Save</Button>
        {status === 'active' ? <Button size="sm" onClick={async () => { if (await act(() => api.post(`/api/workflows/${id}/pause`), 'Paused')) setStatus('paused'); }}>Pause</Button>
          : <Button size="sm" onClick={activate}>{status === 'paused' ? 'Resume' : 'Activate'}</Button>}</>}
    </div>
    {serverErr && <div className="err flow-err" role="alert">{serverErr}</div>}
    {showProblems && probs.length > 0 && <div className="flow-probs" role="alert"><b>Fix these before activating:</b><ul>{probs.map((p, i) => <li key={i}><button className="link" onClick={() => { setSel(p.node); setTab('flow'); }}>{p.msg}</button></li>)}</ul></div>}
    <div className="ed-top" style={{ padding: '2px 14px' }}><Tabs tabs={[['flow', 'Flow'], ['runs', 'Runs']]} value={tab} onChange={setTab} /></div>
    {tab === 'runs' ? <div style={{ padding: 16, overflow: 'auto' }}><Runs id={id} canEdit={canEdit} stats={stats.data} status={status} /></div> :
      <div className="ed-body">
        <div className="ed-canvas" onClick={() => setSel('trigger')}>
          <div className="flow" onClick={(e) => e.stopPropagation()}>
            <div className={`fnode ${sel === 'trigger' ? 'sel' : ''} ${probs.some((p) => p.node === 'trigger') ? 'bad' : ''}`} role="button" tabIndex={0} data-node="trigger" onClick={() => setSel('trigger')} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel('trigger'); } }} style={{ borderColor: sel === 'trigger' ? 'var(--accent)' : 'var(--accent-2)' }}>
              <div className="k">Trigger</div><div>{TRIGGERS[d.trigger?.type] ?? d.trigger?.type}</div></div>
            <Chain ptr={{ from: 'start' }} d={d} ctx={ctx} seen={new Set()} />
            <div className="fline" /><span className="badge">End of flow</span>
          </div></div>
        <div className="ed-props">
          {nodeProbs.length > 0 && canEdit && <div className="err" role="alert" data-testid="node-problems">{nodeProbs.map((p, i) => <div key={i}>{p.msg}</div>)}</div>}
          <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }} className="col">
            {sel === 'trigger' || !node ? <TriggerForm t={d.trigger ?? {}} set={(fn: any) => edit((x) => { x.trigger ??= {}; fn(x.trigger); })} lists={items(lists.data)} segs={items(segs.data)} />
              : <NodeForm n={node} set={(fn: any) => edit((x) => fn(x.nodes.find((m: any) => m.id === node.id)))} lists={items(lists.data)} templates={items(templates.data)}
                  up={canMoveUp(d, node.id) ? () => edit((x) => moveUp(x, node.id)) : undefined} down={canMoveDown(d, node.id) ? () => edit((x) => moveDown(x, node.id)) : undefined}
                  onDelete={() => { edit((x) => removeNode(x, node.id)); setSel('trigger'); }} />}
          </fieldset></div>
      </div>}
  </div>;
}

function TriggerForm({ t, set, lists, segs }: { t: any; set: (fn: (t: any) => void) => void; lists: any[]; segs: any[] }) {
  const up = (k: string, v: any) => set((x) => { if (v === undefined || v === '') delete x[k]; else x[k] = v; });
  const type = t.type ?? 'list_join';
  return <><h3>Trigger</h3>
    <Select label="Starts when" value={type} onChange={(v: string) => set((x) => { const keep = !!x.allowReentry; for (const k of Object.keys(x)) delete x[k]; x.type = v; x.allowReentry = keep; if (v === 'email_event') x.event = 'open'; })} options={Object.entries(TRIGGERS)} />
    {type === 'list_join' && <Select label="List" value={t.listId ?? ''} onChange={(v: string) => up('listId', v ? Number(v) : undefined)} options={[['', 'Any list'], ...lists.map((l) => [l.id, l.name])]} />}
    {type === 'segment_enter' && <Select label="Segment" value={t.segmentId ?? ''} onChange={(v: string) => up('segmentId', v ? Number(v) : undefined)} options={[['', 'Choose…'], ...segs.map((l) => [l.id, l.name])]} hint="Contacts are checked about once a minute; everyone who newly matches enters." />}
    {type === 'property_changed' && <><Input label="Property" value={t.property ?? ''} onChange={(v: string) => up('property', v)} placeholder="plan" /><Input label="Only when it becomes (optional)" value={t.value ?? ''} onChange={(v: string) => up('value', v)} placeholder="gold" /></>}
    {type === 'date_property' && <><Input label="Date property" value={t.property ?? ''} onChange={(v: string) => up('property', v)} placeholder="birthday" hint="Format YYYY-MM-DD" />
      <Input label="Time of day" value={t.time ?? ''} onChange={(v: string) => up('time', v)} placeholder="09:00" /><Input label="Days after the date (0 = on the day)" type="number" value={t.offsetDays ?? ''} onChange={(v: string) => up('offsetDays', v === '' ? undefined : Number(v))} />
      <Check label="Repeat every year" checked={t.yearly !== false} onChange={(v: boolean) => up('yearly', v ? undefined : false)} /></>}
    {type === 'email_event' && <><Select label="Event" value={t.event ?? 'open'} onChange={(v: string) => up('event', v)} options={[['open', 'Opened an email'], ['click', 'Clicked a link'], ['unsub', 'Unsubscribed'], ['bounce', 'Bounced']]} /><Input label="Campaign ID (optional)" type="number" value={t.campaignId ?? ''} onChange={(v: string) => up('campaignId', v ? Number(v) : undefined)} /></>}
    {type === 'api' && <div className="muted sm">Start it by hand from the Runs tab, or with <span className="mono">POST /api/workflows/&lt;id&gt;/trigger {'{"email": "…"}'}</span>.</div>}
    <Check label="Allow re-entry" checked={!!t.allowReentry} onChange={(v: boolean) => up('allowReentry', v ? true : undefined)} /></>;
}

function NodeForm({ n, set, lists, templates, onDelete, up: moveUpFn, down: moveDownFn }: { n: any; set: (fn: (n: any) => void) => void; lists: any[]; templates: any[]; onDelete: () => void; up?: () => void; down?: () => void }) {
  const c = n.config ?? {}; const up = (k: string, v: any) => set((x) => { (x.config ??= {})[k] = v; });
  const waitKind = c.until !== undefined ? 'until' : ['seconds', 'minutes', 'hours', 'days'].find((k) => c[k] !== undefined) ?? 'hours';
  const setWait = (kind: string, val: any) => set((x) => { x.config = kind === 'until' ? { until: val } : { [kind]: val === '' ? '' : Number(val) }; });
  const condMode = c.rules ? 'rules' : 'check';
  const setPairs = (pairs: [string, string][]) => set((x) => { x.config.set = Object.fromEntries(pairs); });
  const pairs = Object.entries(c.set ?? {}) as [string, string][];
  return <>
    <div className="row"><h3 className="grow">{TYPES[n.type]}</h3><span className="muted mono sm">{n.id}</span></div>
    {n.type === 'send_email' && <>
      <Select label="Template" value={c.templateId ?? ''} onChange={(v: string) => up('templateId', v ? Number(v) : '')} options={[['', 'Choose template…'], ...templates.map((t) => [t.id, t.name])]} />
      <Input label="Subject (override)" value={c.subject ?? ''} onChange={(v: string) => up('subject', v)} hint="Leave empty to use the template subject. Templates like {{var:name}} work." /><Input label="From email" value={c.fromEmail ?? ''} onChange={(v: string) => up('fromEmail', v)} placeholder="hello@example.com" hint="Empty = first sender in Settings." /><Input label="From name" value={c.fromName ?? ''} onChange={(v: string) => up('fromName', v)} /></>}
    {n.type === 'wait' && <>
      <Select label="Wait type" value={waitKind} onChange={(v: string) => setWait(v, v === 'until' ? 'property:birthday' : 1)} options={[['seconds', 'Seconds'], ['minutes', 'Minutes'], ['hours', 'Hours'], ['days', 'Days'], ['until', 'Until a date property']]} />
      {waitKind === 'until' ? <Input label="Until (e.g. property:birthday)" value={c.until ?? ''} onChange={(v: string) => setWait('until', v)} /> : <Input label={`Number of ${waitKind}`} type="number" min={0} value={c[waitKind] ?? ''} onChange={(v: string) => setWait(waitKind, v)} />}</>}
    {n.type === 'condition' && <>
      <Select label="Check" value={condMode} onChange={(v: string) => set((x) => { x.config = v === 'rules' ? { rules: { op: 'and', conditions: [{ field: 'email', cmp: 'contains', value: '' }] } } : { check: 'opened_last_email', withinHours: 24 }; })} options={[['check', 'Last email engagement'], ['rules', 'Contact matches rules']]} />
      {condMode === 'check' ? <><Select label="Question" value={c.check ?? 'opened_last_email'} onChange={(v: string) => up('check', v)} options={[['opened_last_email', 'Opened last email?'], ['clicked_last_email', 'Clicked last email?']]} /><Input label="Within hours" type="number" min={1} value={c.withinHours ?? ''} onChange={(v: string) => up('withinHours', v === '' ? '' : Number(v))} /></>
        : <RuleGroup g={c.rules} lists={lists} onChange={(g) => up('rules', g)} />}</>}
    {n.type === 'update_contact' && <Field label="Set fields" hint="Use name or prop:<property>. Values may use templates like {{name}}.">
      <div className="col gap-s">{pairs.map(([k, v], i) => <div className="row gap-s" key={i}><input className="inp" aria-label={`Field ${i + 1}`} value={k} onChange={(e) => setPairs(pairs.map((p, j) => (j === i ? [e.target.value, p[1]] : p)))} placeholder="prop:plan" /><input className="inp" aria-label={`Value ${i + 1}`} value={String(v ?? '')} onChange={(e) => setPairs(pairs.map((p, j) => (j === i ? [p[0], e.target.value] : p)))} /><Button size="sm" variant="ghost" aria-label={`Remove field ${i + 1}`} onClick={() => setPairs(pairs.filter((_, j) => j !== i))}>✕</Button></div>)}<Button size="sm" onClick={() => set((x) => { x.config.set = { ...(x.config.set ?? {}), ['prop:' + (Object.keys(x.config.set ?? {}).length ? 'field' + (pairs.length + 1) : 'plan')]: '' }; })}>+ Field</Button></div></Field>}
    {(n.type === 'add_to_list' || n.type === 'remove_from_list') && <Select label="List" value={c.listId ?? ''} onChange={(v: string) => up('listId', v ? Number(v) : '')} options={[['', 'Choose list…'], ...lists.map((l) => [l.id, l.name])]} />}
    {n.type === 'webhook' && <><Input label="URL" value={c.url ?? ''} onChange={(v: string) => up('url', v)} placeholder="https://" /><Select label="Method" value={c.method ?? 'POST'} onChange={(v: string) => up('method', v)} options={['POST', 'PUT', 'GET']} /><Area label="Body" code value={typeof c.body === 'string' ? c.body : JSON.stringify(c.body ?? {})} onChange={(v: string) => up('body', v)} hint="Leave empty to send the contact as JSON. Templates like {{email}} work." />
      <Check label="Continue even if the call fails" checked={!!c.continueOnError} onChange={(v: boolean) => up('continueOnError', v)} /></>}
    {n.type === 'end' && <div className="muted">The contact leaves the automation here.</div>}
    <div className="hr" />
    <div className="row gap-s">{(moveUpFn || moveDownFn) && <><Button size="sm" disabled={!moveUpFn} onClick={moveUpFn}>Move up</Button><Button size="sm" disabled={!moveDownFn} onClick={moveDownFn}>Move down</Button></>}<div className="grow" /><Button className="danger" onClick={onDelete}>Delete step</Button></div>
  </>;
}

const logLine = (e: any) => <li key={`${e.t}${e.msg}${e.node}`} className={`log-${e.type}`}><span className="muted mono">{String(e.t ?? '').slice(11, 19)}</span> <b>{e.node ?? '·'}</b> <span>{e.msg}</span></li>;

function Runs({ id, canEdit, stats, status }: { id: number; canEdit: boolean; stats: any; status: string }) {
  const [rstatus, setStatus] = useState(''); const [page, setPage] = useState(1);
  const q = useAsync(() => api.get(`/api/workflows/${id}/runs` + qs({ status: rstatus, page })), [id, rstatus, page]);
  useEffect(() => { const t = setInterval(() => q.reload(), 3000); return () => clearInterval(t); }, [id, rstatus, page]); // eslint-disable-line
  const [trig, setTrig] = useState(''); const [open, setOpen] = useState<any>(null);
  const doTrigger = async () => { const email = trig.trim(); setTrig(''); if (await act(() => api.post(`/api/workflows/${id}/trigger`, { email }), 'Triggered')) q.reload(); else setTrig((cur) => cur || email); };
  return <div className="col" style={{ gap: 14 }}>
    {stats && <div className="grid g4" data-testid="run-stats">{[['Entered', stats.entered], ['Completed', stats.completed], ['Running / waiting', `${stats.running ?? 0} / ${stats.waiting ?? 0}`], ['Emails sent', stats.emailsSent], ['Opens', stats.opens], ['Clicks', stats.clicks], ['Failed', stats.failed], ['Canceled', stats.canceled]].map(([l, v]) => <div key={l as string} className="card stat"><div className="l">{l}</div><div className="v">{typeof v === 'number' ? num(v) : v ?? 0}</div></div>)}</div>}
    <div className="card"><div className="toolbar"><select className="inp" aria-label="Run status" value={rstatus} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All runs</option>{['running', 'waiting', 'completed', 'failed', 'canceled'].map((s) => <option key={s}>{s}</option>)}</select>
      {canEdit && <form className="row right" onSubmit={(e) => { e.preventDefault(); if (trig.trim()) doTrigger(); }}><input className="inp" type="email" placeholder="email to trigger manually" aria-label="Trigger email" value={trig} onChange={(e) => setTrig(e.target.value)} /><Button variant="primary" type="submit" disabled={!trig.trim()} title={status !== 'active' ? 'Activate the automation first' : undefined}>Trigger</Button></form>}</div>
      <Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title="No runs yet">{status === 'active' ? 'Runs appear when contacts enter this automation.' : 'This automation is not active. Activate it so contacts can enter.'}</Empty> : <table className="t"><thead><tr><th>Run</th><th>Contact</th><th>Status</th><th>Current step</th><th>Wakes at</th><th /></tr></thead><tbody>{items(d).map((r: any) => <tr key={r.id} className="click" data-run={r.id} onClick={() => setOpen(r)}><td>#{r.id}</td><td>{r.contact_email ?? r.contact_id}</td><td><StatusBadge s={r.status} /></td><td className="mono">{r.current_node ?? '–'}</td><td className="muted">{fmtDate(r.wake_at)}</td><td className="right" onClick={(e) => e.stopPropagation()}>{canEdit && ['running', 'waiting'].includes(r.status) && <Button size="sm" onClick={async () => { await act(() => api.post(`/api/workflows/${id}/runs/${r.id}/cancel`), 'Canceled'); q.reload(); stats && 0; }}>Cancel</Button>}</td></tr>)}</tbody></table>}</Async>
      <Pager page={page} limit={50} total={q.data ? (typeof (q.data as any).total === 'number' ? (q.data as any).total : items(q.data).length) : 0} onPage={setPage} /></div>
    {open && <Modal title={`Run #${open.id} · ${open.contact_email ?? ''}`} onClose={() => setOpen(null)}><ul className="runlog">{parse(open.log, []).map(logLine)}</ul></Modal>}
  </div>;
}
void toast; void uid;
