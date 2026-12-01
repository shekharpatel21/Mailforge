// Mailjet-compatible template language: parser + evaluator. Never throws; errors are collected.
import { esc } from '../../core/util.ts';

type Expr =
  | { k: 'lit'; v: any }
  | { k: 'ref'; path: string; data: boolean }
  | { k: 'not'; e: Expr }
  | { k: 'bin'; op: string; a: Expr; b: Expr };

type Node =
  | { t: 'text'; v: string }
  | { t: 'out'; kind: 'var' | 'data' | 'special' | 'bare'; path: string; hasDef: boolean; def: any; filters: { name: string; args: any[] }[]; line: number; raw: string }
  | { t: 'if'; branches: { cond: Expr; body: Node[] }[]; els: Node[] | null }
  | { t: 'for'; name: string; iter: Expr; body: Node[]; line: number };

export interface LangResult { out: string; errors: string[] }
interface CompiledT { nodes: Node[]; errors: string[] }

const SPECIALS = new Set(['unsubscribe', 'view_in_browser', 'email', 'name', 'campaign_name', 'campaign_id', 'preheader']);
const BAD = new Set(['__proto__', 'constructor', 'prototype']);

// ---------- helpers ----------
function splitTop(s: string, ch: string): string[] {
  const out: string[] = []; let cur = ''; let q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === '\\' && i + 1 < s.length) { cur += s[++i]; } else if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === ch) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}
function parseLiteral(t: string): any {
  t = t.trim();
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0]) return t.slice(1, -1).replace(/\\(["'\\])/g, '$1');
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t === 'true') return true;
  if (t === 'false') return false;
  return t;
}
const lineOf = (src: string, idx: number) => { let n = 1; for (let i = 0; i < idx; i++) if (src.charCodeAt(i) === 10) n++; return n; };

// ---------- expression parser ----------
interface Tok { t: 'str' | 'num' | 'op' | 'word'; v: string }
function tokenize(s: string): Tok[] | string {
  const toks: Tok[] = []; let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1; let v = '';
      while (j < s.length && s[j] !== c) { if (s[j] === '\\' && j + 1 < s.length) j++; v += s[j]; j++; }
      if (j >= s.length) return 'unterminated string';
      toks.push({ t: 'str', v }); i = j + 1; continue;
    }
    const two = s.slice(i, i + 2);
    if (['==', '!=', '>=', '<=', '&&', '||'].includes(two)) { toks.push({ t: 'op', v: two }); i += 2; continue; }
    if ('<>()!'.includes(c)) { toks.push({ t: 'op', v: c }); i++; continue; }
    const m = /^-?\d+(\.\d+)?/.exec(s.slice(i));
    if (m) { toks.push({ t: 'num', v: m[0] }); i += m[0].length; continue; }
    const w = /^[A-Za-z_][\w.:]*/.exec(s.slice(i));
    if (w) { toks.push({ t: 'word', v: w[0] }); i += w[0].length; continue; }
    return `unexpected character "${c}"`;
  }
  return toks;
}
function parseExpr(src: string): { e?: Expr; err?: string } {
  const toks = tokenize(src);
  if (typeof toks === 'string') return { err: toks };
  let p = 0;
  const peek = () => toks[p];
  const isW = (v: string) => peek()?.t === 'word' && peek().v.toLowerCase() === v;
  const isO = (v: string) => peek()?.t === 'op' && peek().v === v;
  const fail = (m: string): never => { throw new Error(m); };
  function primary(): Expr {
    const t = toks[p++];
    if (!t) return fail('unexpected end of expression');
    if (t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'num') return { k: 'lit', v: Number(t.v) };
    if (t.t === 'op' && t.v === '(') { const e = or(); if (!isO(')')) fail('missing )'); p++; return e; }
    if (t.t === 'word') {
      const lw = t.v.toLowerCase();
      if (lw === 'true') return { k: 'lit', v: true };
      if (lw === 'false') return { k: 'lit', v: false };
      if (lw === 'null' || lw === 'none' || lw === 'nil') return { k: 'lit', v: null };
      let path = t.v; let data = false;
      if (/^var:/i.test(path)) path = path.slice(4); else if (/^data:/i.test(path)) { path = path.slice(5); data = true; }
      return { k: 'ref', path, data };
    }
    return fail(`unexpected "${t.v}"`);
  }
  function cmp(): Expr {
    const a = primary();
    let neg = false;
    const save = p;
    if (isW('not') && toks[p + 1]?.t === 'word' && ['in', 'contains'].includes(toks[p + 1].v.toLowerCase())) { neg = true; p++; }
    const t = peek();
    if (t && ((t.t === 'op' && ['==', '!=', '>', '<', '>=', '<='].includes(t.v)) || (t.t === 'word' && ['contains', 'in'].includes(t.v.toLowerCase())))) {
      p++;
      const b = primary();
      const e: Expr = { k: 'bin', op: t.v.toLowerCase(), a, b };
      return neg ? { k: 'not', e } : e;
    }
    p = save;
    return a;
  }
  function not(): Expr { if (isW('not') || isO('!')) { p++; return { k: 'not', e: not() }; } return cmp(); }
  function and(): Expr { let a = not(); while (isW('and') || isO('&&')) { p++; a = { k: 'bin', op: 'and', a, b: not() }; } return a; }
  function or(): Expr { let a = and(); while (isW('or') || isO('||')) { p++; a = { k: 'bin', op: 'or', a, b: and() }; } return a; }
  try {
    if (!toks.length) return { err: 'empty expression' };
    const e = or();
    if (p < toks.length) return { err: `unexpected "${toks[p].v}"` };
    return { e };
  } catch (e: any) { return { err: e.message }; }
}

