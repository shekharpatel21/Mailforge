import { useEffect, useMemo, useState } from 'react';
import type React from 'react';
import './contacts.css';
import { api, download, items, qs, totalOf, toast } from '../api';
import type { Contact } from '../api';
import { Area, Async, Badge, Button, Check, Confirm, Drawer, Empty, ErrorBox, Field, Input, Loading, Menu, Modal, PageHead, Pager, Select, StatusBadge, Tabs, act, fmtDate, useApp, useAsync, useDebounced, copy } from '../ui';
import { HelpButton } from '../guides';
import { parseCsvWithLines, prepareCsv, guessMapping, resolvePropName, decodeCsvBytes } from '../../server/modules/contacts/csv';

export function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="cx-group" role="group" aria-label={label}><span className="cx-glabel">{label}</span>{children}</div>;
}

const STATUSES = ['active', 'unsubscribed', 'bounced', 'blocked', 'pending'];


export function ContactsPage() {
  const { canEdit, isAdmin } = useApp();
  // filters can come from a link such as #/contacts?list=3 or #/contacts?segment=2 (used by the Audiences page)
  const hq = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [list, setList] = useState(hq.get('list') ?? ''); const [segment, setSegment] = useState(hq.get('segment') ?? '');
  const [page, setPage] = useState(1); const limit = 25;
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<number | null>(null);
  const [edit, setEdit] = useState<Partial<Contact> | null>(null);
  const [imp, setImp] = useState(false); const [propsOpen, setPropsOpen] = useState(false);
  const [delSel, setDelSel] = useState(false);
  const dq = useDebounced(q);
  const lists = useAsync(() => api.get('/api/lists?limit=500'), []);
  const segs = useAsync(() => api.get('/api/segments?limit=500'), []);
  const data = useAsync(() => api.get('/api/contacts' + qs({ q: dq, status, list, segment, page, limit })), [dq, status, list, segment, page]);
  useEffect(() => { setSel(new Set()); }, [dq, status, list, segment, page]);
  const rows: Contact[] = items(data.data);
  const all = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const toggle = (id: number) => { const n = new Set(sel); n.has(id) ? n.delete(id) : n.add(id); setSel(n); };
  const bulkList = async (lid: number, action: 'add' | 'remove' | 'unsubscribe') => {
    const r = await act(() => api.post(`/api/lists/${lid}/members`, { contactIds: [...sel], action }), `Updated ${sel.size} contacts`);
    if (r) { setSel(new Set()); data.reload(); }
  };
  const exportCsv = () => act(() => download('/api/contacts/export' + qs({ list, segment, status }), 'contacts.csv'));
  const lst = items(lists.data);

  return (
    <>
      <PageHead title="Contacts" sub="Everyone you can email, with their properties and history"><HelpButton topic="contacts" />
        <Button onClick={exportCsv}>Export CSV</Button>
        <Button onClick={() => setPropsOpen(true)}>Properties</Button>
        {canEdit && <Button onClick={() => setImp(true)}>Import CSV</Button>}
        {canEdit && <Button variant="primary" onClick={() => setEdit({ email: '', name: '', props: {} })}>Add contact</Button>}
      </PageHead>
      <div className="card">
        <div className="toolbar">
          <input className="inp" style={{ minWidth: 220 }} placeholder="Search email or name…" aria-label="Search contacts" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          <select className="inp" aria-label="Status filter" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
          <select className="inp" aria-label="List filter" value={list} onChange={(e) => { setList(e.target.value); setPage(1); }}><option value="">All lists</option>{lst.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
          <select className="inp" aria-label="Segment filter" value={segment} onChange={(e) => { setSegment(e.target.value); setPage(1); }}><option value="">All segments</option>{items(segs.data).map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
          {rows.length > 0 && <label className="chk m-only"><input type="checkbox" checked={all} onChange={() => setSel(all ? new Set() : new Set(rows.map((r) => r.id)))} />Select all on this page</label>}
          {sel.size > 0 && canEdit && <div className="row right"><b>{sel.size} selected</b>
            <Menu label="Add to list" items={lst.map((l: any) => [l.name, () => bulkList(l.id, 'add')] as [string, () => void])} />
            <Menu label="Remove from list" items={lst.map((l: any) => [l.name, () => bulkList(l.id, 'remove')] as [string, () => void])} />
            <Menu label="Unsubscribe from list" items={lst.map((l: any) => [l.name, () => bulkList(l.id, 'unsubscribe')] as [string, () => void])} />
            <Button className="danger" onClick={() => setDelSel(true)}>Delete</Button></div>}
        </div>
        <Async q={data}>{() => rows.length === 0 ? <Empty title="No contacts found">{canEdit && <Button variant="primary" onClick={() => setEdit({ email: '', name: '', props: {} })}>Add your first contact</Button>}</Empty> :
          <div className="tablewrap"><table className="t"><thead><tr><th style={{ width: 30 }}><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSel(all ? new Set() : new Set(rows.map((r) => r.id)))} /></th><th>Email</th><th>Name</th><th>Status</th><th>Created</th></tr></thead>
            <tbody>{rows.map((c) => <tr key={c.id} className={`click ${sel.has(c.id) ? 'sel' : ''}`} onClick={() => setOpen(c.id)}>
              <td onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${c.email}`} checked={sel.has(c.id)} onChange={() => toggle(c.id)} /></td>
              <td><button type="button" className="cx-link cx-email" onClick={(e) => { e.stopPropagation(); setOpen(c.id); }}>{c.email}</button></td><td><div className="cx-name" title={c.name}>{c.name}</div></td><td><StatusBadge s={c.status} /></td><td className="muted cx-nowrap">{fmtDate(c.created_at)}</td></tr>)}</tbody></table></div>}</Async>
        {data.data && <Pager page={page} limit={limit} total={totalOf(data.data)} onPage={setPage} />}
      </div>
      {open !== null && <ContactDrawer id={open} onClose={() => setOpen(null)} onChanged={() => data.reload()} lists={lst} />}
      {edit && <ContactForm c={edit} lists={lst} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); data.reload(); }} />}
      {imp && <ImportWizard lists={lst} onClose={() => setImp(false)} onDone={() => data.reload()} />}
      {propsOpen && <PropsManager onClose={() => setPropsOpen(false)} />}
      {delSel && <Confirm title="Delete contacts" text={`Delete ${sel.size} selected contacts? This cannot be undone.`} onNo={() => setDelSel(false)} onYes={async () => { setDelSel(false); for (const id of sel) await act(() => api.del(`/api/contacts/${id}`)); setSel(new Set()); data.reload(); toast('Deleted'); }} />}
      {isAdmin && null}
    </>);
}

function ContactForm({ c, lists, onClose, onSaved }: { c: Partial<Contact>; lists: any[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ email: c.email ?? '', name: c.name ?? '', props: JSON.stringify(c.props ?? {}, null, 2), lists: [] as number[] });
  const save = async () => {
    let props: any; try { props = JSON.parse(f.props || '{}'); } catch { toast('Properties must be valid JSON', 'error'); return; }
    const r = await act(() => api.post('/api/contacts', { email: f.email, name: f.name, props, lists: f.lists }), 'Contact added');
    if (r) onSaved();
  };
  return <Modal title="Add contact" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save} disabled={!f.email}>Save</Button></>}>
    <Input label="Email" type="email" value={f.email} onChange={(v: string) => setF({ ...f, email: v })} autoFocus />
    <Input label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} />
    <Area label="Properties (JSON)" code value={f.props} onChange={(v: string) => setF({ ...f, props: v })} rows={4} />
    <Group label="Add to lists"><div className="row wrap">{lists.map((l) => <Check key={l.id} label={l.name} checked={f.lists.includes(l.id)} onChange={(v: boolean) => setF({ ...f, lists: v ? [...f.lists, l.id] : f.lists.filter((x) => x !== l.id) })} />)}{!lists.length && <span className="muted">No lists yet</span>}</div></Group>
  </Modal>;
}

function ContactDrawer({ id, onClose, onChanged, lists }: { id: number; onClose: () => void; onChanged: () => void; lists: any[] }) {
  const { canEdit, isAdmin } = useApp();
  const q = useAsync(() => api.get<Contact>(`/api/contacts/${id}`), [id]);
  const tl = useAsync(() => api.get(`/api/contacts/${id}/timeline`), [id]);
  const [tab, setTab] = useState('details');
  const [f, setF] = useState<any>(null);
  const [erase, setErase] = useState(false); const [del, setDel] = useState(false);
  const c = q.data;
  useEffect(() => { if (c) setF({ name: c.name, status: c.status, props: Object.entries(c.props ?? {}).map(([k, v]) => [k, String(v)]) }); }, [c]);
  const save = async () => {
    const props: any = {}; for (const [k, v] of f.props) if (k) props[k] = v;
    const r = await act(() => api.patch(`/api/contacts/${id}`, { name: f.name, status: f.status, props }), 'Saved');
    if (r) { q.reload(); onChanged(); }
  };
  const events: any[] = Array.isArray(tl.data) ? tl.data : [...(tl.data?.events ?? []).map((e: any) => ({ ...e, kind: e.type })), ...(tl.data?.messages ?? []).map((m: any) => ({ ...m, kind: 'message' }))].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return (
    <Drawer title={c?.email ?? 'Contact'} onClose={onClose}>
      {q.error && <ErrorBox error={q.error} onRetry={q.reload} />}
      {!c && !q.error && <Loading />}
      {c && f && <>
        <div className="row wrap"><StatusBadge s={c.status} /><span className="muted sm">Created {fmtDate(c.created_at)}</span></div>
        <Tabs tabs={[['details', 'Details'], ['lists', 'Lists'], ['timeline', 'Timeline']]} value={tab} onChange={setTab} />
        {tab === 'details' && <>
          <Input label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} disabled={!canEdit} />
          <Select label="Status" value={f.status} onChange={(v: string) => setF({ ...f, status: v })} options={STATUSES} disabled={!canEdit} />
          <Group label="Properties">
            <div className="col gap-s">{f.props.map(([k, v]: string[], i: number) => <div className="row" key={i}>
              <input className="inp" aria-label="Property name" value={k} placeholder="name" onChange={(e) => { const p = [...f.props]; p[i] = [e.target.value, v]; setF({ ...f, props: p }); }} disabled={!canEdit} />
              <input className="inp" aria-label="Property value" value={v} placeholder="value" onChange={(e) => { const p = [...f.props]; p[i] = [k, e.target.value]; setF({ ...f, props: p }); }} disabled={!canEdit} />
              {canEdit && <Button size="sm" variant="ghost" onClick={() => setF({ ...f, props: f.props.filter((_: any, j: number) => j !== i) })} aria-label="Remove property">✕</Button>}</div>)}
              {canEdit && <Button size="sm" onClick={() => setF({ ...f, props: [...f.props, ['', '']] })}>+ Property</Button>}</div></Group>
          {canEdit && <Button variant="primary" onClick={save}>Save changes</Button>}
          <div className="hr" />
          <div className="row wrap">{canEdit && <Button onClick={async () => { const d = await act(() => api.get(`/api/contacts/${id}/gdpr-export`)); if (d) { const b = new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `contact-${id}.json`; a.click(); } }}>GDPR export</Button>}
            {isAdmin && <Button className="danger" onClick={() => setErase(true)}>Erase (GDPR)</Button>}
            {canEdit && <Button className="danger" onClick={() => setDel(true)}>Delete</Button>}</div>
        </>}
        {tab === 'lists' && <div className="col">
          {(c.lists ?? []).length === 0 && <div className="muted">Not on any list.</div>}
          {(c.lists ?? []).map((l) => <div key={l.id} className="row"><b className="grow">{l.name}</b><StatusBadge s={l.status} />{canEdit && <Button size="sm" onClick={async () => { await act(() => api.post(`/api/lists/${l.id}/members`, { contactIds: [id], action: 'remove' })); q.reload(); }}>Remove</Button>}</div>)}
          {canEdit && <Select label="Add to list" value="" onChange={async (v: string) => { if (v) { await act(() => api.post(`/api/lists/${v}/members`, { contactIds: [id], action: 'add' }), 'Added'); q.reload(); } }} options={[['', 'Choose…'], ...lists.filter((l) => !(c.lists ?? []).some((x) => x.id === l.id)).map((l) => [String(l.id), l.name])]} />}
        </div>}
        {tab === 'timeline' && (tl.error ? <ErrorBox error={tl.error} onRetry={tl.reload} /> : tl.loading && !tl.data ? <Loading /> : events.length === 0 ? <Empty title="No activity yet" /> :
          <div className="tl">{events.map((e: any, i: number) => <div key={i}><div className="row"><Badge kind={e.kind === 'message' ? 'info' : e.kind === 'click' ? 'hot' : ''}>{e.kind}</Badge><b className="grow">{e.subject ?? e.data?.url ?? ''}</b></div><div className="muted sm">{fmtDate(e.created_at)}{e.status ? ` · ${e.status}` : ''}</div></div>)}</div>)}
      </>}
      {del && <Confirm title="Delete contact" text={`Delete ${c?.email}? This cannot be undone.`} onNo={() => setDel(false)} onYes={async () => { setDel(false); if (await act(() => api.del(`/api/contacts/${id}`), 'Deleted')) { onChanged(); onClose(); } }} />}
      {erase && <Confirm title="Erase contact" yes="Erase permanently" text="This erases the contact together with all messages and events. It cannot be undone." onNo={() => setErase(false)} onYes={async () => { if (await act(() => api.del(`/api/contacts/${id}/gdpr`), 'Erased')) { onChanged(); onClose(); } }} />}
    </Drawer>);
}

function PropsManager({ onClose }: { onClose: () => void }) {
  const { canEdit } = useApp();
  const q = useAsync(() => api.get('/api/contact-properties'), []);
  const [n, setN] = useState(''); const [t, setT] = useState('str');
  return <Modal title="Custom contact properties" onClose={onClose}>
    <Async q={q}>{(d: any) => <table className="t"><tbody>{items(d).map((p: any) => <tr key={p.id}><td><code>{p.name}</code></td><td><Badge>{p.type}</Badge></td><td style={{ width: 60 }}>{canEdit && <Button size="sm" variant="ghost" aria-label={`Delete ${p.name}`} onClick={async () => { await act(() => api.del(`/api/contact-properties/${p.id}`)); q.reload(); }}>✕</Button>}</td></tr>)}
      {items(d).length === 0 && <tr><td className="muted">No custom properties</td></tr>}</tbody></table>}</Async>
    {canEdit && <div className="row"><Input placeholder="property_name" aria-label="New property name" value={n} onChange={setN} />
      <Select value={t} onChange={setT} options={['str', 'int', 'float', 'bool', 'datetime']} aria-label="Type" />
      <Button variant="primary" disabled={!n} onClick={async () => { if (await act(() => api.post('/api/contact-properties', { name: n, type: t }))) { setN(''); q.reload(); } }}>Add</Button></div>}
  </Modal>;
}

function ImportWizard({ lists, onClose, onDone }: { lists: any[]; onClose: () => void; onDone: () => void }) {
  const [step, setStep] = useState(1);
  const [csv, setCsv] = useState('');
  const [map, setMap] = useState<Record<string, string>>({});
  const [listId, setListId] = useState(''); const [upd, setUpd] = useState(false);
  const [res, setRes] = useState<any>(null); const [busy, setBusy] = useState(false);
  const [fileErr, setFileErr] = useState('');
  const prep = useMemo(() => { const { rows, lines } = parseCsvWithLines(csv || ''); return prepareCsv(rows, lines); }, [csv]);
  const header = prep.header; const data = prep.data;
  const props = useAsync(() => api.get('/api/contact-properties'), []);
  const propNames: string[] = items(props.data).map((p: any) => p.name);
  const newProps = [...new Set(header.map((h, i) => resolvePropName(h, propNames, i)))].filter((n) => !propNames.includes(n));
  const targets: [string, string][] = [['', '— skip —'], ['email', 'Email'], ['name', 'Name (full name)'], ['firstname', 'First name'], ['lastname', 'Last name'], ['status', 'Status (active / unsubscribed / bounced…)'],
    ...propNames.map((n) => [`prop:${n}`, `Property: ${n}`] as [string, string]),
    ...newProps.map((n) => [`prop:${n}`, `New property: ${n}`] as [string, string])];
  const toStep2 = () => { setMap(guessMapping(prep, propNames)); setStep(2); };
  const onFile = async (f: File | undefined) => {
    setFileErr(''); if (!f) return;
    try { setCsv(decodeCsvBytes(new Uint8Array(await f.arrayBuffer()))); }
    catch (e: any) { setCsv(''); setFileErr(e.message); }
  };
  const run = async () => {
    setBusy(true);
    const mapping: any = {}; for (const [k, v] of Object.entries(map)) if (v) mapping[k] = v;
    const r = await act(() => api.post('/api/contacts/import', { csv, mapping, listId: listId ? Number(listId) : undefined, updateExisting: upd }));
    setBusy(false);
    if (r) { setRes(r); setStep(4); onDone(); }
  };
  const hasEmail = Object.values(map).includes('email');
  return (
    <Modal title="Import contacts from CSV" size="wide" onClose={onClose} footer={<>
      {step < 4 && <Button onClick={onClose}>Cancel</Button>}
      {step > 1 && step < 4 && <Button onClick={() => setStep(step - 1)}>Back</Button>}
      {step === 1 && <Button variant="primary" disabled={data.length < 1} onClick={toStep2}>Next: map columns</Button>}
      {step === 2 && <Button variant="primary" disabled={!hasEmail} onClick={() => setStep(3)}>Next: preview</Button>}
      {step === 3 && <Button variant="primary" disabled={busy} onClick={run}>{busy ? 'Importing…' : `Import ${data.length} rows`}</Button>}
      {step === 4 && <Button variant="primary" onClick={onClose}>Done</Button>}</>}>
      <div className="steps">{['Upload', 'Map columns', 'Preview', 'Result'].map((s, i) => <span key={s} className={`step ${step === i + 1 ? 'on' : step > i + 1 ? 'done' : ''}`}>{i + 1}. {s}</span>)}</div>
      {step === 1 && <>
        <Field label="CSV file"><input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values" onChange={(e) => onFile(e.target.files?.[0])} /></Field>
        {fileErr && <div className="bad-t" role="alert">{fileErr}</div>}
        <div className="muted sm">From Excel or Google Sheets: save or download as <b>CSV (UTF-8)</b>. Comma, semicolon and tab separated files all work, and the header row can be anywhere in the first 10 lines.</div>
        <Area label="…or paste CSV (first row = header)" code rows={8} value={csv} onChange={(v: string) => { setFileErr(''); setCsv(v); }} placeholder={'email,name,city\nada@example.com,Ada,London'} />
        {data.length > 0 && <div className="muted">{data.length} data rows detected, {header.length} columns.
          {prep.headerless ? ' No header row found, so the first line is treated as a contact.' : prep.headerLine > 1 ? ` Header row found on line ${prep.headerLine}; lines above it are skipped.` : ''}</div>}
        {csv.trim() !== '' && data.length < 1 && !fileErr && <div className="bad-t">No contact rows found. The file needs a header row (for example <code>email,name</code>) and at least one row below it.</div>}</>}
      {step === 2 && <>
        <div className="muted">Choose where each column goes. At least one column must map to Email. First name + Last name are joined into the contact's Name.</div>
        <table className="t"><thead><tr><th>CSV column</th><th>Sample</th><th>Import as</th></tr></thead><tbody>{header.map((h, i) => <tr key={i}><td><b>{h}</b></td><td className="muted">{data[0]?.[i]}</td><td><Select aria-label={`Map ${h}`} value={map[h] ?? ''} onChange={(v: string) => setMap({ ...map, [h]: v })} options={targets} /></td></tr>)}</tbody></table>
        {!hasEmail && <div className="bad-t">Pick the column that holds the email addresses and set it to <b>Email</b>.</div>}
        <div className="row"><Select label="Add to list" value={listId} onChange={setListId} options={[['', 'None'], ...lists.map((l) => [String(l.id), l.name])]} /><Check label="Update existing contacts" checked={upd} onChange={setUpd} /></div></>}
      {step === 3 && <>
        <div className="muted">Preview of the first rows as they will be imported:</div>
        <div className="tablewrap"><table className="t"><thead><tr>{header.filter((h) => map[h]).map((h) => <th key={h}>{targets.find(([v]) => v === map[h])?.[1] ?? map[h]}</th>)}</tr></thead><tbody>{data.slice(0, 7).map((r, i) => <tr key={i}>{header.map((h, j) => map[h] ? <td key={j}>{r[j]}</td> : null)}</tr>)}</tbody></table></div></>}
      {step === 4 && res && <>
        <div className="grid g3"><div className="card stat"><div className="l">Created</div><div className="v">{res.created}</div></div><div className="card stat"><div className="l">Updated</div><div className="v">{res.updated}</div></div><div className="card stat"><div className="l">Skipped</div><div className="v">{res.skipped}</div></div></div>
        {res.skipped > 0 && <div className="muted sm">Skipped rows are contacts that already exist (or appear twice in the file). To change them, import the file again with "Update existing contacts" ticked to overwrite their name and properties.</div>}
        {(res.errors ?? []).length > 0 && <div><b>{res.errors.length} rows had problems</b> (row = line number in your file)<pre className="cx-importbox">{res.errors.map((e: any) => `row ${e.row}: ${e.error}`).join('\n')}</pre></div>}</>}
    </Modal>);
}
void copy;
