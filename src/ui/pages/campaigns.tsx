import { useCallback, useEffect, useRef, useState } from 'react';
import { api, items, qs, toast } from '../api';
import { Area, Async, Badge, Button, Check, Confirm, Empty, ErrorBox, Input, Loading, Modal, PageHead, Select, StatusBadge, act, errMsg, nav, num, parse, pct, useApp, useAsync, useDebounced } from '../ui';
import { Funnel } from '../charts';
import { Thumb } from './templates';
import './campaigns.css';
import { HelpButton } from '../guides';

// ---------- helpers ----------
/** Server timestamps are UTC "YYYY-MM-DD HH:MM:SS"; show them in the viewer's local time. */
const toDate = (s?: string | null): Date | null => {
  if (!s) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : String(s).replace(' ', 'T') + 'Z');
  return isNaN(+d) ? null : d;
};
const p2 = (n: number) => String(n).padStart(2, '0');
const fmtLocal = (s?: string | null) => { const d = toDate(s); return d ? `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}` : '–'; };
const tzName = () => { try { return new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(new Date()).find((x) => x.type === 'timeZoneName')?.value ?? ''; } catch { return ''; } };
const localInput = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
const LIVE = ['sending', 'scheduled'];
const EDITABLE = ['draft', 'approved', 'pending_approval', 'canceled'];

/** Polls `fn` while `on` is true. */
function usePoll(on: boolean, fn: () => void, ms = 2000) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => { if (!on) return; const t = setInterval(() => ref.current(), ms); return () => clearInterval(t); }, [on, ms]);
}

export function CampaignsPage({ id, mode }: { id?: string; mode?: string }) {
  if (id === 'new') return <Wizard key="new" />;
  if (id && mode === 'edit') return <Wizard key={id} id={Number(id)} />;
  if (id) return <Report key={id} id={Number(id)} />;
  return <CampaignList />;
}

