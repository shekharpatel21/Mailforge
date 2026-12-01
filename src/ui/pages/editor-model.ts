// Pure helpers over the design JSON (blocks tree, slots, defaults, presets, sections, HTML import).
import type { Block } from '../api';
export const uid = () => Math.random().toString(36).slice(2, 9);
export const clone = <T,>(v: T): T => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

export const GROUPS = ['Basic', 'Layout', 'Content', 'Commerce', 'Engagement', 'Advanced'] as const;
export const BLOCKS: { type: string; label: string; icon: string; group: string }[] = [
  { type: 'heading', label: 'Heading', icon: 'H', group: 'Basic' }, { type: 'text', label: 'Rich text', icon: '¶', group: 'Basic' },
  { type: 'image', label: 'Image', icon: '▣', group: 'Basic' }, { type: 'button', label: 'Button', icon: '▭', group: 'Basic' },
  { type: 'buttongroup', label: 'Button group', icon: '▭▭', group: 'Basic' }, { type: 'divider', label: 'Divider', icon: '―', group: 'Basic' },
  { type: 'spacer', label: 'Spacer', icon: '↕', group: 'Basic' }, { type: 'header', label: 'Header', icon: '▀', group: 'Basic' },
  { type: 'columns', label: 'Columns', icon: '▥', group: 'Layout' }, { type: 'hero', label: 'Hero', icon: '◩', group: 'Layout' },
  { type: 'gallery', label: 'Image grid', icon: '▦', group: 'Layout' }, { type: 'menu', label: 'Nav menu', icon: '≡', group: 'Layout' },
  { type: 'footer', label: 'Footer', icon: '▁', group: 'Layout' },
  { type: 'iconlist', label: 'Icon list', icon: '✔', group: 'Content' }, { type: 'quote', label: 'Testimonial', icon: '❝', group: 'Content' },
  { type: 'table', label: 'Table', icon: '▤', group: 'Content' }, { type: 'faq', label: 'FAQ list', icon: '?', group: 'Content' },
  { type: 'video', label: 'Video', icon: '▶', group: 'Content' },
  { type: 'products', label: 'Product grid', icon: '◈', group: 'Commerce' }, { type: 'product', label: 'Product', icon: '◇', group: 'Commerce' },
  { type: 'pricing', label: 'Pricing', icon: '$', group: 'Commerce' }, { type: 'coupon', label: 'Coupon', icon: '%', group: 'Commerce' },
  { type: 'countdown', label: 'Countdown', icon: '⏱', group: 'Engagement' }, { type: 'social', label: 'Social', icon: '☺', group: 'Engagement' },
  { type: 'dynamic', label: 'Dynamic', icon: '⑂', group: 'Advanced' }, { type: 'html', label: 'HTML', icon: '</>', group: 'Advanced' },
];

