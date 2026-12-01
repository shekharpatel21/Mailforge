import { HttpError } from '../../core/types.ts';
import type { Segment, SegmentCondition, ContactRow } from '../../core/types.ts';
import type { DB } from '../../core/db.ts';

export const CMPS = new Set(['eq', 'neq', 'contains', 'not_contains', 'starts', 'ends', 'gt', 'gte', 'lt', 'lte', 'exists', 'not_exists', 'in_list', 'not_in_list']);
export const ENGAGEMENT_CMPS = new Set(['opened_last_days', 'clicked_last_days', 'not_opened_last_days', 'not_clicked_last_days', 'received_last_days']);
const BASE_FIELDS = new Set(['email', 'name', 'status', 'created_at', 'updated_at', 'list', 'engagement']);

const isGroup = (x: any): x is Segment => x && typeof x === 'object' && Array.isArray(x.conditions);

export function validateRules(r: any, path = 'rules'): Segment {
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new HttpError(400, `${path} must be an object`);
  const op = r.op ?? 'and';
  if (op !== 'and' && op !== 'or') throw new HttpError(400, `${path}.op must be and|or`);
  if (!Array.isArray(r.conditions ?? [])) throw new HttpError(400, `${path}.conditions must be an array`);
  const conditions = (r.conditions ?? []).map((c: any, i: number) => {
    const p = `${path}.conditions[${i}]`;
    if (c && typeof c === 'object' && 'conditions' in c) return validateRules(c, p);
    if (!c || typeof c !== 'object') throw new HttpError(400, `${p} must be an object`);
    const field = String(c.field ?? ''); const cmp = String(c.cmp ?? '');
    if (!(BASE_FIELDS.has(field) || (field.startsWith('prop:') && field.length > 5))) throw new HttpError(400, `${p}.field invalid: ${field}`);
    if (!CMPS.has(cmp) && !ENGAGEMENT_CMPS.has(cmp)) throw new HttpError(400, `${p}.cmp invalid: ${cmp}`);
    if (ENGAGEMENT_CMPS.has(cmp) && !(Number(c.value) >= 0)) throw new HttpError(400, `${p}.value must be a number of days`);
    if (field === 'list' && !ENGAGEMENT_CMPS.has(cmp) && !['eq', 'neq', 'in_list', 'not_in_list', 'exists', 'not_exists'].includes(cmp)) throw new HttpError(400, `${p}.cmp invalid for list`);
    return { field, cmp, value: c.value } as SegmentCondition;
  });
  return { op, conditions };
}

const num = (v: any): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && isFinite(Number(v)) ? Number(v) : NaN);
const toTime = (v: any): number => {
  if (typeof v !== 'string' || !/\d{4}-\d{2}-\d{2}/.test(v)) return NaN;
  return Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? v.replace(' ', 'T') + 'Z' : v);
};
const str = (v: any) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)).toLowerCase();
const present = (v: any) => v !== undefined && v !== null && v !== '';

function order(a: any, b: any): number | null {
  const na = num(a), nb = num(b);
  if (!isNaN(na) && !isNaN(nb)) return na - nb;
  const ta = toTime(a), tb = toTime(b);
  if (!isNaN(ta) && !isNaN(tb)) return ta - tb;
  if (a === undefined || a === null || a === '') return null;
  const sa = str(a), sb = str(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function makeMatcher(db: DB) {
  function engagement(accountId: number, contactId: number, cmp: string, value: any): boolean {
    const days = Math.max(0, Number(value) || 0);
    const win = `-${days} days`;
    const ev = (type: string) => !!db.get('SELECT 1 FROM events WHERE account_id=? AND contact_id=? AND type=? AND created_at >= datetime(\'now\', ?) LIMIT 1', accountId, contactId, type, win);
    switch (cmp) {
      case 'opened_last_days': return ev('open');
      case 'not_opened_last_days': return !ev('open');
      case 'clicked_last_days': return ev('click');
      case 'not_clicked_last_days': return !ev('click');
      case 'received_last_days':
        return !!db.get("SELECT 1 FROM messages WHERE account_id=? AND contact_id=? AND status IN ('sent','delivered') AND created_at >= datetime('now', ?) LIMIT 1", accountId, contactId, win);
    }
    return false;
  }

  function cond(accountId: number, c: SegmentCondition, contact: ContactRow): boolean {
    const { cmp, field, value } = c;
    if (ENGAGEMENT_CMPS.has(cmp)) return engagement(accountId, contact.id, cmp, value);
    if (field === 'engagement') return false;
    if (field === 'list') {
      const m = db.get<any>('SELECT lm.status FROM list_members lm JOIN lists l ON l.id = lm.list_id WHERE lm.list_id=? AND lm.contact_id=? AND l.account_id=?', Number(value), contact.id, accountId);
      const isIn = m?.status === 'subscribed';
      return ['eq', 'in_list', 'exists'].includes(cmp) ? isIn : ['neq', 'not_in_list', 'not_exists'].includes(cmp) ? !isIn : false;
    }
    const v: any = field.startsWith('prop:') ? contact.props?.[field.slice(5)] : (contact as any)[field];
    switch (cmp) {
      case 'exists': return present(v);
      case 'not_exists': return !present(v);
      case 'in_list': case 'not_in_list': return false;
      case 'eq': case 'neq': {
        let eq: boolean;
        if (!present(v)) eq = !present(value);
        else if (Array.isArray(v)) eq = v.some((x) => str(x) === str(value));
        else { const a = num(v), b = num(value); eq = !isNaN(a) && !isNaN(b) ? a === b : str(v) === str(value); }
        return cmp === 'eq' ? eq : !eq;
      }
      case 'contains': return present(v) && (Array.isArray(v) ? v.some((x) => str(x) === str(value)) : str(v).includes(str(value)));
      case 'not_contains': return !(present(v) && (Array.isArray(v) ? v.some((x) => str(x) === str(value)) : str(v).includes(str(value))));
      case 'starts': return present(v) && str(v).startsWith(str(value));
      case 'ends': return present(v) && str(v).endsWith(str(value));
      case 'gt': case 'gte': case 'lt': case 'lte': {
        const o = order(v, value);
        if (o === null) return false;
        return cmp === 'gt' ? o > 0 : cmp === 'gte' ? o >= 0 : cmp === 'lt' ? o < 0 : o <= 0;
      }
    }
    return false;
  }

  function matches(accountId: number, rules: Segment, contact: ContactRow): boolean {
    const list = rules?.conditions ?? [];
    if (!list.length) return true;
    const test = (c: any) => (isGroup(c) ? matches(accountId, c, contact) : cond(accountId, c, contact));
    return (rules.op ?? 'and') === 'or' ? list.some(test) : list.every(test);
  }
  return matches;
}