// ---------- parser ----------
export function compile(src: string): CompiledT {
  const errors: string[] = [];
  const root: Node[] = [];
  type Frame = { kind: 'root' | 'if' | 'for'; list: Node[]; node?: any; branch?: { cond: Expr; body: Node[] } };
  const stack: Frame[] = [{ kind: 'root', list: root }];
  const top = () => stack[stack.length - 1];
  const re = /\{\{([\s\S]*?)\}\}|\[\[((?:data|var):[\s\S]*?)\]\]|\{%([\s\S]*?)%\}/g;
  let last = 0; let m: RegExpExecArray | null;
  const text = (s: string) => { if (s) top().list.push({ t: 'text', v: s }); };
  while ((m = re.exec(src))) {
    text(src.slice(last, m.index));
    last = m.index + m[0].length;
    const line = lineOf(src, m.index);
    if (m[3] !== undefined) {
      const body = m[3].trim();
      const kw = /^(\w+)/.exec(body)?.[1]?.toLowerCase();
      const rest = body.slice(kw?.length ?? 0).trim();
      if (kw === 'if') {
        const r = parseExpr(rest);
        if (r.err) { errors.push(`line ${line}: invalid condition "${rest}" (${r.err})`); }
        const branch = { cond: r.e ?? ({ k: 'lit', v: false } as Expr), body: [] as Node[] };
        const node: Node = { t: 'if', branches: [branch], els: null };
        top().list.push(node);
        stack.push({ kind: 'if', list: branch.body, node, branch });
      } else if (kw === 'elseif' || kw === 'elif' || kw === 'else') {
        const f = top();
        if (f.kind !== 'if') { errors.push(`line ${line}: unexpected {% ${kw} %} without matching if`); continue; }
        if (kw === 'else') { f.node.els = []; f.list = f.node.els; }
        else {
          if (f.node.els) errors.push(`line ${line}: elseif after else`);
          const r = parseExpr(rest);
          if (r.err) errors.push(`line ${line}: invalid condition "${rest}" (${r.err})`);
          const branch = { cond: r.e ?? ({ k: 'lit', v: false } as Expr), body: [] as Node[] };
          f.node.branches.push(branch); f.list = branch.body;
        }
      } else if (kw === 'endif') {
        if (top().kind !== 'if') errors.push(`line ${line}: unexpected {% endif %}`); else stack.pop();
      } else if (kw === 'for') {
        const fm = /^(\w+)\s+in\s+([\s\S]+)$/.exec(rest);
        if (!fm) { errors.push(`line ${line}: invalid for loop "${rest}"`); const node: Node = { t: 'for', name: '_', iter: { k: 'lit', v: [] }, body: [], line }; top().list.push(node); stack.push({ kind: 'for', list: node.body, node }); continue; }
        const r = parseExpr(fm[2]);
        if (r.err) errors.push(`line ${line}: invalid loop source "${fm[2]}" (${r.err})`);
        const node: Node = { t: 'for', name: fm[1], iter: r.e ?? { k: 'lit', v: [] }, body: [], line };
        top().list.push(node); stack.push({ kind: 'for', list: node.body, node });
      } else if (kw === 'endfor') {
        if (top().kind !== 'for') errors.push(`line ${line}: unexpected {% endfor %}`); else stack.pop();
      } else errors.push(`line ${line}: unknown tag "{% ${body} %}"`);
      continue;
    }
    const legacy = m[2] !== undefined;
    const body = (legacy ? m[2] : m[1]).trim();
    const parts = splitTop(body, '|');
    const head = parts[0].trim();
    const hm = /^(var|data):([\s\S]*)$/i.exec(head);
    let node: Node | null = null;
    if (hm) {
      const segs = splitTop(hm[2], ':');
      const path = segs[0].trim();
      if (!path || !/^[\w.\-\[\]]+$/.test(path)) { errors.push(`line ${line}: invalid variable name in "${m[0]}"`); continue; }
      const hasDef = segs.length > 1;
      node = { t: 'out', kind: hm[1].toLowerCase() as any, path, hasDef, def: hasDef ? parseLiteral(segs.slice(1).join(':')) : undefined, filters: [], line, raw: m[0] };
    } else if (!legacy && SPECIALS.has(head.toLowerCase())) {
      node = { t: 'out', kind: 'special', path: head.toLowerCase(), hasDef: false, def: undefined, filters: [], line, raw: m[0] };
    } else if (!legacy && /^[A-Za-z_][\w.]*$/.test(head)) {
      node = { t: 'out', kind: 'bare', path: head, hasDef: false, def: undefined, filters: [], line, raw: m[0] };
    } else if (!legacy && /^(var|data)\b/i.test(head)) {
      errors.push(`line ${line}: malformed expression "${m[0]}"`); continue;
    } else { text(m[0]); continue; } // not ours: leave literal (e.g. CSS/JS braces)
    for (const f of parts.slice(1)) {
      const fs = splitTop(f, ':');
      const name = fs[0].trim().toLowerCase();
      if (!name) { errors.push(`line ${line}: empty filter in "${m[0]}"`); continue; }
      node.filters.push({ name, args: fs.slice(1).map(parseLiteral) });
    }
    top().list.push(node);
  }
  text(src.slice(last));
  while (stack.length > 1) {
    const f = stack.pop()!;
    errors.push(`unclosed {% ${f.kind === 'if' ? 'if' : 'for'} %} block (missing {% end${f.kind} %})`);
  }
  return { nodes: root, errors };
}