const ph = (alt: string, c: string) => ({ src: '', alt, placeholder: c });
export function newBlock(type: string): Block {
  const id = 'b_' + uid();
  const P: Record<string, any> = {
    header: { logo: '', text: 'Your brand', subtext: '', align: 'center', bg: '#ffffff', padding: '20px' },
    text: { html: '<p>Write something great. Use {{var:name:"friend"}} to personalise.</p>', padding: '10px 24px', align: 'left' },
    heading: { text: 'Your headline', level: 2, align: 'left', padding: '12px 24px' },
    image: { src: '', alt: '', href: '', width: '100%', align: 'center', padding: '0' },
    button: { text: 'Click me', href: 'https://example.com', bg: '#e8590c', color: '#ffffff', radius: 6, align: 'center', padding: '14px 24px' },
    buttongroup: { items: [{ text: 'Primary action', href: 'https://example.com', bg: '#e8590c', color: '#ffffff' }, { text: 'Secondary', href: 'https://example.com', bg: '#111827', color: '#ffffff' }], gap: 12, align: 'center', radius: 6, padding: '14px 24px' },
    divider: { color: '#dddddd', thickness: 1, style: 'solid', lineWidth: '100%', padding: '10px 24px' },
    spacer: { height: 24 },
    columns: { cols: 2, ratio: [50, 50], padding: '0' },
    hero: { bg: '#1f2937', title: 'Big bold headline', subtitle: 'A supporting line that explains your offer.', buttonText: 'Get started', href: 'https://example.com', color: '#ffffff', align: 'center', minHeight: 280, bgImage: '', overlay: '', buttonBg: '#e8590c', buttonColor: '#ffffff' },
    gallery: { cols: 3, gap: 8, ratio: 0.75, items: [{ ...ph('Photo 1', '#94a3b8') }, { ...ph('Photo 2', '#a8b5c4') }, { ...ph('Photo 3', '#7c8da1') }], padding: '12px 18px' },
    products: { cols: 2, gap: 12, ratio: 1, buttonText: 'Shop', items: [{ title: 'Product one', price: '$29', href: 'https://example.com/1', placeholder: '#cbd5e1' }, { title: 'Product two', price: '$39', href: 'https://example.com/2', placeholder: '#e2e8f0' }], padding: '12px 18px' },
    social: { items: [{ network: 'twitter', url: 'https://twitter.com/' }, { network: 'facebook', url: 'https://facebook.com/' }], align: 'center', padding: '10px', size: 36 },
    menu: { items: [{ text: 'Home', href: 'https://example.com' }, { text: 'Shop', href: 'https://example.com/shop' }, { text: 'Blog', href: 'https://example.com/blog' }], align: 'center', padding: '10px' },
    footer: { text: 'You received this email because you subscribed.', company: 'Your Company', address: '123 Main Street, City, Country', align: 'center', padding: '20px' },
    html: { raw: '<div style="padding:16px">Custom HTML</div>' },
    video: { thumbnail: '', href: 'https://example.com/video', align: 'center', padding: '10px 24px', label: 'Watch the video' },
    product: { image: '', title: 'Product name', price: '$19.00', href: 'https://example.com/product', padding: '14px 24px' },
    iconlist: { items: [{ icon: '✓', title: 'First benefit', text: 'Explain it in one short sentence.' }, { icon: '✓', title: 'Second benefit', text: 'Explain it in one short sentence.' }, { icon: '✓', title: 'Third benefit', text: 'Explain it in one short sentence.' }], iconBg: '#e8590c', iconColor: '#ffffff', iconSize: 36, padding: '12px 24px' },
    quote: { text: 'This product changed how our team works. Highly recommended.', author: 'Jane Doe', role: 'CEO, Example Inc.', quoteStyle: 'bar', accent: '#e8590c', stars: 0, padding: '16px 24px' },
    pricing: { accent: '#e8590c', items: [{ name: 'Basic', price: '$9', period: 'per month', features: 'Feature one\nFeature two', buttonText: 'Choose', href: 'https://example.com' }, { name: 'Pro', price: '$29', period: 'per month', badge: 'Popular', highlight: true, features: 'Everything in Basic\nFeature three\nFeature four', buttonText: 'Choose', href: 'https://example.com' }], padding: '12px 18px' },
    countdown: { label: 'Offer ends soon', units: [{ value: '02', label: 'Days' }, { value: '14', label: 'Hours' }, { value: '36', label: 'Minutes' }, { value: '09', label: 'Seconds' }], boxBg: '#111827', boxColor: '#ffffff', endText: '', padding: '16px 24px' },
    coupon: { headline: 'Your discount', code: 'SAVE20', text: 'Use this code at checkout.', expires: 'Expires soon', accent: '#e8590c', buttonText: 'Redeem now', href: 'https://example.com', padding: '16px 24px' },
    table: { header: true, striped: false, rows: [['Item', 'Detail'], ['Row one', 'Value'], ['Row two', 'Value']], padding: '12px 24px' },
    faq: { items: [{ q: 'A common question?', a: 'A clear, short answer.' }, { q: 'Another question?', a: 'Another helpful answer.' }], padding: '12px 24px' },
    dynamic: { variants: [{ when: 'var:plan == "pro"', blocks: [] }], fallback: [] },
    form: { formId: '' },
  };
  const b: Block = { id, type, props: clone(P[type] ?? {}) };
  if (type === 'columns') b.children = [[], []];
  return b;
}
const mk = (type: string, props: any = {}, children?: Block[][]): Block => { const b = newBlock(type); b.props = { ...b.props, ...props }; if (children) b.children = children; return b; };

/** Row presets: columns blocks with arbitrary width ratios */
export const ROW_PRESETS: { key: string; label: string; ratio: number[] }[] = [
  { key: '1', label: '1 column', ratio: [100] }, { key: '2', label: '2 columns', ratio: [50, 50] }, { key: '3', label: '3 columns', ratio: [33, 34, 33] }, { key: '4', label: '4 columns', ratio: [25, 25, 25, 25] },
  { key: '30-70', label: '30 / 70', ratio: [30, 70] }, { key: '70-30', label: '70 / 30', ratio: [70, 30] }, { key: '25-75', label: '25 / 75', ratio: [25, 75] }, { key: '75-25', label: '75 / 25', ratio: [75, 25] },
  { key: '25-50-25', label: '25 / 50 / 25', ratio: [25, 50, 25] }, { key: '20-60-20', label: '20 / 60 / 20', ratio: [20, 60, 20] }, { key: '40-30-30', label: '40 / 30 / 30', ratio: [40, 30, 30] }, { key: '6', label: '6 columns', ratio: [17, 17, 17, 17, 16, 16] },
];
export function rowBlock(ratio: number[]): Block { const b = mk('columns', { cols: ratio.length, ratio: [...ratio], padding: '0' }); b.children = ratio.map(() => []); return b; }

