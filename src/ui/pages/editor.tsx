import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { api, items, toast } from '../api';
import type { Block } from '../api';
import { Area, Badge, Button, Empty, ErrorBox, Input, Loading, Menu, Modal, Tabs, act, copy, errMsg, fmtDate, nav, parse, useApp, useAsync } from '../ui';
import { BLOCKS, GROUPS, ROW_PRESETS, SAVED_CACHE, SECTIONS, applyDrop, clone, findBlock, locate, newBlock, reid, uid } from './editor-model';
import { blankDesign } from './templates';
import { renderDesign } from '../../server/modules/content/render';
import { BlockProps, BrandCtx, DocProps } from '../editor/panels';
import { BlockView, Slot } from '../editor/canvas';
import type { CanvasCtx } from '../editor/canvas';
import { BrandKitModal, ChecksPanel, ImportModal, SaveBlockModal, VarMenu, applyBrand } from '../editor/dialogs';
import { runChecks } from '../editor/checks';
import { HelpButton } from '../guides';

const CLIP = 'mf_block_clip';

export function EditorPage({ kind, id }: { kind: 'template' | 'page'; id: number }) {
  const { canEdit, me } = useApp();
  const base = kind === 'template' ? '/api/templates' : '/api/pages';
  const q = useAsync(() => api.get(`${base}/${id}`), [id, kind]);
  const forms = useAsync(() => api.get('/api/forms?limit=200'), []);
  const [meta, setMeta] = useState<any>(null);
  const [h, setH] = useState<{ past: any[]; cur: any; future: any[] }>({ past: [], cur: blankDesign(), future: [] });
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState('design');
  const [mobile, setMobile] = useState(false);
  const [dark, setDark] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [ltab, setLtab] = useState('blocks');
  const [rtab, setRtab] = useState('props');
  const [mpane, setMpane] = useState('canvas'); // phones show one panel at a time: blocks | canvas | props
  const [save, setSave] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const [savedAt, setSavedAt] = useState('');
  const [modal, setModal] = useState<string | null>(null);
  const [prev, setPrev] = useState<any>(null);
  const [prevVars, setPrevVars] = useState('{"name":"Ada"}');
  const [clients, setClients] = useState<Record<string, { name: string; sel?: string }>>({});
  const [kit, setKit] = useState<any>({});
  const [saved, setSaved] = useState<any[]>([]);
  const [contactProps, setContactProps] = useState<string[]>([]);
  const lastKey = useRef(''); const lastAt = useRef(0);
  const clientId = useRef('c_' + uid()); const remoteApply = useRef(false); const lastField = useRef<HTMLElement | null>(null);
  const design = h.cur;
  const readOnly = !canEdit;

  useEffect(() => {
    const d = q.data; if (!d) return;
    let des = parse(d.design, null);
    if (!des || !Array.isArray(des.blocks)) des = blankDesign();
    setH({ past: [], cur: des, future: [] });
    setMeta({ name: d.name, subject: d.subject ?? '', kind: d.kind, slug: d.slug, published: d.published, version: d.version });
    setSave('saved'); setSel(null);
  }, [q.data]);
  useEffect(() => {
    api.get('/api/brand-kit').then((k) => setKit(k ?? {})).catch(() => {});
    api.get('/api/contact-properties').then((d: any) => setContactProps((Array.isArray(d) ? d : d?.items ?? []).map((x: any) => x.name))).catch(() => {});
  }, []);
  const loadSaved = useCallback(() => api.get('/api/saved-blocks').then((d) => { const l = items(d); SAVED_CACHE.clear(); l.forEach((x: any) => x.block && SAVED_CACHE.set(String(x.id), x.block)); setSaved(l); }).catch(() => {}), []);
  useEffect(() => { loadSaved(); }, [loadSaved]);

  const commit = useCallback((fn: (d: any) => any, key?: string) => {
    setH((s) => {
      const next = fn(clone(s.cur)); if (!next) return s;
      const now = Date.now(); const coalesce = key && key === lastKey.current && now - lastAt.current < 900;
      lastKey.current = key ?? ''; lastAt.current = now;
      return { past: coalesce ? s.past : [...s.past.slice(-99), s.cur], cur: next, future: [] };
    });
    setSave('dirty');
  }, []);
  const undo = () => { setH((s) => (s.past.length ? { past: s.past.slice(0, -1), cur: s.past[s.past.length - 1], future: [s.cur, ...s.future] } : s)); setSave('dirty'); lastKey.current = ''; };
  const redo = () => { setH((s) => (s.future.length ? { past: [...s.past, s.cur], cur: s.future[0], future: s.future.slice(1) } : s)); setSave('dirty'); lastKey.current = ''; };

  const drop = useCallback((slot: string, index: number, e: React.DragEvent) => {
    const payload = e.dataTransfer.getData('text/mf'); if (!payload || readOnly) return;
    let newId = '';
    commit((d) => { const r = applyDrop(d, slot, index, payload); if (!r) return null; newId = r.id; return r.design; });
    setTimeout(() => newId && setSel(newId), 0);
  }, [commit, readOnly]);
  /** insert by payload after the selection (or at the end) */
  const insert = (payload: string) => {
    if (readOnly) return;
    let nid = '';
    commit((d) => {
      const loc = sel ? locate(d, sel) : null;
      const r = applyDrop(d, loc?.slot ?? 'root', loc ? loc.index + 1 : d.blocks.length, payload);
      if (!r) return null; nid = r.id; return r.design;
    });
    setTimeout(() => nid && setSel(nid), 0);
  };
  const setBlock = (fn: (b: Block) => void, key?: string) => { if (!sel) return; commit((d) => { const f = findBlock(d.blocks, sel); if (!f) return null; fn(f.block); return d; }, key); };
  const selBlock = useMemo(() => (sel ? findBlock(design.blocks, sel)?.block ?? null : null), [sel, design]);
  const blockAct = (a: 'up' | 'down' | 'dup' | 'del' | 'lock', bid: string) => {
    if (readOnly) return;
    let nid = '';
    commit((d) => {
      const f = findBlock(d.blocks, bid); if (!f) return null;
      if (a === 'lock') { f.block.props.locked = !f.block.props.locked; return d; }
      if (f.block.props?.locked) { toast('Block is locked. Unlock it first.', 'error'); return null; }
      if (a === 'del') { f.arr.splice(f.index, 1); return d; }
      if (a === 'dup') { const c = reid(clone(f.block)); nid = c.id; f.arr.splice(f.index + 1, 0, c); return d; }
      const j = f.index + (a === 'up' ? -1 : 1); if (j < 0 || j >= f.arr.length) return null;
      [f.arr[f.index], f.arr[j]] = [f.arr[j], f.arr[f.index]]; return d;
    });
    if (a === 'del' && bid === sel && !findBlock(design.blocks, bid)?.block.props?.locked) setSel(null);
    if (nid) setTimeout(() => setSel(nid), 0);
  };
  const copyBlock = () => { if (!selBlock) return; try { localStorage.setItem(CLIP, JSON.stringify([selBlock])); toast('Block copied. Press Ctrl+V to paste.'); } catch { toast('Could not copy', 'error'); } };
  const pasteBlock = () => { let c: string | null = null; try { c = localStorage.getItem(CLIP); } catch { /* */ } if (!c) { toast('Nothing copied yet', 'error'); return; } insert('paste:' + c); };

  const edit = (bid: string) => { setSel(bid); setRtab('props'); setMpane('props'); setTimeout(() => (document.querySelector('.ed-props [contenteditable="true"], .ed-props input.inp, .ed-props textarea') as HTMLElement | null)?.focus(), 60); };
  const actRef = useRef({ undo, redo, blockAct, copyBlock, pasteBlock, sel }); actRef.current = { undo, redo, blockAct, copyBlock, pasteBlock, sel };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement; const typing = /INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable;
      const mod = e.ctrlKey || e.metaKey; const key = e.key.toLowerCase(); const a = actRef.current;
      if (typing || document.querySelector('.overlay')) return;
      if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? a.redo() : a.undo(); }
      else if (mod && key === 'y') { e.preventDefault(); a.redo(); }
      else if (mod && key === 'd' && a.sel) { e.preventDefault(); a.blockAct('dup', a.sel); }
      else if (mod && key === 'c' && a.sel && !window.getSelection()?.toString()) { e.preventDefault(); a.copyBlock(); }
      else if (mod && key === 'v') { e.preventDefault(); a.pasteBlock(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && a.sel) { e.preventDefault(); a.blockAct('del', a.sel); }
      else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && a.sel) { e.preventDefault(); a.blockAct(e.key === 'ArrowUp' ? 'up' : 'down', a.sel); }
      else if (e.key === 'Escape') setSel(null);
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, []);
  useEffect(() => {
    const f = (e: FocusEvent) => { const t = e.target as HTMLElement; if (t.closest?.('.varmenu, .overlay')) return; if ((/INPUT|TEXTAREA/.test(t.tagName) && (t as HTMLInputElement).type !== 'color') || t.isContentEditable) lastField.current = t; };
    document.addEventListener('focusin', f); return () => document.removeEventListener('focusin', f);
  }, []);
  const insertVar = (txt: string) => {
    const t = lastField.current as HTMLInputElement | null;
    if (!t || !document.contains(t)) { toast('Click into a text field first (subject, or a text property of a block)', 'error'); return; }
    t.focus();
    if (t.isContentEditable) { document.execCommand('insertText', false, txt); return; }
    const s = t.selectionStart ?? t.value.length, e = t.selectionEnd ?? s;
    t.setRangeText(txt, s, e, 'end'); t.dispatchEvent(new Event('input', { bubbles: true })); t.focus();
  };

  // save
  const saveRef = useRef<() => Promise<void>>(async () => {});
  saveRef.current = async () => {
    if (!meta || readOnly) return;
    setSave('saving');
    try {
      const body = kind === 'template' ? { name: meta.name, subject: meta.subject, kind: meta.kind, design } : { name: meta.name, slug: meta.slug, design };
      const r = await api.put(`${base}/${id}`, body);
      if (r?.version) setMeta((m: any) => ({ ...m, version: r.version }));
      setSave('saved'); setSavedAt(new Date().toLocaleTimeString());
    } catch (e) { setSave('error'); toast(errMsg(e), 'error'); }
  };
  useEffect(() => {
    if (save !== 'dirty') return;
    const t = setTimeout(() => saveRef.current(), 3500); return () => clearTimeout(t);
  }, [save, design, meta]);

  // server-side preview (merge tags evaluated)
  useEffect(() => {
    if (mode !== 'preview' || !meta) return;
    let live = true;
    const t = setTimeout(async () => {
      let vars = {}; try { vars = JSON.parse(prevVars); } catch { /* ignore */ }
      try { const r = await api.post('/api/render', { design, subject: meta.subject, vars, dark }); if (live) setPrev({ ...r }); }
      catch (e) { if (live) setPrev({ error: errMsg(e) }); }
    }, 450);
    return () => { live = false; clearTimeout(t); };
  }, [mode, design, meta?.subject, prevVars, dark]);
  const rawHtml = useMemo(() => { try { return renderDesign(design, { kind, subject: meta?.subject, baseUrl: location.origin }); } catch { return ''; } }, [design, kind, meta?.subject, mode === 'html']);
  const dDesign = useDeferredValue(design);
  const checks = useMemo(() => { try { return runChecks(dDesign, { subject: meta?.subject, kind: kind === 'template' ? meta?.kind : undefined, preheader: dDesign.settings?.preheader }, renderDesign(dDesign, { kind })); } catch { return []; } }, [dDesign, meta?.subject, meta?.kind, kind]);
  const nIssues = checks.filter((c) => c.level !== 'info').length;
  const download = () => { const b = new Blob([rawHtml], { type: 'text/html' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `${(meta?.name || 'email').replace(/[^\w-]+/g, '-')}.html`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); toast('HTML downloaded'); };

  // live collaboration (templates)
  const post = useCallback((type: string, data: any) => {
    if (kind !== 'template') return;
    api.post(`/api/templates/${id}/live`, { clientId: clientId.current, name: me?.user?.name || me?.user?.email || 'Someone', type, data }).catch(() => {});
  }, [kind, id, me]);
  useEffect(() => {
    if (kind !== 'template' || typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/templates/${id}/live?clientId=${clientId.current}&name=${encodeURIComponent(me?.user?.name || me?.user?.email || 'Someone')}`);
    const onMsg = (name?: string) => (ev: MessageEvent) => {
      let m: any; try { m = JSON.parse(ev.data); } catch { return; }
      const type = m.type ?? name; const cid = m.clientId;
      if (type === 'presence' && Array.isArray(m.peers)) { const next: any = {}; for (const c of m.peers) if (c.clientId !== clientId.current) next[c.clientId] = { name: c.name || '?', sel: c.select?.blockId }; setClients(next); return; }
      if (type === 'sync' && Array.isArray(m.patches)) { const last = [...m.patches].reverse().find((x: any) => x.data?.design?.blocks && x.clientId !== clientId.current); if (last) { remoteApply.current = true; setH((s) => ({ ...s, cur: last.data.design })); } return; }
      if (!cid || cid === clientId.current) return;
      if (type === 'join') setClients((c) => ({ ...c, [cid]: { name: m.name ?? '?' } }));
      else if (type === 'leave') setClients((c) => { const n = { ...c }; delete n[cid]; return n; });
      else if (type === 'select' || type === 'cursor') setClients((c) => ({ ...c, [cid]: { name: m.name ?? c[cid]?.name ?? '?', sel: m.data?.blockId ?? c[cid]?.sel } }));
      else if (type === 'patch' && m.data?.design?.blocks) { remoteApply.current = true; setH((s) => ({ ...s, cur: m.data.design })); }
    };
    ['message', 'join', 'leave', 'cursor', 'patch', 'select', 'presence'].forEach((n) => es.addEventListener(n, onMsg(n === 'message' ? undefined : n) as any));
    return () => es.close();
  }, [kind, id]);
  useEffect(() => {
    if (kind !== 'template' || !meta) return;
    if (remoteApply.current) { remoteApply.current = false; return; }
    if (save !== 'dirty') return;
    const t = setTimeout(() => post('patch', { blockId: '_doc', design }), 500); return () => clearTimeout(t);
  }, [design]);
  useEffect(() => { if (sel) post('select', { blockId: sel }); }, [sel]);

  if (q.error) return <div className="page"><ErrorBox error={q.error} onRetry={q.reload} /></div>;
  if (!meta) return <Loading />;

  const remoteSel: Record<string, string> = {};
  Object.values(clients).forEach((c) => { if (c.sel) remoteSel[c.sel] = c.name.slice(0, 8); });
  const s = design.settings ?? {};
  const ctx: CanvasCtx = { sel, select: (b) => { setSel(b); setRtab('props'); }, drop, remote: remoteSel, mobile, settings: s, kind, readOnly, act: blockAct, edit };
  const palette = kind === 'page' ? [...BLOCKS, { type: 'form', label: 'Subscribe form', icon: '✎', group: 'Engagement' }] : BLOCKS;
  const statusTxt = save === 'saving' ? 'Saving…' : save === 'dirty' ? 'Unsaved changes' : save === 'error' ? 'Save failed' : savedAt ? `Saved ${savedAt}` : 'Saved';
  const palItem = (payload: string, label: string, icon: string, extra: any = {}, title?: string) => <div key={payload} className="pal-i" draggable={!readOnly} role="button" tabIndex={0} title={title} {...extra}
    onDragStart={(e) => { e.dataTransfer.setData('text/mf', payload); e.dataTransfer.effectAllowed = 'copy'; setTimeout(() => document.querySelector('.ed')?.classList.add('dragging'), 0); }}
    onDragEnd={() => document.querySelector('.ed')?.classList.remove('dragging')}
    onClick={() => { insert(payload); setMpane('canvas'); }} onKeyDown={(e) => { if (e.key === 'Enter') { insert(payload); setMpane('canvas'); } }}><span style={{ width: 22, textAlign: 'center' }}>{icon}</span><span className="grow">{label}</span>{extra.children}</div>;
  const selParent = sel ? findBlock(design.blocks, sel)?.parent : undefined;
  const sheetW = mobile ? 375 : s.width ?? 600;

  return (
    <BrandCtx.Provider value={{ kit }}>
    <div className="ed">
      <div className="ed-top">
        <Button size="sm" onClick={() => nav(kind === 'template' ? '/templates' : '/templates/pages')}>← Back</Button>
        <input className="inp" style={{ width: 150 }} aria-label="Name" value={meta.name} onChange={(e) => { setMeta({ ...meta, name: e.target.value }); setSave('dirty'); }} disabled={readOnly} />
        {kind === 'template' ? <input className="inp" style={{ width: 190 }} aria-label="Subject" placeholder="Subject line" value={meta.subject} onChange={(e) => { setMeta({ ...meta, subject: e.target.value }); setSave('dirty'); }} disabled={readOnly} />
          : <input className="inp" style={{ width: 160 }} aria-label="Slug" value={meta.slug} onChange={(e) => { setMeta({ ...meta, slug: e.target.value }); setSave('dirty'); }} disabled={readOnly} />}
        {kind === 'template' && <select className="inp" style={{ width: 118 }} aria-label="Kind" value={meta.kind} onChange={(e) => { setMeta({ ...meta, kind: e.target.value }); setSave('dirty'); }} disabled={readOnly}><option>marketing</option><option>transactional</option></select>}
        <Button size="sm" onClick={undo} disabled={!h.past.length} aria-label="Undo" title="Undo (Ctrl+Z)">↶</Button>
        <Button size="sm" onClick={redo} disabled={!h.future.length} aria-label="Redo" title="Redo (Ctrl+Y)">↷</Button>
        <VarMenu onInsert={insertVar} disabled={readOnly} />
        <div className="grow" />
        <div className="pres" aria-label="People editing">{Object.entries(clients).map(([k, c]) => <span key={k} className="avatar" title={c.name} style={{ background: `hsl(${(k.charCodeAt(2) * 47) % 360} 55% 45%)` }}>{c.name.slice(0, 1).toUpperCase()}</span>)}</div>
        <span className="muted sm" role="status">{statusTxt}</span>
        {kind === 'template' && <Button size="sm" onClick={() => setModal('versions')}>Versions</Button>}
        {kind === 'template' && <Button size="sm" onClick={() => setModal('comments')}>Comments</Button>}
        {kind === 'template' && <Button size="sm" onClick={() => setModal('test')}>Test send</Button>}
        {kind === 'page' && !readOnly && <Button size="sm" onClick={async () => { await saveRef.current(); const r = await act(() => api.post(`${base}/${id}/${meta.published ? 'unpublish' : 'publish'}`), meta.published ? 'Unpublished' : 'Published'); if (r) setMeta({ ...meta, published: !meta.published }); }}>{meta.published ? 'Unpublish' : 'Publish'}</Button>}
        {kind === 'page' && meta.published && <a className="btn sm" href={`/p/${meta.slug}`} target="_blank" rel="noreferrer">View</a>}
        <Button size="sm" variant="primary" disabled={readOnly || save === 'saving'} onClick={() => saveRef.current()}>Save</Button>
      </div>
      <div className="ed-top" style={{ padding: '2px 14px' }}>
        <Tabs tabs={[['design', 'Design'], ['preview', 'Preview'], ['html', 'HTML'], ['text', 'Text']]} value={mode} onChange={setMode} />
        <div className="grow" />
        <HelpButton topic="editor" size="sm" /><Button size="sm" onClick={() => setModal('brand')}>Brand kit</Button>
        <Button size="sm" disabled={readOnly} onClick={() => setModal('import')}>Import HTML</Button>
        <Menu label="Export" items={[['Copy HTML', () => { copy(rawHtml); }], ['Download .html', download], ['Download design (.json)', () => { const b = new Blob([JSON.stringify(design, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `${meta.name || 'design'}.json`; a.click(); }]]} />
        <label className="sm row gap-s" title="Canvas zoom">Zoom<select className="inp" style={{ width: 78 }} aria-label="Zoom" value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>{[50, 75, 90, 100, 125, 150].map((z) => <option key={z} value={z}>{z}%</option>)}</select></label>
        <Button size="sm" variant={dark ? 'primary' : ''} aria-pressed={dark} aria-label="Dark mode preview" title="Dark-mode preview (Preview tab)" onClick={() => setDark(!dark)}>🌙 Dark</Button>
        <Button size="sm" variant={!mobile ? 'primary' : ''} onClick={() => setMobile(false)}>Desktop</Button><Button size="sm" variant={mobile ? 'primary' : ''} onClick={() => setMobile(true)}>Mobile</Button>
      </div>
      {mode === 'design' && <div className="seg ed-mpanes m-only" role="tablist" aria-label="Editor panel">{([['blocks', '+ Add blocks'], ['canvas', 'Canvas'], ['props', selBlock ? 'Edit block' : 'Design settings']] as [string, string][]).map(([k, l]) => <button type="button" role="tab" key={k} aria-selected={mpane === k} className={mpane === k ? 'on' : ''} onClick={() => setMpane(k)}>{l}</button>)}</div>}
      <div className="ed-body" data-pane={mode === 'design' ? mpane : undefined}>
        {mode === 'design' && <>
          <div className="ed-pal" aria-label="Block palette">
            <div className="seg tabs3" role="tablist">{[['blocks', 'Blocks'], ['layout', 'Rows'], ['sections', 'Sections'], ['saved', 'Saved']].map(([k, l]) => <button type="button" role="tab" aria-selected={ltab === k} key={k} className={ltab === k ? 'on' : ''} onClick={() => setLtab(k)}>{l}</button>)}</div>
            <div className="mini">Drag, or click to add</div>
            {ltab === 'blocks' && GROUPS.map((g) => { const l = palette.filter((b) => b.group === g); return l.length ? <div key={g} className="col gap-s"><div className="mini">{g}</div>{l.map((b) => palItem('new:' + b.type, b.label, b.icon, { 'data-palette': b.type }))}</div> : null; })}
            {ltab === 'layout' && ROW_PRESETS.map((r) => palItem('row:' + r.key, r.label, '▥', { 'data-row': r.key, children: <span className="rowprev">{r.ratio.map((n, i) => <i key={i} style={{ flex: n }} />)}</span> }))}
            {ltab === 'sections' && SECTIONS.map((x) => palItem('section:' + x.key, x.label, '❖', { 'data-section': x.key }, x.desc))}
            {ltab === 'saved' && (saved.length === 0 ? <div className="muted sm">No saved blocks yet. Select a block and choose "Save as reusable".</div> : saved.map((x) => palItem('saved:' + x.id, x.name, '★', { 'data-saved': x.id, children: <button type="button" className="lnk" aria-label={`Delete saved block ${x.name}`} onClick={async (e) => { e.stopPropagation(); if (await act(() => api.del(`/api/saved-blocks/${x.id}`), 'Removed from library')) loadSaved(); }}>✕</button> })))}
          </div>
          <div className="ed-canvas" onClick={() => setSel(null)} data-testid="canvas">
            <div className={`sheet ${mobile ? 'mobile' : ''}`} style={{ width: sheetW, maxWidth: '100%', background: s.contentBg ?? '#fff', fontFamily: s.font, color: s.textColor, zoom: zoom / 100 } as any}>
              <Slot slot="root" blocks={design.blocks} ctx={ctx} />
            </div>
            {design.blocks.length === 0 && <div className="ta-c muted mt" style={{ zoom: zoom / 100 } as any}><b>Blank canvas.</b> Drag blocks from the left, click one to add it, or start from a row layout or section.</div>}
          </div>
          <div className="ed-props">
            <div className="seg" role="tablist"><button type="button" role="tab" aria-selected={rtab === 'props'} className={rtab === 'props' ? 'on' : ''} onClick={() => setRtab('props')}>{selBlock ? 'Block' : 'Design'}</button><button type="button" role="tab" aria-selected={rtab === 'checks'} className={rtab === 'checks' ? 'on' : ''} onClick={() => setRtab('checks')}>Checks{nIssues > 0 && <span className="cnt">{nIssues}</span>}</button></div>
            {rtab === 'checks' ? <ChecksPanel checks={checks} onSelect={(b) => { setSel(b); setRtab('props'); }} />
              : selBlock ? <>
                <div className="row"><h3 className="grow" style={{ textTransform: 'capitalize' }}>{selBlock.type} block</h3><span className="muted sm mono">{selBlock.id}</span></div>
                <div className="row gap-s wrap">
                  <Button size="sm" onClick={() => blockAct('up', selBlock.id)} aria-label="Move up">↑</Button><Button size="sm" onClick={() => blockAct('down', selBlock.id)} aria-label="Move down">↓</Button>
                  <Button size="sm" onClick={() => blockAct('dup', selBlock.id)} disabled={readOnly}>Duplicate</Button><Button size="sm" onClick={copyBlock}>Copy</Button><Button size="sm" onClick={pasteBlock} disabled={readOnly}>Paste</Button>
                  <Button size="sm" onClick={() => blockAct('lock', selBlock.id)} disabled={readOnly}>{selBlock.props?.locked ? 'Unlock' : 'Lock'}</Button>
                  <Button size="sm" onClick={() => setModal('saveblock')} disabled={readOnly}>Save as reusable</Button>
                  {selParent && <Button size="sm" onClick={() => setSel(selParent.id)}>Select parent</Button>}
                  <Button size="sm" className="danger" onClick={() => blockAct('del', selBlock.id)} disabled={readOnly}>Delete</Button></div>
                <BlockProps key={selBlock.id} b={selBlock} set={setBlock} forms={items(forms.data)} readOnly={readOnly} props={{ contactProps }} />
              </> : <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}><DocProps d={design} openBrand={() => setModal('brand')} set={(fn, key) => commit((d) => { fn(d); return d; }, key)} /></fieldset>}
          </div>
        </>}
        {mode !== 'design' && <div className="col" style={{ flex: 1, minWidth: 0, padding: 0, gap: 0 }}>
          {mode === 'preview' && <div className="row" style={{ padding: '8px 14px', borderBottom: '1px solid var(--line)' }}><span className="muted sm">Sample variables (JSON)</span><input className="inp" style={{ maxWidth: 360 }} aria-label="Sample variables" value={prevVars} onChange={(e) => setPrevVars(e.target.value)} />{prev?.subject && <span className="sm"><b>Subject:</b> {prev.subject}</span>}</div>}
          {mode === 'preview' && prev?.error && <div style={{ padding: 14 }}><ErrorBox error={prev.error} /></div>}
          {mode === 'preview' && prev?.errors?.length > 0 && <div style={{ padding: '8px 14px' }}><Badge kind="warn">Template warnings</Badge> <span className="sm">{prev.errors.join(' · ')}</span></div>}
          {mode === 'preview' && !prev && <Loading />}
          {mode === 'preview' && prev && !prev.error && <div className="prev-wrap"><iframe title="Email preview" sandbox="" srcDoc={prev.html} style={{ width: mobile ? 375 : (s.width ?? 600) + 60 }} /></div>}
          {mode === 'html' && <div style={{ padding: 14, flex: 1, overflow: 'auto' }}><div className="row mb"><Button size="sm" onClick={() => copy(rawHtml)}>Copy HTML</Button><Button size="sm" onClick={download}>Download .html</Button><span className="muted sm">{(new TextEncoder().encode(rawHtml).length / 1024).toFixed(1)} KB · merge tags are kept as written</span></div><textarea className="inp code" readOnly style={{ height: '70vh' }} value={rawHtml} aria-label="Rendered HTML" /></div>}
          {mode === 'text' && (prev?.text !== undefined ? <div style={{ padding: 14, flex: 1, overflow: 'auto' }}><pre>{prev.text}</pre></div> : <TextTab design={design} subject={meta.subject} onLoad={setPrev} />)}
        </div>}
      </div>
      {modal === 'test' && <TestSend id={id} onClose={() => setModal(null)} save={() => saveRef.current()} />}
      {modal === 'versions' && <Versions id={id} onClose={() => setModal(null)} onRestored={() => { setModal(null); q.reload(); }} />}
      {modal === 'comments' && <Comments id={id} blockId={sel} onClose={() => setModal(null)} canEdit={canEdit} />}
      {modal === 'brand' && <BrandKitModal kit={kit} canEdit={canEdit} onClose={() => setModal(null)} onSaved={setKit} onApply={(k) => commit((d) => applyBrand(d, k))} />}
      {modal === 'import' && <ImportModal onClose={() => setModal(null)} onImport={(des, replace) => commit((d) => { if (replace) { d.blocks = des.blocks; d.settings = { ...d.settings, ...des.settings, preheader: d.settings?.preheader ?? '' }; } else d.blocks.push(...des.blocks); return d; })} />}
      {modal === 'saveblock' && selBlock && <SaveBlockModal defName={`${selBlock.type[0].toUpperCase()}${selBlock.type.slice(1)} block`} onClose={() => setModal(null)} onSave={async (name) => { const r = await act(() => api.post('/api/saved-blocks', { name, block: selBlock, settings: {} }), 'Saved to library'); if (r) loadSaved(); }} />}
    </div>
    </BrandCtx.Provider>);
}

function TextTab({ design, subject, onLoad }: { design: any; subject: string; onLoad: (p: any) => void }) {
  useEffect(() => { api.post('/api/render', { design, subject, vars: {} }).then((r) => onLoad({ ...r })).catch((e) => onLoad({ error: errMsg(e) })); }, []);
  return <Loading />;
}

function TestSend({ id, onClose, save }: { id: number; onClose: () => void; save: () => void }) {
  const [to, setTo] = useState(''); const [vars, setVars] = useState('{"name":"Ada"}'); const [busy, setBusy] = useState(false);
  return <Modal title="Send a test email" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!to || busy} onClick={async () => { let v = {}; try { v = JSON.parse(vars); } catch { toast('Variables must be valid JSON', 'error'); return; } setBusy(true); await save(); const r = await act(() => api.post(`/api/templates/${id}/test-send`, { to, vars: v }), 'Test sent. Check the Local inbox.'); setBusy(false); if (r) onClose(); }}>Send</Button></>}>
    <Input label="To" type="email" value={to} onChange={setTo} autoFocus /><Area label="Variables (JSON)" code value={vars} onChange={setVars} rows={3} /></Modal>;
}
function Versions({ id, onClose, onRestored }: { id: number; onClose: () => void; onRestored: () => void }) {
  const q = useAsync(() => api.get(`/api/templates/${id}/versions`), [id]);
  return <Modal title="Version history" onClose={onClose}>
    {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : !q.data ? <Loading /> : items(q.data).length === 0 ? <Empty title="No earlier versions yet" /> :
      <table className="t"><tbody>{items(q.data).map((v: any) => <tr key={v.version}><td><b>v{v.version}</b></td><td className="muted">{fmtDate(v.created_at)}</td><td className="muted">{v.subject}</td><td className="right"><Button size="sm" onClick={async () => { if (await act(() => api.post(`/api/templates/${id}/restore`, { version: v.version }), `Restored v${v.version}`)) onRestored(); }}>Restore</Button></td></tr>)}</tbody></table>}
  </Modal>;
}
function Comments({ id, blockId, onClose, canEdit }: { id: number; blockId: string | null; onClose: () => void; canEdit: boolean }) {
  const q = useAsync(() => api.get(`/api/comments?target_type=template&target_id=${id}`), [id]);
  const [body, setBody] = useState('');
  return <Modal title="Comments" onClose={onClose}>
    {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : !q.data ? <Loading /> : items(q.data).length === 0 ? <div className="muted">No comments yet.</div> :
      <div className="col">{items(q.data).map((c: any) => <div key={c.id} className="card card-b" style={{ opacity: c.resolved ? 0.55 : 1 }}>
        <div>{c.body}</div><div className="row sm muted mt">{fmtDate(c.created_at)}{c.block_id && <Badge>{c.block_id}</Badge>}<span className="right" />{canEdit && <><Button size="sm" onClick={async () => { await act(() => api.patch(`/api/comments/${c.id}`, { resolved: c.resolved ? 0 : 1 })); q.reload(); }}>{c.resolved ? 'Reopen' : 'Resolve'}</Button><Button size="sm" className="danger" onClick={async () => { await act(() => api.del(`/api/comments/${c.id}`)); q.reload(); }}>Delete</Button></>}</div></div>)}</div>}
    {canEdit && <><Area label={blockId ? `New comment on block ${blockId}` : 'New comment'} value={body} onChange={setBody} rows={3} /><div className="row"><Button variant="primary" disabled={!body} onClick={async () => { if (await act(() => api.post('/api/comments', { target_type: 'template', target_id: id, body, block_id: blockId || undefined }))) { setBody(''); q.reload(); } }}>Post comment</Button></div></>}
  </Modal>;
}
