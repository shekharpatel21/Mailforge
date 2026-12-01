// CSV import helpers shared by the server and the browser UI (no Node-only APIs, no deps).

/** Turn uploaded file bytes into text. Handles UTF-8 (with/without BOM), UTF-16 (Excel "Unicode Text") and Windows-1252 (Excel "CSV" on Windows). */
export function decodeCsvBytes(bytes: Uint8Array): string {
  const b = bytes;
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04)
    throw new Error('This is an Excel workbook (.xlsx), not a CSV. In Excel choose File > Save As > "CSV UTF-8 (Comma delimited)" and upload that file.');
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0)
    throw new Error('This is an old Excel file (.xls), not a CSV. In Excel choose File > Save As > "CSV UTF-8 (Comma delimited)" and upload that file.');
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder('utf-8').decode(b.subarray(3));
  // UTF-16 without BOM: lots of zero bytes in odd (LE) or even (BE) positions
  const n = Math.min(b.length, 2000); let oddZero = 0, evenZero = 0;
  for (let i = 0; i < n; i++) if (b[i] === 0) { if (i % 2) oddZero++; else evenZero++; }
  if (n > 3 && oddZero > n / 4) return new TextDecoder('utf-16le').decode(b);
  if (n > 3 && evenZero > n / 4) return new TextDecoder('utf-16be').decode(b);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
  catch { try { return new TextDecoder('windows-1252').decode(b); } catch { return new TextDecoder('utf-8').decode(b); } }
}

/** RFC 4180 parser that also returns the file line number where each row starts. */
export function parseCsvWithLines(input: string): { rows: string[][]; lines: number[] } {
  let s = input.replace(/^﻿/, '').replace(/\u0000/g, '');
  let line = 1;
  // Excel's "sep=;" hint line
  const sep = /^sep=(.)\r?\n/i.exec(s);
  let delim: string;
  if (sep) { delim = sep[1]; s = s.slice(sep[0].length); line = 2; }
  else delim = detectDelimiter(s);
  const rows: string[][] = []; const lines: number[] = [];
  let row: string[] = []; let cell = ''; let inQ = false; let rowLine = line;
  const endRow = () => {
    row.push(cell); cell = '';
    if (row.some((x) => x.trim() !== '')) { rows.push(row); lines.push(rowLine); }
    row = []; rowLine = line;
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
      else { if (ch === '\n') line++; cell += ch; }
      continue;
    }
    if (ch === '"' && cell.trim() === '') { cell = ''; inQ = true; continue; }
    if (ch === delim) { row.push(cell); cell = ''; continue; }
    if (ch === '\r') { if (s[i + 1] === '\n') i++; line++; endRow(); continue; }
    if (ch === '\n') { line++; endRow(); continue; }
    cell += ch;
  }
  if (cell !== '' || row.length) endRow();
  return { rows, lines };
}

export function parseCsv(input: string): string[][] { return parseCsvWithLines(input).rows; }

function detectDelimiter(s: string): string {
  // look at the first few lines (outside quotes) and pick the most frequent of , ; tab |
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0, '|': 0 };
  let q = false; let lines = 0;
  for (let i = 0; i < s.length && i < 20000 && lines < 10; i++) {
    const ch = s[i];
    if (ch === '"') q = !q;
    else if (!q && ch === '\n') lines++;
    else if (!q && ch in counts) counts[ch]++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ',';
}

const ZW = /[​-‍⁠﻿]/g;
const EMAIL_IN_TEXT = /[^\s@<>"',;:()[\]{}|\\/]+@[^\s@<>"',;:()[\]{}|\\/]+\.[^\s@<>"',;:()[\]{}|\\/]+/;
const IS_EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Pull one email address out of a messy cell: "Ravi <ravi@x.com>", "mailto:a@b.com", "a@b.com; c@d.com", invisible spaces. */
export function extractEmail(v: unknown): string {
  const s = String(v ?? '').replace(ZW, '').replace(/ /g, ' ').trim();
  const m = EMAIL_IN_TEXT.exec(s);
  return m ? m[0].replace(/\.+$/, '').toLowerCase() : s.toLowerCase();
}
const looksLikeEmail = (v: unknown) => IS_EMAIL.test(extractEmail(v));

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');
const EMAIL_LABELS = new Set(['email', 'emails', 'emailaddress', 'emailid', 'mail', 'mailid', 'mailaddress', 'emailaddresses', 'contactemail', 'primaryemail', 'workemail', 'businessemail', 'emailaddr']);
const NAME_LABELS = new Set(['name', 'fullname', 'contactname', 'customername', 'clientname', 'displayname', 'person', 'contact']);
const FIRST_LABELS = new Set(['firstname', 'first', 'fname', 'givenname', 'forename']);
const LAST_LABELS = new Set(['lastname', 'last', 'lname', 'surname', 'familyname']);
const SERIAL_LABELS = new Set(['srno', 'sno', 'slno', 'serialno', 'serial', 'sr', 'sl', 'rowno', 'no']);
const STATUS_LABELS = new Set(['status', 'subscriptionstatus', 'emailstatus', 'subscribed']);
const isEmailLabel = (h: string) => { const n = norm(h); return EMAIL_LABELS.has(n) || /^e?mail(s|id|address|addr)?\d*$/.test(n); };

/**
 * Make a header usable as a property name that templates can use ({{data:Phone_No}}):
 * letters, digits and _ only, starting with a letter or _. "Company (Name)" -> "Company_Name".
 */
