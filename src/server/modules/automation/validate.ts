// Workflow definition validation (pure functions).
export const TRIGGER_TYPES = ['list_join', 'contact_created', 'segment_enter', 'property_changed', 'date_property', 'email_event', 'api'];
export const NODE_TYPES = ['send_email', 'wait', 'condition', 'update_contact', 'add_to_list', 'remove_from_list', 'webhook', 'end'];

export interface WfNode { id: string; type: string; config?: any; next?: string | null; yes?: string | null; no?: string | null }
export interface WfDef { trigger: any; nodes: WfNode[]; start: string }

export function waitSeconds(cfg: any): number | null {
  if (!cfg || typeof cfg !== 'object') return null;
  let total = 0, any = false;
  for (const [k, m] of [['seconds', 1], ['minutes', 60], ['hours', 3600], ['days', 86400]] as const) {
    if (cfg[k] !== undefined && cfg[k] !== null && cfg[k] !== '') {
      const n = Number(cfg[k]);
      if (!Number.isFinite(n) || n < 0) return NaN;
      total += n * m; any = true;
    }
  }
  return any ? total : null;
}

const links = (n: WfNode) => [n.next, n.yes, n.no].filter((x) => x !== undefined && x !== null && x !== '') as string[];

/** returns list of human readable errors (empty = valid) */
export function validateDefinition(def: any): string[] {
  const errs: string[] = [];
  if (!def || typeof def !== 'object' || Array.isArray(def)) return ['definition must be an object'];
  const t = def.trigger;
  if (!t || typeof t !== 'object') errs.push('trigger is required');
  else {
    if (!TRIGGER_TYPES.includes(t.type)) errs.push(`unknown trigger type "${t.type}"`);
    if (t.type === 'segment_enter' && !t.segmentId) errs.push('trigger segment_enter requires segmentId');
    if ((t.type === 'date_property' || t.type === 'property_changed') && !t.property) errs.push(`trigger ${t.type} requires property`);
    if (t.type === 'email_event' && !t.event) errs.push('trigger email_event requires event');
    if (t.time !== undefined && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(t.time))) errs.push('trigger.time must be HH:MM (00:00-23:59)');
  }
  if (!Array.isArray(def.nodes)) { errs.push('nodes must be an array'); return errs; }
  const ids = new Map<string, WfNode>();
  for (const n of def.nodes) {
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id) { errs.push('every node needs a string id'); continue; }
    if (ids.has(n.id)) errs.push(`duplicate node id "${n.id}"`);
    ids.set(n.id, n);
    if (!NODE_TYPES.includes(n.type)) { errs.push(`node "${n.id}": unknown type "${n.type}"`); continue; }
    const c = n.config ?? {};
    switch (n.type) {
      case 'send_email':
        if (!c.templateId && !c.html) errs.push(`node "${n.id}": send_email needs config.templateId`); break;
      case 'wait': {
        const s = waitSeconds(c);
        if (Number.isNaN(s)) errs.push(`node "${n.id}": wait durations must be non-negative numbers`);
        else if (s === null && !(typeof c.until === 'string' && c.until.startsWith('property:') && c.until.length > 9)) errs.push(`node "${n.id}": wait needs seconds/minutes/hours/days or until:"property:<name>"`);
        break; }
      case 'condition':
        if (!c.rules && !c.check) errs.push(`node "${n.id}": condition needs config.rules or config.check`);
        if (c.check && !['opened_last_email', 'clicked_last_email'].includes(c.check)) errs.push(`node "${n.id}": unknown check "${c.check}"`);
        break;
      case 'update_contact':
        if (!c.set || typeof c.set !== 'object') errs.push(`node "${n.id}": update_contact needs config.set`); break;
      case 'add_to_list': case 'remove_from_list':
        if (!c.listId) errs.push(`node "${n.id}": ${n.type} needs config.listId`); break;
      case 'webhook':
        if (!/^https?:\/\/.+/i.test(String(c.url ?? ''))) errs.push(`node "${n.id}": webhook needs an http(s) config.url`); break;
    }
  }
  if (!def.start) errs.push('start node is missing');
  else if (!ids.has(def.start)) errs.push(`start references unknown node "${def.start}"`);
  for (const n of ids.values()) {
    for (const [k, v] of [['next', n.next], ['yes', n.yes], ['no', n.no]] as const) {
      if (v !== undefined && v !== null && v !== '' && !ids.has(v as string)) errs.push(`node "${n.id}": ${k} references unknown node "${v}"`);
    }
  }
  if (errs.length) return errs;
  // cycles that contain no wait node: remove waits, look for a cycle in what remains
  const color = new Map<string, number>();
  let cyc: string[] | null = null;
  const stack: string[] = [];
  const dfs = (id: string) => {
    if (cyc) return;
    color.set(id, 1); stack.push(id);
    for (const nx of links(ids.get(id)!)) {
      if (ids.get(nx)!.type === 'wait') continue;
      const c = color.get(nx) ?? 0;
      if (c === 1) { cyc = [...stack.slice(stack.indexOf(nx)), nx]; return; }
      if (c === 0) dfs(nx);
      if (cyc) return;
    }
    stack.pop(); color.set(id, 2);
  };
  for (const [id, n] of ids) if (n.type !== 'wait' && !color.get(id)) dfs(id);
  if (cyc) errs.push(`cycle without a wait node: ${(cyc as string[]).join(' -> ')}`);
  return errs;
}
