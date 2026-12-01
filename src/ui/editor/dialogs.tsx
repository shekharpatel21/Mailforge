import { useEffect, useMemo, useState } from 'react';
import { api, toast } from '../api';
import { Area, Badge, Button, Check, Input, Modal, errMsg } from '../ui';
import { ColorField, FontSel, ImgField } from './panels';
import { walk, importHtml } from '../pages/editor-model';
import type { Check as Chk } from './checks';

export const EMPTY_KIT = { name: '', logo: '', logoWidth: 140, colors: [] as string[], primary: '#e8590c', secondary: '#111827', accent: '#2563eb', text: '#222222', background: '#f4f4f7', contentBg: '#ffffff', headingFont: '', bodyFont: '', buttonRadius: 6, address: '', company: '' };

export function applyBrand(d: any, kit: any): any {
  const s = (d.settings ??= {});
  if (kit.bodyFont) s.font = kit.bodyFont; if (kit.headingFont) s.headingFont = kit.headingFont;
  if (kit.primary) { s.linkColor = kit.primary; s.buttonBg = kit.primary; }
  if (kit.text) s.textColor = kit.text; if (kit.background) s.bg = kit.background; if (kit.contentBg) s.contentBg = kit.contentBg;
  if (kit.buttonRadius !== undefined && kit.buttonRadius !== '') s.buttonRadius = Number(kit.buttonRadius);
  walk(d.blocks ?? [], (b) => {
    const p = (b.props ??= {});
    if (b.type === 'button' && kit.primary) { p.bg = kit.primary; if (kit.buttonRadius !== undefined) p.radius = Number(kit.buttonRadius); }
    if (b.type === 'buttongroup' && kit.primary && Array.isArray(p.items)) p.items = p.items.map((it: any, i: number) => (i === 0 ? { ...it, bg: kit.primary } : it));
    if (b.type === 'header' && kit.logo && !p.logo) { p.logo = kit.logo; p.logoWidth = kit.logoWidth || 140; }
    if (b.type === 'footer') { if (kit.company && !p.company) p.company = kit.company; if (kit.address && !p.address) p.address = kit.address; }
    if (b.type === 'hero' && kit.primary) p.buttonBg = p.buttonBg ?? kit.primary;
    if ((b.type === 'quote' || b.type === 'coupon' || b.type === 'pricing') && kit.primary) p.accent = kit.primary;
  });
  return d;
}