/** Section templates: several blocks inserted at once */
export const SECTIONS: { key: string; label: string; desc: string; make: () => Block[] }[] = [
  { key: 'hero-cta', label: 'Hero + CTA', desc: 'Big headline, supporting text and a button', make: () => [mk('hero', { title: 'Launch something great', subtitle: 'One clear sentence about why it matters.', buttonText: 'Get started' }), mk('text', { html: '<p style="text-align:center">Add a short paragraph that backs up the headline and builds trust.</p>', padding: '24px 40px 8px' }), mk('button', { text: 'Learn more', padding: '8px 24px 28px' })] },
  { key: 'feature-trio', label: 'Feature trio', desc: 'Three columns with icon, heading and text', make: () => { const col = (h: string) => [mk('heading', { text: h, level: 3, align: 'center', padding: '16px 8px 4px' }), mk('text', { html: '<p style="text-align:center;font-size:14px">One or two lines that explain this feature.</p>', padding: '0 8px 16px' })]; const r = rowBlock([33, 34, 33]); r.children = [col('Fast'), col('Simple'), col('Secure')]; return [r]; } },
  { key: 'header-nav', label: 'Header + nav', desc: 'Brand title with a navigation bar', make: () => [mk('header', { text: 'Your brand', padding: '28px 24px 8px' }), mk('menu', { padding: '4px 24px 16px' })] },
  { key: 'testimonial', label: 'Testimonial', desc: 'Quote card with five stars', make: () => [mk('quote', { quoteStyle: 'card', stars: 5, padding: '20px 28px' })] },
  { key: 'pricing', label: 'Pricing', desc: 'Heading and two plan cards', make: () => [mk('heading', { text: 'Simple pricing', level: 2, align: 'center', padding: '28px 24px 4px' }), mk('pricing')] },
  { key: 'product-showcase', label: 'Product showcase', desc: 'Heading, product grid and button', make: () => [mk('heading', { text: 'Featured products', level: 2, align: 'center', padding: '28px 24px 0' }), mk('products'), mk('button', { text: 'Shop all', padding: '4px 24px 28px' })] },
  { key: 'faq-section', label: 'FAQ', desc: 'Heading and question list', make: () => [mk('heading', { text: 'Frequently asked questions', level: 3, align: 'left', padding: '24px 24px 0' }), mk('faq')] },
  { key: 'offer', label: 'Offer + countdown', desc: 'Coupon with a countdown row', make: () => [mk('countdown'), mk('coupon')] },
  { key: 'two-col-story', label: 'Image + story', desc: 'Image left, text right (30/70)', make: () => { const r = rowBlock([40, 60]); r.props.valign = 'middle'; r.children = [[mk('image', { placeholder: '#cbd5e1', alt: 'Story image', padding: '12px' })], [mk('heading', { text: 'The story', level: 3, padding: '12px 12px 0' }), mk('text', { html: '<p style="font-size:14px">Tell the story behind your product in a few warm sentences.</p>', padding: '4px 12px 12px' })]]; return [r]; } },
  { key: 'footer', label: 'Footer', desc: 'Divider, social links and address footer', make: () => [mk('divider'), mk('social'), mk('footer', { bg: '#f9fafb', viewInBrowser: true })] },
];

