import { useEffect, useMemo, useState } from 'react';
import { api, download, items, totalOf, qs, toast } from '../api';
import { Group } from './contacts';
import './audience.css';
import { Area, Async, Badge, Button, Check, Confirm, CopyBox, Empty, Field, Input, Menu, Modal, PageHead, Pager, Select, Tabs, act, copy, fmtDate, nav, parse, useApp, useAsync, useDebounced, num } from '../ui';
import { HelpButton } from '../guides';

const TAB_INFO: Record<string, string> = {
  lists: 'A list is a group of contacts you add on purpose: by import, a signup form or by hand. Send campaigns to a list.',
  segments: 'A segment is a saved filter ("plan is pro and city is Pune"). It updates by itself as contacts change, so nobody has to maintain it.',
  forms: 'Signup forms collect new subscribers into a list. Share the hosted link or paste the embed code into your website.',
  suppressions: 'Addresses here are never emailed by any campaign, automation or API send. Bounces, spam complaints and unsubscribes land here automatically.',
};

export function AudiencePage({ tab }: { tab?: string }) {
  const t = tab && TAB_INFO[tab] ? tab : 'lists';
  const [bump, setBump] = useState(0);
  const changed = () => setBump((b) => b + 1);
  const counts = useAsync(async () => {
    const [l, s, f, sp] = await Promise.all([api.get('/api/lists?limit=500'), api.get('/api/segments?limit=500'), api.get('/api/forms?limit=500'), api.get('/api/suppressions?limit=1')]);
    return { lists: totalOf(l), segments: totalOf(s), forms: totalOf(f), suppressions: totalOf(sp) } as Record<string, number>;
  }, [bump]);
  const label = (k: string, l: string) => <>{l}{counts.data && <span className="au-count">{num(counts.data[k])}</span>}</>;
  return <>
    <PageHead title="Audiences" sub="Who receives your email: lists, segments, signup forms and suppressions"><HelpButton topic="audience" /></PageHead>
    <Tabs tabs={[['lists', label('lists', 'Lists')], ['segments', label('segments', 'Segments')], ['forms', label('forms', 'Forms')], ['suppressions', label('suppressions', 'Suppressions')]]} value={t} onChange={(v) => nav('/audience/' + v)} />
    <p className="au-intro">{TAB_INFO[t]}</p>
    {t === 'lists' && <Lists onChange={changed} />}{t === 'segments' && <Segments onChange={changed} />}{t === 'forms' && <Forms onChange={changed} />}{t === 'suppressions' && <Suppressions onChange={changed} />}
  </>;
}