export function BrandKitModal({ kit, onClose, onSaved, onApply, canEdit }: { kit: any; onClose: () => void; onSaved: (k: any) => void; onApply: (k: any) => void; canEdit: boolean }) {
  const [k, setK] = useState<any>({ ...EMPTY_KIT, ...kit });
  const up = (key: string, v: any) => setK((x: any) => ({ ...x, [key]: v }));
  const save = async () => { try { const r = await api.put('/api/brand-kit', k); onSaved(r); toast('Brand kit saved'); return r; } catch (e) { toast(errMsg(e), 'error'); return null; } };
  return <Modal title="Brand kit" size="wide" onClose={onClose} footer={<><Button onClick={onClose}>Close</Button>{canEdit && <Button onClick={save}>Save kit</Button>}{canEdit && <Button variant="primary" onClick={async () => { const r = await save(); if (r) { onApply(r); onClose(); } }}>Save &amp; apply to this email</Button>}</>}>
    <p className="muted sm">Your brand kit is saved for this account and can be applied to any email in one click. It sets fonts, colours, button style, and fills in the logo and footer address.</p>
    <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }} className="col">
      <Input label="Brand name" value={k.name} onChange={(v: string) => up('name', v)} />
      <ImgField label="Logo" value={k.logo} onChange={(v) => up('logo', v)} />
      <div className="grid2"><ColorField label="Primary (buttons, links)" value={k.primary} onChange={(v) => up('primary', v)} clearable={false} /><ColorField label="Secondary" value={k.secondary} onChange={(v) => up('secondary', v)} clearable={false} /></div>
      <div className="grid2"><ColorField label="Accent" value={k.accent} onChange={(v) => up('accent', v)} clearable={false} /><ColorField label="Text" value={k.text} onChange={(v) => up('text', v)} clearable={false} /></div>
      <div className="grid2"><ColorField label="Page background" value={k.background} onChange={(v) => up('background', v)} clearable={false} /><ColorField label="Content background" value={k.contentBg} onChange={(v) => up('contentBg', v)} clearable={false} /></div>
      <div className="f"><span>Extra palette colours</span><div className="row gap-s wrap">{(k.colors ?? []).map((c: string, i: number) => <span key={i} className="row gap-s"><input type="color" aria-label={`Palette colour ${i + 1}`} value={c} onChange={(e) => up('colors', k.colors.map((x: string, j: number) => (j === i ? e.target.value : x)))} /><Button size="sm" variant="ghost" aria-label="Remove colour" onClick={() => up('colors', k.colors.filter((_: any, j: number) => j !== i))}>✕</Button></span>)}<Button size="sm" onClick={() => up('colors', [...(k.colors ?? []), '#888888'].slice(0, 12))}>+ Colour</Button></div></div>
      <div className="grid2"><FontSel label="Heading font" value={k.headingFont} onChange={(v) => up('headingFont', v)} /><FontSel label="Body font" value={k.bodyFont} onChange={(v) => up('bodyFont', v)} /></div>
      <div className="grid2"><Input label="Button radius (px)" type="number" value={k.buttonRadius} onChange={(v: string) => up('buttonRadius', v === '' ? '' : Number(v))} /><Input label="Company name" value={k.company} onChange={(v: string) => up('company', v)} /></div>
      <Area label="Postal address (for the footer)" rows={2} value={k.address} onChange={(v: string) => up('address', v)} />
    </fieldset>
  </Modal>;
}

export function SaveBlockModal({ onClose, onSave, defName }: { onClose: () => void; onSave: (name: string) => Promise<void>; defName: string }) {
  const [name, setName] = useState(defName); const [busy, setBusy] = useState(false);
  return <Modal title="Save as reusable block" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name.trim() || busy} onClick={async () => { setBusy(true); await onSave(name.trim()); setBusy(false); onClose(); }}>Save to library</Button></>}>
    <p className="muted sm">Saved blocks appear in the Saved tab of the palette on every template, and can be dropped in anywhere.</p>
    <Input label="Name" value={name} onChange={setName} autoFocus onKeyDown={(e: any) => e.key === 'Enter' && name.trim() && !busy && (setBusy(true), onSave(name.trim()).then(onClose))} />
  </Modal>;
}

export function ImportModal({ onClose, onImport }: { onClose: () => void; onImport: (design: any, replace: boolean) => void }) {
  const [html, setHtml] = useState(''); const [mode, setMode] = useState<'single' | 'blocks'>('blocks'); const [replace, setReplace] = useState(true);
  return <Modal title="Import HTML" size="wide" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!html.trim()} onClick={() => { const r = importHtml(html, mode); onImport(r.design, replace); onClose(); }}>Import</Button></>}>
    <p className="muted sm">Paste the HTML of an email you already have. Keep it exactly as is in one HTML block, or let Mailforge split it into editable blocks (headings, text, images, buttons).</p>
    <Area label="HTML" code rows={12} value={html} onChange={setHtml} placeholder="<table>…</table>" />
    <div className="row"><input type="file" accept=".html,.htm,text/html" aria-label="Load an .html file" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setHtml(await f.text()); }} /></div>
    <div className="row gap wrap"><label className="chk"><input type="radio" name="imode" checked={mode === 'blocks'} onChange={() => setMode('blocks')} />Split into blocks</label><label className="chk"><input type="radio" name="imode" checked={mode === 'single'} onChange={() => setMode('single')} />Keep as one HTML block</label></div>
    <Check label="Replace the current design (otherwise append at the end)" checked={replace} onChange={setReplace} />
  </Modal>;
}

