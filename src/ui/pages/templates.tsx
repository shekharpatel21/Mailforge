import { useEffect, useMemo, useRef, useState } from 'react';
import { api, items, qs } from '../api';
import { Area, Async, Badge, Button, Confirm, Empty, Field, Input, Modal, PageHead, Select, Tabs, act, fmtDate, nav, parse, useApp, useAsync, useDebounced } from '../ui';
import { renderDesign } from '../../server/modules/content/render';
import { importHtml } from './editor-model';
import { HelpButton } from '../guides';

export const blankDesign = () => ({ version: 1, settings: { width: 600, bg: '#f4f4f7', contentBg: '#ffffff', font: 'Arial,Helvetica,sans-serif', textColor: '#222222', linkColor: '#2563eb', preheader: '' }, blocks: [] as any[] });

/** Real rendered thumbnail (scaled iframe of the email); falls back to simple bars when there is no design. */
export function Thumb({ design }: { design: any }) {
  const d = parse(design, null);
  const bl: any[] = d?.blocks ?? [];
  const html = useMemo(() => { if (!bl.length) return ''; try { return renderDesign(d, {}).replace(/\{\{(?:var|data):[\w.]+:"([^"]*)"[^}]*\}\}/g, '$1').replace(/\{\{[^}]*\}\}/g, '').replace('</head>', '<style>html,body{overflow:hidden}</style></head>'); } catch { return ''; } }, [design]);
  if (html) return <div className="thumb real" aria-hidden="true"><iframe title="" tabIndex={-1} sandbox="" srcDoc={html} loading="lazy" /></div>;
  return <div className="thumb" aria-hidden="true">{bl.slice(0, 9).map((b, k) => <i key={k} className={b.type === 'header' ? 'h' : ['image', 'video', 'product', 'hero'].includes(b.type) ? 'im' : 't'} />)}{!bl.length && <i className="t" style={{ width: '60%' }} />}</div>;
}
/** Thumbnail for a saved template: fetches the design lazily when scrolled into view. */
function TplThumb({ id }: { id: number }) {
  const ref = useRef<HTMLDivElement>(null); const [d, setD] = useState<any>(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const go = () => api.get(`/api/templates/${id}`).then((t) => setD(t.design ?? { blocks: [] })).catch(() => setD({ blocks: [] }));
    if (typeof IntersectionObserver === 'undefined') { go(); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); go(); } }, { rootMargin: '120px' });
    io.observe(el); return () => io.disconnect();
  }, [id]);
  return <div ref={ref}>{d ? <Thumb design={d} /> : <div className="thumb" aria-hidden="true" />}</div>;
}

export function TemplatesPage({ tab }: { tab?: string }) {
  const t = tab || 'list';
  return <>
    <PageHead title="Templates" sub="Email designs, starter gallery and landing pages"><HelpButton topic="templates" /></PageHead>
    <Tabs tabs={[['list', 'My templates'], ['gallery', 'Gallery'], ['pages', 'Pages']]} value={t} onChange={(v) => nav(v === 'list' ? '/templates' : '/templates/' + v)} />
    {t === 'list' && <MyTemplates />}{t === 'gallery' && <Gallery />}{t === 'pages' && <Pages />}
  </>;
}

