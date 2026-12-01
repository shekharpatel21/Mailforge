import { HttpError } from '../../core/types.ts';
import type { Ctx, Req, ContactRow } from '../../core/types.ts';
import { nowIso, addSeconds, parseJson, isEmail, token } from '../../core/util.ts';
import { validateDefinition, waitSeconds } from './validate.ts';
import type { WfDef, WfNode } from './validate.ts';

const MAX_LOG = 500;
const MAX_STEPS = 60;

export function register(ctx: Ctx): void {
  const { db, bus, router: r } = ctx;
  const scale = Math.max(Number(process.env.MF_TIME_SCALE ?? 1) || 1, 1e-6);
  const tickMs = Math.max(100, Math.round(5000 / scale));
  const periodicMs = Math.max(300, Math.round(60000 / scale));
  const acct = (req: Req) => req.auth!.accountId;

  // ---------------- helpers ----------------
  const wfOut = (w: any) => ({ id: w.id, name: w.name, status: w.status, definition: parseJson(w.definition, {}), created_at: w.created_at, updated_at: w.updated_at });
  const getWf = (req: Req, id: any) => {
    const w = db.get<any>('SELECT * FROM workflows WHERE id = ? AND account_id = ?', Number(id), acct(req));
    if (!w) throw new HttpError(404, 'workflow not found');
    return w;
  };
  const page = (req: Req) => {
    const p = Math.max(1, Number(req.query.get('page')) || 1);
    const limit = Math.min(500, Math.max(1, Number(req.query.get('limit')) || 50));
    return { limit, offset: (p - 1) * limit };
  };
  const checkDef = (def: any) => {
    const errs = validateDefinition(def);
    if (errs.length) throw new HttpError(400, 'invalid workflow definition: ' + errs.join('; '));
  };
  /** references to templates/lists/segments must exist in THIS account (checked on activate; drafts may be incomplete) */
  const checkRefs = (accountId: number, def: WfDef) => {
    const errs: string[] = [];
    const has = (table: string, id: any) => !!db.get(`SELECT 1 FROM ${table} WHERE id = ? AND account_id = ?`, Number(id), accountId);
    const t = def.trigger ?? {};
    if (t.listId && !has('lists', t.listId)) errs.push(`trigger: list ${t.listId} does not exist`);
    if (t.segmentId && !has('segments', t.segmentId)) errs.push(`trigger: segment ${t.segmentId} does not exist`);
    for (const n of def.nodes ?? []) {
      const c = n.config ?? {};
      if (n.type === 'send_email' && c.templateId && !has('templates', c.templateId)) errs.push(`node "${n.id}": template ${c.templateId} does not exist`);
      if ((n.type === 'add_to_list' || n.type === 'remove_from_list') && c.listId && !has('lists', c.listId)) errs.push(`node "${n.id}": list ${c.listId} does not exist`);
    }
    if (errs.length) throw new HttpError(400, 'cannot activate: ' + errs.join('; '));
  };
  const contactOf = (row: any): ContactRow | undefined => row ? { ...row, props: parseJson(row.props, {}) } : undefined;
  const loadContact = (accountId: number, id: number) => contactOf(db.get('SELECT * FROM contacts WHERE id = ? AND account_id = ?', id, accountId));
  const setting = (accountId: number, key: string) => db.get<any>('SELECT value FROM settings WHERE account_id = ? AND key = ?', accountId, key)?.value as string | undefined;
  const putSetting = (accountId: number, key: string, value: string) =>
    db.run('INSERT INTO settings (account_id, key, value) VALUES (?,?,?) ON CONFLICT(account_id, key) DO UPDATE SET value = excluded.value', accountId, key, value);

  const isSuppressed = (accountId: number, c: ContactRow): boolean => {
    if (['unsubscribed', 'bounced', 'blocked'].includes(c.status)) return true;
    if (db.get('SELECT 1 FROM suppressions WHERE account_id = ? AND email = ?', accountId, c.email.toLowerCase())) return true;
    try { return !!ctx.services.isSuppressed?.(accountId, c.email); } catch { return false; }
  };

  // ---------------- run persistence ----------------
  interface Run { id: number; workflow_id: number; contact_id: number; current_node: string | null; status: string; wake_at: string | null; state: any; log: any[] }
  const loadRun = (row: any): Run => ({ ...row, state: parseJson(row.state, {}), log: parseJson(row.log, []) });
  const saveRun = (run: Run) => {
    if (run.log.length > MAX_LOG) run.log = run.log.slice(-MAX_LOG);
    // never resurrect a canceled run
    db.run("UPDATE workflow_runs SET current_node=?, status=?, wake_at=?, state=?, log=?, updated_at=datetime('now') WHERE id=? AND status IN ('running','waiting')",
      run.current_node, run.status, run.wake_at, JSON.stringify(run.state), JSON.stringify(run.log), run.id);
  };
  const logRun = (run: Run, node: string | null, type: string, msg: string) => run.log.push({ t: nowIso(), node, type, msg });

  /** enter a contact into a workflow; returns reason string if refused */
  function enter(w: any, contactId: number, via: string): { runId?: number; reason?: string } {
    if (w.status !== 'active') return { reason: 'not_active' };
    const def: WfDef = parseJson(w.definition, {} as any);
    const reentry = !!def.trigger?.allowReentry;
    const prior = db.get<any>('SELECT COUNT(*) c, SUM(status IN (\'running\',\'waiting\')) a FROM workflow_runs WHERE workflow_id = ? AND contact_id = ?', w.id, contactId);
    if (prior.c > 0 && !reentry) return { reason: 'already_entered' };
    if (prior.a > 0) return { reason: 'already_running' };
    const id = db.run("INSERT INTO workflow_runs (workflow_id, contact_id, current_node, status, wake_at, state, log) VALUES (?,?,?,'running',NULL,?,?)",
      w.id, contactId, def.start, JSON.stringify({ via }), JSON.stringify([{ t: nowIso(), node: null, type: 'enter', msg: `entered via ${via}` }])).lastInsertRowid;
    setImmediate(() => { processDue().catch((e) => ctx.log('automation tick', e)); });
    return { runId: id };
  }

  // ---------------- node execution ----------------
  const need = <K extends keyof typeof ctx.services>(k: K) => {
    const f = ctx.services[k];
    if (typeof f !== 'function') throw new Error(`service ${String(k)} is not available`);
    return f as any;
  };
  const contactVars = (c: ContactRow) => ({ ...c.props, email: c.email, name: c.name, props: c.props, contact: { id: c.id, email: c.email, name: c.name, props: c.props } });
  const tmpl = (accountId: number, v: any, c: ContactRow): any => {
    if (typeof v !== 'string' || !/\{\{|\{%|\[\[/.test(v)) return v;
    if (typeof ctx.services.renderTemplate !== 'function') return v;
    return ctx.services.renderTemplate(accountId, { subject: v }, contactVars(c)).subject;
  };

  type Out = { next?: string | null; wakeAt?: string; done?: boolean };

  function parseDate(v: any): Date | null {
    if (v === undefined || v === null || v === '') return null;
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? `${v}T00:00:00Z` : String(v));
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function checkEmail(run: Run, w: any, cfg: any): boolean {
    let mid = run.state.lastMessageId as number | undefined;
    if (!mid) mid = db.get<any>('SELECT id FROM messages WHERE workflow_id = ? AND contact_id = ? ORDER BY id DESC LIMIT 1', w.id, run.contact_id)?.id;
    if (!mid) return false;
    const type = cfg.check === 'clicked_last_email' ? 'click' : 'open';
    const msg = db.get<any>('SELECT created_at FROM messages WHERE id = ?', mid);
    let sql = 'SELECT 1 FROM events WHERE message_id = ? AND type = ?';
    const args: any[] = [mid, type];
    if (cfg.withinHours && msg) {
      const limit = new Date(msg.created_at.replace(' ', 'T') + 'Z').getTime() + (Number(cfg.withinHours) * 3600 * 1000) / scale;
      sql += ' AND created_at <= ?'; args.push(addSeconds(0, limit));
    }
    return !!db.get(sql, ...args);
  }

  async function exec(node: WfNode, run: Run, w: any, c: ContactRow): Promise<Out> {
    const cfg = node.config ?? {};
    const A = w.account_id as number;
    switch (node.type) {
      case 'end': return { done: true };
      case 'send_email': {
        if (isSuppressed(A, c)) { logRun(run, node.id, 'skip', 'suppressed'); return { next: node.next }; }
        const render = need('renderTemplate'), queue = need('queueMessage');
        const vars = { ...contactVars(c), ...(cfg.variables ?? {}) };
        const src: any = cfg.templateId ? { templateId: Number(cfg.templateId) } : { html: cfg.html, text: cfg.text };
        if (cfg.subject) src.subject = cfg.subject;
        const out = render(A, src, vars);
        if (cfg.templateId && (out.errors ?? []).some((e: string) => /template .*not found/i.test(String(e)))) throw new Error(`send_email: template ${cfg.templateId} not found (deleted?)`);
        if (!out.html && !out.text) throw new Error('send_email: the template rendered empty content');
        if (out.errors?.length) logRun(run, node.id, 'warn', 'template: ' + out.errors.join('; '));
        let fromEmail = cfg.fromEmail, fromName = cfg.fromName ?? '';
        if (!fromEmail) {
          const s = db.get<any>("SELECT email, name FROM senders WHERE account_id = ? ORDER BY (status='verified') DESC, id LIMIT 1", A);
          if (s) { fromEmail = s.email; fromName = fromName || s.name; }
        }
        if (!isEmail(fromEmail)) throw new Error('send_email: fromEmail missing (set config.fromEmail or add a sender)');
        const mid = queue({
          accountId: A, source: 'automation', to: { email: c.email, name: c.name }, from: { email: fromEmail, name: fromName },
          subject: out.subject || cfg.subject || '', html: out.html, text: out.text, workflowId: w.id, contactId: c.id, unsubscribeToken: c.token,
        });
        run.state.lastMessageId = mid;
        logRun(run, node.id, 'send', `queued message ${mid}`);
        return { next: node.next };
      }
      case 'wait': {
        if (typeof cfg.until === 'string' && cfg.until.startsWith('property:')) {
          const d = parseDate(c.props[cfg.until.slice(9)]);
          if (!d) { logRun(run, node.id, 'skip', `property ${cfg.until.slice(9)} not a date; not waiting`); return { next: node.next }; }
          const now = new Date();
          if (cfg.recurring !== false) while (d.getTime() <= now.getTime()) d.setUTCFullYear(d.getUTCFullYear() + 1);
          if (d.getTime() <= now.getTime()) return { next: node.next };
          return { wakeAt: addSeconds(0, d.getTime()) };
        }
        const secs = (waitSeconds(cfg) ?? 0) / scale;
        return { wakeAt: addSeconds(secs) };
      }
      case 'condition': {
        let yes: boolean;
        if (cfg.rules) yes = !!need('matchesSegment')(A, cfg.rules, c);
        else yes = checkEmail(run, w, cfg);
        logRun(run, node.id, 'branch', yes ? 'yes' : 'no');
        return { next: yes ? node.yes : node.no };
      }
      case 'update_contact': {
        const fresh = loadContact(A, c.id)!;
        let name = fresh.name; const props = { ...fresh.props };
        for (const [k, v] of Object.entries(cfg.set ?? {})) {
          const val = tmpl(A, v, fresh);
          if (k === 'name') name = String(val ?? '');
          else props[k.startsWith('prop:') ? k.slice(5) : k] = val;
        }
        db.run("UPDATE contacts SET name = ?, props = ?, updated_at = datetime('now') WHERE id = ?", name, JSON.stringify(props), c.id);
        const updated = loadContact(A, c.id)!;
        propCache.set(`${A}:${c.id}`, JSON.stringify(updated.props));
        logRun(run, node.id, 'update', 'contact updated');
        bus.emit('contact.updated', { accountId: A, contact: updated, source: 'automation' });
        return { next: node.next };
      }
      case 'add_to_list': need('addToList')(A, Number(cfg.listId), c.id, cfg.status ? { status: cfg.status } : undefined); logRun(run, node.id, 'list', `added to list ${cfg.listId}`); return { next: node.next };
      case 'remove_from_list': need('removeFromList')(A, Number(cfg.listId), c.id); logRun(run, node.id, 'list', `removed from list ${cfg.listId}`); return { next: node.next };
      case 'webhook': {
        const method = String(cfg.method ?? 'POST').toUpperCase();
        let body: any = cfg.body;
        if (body === undefined || body === null || body === '') body = { workflowId: w.id, runId: run.id, node: node.id, contact: { id: c.id, email: c.email, name: c.name, props: c.props } };
        else if (typeof body === 'string') body = tmpl(A, body, c);
        else body = JSON.parse(JSON.stringify(body), (_k, v) => tmpl(A, v, c));
        const init: any = { method, headers: { 'content-type': 'application/json', 'user-agent': 'Mailforge-Automation', ...(cfg.headers ?? {}) }, signal: AbortSignal.timeout(10000) };
        if (method !== 'GET' && method !== 'HEAD') init.body = typeof body === 'string' ? body : JSON.stringify(body);
        try {
          const resp = await fetch(String(tmpl(A, cfg.url, c)), init);
          logRun(run, node.id, 'webhook', `${method} ${cfg.url} -> ${resp.status}`);
          if (!resp.ok && !cfg.continueOnError) throw new Error(`webhook responded ${resp.status}`);
        } catch (e: any) {
          if (!cfg.continueOnError) throw new Error(`webhook failed: ${e?.message ?? e}${e?.cause?.code ? ' (' + e.cause.code + ')' : ''}`);
          logRun(run, node.id, 'webhook', `failed (ignored): ${e?.message ?? e}`);
        }
        return { next: node.next };
      }
    }
    throw new Error(`unknown node type ${node.type}`);
  }

  async function advance(run: Run, w: any): Promise<void> {
    const def: WfDef = parseJson(w.definition, {} as any);
    const nodes = new Map((def.nodes ?? []).map((n) => [n.id, n]));
    let contact = loadContact(w.account_id, run.contact_id);
    const finish = (status: string, msg: string) => { run.status = status; run.wake_at = null; logRun(run, run.current_node, status === 'failed' ? 'error' : 'end', msg); saveRun(run); };
    if (!contact) return finish('failed', 'contact no longer exists');
    const cid = run.contact_id; void cid;
    run.status = 'running';
    for (let steps = 0; ; steps++) {
      if (steps >= MAX_STEPS) { run.wake_at = nowIso(); saveRun(run); return; } // yield, continue next tick
      const cur = run.current_node ? nodes.get(run.current_node) : undefined;
      if (!cur) return finish(run.current_node ? 'failed' : 'completed', run.current_node ? `node "${run.current_node}" not found` : 'no next node');
      if (run.state.waitingAt === cur.id) { // woke from wait
        delete run.state.waitingAt; run.wake_at = null;
        logRun(run, cur.id, 'wake', 'wait finished');
        if (!cur.next) return finish('completed', 'completed');
        run.current_node = cur.next; saveRun(run); continue;
      }
      logRun(run, cur.id, 'enter', cur.type);
      let out: Out;
      contact = loadContact(w.account_id, run.contact_id) ?? contact; // fresh props/status for every step
      try { out = await exec(cur, run, w, contact!); }
      catch (e: any) { return finish('failed', `${cur.id}: ${e?.message ?? e}`); }
      if (out.done) return finish('completed', 'completed');
      if (out.wakeAt) {
        run.status = 'waiting'; run.wake_at = out.wakeAt; run.state.waitingAt = cur.id;
        logRun(run, cur.id, 'wait', `until ${out.wakeAt}`);
        saveRun(run); return;
      }
      if (!out.next) return finish('completed', 'completed (no next node)');
      run.current_node = out.next; saveRun(run);
    }
  }

  // ---------------- scheduler ----------------
  let busy = false;
  const inflight = new Set<number>();
  async function processDue(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      for (let round = 0; round < 20; round++) {
        const rows = db.all(
          `SELECT r.* FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id
           WHERE w.status = 'active' AND r.status IN ('running','waiting') AND (r.wake_at IS NULL OR r.wake_at <= ?)
           ORDER BY r.id LIMIT 100`, nowIso());
        if (!rows.length) break;
        for (const row of rows) {
          if (inflight.has(row.id)) continue;
          inflight.add(row.id);
          try {
            const w = db.get<any>('SELECT * FROM workflows WHERE id = ?', row.workflow_id);
            if (w) await advance(loadRun(row), w);
          } catch (e: any) {
            ctx.log('automation run error', row.id, e?.message ?? e);
            try { db.run("UPDATE workflow_runs SET status='failed', updated_at=datetime('now') WHERE id=? AND status IN ('running','waiting')", row.id); } catch { /* ignore */ }
          } finally { inflight.delete(row.id); }
        }
        if (rows.length < 100) break;
      }
    } finally { busy = false; }
  }

  // ---------------- triggers ----------------
  const activeWf = (accountId: number, type: string) =>
    db.all("SELECT * FROM workflows WHERE account_id = ? AND status = 'active'", accountId).filter((w) => parseJson<any>(w.definition, {}).trigger?.type === type);
  const safe = (fn: (p: any) => void) => (p: any) => { try { fn(p); } catch (e: any) { ctx.log('automation trigger error', e?.message ?? e); } };

  const propCache = new Map<string, string>();
  const propKey = (p: any) => `${p.accountId}:${p.contact?.id}`;

  bus.on('list.joined', safe((p) => {
    for (const w of activeWf(p.accountId, 'list_join')) {
      const t = parseJson<any>(w.definition, {}).trigger;
      if (t.listId && Number(t.listId) !== Number(p.listId)) continue;
      enter(w, p.contactId, `list.joined:${p.listId}`);
    }
  }));
  bus.on('contact.created', safe((p) => {
    if (p.contact) propCache.set(propKey(p), JSON.stringify(p.contact.props ?? {}));
    for (const w of activeWf(p.accountId, 'contact_created')) enter(w, p.contact.id, 'contact.created');
  }));
  bus.on('contact.updated', safe((p) => {
    const cur = p.contact?.props ?? {};
    const prevRaw = propCache.get(propKey(p));
    propCache.set(propKey(p), JSON.stringify(cur));
    const prev = prevRaw === undefined ? undefined : JSON.parse(prevRaw);
    for (const w of activeWf(p.accountId, 'property_changed')) {
      const t = parseJson<any>(w.definition, {}).trigger;
      const now = cur[t.property];
      if (now === undefined || now === null || now === '') continue;
      if (prev !== undefined && JSON.stringify(prev[t.property]) === JSON.stringify(now)) continue;
      if (t.value !== undefined && t.value !== '' && String(t.value) !== String(now)) continue;
      enter(w, p.contact.id, `property_changed:${t.property}`);
    }
  }));
  bus.on('message.event', safe((p) => {
    if (!p.contactId) return;
    for (const w of activeWf(p.accountId, 'email_event')) {
      const t = parseJson<any>(w.definition, {}).trigger;
      const want = t.event === 'unsub' || t.event === 'unsubscribe' ? 'unsub' : t.event;
      if (want !== p.type) continue;
      if (t.campaignId && Number(t.campaignId) !== Number(p.campaignId)) continue;
      enter(w, p.contactId, `message.event:${p.type}`);
    }
  }));

  function allContacts(accountId: number): ContactRow[] {
    return db.all('SELECT * FROM contacts WHERE account_id = ?', accountId).map((x) => contactOf(x)!);
  }
  function segmentCheck(w: any, t: any) {
    const seg = db.get<any>('SELECT rules FROM segments WHERE id = ? AND account_id = ?', Number(t.segmentId), w.account_id);
    if (!seg) return;
    const rules = parseJson(seg.rules, {} as any);
    const match = need('matchesSegment');
    const key = `automation.wf${w.id}.segment`;
    const seen = new Set<number>(parseJson<number[]>(setting(w.account_id, key), []));
    const nowIn: number[] = [];
    for (const c of allContacts(w.account_id)) {
      let ok = false;
      try { ok = !!match(w.account_id, rules, c); } catch { ok = false; }
      if (!ok) continue;
      nowIn.push(c.id);
      if (!seen.has(c.id)) enter(w, c.id, `segment_enter:${t.segmentId}`);
    }
    putSetting(w.account_id, key, JSON.stringify(nowIn));
  }
  function dateCheck(w: any, t: any) {
    const d = new Date();
    const [hh, mm] = String(t.time ?? '09:00').split(':').map(Number);
    if (d.getHours() * 60 + d.getMinutes() < hh * 60 + mm) return;
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const key = `automation.wf${w.id}.date`;
    if (setting(w.account_id, key) === today) return;
    putSetting(w.account_id, key, today);
    const target = new Date(Date.now() - (Number(t.offsetDays) || 0) * 86400000); // offsetDays>0 = N days after the date
    for (const c of allContacts(w.account_id)) {
      const pd = parseDate(c.props[t.property]);
      if (!pd) continue;
      const sameDay = pd.getUTCMonth() === target.getMonth() && pd.getUTCDate() === target.getDate();
      if (sameDay && (t.yearly === false ? pd.getUTCFullYear() === target.getFullYear() : true)) enter(w, c.id, `date_property:${t.property}`);
    }
  }
  function periodic() {
    for (const w of db.all("SELECT * FROM workflows WHERE status = 'active'")) {
      const t = parseJson<any>(w.definition, {}).trigger;
      try {
        if (t?.type === 'segment_enter') segmentCheck(w, t);
        else if (t?.type === 'date_property') dateCheck(w, t);
      } catch (e: any) { ctx.log('automation periodic', w.id, e?.message ?? e); }
    }
  }

  const t1 = setInterval(() => { processDue().catch((e) => ctx.log('automation tick', e)); }, tickMs);
  const t2 = setInterval(periodic, periodicMs);
  t1.unref(); t2.unref();
  bus.once('shutdown', () => { clearInterval(t1); clearInterval(t2); });
  (ctx as any).automation = { processDue, periodic };

  // ---------------- routes ----------------
  const defaultDef = () => ({ trigger: { type: 'api' }, nodes: [{ id: 'end', type: 'end', config: {} }], start: 'end' });

  r.get('/api/workflows', (req) => {
    const rows = db.all('SELECT * FROM workflows WHERE account_id = ? ORDER BY id DESC', acct(req));
    const items = rows.map((w) => {
      const c = db.get<any>("SELECT COUNT(*) total, SUM(status IN ('running','waiting')) active FROM workflow_runs WHERE workflow_id = ?", w.id);
      return { ...wfOut(w), runs: { total: c.total, active: c.active ?? 0 } };
    });
    return { items, total: items.length };
  });
  r.post('/api/workflows', (req) => {
    const b = req.body ?? {};
    const name = String(b.name ?? '').trim();
    if (!name) throw new HttpError(400, 'name required');
    const def = b.definition ?? defaultDef();
    checkDef(def);
    const id = db.run('INSERT INTO workflows (account_id, name, status, definition) VALUES (?,?,?,?)', acct(req), name, 'draft', JSON.stringify(def)).lastInsertRowid;
    return wfOut(db.get('SELECT * FROM workflows WHERE id = ?', id));
  });
  r.get('/api/workflows/:id', (req) => wfOut(getWf(req, req.params.id)));
  r.put('/api/workflows/:id', (req) => {
    const w = getWf(req, req.params.id);
    const b = req.body ?? {};
    const name = b.name !== undefined ? String(b.name).trim() : w.name;
    if (!name) throw new HttpError(400, 'name required');
    let def = w.definition;
    if (b.definition !== undefined) { checkDef(b.definition); def = JSON.stringify(b.definition); }
    db.run("UPDATE workflows SET name = ?, definition = ?, updated_at = datetime('now') WHERE id = ?", name, def, w.id);
    return wfOut(db.get('SELECT * FROM workflows WHERE id = ?', w.id));
  });
  r.delete('/api/workflows/:id', (req) => {
    const w = getWf(req, req.params.id);
    db.tx(() => {
      db.run('DELETE FROM workflow_runs WHERE workflow_id = ?', w.id);
      db.run('DELETE FROM workflows WHERE id = ?', w.id);
      db.run("DELETE FROM settings WHERE account_id = ? AND key LIKE ?", w.account_id, `automation.wf${w.id}.%`);
    });
    return { ok: true };
  });
  r.post('/api/workflows/:id/activate', (req) => {
    const w = getWf(req, req.params.id);
    checkDef(parseJson(w.definition, {}));
    checkRefs(w.account_id, parseJson(w.definition, {} as any));
    db.run("UPDATE workflows SET status = 'active', updated_at = datetime('now') WHERE id = ?", w.id);
    setImmediate(() => { processDue().catch(() => {}); });
    return wfOut(db.get('SELECT * FROM workflows WHERE id = ?', w.id));
  });
  r.post('/api/workflows/:id/pause', (req) => {
    const w = getWf(req, req.params.id);
    db.run("UPDATE workflows SET status = 'paused', updated_at = datetime('now') WHERE id = ?", w.id);
    return wfOut(db.get('SELECT * FROM workflows WHERE id = ?', w.id));
  });

  const runOut = (row: any) => {
    const run = loadRun(row);
    return { id: run.id, workflow_id: run.workflow_id, contact_id: run.contact_id, contact_email: row.email ?? null, contact_name: row.cname ?? null,
      current_node: run.current_node, status: run.status, wake_at: run.wake_at, state: run.state, log: run.log, created_at: row.created_at, updated_at: row.updated_at };
  };
  r.get('/api/workflows/:id/runs', (req) => {
    const w = getWf(req, req.params.id);
    const { limit, offset } = page(req);
    const st = req.query.get('status');
    const where = 'r.workflow_id = ?' + (st ? ' AND r.status = ?' : '');
    const args: any[] = st ? [w.id, st] : [w.id];
    const total = db.get<any>(`SELECT COUNT(*) c FROM workflow_runs r WHERE ${where}`, ...args)!.c;
    const rows = db.all(`SELECT r.*, c.email, c.name cname FROM workflow_runs r LEFT JOIN contacts c ON c.id = r.contact_id WHERE ${where} ORDER BY r.id DESC LIMIT ? OFFSET ?`, ...args, limit, offset);
    return { items: rows.map(runOut), total };
  });
  r.post('/api/workflows/:id/runs/:runId/cancel', (req) => {
    const w = getWf(req, req.params.id);
    const row = db.get<any>('SELECT * FROM workflow_runs WHERE id = ? AND workflow_id = ?', Number(req.params.runId), w.id);
    if (!row) throw new HttpError(404, 'run not found');
    if (!['running', 'waiting'].includes(row.status)) throw new HttpError(409, `run is already ${row.status}`);
    const log = parseJson<any[]>(row.log, []); log.push({ t: nowIso(), node: row.current_node, type: 'end', msg: 'canceled' });
    db.run("UPDATE workflow_runs SET status='canceled', wake_at=NULL, log=?, updated_at=datetime('now') WHERE id=?", JSON.stringify(log), row.id);
    return runOut(db.get('SELECT * FROM workflow_runs WHERE id = ?', row.id));
  });

  r.get('/api/workflows/:id/stats', (req) => {
    const w = getWf(req, req.params.id);
    const c = db.get<any>(`SELECT COUNT(*) entered, SUM(status='completed') completed, SUM(status='running') running, SUM(status='waiting') waiting,
      SUM(status='failed') failed, SUM(status='canceled') canceled FROM workflow_runs WHERE workflow_id = ?`, w.id)!;
    const emailsSent = db.get<any>('SELECT COUNT(*) c FROM messages WHERE workflow_id = ? AND account_id = ?', w.id, w.account_id)!.c;
    const ev = (t: string) => db.get<any>('SELECT COUNT(*) c FROM events e JOIN messages m ON m.id = e.message_id WHERE m.workflow_id = ? AND m.account_id = ? AND e.type = ?', w.id, w.account_id, t)!.c;
    const perNode: Record<string, { entered: number; waiting: number }> = {};
    const def: WfDef = parseJson(w.definition, {} as any);
    for (const n of def.nodes ?? []) perNode[n.id] = { entered: 0, waiting: 0 };
    for (const row of db.all('SELECT current_node, status, log FROM workflow_runs WHERE workflow_id = ?', w.id)) {
      for (const e of parseJson<any[]>(row.log, [])) if (e.type === 'enter' && e.node && perNode[e.node]) perNode[e.node].entered++;
      if (row.status === 'waiting' && row.current_node && perNode[row.current_node]) perNode[row.current_node].waiting++;
    }
    return { entered: c.entered, completed: c.completed ?? 0, running: c.running ?? 0, waiting: c.waiting ?? 0, failed: c.failed ?? 0, canceled: c.canceled ?? 0,
      emailsSent, opens: ev('open'), clicks: ev('click'), perNode };
  });

  r.post('/api/workflows/:id/trigger', (req) => {
    const w = getWf(req, req.params.id);
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, 'valid email required');
    if (w.status !== 'active') throw new HttpError(409, 'workflow is not active');
    let c = contactOf(db.get('SELECT * FROM contacts WHERE account_id = ? AND email = ?', w.account_id, email));
    if (!c) {
      if (typeof ctx.services.upsertContact === 'function') c = ctx.services.upsertContact(w.account_id, { email, name: req.body?.name, props: req.body?.props });
      else {
        const id = db.run('INSERT INTO contacts (account_id, email, name, props, token) VALUES (?,?,?,?,?)', w.account_id, email, String(req.body?.name ?? ''), JSON.stringify(req.body?.props ?? {}), token()).lastInsertRowid;
        c = loadContact(w.account_id, id)!;
        bus.emit('contact.created', { accountId: w.account_id, contact: c });
      }
    }
    const res = enter(w, c.id, 'api');
    if (!res.runId) throw new HttpError(409, res.reason === 'already_entered' ? 'contact already entered this workflow (allowReentry is off)' : 'contact already has an active run');
    return { entered: true, runId: res.runId, contactId: c.id };
  });
}