/** All child slots of a block: [slotKey, array] */
export function childSlots(b: Block): [string, Block[]][] {
  const out: [string, Block[]][] = [];
  if (b.type === 'columns') (b.children ?? []).forEach((arr, i) => out.push([`${b.id}|c|${i}`, arr]));
  if (b.type === 'dynamic') {
    (b.props.variants ?? []).forEach((v: any, i: number) => out.push([`${b.id}|v|${i}`, (v.blocks ??= [])]));
    out.push([`${b.id}|f`, (b.props.fallback ??= [])]);
  }
  return out;
}
export function findBlock(blocks: Block[], id: string): { block: Block; arr: Block[]; index: number; parent?: Block } | null {
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].id === id) return { block: blocks[i], arr: blocks, index: i };
    for (const [, arr] of childSlots(blocks[i])) { const r = findBlock(arr, id); if (r) return { ...r, parent: r.parent ?? blocks[i] }; }
  }
  return null;
}
export function contains(b: Block, id: string): boolean {
  if (b.id === id) return true;
  return childSlots(b).some(([, arr]) => arr.some((x) => contains(x, id)));
}
export function walk(blocks: Block[], fn: (b: Block, parents: Block[]) => void, parents: Block[] = []) {
  for (const b of blocks) { fn(b, parents); for (const [, arr] of childSlots(b)) walk(arr, fn, [...parents, b]); }
}
export function getArr(d: any, slot: string): Block[] | null {
  if (slot === 'root') return d.blocks;
  const [id, kind, i] = slot.split('|');
  const f = findBlock(d.blocks, id); if (!f) return null;
  const b = f.block;
  if (kind === 'c') { b.children ??= []; return (b.children[Number(i)] ??= []); }
  if (kind === 'v') return ((b.props.variants ??= [])[Number(i)].blocks ??= []);
  return (b.props.fallback ??= []);
}
export const slotOwner = (slot: string) => (slot === 'root' ? null : slot.split('|')[0]);
export function reid(b: Block): Block { b.id = 'b_' + uid(); childSlots(b).forEach(([, a]) => a.forEach(reid)); return b; }
const depthOf = (d: any, slot: string): number => { let n = 0; let cur = slot; while (cur !== 'root' && n < 20) { n++; cur = findOwnerSlot(d, cur.split('|')[0]) ?? 'root'; } return n; };
function findOwnerSlot(d: any, id: string): string | null {
  let res: string | null = null;
  const go = (arr: Block[], slot: string) => { for (const b of arr) { if (b.id === id) { res = slot; return; } for (const [s, a] of childSlots(b)) go(a, s); } };
  go(d.blocks, 'root'); return res;
}

/** Saved reusable blocks and sections are looked up from these caches by drop payloads */
export const SAVED_CACHE = new Map<string, Block>();

/** returns new design or null when the move is invalid */
export function applyDrop(design: any, slot: string, index: number, payload: string): { design: any; id: string } | null {
  const d = clone(design);
  let blks: Block[];
  if (payload.startsWith('new:')) { const bk = newBlock(payload.slice(4)); blks = [bk]; }
  else if (payload.startsWith('row:')) { const r = ROW_PRESETS.find((x) => x.key === payload.slice(4)); if (!r) return null; blks = [rowBlock(r.ratio)]; }
  else if (payload.startsWith('section:')) { const s = SECTIONS.find((x) => x.key === payload.slice(8)); if (!s) return null; blks = s.make(); }
  else if (payload.startsWith('saved:')) { const s = SAVED_CACHE.get(payload.slice(6)); if (!s) return null; blks = [reid(clone(s))]; }
  else if (payload.startsWith('paste:')) { try { blks = (JSON.parse(payload.slice(6)) as Block[]).map((x) => reid(clone(x))); } catch { return null; } }
  else if (payload.startsWith('move:')) {
    const id = payload.slice(5);
    const src = findBlock(d.blocks, id); if (!src) return null;
    if (src.block.props?.locked) return null;
    const owner = slotOwner(slot);
    if (owner && contains(src.block, owner)) return null; // cannot drop into itself
    src.arr.splice(src.index, 1);
    const target = getArr(d, slot); if (!target) return null;
    if (target === src.arr && src.index < index) index--;
    target.splice(Math.min(index, target.length), 0, src.block);
    return { design: d, id };
  } else return null;
  const arr = getArr(d, slot); if (!arr) return null;
  if (depthOf(d, slot) > 4) return null; // deep nesting is capped
  arr.splice(Math.min(index, arr.length), 0, ...blks);
  return { design: d, id: blks[0].id };
}

export function resizeColumns(b: Block, cols: number) {
  b.children ??= [];
  while (b.children.length < cols) b.children.push([]);
  while (b.children.length > cols) { const extra = b.children.pop()!; b.children[b.children.length - 1].push(...extra); }
  b.props.cols = cols;
  b.props.ratio = Array(cols).fill(Math.round(100 / cols));
}

export function safeHtml(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(`<div>${html ?? ''}</div>`, 'text/html');
    doc.querySelectorAll('script,iframe,object,embed,style,link,meta,form,base').forEach((n) => n.remove());
    doc.querySelectorAll('*').forEach((el) => {
      for (const a of Array.from(el.attributes)) {
        if (/^on/i.test(a.name) || (/^(href|src|xlink:href|action|background)$/i.test(a.name) && /^\s*(javascript|data:text|vbscript)/i.test(a.value))) el.removeAttribute(a.name);
      }
    });
    return doc.body.innerHTML;
  } catch { return ''; }
}