/** Split pasted text into addresses: commas, semicolons, spaces or new lines. */
const splitEmails = (s: string) => [...new Set(s.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
const looksEmail = (s: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s);
const plural = (n: number, one: string, many = one + 's') => `${num(n)} ${n === 1 ? one : many}`;

function SearchBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return <input className="inp au-search" type="search" placeholder={label + '…'} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />;
}

// ---------------- Lists ----------------
function MemberBar({ c }: { c: any }) {
  const s = c.subscribed ?? 0, p = c.pending ?? 0, u = c.unsubscribed ?? 0; const tot = s + p + u;
  return <div className="au-members">
    <div className="au-bar" aria-hidden="true">{tot > 0 && <><i className="s" style={{ width: `${(s / tot) * 100}%` }} /><i className="p" style={{ width: `${(p / tot) * 100}%` }} /><i className="u" style={{ width: `${(u / tot) * 100}%` }} /></>}</div>
    <div className="au-legend"><span><b>{num(s)}</b> subscribed</span>{p > 0 && <span className="p"><b>{num(p)}</b> pending</span>}{u > 0 && <span className="u"><b>{num(u)}</b> unsubscribed</span>}</div>
  </div>;
}

function Lists({ onChange }: { onChange: () => void }) {
  const { canEdit } = useApp();
  const q = useAsync(() => api.get('/api/lists?limit=500'), []);
  const [edit, setEdit] = useState<any>(null); const [del, setDel] = useState<any>(null); const [view, setView] = useState<any>(null);
  const [search, setSearch] = useState('');
  const reload = () => { q.reload(); onChange(); };
  const all = items(q.data);
  const shown = all.filter((l: any) => !search || l.name.toLowerCase().includes(search.toLowerCase()));
  const newList = () => setEdit({ name: '', double_opt_in: 0 });
  return <div className="card">
    <div className="card-h"><h3 className="grow">Lists</h3>{all.length > 5 && <SearchBox label="Search lists" value={search} onChange={setSearch} />}{canEdit && <Button variant="primary" onClick={newList}>New list</Button>}</div>
    <Async q={q}>{() => all.length === 0 ? <Empty title="No lists yet">
      <div className="au-empty">Create a list such as <b>Newsletter</b> or <b>Customers</b>, then fill it by importing a CSV in Contacts, with a signup form, or by adding addresses by hand.</div>
      {canEdit && <Button variant="primary" onClick={newList}>Create your first list</Button>}</Empty> :
      shown.length === 0 ? <Empty title={`No list matches "${search}"`} /> :
      <div className="tablewrap"><table className="t au-table"><thead><tr><th>Name</th><th>Members</th><th>Opt-in</th><th /></tr></thead><tbody>
        {shown.map((l: any) => { const c = l.counts ?? {}; return <tr key={l.id} className="click" onClick={() => setView(l)}>
          <td><button type="button" className="cx-link" onClick={(e) => { e.stopPropagation(); setView(l); }}>{l.name}</button><div className="muted sm">Created {fmtDate(l.created_at).slice(0, 10)}</div></td>
          <td><MemberBar c={c} /></td>
          <td>{l.double_opt_in ? <Badge kind="info">double</Badge> : <Badge>single</Badge>}</td>
          <td className="right au-actions" onClick={(e) => e.stopPropagation()}><Button size="sm" onClick={() => setView(l)}>Members</Button>{canEdit && <Button size="sm" onClick={() => setEdit(l)}>Edit</Button>}
            <Menu label="More" items={[['View in Contacts', () => nav(`/contacts?list=${l.id}`)], ['Export CSV', () => act(() => download('/api/contacts/export' + qs({ list: l.id }), `${l.name.replace(/[^\w-]+/g, '_')}.csv`))], ...(canEdit ? [['Delete list', () => setDel(l)] as [string, () => void]] : [])]} /></td></tr>; })}</tbody></table></div>}</Async>
    {edit && <Modal title={edit.id ? 'Edit list' : 'New list'} onClose={() => setEdit(null)} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" disabled={!edit.name?.trim()} onClick={async () => { const body = { name: edit.name.trim(), double_opt_in: edit.double_opt_in ? 1 : 0 }; const r = await act(() => edit.id ? api.patch(`/api/lists/${edit.id}`, body) : api.post('/api/lists', body), 'Saved'); if (r) { setEdit(null); reload(); } }}>Save</Button></>}>
      <Input label="Name" value={edit.name} onChange={(v: string) => setEdit({ ...edit, name: v })} placeholder="e.g. Newsletter" autoFocus />
      <Check label="Double opt-in (subscribers confirm by email)" checked={!!edit.double_opt_in} onChange={(v: boolean) => setEdit({ ...edit, double_opt_in: v })} />
      <div className="muted sm">{edit.double_opt_in ? 'New addresses get a confirmation email and stay "pending" until they click the link. Best for public signup forms: it keeps fake and mistyped addresses out.' : 'New addresses are subscribed immediately. Fine for customers you already know.'}</div></Modal>}
    {del && <Confirm title="Delete list" yes="Delete list" text={`Delete "${del.name}"? Its ${plural((del.counts?.subscribed ?? 0) + (del.counts?.pending ?? 0) + (del.counts?.unsubscribed ?? 0), 'member')} stay in Contacts; only the list is removed. Signup forms that add to this list will stop adding to any list.`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/lists/${del.id}`), 'List deleted'); setDel(null); reload(); }} />}
    {view && <ListMembers list={view} onClose={() => { setView(null); reload(); }} />}
  </div>;
}

function ListMembers({ list, onClose }: { list: any; onClose: () => void }) {
  const { canEdit } = useApp();
  const [page, setPage] = useState(1); const [email, setEmail] = useState(''); const [st, setSt] = useState(''); const [mq, setMq] = useState('');
  const [bulk, setBulk] = useState<string | null>(null); const [bulkRes, setBulkRes] = useState('');
  const dmq = useDebounced(mq);
  const info = useAsync(() => api.get(`/api/lists/${list.id}`), []);
  const q = useAsync(() => api.get(`/api/lists/${list.id}/members` + qs({ page, limit: 20, status: st, q: dmq })), [page, st, dmq]);
  const reload = () => { q.reload(); info.reload(); };
  const c = info.data?.counts ?? list.counts ?? {};
  const act1 = async (m: any, action: string, msg: string) => { if (await act(() => api.post(`/api/lists/${list.id}/members`, { contactIds: [m.contact_id ?? m.id], action }), msg)) reload(); };
  const bulkEmails = bulk ? splitEmails(bulk) : [];
  const bulkGood = bulkEmails.filter(looksEmail);
  const addOne = async () => {
    const e = email.trim();
    if (!looksEmail(e)) { toast(`"${e}" is not a valid email address`, 'error'); return; }
    if (await act(() => api.post(`/api/lists/${list.id}/members`, { emails: [e], action: 'add' }), list.double_opt_in ? 'Added: confirmation email sent' : 'Added')) { setEmail(''); reload(); }
  };
  return <Modal title={`Members of ${list.name}`} size="wide" onClose={onClose}>
    <div className="au-mhead"><MemberBar c={c} />{list.double_opt_in ? <Badge kind="info">double opt-in</Badge> : null}</div>
    {list.double_opt_in && canEdit ? <div className="muted sm">This list uses double opt-in: addresses you add get a confirmation email and stay <b>pending</b> until they click it.</div> : null}
    {canEdit && <div className="row au-add"><Input placeholder="email@example.com (adds or creates)" aria-label="Email to add" value={email} onChange={setEmail} onKeyDown={(e: any) => e.key === 'Enter' && email.trim() && addOne()} />
      <Button variant="primary" disabled={!email.trim()} onClick={addOne}>Add</Button>
      <Button onClick={() => { setBulk(bulk === null ? '' : null); setBulkRes(''); }}>{bulk === null ? 'Add many…' : 'Hide'}</Button></div>}
    {bulk !== null && <div className="au-bulk">
      <Area label="Paste email addresses (one per line, or separated by commas)" rows={5} value={bulk} onChange={setBulk} placeholder={'asha@example.com\nben@example.com, cy@example.com'} />
      <div className="row"><span className="muted sm grow">{bulkEmails.length ? `${plural(bulkGood.length, 'valid address', 'valid addresses')}${bulkEmails.length > bulkGood.length ? `, ${bulkEmails.length - bulkGood.length} invalid (skipped)` : ''}` : 'New addresses are created as contacts too.'}{bulkRes && <b className="ok-t"> {bulkRes}</b>}</span>
        <Button variant="primary" disabled={!bulkGood.length} onClick={async () => { const r: any = await act(() => api.post(`/api/lists/${list.id}/members`, { emails: bulkGood, action: 'add' })); if (r) { setBulkRes(`Done: ${plural(r.changed, 'address', 'addresses')} added.`); setBulk(''); reload(); } }}>{`Add ${bulkGood.length || ''} to list`}</Button></div></div>}
    <div className="row"><input className="inp" placeholder="Search members…" aria-label="Search members" value={mq} onChange={(e) => { setMq(e.target.value); setPage(1); }} />
      <select className="inp au-narrow" aria-label="Member status" value={st} onChange={(e) => { setSt(e.target.value); setPage(1); }}><option value="">All statuses</option><option value="subscribed">subscribed</option><option value="pending">pending</option><option value="unsubscribed">unsubscribed</option></select>
      <span className="muted sm au-nowrap">{q.data ? plural(totalOf(q.data), 'member') : ''}</span>
      <Button size="sm" onClick={() => act(() => download('/api/contacts/export' + qs({ list: list.id }), `${list.name.replace(/[^\w-]+/g, '_')}.csv`))}>Export CSV</Button></div>
    <Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title={mq || st ? 'No members match' : 'No members yet'}>{!mq && !st && canEdit ? 'Add an address above, import a CSV in Contacts, or connect a signup form to this list.' : null}</Empty> :
      <div className="tablewrap"><table className="t"><thead><tr><th>Email</th><th>Name</th><th>Status</th><th>Joined</th><th /></tr></thead><tbody>{items(d).map((m: any) => { const s = m.list_status ?? m.status; return <tr key={m.id ?? m.contact_id ?? m.email}>
        <td className="au-email">{m.email}</td><td>{m.name}</td>
        <td><Badge kind={s === 'subscribed' ? 'ok' : s === 'pending' ? 'warn' : ''}>{s}</Badge></td>
        <td className="muted sm">{fmtDate(m.subscribed_at).slice(0, 10)}</td>
        <td className="right au-actions">{canEdit && <>{s !== 'unsubscribed' && <Button size="sm" onClick={() => act1(m, 'unsubscribe', 'Unsubscribed from this list')}>Unsubscribe</Button>}<Button size="sm" onClick={() => act1(m, 'remove', 'Removed from list')}>Remove</Button></>}</td></tr>; })}</tbody></table></div>}</Async>
    {q.data && totalOf(q.data) > 20 && <Pager page={page} limit={20} total={totalOf(q.data)} onPage={setPage} />}
    {canEdit && <div className="muted sm"><b>Unsubscribe</b> keeps the person on record so a later import or form can never re-add them by accident. <b>Remove</b> just takes them off this list.</div>}
  </Modal>;
}

// ---------------- Segments ----------------
const FIELDS: [string, string][] = [['email', 'Email'], ['name', 'Name'], ['status', 'Status'], ['created_at', 'Created at'], ['prop:', 'Property…'], ['list', 'List'], ['engagement', 'Engagement']];
const CMPS = ['eq', 'neq', 'contains', 'not_contains', 'starts', 'ends', 'gt', 'gte', 'lt', 'lte', 'exists', 'not_exists'];
const CMP_L: Record<string, string> = { eq: 'is', neq: 'is not', contains: 'contains', not_contains: 'does not contain', starts: 'starts with', ends: 'ends with', gt: '>', gte: '≥', lt: '<', lte: '≤', exists: 'exists', not_exists: 'does not exist', in_list: 'is in list', not_in_list: 'is not in list', opened_last_days: 'opened in last N days', clicked_last_days: 'clicked in last N days', not_opened_last_days: 'did not open in last N days', not_clicked_last_days: 'did not click in last N days', received_last_days: 'received in last N days' };
const ENG = ['opened_last_days', 'clicked_last_days', 'not_opened_last_days', 'not_clicked_last_days', 'received_last_days'];
const fieldKind = (f: string) => (f.startsWith('prop:') ? 'prop:' : f);
const cmpsFor = (f: string) => (f === 'list' ? ['in_list', 'not_in_list'] : f === 'engagement' ? ENG : CMPS);
const isGroup = (n: any) => n && Array.isArray(n.conditions);
const PROPS_DL = 'mf-prop-names';

/** Plain-English summary of a rule tree, e.g. `plan is "pro" and city is "Pune"`. */
export function describeRules(g: any, lists: any[] = [], top = true): string {
  const parts = (g?.conditions ?? []).map((c: any) => (isGroup(c) ? `(${describeRules(c, lists, false)})` : describeCond(c, lists))).filter(Boolean);
  if (!parts.length) return top ? 'Everyone (no rules yet)' : '';
  return parts.join(g.op === 'or' ? ' or ' : ' and ');
}
function describeCond(c: any, lists: any[]): string {
  const k = fieldKind(c.field ?? '');
  if (k === 'engagement') return (CMP_L[c.cmp] ?? c.cmp).replace('N', String(c.value || 'N'));
  if (k === 'list') { const l = lists.find((x) => x.id === Number(c.value)); return `${c.cmp === 'not_in_list' ? 'not in' : 'in'} list "${l?.name ?? '?'}"`; }
  const f = k === 'prop:' ? (c.field.slice(5) || 'property') : (FIELDS.find(([v]) => v === k)?.[1] ?? k).toLowerCase();
  if (c.cmp === 'exists' || c.cmp === 'not_exists') return `${f} ${CMP_L[c.cmp]}`;
  return `${f} ${CMP_L[c.cmp] ?? c.cmp} "${c.value ?? ''}"`;
}

function Cond({ c, onChange, onDel, lists }: { c: any; onChange: (c: any) => void; onDel: () => void; lists: any[] }) {
  const k = fieldKind(c.field); const cmps = cmpsFor(k);
  const noVal = c.cmp === 'exists' || c.cmp === 'not_exists';
  return <div className="cond">
    <select className="inp" aria-label="Field" value={k} onChange={(e) => { const f = e.target.value; onChange({ field: f === 'prop:' ? 'prop:' : f, cmp: cmpsFor(f)[0], value: f === 'engagement' ? 30 : '' }); }}>{FIELDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    {k === 'prop:' && <input className="inp" aria-label="Property name" placeholder="property name" list={PROPS_DL} value={c.field.slice(5)} onChange={(e) => onChange({ ...c, field: 'prop:' + e.target.value })} />}
    <select className="inp" aria-label="Comparison" value={c.cmp} onChange={(e) => onChange({ ...c, cmp: e.target.value })}>{cmps.map((m) => <option key={m} value={m}>{CMP_L[m]}</option>)}</select>
    {!noVal && (k === 'list' ? <select className="inp" aria-label="List" value={c.value ?? ''} onChange={(e) => onChange({ ...c, value: Number(e.target.value) })}><option value="">Choose list…</option>{lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
      : k === 'status' ? <select className="inp" aria-label="Value" value={c.value ?? ''} onChange={(e) => onChange({ ...c, value: e.target.value })}><option value="">Choose…</option>{['active', 'unsubscribed', 'bounced', 'blocked', 'pending'].map((s) => <option key={s}>{s}</option>)}</select>
      : <input className="inp" aria-label="Value" type={k === 'engagement' ? 'number' : k === 'created_at' ? 'date' : 'text'} min={k === 'engagement' ? 1 : undefined} value={c.value ?? ''} onChange={(e) => onChange({ ...c, value: k === 'engagement' ? Number(e.target.value) : e.target.value })} placeholder={k === 'engagement' ? 'days' : 'value'} />)}
    <Button size="sm" variant="ghost" onClick={onDel} aria-label="Remove condition">✕</Button>
  </div>;
}
export function RuleGroup({ g, onChange, onDel, lists, depth = 0 }: { g: any; onChange: (g: any) => void; onDel?: () => void; lists: any[]; depth?: number }) {
  const set = (i: number, n: any) => onChange({ ...g, conditions: g.conditions.map((x: any, j: number) => (j === i ? n : x)) });
  const rm = (i: number) => onChange({ ...g, conditions: g.conditions.filter((_: any, j: number) => j !== i) });
  return <div className="grp">
    {depth === 0 && <PropNames />}
    <div className="row"><span className="muted">Match</span><select className="inp" style={{ width: 'auto' }} aria-label="Match mode" value={g.op} onChange={(e) => onChange({ ...g, op: e.target.value })}><option value="and">ALL of</option><option value="or">ANY of</option></select><span className="muted">these:</span>{onDel && <Button size="sm" variant="ghost" className="right" onClick={onDel}>Remove group</Button>}</div>
    {g.conditions.length === 0 && <div className="muted sm">No rules: matches every contact. Add a condition below.</div>}
    {g.conditions.map((c: any, i: number) => isGroup(c) ? <RuleGroup key={i} g={c} lists={lists} depth={depth + 1} onChange={(n) => set(i, n)} onDel={() => rm(i)} /> : <Cond key={i} c={c} lists={lists} onChange={(n) => set(i, n)} onDel={() => rm(i)} />)}
    <div className="row"><Button size="sm" onClick={() => onChange({ ...g, conditions: [...g.conditions, { field: 'email', cmp: 'contains', value: '' }] })}>+ Condition</Button>
      {depth < 3 && <Button size="sm" onClick={() => onChange({ ...g, conditions: [...g.conditions, { op: 'and', conditions: [{ field: 'email', cmp: 'contains', value: '' }] }] })}>+ Group</Button>}</div>
  </div>;
}
/** Suggestions for the "property name" boxes: the account's custom properties. */
function PropNames() {
  const q = useAsync(() => api.get('/api/contact-properties'), []);
  return <datalist id={PROPS_DL}>{items(q.data).map((p: any) => <option key={p.name} value={p.name} />)}</datalist>;
}

const PRESETS: { label: string; name: string; rules: any }[] = [
  { label: 'Opened in the last 30 days', name: 'Engaged: opened in last 30 days', rules: { op: 'and', conditions: [{ field: 'engagement', cmp: 'opened_last_days', value: 30 }] } },
  { label: 'Clicked in the last 30 days', name: 'Clicked in last 30 days', rules: { op: 'and', conditions: [{ field: 'engagement', cmp: 'clicked_last_days', value: 30 }] } },
  { label: 'No opens in 90 days', name: 'Inactive: no opens in 90 days', rules: { op: 'and', conditions: [{ field: 'engagement', cmp: 'not_opened_last_days', value: 90 }] } },
  { label: 'By property (e.g. plan is pro)', name: '', rules: { op: 'and', conditions: [{ field: 'prop:', cmp: 'eq', value: '' }] } },
  { label: 'Email domain (e.g. @gmail.com)', name: '', rules: { op: 'and', conditions: [{ field: 'email', cmp: 'ends', value: '@gmail.com' }] } },
];

function Segments({ onChange }: { onChange: () => void }) {
  const { canEdit } = useApp();
  const q = useAsync(() => api.get('/api/segments?limit=500&counts=1'), []);
  const lists = useAsync(() => api.get('/api/lists?limit=500'), []);
  const [edit, setEdit] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const [search, setSearch] = useState('');
  const reload = () => { q.reload(); onChange(); };
  const all = items(q.data); const ls = items(lists.data);
  const shown = all.filter((s: any) => !search || s.name.toLowerCase().includes(search.toLowerCase()));
  const open = (s: any) => setEdit({ ...s, rules: parse(s.rules, { op: 'and', conditions: [] }) });
  const newSeg = () => setEdit({ name: '', rules: { op: 'and', conditions: [{ field: 'email', cmp: 'contains', value: '' }] } });
  return <div className="card">
    <div className="card-h"><h3 className="grow">Segments</h3>{all.length > 5 && <SearchBox label="Search segments" value={search} onChange={setSearch} />}{canEdit && <Button variant="primary" onClick={newSeg}>New segment</Button>}</div>
    <Async q={q}>{() => all.length === 0 ? <Empty title="No segments yet">
      <div className="au-empty">Example: <b>plan is "pro" and opened in the last 30 days</b>. Segments update automatically and can be used as a campaign audience.</div>
      {canEdit && <Button variant="primary" onClick={newSeg}>Create your first segment</Button>}</Empty> :
      shown.length === 0 ? <Empty title={`No segment matches "${search}"`} /> :
      <div className="tablewrap"><table className="t au-table"><thead><tr><th>Name</th><th>Rules</th><th className="au-num">Contacts now</th><th /></tr></thead><tbody>{shown.map((s: any) => <tr key={s.id} className="click" onClick={() => open(s)}>
        <td><button type="button" className="cx-link" onClick={(e) => { e.stopPropagation(); open(s); }}>{s.name}</button></td>
        <td className="muted au-rules" title={describeRules(parse(s.rules, {}), ls)}>{describeRules(parse(s.rules, {}), ls)}</td>
        <td className="au-num"><b>{s.count === null || s.count === undefined ? '–' : num(s.count)}</b></td>
        <td className="right au-actions" onClick={(e) => e.stopPropagation()}><Button size="sm" onClick={() => open(s)}>{canEdit ? 'Edit' : 'View'}</Button>
          <Menu label="More" items={[['View contacts', () => nav(`/contacts?segment=${s.id}`)], ...(canEdit ? [['Duplicate', () => setEdit({ name: `${s.name} (copy)`, rules: parse(s.rules, { op: 'and', conditions: [] }) })], ['Delete segment', () => setDel(s)]] as [string, () => void][] : [])]} /></td></tr>)}</tbody></table></div>}</Async>
    {edit && <SegmentEditor seg={edit} lists={ls} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    {del && <Confirm title="Delete segment" yes="Delete segment" text={`Delete "${del.name}"? No contacts are deleted; only the saved filter is removed. Campaigns or automations that use it will need a new audience.`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/segments/${del.id}`), 'Segment deleted'); setDel(null); reload(); }} />}
  </div>;
}
function SegmentEditor({ seg, lists, onClose, onSaved }: { seg: any; lists: any[]; onClose: () => void; onSaved: () => void }) {
  const { canEdit } = useApp();
  const [name, setName] = useState(seg.name); const [rules, setRules] = useState(seg.rules);
  const [prev, setPrev] = useState<any>(null); const [perr, setPerr] = useState('');
  const dr = useDebounced(JSON.stringify(rules), 400);
  useEffect(() => { let live = true; setPerr(''); api.post('/api/segments/preview', { rules: JSON.parse(dr) }).then((r) => live && setPrev(r)).catch((e) => live && (setPrev(null), setPerr(e.message))); return () => { live = false; }; }, [dr]);
  const summary = useMemo(() => describeRules(rules, lists), [rules, lists]);
  return <Modal title={seg.id ? (canEdit ? 'Edit segment' : 'Segment') : 'New segment'} size="wide" onClose={onClose} footer={<><Button onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</Button>{canEdit && <Button variant="primary" disabled={!name?.trim()} onClick={async () => { const r = await act(() => seg.id ? api.patch(`/api/segments/${seg.id}`, { name: name.trim(), rules }) : api.post('/api/segments', { name: name.trim(), rules }), 'Saved'); if (r) onSaved(); }}>Save</Button>}</>}>
    <Input label="Segment name" value={name} onChange={setName} placeholder="e.g. Pro customers in Pune" />
    {!seg.id && canEdit && <div className="au-presets"><span className="muted sm">Quick start:</span>{PRESETS.map((p) => <button type="button" key={p.label} className="au-chip" onClick={() => { setRules(p.rules); if (p.name && !name) setName(p.name); }}>{p.label}</button>)}</div>}
    <RuleGroup g={rules} onChange={setRules} lists={lists} />
    <div className="card card-b au-preview" aria-live="polite">
      <div className="row"><div className="au-big" data-testid="seg-count">{prev ? num(prev.count) : perr ? '–' : '…'}</div><div className="muted">matching contacts right now (live)</div></div>
      <div className="sm"><span className="muted">In words:</span> {summary}</div>
      {perr && <div className="err mt">{perr}</div>}
      {prev?.sample?.length > 0 && <div className="au-sample">{prev.sample.map((c: any) => <span key={c.email} className="au-chip static">{c.email}</span>)}{prev.count > prev.sample.length && <span className="muted sm">+{num(prev.count - prev.sample.length)} more</span>}</div>}
    </div>
  </Modal>;
}