export function ChecksPanel({ checks, onSelect }: { checks: Chk[]; onSelect: (id: string) => void }) {
  const issues = checks.filter((c) => c.level !== 'info'); const infos = checks.filter((c) => c.level === 'info');
  const cats = useMemo(() => [...new Set(checks.map((c) => c.cat))], [checks]);
  return <div className="col" data-testid="checks-panel"><h3>Checks</h3>
    {issues.length === 0 ? <div className="chk-ok">No problems found.</div> : <div className="muted sm">{issues.length} thing{issues.length === 1 ? '' : 's'} to look at</div>}
    {cats.map((cat) => { const list = checks.filter((c) => c.cat === cat); return <div key={cat} className="col gap-s"><div className="mini">{cat}</div>
      {list.map((c, i) => <div key={i} className={`chk-i ${c.level}`} role={c.blockId ? 'button' : undefined} tabIndex={c.blockId ? 0 : undefined} onClick={() => c.blockId && onSelect(c.blockId)} onKeyDown={(e) => e.key === 'Enter' && c.blockId && onSelect(c.blockId)}><Badge kind={c.level === 'error' ? 'bad' : c.level === 'warn' ? 'warn' : 'info'}>{c.level === 'error' ? 'Fix' : c.level === 'warn' ? 'Warn' : 'Info'}</Badge><span>{c.msg}</span></div>)}</div>; })}
    <div className="muted sm">{infos.length > 0 && 'Info items are for your awareness only. '}Checks cover alt text, contrast, vague link text, Gmail size clipping and spam wording.</div></div>;
}

/** Variable / merge-tag inserter listing contact properties */
export function VarMenu({ onInsert, disabled }: { onInsert: (t: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false); const [props, setProps] = useState<string[]>([]); const [q, setQ] = useState('');
  useEffect(() => { if (open && !props.length) api.get('/api/contact-properties').then((d: any) => setProps((Array.isArray(d) ? d : d?.items ?? []).map((x: any) => x.name))).catch(() => {}); }, [open]);
  const groups: [string, [string, string][]][] = [
    ['Contact', [['Email', '{{email}}'], ['Name', '{{name}}'], ['Name (with fallback)', '{{data:name:"there"}}']]],
    ['Contact properties', props.map((p) => [p, `{{data:${p}:""}}`] as [string, string])],
    ['Links', [['Unsubscribe link', '{{unsubscribe}}'], ['View in browser', '{{view_in_browser}}'], ['Campaign name', '{{campaign_name}}']]],
    ['Variables & logic', [['Variable', '{{var:name:"default"}}'], ['Uppercase filter', '{{var:name|upper}}'], ['If / else', '{% if data:name == "x" %}…{% else %}…{% endif %}'], ['Loop', '{% for item in var:items %}{{var:item.name}}{% endfor %}']]],
  ];
  return <div className="varmenu"><Button size="sm" disabled={disabled} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)}>{'{ } Variables'}</Button>
    {open && <div className="pop" role="menu" onMouseLeave={() => undefined}><input className="inp" placeholder="Search…" aria-label="Search variables" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="pop-list">{groups.map(([g, items]) => { const f = items.filter(([l, v]) => !q || (l + v).toLowerCase().includes(q.toLowerCase())); return f.length ? <div key={g}><div className="mini">{g}</div>{f.map(([l, v]) => <button type="button" role="menuitem" key={l + v} className="pop-i" onMouseDown={(e) => e.preventDefault()} onClick={() => { onInsert(v); setOpen(false); }}><span>{l}</span><code>{v.length > 28 ? v.slice(0, 26) + '…' : v}</code></button>)}</div> : null; })}
        {props.length === 0 && <div className="muted sm" style={{ padding: 6 }}>Add custom contact properties on the Contacts page to see them here.</div>}</div>
      <Button size="sm" onClick={() => setOpen(false)}>Close</Button></div>}</div>;
}