export function cleanPropName(h: string, i = 0): string {
  let s = String(h ?? '').replace(ZW, '').replace(/[^A-Za-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!s) return `column_${i + 1}`;
  if (/^\d/.test(s)) s = '_' + s;
  return s.slice(0, 64);
}

/** Existing property that a header refers to (case-insensitive, ignoring spaces/punctuation), else the clean new name. */
export function resolvePropName(h: string, existing: string[], i = 0): string {
  const clean = cleanPropName(h, i).toLowerCase();
  return existing.find((x) => x.toLowerCase() === String(h).trim().toLowerCase()) ?? existing.find((x) => cleanPropName(x).toLowerCase() === clean) ?? cleanPropName(h, i);
}

export type PreparedCsv = { header: string[]; data: string[][]; lines: number[]; headerLine: number; headerless: boolean };

/**
 * Find the header row (skips title rows above it, detects files with no header at all),
 * and give every column a unique, non-empty name.
 */
export function prepareCsv(rows: string[][], lines?: number[]): PreparedCsv {
  const ln = lines ?? rows.map((_, i) => i + 1);
  if (!rows.length) return { header: [], data: [], lines: [], headerLine: 0, headerless: false };
  let h = -1;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    if (rows[i].some((c) => isEmailLabel(c)) && !rows[i].some((c) => looksLikeEmail(c))) { h = i; break; }
  }
  let header: string[]; let data: string[][]; let dataLines: number[]; let headerless = false; let headerLine = 0;
  if (h >= 0) { header = rows[h]; data = rows.slice(h + 1); dataLines = ln.slice(h + 1); headerLine = ln[h]; }
  else if (rows[0].some((c) => looksLikeEmail(c))) {
    // no header row: the file starts with data
    headerless = true;
    const width = Math.max(...rows.slice(0, 50).map((r) => r.length));
    const emailCol = rows[0].findIndex((c) => looksLikeEmail(c));
    header = Array.from({ length: width }, (_, i) => (i === emailCol ? 'Email' : `Column ${i + 1}`));
    data = rows; dataLines = ln;
  } else { header = rows[0]; data = rows.slice(1); dataLines = ln.slice(1); headerLine = ln[0]; }
  // unique, non-empty header names
  const seen = new Map<string, number>();
  header = header.map((x, i) => {
    let name = String(x ?? '').replace(ZW, '').replace(/\s+/g, ' ').trim() || `Column ${i + 1}`;
    const k = name.toLowerCase(); const n = (seen.get(k) ?? 0) + 1; seen.set(k, n);
    if (n > 1) name = `${name} ${n}`;
    return name;
  });
  return { header, data, lines: dataLines, headerLine, headerless };
}

/** Guess where each column should go. `existingProps` = property names already defined in the account. */
export function guessMapping(p: PreparedCsv, existingProps: string[] = []): Record<string, string> {
  const m: Record<string, string> = {};
  let hasEmail = false, hasName = false, hasStatus = false;
  const sample = p.data.slice(0, 200);
  p.header.forEach((h, j) => {
    const n = norm(h);
    let t: string;
    if (!hasEmail && isEmailLabel(h)) { t = 'email'; hasEmail = true; }
    else if (!hasName && NAME_LABELS.has(n)) { t = 'name'; hasName = true; }
    else if (FIRST_LABELS.has(n)) t = 'firstname';
    else if (LAST_LABELS.has(n)) t = 'lastname';
    else if (!hasStatus && STATUS_LABELS.has(n)) { t = 'status'; hasStatus = true; }
    else if (SERIAL_LABELS.has(n) || !sample.some((r) => String(r[j] ?? '').trim() !== '')) t = ''; // row numbers and empty columns: skip
    else t = 'prop:' + resolvePropName(h, existingProps, j);
    m[h] = t;
  });
  if (!hasEmail) {
    // no header says "email": pick the column whose values are mostly email addresses
    const sample = p.data.slice(0, 50);
    let best = -1, bestScore = 0;
    p.header.forEach((_, j) => {
      const vals = sample.map((r) => r[j]).filter((v) => v !== undefined && String(v).trim() !== '');
      const score = vals.length ? vals.filter(looksLikeEmail).length / vals.length : 0;
      if (score > bestScore) { bestScore = score; best = j; }
    });
    if (best >= 0 && bestScore >= 0.5) m[p.header[best]] = 'email';
  }
  return m;
}

/** Map common status words to Mailforge statuses. Returns undefined for blank/unknown values. */
export function normalizeStatus(v: unknown): string | undefined {
  const s = String(v ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (!s) return undefined;
  if (['active', 'subscribed', 'subscriber', 'yes', 'y', 'true', '1', 'optin', 'optedin', 'confirmed', 'valid'].includes(s)) return 'active';
  if (['unsubscribed', 'unsubscribe', 'unsub', 'optout', 'optedout', 'no', 'n', 'false', '0', 'excluded'].includes(s)) return 'unsubscribed';
  if (['bounced', 'bounce', 'hardbounce', 'hardbounced', 'invalid'].includes(s)) return 'bounced';
  if (['blocked', 'blacklisted', 'blocklisted', 'spam', 'complained', 'suppressed'].includes(s)) return 'blocked';
  if (['pending', 'unconfirmed', 'waiting'].includes(s)) return 'pending';
  return undefined;
}

function safeCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // neutralise spreadsheet formula injection
  if (/^[=@\t\r]/.test(s) || (/^[+-]/.test(s) && !/^[+-]?[\d.\s()-]+$/.test(s))) s = "'" + s;
  return /[",\r\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export function toCsv(rows: unknown[][]): string {
  return rows.map((r) => r.map(safeCell).join(',')).join('\r\n') + '\r\n';
}