// ---------- list ----------
function CampaignList() {
  const { canEdit } = useApp();
  const [status, setStatus] = useState(''); const [search, setSearch] = useState(''); const qd = useDebounced(search, 250);
  const q = useAsync(() => api.get('/api/campaigns' + qs({ status, q: qd, limit: 200 })), [status, qd]);
  const [del, setDel] = useState<any>(null); const [busy, setBusy] = useState(false);
  const live = items(q.data).some((c: any) => LIVE.includes(c.status));
  usePoll(live, q.reload, 2500);
  const dup = async (c: any) => { setBusy(true); const r = await act(() => api.post(`/api/campaigns/${c.id}/duplicate`), 'Campaign duplicated'); setBusy(false); if (r) nav(`/campaigns/${r.id}/edit`); };
  return <>
    <PageHead title="Campaigns" sub="One-off sends to a list or segment"><HelpButton topic="campaigns" />{canEdit && <Button variant="primary" onClick={() => nav('/campaigns/new')}>New campaign</Button>}</PageHead>
    <div className="card">
      <div className="toolbar">
        <input className="inp" type="search" aria-label="Search campaigns" placeholder="Search name or subject" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="inp" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{['draft', 'pending_approval', 'approved', 'scheduled', 'sending', 'sent', 'canceled'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select>
        {q.loading && q.data !== undefined && <span className="muted sm">Refreshing…</span>}
      </div>
      <Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title={status || qd ? 'No campaigns match' : 'No campaigns yet'}>{canEdit && !status && !qd && <Button variant="primary" onClick={() => nav('/campaigns/new')}>Create your first campaign</Button>}</Empty> :
        <div className="tablewrap"><table className="t"><thead><tr><th>Name</th><th>Status</th><th>Subject</th><th className="num">Recipients</th><th>When ({tzName() || 'local'})</th><th /></tr></thead><tbody>{items(d).map((c: any) => <tr key={c.id} className="click" onClick={() => nav(['draft', 'approved', 'pending_approval'].includes(c.status) ? `/campaigns/${c.id}/edit` : `/campaigns/${c.id}`)}>
          <td><b>{c.name}</b></td><td><StatusBadge s={c.status} /></td><td className="muted cut">{c.subject}</td><td className="num">{c.recipients ? num(c.recipients) : '–'}</td>
          <td className="muted nowrap">{c.status === 'scheduled' ? `Scheduled ${fmtLocal(c.scheduled_at)}` : fmtLocal(c.sent_at || c.created_at)}</td>
          <td className="right nowrap" onClick={(e) => e.stopPropagation()}><Button size="sm" onClick={() => nav(`/campaigns/${c.id}`)}>Report</Button> {canEdit && <Button size="sm" disabled={busy} onClick={() => dup(c)}>Duplicate</Button>} {canEdit && <Button size="sm" className="danger" disabled={c.status === 'sending'} title={c.status === 'sending' ? 'Cancel the campaign before deleting it' : undefined} onClick={() => setDel(c)}>Delete</Button>}</td></tr>)}</tbody></table></div>}</Async>
    </div>
    {del && <Confirm title="Delete campaign" text={`Delete "${del.name}"? Its report is removed; the messages stay in the Local inbox.`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/campaigns/${del.id}`), 'Deleted'); setDel(null); q.reload(); }} />}
  </>;
}

// ---------- comments ----------
function Comments({ id, canEdit }: { id: number; canEdit: boolean }) {
  const q = useAsync(() => api.get(`/api/comments?target_type=campaign&target_id=${id}`), [id]);
  const [text, setText] = useState('');
  const list = items(q.data);
  const add = async () => { if (!text.trim()) return; if (await act(() => api.post('/api/comments', { target_type: 'campaign', target_id: id, body: text.trim() }))) { setText(''); q.reload(); } };
  return <div className="card"><div className="card-h"><h3>Comments</h3></div><div className="card-b col">
    {q.error ? <div className="muted">Comments unavailable: {q.error}</div> : q.data === undefined ? <Loading /> : list.length === 0 ? <div className="muted">No comments yet.</div> :
      list.map((c: any) => <div key={c.id} className={`cmt ${c.resolved ? 'done' : ''}`}><div className="sm muted"><b>{c.user_name || c.user_email || 'Someone'}</b> · {fmtLocal(c.created_at)}{c.resolved ? ' · resolved' : ''}</div><div>{c.body}</div>
        {canEdit && <div><Button size="sm" variant="ghost" onClick={async () => { await act(() => api.patch(`/api/comments/${c.id}`, { resolved: !c.resolved })); q.reload(); }}>{c.resolved ? 'Reopen' : 'Resolve'}</Button></div>}</div>)}
    {canEdit && <div className="row"><input className="inp" aria-label="New comment" placeholder="Add a comment" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /><Button disabled={!text.trim()} onClick={add}>Comment</Button></div>}
  </div></div>;
}

function RejectModal({ onClose, onDone, id }: { onClose: () => void; onDone: () => void; id: number }) {
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false);
  return <Modal title="Reject campaign" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={async () => { setBusy(true); const r = await act(() => api.post(`/api/campaigns/${id}/reject`, { reason: reason.trim() || undefined }), 'Rejected'); setBusy(false); if (r) onDone(); }}>Reject</Button></>}>
    <Area label="Reason (shown to the author as a comment)" value={reason} onChange={setReason} rows={3} autoFocus />
  </Modal>;
}

// ---------- template picker card ----------
const designCache = new Map<number, any>();
function TplThumb({ id }: { id: number }) {
  const [d, setD] = useState<any>(designCache.get(id) ?? null);
  useEffect(() => { if (designCache.has(id)) return; let live = true; api.get(`/api/templates/${id}`).then((t) => { designCache.set(id, t.design ?? null); if (live) setD(t.design ?? null); }).catch(() => { /* thumbnail only */ }); return () => { live = false; }; }, [id]);
  return <Thumb design={d} />;
}

// ---------- wizard ----------
const STEPS = ['Details', 'Audience', 'Content', 'A/B test', 'Review & send'];
const waitMinutesOf = (a: any) => (a.waitMinutes !== undefined && a.waitMinutes !== null && a.waitMinutes !== '' ? Number(a.waitMinutes) : Number(a.waitHours ?? 24) * 60);

function Wizard({ id }: { id?: number }) {
  const { canEdit, isAdmin } = useApp();
  const [step, setStep] = useState(0);
  const [cid, setCid] = useState<number | undefined>(id);
  const [c, setC] = useState<any>({ name: '', subject: '', preheader: '', list_id: '', segment_id: '', sender_id: '', template_id: '', require_approval: 0, status: 'draft', approved_by: null });
  const [ab, setAb] = useState<any>({ enabled: false, testPercent: 20, metric: 'open', waitMinutes: 240 });
  const [variants, setVariants] = useState<any[]>([]);
  const [loaded, setLoaded] = useState(!id); const [loadErr, setLoadErr] = useState(''); const [busy, setBusy] = useState(false);
  const lists = useAsync(() => api.get('/api/lists?limit=500'), []);
  const segs = useAsync(() => api.get('/api/segments?limit=500'), []);
  const senders = useAsync(() => api.get('/api/senders'), []);
  const templates = useAsync(() => api.get('/api/templates?limit=500'), []);
  const [count, setCount] = useState<any>(null); const [countBusy, setCountBusy] = useState(false);
  const [sched, setSched] = useState(''); const [testTo, setTestTo] = useState(''); const [prevT, setPrevT] = useState<any>(null);
  const [confirmSend, setConfirmSend] = useState(false); const [rejecting, setRejecting] = useState(false);
  const set = (k: string) => (v: any) => setC((x: any) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!id) return;
    api.get(`/api/campaigns/${id}`).then((d) => {
      setC({ ...d, list_id: d.list_id ?? '', segment_id: d.segment_id ?? '', sender_id: d.sender_id ?? '', template_id: d.template_id ?? '' });
      setAb({ enabled: false, testPercent: 20, metric: 'open', ...parse(d.ab, {}), waitMinutes: waitMinutesOf(parse(d.ab, {})) });
      setVariants(d.variants ?? []); setLoaded(true);
    }).catch((e) => setLoadErr(errMsg(e)));
  }, [id]);

  const payload = () => ({ name: c.name, subject: c.subject, preheader: c.preheader, list_id: c.list_id ? Number(c.list_id) : null, segment_id: c.segment_id ? Number(c.segment_id) : null, sender_id: c.sender_id ? Number(c.sender_id) : null, template_id: c.template_id ? Number(c.template_id) : null, ab: { enabled: ab.enabled, testPercent: Number(ab.testPercent) || 20, metric: ab.metric, waitMinutes: Number(ab.waitMinutes) || 0 }, require_approval: c.require_approval ? 1 : 0 });
  const save = useCallback(async (quiet = false): Promise<number | undefined> => {
    if (!c.name.trim()) { toast('Give the campaign a name', 'error'); setStep(0); return; }
    setBusy(true);
    try {
      let id2 = cid; let saved: any;
      if (id2) saved = await api.put(`/api/campaigns/${id2}`, payload());
      else {
        saved = await api.post('/api/campaigns', payload()); id2 = saved.id; setCid(id2);
        try { history.replaceState(null, '', `#/campaigns/${id2}/edit`); } catch { /* ignore */ }
      }
      if (ab.enabled && id2) await api.put(`/api/campaigns/${id2}/variants`, variants.map((v) => ({ id: v.id, label: v.label, subject: v.subject || null, sender_name: v.sender_name || null, template_id: v.template_id ? Number(v.template_id) : null })));
      if (saved) setC((x: any) => ({ ...x, status: saved.status, approved_by: saved.approved_by ?? null }));
      if (!quiet) toast('Saved');
      return id2;
    } catch (e) { toast(errMsg(e), 'error'); return undefined; } finally { setBusy(false); }
    // eslint-disable-next-line
  }, [c, ab, variants, cid]);
  const next = async () => { const r = await save(true); if (r) setStep((s) => s + 1); };

  const fetchCount = useCallback(async (campId: number) => { setCountBusy(true); try { setCount(await api.get(`/api/campaigns/${campId}/audience-count`)); } catch { setCount(null); } finally { setCountBusy(false); } }, []);
  useEffect(() => { if ((step === 1 || step === 3 || step === 4) && cid) fetchCount(cid); else if (!cid) setCount(null); }, [step, cid, fetchCount]);
  // changing the list/segment saves the draft and recounts, so the number is always current
  const audKey = `${c.list_id}|${c.segment_id}`; const audDebounced = useDebounced(audKey, 400); const firstAud = useRef(audKey);
  useEffect(() => { if (step !== 1 || !loaded || audDebounced === firstAud.current || !c.name.trim() || !canEdit) return; firstAud.current = audDebounced; (async () => { const r = await save(true); if (r) fetchCount(r); })(); /* eslint-disable-next-line */ }, [audDebounced]);

  const tpls = items(templates.data).filter((t: any) => t.kind !== 'saved_block');
  const tpl = tpls.find((t: any) => String(t.id) === String(c.template_id));
  const verified = items(senders.data);
  const needsApproval = !!c.require_approval && !c.approved_by;
  const total = count ? Number(count.count ?? count.total ?? 0) : null;
  const abOn = ab.enabled;
  const issues: string[] = [];
  if (!c.name.trim()) issues.push('Give the campaign a name.');
  if (!c.list_id && !c.segment_id) issues.push('Choose a list or segment.');
  else if (total === 0) issues.push('The audience is empty (unsubscribed, bounced and suppressed contacts are excluded).');
  if (abOn) { if (variants.length < 2) issues.push('A/B test needs at least two variants (or turn A/B off).'); if (variants.some((v) => !(v.subject || c.subject).trim())) issues.push('Every variant needs a subject.'); if (!c.template_id && variants.some((v) => !v.template_id)) issues.push('Choose a template (variants without their own template use it).'); }
  else { if (!c.subject.trim()) issues.push('Add a subject line.'); if (!c.template_id) issues.push('Choose a template.'); }

  const doSend = async (kind: 'now' | 'schedule') => {
    const r = await save(true); if (!r) return;
    let ok: any;
    if (kind === 'now') ok = await act(() => api.post(`/api/campaigns/${r}/send-now`), 'Sending started');
    else { const d = new Date(sched); if (isNaN(+d)) { toast('Pick a valid date and time', 'error'); return; } ok = await act(() => api.post(`/api/campaigns/${r}/schedule`, { at: d.toISOString() }), `Scheduled for ${fmtLocal(d.toISOString())}`); }
    if (ok) nav(`/campaigns/${r}`);
  };
  const approvalCall = async (path: string, okMsg: string) => { const r = await save(true); if (!r) return; const res = await act(() => api.post(`/api/campaigns/${r}/${path}`), okMsg); if (res) setC((x: any) => ({ ...x, status: res.status, approved_by: res.approved_by ?? null })); };

  if (loadErr) return <ErrorBox error={loadErr} />;
  if (!loaded) return <Loading />;
  const readOnly = !canEdit || c.status === 'sending' || c.status === 'sent';
  const subjectPrev = c.subject.replace(/\{\{\s*(?:var|data):name(?::"([^"]*)")?\s*\}\}|\{\{\s*name\s*\}\}/g, (_m: string, d: string) => d ?? 'Ada');
  return <>
    <PageHead title={cid ? 'Edit campaign' : 'New campaign'} sub={cid ? <><StatusBadge s={c.status ?? 'draft'} /> {c.name}</> : undefined}><HelpButton topic="campaigns" /><Button onClick={() => nav(cid ? `/campaigns/${cid}` : '/campaigns')}>{cid ? 'Report' : 'Close'}</Button><Button onClick={() => nav('/campaigns')}>All campaigns</Button>{canEdit && <Button disabled={busy} onClick={() => save()}>{busy ? 'Saving…' : 'Save draft'}</Button>}</PageHead>
    {!canEdit && <div className="banner" role="status">You have read-only access, so this campaign cannot be changed.</div>}
    {canEdit && readOnly && <div className="banner" role="status">This campaign is {c.status}, so it can no longer be edited. Duplicate it to send a variation.</div>}
    <div className="steps">{STEPS.map((s, i) => <button key={s} type="button" className={`step ${i === step ? 'on' : i < step ? 'done' : ''}`} aria-current={i === step ? 'step' : undefined} onClick={() => setStep(i)}>{i + 1}. {s}</button>)}</div>
    <div className="card card-b col" style={{ gap: 14 }}>
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }} className="col">
        {step === 0 && <>
          <Input label="Campaign name (internal)" value={c.name} onChange={set('name')} autoFocus />
          <Input label="Subject line" value={c.subject} onChange={set('subject')} hint={`Personalise with {{var:name:"friend"}}. Preview: ${subjectPrev || '–'}`} />
          <Input label="Preheader" value={c.preheader} onChange={set('preheader')} hint="The preview text shown after the subject in most inboxes. Supports the same variables." />
          <Select label="Sender" value={c.sender_id} onChange={set('sender_id')} options={[['', 'Default sender'], ...verified.map((s: any) => [String(s.id), `${s.name ? s.name + ' ' : ''}<${s.email}>${s.status !== 'verified' ? ' (unverified)' : ''}`])]} hint={senders.error ? 'Could not load senders' : verified.length === 0 ? 'No senders configured yet. Add one in Settings.' : undefined} />
          <Check label="Require approval before sending" checked={!!c.require_approval} onChange={(v: boolean) => set('require_approval')(v ? 1 : 0)} /></>}
        {step === 1 && <>
          <div className="grid g2"><Select label="List" value={c.list_id} onChange={set('list_id')} options={[['', '— none —'], ...items(lists.data).map((l: any) => [String(l.id), `${l.name} (${num(l.subscribed ?? l.counts?.subscribed ?? 0)})`])]} hint={lists.error ? 'Could not load lists' : undefined} /><Select label="Segment (optional filter)" value={c.segment_id} onChange={set('segment_id')} options={[['', '— none —'], ...items(segs.data).map((l: any) => [String(l.id), l.name])]} hint={c.segment_id && !c.list_id ? 'With no list chosen the segment is applied to all contacts.' : undefined} /></div>
          <div className="card card-b row" style={{ background: 'var(--panel-2)' }} aria-live="polite"><div style={{ fontSize: 28, fontWeight: 750 }}>{countBusy && !count ? '…' : total === null ? '–' : num(total)}</div><div className="muted">recipients. Unsubscribed, bounced and suppressed contacts are excluded. Changes are saved automatically.</div><Button size="sm" className="right" disabled={countBusy || busy} onClick={async () => { const r = await save(true); if (r) fetchCount(r); }}>{countBusy ? 'Counting…' : 'Refresh'}</Button></div></>}
        {step === 2 && <>
          <div className="muted">Pick the template that holds the email design.</div>
          <Async q={templates}>{() => tpls.length === 0 ? <Empty title="No templates yet"><Button variant="primary" onClick={() => nav('/templates/gallery')}>Browse gallery</Button></Empty> :
            <div className="grid g-auto">{tpls.map((t: any) => <div key={t.id} className="card sheet-card" style={String(t.id) === String(c.template_id) ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px var(--accent)' } : undefined} role="button" aria-pressed={String(t.id) === String(c.template_id)} tabIndex={0} onClick={() => set('template_id')(String(t.id))} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), set('template_id')(String(t.id)))}><TplThumb id={t.id} /><div className="card-b"><b>{t.name}</b>{String(t.id) === String(c.template_id) && <> <Badge kind="hot">selected</Badge></>}<div className="muted sm cut">{t.subject || 'No subject'}</div></div></div>)}</div>}</Async>
          {tpl && <div className="row wrap"><Button onClick={async () => { const r = await save(true); if (r) nav(`/templates/${tpl.id}`); }}>Edit “{tpl.name}” in the editor</Button><Button onClick={async () => { const r = await act(() => api.post('/api/render', { templateId: tpl.id, subject: c.subject || undefined, preheader: c.preheader || undefined, vars: { name: 'Ada', email: 'ada@example.com' } })); if (r) setPrevT(r); }}>Preview</Button></div>}</>}
        {step === 3 && <>
          <Check label="Enable A/B test on subject / sender / content" checked={ab.enabled} onChange={(v: boolean) => { setAb({ ...ab, enabled: v }); if (v && variants.length === 0) setVariants([{ label: 'A', subject: c.subject, sender_name: '', template_id: '' }, { label: 'B', subject: c.subject, sender_name: '', template_id: '' }]); }} />
          {!ab.enabled && <div className="muted">Off: everyone receives the campaign subject, sender and template.</div>}
          {ab.enabled && <>
            <div className="grid g3"><Input label="Test group size (% of audience)" type="number" min={1} max={100} value={ab.testPercent} onChange={(v: string) => setAb({ ...ab, testPercent: Number(v) })} /><Select label="Winner metric" value={ab.metric} onChange={(v: string) => setAb({ ...ab, metric: v })} options={[['open', 'Open rate'], ['click', 'Click rate']]} /><Input label="Wait before picking winner (minutes)" type="number" min={0} step="any" value={ab.waitMinutes} onChange={(v: string) => setAb({ ...ab, waitMinutes: Number(v) })} hint={ab.waitMinutes >= 60 ? `${(ab.waitMinutes / 60).toFixed(ab.waitMinutes % 60 ? 1 : 0)} hours` : undefined} /></div>
            <div className="muted sm">{total !== null ? `${Math.max(variants.length, Math.ceil((total * (Number(ab.testPercent) || 20)) / 100))} of ${num(total)} contacts get the test, split equally across variants. ` : ''}After the wait, the winner by {ab.metric === 'click' ? 'click' : 'open'} rate goes to everyone else. Variants can differ in subject, sender name and template.</div>
            {variants.map((v, i) => <div key={v.id ?? `n${i}`} className="card card-b col gap-s"><div className="row"><b className="grow">Variant {v.label}</b><Button size="sm" variant="ghost" onClick={() => setVariants(variants.filter((_, j) => j !== i))}>Remove</Button></div>
              <div className="grid g3"><Input label="Subject" value={v.subject ?? ''} onChange={(x: string) => setVariants(variants.map((y, j) => j === i ? { ...y, subject: x } : y))} /><Input label="Sender name" value={v.sender_name ?? ''} placeholder="Same as sender" onChange={(x: string) => setVariants(variants.map((y, j) => j === i ? { ...y, sender_name: x } : y))} /><Select label="Template" value={v.template_id ?? ''} onChange={(x: string) => setVariants(variants.map((y, j) => j === i ? { ...y, template_id: x } : y))} options={[['', 'Same as campaign'], ...tpls.map((t: any) => [String(t.id), t.name])]} /></div></div>)}
            {variants.length < 10 ? <Button onClick={() => { const used = new Set(variants.map((v) => v.label)); let k = 0; while (used.has(String.fromCharCode(65 + k))) k++; setVariants([...variants, { label: String.fromCharCode(65 + k), subject: c.subject, sender_name: '', template_id: '' }]); }}>+ Add variant ({variants.length}/10)</Button> : <div className="muted">Maximum of 10 variants.</div>}
            {variants.length < 2 && <div className="warn-t">Add at least two variants.</div>}</>}</>}
        {step === 4 && <>
          <dl className="kv"><dt>Name</dt><dd>{c.name || '–'}</dd><dt>Subject</dt><dd>{c.subject || '–'}</dd>{c.preheader && <><dt>Preheader</dt><dd>{c.preheader}</dd></>}<dt>Sender</dt><dd>{c.sender_id ? (() => { const s = verified.find((x: any) => String(x.id) === String(c.sender_id)); return s ? `${s.name ? s.name + ' ' : ''}<${s.email}>` : 'selected sender'; })() : 'Default sender'}</dd><dt>Audience</dt><dd>{items(lists.data).find((l: any) => String(l.id) === String(c.list_id))?.name ?? 'no list'}{c.segment_id ? ` + segment ${items(segs.data).find((l: any) => String(l.id) === String(c.segment_id))?.name ?? ''}` : ''} ({total !== null ? num(total) : '?'} recipients)</dd><dt>Template</dt><dd>{tpl?.name ?? <span style={{ color: 'var(--bad)' }}>none selected</span>}</dd><dt>A/B test</dt><dd>{ab.enabled ? `${variants.length} variants, ${ab.testPercent}% test group, winner by ${ab.metric} rate after ${ab.waitMinutes} min` : 'off'}</dd><dt>Status</dt><dd><StatusBadge s={c.status ?? 'draft'} /></dd></dl>
          {issues.length > 0 && <div className="err" role="alert"><div><b>Before you can send:</b><ul className="issues">{issues.map((x) => <li key={x}>{x}</li>)}</ul></div></div>}
          <div className="hr" />
          <div className="row wrap"><Input placeholder="you@example.com" aria-label="Test recipient" type="email" value={testTo} onChange={setTestTo} style={{ maxWidth: 320 }} /><Button disabled={!testTo || !c.template_id} onClick={async () => { const r = await save(true); if (r) act(() => api.post(`/api/campaigns/${r}/test-send`, { to: testTo }), 'Test sent. See the Local inbox.'); }}>Send test</Button></div>
          {c.require_approval ? <div className="row wrap"><Badge kind={c.approved_by ? 'ok' : 'warn'}>{c.approved_by ? 'Approved' : 'Approval required'}</Badge>
            {['draft', 'canceled'].includes(c.status) && !c.approved_by && canEdit && <Button disabled={busy || issues.length > 0} onClick={() => approvalCall('submit-approval', 'Submitted for approval')}>Submit for approval</Button>}
            {c.status === 'pending_approval' && isAdmin && <><Button variant="primary" onClick={() => approvalCall('approve', 'Approved')}>Approve</Button><Button className="danger" onClick={() => setRejecting(true)}>Reject</Button></>}
            {c.status === 'pending_approval' && !isAdmin && <span className="muted">Waiting for an admin to approve.</span>}</div> : null}
          <div className="row wrap"><label className="row sm muted" style={{ gap: 6 }}>Schedule for ({tzName() || 'local time'})<input className="inp" style={{ width: 'auto' }} type="datetime-local" aria-label="Schedule time" min={localInput(new Date())} value={sched} onChange={(e) => setSched(e.target.value)} /></label><Button disabled={!sched || needsApproval || issues.length > 0 || busy} onClick={() => doSend('schedule')}>Schedule</Button><Button variant="primary" disabled={needsApproval || issues.length > 0 || busy} onClick={() => setConfirmSend(true)}>Send now</Button>{needsApproval && <span className="muted">Needs approval first.</span>}</div></>}
      </fieldset>
      <div className="row"><Button disabled={step === 0} onClick={() => setStep(step - 1)}>Back</Button><div className="grow" />{step < 4 && <Button variant="primary" disabled={busy || readOnly} onClick={next}>{busy ? 'Saving…' : 'Save & continue'}</Button>}</div>
    </div>
    {step === 4 && cid && <div className="mt"><Comments id={cid} canEdit={canEdit} /></div>}
    {prevT && <Modal title="Preview" size="wide" onClose={() => setPrevT(null)}><div className="muted sm" style={{ marginBottom: 8 }}>Subject: {prevT.subject} (sample contact "Ada")</div><iframe className="frame" sandbox="" title="Template preview" srcDoc={prevT.html} style={{ height: '65vh' }} /></Modal>}
    {confirmSend && <Confirm title="Send campaign now" yes="Send now" text={`Send "${c.name}" to ${total !== null ? num(total) : 'the'} recipient${total === 1 ? '' : 's'} now? This cannot be undone.`} onNo={() => setConfirmSend(false)} onYes={() => { setConfirmSend(false); doSend('now'); }} />}
    {rejecting && cid && <RejectModal id={cid} onClose={() => setRejecting(false)} onDone={() => { setRejecting(false); setC((x: any) => ({ ...x, status: 'draft', approved_by: null })); }} />}
  </>;
}

// ---------- report ----------
function Timeline({ data, bucket }: { data: any[]; bucket?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <div className="muted">No activity yet.</div>;
  const series = [['sent', 'Sent', 'var(--c1)'], ['opened', 'Opened', 'var(--c2)'], ['clicked', 'Clicked', 'var(--c3)'], ['bounced', 'Bounced', 'var(--bad)']] as const;
  const shown = data.slice(-90);
  const W = 760, H = 220, L = 40, R = 10, T = 10, B = 28;
  const max = Math.max(1, ...shown.flatMap((d) => series.map(([k]) => Number(d[k]) || 0)));
  const nice = (() => { const raw = max / 4; const p = Math.pow(10, Math.floor(Math.log10(raw))); const m = raw / p; return Math.max(1, (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p) * 4; })();
  const slot = (W - L - R) / shown.length; const bw = Math.max(1.5, Math.min(18, (slot - 2) / series.length));
  const y = (v: number) => T + (H - T - B) * (1 - v / nice);
  const label = (t: string) => (bucket === 'day' ? t.slice(5, 10) : bucket === 'hour' ? t.slice(5, 13) + 'h' : t.slice(11, 16));
  const step = Math.max(1, Math.ceil(shown.length / 8));
  const hd = hover !== null ? shown[hover] : null;
  return <div>
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Campaign activity over time (UTC)" onMouseLeave={() => setHover(null)}>
      {[0, 0.25, 0.5, 0.75, 1].map((f) => <g key={f}><line x1={L} x2={W - R} y1={y(nice * f)} y2={y(nice * f)} stroke="var(--line)" /><text x={L - 6} y={y(nice * f) + 4} textAnchor="end">{Math.round(nice * f)}</text></g>)}
      {shown.map((d, i) => { const x0 = L + i * slot + (slot - bw * series.length) / 2; return <g key={d.t} onMouseEnter={() => setHover(i)}>
        <rect x={L + i * slot} y={T} width={slot} height={H - T - B} fill={hover === i ? 'var(--panel-2)' : 'transparent'} opacity=".6" />
        {series.map(([k, , col], si) => { const v = Number(d[k]) || 0; return v > 0 ? <rect key={k} x={x0 + si * bw} y={y(v)} width={bw} height={Math.max(1, y(0) - y(v))} fill={col} rx="1" /> : null; })}
        {i % step === 0 && <text x={L + i * slot + slot / 2} y={H - 8} textAnchor="middle">{label(d.t)}</text>}</g>; })}
      {hd && hover !== null && <g transform={`translate(${Math.min(Math.max(L, L + hover * slot - 60), W - 160)},${T + 2})`}><rect width="150" height={22 + series.length * 16} rx="6" fill="var(--panel)" stroke="var(--line-2)" /><text x="8" y="15" style={{ fontWeight: 700 }}>{hd.t} UTC</text>{series.map(([k, l], i) => <text key={k} x="8" y={32 + i * 16}>{l}: {hd[k] ?? 0}</text>)}</g>}
    </svg>
    <div className="legend">{series.map(([k, l, col]) => <span key={k}><i style={{ background: col }} />{l}</span>)}<span className="muted">Times are UTC, per {bucket ?? 'hour'}.</span></div>
  </div>;
}

function Report({ id }: { id: number }) {
  const { canEdit, isAdmin } = useApp();
  const q = useAsync(() => api.get(`/api/campaigns/${id}/report`), [id]);
  const camp = useAsync(() => api.get(`/api/campaigns/${id}`), [id]);
  const aud = useAsync(() => api.get(`/api/campaigns/${id}/audience-count`).catch(() => null), [id]);
  const c = camp.data;
  const [confirmCancel, setConfirmCancel] = useState(false); const [rejecting, setRejecting] = useState(false); const [busy, setBusy] = useState(false);
  const reloadAll = () => { q.reload(); camp.reload(); };
  usePoll(!!c && LIVE.includes(c.status), reloadAll, 2000);
  usePoll(!!c && c.status === 'sent', reloadAll, 15000);
  const run = async (path: string, okMsg: string) => { setBusy(true); await act(() => api.post(`/api/campaigns/${id}/${path}`), okMsg); setBusy(false); reloadAll(); };
  if (camp.error && !c) return <ErrorBox error={camp.error} onRetry={reloadAll} />;
  const abc = c ? parse(c.ab, {}) : {};
  return <>
    <PageHead title={c?.name ?? 'Campaign report'} sub={c && <><StatusBadge s={c.status} /> {c.subject}</>}>
      <Button onClick={() => nav('/campaigns')}>All campaigns</Button>
      {canEdit && c && EDITABLE.concat('scheduled').includes(c.status) && <Button onClick={() => nav(`/campaigns/${id}/edit`)}>Edit</Button>}
      {canEdit && c && c.status === 'canceled' && <Button variant="primary" disabled={busy} onClick={() => run('send-now', 'Sending resumed')}>Resume sending</Button>}
      {canEdit && c && <Button disabled={busy} onClick={async () => { setBusy(true); const r = await act(() => api.post(`/api/campaigns/${id}/duplicate`), 'Campaign duplicated'); setBusy(false); if (r) nav(`/campaigns/${r.id}/edit`); }}>Duplicate</Button>}
      {isAdmin && c?.status === 'pending_approval' && <><Button variant="primary" disabled={busy} onClick={() => run('approve', 'Approved')}>Approve</Button><Button className="danger" onClick={() => setRejecting(true)}>Reject</Button></>}
      {canEdit && c && ['scheduled', 'sending', 'pending_approval', 'approved'].includes(c.status) && <Button className="danger" disabled={busy} onClick={() => setConfirmCancel(true)}>Cancel{c.status === 'sending' ? ' sending' : ''}</Button>}
      <Button onClick={reloadAll}>Refresh</Button></PageHead>
    <Async q={q}>{(r: any) => {
      const t = r?.totals ?? {}; const rates = r?.rates ?? {};
      const byV: any[] = r?.byVariant ?? []; const links: any[] = r?.links ?? []; const tl: any[] = r?.timeline ?? [];
      const audience = aud.data?.count as number | undefined;
      const target = Math.max(audience ?? 0, t.recipients ?? 0);
      const processed = Math.max(0, (t.recipients ?? 0) - (t.queued ?? 0));
      const maxClicks = Math.max(1, ...links.map((l) => l.clicks ?? 0));
      return <div className="col" style={{ gap: 16 }}>
        {c?.status === 'scheduled' && <div className="banner" role="status">Scheduled to send at <b>{fmtLocal(c.scheduled_at)}</b> ({tzName() || 'local time'}). {audience !== undefined && <>Audience right now: {num(audience)}.</>}</div>}
        {c?.status === 'sending' && <div className="card card-b col gap-s" role="status"><div className="row"><b className="grow">Sending… {num(t.recipients ?? 0)}{target ? ` of ${num(target)}` : ''} queued, {num(processed)} handed off</b><span className="spin" aria-hidden="true" /></div>
          <div className="bar"><i style={{ width: `${target ? Math.min(100, ((t.recipients ?? 0) / target) * 100) : 5}%` }} /></div>
          {abc.enabled && !byV.some((v) => v.is_winner) && <div className="muted sm">A/B test: the winner is picked {abc.waitMinutes ?? (abc.waitHours ?? 24) * 60} min after the test group is sent, then goes to the rest of the audience.</div>}</div>}
        {c?.status === 'canceled' && <div className="banner" role="status">Sending was canceled. {num(t.recipients ?? 0)} messages went out before it was stopped. Use “Resume sending” to send to contacts who have not received it.</div>}
        <div className="grid g4">{[['Recipients', t.recipients, undefined], ['Delivered', t.delivered, undefined], ['Opened', t.opened, t.opens ? `${num(t.opens)} total opens` : undefined], ['Clicked', t.clicked, t.clicks ? `${num(t.clicks)} total clicks` : undefined]].map(([l, v, s]) => <div className="card stat" key={l as string}><div className="l">{l}</div><div className="v">{num(v ?? 0)}</div>{s && <div className="s">{s}</div>}</div>)}</div>
        <div className="grid g4"><div className="card stat"><div className="l">Open rate</div><div className="v">{pct(rates.open ?? rates.openRate ?? 0)}</div></div><div className="card stat"><div className="l">Click rate</div><div className="v">{pct(rates.click ?? rates.clickRate ?? 0)}</div><div className="s">{pct(rates.clickToOpen ?? 0)} of openers</div></div><div className="card stat"><div className="l">Bounced</div><div className="v">{num(t.bounced ?? 0)}</div><div className="s">{pct(rates.bounce ?? 0)}{t.blocked ? ` · ${num(t.blocked)} blocked` : ''}{t.failed ? ` · ${num(t.failed)} failed` : ''}</div></div><div className="card stat"><div className="l">Unsubscribed</div><div className="v">{num(t.unsubscribed ?? 0)}</div><div className="s">{pct(rates.unsubscribe ?? 0)}{t.spam ? ` · ${num(t.spam)} spam` : ''}</div></div></div>
        <div className="grid g2">
          <div className="card"><div className="card-h"><h3>Funnel</h3></div><div className="card-b"><Funnel steps={[{ label: 'Recipients', value: t.recipients ?? 0 }, { label: 'Delivered', value: t.delivered ?? 0 }, { label: 'Opened', value: t.opened ?? 0 }, { label: 'Clicked', value: t.clicked ?? 0 }]} /></div></div>
          <div className="card"><div className="card-h"><h3>Link clicks</h3></div><div className="card-b">{links.length === 0 ? <div className="muted">No clicks recorded yet.</div> : <div className="col gap-s">{links.slice(0, 8).map((l, i) => <div key={i}><div className="row sm"><span className="grow mono cut" title={l.url}>{l.url}</span><b>{num(l.clicks)}</b></div><div className="bar" style={{ height: 8 }}><i style={{ width: `${Math.max(2, (l.clicks / maxClicks) * 100)}%` }} /></div></div>)}</div>}</div></div></div>
        <div className="card"><div className="card-h"><h3>Timeline</h3></div><div className="card-b"><Timeline data={tl} bucket={r?.timelineBucket} /></div></div>
        {byV.length > 0 && <div className="card"><div className="card-h"><h3 className="grow">A/B variants</h3>{r.winner ? <Badge kind="ok">Winner: {typeof r.winner === 'object' ? r.winner.label : r.winner} (by {r.winner.metric ?? 'open'} rate)</Badge> : c?.status === 'sending' ? <Badge kind="warn">Waiting for test results</Badge> : null}</div>
          <div className="tablewrap"><table className="t"><thead><tr><th>Variant</th><th>Subject</th><th className="num">Recipients</th><th className="num">Opened</th><th className="num">Clicked</th><th className="num">Open rate</th><th className="num">Click rate</th></tr></thead><tbody>{byV.map((v: any) => <tr key={v.id ?? v.label}><td><b>{v.label}</b> {(v.is_winner || (r.winner && (r.winner === v.label || r.winner?.id === v.id))) ? <Badge kind="ok">winner</Badge> : null}</td><td className="muted cut">{v.subject}</td><td className="num">{num(v.recipients ?? 0)}</td><td className="num">{num(v.opened ?? 0)}</td><td className="num">{num(v.clicked ?? 0)}</td><td className="num">{pct(v.openRate ?? 0)}</td><td className="num">{pct(v.clickRate ?? 0)}</td></tr>)}</tbody></table></div>
          {r.winner && <div className="card-b muted sm">The winner's row also counts the contacts it was sent to after the test.</div>}</div>}
        {links.length > 0 && <div className="card"><div className="card-h"><h3>Links</h3></div><div className="tablewrap"><table className="t"><thead><tr><th>URL</th><th className="num">Clicks</th><th className="num">Unique</th></tr></thead><tbody>{links.map((l: any, i: number) => <tr key={i}><td className="mono" style={{ wordBreak: 'break-all' }}>{l.url}</td><td className="num">{num(l.clicks)}</td><td className="num">{num(l.uniqueClicks)}</td></tr>)}</tbody></table></div></div>}
        <Comments id={id} canEdit={canEdit} />
      </div>; }}</Async>
    {confirmCancel && <Confirm title={c?.status === 'sending' ? 'Cancel sending' : 'Cancel campaign'} yes="Cancel campaign" text={c?.status === 'sending' ? 'Stop sending now? Messages already handed off stay delivered; the rest are not sent. You can resume later.' : 'Cancel this campaign?'} onNo={() => setConfirmCancel(false)} onYes={() => { setConfirmCancel(false); run('cancel', 'Canceled'); }} />}
    {rejecting && <RejectModal id={id} onClose={() => setRejecting(false)} onDone={() => { setRejecting(false); reloadAll(); }} />}
  </>;
}