// ---------------- Forms ----------------
const defCfg = () => ({ title: 'Join our newsletter', description: 'Get updates in your inbox.', fields: [{ name: 'email', label: 'Email', required: true, type: 'email' }, { name: 'name', label: 'Name', required: false, type: 'text' }], buttonText: 'Subscribe', successMessage: 'Thanks! Please check your inbox.', redirectUrl: '', theme: { primary: '#e8590c', bg: '#ffffff', text: '#1c2430', radius: 8, font: 'system-ui, sans-serif' }, consent: false, consentText: 'I agree to receive emails.' });
const formUrl = (f: any) => f.url ?? `${location.origin}/f/${f.id}`;
const embedCode = (f: any) => f.embed_code ?? `<script src="${location.origin}/f/${f.id}/embed.js" async></script>`;
function Forms({ onChange }: { onChange: () => void }) {
  const { canEdit } = useApp();
  const q = useAsync(() => api.get('/api/forms?limit=500'), []);
  const lists = useAsync(() => api.get('/api/lists?limit=500'), []);
  const [edit, setEdit] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const reload = () => { q.reload(); onChange(); };
  const ls = items(lists.data);
  const open = (f: any) => setEdit({ ...f, config: { ...defCfg(), ...parse(f.config, {}) } });
  const newForm = () => setEdit({ name: 'Newsletter signup', list_id: ls[0]?.id ?? null, config: defCfg() });
  return <div className="card">
    <div className="card-h"><h3 className="grow">Signup forms</h3>{canEdit && <Button variant="primary" onClick={newForm}>New form</Button>}</div>
    <Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title="No forms yet">
      <div className="au-empty">Build a form once, then share its link (on Instagram, WhatsApp, a QR code) or paste one line of code into your website. Every signup goes straight into a list.</div>
      {canEdit && <Button variant="primary" onClick={newForm}>Create your first form</Button>}</Empty> :
      <div className="tablewrap"><table className="t au-table"><thead><tr><th>Name</th><th>Adds to list</th><th>Link</th><th /></tr></thead><tbody>{items(d).map((f: any) => { const l = ls.find((x: any) => x.id === f.list_id); return <tr key={f.id} className="click" onClick={() => open(f)}>
        <td><button type="button" className="cx-link" onClick={(e) => { e.stopPropagation(); open(f); }}>{f.name}</button><div className="muted sm">Created {fmtDate(f.created_at).slice(0, 10)}</div></td>
        <td>{l ? l.name : <Badge kind="warn">no list</Badge>}</td>
        <td onClick={(e) => e.stopPropagation()}><a className="au-url" href={formUrl(f)} target="_blank" rel="noreferrer">Open form ↗</a></td>
        <td className="right au-actions" onClick={(e) => e.stopPropagation()}><Button size="sm" onClick={() => copy(formUrl(f))}>Copy link</Button><Button size="sm" onClick={() => copy(embedCode(f))}>Copy embed code</Button>
          {canEdit && <Menu label="More" items={[['Edit', () => open(f)], ['Delete form', () => setDel(f)]]} />}</td></tr>; })}</tbody></table></div>}</Async>
    {edit && <FormBuilder form={edit} lists={ls} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    {del && <Confirm title="Delete form" yes="Delete form" text={`Delete "${del.name}"? Its link and embed code stop working at once. People who already signed up stay in your contacts.`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/forms/${del.id}`), 'Form deleted'); setDel(null); reload(); }} />}
  </div>;
}
function FormBuilder({ form, lists, onClose, onSaved }: { form: any; lists: any[]; onClose: () => void; onSaved: () => void }) {
  const { canEdit } = useApp();
  const [f, setF] = useState(form); const c = f.config; const th = c.theme ?? {};
  const setC = (p: any) => setF({ ...f, config: { ...c, ...p } });
  const setTh = (p: any) => setC({ theme: { ...th, ...p } });
  const setField = (i: number, p: any) => setC({ fields: c.fields.map((x: any, j: number) => (j === i ? { ...x, ...p } : x)) });
  const list = lists.find((l) => String(l.id) === String(f.list_id));
  return <Modal title={f.id ? 'Edit form' : 'New form'} size="xl" onClose={onClose} footer={<><Button onClick={onClose}>Close</Button>{canEdit && <Button variant="primary" disabled={!f.name?.trim()} onClick={async () => { const bad = c.fields.find((x: any) => x.name === 'prop:' || !x.name); if (bad) { toast('Every extra field needs a property name', 'error'); return; }
              const cfg: any = { ...c, consentRequired: !!c.consent, theme: { ...th, accent: th.primary ?? th.accent } }; if (!c.consent) cfg.consentText = '';
              const body = { name: f.name.trim(), list_id: f.list_id ? Number(f.list_id) : null, config: cfg }; const r = await act(() => f.id ? api.patch(`/api/forms/${f.id}`, body) : api.post('/api/forms', body), 'Form saved'); if (r) onSaved(); }}>Save</Button>}</>}>
    <PropNames />
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <div className="col">
        <div className="row"><Input label="Form name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} /><Select label="Add subscribers to" value={f.list_id ?? ''} onChange={(v: string) => setF({ ...f, list_id: v })} options={[['', 'Choose list…'], ...lists.map((l) => [l.id, l.name])]} /></div>
        {!f.list_id ? <div className="warn-t sm">No list chosen: signups are saved as contacts but not added to any list, so campaigns sent to a list won't reach them.</div>
          : list?.double_opt_in ? <div className="muted sm">"{list.name}" uses double opt-in: new subscribers get a confirmation email first.</div> : null}
        <Input label="Title" value={c.title} onChange={(v: string) => setC({ title: v })} /><Input label="Description" value={c.description} onChange={(v: string) => setC({ description: v })} />
        <Group label="Fields"><div className="col gap-s">{c.fields.map((fl: any, i: number) => <div className="cond" key={i}>
          <select className="inp" aria-label="Field target" value={fl.name === 'email' || fl.name === 'name' ? fl.name : 'prop:'} onChange={(e) => setField(i, { name: e.target.value === 'prop:' ? 'prop:' : e.target.value })} disabled={fl.name === 'email'}><option value="email">email</option><option value="name">name</option><option value="prop:">property…</option></select>
          {fl.name.startsWith('prop:') && <input className="inp" aria-label="Property" placeholder="property, e.g. city" list={PROPS_DL} value={fl.name.slice(5)} onChange={(e) => setField(i, { name: 'prop:' + e.target.value.replace(/[^\w .-]/g, '') })} />}
          <input className="inp" aria-label="Label" value={fl.label} onChange={(e) => setField(i, { label: e.target.value })} />
          {fl.name !== 'email' && <select className="inp" aria-label="Field type" value={fl.type ?? 'text'} onChange={(e) => setField(i, { type: e.target.value })}>{['text', 'tel', 'number', 'date', 'textarea', 'checkbox'].map((t) => <option key={t}>{t}</option>)}</select>}
          <Check label="Req." checked={fl.required} onChange={(v: boolean) => setField(i, { required: v })} />
          {fl.name !== 'email' && <Button size="sm" variant="ghost" aria-label="Remove field" onClick={() => setC({ fields: c.fields.filter((_: any, j: number) => j !== i) })}>✕</Button>}</div>)}
          <Button size="sm" onClick={() => setC({ fields: [...c.fields, { name: 'prop:', label: 'New field', required: false, type: 'text' }] })}>+ Field</Button></div></Group>
        <Input label="Button text" value={c.buttonText} onChange={(v: string) => setC({ buttonText: v })} />
        <Input label="Success message" hint="Shown after someone signs up (unless you set a redirect URL)." value={c.successMessage} onChange={(v: string) => setC({ successMessage: v })} />
        <Input label="Redirect URL (optional)" hint="Send people to this page after signing up, e.g. https://yourshop.com/thank-you" value={c.redirectUrl} onChange={(v: string) => setC({ redirectUrl: v })} />
        <Check label="Require consent checkbox" checked={c.consent} onChange={(v: boolean) => setC({ consent: v })} />
        {c.consent && <Input label="Consent text" value={c.consentText} onChange={(v: string) => setC({ consentText: v })} />}
        <div className="row"><Field label="Accent"><input type="color" value={th.primary ?? '#e8590c'} onChange={(e) => setTh({ primary: e.target.value })} /></Field><Field label="Background"><input type="color" value={th.bg ?? '#ffffff'} onChange={(e) => setTh({ bg: e.target.value })} /></Field><Field label="Text"><input type="color" value={th.text ?? '#1c2430'} onChange={(e) => setTh({ text: e.target.value })} /></Field><Input label="Radius" type="number" min={0} max={30} value={th.radius ?? 8} onChange={(v: string) => setTh({ radius: Number(v) })} /></div>
      </div>
      <div className="col">
        <h3>Live preview</h3>
        <div className="au-prev" style={{ background: th.bg, color: th.text, padding: 22, borderRadius: th.radius ?? 8, border: '1px solid var(--line)', fontFamily: th.font }} aria-label="Form preview">
          <h2 style={{ margin: 0 }}>{c.title}</h2><p style={{ opacity: 0.75 }}>{c.description}</p>
          {c.fields.map((fl: any, i: number) => <div key={i} style={{ marginBottom: 10 }}>{fl.type === 'checkbox' ? <label style={{ fontSize: 13 }}><input type="checkbox" disabled /> {fl.label}{fl.required ? ' *' : ''}</label> : <><label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 3 }}>{fl.label}{fl.required ? ' *' : ''}</label>{fl.type === 'textarea' ? <textarea disabled rows={3} style={{ width: '100%', padding: 8, borderRadius: th.radius ?? 8, border: '1px solid #bbb' }} /> : <input disabled style={{ width: '100%', padding: 8, borderRadius: th.radius ?? 8, border: '1px solid #bbb' }} />}</>}</div>)}
          {c.consent && <label style={{ fontSize: 12, display: 'block', marginBottom: 10 }}><input type="checkbox" disabled /> {c.consentText}</label>}
          <button disabled style={{ background: th.primary, color: '#fff', border: 0, padding: '10px 18px', borderRadius: th.radius ?? 8, fontWeight: 700 }}>{c.buttonText}</button>
        </div>
        {f.id ? <>
          <Field label="Hosted link (share anywhere)"><CopyBox text={formUrl(f)} /></Field>
          <Field label="Embed code (paste into your website's HTML)"><CopyBox text={embedCode(f)} /></Field>
          {/localhost|127\.0\.0\.1/.test(formUrl(f)) && <div className="warn-t sm">This link uses <b>localhost</b>, so it only works on this computer. To collect real signups, run Mailforge on a public address and set <code>BASE_URL</code> to it.</div>}</>
          : <div className="muted">Save the form to get its hosted link and embed code.</div>}
      </div>
    </div></Modal>;
}

// ---------------- Suppressions ----------------
const REASONS: [string, string][] = [['manual', 'Manual'], ['bounce', 'Bounced'], ['spam', 'Spam complaint'], ['unsubscribe', 'Unsubscribed']];
const reasonKind = (r: string) => (/^bounce/.test(r) ? 'bad' : /^spam/.test(r) ? 'bad' : /^unsub/.test(r) ? 'warn' : '');
const reasonLabel = (r: string) => (/^bounce/.test(r) ? 'bounced' : /^spam/.test(r) ? 'spam complaint' : /^unsub/.test(r) ? 'unsubscribed' : r);
function Suppressions({ onChange }: { onChange: () => void }) {
  const { canEdit } = useApp();
  const [page, setPage] = useState(1); const [email, setEmail] = useState(''); const [reason, setReason] = useState('manual');
  const [search, setSearch] = useState(''); const [filter, setFilter] = useState('');
  const [bulk, setBulk] = useState<string | null>(null); const [del, setDel] = useState<any>(null);
  const ds = useDebounced(search);
  const q = useAsync(() => api.get('/api/suppressions' + qs({ page, limit: 50, q: ds, reason: filter })), [page, ds, filter]);
  const reload = () => { q.reload(); onChange(); };
  const bulkEmails = bulk ? splitEmails(bulk) : []; const bulkGood = bulkEmails.filter(looksEmail);
  const add = async () => { if (await act(() => api.post('/api/suppressions', { email: email.trim(), reason }), 'Suppressed')) { setEmail(''); reload(); } };
  return <div className="card">
    <div className="card-h"><h3 className="grow">Suppression list</h3><SearchBox label="Search suppressions" value={search} onChange={(v) => { setSearch(v); setPage(1); }} />
      <select className="inp au-narrow" aria-label="Filter by reason" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }}><option value="">All reasons</option><option value="bounce">Bounced</option><option value="spam">Spam complaints</option><option value="unsub">Unsubscribed</option><option value="manual">Manual</option></select></div>
    {canEdit && <div className="toolbar"><input className="inp" placeholder="email@example.com" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && email.trim() && add()} />
      <select className="inp" aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      <Button variant="primary" disabled={!email.trim()} onClick={add}>Add</Button>
      <Button onClick={() => setBulk(bulk === null ? '' : null)}>{bulk === null ? 'Add many…' : 'Hide'}</Button></div>}
    {bulk !== null && <div className="au-bulk card-b">
      <Area label="Paste addresses to block (one per line, or separated by commas)" rows={5} value={bulk} onChange={setBulk} placeholder={'old@example.com\nnoreply@example.com'} />
      <div className="row"><span className="muted sm grow">{bulkEmails.length ? `${plural(bulkGood.length, 'valid address', 'valid addresses')}${bulkEmails.length > bulkGood.length ? `, ${bulkEmails.length - bulkGood.length} invalid (skipped)` : ''} · reason: ${REASONS.find(([v]) => v === reason)?.[1]}` : 'Matching contacts are marked as blocked, bounced or unsubscribed.'}</span>
        <Button variant="primary" disabled={!bulkGood.length} onClick={async () => { const r: any = await act(() => api.post('/api/suppressions', { emails: bulkGood, reason })); if (r) { toast(`${plural(r.added, 'address', 'addresses')} suppressed`); setBulk(null); reload(); } }}>{`Suppress ${bulkGood.length || ''}`}</Button></div></div>}
    <Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title={search || filter ? 'Nothing matches' : 'No suppressed addresses'}>{!search && !filter ? 'Good news: nobody has bounced, complained or been blocked yet.' : null}</Empty> :
      <div className="tablewrap"><table className="t"><thead><tr><th>Email</th><th>Reason</th><th>Added</th><th /></tr></thead><tbody>{items(d).map((s: any) => <tr key={s.email}>
        <td className="au-email">{s.email}</td><td><span title={s.reason}><Badge kind={reasonKind(s.reason)}>{reasonLabel(s.reason)}</Badge></span>{/^bounce: ./.test(s.reason) && <div className="muted sm au-reason">{s.reason.slice(8)}</div>}</td>
        <td className="muted">{fmtDate(s.created_at)}</td>
        <td className="right">{canEdit && <Button size="sm" onClick={() => setDel(s)}>Remove</Button>}</td></tr>)}</tbody></table></div>}</Async>
    {q.data && totalOf(q.data) > 50 && <Pager page={page} limit={50} total={totalOf(q.data)} onPage={setPage} />}
    {del && <Confirm title="Remove from suppression list" yes="Remove and allow email" text={`Allow email to ${del.email} again? ${/^(bounce|spam)/.test(del.reason) ? `This address was suppressed because of ${/^bounce/.test(del.reason) ? 'a bounce (the address may not exist)' : 'a spam complaint'}. Sending to it again can hurt your sender reputation. ` : ''}If they are a contact, their status goes back to active.`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/suppressions/${encodeURIComponent(del.email)}`), 'Removed'); setDel(null); reload(); }} />}
  </div>;
}