const cache = new Map<string, CompiledT>();
function compiled(src: string): CompiledT {
  let c = cache.get(src);
  if (!c) {
    c = compile(src);
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
    cache.set(src, c);
  }
  return c;
}

// ---------- evaluator ----------
interface State { vars: any; scopes: Record<string, any>[]; errors: string[]; escape: boolean; budget: number; size: number }

function walk(obj: any, parts: string[]): { found: boolean; v: any } {
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined || BAD.has(p)) return { found: false, v: undefined };
    if (typeof cur !== 'object' && typeof cur !== 'string') return { found: false, v: undefined };
    if (typeof cur === 'string') { if (p === 'length') { cur = cur.length; continue; } return { found: false, v: undefined }; }
    if (!Object.prototype.hasOwnProperty.call(cur, p)) { if (Array.isArray(cur) && p === 'length') { cur = cur.length; continue; } return { found: false, v: undefined }; }
    cur = cur[p];
  }
  return { found: cur !== undefined, v: cur };
}
function lookup(st: State, path: string, data: boolean): { found: boolean; v: any } {
  const parts = path.replace(/\[(\w+)\]/g, '.$1').split('.').filter((x) => x !== '');
  if (!parts.length) return { found: false, v: undefined };
  if (!data) {
    for (let i = st.scopes.length - 1; i >= 0; i--) {
      if (Object.prototype.hasOwnProperty.call(st.scopes[i], parts[0])) return walk(st.scopes[i], parts);
    }
  }
  const v = st.vars ?? {};
  if (data) {
    for (const base of [v.data, v.props, v]) { if (base && typeof base === 'object') { const r = walk(base, parts); if (r.found) return r; } }
    return { found: false, v: undefined };
  }
  return walk(v, parts);
}
const toStr = (v: any): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(toStr).join(', ');
  if (typeof v === 'object') { try { return JSON.stringify(v); } catch { return ''; } }
  return String(v);
};
const truthy = (v: any) => !(v === null || v === undefined || v === false || v === 0 || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'string' && v.toLowerCase() === 'false'));
const numish = (v: any) => (typeof v === 'number' ? true : typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)));
function looseEq(a: any, b: any): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (numish(a) && numish(b)) return Number(a) === Number(b);
  if (typeof a === 'boolean' || typeof b === 'boolean') return truthy(a) === truthy(b) && (typeof a === 'boolean' && typeof b === 'boolean' ? true : String(a).toLowerCase() === String(b).toLowerCase());
  return toStr(a) === toStr(b);
}
function evalExpr(e: Expr, st: State, quiet = true): any {
  switch (e.k) {
    case 'lit': return e.v;
    case 'ref': { const r = lookup(st, e.path, e.data); return r.v; }
    case 'not': return !truthy(evalExpr(e.e, st));
    case 'bin': {
      if (e.op === 'and') return truthy(evalExpr(e.a, st)) && truthy(evalExpr(e.b, st));
      if (e.op === 'or') return truthy(evalExpr(e.a, st)) || truthy(evalExpr(e.b, st));
      const a = evalExpr(e.a, st), b = evalExpr(e.b, st);
      switch (e.op) {
        case '==': return looseEq(a, b);
        case '!=': return !looseEq(a, b);
        case '>': case '<': case '>=': case '<=': {
          let x: any = a, y: any = b;
          if (numish(a) && numish(b)) { x = Number(a); y = Number(b); }
          else { x = toStr(a); y = toStr(b); }
          if (a === undefined || a === null || b === undefined || b === null) return false;
          return e.op === '>' ? x > y : e.op === '<' ? x < y : e.op === '>=' ? x >= y : x <= y;
        }
        case 'contains': return Array.isArray(a) ? a.some((x) => looseEq(x, b)) : toStr(a).toLowerCase().includes(toStr(b).toLowerCase());
        case 'in': return Array.isArray(b) ? b.some((x) => looseEq(x, a)) : (b && typeof b === 'object') ? Object.prototype.hasOwnProperty.call(b, toStr(a)) : toStr(b).toLowerCase().includes(toStr(a).toLowerCase());
      }
    }
  }
  return undefined;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function toDate(v: any): Date | null {
  if (v instanceof Date) return isNaN(+v) ? null : v;
  if (v === null || v === undefined || v === '') return null;
  if (v === 'now') return new Date();
  if (typeof v === 'number' || (typeof v === 'string' && /^\d{9,13}$/.test(v))) { const n = Number(v); return new Date(n < 1e11 ? n * 1000 : n); }
  let s = String(v);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) s = s.replace(' ', 'T') + 'Z';
  const d = new Date(s);
  return isNaN(+d) ? null : d;
}
export function strftime(d: Date, f: string): string {
  const p2 = (n: number) => String(n).padStart(2, '0');
  return f.replace(/%([YymdeHMSBbAaIpjZ%])/g, (_m, c) => {
    switch (c) {
      case 'Y': return String(d.getUTCFullYear()); case 'y': return p2(d.getUTCFullYear() % 100);
      case 'm': return p2(d.getUTCMonth() + 1); case 'd': return p2(d.getUTCDate()); case 'e': return String(d.getUTCDate());
      case 'H': return p2(d.getUTCHours()); case 'M': return p2(d.getUTCMinutes()); case 'S': return p2(d.getUTCSeconds());
      case 'I': return p2(d.getUTCHours() % 12 || 12); case 'p': return d.getUTCHours() < 12 ? 'AM' : 'PM';
      case 'B': return MONTHS[d.getUTCMonth()]; case 'b': return MONTHS[d.getUTCMonth()].slice(0, 3);
      case 'A': return DAYS[d.getUTCDay()]; case 'a': return DAYS[d.getUTCDay()].slice(0, 3);
      case 'j': return String(Math.floor((+d - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000)).padStart(3, '0');
      case 'Z': return 'UTC'; case '%': return '%';
    }
    return '';
  });
}
function applyFilter(v: any, f: { name: string; args: any[] }, st: State, line: number, ctl: { safe: boolean }): any {
  const a = f.args;
  switch (f.name) {
    case 'upper': case 'uppercase': return toStr(v).toUpperCase();
    case 'lower': case 'lowercase': return toStr(v).toLowerCase();
    case 'title': return toStr(v).toLowerCase().replace(/(^|[\s\-_'])([a-z\u00e0-\u024f])/g, (_m, p, c) => p + c.toUpperCase());
    case 'capitalize': { const s = toStr(v); return s.charAt(0).toUpperCase() + s.slice(1); }
    case 'trim': return toStr(v).trim();
    case 'default': return (v === undefined || v === null || v === '') ? (a[0] ?? '') : v;
    case 'escape': case 'e': ctl.safe = true; return esc(toStr(v));
    case 'raw': case 'safe': ctl.safe = true; return v;
    case 'length': return Array.isArray(v) ? v.length : toStr(v).length;
    case 'truncate': { const s = toStr(v); const n = Number(a[0] ?? 100); return s.length > n ? s.slice(0, n) + (a[1] ?? '...') : s; }
    case 'round': { const n = Number(v); return isNaN(n) ? v : Number(n.toFixed(Number(a[0] ?? 0))); }
    case 'number': { const n = Number(v); return isNaN(n) ? v : n.toLocaleString('en-US', { minimumFractionDigits: Number(a[0] ?? 0), maximumFractionDigits: Number(a[0] ?? 2) }); }
    case 'join': return Array.isArray(v) ? v.map(toStr).join(a[0] ?? ', ') : toStr(v);
    case 'date': { const d = toDate(v); return d ? strftime(d, String(a[0] ?? '%Y-%m-%d')) : ''; }
    default: st.errors.push(`line ${line}: unknown filter "${f.name}"`); return v;
  }
}

function run(nodes: Node[], st: State, out: string[]) {
  for (const n of nodes) {
    if (st.size > st.budget) return;
    if (n.t === 'text') { out.push(n.v); st.size += n.v.length; continue; }
    if (n.t === 'out') {
      let v: any; let found = true;
      if (n.kind === 'bare') {
        const first = n.path.split('.')[0];
        if (!st.scopes.some((sc) => Object.prototype.hasOwnProperty.call(sc, first))) { out.push(n.raw); st.size += n.raw.length; continue; }
      }
      if (n.kind === 'special') {
        const r = lookup(st, n.path, false);
        if (!r.found && (n.path === 'unsubscribe' || n.path === 'view_in_browser')) { out.push(n.raw); st.size += n.raw.length; continue; } // resolved later by sending
        v = r.v; found = r.found;
      } else {
        const r = lookup(st, n.path, n.kind === 'data');
        v = r.v; found = r.found && v !== null;
        if (!found && n.hasDef) v = n.def;
        else if (!found) { if (!r.found) st.errors.push(`line ${n.line}: undefined variable "${n.path}"`); v = ''; }
      }
      if (n.hasDef && (v === '' || v === null || v === undefined)) v = n.def;
      const ctl = { safe: n.kind === 'special' && (n.path === 'unsubscribe' || n.path === 'view_in_browser') };
      for (const f of n.filters) v = applyFilter(v, f, st, n.line, ctl);
      let s = toStr(v);
      if (st.escape && !ctl.safe) s = esc(s);
      out.push(s); st.size += s.length; continue;
    }
    if (n.t === 'if') {
      let done = false;
      for (const b of n.branches) { if (truthy(evalExpr(b.cond, st))) { run(b.body, st, out); done = true; break; } }
      if (!done && n.els) run(n.els, st, out);
      continue;
    }
    if (n.t === 'for') {
      let it = evalExpr(n.iter, st);
      if (it && typeof it === 'object' && !Array.isArray(it)) it = Object.values(it);
      if (typeof it === 'number' && it > 0) it = Array.from({ length: Math.min(it, 1000) }, (_x, i) => i + 1);
      if (!Array.isArray(it)) { if (it !== undefined && it !== null && it !== '') st.errors.push(`line ${n.line}: "${n.name}" loop source is not a list`); continue; }
      const len = Math.min(it.length, 5000);
      for (let i = 0; i < len; i++) {
        st.scopes.push({ [n.name]: it[i], loop: { index: i + 1, index0: i, first: i === 0, last: i === len - 1, length: len } });
        run(n.body, st, out);
        st.scopes.pop();
        if (st.size > st.budget) break;
      }
    }
  }
}

/** Render a template-language string. Never throws. */
export function renderString(src: string, vars: Record<string, any>, opts: { escape?: boolean } = {}): LangResult {
  const st: State = { vars: vars ?? {}, scopes: [], errors: [], escape: !!opts.escape, budget: 8_000_000, size: 0 };
  try {
    const c = compiled(String(src ?? ''));
    const out: string[] = [];
    run(c.nodes, st, out);
    if (st.size > st.budget) st.errors.push('output too large; truncated');
    return { out: out.join(''), errors: [...c.errors, ...[...new Set(st.errors)]] };
  } catch (e: any) {
    return { out: String(src ?? ''), errors: [`render failure: ${e?.message ?? e}`] };
  }
}

/** Evaluate a bare condition expression (used by dynamic sections / tests). */
export function evalCondition(expr: string, vars: Record<string, any>): boolean {
  const r = parseExpr(expr);
  if (!r.e) return false;
  return truthy(evalExpr(r.e, { vars, scopes: [], errors: [], escape: false, budget: 1e6, size: 0 }));
}
export function syntaxErrors(src: string): string[] { return compile(src).errors; }
