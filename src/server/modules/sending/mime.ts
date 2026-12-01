// MIME building / parsing, address helpers, html->text. Node built-ins only.
import { randomBytes } from 'node:crypto';

export interface Addr { email: string; name?: string }
export interface Attachment { filename: string; contentType: string; base64: string; cid?: string }

// ---------- header encoding ----------
const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);

/** RFC 2047 encode (UTF-8, B). Splits into multiple words on char boundaries. */
export function encodeWord(s: string): string {
  if (isAscii(s)) return s;
  const words: string[] = [];
  let cur = '';
  let curBytes = 0;
  for (const ch of s) {
    const n = Buffer.byteLength(ch);
    if (curBytes + n > 42) { words.push(cur); cur = ''; curBytes = 0; }
    cur += ch; curBytes += n;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

export function formatAddr(a: Addr): string {
  const name = (a.name ?? '').trim();
  if (!name) return a.email;
  if (isAscii(name)) {
    return /^[\w !#$%&'*+\-/=?^`{|}~]+$/.test(name) ? `${name} <${a.email}>` : `"${name.replace(/(["\\])/g, '\\$1')}" <${a.email}>`;
  }
  return `${encodeWord(name)} <${a.email}>`;
}

export function foldHeader(line: string): string {
  if (line.length <= 78 || line.includes('\r\n')) return line;
  const out: string[] = [];
  let cur = '';
  for (const tok of line.split(/(?<= )/)) {
    if (cur.length + tok.length > 76 && cur.trim()) { out.push(cur.replace(/ $/, '')); cur = ' '; }
    cur += tok;
  }
  out.push(cur);
  return out.join('\r\n');
}

export function qpEncode(s: string): string {
  const lines = s.replace(/\r\n|\r/g, '\n').split('\n');
  return lines.map((line) => {
    const bytes = Buffer.from(line, 'utf8');
    let out = '', cur = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      const enc = (b >= 33 && b <= 126 && b !== 61) || ((b === 32 || b === 9) && i < bytes.length - 1)
        ? String.fromCharCode(b) : '=' + b.toString(16).toUpperCase().padStart(2, '0');
      if (cur.length + enc.length > 75) { out += cur + '=\r\n'; cur = ''; }
      cur += enc;
    }
    return out + cur;
  }).join('\r\n');
}

export function qpDecodeToBuffer(s: string): Buffer {
  const t = s.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c === 61 && /^[0-9A-Fa-f]{2}$/.test(t.substr(i + 1, 2))) { out.push(parseInt(t.substr(i + 1, 2), 16)); i += 2; }
    else out.push(c & 0xff);
  }
  return Buffer.from(out);
}

const wrap76 = (b64: string) => b64.replace(/(.{76})/g, '$1\r\n').replace(/\r\n$/, '');
const boundary = (p: string) => `----=_${p}_${randomBytes(12).toString('hex')}`;

export interface BuildInput {
  from: Addr; to: Addr[]; cc?: Addr[]; replyTo?: string; subject: string;
  html?: string; text?: string; headers?: Record<string, string>; attachments?: Attachment[];
  messageId: string; date?: Date;
}

/** Build a complete RFC 5322 message (CRLF, 7-bit clean). Bcc is never written. */
export function buildMime(m: BuildInput): string {
  const h: string[] = [];
  const push = (k: string, v: string) => h.push(foldHeader(`${k}: ${v}`));
  push('From', formatAddr(m.from));
  push('To', m.to.map(formatAddr).join(', '));
  if (m.cc?.length) push('Cc', m.cc.map(formatAddr).join(', '));
  if (m.replyTo) push('Reply-To', m.replyTo);
  h.push(`Subject: ${encodeWord(m.subject ?? '')}`);
  push('Date', (m.date ?? new Date()).toUTCString().replace('GMT', '+0000'));
  push('Message-ID', `<${m.messageId}>`);
  push('MIME-Version', '1.0');
  const reserved = new Set(['from', 'to', 'cc', 'bcc', 'subject', 'date', 'message-id', 'mime-version', 'content-type', 'content-transfer-encoding', 'reply-to']);
  for (const [k, v] of Object.entries(m.headers ?? {})) {
    if (!/^[A-Za-z0-9-]+$/.test(k) || reserved.has(k.toLowerCase()) || k.startsWith('__')) continue;
    push(k, String(v).replace(/[\r\n]+/g, ' '));
  }

  const part = (type: string, body: string) =>
    `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${qpEncode(body)}`;
  const atts = m.attachments ?? [];
  const inline = atts.filter((a) => a.cid);
  const regular = atts.filter((a) => !a.cid);
  const attPart = (a: Attachment, inl: boolean) => {
    const fn = encodeWord(a.filename || 'file').replace(/\r\n /g, '');
    const fnq = `"${fn.replace(/(["\\])/g, '\\$1')}"`;
    return `Content-Type: ${a.contentType || 'application/octet-stream'}; name=${fnq}\r\n` +
      `Content-Transfer-Encoding: base64\r\n` +
      `Content-Disposition: ${inl ? 'inline' : 'attachment'}; filename=${fnq}\r\n` +
      (a.cid ? `Content-ID: <${a.cid}>\r\n` : '') + `\r\n${wrap76(a.base64.replace(/\s+/g, ''))}`;
  };
  const multi = (sub: string, parts: string[], b: string) =>
    `Content-Type: multipart/${sub}; boundary="${b}"\r\n\r\n` + parts.map((p) => `--${b}\r\n${p}\r\n`).join('') + `--${b}--`;

  let top: string;
  const hasHtml = !!m.html, hasText = !!m.text;
  let body: string;
  if (hasHtml && hasText) {
    let htmlBlock = part('text/html', m.html!);
    if (inline.length) htmlBlock = multi('related', [htmlBlock, ...inline.map((a) => attPart(a, true))], boundary('rel'));
    body = multi('alternative', [part('text/plain', m.text!), htmlBlock], boundary('alt'));
  } else if (hasHtml) {
    body = inline.length ? multi('related', [part('text/html', m.html!), ...inline.map((a) => attPart(a, true))], boundary('rel')) : part('text/html', m.html!);
  } else {
    body = part('text/plain', m.text ?? '');
  }
  top = regular.length ? multi('mixed', [body, ...regular.map((a) => attPart(a, false))], boundary('mix')) : body;
  return h.join('\r\n') + '\r\n' + top + '\r\n';
}

