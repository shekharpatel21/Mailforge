// Accessibility, size and spam checks over a design (+ its rendered HTML).
import type { Block } from '../api';
import { walk } from '../pages/editor-model';

export interface Check { level: 'error' | 'warn' | 'info'; cat: 'Accessibility' | 'Size' | 'Spam' | 'Content'; msg: string; blockId?: string }

const NAMED: Record<string, string> = { white: '#ffffff', black: '#000000', red: '#ff0000', blue: '#0000ff', green: '#008000', gray: '#808080', grey: '#808080', silver: '#c0c0c0', yellow: '#ffff00', orange: '#ffa500', purple: '#800080', navy: '#000080', transparent: '' };
export function hex(c: any): [number, number, number] | null {
  let s = String(c ?? '').trim().toLowerCase(); if (!s) return null;
  if (NAMED[s] !== undefined) s = NAMED[s]; if (!s) return null;
  const m = s.match(/^#([0-9a-f]{3,8})$/);
  if (m) { let h = m[1]; if (h.length === 3 || h.length === 4) h = h.split('').map((x) => x + x).join(''); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
  const r = s.match(/^rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/); if (r) return [Number(r[1]), Number(r[2]), Number(r[3])];
  return null;
}
const lum = ([r, g, b]: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
export function contrast(a: any, b: any): number | null {
  const x = hex(a), y = hex(b); if (!x || !y) return null;
  const l1 = lum(x), l2 = lum(y); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export const SPAM_WORDS = ['free', 'act now', '100%', '$$$', 'click below', 'winner', 'urgent', 'guarantee', 'guaranteed', 'no obligation', 'buy now', 'limited time', 'cash', 'risk-free', 'risk free', 'earn money', 'make money', 'congratulations', 'order now', 'once in a lifetime', 'no cost', 'double your', 'credit card', 'cheap', 'miracle', 'viagra', 'work from home', 'this is not spam', 'dear friend', 'apply now', 'call now', 'increase sales', 'weight loss'];
const BAD_LINK = /^\s*(click here|here|click|link|read more|more|this link|learn more|tap here)\s*[.!»>]*\s*$/i;
const plain = (h: string) => String(h ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export function runChecks(design: any, meta: { subject?: string; kind?: string; preheader?: string }, html: string): Check[] {
  const out: Check[] = [];
  const s = design.settings ?? {};
  const contentBg = s.contentBg ?? '#ffffff';
  const blocks: Block[] = design.blocks ?? [];
  const texts: string[] = [];
  const add = (level: Check['level'], cat: Check['cat'], msg: string, blockId?: string) => out.push({ level, cat, msg, blockId });
  const imgNeedsAlt = (src: any, alt: any, id: string, what: string) => { if (src && !String(alt ?? '').trim()) add('warn', 'Accessibility', `${what} is missing alt text.`, id); if (!src && !alt) add('info', 'Content', `${what} has no image yet.`, id); };
  const linkCheck = (t: string, id: string) => { if (BAD_LINK.test(plain(t))) add('warn', 'Accessibility', `Link text "${plain(t)}" is not descriptive. Say where the link goes.`, id); };
  const badHref = (h: any, id: string, what: string) => { const v = String(h ?? '').trim(); if (v === '' || v === '#') add('warn', 'Content', `${what} has an empty link.`, id); };
  walk(blocks, (b, parents) => {
    const p = b.props ?? {};
    let bg = contentBg;
    for (const a of [...parents, b]) { if (a.props?.bg && a.type !== 'button' && hex(a.props.bg)) bg = a.props.bg; if (a.props?.rowBg && hex(a.props.rowBg)) bg = a.props.rowBg; }
    const con = (fg: any, bgc: any, id: string, what: string, large = false) => { const c = contrast(fg, bgc); if (c !== null && c < (large ? 3 : 4.5)) add(c < 3 ? 'error' : 'warn', 'Accessibility', `Low contrast (${c.toFixed(1)}:1) for ${what}. Aim for ${large ? '3' : '4.5'}:1 or better.`, id); };
    switch (b.type) {
      case 'image': imgNeedsAlt(p.src, p.alt, b.id, 'Image'); if (p.href) badHref(p.href, b.id, 'Image'); if (String(p.src ?? '').startsWith('data:')) add('info', 'Size', 'Image is embedded as a data URI. Gmail and Outlook may not show it. Host the image and use its URL for real sends.', b.id); break;
      case 'header': if (p.logo) imgNeedsAlt(p.logo, p.alt ?? 'Logo', b.id, 'Logo'); if (p.text) { texts.push(p.text); con(p.color ?? s.textColor ?? '#222222', p.bg && hex(p.bg) ? p.bg : bg, b.id, 'header title', true); } break;
      case 'heading': texts.push(p.text); con(p.color ?? s.headingColor ?? s.textColor ?? '#222222', bg, b.id, 'heading', true); if (!String(p.text ?? '').trim()) add('warn', 'Content', 'Heading is empty.', b.id); break;
      case 'text': case 'richtext': {
        const h = String(p.html ?? ''); texts.push(plain(h)); con(p.color ?? s.textColor ?? '#222222', bg, b.id, 'body text');
        for (const m of h.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) linkCheck(m[1], b.id);
        for (const m of h.matchAll(/<img\b[^>]*>/gi)) if (!/alt=["'][^"']+["']/i.test(m[0])) add('warn', 'Accessibility', 'An inline image in the text is missing alt text.', b.id);
        if (!plain(h)) add('warn', 'Content', 'Text block is empty.', b.id);
        if (p.linkColor) con(p.linkColor, bg, b.id, 'link colour');
        else con(s.linkColor ?? '#2563eb', bg, b.id, 'link colour');
        break;
      }
      case 'button': texts.push(p.text); linkCheck(p.text, b.id); badHref(p.href, b.id, 'Button'); con(p.color ?? s.buttonColor ?? '#ffffff', p.bg ?? s.buttonBg ?? s.linkColor ?? '#2563eb', b.id, 'button label'); break;
      case 'buttongroup': for (const it of p.items ?? []) { texts.push(it.text); linkCheck(it.text, b.id); badHref(it.href, b.id, 'Button'); con(it.color ?? '#ffffff', it.bg ?? s.buttonBg ?? s.linkColor ?? '#2563eb', b.id, `button "${it.text}"`); } break;
      case 'hero': texts.push(p.title, p.subtitle); if (!p.bgImage || p.overlay) con(p.color ?? '#ffffff', p.bg ?? '#1f2937', b.id, 'hero text', true); else add('info', 'Accessibility', 'Hero text sits on an image. Add an overlay colour to keep it readable.', b.id); if (p.buttonText) { linkCheck(p.buttonText, b.id); con(p.buttonColor ?? '#111827', p.buttonBg ?? '#ffffff', b.id, 'hero button'); } break;
      case 'gallery': (p.items ?? []).forEach((it: any, i: number) => imgNeedsAlt(it.src, it.alt, b.id, `Gallery image ${i + 1}`)); break;
      case 'products': (p.items ?? []).forEach((it: any, i: number) => { imgNeedsAlt(it.image, it.title, b.id, `Product image ${i + 1}`); texts.push(it.title); }); break;
      case 'product': imgNeedsAlt(p.image, p.title, b.id, 'Product image'); break;
      case 'video': imgNeedsAlt(p.thumbnail, p.alt ?? p.label, b.id, 'Video thumbnail'); badHref(p.href, b.id, 'Video'); break;
      case 'menu': for (const it of p.items ?? []) linkCheck(it.text ?? it.label ?? '', b.id); break;
      case 'quote': texts.push(p.text); break;
      case 'faq': for (const it of p.items ?? []) texts.push(it.q, it.a); break;
      case 'footer': texts.push(p.text); break;
      case 'coupon': texts.push(p.headline, p.text); if (p.buttonText) linkCheck(p.buttonText, b.id); break;
      case 'iconlist': for (const it of p.items ?? []) texts.push(it.title, it.text); break;
      case 'html': if (/<img\b(?![^>]*\balt=)/i.test(String(p.raw ?? ''))) add('warn', 'Accessibility', 'Raw HTML contains an image without alt text.', b.id); for (const m of String(p.raw ?? '').matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) linkCheck(m[1], b.id); break;
    }
  });
  // size
  const bytes = new TextEncoder().encode(html).length;
  const kb = bytes / 1024;
  if (bytes > 102000) add('error', 'Size', `HTML is ${kb.toFixed(0)} KB. Gmail clips messages over about 102 KB and hides the footer and unsubscribe link. Trim content or data-URI images.`);
  else if (bytes > 80000) add('warn', 'Size', `HTML is ${kb.toFixed(0)} KB, close to Gmail's 102 KB clipping limit.`);
  else add('info', 'Size', `HTML size: ${kb.toFixed(1)} KB (Gmail clips above about 102 KB).`);
  const dataUris = (html.match(/src="data:image\/[^"]{200,}"/g) ?? []).reduce((a, x) => a + x.length, 0);
  if (dataUris > 30000) add('warn', 'Size', `Embedded data-URI images add ${(dataUris / 1024).toFixed(0)} KB. Host them and use image URLs where possible.`);
  // meta
  const subject = String(meta.subject ?? '');
  if (meta.kind !== undefined) {
    if (!subject.trim()) add('warn', 'Content', 'Subject line is empty.');
    if (subject.length > 70) add('warn', 'Content', `Subject is ${subject.length} characters. Keep it under about 60 so it is not cut off.`);
    if (subject.length > 6 && subject === subject.toUpperCase() && /[A-Z]/.test(subject)) add('warn', 'Spam', 'Subject is ALL CAPS, which spam filters dislike.');
    if (/[!?]{2,}/.test(subject) || (subject.match(/!/g) ?? []).length > 1) add('warn', 'Spam', 'Subject has excessive punctuation.');
    if (!(meta.preheader ?? s.preheader ?? '').trim()) add('info', 'Content', 'No preheader text. Inbox previews will show the first lines of the email instead.');
    if (meta.kind !== 'transactional' && !/\{\{\s*unsubscribe\s*\}\}|\{\{\s*unsubscribe_url/i.test(html)) add('warn', 'Content', 'No unsubscribe link. Add a Footer block (it adds one automatically).');
  }
  // spam words
  const hay = (subject + ' ' + texts.join(' ')).toLowerCase();
  const hits = SPAM_WORDS.filter((w) => hay.includes(w));
  if (hits.length) add('warn', 'Spam', `Spam-trigger words found: ${hits.slice(0, 8).join(', ')}. A few are fine, but avoid piling them up.`);
  const words = hay.split(/\s+/).filter(Boolean).length;
  const imgs = (html.match(/<img\b/g) ?? []).length;
  if (imgs > 0 && words < 15) add('warn', 'Spam', 'Very little text compared with images. Image-heavy emails are more likely to be filtered and hurt accessibility.');
  return out;
}