// ---------- HTML import ----------
const BLOCKISH = new Set(['DIV', 'TABLE', 'TBODY', 'THEAD', 'TR', 'TD', 'TH', 'CENTER', 'SECTION', 'HEADER', 'FOOTER', 'MAIN', 'ARTICLE', 'BODY', 'FONT', 'SPAN']);
/** Parse pasted email HTML into a design. mode 'single' keeps it as one html block, 'blocks' tries to split it. */
export function importHtml(html: string, mode: 'single' | 'blocks'): { design: any; title: string } {
  const settings: any = { width: 600, bg: '#f4f4f7', contentBg: '#ffffff', font: 'Arial,Helvetica,sans-serif', textColor: '#222222', linkColor: '#2563eb', preheader: '' };
  let title = '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  title = doc.title || '';
  const bg = doc.body?.getAttribute('bgcolor') || (doc.body as HTMLElement)?.style?.backgroundColor;
  if (bg && /^#[0-9a-f]{3,8}$/i.test(bg)) settings.bg = bg;
  if (mode === 'single') {
    const inner = doc.body?.innerHTML?.trim() || html;
    return { title, design: { version: 1, settings, blocks: [{ id: 'b_' + uid(), type: 'html', props: { raw: inner } }] } };
  }
  const blocks: Block[] = [];
  const push = (type: string, props: any) => blocks.push({ id: 'b_' + uid(), type, props });
  const visit = (el: Element) => {
    const tag = el.tagName;
    if (/^(SCRIPT|STYLE|HEAD|META|LINK|TITLE)$/.test(tag)) return;
    if (/^H[1-6]$/.test(tag)) { push('heading', { text: (el.textContent || '').trim(), level: Number(tag[1]), align: (el as HTMLElement).style?.textAlign || el.getAttribute('align') || 'left' }); return; }
    if (/^(P|UL|OL|BLOCKQUOTE)$/.test(tag)) { if ((el.textContent || '').trim()) push('text', { html: el.outerHTML }); return; }
    if (tag === 'IMG') { push('image', { src: el.getAttribute('src') || '', alt: el.getAttribute('alt') || '', width: el.getAttribute('width') || '100%', padding: '0' }); return; }
    if (tag === 'HR') { push('divider', {}); return; }
    if (tag === 'A') {
      const st = (el as HTMLElement).style; const onlyImg = el.children.length === 1 && el.firstElementChild?.tagName === 'IMG' && !(el.textContent || '').trim();
      if (onlyImg) { const im = el.firstElementChild!; push('image', { src: im.getAttribute('src') || '', alt: im.getAttribute('alt') || '', href: el.getAttribute('href') || '', padding: '0' }); return; }
      if (st.backgroundColor || st.padding || /btn|button/i.test(el.className)) { push('button', { text: (el.textContent || '').trim(), href: el.getAttribute('href') || '#', bg: st.backgroundColor || '#e8590c', color: st.color || '#ffffff', align: 'center' }); return; }
      push('text', { html: `<p>${el.outerHTML}</p>` }); return;
    }
    const kids = Array.from(el.children);
    const hasStructure = kids.some((k) => /^(H[1-6]|P|UL|OL|IMG|HR|TABLE|DIV|A|TR|TD|TBODY|CENTER|SECTION|FONT)$/.test(k.tagName) || BLOCKISH.has(k.tagName));
    if (BLOCKISH.has(tag) && hasStructure) { kids.forEach(visit); return; }
    const t = (el.textContent || '').trim();
    if (!t && !el.querySelector('img')) return;
    if (tag === 'TABLE' || el.querySelector('table')) { push('html', { raw: el.outerHTML }); return; }
    push('text', { html: `<p>${el.innerHTML}</p>` });
  };
  Array.from(doc.body?.children ?? []).forEach(visit);
  if (!blocks.length) push('html', { raw: doc.body?.innerHTML || html });
  return { title, design: { version: 1, settings, blocks } };
}

/** where a block lives: slot key + index within it */
export function locate(d: any, id: string): { slot: string; index: number } | null {
  let r: { slot: string; index: number } | null = null;
  const go = (arr: Block[], slot: string) => { arr.forEach((b, i) => { if (b.id === id) r = { slot, index: i }; else childSlots(b).forEach(([s, a]) => go(a, s)); }); };
  go(d.blocks ?? [], 'root');
  return r;
}
