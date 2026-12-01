// Design JSON -> responsive, table-based, inline-styled email HTML (MJML-like) + plain text.
// Dependency-free on purpose: the editor UI imports this file to render the canvas and checks locally.
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export interface RenderOpts { kind?: 'email' | 'page'; baseUrl?: string; subject?: string; preheader?: string; dark?: boolean }
const TAG_RE = /(\{\{[\s\S]*?\}\}|\[\[(?:data|var):[\s\S]*?\]\]|\{%[\s\S]*?%\})/g;

/** escape for attribute/text while preserving template tags */
export function escT(s: unknown): string {
  return String(s ?? '').split(TAG_RE).map((p, i) => (i % 2 ? p : esc(p))).join('');
}
const safeExpr = (s: string) => String(s ?? '').replace(/%\}|\{%/g, '').trim();
const px = (v: any, d: number): number => { const n = parseFloat(String(v)); return isNaN(n) ? d : n; };
const has = (v: any) => v !== undefined && v !== null && v !== '';
function pad(v: any, d: string): string {
  if (v === undefined || v === null || v === '') return d;
  if (typeof v === 'number') return `${v}px`;
  return String(v).trim().split(/\s+/).map((x) => (/^-?\d+(\.\d+)?$/.test(x) ? `${x}px` : x.replace(/[;"<>]/g, ''))).join(' ');
}
/** CSS-shorthand style value ("8", "8 4", "1 2 3 4") -> [top,right,bottom,left] numbers */
export function sides(v: any, d = '0'): [number, number, number, number] {
  const parts = String(has(v) ? v : d).trim().split(/\s+/).map((x) => px(x, 0));
  const [a, b, c, e] = parts;
  if (parts.length === 1) return [a, a, a, a];
  if (parts.length === 2) return [a, b, a, b];
  if (parts.length === 3) return [a, b, c, b];
  return [a, b, c, e ?? 0];
}
const sideCss = (a: number[]) => a.map((n) => `${n}px`).join(' ');
const sty = (o: Record<string, any>) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}:${String(v).replace(/[";<>]/g, '')}`).join(';');
const color = (v: any, d: string) => (typeof v === 'string' && /^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([\d\s,.%]+\)|hsla?\([\d\s,.%]+\))$/i.test(v.trim()) ? v.trim() : d);
const fam = (v: any) => String(v ?? '').replace(/"/g, "'").replace(/[^\w\s,'\-.]/g, '').trim();
const url = (v: any) => {
  const s = String(v ?? '').trim();
  if (!s) return '#';
  if (/^\s*(javascript|data|vbscript):/i.test(s) && !/^data:image\//i.test(s)) return '#';
  return escT(s);
};
const alignOf = (v: any, d = 'left') => (['left', 'center', 'right'].includes(v) ? v : d);
const valignOf = (v: any, d = 'top') => (['top', 'middle', 'bottom'].includes(v) ? v : d);
const lh = (v: any, d?: string) => { if (!has(v)) return d; const s = String(v).trim(); return /^\d+(\.\d+)?$/.test(s) && Number(s) > 4 ? `${s}px` : s; };
const ls = (v: any) => (has(v) ? (/^-?\d+(\.\d+)?$/.test(String(v).trim()) ? `${v}px` : String(v)) : undefined);
let uid = 0;

export interface Settings {
  width?: number; bg?: string; contentBg?: string; font?: string; textColor?: string; linkColor?: string; preheader?: string;
  fontSize?: number; lineHeight?: string | number; headingFont?: string; headingColor?: string;
  bgImage?: string; bgImageSize?: string; contentRadius?: number; contentBorder?: string; outerPadding?: string;
  buttonBg?: string; buttonColor?: string; buttonRadius?: number; buttonFontSize?: number; buttonFontWeight?: string;
  linkUnderline?: boolean; darkMode?: boolean; darkBg?: string; darkContentBg?: string; darkText?: string; lang?: string;
}
interface Ctx { s: Required<Pick<Settings, 'width' | 'bg' | 'contentBg' | 'font' | 'textColor' | 'linkColor' | 'preheader'>> & Settings; o: RenderOpts; w: number }
export interface Block { id?: string; type: string; props?: any; children?: any }
export interface Design { version?: number; settings?: Settings; blocks?: Block[] }

const DEF = { width: 600, bg: '#f4f4f7', contentBg: '#ffffff', font: 'Arial,Helvetica,sans-serif', textColor: '#222222', linkColor: '#2563eb', preheader: '' };
const defaultPad: Record<string, string> = { header: '24px 24px 8px', text: '12px 24px', richtext: '12px 24px', heading: '12px 24px', image: '0', button: '12px 24px', buttongroup: '12px 24px', divider: '12px 24px', spacer: '0', columns: '8px 12px', social: '12px 24px', menu: '12px 24px', footer: '24px', html: '0', video: '12px 24px', product: '12px 24px', form: '16px 24px', dynamic: '0', hero: '0', gallery: '12px 18px', iconlist: '12px 24px', quote: '16px 24px', pricing: '12px 18px', products: '12px 18px', countdown: '16px 24px', coupon: '16px 24px', table: '12px 24px', faq: '12px 24px' };

export function normSettings(raw: any): Ctx['s'] {
  const s: any = { ...DEF, ...(raw && typeof raw === 'object' ? raw : {}) };
  s.width = Math.min(900, Math.max(320, Number(s.width) || 600));
  s.bg = color(s.bg, DEF.bg); s.contentBg = color(s.contentBg, DEF.contentBg);
  s.textColor = color(s.textColor, DEF.textColor); s.linkColor = color(s.linkColor, DEF.linkColor);
  s.font = fam(s.font) || DEF.font;
  return s;
}
const bodySize = (cx: Ctx) => px(cx.s.fontSize, 16);

/** typography style for a block: block props override global defaults override per-type defaults */
function ty(cx: Ctx, p: any, d: { size?: number; weight?: string; lh?: string; color?: string; heading?: boolean; extra?: Record<string, any> } = {}): string {
  return sty({
    'font-family': fam(p.fontFamily) || (d.heading && cx.s.headingFont ? fam(cx.s.headingFont) : '') || cx.s.font,
    'font-size': `${has(p.fontSize) ? px(p.fontSize, d.size ?? 16) : d.size ?? bodySize(cx)}px`,
    'font-weight': has(p.fontWeight) ? p.fontWeight : d.weight,
    'font-style': p.fontStyle === 'italic' ? 'italic' : undefined,
    'line-height': lh(p.lineHeight, d.lh ?? lh(cx.s.lineHeight, '1.6')),
    'letter-spacing': ls(p.letterSpacing),
    'text-transform': ['uppercase', 'lowercase', 'capitalize'].includes(p.textTransform) ? p.textTransform : undefined,
    'text-decoration': ['underline', 'line-through'].includes(p.textDecoration) ? p.textDecoration : undefined,
    color: color(p.color, d.color ?? (d.heading && cx.s.headingColor ? color(cx.s.headingColor, cx.s.textColor) : cx.s.textColor)),
    ...(d.extra ?? {}),
  });
}
const dcls = (p: any) => (has(p.color) ? '' : ' class="mf-dt"');
const font = (cx: Ctx, extra: Record<string, any> = {}) => sty({ 'font-family': cx.s.font, color: cx.s.textColor, ...extra });

/** inject inline styles on <a>, headings, lists so rich text survives clients that drop head CSS */
function inlineRich(html: any, p: any, cx: Ctx): string {
  let h = String(html ?? '');
  const lc = color(p.linkColor, cx.s.linkColor);
  const dec = ['none', 'underline'].includes(p.linkDecoration) ? p.linkDecoration : (cx.s.linkUnderline === false ? 'none' : 'underline');
  const lw = has(p.linkWeight) ? `;font-weight:${String(p.linkWeight).replace(/[^\w]/g, '')}` : '';
  h = h.replace(/<a\b([^>]*)>/gi, (m, attrs) => /style\s*=/i.test(attrs) ? m : `<a${attrs} style="color:${lc};text-decoration:${dec}${lw}">`);
  const sz: Record<string, number> = { h1: 32, h2: 26, h3: 22, h4: 18, h5: 16, h6: 14 };
  const hf = cx.s.headingFont ? `;font-family:${fam(cx.s.headingFont)}` : '';
  h = h.replace(/<(h[1-6])(\s[^>]*)?>/gi, (m, t, attrs = '') => /style\s*=/i.test(attrs) ? m : `<${t}${attrs} style="margin:0 0 .5em;font-size:${sz[t.toLowerCase()]}px;line-height:1.25${hf}">`);
  h = h.replace(/<(ul|ol)(\s[^>]*)?>/gi, (m, t, attrs = '') => /style\s*=/i.test(attrs) ? m : `<${t}${attrs} style="margin:0 0 1em;padding-left:24px">`);
  h = h.replace(/<blockquote(\s[^>]*)?>/gi, (m, attrs = '') => /style\s*=/i.test(attrs) ? m : `<blockquote${attrs} style="margin:0 0 1em;padding:4px 0 4px 14px;border-left:3px solid #d1d5db">`);
  return h;
}

// ---------- block box (padding / margin / border / background / visibility) ----------
function borderCss(p: any): string {
  if (!has(p.borderWidth)) return '';
  const ws = sides(p.borderWidth);
  if (!ws.some((n) => n > 0)) return '';
  const style = ['solid', 'dashed', 'dotted', 'double'].includes(p.borderStyle) ? p.borderStyle : 'solid';
  const raw = String(has(p.borderColor) ? p.borderColor : '#dddddd').trim();
  const cl = /^(rgb|hsl)/i.test(raw) ? [raw] : raw.split(/\s+/);
  const cs = cl.length === 1 ? [cl[0], cl[0], cl[0], cl[0]] : cl.length === 2 ? [cl[0], cl[1], cl[0], cl[1]] : cl.length === 3 ? [cl[0], cl[1], cl[2], cl[1]] : cl;
  return ['top', 'right', 'bottom', 'left'].map((n, i) => (ws[i] > 0 ? `border-${n}:${ws[i]}px ${style} ${color(cs[i], '#dddddd')}` : '')).filter(Boolean).join(';');
}
const radiusCss = (v: any) => (has(v) && sides(v).some((n) => n > 0) ? `border-radius:${sideCss(sides(v))}` : '');
const bgImgCss = (p: any) => {
  if (!has(p.bgImage)) return '';
  let u = String(p.bgImage).trim().replace(/['"()\\<>\s]/g, (c) => (c === ' ' ? '%20' : ''));
  if (!/^data:image\//i.test(u)) u = u.replace(/;/g, '%3B');
  if (/^\s*(javascript|vbscript|data:(?!image\/))/i.test(u)) return '';
  const size = ['cover', 'contain', '100% 100%', 'auto'].includes(p.bgSize) ? p.bgSize : 'cover';
  const pos = ['center', 'top', 'bottom', 'left', 'right', 'center top', 'center bottom'].includes(p.bgPosition) ? p.bgPosition : 'center';
  const rep = ['no-repeat', 'repeat', 'repeat-x', 'repeat-y'].includes(p.bgRepeat) ? p.bgRepeat : 'no-repeat';
  return `background-image:url('${u}');background-size:${size};background-position:${pos};background-repeat:${rep}`;
};

/** width of the content area inside the block box */
function innerWidth(b: Block, cx: Ctx, outer = cx.w): number {
  const p = b.props ?? {};
  const [, pr, , pl] = sides(pad(p.padding, defaultPad[b.type] ?? '12px 24px'));
  const [, mr, , ml] = sides(has(p.margin) ? pad(p.margin, '0') : '0');
  const bw = has(p.borderWidth) ? sides(p.borderWidth) : [0, 0, 0, 0];
  let w = outer - ml - mr;
  if (has(p.blockWidth)) { const s = String(p.blockWidth); w = s.includes('%') ? Math.floor(w * px(s, 100) / 100) : Math.min(w, px(s, w)); }
  if (has(p.maxWidth)) w = Math.min(w, px(p.maxWidth, w));
  return Math.max(60, Math.floor(w - pr - pl - bw[1] - bw[3]));
}

function wrapRow(b: Block, inner: string, cx: Ctx, w = innerWidth(b, cx)): string {
  const p = b.props ?? {};
  const rowBg = color(b.type === 'button' ? p.rowBg : (p.rowBg ?? p.bg), '');
  const cls = [p.hideOnMobile ? 'mf-hide' : '', p.hideOnDesktop ? 'mf-mob' : ''].filter(Boolean).join(' ');
  const clsA = cls ? ` class="${cls}"` : '';
  const img = bgImgCss(p);
  const hasMargin = has(p.margin) && sides(p.margin).some((n) => n !== 0);
  const hasW = has(p.blockWidth) || has(p.maxWidth);
  const rad = radiusCss(p.borderRadius);
  const boxStyle = sty({ padding: pad(p.padding, defaultPad[b.type] ?? '12px 24px'), 'background-color': rowBg, 'text-align': p.align && b.type !== 'button' ? alignOf(p.align) : undefined }) + (img ? ';' + img : '') + (borderCss(p) ? ';' + borderCss(p) : '') + (rad ? ';' + rad : '') + (b.type === 'columns' ? ';font-size:0' : '');
  let content = inner;
  const bgUrl = img ? String(p.bgImage).trim() : '';
  if (bgUrl && !/^data:/i.test(bgUrl)) {
    content = `<!--[if gte mso 9]><v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" style="width:${cx.w}px"><v:fill type="frame" src="${url(bgUrl)}" color="${rowBg || '#ffffff'}"/><v:textbox style="mso-fit-shape-to-text:true" inset="0,0,0,0"><![endif]-->${inner}<!--[if gte mso 9]></v:textbox></v:rect><![endif]-->`;
  }
  const attrs = (rowBg ? ` bgcolor="${rowBg}"` : '') + (bgUrl && !/^data:/i.test(bgUrl) ? ` background="${url(bgUrl)}"` : '') + (has(p.valign) ? ` valign="${valignOf(p.valign)}"` : '');
  void w;
  if (!hasMargin && !hasW) return `<tr><td${clsA}${attrs} style="${boxStyle}">${content}</td></tr>\n`;
  const m = hasMargin ? sideCss(sides(p.margin)) : '0';
  const al = alignOf(p.blockAlign ?? (p.align && b.type !== 'button' ? p.align : 'center'), 'center');
  const tw = has(p.blockWidth) ? (String(p.blockWidth).includes('%') ? `${px(p.blockWidth, 100)}%` : `${px(p.blockWidth, 100)}px`) : '100%';
  const tws = `width:${tw};${has(p.maxWidth) ? `max-width:${px(p.maxWidth, 600)}px;` : ''}`;
  return `<tr><td${clsA} style="padding:${m};font-size:0"><table role="presentation" align="${al}" width="${tw.replace('px', '')}" cellpadding="0" cellspacing="0" border="0" style="${tws}border-collapse:separate"><tr><td${attrs} style="${boxStyle};font-size:16px">${content}</td></tr></table></td></tr>\n`;
}

function img(src: any, alt: any, width: number, extraStyle = '', ph = '', ratio = 0.5): string {
  if (!src) { const h = Math.round(width * ratio); return `<div style="background:${color(ph, '#e5e7eb')};height:${h}px;line-height:${h}px;text-align:center;color:${ph ? '#ffffffcc' : '#9ca3af'};font-family:Arial,sans-serif;font-size:14px">${escT(alt || 'Image')}</div>`; }
  return `<img class="mf-img" src="${url(src)}" alt="${escT(alt)}" width="${Math.round(width)}" style="display:block;border:0;outline:none;text-decoration:none;max-width:100%;height:auto;${extraStyle}">`;
}

function button(p: any, cx: Ctx, w = cx.w, inline = false): string {
  const bg = color(p.bg, color(cx.s.buttonBg, cx.s.linkColor)), fg = color(p.color, color(cx.s.buttonColor, '#ffffff'));
  const r = px(p.radius, px(cx.s.buttonRadius, 6));
  const text = p.text ?? 'Click here';
  const plain = String(text).replace(/<[^>]*>/g, '');
  const fs = px(p.fontSize, px(cx.s.buttonFontSize, 16));
  const wt = has(p.fontWeight) ? String(p.fontWeight) : (cx.s.buttonFontWeight ?? 'bold');
  const ff = fam(p.fontFamily) || cx.s.font;
  const px_ = px(p.padX, 28);
  const wEst = Math.min(w - 8, Math.max(120, Math.round(plain.length * fs * 0.6 + px_ * 2)));
  const h = px(p.height, 46);
  const full = p.fullWidth ? 'width:100%;box-sizing:border-box;' : '';
  const arc = Math.min(50, Math.round((r / h) * 100));
  const bwid = px(p.btnBorderWidth, 0);
  const bcol = color(p.btnBorderColor, fg);
  const bord = bwid > 0 ? `border:${bwid}px solid ${bcol};` : '';
  const tt = ['uppercase', 'lowercase'].includes(p.textTransform) ? `text-transform:${p.textTransform};` : '';
  const lsp = has(p.letterSpacing) ? `letter-spacing:${ls(p.letterSpacing)};` : '';
  const al = inline ? 'center' : alignOf(p.align, 'center');
  const vml = bwid > 0 ? `stroke="t" strokecolor="${bcol}" strokeweight="${bwid}px"` : 'stroke="f"';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${al}" style="border-collapse:separate${p.fullWidth ? ';width:100%' : ''}"><tr><td align="center" style="border-radius:${r}px;background-color:${bg}">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${url(p.href)}" style="height:${h}px;v-text-anchor:middle;width:${Math.round(wEst)}px" arcsize="${arc}%" ${vml} fillcolor="${bg}"><w:anchorlock/><center style="color:${fg};font-family:Arial,sans-serif;font-size:${fs}px;font-weight:bold">${escT(plain)}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><a href="${url(p.href)}" target="_blank" style="${full}display:inline-block;background-color:${bg};color:${fg};font-family:${ff};font-size:${fs}px;font-weight:${wt};line-height:${h - bwid * 2}px;text-align:center;text-decoration:none;padding:0 ${px_}px;border-radius:${r}px;${bord}${tt}${lsp}mso-hide:all">${escT(text)}</a><!--<![endif]-->
</td></tr></table>`;
}

/** responsive inline-block grid with MSO table fallback; cells are pre-rendered inner html */
function grid(cells: string[], n: number, w: number, gap: number, cls = 'mf-col', valign = 'top', widths?: number[]): string {
  const ws = widths ?? cells.map(() => Math.floor((w - 2) / n));
  let out = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="font-size:0;text-align:center">\n<!--[if mso]><table role="presentation" width="${w}" cellpadding="0" cellspacing="0" border="0"><tr><![endif]-->\n`;
  cells.forEach((c, i) => {
    const cw = ws[i % ws.length];
    if (n > 0 && i > 0 && i % n === 0) out += `<!--[if mso]></tr><tr><![endif]-->\n`;
    out += `<!--[if mso]><td width="${cw}" valign="${valign}" style="width:${cw}px"><![endif]--><div class="${cls}" style="display:inline-block;width:100%;max-width:${cw}px;vertical-align:${valign};text-align:left;font-size:16px"><div style="padding:${gap / 2}px">${c}</div></div><!--[if mso]></td><![endif]-->\n`;
  });
  return out + `<!--[if mso]></tr></table><![endif]-->\n</td></tr></table>`;
}

const NET: Record<string, [string, string]> = { facebook: ['f', '#1877f2'], twitter: ['X', '#111111'], x: ['X', '#111111'], instagram: ['IG', '#d6249f'], linkedin: ['in', '#0a66c2'], youtube: ['YT', '#ff0000'], tiktok: ['TT', '#010101'], github: ['GH', '#24292f'], pinterest: ['P', '#e60023'], mastodon: ['M', '#6364ff'], email: ['@', '#6b7280'], website: ['W', '#6b7280'], whatsapp: ['WA', '#25d366'], threads: ['@', '#111111'], bluesky: ['b', '#1185fe'] };
const list = (v: any): any[] => (Array.isArray(v) ? v : []);
const lines = (v: any): string[] => (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/\r?\n/)).map((x) => x.trim()).filter(Boolean);

function renderBlock(b: Block, cx: Ctx, w: number): string {
  const p = b.props ?? {};
  switch (b.type) {
    case 'header': {
      const align = alignOf(p.align, 'center');
      const logo = p.logo ? `<div style="text-align:${align}">${p.href ? `<a href="${url(p.href)}">` : ''}${img(p.logo, p.alt ?? 'Logo', Math.min(px(p.logoWidth, 140), w), `margin:${align === 'center' ? '0 auto' : align === 'right' ? '0 0 0 auto' : '0'}`)}${p.href ? '</a>' : ''}</div>` : '';
      const text = p.text ? `<div${dcls(p)} style="${ty(cx, p, { size: 26, weight: 'bold', lh: '1.3', heading: true, extra: { 'text-align': align, padding: p.logo ? '12px 0 0' : '0' } })}">${escT(p.text)}</div>` : '';
      const sub = p.subtext ? `<div style="${font(cx, { 'font-size': `${px(p.subSize, 15)}px`, 'line-height': '1.5', 'text-align': align, color: color(p.subColor, p.color ? color(p.color, '#666') : '#666666'), padding: '6px 0 0' })}">${escT(p.subtext)}</div>` : '';
      return logo + text + sub;
    }
    case 'text': case 'richtext': return `<div${dcls(p)} style="${ty(cx, p, { size: bodySize(cx), extra: { 'text-align': alignOf(p.align) } })}">${inlineRich(p.html ?? '', p, cx)}</div>`;
    case 'heading': {
      const n = Math.min(6, Math.max(1, Number(p.level) || 2));
      const sz = [32, 32, 26, 22, 18, 16, 14][n];
      return `<h${n}${dcls(p)} style="margin:0;${ty(cx, p, { size: sz, weight: 'bold', lh: '1.25', heading: true, extra: { 'text-align': alignOf(p.align) } })}">${escT(p.text ?? '').replace(/\r?\n/g, '<br>')}</h${n}>`;
    }
    case 'image': {
      const iw = Math.min(px(p.width, w), w);
      const a = alignOf(p.align, 'center');
      const im = img(p.src, p.alt, iw, `margin:${a === 'center' ? '0 auto' : a === 'right' ? '0 0 0 auto' : '0'}${has(p.imgRadius) ? `;border-radius:${px(p.imgRadius, 0)}px` : ''}`, p.placeholder, px(p.ratio, 0.5));
      return `<div style="text-align:${a}">${p.href ? `<a href="${url(p.href)}" target="_blank">${im}</a>` : im}</div>${p.caption ? `<div style="${font(cx, { 'font-size': '13px', color: '#6b7280', 'text-align': a, padding: '6px 0 0' })}">${escT(p.caption)}</div>` : ''}`;
    }
    case 'button': return button(p, cx, w);
    case 'buttongroup': {
      const its = list(p.items).length ? list(p.items) : [];
      const gap = px(p.gap, 12);
      const al = alignOf(p.align, 'center');
      const mk = (it: any) => button({ radius: p.radius, fontSize: p.fontSize, fontFamily: p.fontFamily, textTransform: p.textTransform, letterSpacing: p.letterSpacing, height: p.height, ...it, align: 'center' }, cx, Math.floor(w / Math.max(1, its.length)), true);
      if (p.stack) return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${al}">${its.map((it) => `<tr><td style="padding:${gap / 2}px 0">${mk(it)}</td></tr>`).join('')}</table>`;
      return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${al}"><tr>${its.map((it) => `<td style="padding:0 ${gap / 2}px">${mk(it)}</td>`).join('')}</tr></table>`;
    }
    case 'divider': {
      const st = ['dashed', 'dotted', 'solid', 'double'].includes(p.style) ? p.style : 'solid';
      const wd = has(p.lineWidth) ? (String(p.lineWidth).includes('%') ? `${px(p.lineWidth, 100)}%` : `${px(p.lineWidth, 100)}`) : '100%';
      return `<table role="presentation" width="${wd}" align="${alignOf(p.align, 'center')}" cellpadding="0" cellspacing="0" border="0" style="width:${wd.includes('%') ? wd : wd + 'px'}"><tr><td style="border-top:${px(p.thickness, 1)}px ${st} ${color(p.color, '#e5e7eb')};font-size:0;line-height:0;height:1px">&nbsp;</td></tr></table>`;
    }
    case 'spacer': { const h = px(p.height, 24); return `<div style="height:${h}px;line-height:${h}px;font-size:1px;mso-line-height-rule:exactly">&nbsp;</div>`; }
    case 'social': {
      const items: any[] = list(p.items);
      const sz = px(p.size, 36), gap = px(p.gap, 10);
      const shape = p.shape === 'square' ? 0 : p.shape === 'rounded' ? Math.round(sz / 5) : Math.round(sz / 2);
      const cells = items.map((it) => {
        const [lab, bg] = NET[String(it.network ?? '').toLowerCase()] ?? [String(it.network ?? '?').slice(0, 2).toUpperCase(), '#6b7280'];
        const fill = p.iconStyle === 'mono' ? color(p.iconBg, '#111827') : p.iconBg && p.iconStyle === 'custom' ? color(p.iconBg, bg) : bg;
        const glyph = it.label ? escT(it.label) : escT(lab);
        return `<td style="padding:0 ${gap / 2}px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="${sz}" height="${sz}" align="center" valign="middle" style="width:${sz}px;height:${sz}px;border-radius:${shape}px;background-color:${fill}"><a href="${url(it.url)}" target="_blank" title="${escT(it.network)}" style="display:block;color:${color(p.iconColor, '#ffffff')};font-family:Arial,sans-serif;font-size:${Math.max(10, Math.round(sz / 2.8))}px;font-weight:bold;line-height:${sz}px;text-decoration:none">${glyph}</a></td></tr></table></td>`;
      }).join('');
      return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${alignOf(p.align, 'center')}"><tr>${cells}</tr></table>`;
    }
    case 'menu': {
      const items: any[] = list(p.items);
      const sep = p.separator ?? '|';
      const lc = color(p.linkColor ?? p.color, cx.s.linkColor);
      const ip = pad(p.itemPadding, '0 8px');
      const dec = p.linkDecoration === 'underline' ? 'underline' : 'none';
      const a = items.map((it) => {
        const bgi = it.bg ? `background-color:${color(it.bg, 'transparent')};` : p.itemBg ? `background-color:${color(p.itemBg, 'transparent')};border-radius:${px(p.itemRadius, 4)}px;` : '';
        return `<a href="${url(it.href ?? it.url)}" target="_blank" style="color:${lc};text-decoration:${dec};padding:${ip};${bgi}${p.itemBg ? 'display:inline-block;' : ''}">${escT(it.text ?? it.label)}</a>`;
      });
      if (p.vertical) return `<div style="${ty(cx, p, { size: 14, lh: '2', extra: { 'text-align': alignOf(p.align, 'center') } })}">${a.join('<br>')}</div>`;
      return `<div style="${ty(cx, p, { size: 14, lh: '1.8', color: cx.s.textColor, extra: { 'text-align': alignOf(p.align, 'center') } })}">${a.join(sep ? `<span style="color:#9ca3af">${escT(sep)}</span>` : '')}</div>`;
    }
    case 'footer': {
      let t = String(p.text ?? '');
      const extra: string[] = [];
      if (p.company) extra.push(`<strong>${escT(p.company)}</strong>`);
      if (p.address) extra.push(escT(p.address).replace(/\r?\n/g, '<br>'));
      if (extra.length) t += `${t ? '<br>' : ''}${extra.join('<br>')}`;
      if (p.copyright) t += `${t ? '<br>' : ''}${escT(p.copyright)}`;
      if (p.viewInBrowser) t += `${t ? '<br>' : ''}<a href="{{view_in_browser}}" style="color:inherit;text-decoration:underline">${escT(p.viewText ?? 'View in browser')}</a>`;
      if (cx.o.kind !== 'page' && p.showUnsubscribe !== false && !/\{\{\s*unsubscribe\s*\}\}/i.test(t)) t += `${t ? '<br>' : ''}<a href="{{unsubscribe}}" style="color:inherit;text-decoration:underline">${escT(p.unsubscribeText ?? 'Unsubscribe')}</a>`;
      return `<div style="${ty(cx, p, { size: 12, lh: '1.6', color: '#6b7280', extra: { 'text-align': alignOf(p.align, 'center') } })}">${t}</div>`;
    }
    case 'html': return String(p.raw ?? p.html ?? '');
    case 'video': {
      const iw = Math.min(px(p.width, w), w);
      return `<div style="text-align:center"><a href="${url(p.href)}" target="_blank" style="text-decoration:none">${img(p.thumbnail, p.alt ?? 'Play video', iw, 'margin:0 auto', p.placeholder ?? '#111827', 0.5625)}<span style="display:inline-block;margin-top:6px;${font(cx, { 'font-size': '14px', 'font-weight': 'bold', color: color(p.color, cx.s.linkColor) })}">&#9654; ${escT(p.label ?? 'Watch the video')}</span></a></div>`;
    }
    case 'product': {
      const iw = Math.min(px(p.imageWidth, 240), w);
      return `<div style="text-align:center">${p.href ? `<a href="${url(p.href)}" target="_blank">` : ''}${img(p.image, p.title, iw, 'margin:0 auto', p.placeholder)}${p.href ? '</a>' : ''}<div style="${font(cx, { 'font-size': '18px', 'font-weight': 'bold', padding: '12px 0 4px' })}">${escT(p.title)}</div>${p.description ? `<div style="${font(cx, { 'font-size': '14px', color: '#6b7280', 'line-height': '1.5' })}">${escT(p.description)}</div>` : ''}<div style="${font(cx, { 'font-size': '16px', color: color(p.priceColor, cx.s.linkColor), padding: '4px 0 12px', 'font-weight': 'bold' })}">${escT(p.price)}</div>${p.href ? button({ text: p.buttonText ?? 'Shop now', href: p.href, bg: p.bg2, align: 'center' }, { ...cx, w }, w) : ''}</div>`;
    }
    case 'form': {
      const id = String(p.formId ?? '').replace(/\D/g, '');
      const base = (cx.o.baseUrl ?? '').replace(/\/$/, '');
      if (!id) return '<div style="color:#9ca3af;text-align:center">Select a subscribe form</div>';
      if (cx.o.kind === 'page') return `<div id="mf-form-${id}-${++uid}" data-mf-form="${id}"></div><script src="${base}/f/${id}/embed.js" async></script>`;
      return button({ text: p.buttonText ?? 'Subscribe', href: `${base}/f/${id}`, align: 'center' }, cx, w);
    }
    case 'hero': {
      const al = alignOf(p.align, 'center');
      const ov = p.overlay ? color(p.overlay, 'rgba(0,0,0,0.45)') : '';
      const mh = px(p.minHeight, 280);
      const fg = color(p.color, '#ffffff');
      const pt = sides(p.contentPadding ?? '48px 32px');
      const inner = `${p.eyebrow ? `<div style="${ty(cx, { ...p, fontSize: 13, fontWeight: 'bold', letterSpacing: p.letterSpacing ?? 2, textTransform: 'uppercase' }, { size: 13, color: fg })};text-align:${al};padding:0 0 10px">${escT(p.eyebrow)}</div>` : ''}${p.title ? `<div style="${ty(cx, { ...p, fontSize: p.titleSize ?? 36, letterSpacing: p.titleSpacing }, { size: 36, weight: 'bold', lh: '1.15', color: fg, heading: true })};text-align:${al}">${escT(p.title).replace(/\r?\n/g, '<br>')}</div>` : ''}${p.subtitle ? `<div style="${ty(cx, { fontFamily: p.fontFamily, fontSize: p.subtitleSize ?? 17 }, { size: 17, lh: '1.5', color: fg })};text-align:${al};padding:12px 0 0;opacity:.92">${escT(p.subtitle).replace(/\r?\n/g, '<br>')}</div>` : ''}${p.buttonText ? `<div style="padding:22px 0 0">${button({ text: p.buttonText, href: p.href, bg: p.buttonBg ?? '#ffffff', color: p.buttonColor ?? '#111827', radius: p.buttonRadius, align: al }, cx, w)}</div>` : ''}`;
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="${mh}" valign="${valignOf(p.valign, 'middle')}" align="${al}" style="height:${mh}px;${ov ? `background-color:${ov};` : ''}padding:${sideCss(pt)};text-align:${al}">${inner}</td></tr></table>`;
    }
    case 'gallery': {
      const its = list(p.items); const n = Math.min(4, Math.max(1, Number(p.cols) || 3)); const gap = px(p.gap, 8);
      const cw = Math.floor(w / n) - gap;
      const cells = its.map((it) => { const im = img(it.src, it.alt, cw, '', it.placeholder ?? p.placeholder, px(p.ratio, 0.75)); return `${it.href ? `<a href="${url(it.href)}" target="_blank">${im}</a>` : im}${it.caption ? `<div style="${font(cx, { 'font-size': '13px', color: '#6b7280', padding: '6px 0 0', 'text-align': 'center' })}">${escT(it.caption)}</div>` : ''}`; });
      return grid(cells, n, w, gap, n >= 3 ? 'mf-col mf-g2' : 'mf-col');
    }
    case 'products': {
      const its = list(p.items); const n = Math.min(4, Math.max(1, Number(p.cols) || 2)); const gap = px(p.gap, 12);
      const cw = Math.floor(w / n) - gap;
      const cells = its.map((it) => `<div style="text-align:${alignOf(p.align, 'center')}">${it.href ? `<a href="${url(it.href)}" target="_blank">` : ''}${img(it.image, it.title, cw, 'margin:0 auto', it.placeholder ?? p.placeholder, px(p.ratio, 1))}${it.href ? '</a>' : ''}<div style="${ty(cx, p, { size: 16, weight: 'bold', lh: '1.3', extra: { padding: '10px 0 2px' } })}">${escT(it.title)}</div>${it.description ? `<div style="${font(cx, { 'font-size': '13px', color: '#6b7280', 'line-height': '1.4' })}">${escT(it.description)}</div>` : ''}<div style="${font(cx, { 'font-size': '15px', 'font-weight': 'bold', color: color(p.priceColor, cx.s.linkColor), padding: '4px 0 8px' })}">${it.oldPrice ? `<span style="color:#9ca3af;text-decoration:line-through;font-weight:normal">${escT(it.oldPrice)}</span> ` : ''}${escT(it.price)}</div>${p.buttonText && it.href ? button({ text: p.buttonText, href: it.href, bg: p.buttonBg, color: p.buttonColor, radius: p.radius, height: 38, fontSize: 14, padX: 18 }, cx, cw) : ''}</div>`);
      return grid(cells, n, w, gap, n >= 3 ? 'mf-col mf-g2' : 'mf-col');
    }
    case 'iconlist': {
      const its = list(p.items); const sz = px(p.iconSize, 40); const ib = color(p.iconBg, cx.s.linkColor); const ic = color(p.iconColor, '#ffffff');
      const shape = p.iconShape === 'square' ? 0 : p.iconShape === 'rounded' ? 8 : Math.round(sz / 2);
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${its.map((it) => `<tr><td width="${sz + 16}" valign="top" style="padding:${px(p.gap, 8)}px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="${sz}" height="${sz}" align="center" valign="middle" style="width:${sz}px;height:${sz}px;border-radius:${shape}px;background-color:${ib};color:${ic};font-family:Arial,sans-serif;font-size:${Math.round(sz * 0.5)}px;line-height:${sz}px">${it.iconSrc ? img(it.iconSrc, '', sz) : escT(it.icon ?? '✓')}</td></tr></table></td><td valign="top" style="padding:${px(p.gap, 8)}px 0 ${px(p.gap, 8)}px 4px">${it.title ? `<div${dcls(p)} style="${ty(cx, p, { size: 16, weight: 'bold', lh: '1.3' })}">${it.href ? `<a href="${url(it.href)}" style="color:inherit;text-decoration:none">${escT(it.title)}</a>` : escT(it.title)}</div>` : ''}${it.text ? `<div style="${font(cx, { 'font-size': `${px(p.textSize, 14)}px`, color: color(p.textColor, '#6b7280'), 'line-height': '1.5', 'padding-top': '2px' })}">${escT(it.text)}</div>` : ''}</td></tr>`).join('')}</table>`;
    }
    case 'quote': {
      const ac = color(p.accent, cx.s.linkColor); const style = p.quoteStyle ?? 'bar';
      const stars = Math.min(5, Math.max(0, Number(p.stars) || 0));
      const av = p.avatar ? `<td width="52" valign="middle" style="padding-right:12px">${img(p.avatar, p.author ?? '', 44, `border-radius:22px`)}</td>` : '';
      const frame = style === 'bar' ? `border-left:4px solid ${ac};padding:4px 0 4px 18px` : style === 'card' ? `border:1px solid #e5e7eb;border-top:4px solid ${ac};padding:20px;background-color:${color(p.cardBg, '#fafafa')};border-radius:8px` : 'padding:0';
      return `<div style="${frame};text-align:${alignOf(p.align, style === 'plain' ? 'center' : 'left')}">${stars ? `<div style="color:${color(p.starColor, '#f59e0b')};font-size:18px;letter-spacing:2px;padding-bottom:6px">${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}</div>` : ''}<div${dcls(p)} style="${ty(cx, p, { size: 18, lh: '1.55', extra: { 'font-style': p.fontStyle ?? 'italic' } })}">&ldquo;${escT(p.text ?? '')}&rdquo;</div>${p.author ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" ${style === 'plain' ? 'align="center"' : ''} style="margin-top:12px"><tr>${av}<td valign="middle" style="${font(cx, { 'font-size': '14px', 'line-height': '1.4' })}"><strong>${escT(p.author)}</strong>${p.role ? `<br><span style="color:#6b7280">${escT(p.role)}</span>` : ''}</td></tr></table>` : ''}</div>`;
    }
    case 'pricing': {
      const its = list(p.items); const n = Math.min(4, Math.max(1, Number(p.cols) || its.length || 1)); const gap = px(p.gap, 12);
      const ac = color(p.accent, cx.s.linkColor); const cw = Math.floor(w / n) - gap;
      const cells = its.map((it) => {
        const hi = !!it.highlight;
        const feats = lines(it.features).map((f) => `<tr><td width="18" valign="top" style="color:${ac};font-weight:bold;padding:4px 0">&#10003;</td><td style="padding:4px 0;${font(cx, { 'font-size': '14px', 'line-height': '1.4' })}">${escT(f)}</td></tr>`).join('');
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:${hi ? 2 : 1}px solid ${hi ? ac : '#e5e7eb'};border-radius:${px(p.radius, 10)}px;background-color:${hi ? color(p.highlightBg, '#ffffff') : color(p.cardBg, '#ffffff')}"><tr><td style="padding:20px 16px;text-align:center">${it.badge ? `<div style="display:inline-block;background-color:${ac};color:#ffffff;font:bold 11px Arial,sans-serif;letter-spacing:1px;text-transform:uppercase;padding:3px 10px;border-radius:99px;margin-bottom:8px">${escT(it.badge)}</div>` : ''}<div${dcls(p)} style="${ty(cx, p, { size: 16, weight: 'bold', lh: '1.3', heading: true })}">${escT(it.name)}</div><div style="${font(cx, { 'font-size': '34px', 'font-weight': 'bold', color: ac, padding: '8px 0 0', 'line-height': '1.1' })}">${escT(it.price)}</div>${it.period ? `<div style="${font(cx, { 'font-size': '13px', color: '#6b7280', 'padding-bottom': '8px' })}">${escT(it.period)}</div>` : '<div style="height:8px;font-size:1px">&nbsp;</div>'}<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="text-align:left;margin:0 auto 14px">${feats}</table>${it.buttonText ? button({ text: it.buttonText, href: it.href, bg: hi ? ac : '#111827', radius: p.buttonRadius ?? 6, height: 40, fontSize: 14, padX: 20, align: 'center' }, cx, cw) : ''}</td></tr></table>`;
      });
      return grid(cells, n, w, gap, 'mf-col');
    }
    case 'countdown': {
      const units = list(p.units).length ? list(p.units) : [{ value: '02', label: 'Days' }, { value: '14', label: 'Hours' }, { value: '36', label: 'Minutes' }, { value: '09', label: 'Seconds' }];
      const bg = color(p.boxBg, '#111827'), fg = color(p.boxColor, '#ffffff'), r = px(p.radius, 8);
      const cells = units.map((u) => `<td align="center" style="padding:0 5px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="background-color:${bg};border-radius:${r}px;padding:12px 8px;min-width:64px;width:64px;font-family:${cx.s.font};color:${fg};font-size:${px(p.numberSize, 30)}px;font-weight:bold;line-height:1">${escT(u.value)}<div style="font-size:11px;font-weight:normal;letter-spacing:1px;text-transform:uppercase;padding-top:6px;opacity:.8">${escT(u.label)}</div></td></tr></table></td>`).join('');
      return `${p.label ? `<div${dcls(p)} style="${ty(cx, p, { size: 16, weight: 'bold', extra: { 'text-align': 'center', padding: '0 0 12px' } })}">${escT(p.label)}</div>` : ''}<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center"><tr>${cells}</tr></table>${p.endText ? `<div style="${font(cx, { 'font-size': '13px', color: '#6b7280', 'text-align': 'center', padding: '12px 0 0' })}">${escT(p.endText)}</div>` : ''}`;
    }
    case 'coupon': {
      const ac = color(p.accent, cx.s.linkColor);
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="border:2px ${['dashed', 'dotted', 'solid'].includes(p.borderStyle) ? p.borderStyle : 'dashed'} ${ac};border-radius:${px(p.radius, 10)}px;padding:20px 16px;background-color:${color(p.cardBg, '#ffffff')};text-align:center">${p.headline ? `<div${dcls(p)} style="${ty(cx, p, { size: 15, weight: 'bold', lh: '1.4', extra: { 'text-transform': 'uppercase', 'letter-spacing': '1px' } })}">${escT(p.headline)}</div>` : ''}<div style="font-family:'Courier New',Courier,monospace;font-size:${px(p.codeSize, 30)}px;font-weight:bold;letter-spacing:4px;color:${ac};padding:8px 0">${escT(p.code ?? 'SAVE20')}</div>${p.text ? `<div${dcls(p)} style="${ty(cx, p, { size: 14, extra: { 'font-weight': 'normal' } })}">${escT(p.text)}</div>` : ''}${p.expires ? `<div style="${font(cx, { 'font-size': '12px', color: '#6b7280', 'padding-top': '6px' })}">${escT(p.expires)}</div>` : ''}${p.buttonText ? `<div style="padding-top:14px">${button({ text: p.buttonText, href: p.href, bg: ac, height: 42, fontSize: 15, align: 'center' }, cx, w)}</div>` : ''}</td></tr></table>`;
    }
    case 'table': {
      let rows: any[][] = Array.isArray(p.rows) ? p.rows : String(p.csv ?? '').split(/\r?\n/).filter(Boolean).map((l) => l.split('|').map((x) => x.trim()));
      if (!rows.length) rows = [['Item', 'Detail'], ['Row 1', 'Value']];
      const bc = color(p.borderColor, '#e5e7eb'); const cp = pad(p.cellPadding, '10px 12px'); const hdr = p.header !== false;
      const ca: string[] = Array.isArray(p.colAlign) ? p.colAlign : [];
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;border:1px solid ${bc}">${rows.map((r, i) => { const th = hdr && i === 0; return `<tr>${r.map((c, j) => `<${th ? 'th' : 'td'} align="${alignOf(ca[j], 'left')}" style="${ty(cx, p, { size: 14, weight: th ? 'bold' : 'normal', lh: '1.4', color: th ? color(p.headerColor, cx.s.textColor) : cx.s.textColor, extra: { padding: cp, 'border-bottom': `1px solid ${bc}`, 'text-align': alignOf(ca[j], 'left'), 'background-color': th ? color(p.headerBg, '#f3f4f6') : p.striped && i % 2 === 0 ? color(p.stripeBg, '#fafafa') : undefined } })}">${escT(c)}</${th ? 'th' : 'td'}>`).join('')}</tr>`; }).join('')}</table>`;
    }
    case 'faq': {
      const its = list(p.items); const qc = color(p.qColor, cx.s.textColor); const bc = color(p.lineColor, '#e5e7eb');
      return its.map((it, i) => `<div style="padding:12px 0;${i < its.length - 1 || p.lastLine ? `border-bottom:1px solid ${bc}` : ''}"><div${dcls(p)} style="${ty(cx, { ...p, color: p.qColor }, { size: 16, weight: 'bold', lh: '1.4', color: qc })}">${p.numbered ? `${i + 1}. ` : ''}${escT(it.q)}</div><div style="${font(cx, { 'font-size': `${px(p.aSize, 14)}px`, color: color(p.aColor, '#4b5563'), 'line-height': '1.6', padding: '4px 0 0' })}">${escT(it.a).replace(/\r?\n/g, '<br>')}</div></div>`).join('');
    }
    case 'columns': return renderColumns(b, cx, w);
    case 'dynamic': return ''; // handled in renderRows
    default: return `<!-- unknown block type ${escT(b.type)} -->`;
  }
}

function renderColumns(b: Block, cx: Ctx, w: number): string {
  const p = b.props ?? {};
  const kids: Block[][] = Array.isArray(b.children) ? b.children.map((c: any) => (Array.isArray(c) ? c : [])) : [];
  const n = Math.min(6, Math.max(1, Number(p.cols) || kids.length || 2));
  while (kids.length < n) kids.push([]);
  const ratio: number[] = Array.isArray(p.ratio) && p.ratio.length === n ? p.ratio.map((x: any) => Math.max(0.1, Number(x) || 1)) : Array(n).fill(1);
  const sum = ratio.reduce((a, c) => a + c, 0);
  const gap = px(p.gap, 0);
  const widths = ratio.map((r) => Math.floor((w * r) / sum));
  const cp = pad(p.colPadding, '0');
  const bgs: string[] = Array.isArray(p.colBgs) ? p.colBgs : [];
  const cls = p.stack === false ? 'mf-nostack' : 'mf-col';
  const va = valignOf(p.valign, 'top');
  const cells = kids.slice(0, n).map((k, i) => {
    const iw = widths[i] - gap - sides(cp)[1] - sides(cp)[3];
    const bg = color(bgs[i], '');
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td valign="${va}"${bg ? ` bgcolor="${bg}"` : ''} style="padding:${cp};${bg ? `background-color:${bg}` : ''}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${renderRows(k, { ...cx, w: iw })}</table></td></tr></table>`;
  });
  let out = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="font-size:0;text-align:center">\n<!--[if mso]><table role="presentation" width="${w}" cellpadding="0" cellspacing="0" border="0"><tr><![endif]-->\n`;
  cells.forEach((c, i) => {
    out += `<!--[if mso]><td width="${widths[i]}" valign="${va}" style="width:${widths[i]}px"><![endif]--><div class="${cls}" style="display:inline-block;width:100%;max-width:${widths[i]}px;vertical-align:${va};text-align:left;font-size:16px"><div style="padding:0 ${gap / 2}px">${c}</div></div><!--[if mso]></td><![endif]-->\n`;
  });
  return out + `<!--[if mso]></tr></table><![endif]-->\n</td></tr></table>`;
}

export function renderRows(blocks: Block[] | undefined, cx: Ctx): string {
  let out = '';
  for (const b of blocks ?? []) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'dynamic') {
      const p = b.props ?? {};
      const vs: any[] = Array.isArray(p.variants) ? p.variants : [];
      let s = '';
      vs.forEach((v, i) => { s += `{% ${i === 0 ? 'if' : 'elseif'} ${safeExpr(v.when) || 'false'} %}${renderRows(v.blocks, cx)}`; });
      const fb = Array.isArray(p.fallback) && p.fallback.length ? renderRows(p.fallback, cx) : '';
      if (vs.length) s += (fb ? `{% else %}${fb}` : '') + '{% endif %}'; else s = fb;
      out += s;
      continue;
    }
    const w = innerWidth(b, cx, cx.w);
    out += wrapRow(b, renderBlock(b, cx, w), cx, w);
  }
  return out;
}

/** UI helper: render a list of blocks to table rows with the given design settings (no document shell). */
export function renderRowsHtml(blocks: Block[], settings: any, opts: RenderOpts = {}, width?: number): string {
  const s = normSettings(settings);
  return renderRows(blocks, { s, o: opts, w: width ?? s.width });
}

export function renderDesign(design: any, opts: RenderOpts = {}): string {
  const d: Design = design && typeof design === 'object' ? design : {};
  const s = normSettings(d.settings);
  const pre = opts.preheader ?? s.preheader ?? '';
  const cbw = s.contentBorder ? px(String(s.contentBorder), 0) : 0;
  const cx: Ctx = { s, o: opts, w: s.width - 2 * cbw };
  const rows = renderRows(d.blocks, cx);
  const preHtml = pre ? `<div style="display:none;font-size:1px;color:${s.bg};line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${escT(pre)}${'&nbsp;&zwnj;'.repeat(40)}</div>` : '';
  const page = opts.kind === 'page';
  const dark = !!(s.darkMode || opts.dark);
  const dbg = color(s.darkBg, '#111827'), dcb = color(s.darkContentBg, '#1f2937'), dtx = color(s.darkText, '#e5e7eb');
  const darkCss = dark ? `\n@media ${opts.dark ? 'all' : '(prefers-color-scheme:dark)'}{body,.mf-dbg{background-color:${dbg}!important}.mf-dc{background-color:${dcb}!important}.mf-dt{color:${dtx}!important}}` : '';
  const radius = px(s.contentRadius, page ? 8 : 0);
  const cb = s.contentBorder ? String(s.contentBorder).replace(/[";<>{}]/g, '') : '';
  const pageBgImg = bgImgCss({ bgImage: s.bgImage, bgSize: s.bgImageSize });
  const bgUrl = has(s.bgImage) && !/^\s*(javascript|vbscript)/i.test(String(s.bgImage)) ? url(s.bgImage) : '';
  return `<!DOCTYPE html>
<html lang="${esc(s.lang ?? 'en')}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no">
<meta name="color-scheme" content="${dark ? 'light dark' : 'light'}">${dark ? '\n<meta name="supported-color-schemes" content="light dark">' : ''}
<title>${escT(opts.subject ?? '')}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><style>table,td,div,p,a{font-family:Arial,sans-serif!important}</style><![endif]-->
<style>
html,body{margin:0;padding:0;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
table,td{border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt}
img{-ms-interpolation-mode:bicubic}
a{color:${s.linkColor}}
p{margin:0 0 1em}
.mf-body-text p:last-child{margin-bottom:0}
.mf-mob{display:none!important;max-height:0!important;overflow:hidden!important;mso-hide:all}
@media only screen and (max-width:${s.width + 20}px){
 .mf-container{width:100%!important;max-width:100%!important}
 .mf-col{display:block!important;width:100%!important;max-width:100%!important}
 .mf-g2{display:inline-block!important;width:50%!important;max-width:50%!important}
 .mf-hide{display:none!important;max-height:0!important;overflow:hidden!important;mso-hide:all}
 .mf-mob{display:table-cell!important;max-height:none!important;overflow:visible!important}
 .mf-img{width:100%!important;height:auto!important}
 table[align=left],table[align=right]{float:none!important}
}${darkCss}
</style>
</head>
<body class="mf-dbg" style="margin:0;padding:0;background-color:${s.bg};word-spacing:normal">
${preHtml}
<div role="article" aria-roledescription="email" lang="${esc(s.lang ?? 'en')}" style="background-color:${s.bg}">
<table role="presentation" class="mf-dbg" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${s.bg}"${bgUrl ? ` background="${bgUrl}"` : ''} style="background-color:${s.bg}${pageBgImg ? ';' + pageBgImg : ''}"><tr><td align="center" style="padding:${s.outerPadding ? pad(s.outerPadding, '24px 8px') : page ? '32px 8px' : '24px 8px'}">
<!--[if mso]><table role="presentation" align="center" width="${s.width}" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<div class="mf-container" style="max-width:${s.width}px;margin:0 auto;text-align:left">
<table role="presentation" class="mf-dc" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${s.contentBg}" style="background-color:${s.contentBg};${radius ? `border-radius:${radius}px;` : ''}${cb ? `border:${cb};` : ''}">
${rows}</table>
</div>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</div>
</body>
</html>`;
}

// ---------- plain text ----------
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', zwnj: '', hellip: '...', mdash: '-', ndash: '-', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', copy: '(c)', middot: '-', bull: '*' };
const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return ''; } }
  return ENT[e.toLowerCase()] ?? m;
});

export function htmlToText(html: string): string {
  let s = String(html ?? '');
  s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/<head[\s\S]*?<\/head>/gi, '').replace(/<(style|script|noscript)[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<div[^>]*display:none[^>]*>[\s\S]*?<\/div>/gi, '');
  s = s.replace(/<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, inner) => {
    const t = inner.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    if (!href || href === '#' || /^mailto:/i.test(href) && t.includes(href.slice(7))) return t;
    if (!t) return href;
    return t === href ? t : `${t} (${decode(href)})`;
  });
  s = s.replace(/<img\b[^>]*alt=["']([^"']+)["'][^>]*>/gi, (_m, a) => `[${a}]`);
  s = s.replace(/<li\b[^>]*>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n').replace(/<hr\b[^>]*>/gi, '\n----------\n');
  s = s.replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|blockquote)>/gi, '\n').replace(/<\/(td|th)>/gi, ' ');
  s = s.replace(/<(h[1-6])\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, '');
  s = decode(s);
  return s.split('\n').map((l) => l.replace(/[ \t ]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export { defaultPad as DEFAULT_PAD };