// ---------- parsing ----------
export function decodeWords(s: string): string {
  return s.replace(/(=\?[^?]+\?[bBqQ]\?[^?]*\?=)\s+(?==\?[^?]+\?[bBqQ]\?)/g, '$1').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_m, cs, enc, txt) => {
    try {
      const buf = enc.toLowerCase() === 'b' ? Buffer.from(txt, 'base64') : qpDecodeToBuffer(txt.replace(/_/g, ' '));
      return decodeCharset(buf, cs);
    } catch { return txt; }
  });
}

export function decodeCharset(buf: Buffer, charset?: string): string {
  const cs = (charset || 'utf-8').toLowerCase().replace(/^"|"$/g, '');
  if (cs === 'utf-8' || cs === 'utf8' || cs === 'us-ascii') return buf.toString('utf8');
  if (cs === 'latin1' || cs === 'iso-8859-1') return buf.toString('latin1');
  try { return new TextDecoder(cs).decode(buf); } catch { return buf.toString('utf8'); }
}

export function parseAddressList(s: string | undefined): Addr[] {
  if (!s) return [];
  const parts: string[] = [];
  let cur = '', q = false, angle = false;
  for (const ch of s) {
    if (ch === '"') q = !q;
    else if (!q && ch === '<') angle = true;
    else if (!q && ch === '>') angle = false;
    if (ch === ',' && !q && !angle) { parts.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  const out: Addr[] = [];
  for (const p of parts) {
    const t = p.trim();
    const m = /^(.*?)<\s*([^>\s]+)\s*>/.exec(t);
    if (m) {
      const name = decodeWords(m[1].trim().replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1'));
      out.push({ email: m[2].toLowerCase(), name: name || undefined });
    } else {
      const e = t.replace(/\(.*?\)/g, '').trim();
      if (/^[^\s@]+@[^\s@]+$/.test(e)) out.push({ email: e.toLowerCase() });
    }
  }
  return out;
}

export interface MimePart {
  headers: Record<string, string>;
  rawHeaders: [string, string][];
  type: string;               // lowercased content type
  params: Record<string, string>;
  body: Buffer;               // decoded (non multipart)
  children: MimePart[];
}

function parseHeaderBlock(block: string): [string, string][] {
  const out: [string, string][] = [];
  for (const line of block.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1][1] += ' ' + line.trim();
    else {
      const i = line.indexOf(':');
      if (i > 0) out.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
    }
  }
  return out;
}

export function parseParams(v: string): { value: string; params: Record<string, string> } {
  const segs = v.split(';');
  const params: Record<string, string> = {};
  const star: Record<string, string> = {};
  for (const seg of segs.slice(1)) {
    const i = seg.indexOf('=');
    if (i < 0) continue;
    const k = seg.slice(0, i).trim().toLowerCase();
    let val = seg.slice(i + 1).trim();
    if (val.startsWith('"')) val = val.slice(1, val.lastIndexOf('"') > 0 ? val.lastIndexOf('"') : undefined).replace(/\\(.)/g, '$1');
    if (k.endsWith('*')) star[k.slice(0, -1)] = val; else params[k] = val;
  }
  for (const [k, v2] of Object.entries(star)) { // RFC 2231 simple form: charset'lang'%xx
    const m = /^([^']*)'[^']*'(.*)$/.exec(v2);
    if (m) { try { params[k] = decodeCharset(Buffer.from(decodeURIComponent(m[2]), 'utf8'), 'utf-8'); } catch { params[k] = m[2]; } }
  }
  return { value: segs[0].trim().toLowerCase(), params };
}

export function parseMime(input: Buffer | string, depth = 0): MimePart {
  const s = typeof input === 'string' ? input : input.toString('latin1');
  let idx = s.search(/\r?\n\r?\n/);
  let headerBlock: string, bodyStr: string;
  if (idx < 0) { headerBlock = s; bodyStr = ''; }
  else { headerBlock = s.slice(0, idx); bodyStr = s.slice(idx).replace(/^\r?\n\r?\n/, ''); }
  const rawHeaders = parseHeaderBlock(headerBlock);
  const headers: Record<string, string> = {};
  for (const [k, v] of rawHeaders) { const lk = k.toLowerCase(); headers[lk] = lk in headers ? headers[lk] + ', ' + v : v; }
  const ct = parseParams(headers['content-type'] ?? 'text/plain; charset=us-ascii');
  const part: MimePart = { headers, rawHeaders, type: ct.value, params: ct.params, body: Buffer.alloc(0), children: [] };
  if (ct.value.startsWith('multipart/') && ct.params.boundary && depth < 12) {
    const b = '--' + ct.params.boundary;
    const chunks = bodyStr.split(b);
    for (let i = 1; i < chunks.length; i++) {
      let c = chunks[i];
      if (c.startsWith('--')) break; // closing delimiter
      c = c.replace(/^[ \t]*\r?\n/, '').replace(/\r?\n$/, '');
      part.children.push(parseMime(c, depth + 1));
    }
    return part;
  }
  const enc = (headers['content-transfer-encoding'] ?? '7bit').toLowerCase().trim();
  if (enc === 'base64') part.body = Buffer.from(bodyStr.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  else if (enc === 'quoted-printable') part.body = qpDecodeToBuffer(bodyStr);
  else part.body = Buffer.from(bodyStr, 'latin1');
  return part;
}

export interface ParsedMessage {
  headers: Record<string, string>;
  subject: string; from?: Addr; to: Addr[]; cc: Addr[]; replyTo?: Addr; date?: string; messageId?: string;
  text: string; html: string; attachments: Attachment[];
  parts: { headers: Record<string, string>; type: string; filename?: string; size: number }[];
}

export function parseMessage(raw: Buffer | string): ParsedMessage {
  const root = parseMime(raw);
  const h = root.headers;
  const dh = (k: string) => (h[k] ? decodeWords(h[k]) : '');
  const out: ParsedMessage = {
    headers: Object.fromEntries(Object.entries(h).map(([k, v]) => [k, decodeWords(v)])),
    subject: dh('subject'), from: parseAddressList(h['from'])[0], to: parseAddressList(h['to']), cc: parseAddressList(h['cc']),
    replyTo: parseAddressList(h['reply-to'])[0], date: h['date'], messageId: h['message-id'],
    text: '', html: '', attachments: [], parts: [],
  };
  const walk = (p: MimePart) => {
    if (p.children.length) { p.children.forEach(walk); return; }
    const disp = parseParams(p.headers['content-disposition'] ?? '');
    const filename = disp.params.filename ? decodeWords(disp.params.filename) : p.params.name ? decodeWords(p.params.name) : undefined;
    const isAtt = disp.value === 'attachment' || (!!filename && !p.type.startsWith('text/')) || (!p.type.startsWith('text/') && !p.type.startsWith('multipart/'));
    out.parts.push({ headers: p.headers, type: p.type, filename, size: p.body.length });
    if (!isAtt && p.type === 'text/plain' && !(disp.value === 'attachment')) {
      const t = decodeCharset(p.body, p.params.charset).replace(/\r\n/g, '\n');
      out.text += (out.text ? '\n' : '') + t;
    } else if (!isAtt && p.type === 'text/html') {
      out.html += (out.html ? '\n' : '') + decodeCharset(p.body, p.params.charset).replace(/\r\n/g, '\n');
    } else {
      const cid = p.headers['content-id']?.replace(/^<|>$/g, '').trim();
      out.attachments.push({ filename: filename ?? (cid ? `inline-${cid}` : 'attachment'), contentType: p.type, base64: p.body.toString('base64'), cid: cid || undefined });
    }
  };
  walk(root);
  return out;
}

// ---------- html -> text ----------
export function htmlToText(html: string): string {
  let t = html
    .replace(/<(head|style|script|title)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<a\b[^>]*?href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_m, _q, href, inner) => {
      const txt = inner.replace(/<[^>]+>/g, '').trim();
      if (!txt || /^(#|mailto:|tel:)/i.test(href)) return txt;
      return txt === href ? txt : `${txt} (${href})`;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h[1-6]|li|table|ul|ol|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<img[^>]*?alt\s*=\s*(["'])(.*?)\1[^>]*>/gi, '$2')
    .replace(/<[^>]+>/g, '');
  t = t.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
  return t.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
