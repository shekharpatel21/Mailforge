// Properties panels: per-block content + full style controls, and global design settings.
import { createContext, useContext, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { toast } from '../api';
import type { Block } from '../api';
import { Area, Button, Check, Field, Input, Select } from '../ui';
import { sides, DEFAULT_PAD } from '../../server/modules/content/render';
import { RichText } from './richtext';
import { resizeColumns } from '../pages/editor-model';

export const BrandCtx = createContext<{ kit: any }>({ kit: {} });

export const FONT_STACKS: [string, string][] = [
  ['Arial', 'Arial,Helvetica,sans-serif'], ['Helvetica', "'Helvetica Neue',Helvetica,Arial,sans-serif"], ['Verdana', 'Verdana,Geneva,sans-serif'], ['Tahoma', 'Tahoma,Geneva,sans-serif'],
  ['Trebuchet MS', "'Trebuchet MS',Helvetica,sans-serif"], ['Segoe UI', "'Segoe UI',Tahoma,Arial,sans-serif"], ['Georgia', "Georgia,'Times New Roman',serif"], ['Times New Roman', "'Times New Roman',Times,serif"],
  ['Palatino', "'Palatino Linotype',Palatino,'Book Antiqua',serif"], ['Garamond', 'Garamond,Baskerville,serif'], ['Courier New', "'Courier New',Courier,monospace"], ['Lucida Sans', "'Lucida Sans Unicode','Lucida Grande',sans-serif"], ['Impact', 'Impact,Charcoal,sans-serif'],
];

// ---------- small controls ----------
export function Sec({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) {
  return <details className="sec" open={open}><summary>{title}</summary><div className="col gap-s">{children}</div></details>;
}
export function Num({ label, value, onChange, min, max, step, unit, placeholder }: { label: string; value: any; onChange: (v: any) => void; min?: number; max?: number; step?: number; unit?: string; placeholder?: string }) {
  return <Field label={unit ? `${label} (${unit})` : label}><input className="inp" type="number" min={min} max={max} step={step} placeholder={placeholder} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} /></Field>;
}
export function Seg({ label, value, options, onChange }: { label?: string; value: any; options: [string, string][]; onChange: (v: string) => void }) {
  const el = <div className="seg" role="group" aria-label={label}>{options.map(([v, l]) => <button type="button" key={v} className={value === v || (!value && v === '') ? 'on' : ''} aria-pressed={value === v} onClick={() => onChange(v)}>{l}</button>)}</div>;
  return label ? <Field label={label}>{el}</Field> : el;
}
export function ColorField({ label, value, onChange, clearable = true }: { label: string; value: any; onChange: (v: string) => void; clearable?: boolean }) {
  const { kit } = useContext(BrandCtx);
  const sw: string[] = [...new Set<string>([kit.primary, kit.secondary, kit.accent, kit.text, kit.background, ...(kit.colors ?? [])].filter((c) => /^#[0-9a-f]{3,8}$/i.test(c ?? '')))].slice(0, 12);
  const v = String(value ?? '');
  return <div className="f"><span>{label}</span>
    <div className="row gap-s"><input type="color" aria-label={label} value={/^#[0-9a-f]{6}$/i.test(v) ? v : '#000000'} onChange={(e) => onChange(e.target.value)} className={v ? '' : 'unset'} />
      <input className="inp" aria-label={`${label} value`} placeholder="none" value={v} onChange={(e) => onChange(e.target.value)} style={{ flex: 1, minWidth: 0 }} />{clearable && v && <Button size="sm" variant="ghost" aria-label={`Clear ${label}`} onClick={() => onChange('')}>✕</Button>}</div>
    {sw.length > 0 && <div className="swatches" aria-label="Brand colours">{sw.map((c) => <button type="button" key={c} title={c} aria-label={`Use ${c}`} style={{ background: c }} onClick={() => onChange(c)} />)}</div>}</div>;
}
export function Sides({ label, value, def, onChange }: { label: string; value: any; def: string; onChange: (v: string) => void }) {
  const cur = sides(value ?? def, def);
  const set = (i: number, n: number) => { const x = [...cur]; x[i] = Math.max(0, n || 0); onChange(`${x[0]}px ${x[1]}px ${x[2]}px ${x[3]}px`); };
  return <div className="f"><span>{label}{value !== undefined && value !== '' && <button type="button" className="lnk" onClick={() => onChange('')}> reset</button>}</span>
    <div className="sides">{['Top', 'Right', 'Bottom', 'Left'].map((n, i) => <label key={n}><input className="inp" type="number" min={0} aria-label={`${label} ${n.toLowerCase()}`} value={cur[i]} onChange={(e) => set(i, Number(e.target.value))} /><small>{n[0]}</small></label>)}</div></div>;
}
export function FontSel({ label, value, onChange }: { label: string; value: any; onChange: (v: string) => void }) {
  const v = String(value ?? '');
  const known = FONT_STACKS.some(([, s]) => s === v);
  const [custom, setCustom] = useState(!!v && !known);
  return <div className="f"><span>{label}</span>
    <select className="inp" aria-label={label} value={custom ? '__custom' : v} onChange={(e) => { if (e.target.value === '__custom') setCustom(true); else { setCustom(false); onChange(e.target.value); } }}>
      <option value="">Default (inherit)</option>{FONT_STACKS.map(([n, s]) => <option key={n} value={s} style={{ fontFamily: s }}>{n}</option>)}<option value="__custom">Custom font stack…</option></select>
    {custom && <input className="inp" aria-label={`${label} custom`} placeholder="'My Font', Arial, sans-serif" value={v} onChange={(e) => onChange(e.target.value)} />}
    {custom && <span className="hint">Web fonts are not supported by most email clients. Always end with a safe fallback such as Arial or Georgia.</span>}</div>;
}

export async function readImage(file: File, maxW = 1200): Promise<{ url: string; bytes: number }> {
  const raw: string = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
  if (/svg|gif/.test(file.type)) return { url: raw, bytes: Math.round(raw.length * 0.75) };
  try {
    const im = new Image(); await new Promise((res, rej) => { im.onload = res; im.onerror = rej; im.src = raw; });
    if (im.width <= maxW && file.size < 150000) return { url: raw, bytes: file.size };
    const sc = Math.min(1, maxW / im.width); const c = document.createElement('canvas'); c.width = Math.round(im.width * sc); c.height = Math.round(im.height * sc);
    c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height);
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const url = c.toDataURL(type, 0.82); return { url, bytes: Math.round(url.length * 0.75) };
  } catch { return { url: raw, bytes: file.size }; }
}
export function ImgField({ label, value, onChange }: { label: string; value: any; onChange: (v: string) => void }) {
  const fi = useRef<HTMLInputElement>(null);
  const v = String(value ?? ''); const data = v.startsWith('data:'); const kb = data ? Math.round(v.length * 0.75 / 1024) : 0;
  return <div className="f"><span>{label}</span>
    <div className="row gap-s"><input className="inp" aria-label={`${label} URL`} placeholder="https://…/image.png" value={data ? '(embedded image)' : v} readOnly={data} onChange={(e) => onChange(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
      <Button size="sm" onClick={() => fi.current?.click()}>Upload</Button>{v && <Button size="sm" variant="ghost" aria-label={`Remove ${label}`} onClick={() => onChange('')}>✕</Button>}
      <input ref={fi} type="file" accept="image/*" hidden aria-label={`Upload ${label}`} onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; const r = await readImage(f); onChange(r.url); const k = Math.round(r.bytes / 1024); toast(k > 100 ? `Embedded ${k} KB image. Gmail clips emails over ~102 KB and many clients block embedded images. Host it and paste the URL for real sends.` : `Embedded ${k} KB image (stored inside the template, no cloud).`, k > 100 ? 'error' : 'ok'); }} /></div>
    {data && <span className={kb > 100 ? 'hint warn' : 'hint'}>{kb > 100 ? `Warning: ${kb} KB embedded. ` : `${kb} KB embedded. `}Embedded images are not shown by Gmail/Outlook.com; use a hosted URL for real sends.</span>}</div>;
}

// ---------- content schema ----------
export type F = { k: string; l: string; t?: 'text' | 'area' | 'color' | 'num' | 'sel' | 'check' | 'img' | 'html' | 'code' | 'items' | 'rows'; o?: any[]; items?: F[]; add?: any; hint?: string; ph?: string };
const LEVELS = [1, 2, 3, 4, 5, 6].map((n) => [String(n), `H${n}`]);
const COLS14 = ['1', '2', '3', '4'];
export const NETWORKS = ['twitter', 'x', 'facebook', 'instagram', 'linkedin', 'youtube', 'tiktok', 'github', 'pinterest', 'mastodon', 'bluesky', 'threads', 'whatsapp', 'email', 'website'];
export const CONTENT: Record<string, F[]> = {
  header: [{ k: 'logo', l: 'Logo image', t: 'img' }, { k: 'logoWidth', l: 'Logo width (px)', t: 'num' }, { k: 'alt', l: 'Logo alt text' }, { k: 'href', l: 'Logo link' }, { k: 'text', l: 'Title' }, { k: 'subtext', l: 'Subtitle' }, { k: 'subColor', l: 'Subtitle colour', t: 'color' }],
  heading: [{ k: 'text', l: 'Heading text', t: 'area' }, { k: 'level', l: 'Level', t: 'sel', o: LEVELS }],
  text: [{ k: 'html', l: 'Content', t: 'html' }],
  image: [{ k: 'src', l: 'Image', t: 'img' }, { k: 'alt', l: 'Alt text' }, { k: 'href', l: 'Link URL' }, { k: 'width', l: 'Width (e.g. 300 or 100%)' }, { k: 'caption', l: 'Caption' }, { k: 'imgRadius', l: 'Image corner radius (px)', t: 'num' }, { k: 'placeholder', l: 'Placeholder colour', t: 'color' }],
  button: [{ k: 'text', l: 'Label' }, { k: 'href', l: 'Link URL' }, { k: 'bg', l: 'Button colour', t: 'color' }, { k: 'color', l: 'Label colour', t: 'color' }, { k: 'radius', l: 'Corner radius (px)', t: 'num' }, { k: 'height', l: 'Height (px)', t: 'num' }, { k: 'padX', l: 'Side padding (px)', t: 'num' }, { k: 'btnBorderWidth', l: 'Border width (px)', t: 'num' }, { k: 'btnBorderColor', l: 'Border colour', t: 'color' }, { k: 'fullWidth', l: 'Full width', t: 'check' }],
  buttongroup: [{ k: 'items', l: 'Buttons', t: 'items', add: { text: 'Button', href: 'https://example.com', bg: '#e8590c', color: '#ffffff' }, items: [{ k: 'text', l: 'Label' }, { k: 'href', l: 'URL' }, { k: 'bg', l: 'Colour', t: 'color' }, { k: 'color', l: 'Label colour', t: 'color' }] }, { k: 'gap', l: 'Gap (px)', t: 'num' }, { k: 'radius', l: 'Corner radius (px)', t: 'num' }, { k: 'stack', l: 'Stack vertically', t: 'check' }],
  divider: [{ k: 'color', l: 'Colour', t: 'color' }, { k: 'thickness', l: 'Thickness (px)', t: 'num' }, { k: 'style', l: 'Style', t: 'sel', o: ['solid', 'dashed', 'dotted', 'double'] }, { k: 'lineWidth', l: 'Line width (e.g. 60% or 200)' }],
  spacer: [{ k: 'height', l: 'Height (px)', t: 'num' }],
  social: [{ k: 'items', l: 'Networks', t: 'items', add: { network: 'website', url: 'https://' }, items: [{ k: 'network', l: 'Network', t: 'sel', o: NETWORKS }, { k: 'url', l: 'URL' }, { k: 'label', l: 'Custom label (optional)' }] }, { k: 'size', l: 'Icon size (px)', t: 'num' }, { k: 'shape', l: 'Shape', t: 'sel', o: [['', 'Circle'], ['rounded', 'Rounded'], ['square', 'Square']] }, { k: 'iconStyle', l: 'Colours', t: 'sel', o: [['', 'Brand colours'], ['mono', 'Single colour'], ['custom', 'Custom']] }, { k: 'iconBg', l: 'Icon background', t: 'color' }, { k: 'iconColor', l: 'Icon colour', t: 'color' }, { k: 'gap', l: 'Gap (px)', t: 'num' }],
  menu: [{ k: 'items', l: 'Menu items', t: 'items', add: { text: 'Link', href: 'https://' }, items: [{ k: 'text', l: 'Label' }, { k: 'href', l: 'URL' }] }, { k: 'separator', l: 'Separator' }, { k: 'vertical', l: 'Stack vertically', t: 'check' }, { k: 'itemBg', l: 'Item background (pill)', t: 'color' }, { k: 'itemRadius', l: 'Pill radius (px)', t: 'num' }, { k: 'itemPadding', l: 'Item padding (CSS)', ph: '0 8px' }],
  footer: [{ k: 'text', l: 'Footer text', t: 'html' }, { k: 'company', l: 'Company name' }, { k: 'address', l: 'Postal address', t: 'area' }, { k: 'copyright', l: 'Copyright line' }, { k: 'viewInBrowser', l: 'Show "View in browser" link', t: 'check' }, { k: 'showUnsubscribe', l: 'Auto unsubscribe link (when text has none)', t: 'check' }, { k: 'unsubscribeText', l: 'Unsubscribe label' }],
  html: [{ k: 'raw', l: 'Raw HTML', t: 'code' }],
  video: [{ k: 'thumbnail', l: 'Thumbnail', t: 'img' }, { k: 'href', l: 'Video link' }, { k: 'label', l: 'Caption' }, { k: 'alt', l: 'Alt text' }],
  product: [{ k: 'image', l: 'Image', t: 'img' }, { k: 'title', l: 'Title' }, { k: 'description', l: 'Description' }, { k: 'price', l: 'Price' }, { k: 'href', l: 'Link URL' }, { k: 'buttonText', l: 'Button label' }],
  hero: [{ k: 'bgImage', l: 'Background image', t: 'img' }, { k: 'bg', l: 'Background colour', t: 'color' }, { k: 'overlay', l: 'Overlay colour (e.g. rgba(0,0,0,0.45))', ph: 'rgba(0,0,0,0.45)' }, { k: 'eyebrow', l: 'Eyebrow text' }, { k: 'title', l: 'Title', t: 'area' }, { k: 'subtitle', l: 'Subtitle', t: 'area' }, { k: 'buttonText', l: 'Button label' }, { k: 'href', l: 'Button link' }, { k: 'buttonBg', l: 'Button colour', t: 'color' }, { k: 'buttonColor', l: 'Button label colour', t: 'color' }, { k: 'color', l: 'Text colour', t: 'color' }, { k: 'minHeight', l: 'Min height (px)', t: 'num' }, { k: 'titleSize', l: 'Title size (px)', t: 'num' }, { k: 'valign', l: 'Vertical align', t: 'sel', o: [['', 'Middle'], ['top', 'Top'], ['bottom', 'Bottom']] }],
  gallery: [{ k: 'cols', l: 'Columns', t: 'sel', o: COLS14 }, { k: 'gap', l: 'Gap (px)', t: 'num' }, { k: 'ratio', l: 'Height / width ratio', t: 'num' }, { k: 'items', l: 'Images', t: 'items', add: { src: '', alt: '', placeholder: '#cbd5e1' }, items: [{ k: 'src', l: 'Image', t: 'img' }, { k: 'alt', l: 'Alt text' }, { k: 'href', l: 'Link' }, { k: 'caption', l: 'Caption' }] }],
  products: [{ k: 'cols', l: 'Columns', t: 'sel', o: COLS14 }, { k: 'gap', l: 'Gap (px)', t: 'num' }, { k: 'ratio', l: 'Image height / width', t: 'num' }, { k: 'buttonText', l: 'Button label (blank = none)' }, { k: 'buttonBg', l: 'Button colour', t: 'color' }, { k: 'priceColor', l: 'Price colour', t: 'color' }, { k: 'items', l: 'Products', t: 'items', add: { title: 'Product', price: '$0', href: 'https://example.com', placeholder: '#cbd5e1' }, items: [{ k: 'image', l: 'Image', t: 'img' }, { k: 'title', l: 'Title' }, { k: 'description', l: 'Description' }, { k: 'price', l: 'Price' }, { k: 'oldPrice', l: 'Old price' }, { k: 'href', l: 'Link' }] }],
  iconlist: [{ k: 'items', l: 'Items', t: 'items', add: { icon: '✓', title: 'Benefit', text: 'Short description.' }, items: [{ k: 'icon', l: 'Icon (emoji or character)' }, { k: 'iconSrc', l: 'Icon image (optional)', t: 'img' }, { k: 'title', l: 'Title' }, { k: 'text', l: 'Text', t: 'area' }, { k: 'href', l: 'Link' }] }, { k: 'iconBg', l: 'Icon background', t: 'color' }, { k: 'iconColor', l: 'Icon colour', t: 'color' }, { k: 'iconSize', l: 'Icon size (px)', t: 'num' }, { k: 'iconShape', l: 'Shape', t: 'sel', o: [['', 'Circle'], ['rounded', 'Rounded'], ['square', 'Square']] }, { k: 'gap', l: 'Row spacing (px)', t: 'num' }],
  quote: [{ k: 'text', l: 'Quote', t: 'area' }, { k: 'author', l: 'Author' }, { k: 'role', l: 'Role / company' }, { k: 'avatar', l: 'Avatar', t: 'img' }, { k: 'quoteStyle', l: 'Style', t: 'sel', o: [['bar', 'Accent bar'], ['card', 'Card'], ['plain', 'Plain centred']] }, { k: 'accent', l: 'Accent colour', t: 'color' }, { k: 'stars', l: 'Star rating (0-5)', t: 'num' }, { k: 'cardBg', l: 'Card background', t: 'color' }],
  pricing: [{ k: 'accent', l: 'Accent colour', t: 'color' }, { k: 'gap', l: 'Gap (px)', t: 'num' }, { k: 'radius', l: 'Card radius (px)', t: 'num' }, { k: 'items', l: 'Plans', t: 'items', add: { name: 'Plan', price: '$0', period: 'per month', features: 'Feature', buttonText: 'Choose', href: 'https://example.com' }, items: [{ k: 'name', l: 'Name' }, { k: 'price', l: 'Price' }, { k: 'period', l: 'Period' }, { k: 'badge', l: 'Badge (e.g. Popular)' }, { k: 'highlight', l: 'Highlight this plan', t: 'check' }, { k: 'features', l: 'Features (one per line)', t: 'area' }, { k: 'buttonText', l: 'Button label' }, { k: 'href', l: 'Button link' }] }],
  countdown: [{ k: 'label', l: 'Label' }, { k: 'units', l: 'Boxes', t: 'items', add: { value: '00', label: 'Unit' }, items: [{ k: 'value', l: 'Value' }, { k: 'label', l: 'Label' }] }, { k: 'endText', l: 'Note below' }, { k: 'boxBg', l: 'Box colour', t: 'color' }, { k: 'boxColor', l: 'Number colour', t: 'color' }, { k: 'numberSize', l: 'Number size (px)', t: 'num' }, { k: 'radius', l: 'Box radius (px)', t: 'num' }],
  coupon: [{ k: 'headline', l: 'Headline' }, { k: 'code', l: 'Coupon code' }, { k: 'text', l: 'Description' }, { k: 'expires', l: 'Expiry note' }, { k: 'buttonText', l: 'Button label' }, { k: 'href', l: 'Button link' }, { k: 'accent', l: 'Accent colour', t: 'color' }, { k: 'cardBg', l: 'Background', t: 'color' }, { k: 'borderStyle', l: 'Border style', t: 'sel', o: ['dashed', 'dotted', 'solid'] }, { k: 'codeSize', l: 'Code size (px)', t: 'num' }],
  table: [{ k: 'rows', l: 'Rows (one per line, cells separated by |)', t: 'rows' }, { k: 'header', l: 'First row is a header', t: 'check' }, { k: 'striped', l: 'Striped rows', t: 'check' }, { k: 'headerBg', l: 'Header background', t: 'color' }, { k: 'headerColor', l: 'Header text colour', t: 'color' }, { k: 'borderColor', l: 'Border colour', t: 'color' }, { k: 'cellPadding', l: 'Cell padding (CSS)', ph: '10px 12px' }],
  faq: [{ k: 'items', l: 'Questions', t: 'items', add: { q: 'Question?', a: 'Answer.' }, items: [{ k: 'q', l: 'Question' }, { k: 'a', l: 'Answer', t: 'area' }] }, { k: 'numbered', l: 'Number the questions', t: 'check' }, { k: 'qColor', l: 'Question colour', t: 'color' }, { k: 'aColor', l: 'Answer colour', t: 'color' }, { k: 'lineColor', l: 'Divider colour', t: 'color' }],
};
const TYPO = new Set(['header', 'heading', 'text', 'button', 'buttongroup', 'hero', 'menu', 'footer', 'quote', 'iconlist', 'pricing', 'products', 'countdown', 'coupon', 'table', 'faq']);
const TYPO_COLOR = new Set(['header', 'heading', 'text', 'menu', 'footer', 'quote', 'iconlist', 'pricing', 'products', 'countdown', 'table', 'faq', 'coupon']);
const ALIGNABLE = new Set(['header', 'heading', 'text', 'image', 'button', 'buttongroup', 'social', 'menu', 'footer', 'video', 'product', 'hero', 'quote', 'divider', 'products']);
const LINKS = new Set(['text', 'footer', 'menu']);

// ---------- generic field renderers ----------
function Fields({ spec, obj, onSet, forms, depth = 0 }: { spec: F[]; obj: any; onSet: (k: string, v: any) => void; forms?: any[]; depth?: number }) {
  return <>{spec.map((f) => {
    const v = obj[f.k];
    switch (f.t) {
      case 'color': return <ColorField key={f.k} label={f.l} value={v} onChange={(x) => onSet(f.k, x)} />;
      case 'num': return <Num key={f.k} label={f.l} value={v} onChange={(x) => onSet(f.k, x)} />;
      case 'check': return <Check key={f.k} label={f.l} checked={f.k === 'showUnsubscribe' ? v !== false : f.k === 'header' ? v !== false : v} onChange={(x: boolean) => onSet(f.k, x)} />;
      case 'sel': return <Select key={f.k} label={f.l} value={v ?? ''} onChange={(x: string) => onSet(f.k, f.k === 'level' || f.k === 'cols' ? Number(x) : x)} options={f.o ?? []} />;
      case 'img': return <ImgField key={f.k} label={f.l} value={v} onChange={(x) => onSet(f.k, x)} />;
      case 'area': return <Area key={f.k} label={f.l} rows={3} value={Array.isArray(v) ? v.join('\n') : v} onChange={(x: string) => onSet(f.k, x)} />;
      case 'code': return <Area key={f.k} label={f.l} code rows={9} value={v} onChange={(x: string) => onSet(f.k, x)} />;
      case 'html': return <RichText key={f.k} label={f.l} value={v ?? ''} onChange={(x) => onSet(f.k, x)} />;
      case 'rows': return <Area key={f.k} label={f.l} code rows={6} value={Array.isArray(v) ? v.map((r: any[]) => r.join(' | ')).join('\n') : v ?? ''} onChange={(x: string) => onSet(f.k, x.split('\n').map((l) => l.split('|').map((c) => c.trim())))} />;
      case 'items': return <ItemsField key={f.k} f={f} list={Array.isArray(v) ? v : []} onChange={(x) => onSet(f.k, x)} forms={forms} depth={depth} />;
      default: return <Input key={f.k} label={f.l} value={v ?? ''} placeholder={f.ph} onChange={(x: string) => onSet(f.k, x)} />;
    }
  })}</>;
}
function ItemsField({ f, list, onChange, forms, depth }: { f: F; list: any[]; onChange: (v: any[]) => void; forms?: any[]; depth: number }) {
  const mv = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= list.length) return; const n = [...list]; [n[i], n[j]] = [n[j], n[i]]; onChange(n); };
  return <div className="items" role="group" aria-label={f.l}><div className="mini">{f.l} ({list.length})</div>
    {list.map((it, i) => <div className="item" key={i}>
      <div className="row gap-s item-h"><b className="grow sm">{i + 1}. {String(it.title ?? it.name ?? it.text ?? it.q ?? it.network ?? it.label ?? it.alt ?? it.value ?? '').slice(0, 22)}</b>
        <Button size="sm" variant="ghost" aria-label="Move item up" onClick={() => mv(i, -1)}>↑</Button><Button size="sm" variant="ghost" aria-label="Move item down" onClick={() => mv(i, 1)}>↓</Button><Button size="sm" variant="ghost" aria-label="Duplicate item" onClick={() => onChange([...list.slice(0, i + 1), { ...it }, ...list.slice(i + 1)])}>⧉</Button><Button size="sm" variant="ghost" aria-label="Remove item" onClick={() => onChange(list.filter((_, j) => j !== i))}>✕</Button></div>
      <Fields spec={f.items ?? []} obj={it} forms={forms} depth={depth + 1} onSet={(k, v) => onChange(list.map((x, j) => (j === i ? { ...x, [k]: v } : x)))} /></div>)}
    <Button size="sm" onClick={() => onChange([...list, { ...(f.add ?? {}) }])}>+ Add</Button></div>;
}

// ---------- the block properties panel ----------
export function BlockProps({ b, set, forms, readOnly, props: ctxProps }: { b: Block; set: (fn: (b: Block) => void, key?: string) => void; forms: any[]; readOnly: boolean; props?: { contactProps: string[] } }) {
  const p = b.props ?? {};
  const t = b.type;
  const up = (k: string, v: any) => set((x) => { if (v === '' || v === undefined) delete x.props[k]; else x.props[k] = v; }, `${b.id}.${k}`);
  const upKeep = (k: string, v: any) => set((x) => { x.props[k] = v; }, `${b.id}.${k}`);
  const pad = (DEFAULT_PAD as any)[t] ?? '12px 24px';
  const locked = !!p.locked;
  const bgKey = t === 'button' ? 'rowBg' : 'bg';
  return <fieldset disabled={readOnly || locked} style={{ border: 0, padding: 0, margin: 0 }} className="col">
    {locked && <div className="muted sm" style={{ padding: '4px 0' }}>This block is locked. Unlock it from the toolbar to edit.</div>}
    {t === 'columns' && <Sec title="Columns" open>
      <Select label="Number of columns" value={p.cols ?? 2} onChange={(v: string) => set((x) => resizeColumns(x, Number(v)))} options={['1', '2', '3', '4', '5', '6']} />
      <Input label="Width of each column (comma separated, any numbers)" hint="e.g. 30,70 or 20,60,20 — the widths are shared out in proportion." value={(p.ratio ?? []).join(',')} onChange={(v: string) => upKeep('ratio', v.split(',').map((n) => Number(n.trim()) || 0))} />
      <Num label="Gap between columns" unit="px" value={p.gap} onChange={(v) => up('gap', v)} /><Input label="Column padding (CSS)" value={p.colPadding ?? ''} placeholder="0 or 8px 12px" onChange={(v: string) => up('colPadding', v)} />
      <Seg label="Vertical align" value={p.valign ?? ''} options={[['', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']]} onChange={(v) => up('valign', v)} />
      <Check label="Stack on mobile" checked={p.stack !== false} onChange={(v: boolean) => up('stack', v ? '' : false)} />
      <div className="mini">Column backgrounds</div>
      <div className="row gap-s wrap">{Array.from({ length: p.cols ?? 2 }).map((_, i) => <label key={i} className="sm">#{i + 1} <input type="color" aria-label={`Column ${i + 1} background`} value={p.colBgs?.[i] || '#ffffff'} onChange={(e) => upKeep('colBgs', Array.from({ length: p.cols ?? 2 }).map((__, j) => (j === i ? e.target.value : p.colBgs?.[j] ?? '')))} /></label>)}</div>
    </Sec>}
    {t === 'form' && <Sec title="Content" open><Select label="Subscribe form" value={p.formId ?? ''} onChange={(v: string) => upKeep('formId', v)} options={[['', 'Choose form…'], ...forms.map((f) => [String(f.id), f.name])]} /></Sec>}
    {t === 'dynamic' && <Sec title="Show if…" open><DynamicEditor b={b} set={set} contactProps={ctxProps?.contactProps ?? []} /></Sec>}
    {CONTENT[t] && <Sec title="Content" open><Fields spec={CONTENT[t]} obj={p} forms={forms} onSet={(k, v) => (v === '' && !['text', 'html', 'title', 'label'].includes(k) ? up(k, v) : upKeep(k, v))} /></Sec>}
    {TYPO.has(t) && <Sec title="Typography">
      <FontSel label="Font family" value={p.fontFamily} onChange={(v) => up('fontFamily', v)} />
      <div className="grid2"><Num label="Size" unit="px" value={p.fontSize} onChange={(v) => up('fontSize', v)} /><Select label="Weight" value={p.fontWeight ?? ''} onChange={(v: string) => up('fontWeight', v)} options={[['', 'Default'], ['normal', 'Normal'], ['500', 'Medium'], ['600', 'Semi-bold'], ['bold', 'Bold'], ['800', 'Extra bold']]} /></div>
      <div className="grid2"><Num label="Letter spacing" unit="px" step={0.5} value={p.letterSpacing} onChange={(v) => up('letterSpacing', v)} /><Input label="Line height" placeholder="1.6 or 24px" value={p.lineHeight ?? ''} onChange={(v: string) => up('lineHeight', v)} /></div>
      <div className="grid2"><Select label="Case" value={p.textTransform ?? ''} onChange={(v: string) => up('textTransform', v)} options={[['', 'Default'], ['uppercase', 'UPPERCASE'], ['lowercase', 'lowercase'], ['capitalize', 'Capitalize']]} /><Select label="Decoration" value={p.textDecoration ?? ''} onChange={(v: string) => up('textDecoration', v)} options={[['', 'None'], ['underline', 'Underline'], ['line-through', 'Strikethrough']]} /></div>
      <Check label="Italic" checked={p.fontStyle === 'italic'} onChange={(v: boolean) => up('fontStyle', v ? 'italic' : '')} />
      {TYPO_COLOR.has(t) && <ColorField label="Text colour" value={p.color} onChange={(v) => up('color', v)} />}
    </Sec>}
    {ALIGNABLE.has(t) && <Sec title="Alignment" open><Seg label="Align" value={p.align ?? ''} options={[['left', '⇤ Left'], ['center', '↔ Centre'], ['right', 'Right ⇥']]} onChange={(v) => upKeep('align', v)} /></Sec>}
    <Sec title="Spacing"><Sides label="Padding (inside)" value={p.padding} def={pad} onChange={(v) => up('padding', v)} /><Sides label="Margin (outside)" value={p.margin} def="0" onChange={(v) => up('margin', v)} /></Sec>
    <Sec title="Background"><ColorField label={t === 'button' ? 'Row background' : 'Background colour'} value={p[bgKey]} onChange={(v) => up(bgKey, v)} />
      {t !== 'hero' && <ImgField label="Background image" value={p.bgImage} onChange={(v) => up('bgImage', v)} />}
      {(p.bgImage || t === 'hero') && <div className="grid2"><Select label="Size" value={p.bgSize ?? ''} onChange={(v: string) => up('bgSize', v)} options={[['', 'Cover'], ['contain', 'Contain'], ['100% 100%', 'Stretch'], ['auto', 'Auto']]} /><Select label="Position" value={p.bgPosition ?? ''} onChange={(v: string) => up('bgPosition', v)} options={[['', 'Centre'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right']]} /></div>}
      {(p.bgImage || t === 'hero') && <Select label="Repeat" value={p.bgRepeat ?? ''} onChange={(v: string) => up('bgRepeat', v)} options={[['', 'No repeat'], ['repeat', 'Repeat'], ['repeat-x', 'Repeat X'], ['repeat-y', 'Repeat Y']]} />}</Sec>
    <Sec title="Border"><Sides label="Border width" value={p.borderWidth} def="0" onChange={(v) => up('borderWidth', v)} />
      <div className="grid2"><Select label="Style" value={p.borderStyle ?? ''} onChange={(v: string) => up('borderStyle', v)} options={[['', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['double', 'Double']]} /><ColorField label="Colour" value={p.borderColor} onChange={(v) => up('borderColor', v)} /></div>
      <Sides label="Corner radius (TL TR BR BL)" value={p.borderRadius} def="0" onChange={(v) => up('borderRadius', v)} /></Sec>
    <Sec title="Size & visibility"><div className="grid2"><Input label="Block width" placeholder="e.g. 80% or 480" value={p.blockWidth ?? ''} onChange={(v: string) => up('blockWidth', v)} /><Num label="Max width" unit="px" value={p.maxWidth} onChange={(v) => up('maxWidth', v)} /></div>
      {(p.blockWidth || p.maxWidth) && <Seg label="Block position" value={p.blockAlign ?? ''} options={[['left', 'Left'], ['', 'Centre'], ['right', 'Right']]} onChange={(v) => up('blockAlign', v)} />}
      <Check label="Hide on mobile" checked={p.hideOnMobile} onChange={(v: boolean) => up('hideOnMobile', v ? true : '')} /><Check label="Hide on desktop (mobile only)" checked={p.hideOnDesktop} onChange={(v: boolean) => up('hideOnDesktop', v ? true : '')} /></Sec>
    {LINKS.has(t) && <Sec title="Link styles"><ColorField label="Link colour" value={p.linkColor} onChange={(v) => up('linkColor', v)} />
      <div className="grid2"><Select label="Underline" value={p.linkDecoration ?? ''} onChange={(v: string) => up('linkDecoration', v)} options={[['', 'Default'], ['underline', 'Underlined'], ['none', 'No underline']]} /><Select label="Weight" value={p.linkWeight ?? ''} onChange={(v: string) => up('linkWeight', v)} options={[['', 'Default'], ['normal', 'Normal'], ['bold', 'Bold']]} /></div></Sec>}
  </fieldset>;
}

function DynamicEditor({ b, set, contactProps }: { b: Block; set: (fn: (b: Block) => void, key?: string) => void; contactProps: string[] }) {
  const p = b.props; const vars = ['email', 'name', ...contactProps];
  const [draft, setDraft] = useState<Record<number, { prop: string; op: string; val: string }>>({});
  const upd = (i: number, w: string) => set((x) => { x.props.variants[i].when = w; }, `${b.id}.w${i}`);
  return <div className="col gap-s">
    <div className="muted sm">Each variant shows its blocks when its condition is true (first match wins). Drop blocks into the variants on the canvas.</div>
    {(p.variants ?? []).map((v: any, i: number) => { const d = draft[i] ?? { prop: vars[0] ?? 'name', op: '==', val: '' }; return <div key={i} className="item">
      <div className="row gap-s"><input className="inp" aria-label={`Condition ${i + 1}`} value={v.when} onChange={(e) => upd(i, e.target.value)} /><Button size="sm" variant="ghost" aria-label="Remove variant" onClick={() => set((x) => { x.props.variants.splice(i, 1); })}>✕</Button></div>
      <div className="row gap-s wrap sm"><select className="inp" aria-label="Property" value={d.prop} onChange={(e) => setDraft({ ...draft, [i]: { ...d, prop: e.target.value } })}>{vars.map((x) => <option key={x}>{x}</option>)}</select>
        <select className="inp" aria-label="Operator" value={d.op} onChange={(e) => setDraft({ ...draft, [i]: { ...d, op: e.target.value } })}>{['==', '!=', 'contains', '>', '<', '>=', '<='].map((x) => <option key={x}>{x}</option>)}</select>
        <input className="inp" aria-label="Value" placeholder="value" value={d.val} onChange={(e) => setDraft({ ...draft, [i]: { ...d, val: e.target.value } })} />
        <Button size="sm" onClick={() => upd(i, `data:${d.prop} ${d.op} ${/^-?\d+(\.\d+)?$/.test(d.val) ? d.val : `"${d.val.replace(/"/g, '')}"`}`)}>Build</Button></div></div>; })}
    <Button size="sm" onClick={() => set((x) => { x.props.variants.push({ when: 'data:name == "x"', blocks: [] }); })}>+ Add variant</Button>
  </div>;
}

// ---------- document settings ----------
export function DocProps({ d, set, openBrand }: { d: any; set: (fn: (d: any) => void, key?: string) => void; openBrand: () => void }) {
  const s = d.settings ?? {}; const up = (k: string, v: any) => set((x) => { const st = (x.settings ??= {}); if (v === '' || v === undefined) delete st[k]; else st[k] = v; }, 'doc.' + k);
  return <div className="col"><div className="row"><h3 className="grow">Design settings</h3><Button size="sm" onClick={openBrand}>Brand kit</Button></div><div className="muted sm">Global defaults for the whole email. Select a block to style it.</div>
    <Sec title="Page" open><Num label="Content width" unit="px" min={320} max={900} value={s.width ?? 600} onChange={(v) => up('width', v)} />
      <ColorField label="Page background" value={s.bg} onChange={(v) => up('bg', v)} /><ImgField label="Page background image" value={s.bgImage} onChange={(v) => up('bgImage', v)} />
      <ColorField label="Content background" value={s.contentBg} onChange={(v) => up('contentBg', v)} /><div className="grid2"><Num label="Content radius" unit="px" value={s.contentRadius} onChange={(v) => up('contentRadius', v)} /><Input label="Content border" placeholder="1px solid #ddd" value={s.contentBorder ?? ''} onChange={(v: string) => up('contentBorder', v)} /></div>
      <Input label="Outer padding (CSS)" placeholder="24px 8px" value={s.outerPadding ?? ''} onChange={(v: string) => up('outerPadding', v)} /><Input label="Preheader" hint="Preview text shown in inbox lists" value={s.preheader ?? ''} onChange={(v: string) => up('preheader', v)} /></Sec>
    <Sec title="Fonts & text"><FontSel label="Body font" value={s.font} onChange={(v) => up('font', v)} /><FontSel label="Heading font" value={s.headingFont} onChange={(v) => up('headingFont', v)} />
      <div className="grid2"><Num label="Body size" unit="px" value={s.fontSize} onChange={(v) => up('fontSize', v)} /><Input label="Line height" placeholder="1.6" value={s.lineHeight ?? ''} onChange={(v: string) => up('lineHeight', v)} /></div>
      <ColorField label="Text colour" value={s.textColor} onChange={(v) => up('textColor', v)} /><ColorField label="Heading colour" value={s.headingColor} onChange={(v) => up('headingColor', v)} />
      <ColorField label="Link colour" value={s.linkColor} onChange={(v) => up('linkColor', v)} /><Check label="Underline links" checked={s.linkUnderline !== false} onChange={(v: boolean) => up('linkUnderline', v ? '' : false)} /></Sec>
    <Sec title="Button defaults"><ColorField label="Button colour" value={s.buttonBg} onChange={(v) => up('buttonBg', v)} /><ColorField label="Button text colour" value={s.buttonColor} onChange={(v) => up('buttonColor', v)} />
      <div className="grid2"><Num label="Radius" unit="px" value={s.buttonRadius} onChange={(v) => up('buttonRadius', v)} /><Num label="Font size" unit="px" value={s.buttonFontSize} onChange={(v) => up('buttonFontSize', v)} /></div></Sec>
    <Sec title="Dark mode"><Check label="Adapt to dark mode in supporting clients" checked={s.darkMode} onChange={(v: boolean) => up('darkMode', v ? true : '')} />
      {s.darkMode && <><ColorField label="Dark page background" value={s.darkBg} onChange={(v) => up('darkBg', v)} /><ColorField label="Dark content background" value={s.darkContentBg} onChange={(v) => up('darkContentBg', v)} /><ColorField label="Dark text colour" value={s.darkText} onChange={(v) => up('darkText', v)} /></>}
      <div className="muted sm">Use the moon button in the toolbar to preview.</div></Sec>
  </div>;
}