function MyTemplates() {
  const { canEdit } = useApp();
  const [q, setQ] = useState(''); const [kind, setKind] = useState(''); const dq = useDebounced(q);
  const data = useAsync(() => api.get('/api/templates' + qs({ q: dq, kind })), [dq, kind]);
  const [del, setDel] = useState<any>(null); const [nw, setNw] = useState(false);
  return <>
    <div className="toolbar" style={{ border: '1px solid var(--line)', borderRadius: 10, background: 'var(--panel)', marginBottom: 14 }}>
      <input className="inp" placeholder="Search templates…" aria-label="Search templates" value={q} onChange={(e) => setQ(e.target.value)} />
      <select className="inp" aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All kinds</option><option>marketing</option><option>transactional</option></select>
      {canEdit && <Button variant="primary" className="right" onClick={() => setNw(true)}>New template</Button>}
    </div>
    <Async q={data}>{(d: any) => items(d).length === 0 ? <div className="card"><Empty title="No templates yet">{canEdit && <><Button variant="primary" onClick={() => setNw(true)}>Start blank</Button> <Button onClick={() => nav('/templates/gallery')}>Browse gallery</Button></>}</Empty></div> :
      <div className="grid g-auto">{items(d).map((t: any) => <div key={t.id} className="card sheet-card" onClick={() => nav(`/templates/${t.id}`)} tabIndex={0} role="link" onKeyDown={(e) => e.key === 'Enter' && nav(`/templates/${t.id}`)}>
        <TplThumb id={t.id} /><div className="card-b col gap-s"><b>{t.name}</b><div className="row"><Badge kind={t.kind === 'transactional' ? 'info' : 'hot'}>{t.kind}</Badge><span className="muted sm">v{t.version} · {fmtDate(t.updated_at)}</span></div>
          {canEdit && <div className="row" onClick={(e) => e.stopPropagation()}><Button size="sm" onClick={async () => { const r = await act(() => api.post(`/api/templates/${t.id}/duplicate`), 'Duplicated'); if (r) data.reload(); }}>Duplicate</Button><Button size="sm" className="danger" onClick={() => setDel(t)}>Delete</Button></div>}</div></div>)}</div>}</Async>
    {del && <Confirm title="Delete template" text={`Delete "${del.name}"?`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/templates/${del.id}`), 'Deleted'); setDel(null); data.reload(); }} />}
    {nw && <StartModal onClose={() => setNw(false)} />}
  </>;
}
function StartModal({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<'choose' | 'blank' | 'import' | 'dup'>('choose');
  const [name, setName] = useState(''); const [kind, setKind] = useState('marketing'); const [subject, setSubject] = useState('');
  const [html, setHtml] = useState(''); const [mode, setMode] = useState<'single' | 'blocks'>('blocks');
  const list = useAsync(() => api.get('/api/templates?limit=200'), []);
  const [src, setSrc] = useState('');
  const create = async (design: any, nm = name) => { const r = await act(() => api.post('/api/templates', { name: nm, kind, subject, design })); if (r?.id) nav(`/templates/${r.id}`); };
  const opts: [string, string, string, () => void][] = [
    ['▢', 'Blank canvas', 'Start from nothing and build every block yourself.', () => setStep('blank')],
    ['▦', 'From the gallery', 'Pick one of 18 designed starters and make it yours.', () => nav('/templates/gallery')],
    ['</>', 'Import your own HTML', 'Paste or load HTML. Keep it as one block or split into blocks.', () => setStep('import')],
    ['⧉', 'Duplicate existing', 'Copy one of your templates as a starting point.', () => setStep('dup')],
  ];
  const detail = <><Input label="Name" value={name} onChange={setName} autoFocus /><Select label="Kind" value={kind} onChange={setKind} options={['marketing', 'transactional']} /><Input label="Subject" value={subject} onChange={setSubject} /></>;
  return <Modal title={step === 'choose' ? 'New template' : step === 'blank' ? 'Blank canvas' : step === 'import' ? 'Import HTML' : 'Duplicate a template'} size={step === 'choose' ? 'wide' : step === 'import' ? 'wide' : undefined} onClose={onClose}
    footer={step === 'choose' ? <Button onClick={onClose}>Cancel</Button> : <><Button onClick={() => setStep('choose')}>Back</Button>
      {step === 'blank' && <Button variant="primary" disabled={!name} onClick={() => create(blankDesign())}>Create &amp; edit</Button>}
      {step === 'import' && <Button variant="primary" disabled={!name || !html.trim()} onClick={() => { const r = importHtml(html, mode); create({ ...r.design, settings: { ...r.design.settings } }); }}>Import &amp; edit</Button>}
      {step === 'dup' && <Button variant="primary" disabled={!src} onClick={async () => { const r = await act(() => api.post(`/api/templates/${src}/duplicate`)); if (r?.id) nav(`/templates/${r.id}`); }}>Duplicate &amp; edit</Button>}</>}>
    {step === 'choose' && <div className="start-grid">{opts.map(([ic, t, d, f]) => <button type="button" key={t} className="start-opt" data-start={t} onClick={f}><span className="ic">{ic}</span><b>{t}</b><span className="muted sm">{d}</span></button>)}</div>}
    {step === 'blank' && detail}
    {step === 'import' && <>{detail}<Area label="HTML" code rows={9} value={html} onChange={setHtml} placeholder="<table>…</table>" />
      <div className="row"><input type="file" accept=".html,.htm,text/html" aria-label="Load an .html file" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setHtml(await f.text()); if (!name) setName(f.name.replace(/\.html?$/i, '')); } }} /></div>
      <div className="row gap wrap"><label className="chk"><input type="radio" name="imode" checked={mode === 'blocks'} onChange={() => setMode('blocks')} />Split into editable blocks</label><label className="chk"><input type="radio" name="imode" checked={mode === 'single'} onChange={() => setMode('single')} />Keep as one HTML block</label></div></>}
    {step === 'dup' && <Async q={list}>{(d: any) => items(d).length === 0 ? <Empty title="No templates to duplicate yet" /> : <Select label="Template" value={src} onChange={setSrc} options={[['', 'Choose…'], ...items(d).map((t: any) => [String(t.id), `${t.name} (v${t.version})`])]} />}</Async>}
  </Modal>;
}
function NewTemplate({ onClose, base }: { onClose: () => void; base?: any }) {
  const [name, setName] = useState(base?.name ?? ''); const [kind, setKind] = useState(base?.kind ?? 'marketing'); const [subject, setSubject] = useState(base?.subject ?? '');
  return <Modal title={base ? `Use "${base.name}"` : 'New template'} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name} onClick={async () => { const r = await act(() => api.post('/api/templates', { name, kind, subject, design: base?.design ?? blankDesign() })); if (r?.id) nav(`/templates/${r.id}`); }}>Create &amp; edit</Button></>}>
    <Input label="Name" value={name} onChange={setName} autoFocus /><Select label="Kind" value={kind} onChange={setKind} options={['marketing', 'transactional']} /><Input label="Subject" value={subject} onChange={setSubject} />
  </Modal>;
}
function Gallery() {
  const { canEdit } = useApp();
  const q = useAsync(() => api.get('/api/template-gallery'), []);
  const [pick, setPick] = useState<any>(null);
  return <><Async q={q}>{(d: any) => items(d).length === 0 ? <div className="card"><Empty title="Gallery unavailable" /></div> :
    <div className="grid g-auto">{items(d).map((g: any) => <div key={g.key} className="card sheet-card" onClick={() => canEdit && setPick(g)}><Thumb design={g.design} /><div className="card-b col gap-s"><b>{g.name}</b><span className="muted sm">{g.description}</span><Badge kind={g.kind === 'transactional' ? 'info' : 'hot'}>{g.kind}</Badge>{canEdit && <Button size="sm" variant="primary">Use this starter</Button>}</div></div>)}</div>}</Async>
    {pick && <NewTemplate base={pick} onClose={() => setPick(null)} />}</>;
}
function Pages() {
  const { canEdit } = useApp();
  const q = useAsync(() => api.get('/api/pages'), []);
  const [nw, setNw] = useState(false); const [name, setName] = useState(''); const [slug, setSlug] = useState(''); const [del, setDel] = useState<any>(null);
  return <div className="card">
    <div className="card-h"><h3 className="grow">Landing pages</h3>{canEdit && <Button variant="primary" onClick={() => setNw(true)}>New page</Button>}</div>
    <Async q={q}>{(d: any) => items(d).length === 0 ? <Empty title="No landing pages" /> : <table className="t"><tbody>{items(d).map((p: any) => <tr key={p.id} className="click" onClick={() => nav(`/pages/${p.id}`)}><td><b>{p.name}</b></td><td><a href={`/p/${p.slug}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>/p/{p.slug}</a></td><td>{p.published ? <Badge kind="ok">published</Badge> : <Badge>draft</Badge>}</td><td className="right" onClick={(e) => e.stopPropagation()}>{canEdit && <Button size="sm" className="danger" onClick={() => setDel(p)}>Delete</Button>}</td></tr>)}</tbody></table>}</Async>
    {nw && <Modal title="New landing page" onClose={() => setNw(false)} footer={<><Button onClick={() => setNw(false)}>Cancel</Button><Button variant="primary" disabled={!name || !slug} onClick={async () => { const r = await act(() => api.post('/api/pages', { name, slug, design: blankDesign() })); if (r?.id) nav(`/pages/${r.id}`); }}>Create &amp; edit</Button></>}>
      <Input label="Name" value={name} onChange={(v: string) => { setName(v); if (!slug || slug === name.toLowerCase().replace(/[^a-z0-9]+/g, '-')) setSlug(v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')); }} autoFocus /><Input label="URL slug" hint="Served at /p/<slug>" value={slug} onChange={setSlug} /></Modal>}
    {del && <Confirm title="Delete page" text={`Delete "${del.name}"?`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/pages/${del.id}`), 'Deleted'); setDel(null); q.reload(); }} />}
  </div>;
}
void Field;
