// Inbound Parse: route matching, storage, JSON POST to route URL with retries.
import type { Ctx } from '../../core/types.ts';
import { parseJson, nowIso } from '../../core/util.ts';
import { parseMessage } from './mime.ts';
import type { Core } from './core.ts';

export function findRoute(ctx: Ctx, address: string): any | undefined {
  const a = address.trim().toLowerCase();
  const exact = ctx.db.get<any>('SELECT * FROM parse_routes WHERE lower(address) = ?', a);
  if (exact) return exact;
  const dom = a.split('@')[1];
  return dom ? ctx.db.get<any>('SELECT * FROM parse_routes WHERE lower(address) = ?', '*@' + dom) : undefined;
}

export function createInbound(ctx: Ctx, core: Core) {
  const scale = () => core.bound(1);
  const RETRY = [5, 30, 120];

  async function dispatch(id: number, attempt = 0): Promise<void> {
    const row = ctx.db.get<any>('SELECT * FROM inbound_messages WHERE id = ?', id);
    if (!row || row.delivered !== 0) return;
    const route = ctx.db.get<any>('SELECT * FROM parse_routes WHERE id = ?', row.route_id);
    if (!route) { ctx.db.run('UPDATE inbound_messages SET delivered = 2 WHERE id = ?', id); return; }
    const payload = buildPayload(row);
    try {
      const r = await core.postJson(route.url, JSON.stringify(payload), {});
      if (r.code >= 200 && r.code < 300) { ctx.db.run('UPDATE inbound_messages SET delivered = 1 WHERE id = ?', id); return; }
      throw new Error('HTTP ' + r.code);
    } catch (e: any) {
      if (attempt >= RETRY.length) { ctx.db.run('UPDATE inbound_messages SET delivered = 2 WHERE id = ?', id); ctx.log('inbound parse delivery failed', route.url, e.message); return; }
      const t = setTimeout(() => dispatch(id, attempt + 1), Math.max(50, RETRY[attempt] * 1000 / (Number(process.env.MF_RETRY_SCALE ?? 1) || 1)));
      t.unref?.();
    }
  }

  function buildPayload(row: any) {
    const headers = parseJson<Record<string, string>>(row.headers, {});
    const parts: any[] = [];
    let att = 0;
    if (row.raw) {
      try {
        const pm = parseMessage(Buffer.from(row.raw, 'latin1'));
        for (const a of pm.attachments) {
          att++;
          parts.push({ Headers: { 'Content-Type': a.contentType, 'Content-Disposition': `attachment; filename="${a.filename}"`, ...(a.cid ? { 'Content-ID': `<${a.cid}>` } : {}) }, ContentRef: `Attachment${att}`, Filename: a.filename, Content: a.base64 });
        }
      } catch { /* ignore */ }
    }
    parts.unshift({ Headers: { 'Content-Type': 'text/plain' }, ContentRef: 'Text-part' });
    if (row.html) parts.push({ Headers: { 'Content-Type': 'text/html' }, ContentRef: 'Html-part' });
    return {
      Sender: row.from_email, Recipient: row.to_email, Subject: row.subject, Date: headers.date ?? row.created_at,
      'Text-part': row.text ?? '', 'Html-part': row.html ?? '', Headers: headers, Parts: parts, SpamAssassinScore: 0,
      MessageID: row.id,
    };
  }

  /** store + dispatch. `raw` is the original RFC822 text (latin1) when available. */
  function receive(o: { from: string; to: string; subject: string; text: string; html?: string; headers?: Record<string, string>; raw?: string }): { id: number; routeId: number } | null {
    const route = findRoute(ctx, o.to);
    if (!route) return null;
    const headers = { ...(o.headers ?? {}) };
    if (!headers.date) headers.date = new Date().toUTCString();
    const id = ctx.db.run('INSERT INTO inbound_messages (account_id, route_id, from_email, to_email, subject, text, html, headers, raw) VALUES (?,?,?,?,?,?,?,?,?)',
      route.account_id, route.id, o.from, o.to.toLowerCase(), o.subject, o.text, o.html ?? '', JSON.stringify(headers), o.raw ?? null).lastInsertRowid;
    setImmediate(() => dispatch(id));
    return { id, routeId: route.id };
  }

  function resumePending() {
    for (const r of ctx.db.all<any>('SELECT id FROM inbound_messages WHERE delivered = 0')) dispatch(r.id, 1).catch(() => {});
  }
  void scale; void nowIso;
  return { receive, dispatch, resumePending, buildPayload };
}
export type Inbound = ReturnType<typeof createInbound>;
