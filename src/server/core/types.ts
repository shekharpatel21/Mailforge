import type { IncomingMessage, ServerResponse } from 'node:http';
import type { EventEmitter } from 'node:events';
import type { DB } from './db.ts';

export type Role = 'owner' | 'admin' | 'editor' | 'viewer';
export const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };

export interface Auth {
  accountId: number;
  role: Role;
  userId?: number;
  via: 'session' | 'apikey';
}

export interface Req {
  method: string;
  path: string;
  query: URLSearchParams;
  params: Record<string, string>;
  headers: IncomingMessage['headers'];
  /** parsed JSON object / form object / string (text/*) / undefined */
  body: any;
  rawBody: Buffer;
  ip: string;
  auth: Auth | null;
  raw: IncomingMessage;
}

export interface Res {
  raw: ServerResponse;
  sent: boolean;
  json(data: unknown, status?: number): void;
  text(s: string, status?: number, contentType?: string): void;
  html(s: string, status?: number): void;
  send(status: number, body: string | Buffer, headers?: Record<string, string>): void;
  redirect(url: string, status?: number): void;
  setCookie(name: string, value: string, opts?: { maxAge?: number; path?: string; secure?: boolean }): void;
}

export type Handler = (req: Req, res: Res) => unknown | Promise<unknown>;

export interface RouteOpts {
  /** 'none' = public route. Default 'required' (session cookie, Basic key, or Bearer public:secret). */
  auth?: 'none' | 'required';
  /** minimum role. Default: viewer for GET/HEAD, editor otherwise. */
  role?: Role;
}

export interface Router {
  add(method: string, pattern: string, handler: Handler, opts?: RouteOpts): void;
  get(pattern: string, handler: Handler, opts?: RouteOpts): void;
  post(pattern: string, handler: Handler, opts?: RouteOpts): void;
  put(pattern: string, handler: Handler, opts?: RouteOpts): void;
  patch(pattern: string, handler: Handler, opts?: RouteOpts): void;
  delete(pattern: string, handler: Handler, opts?: RouteOpts): void;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

// ---------- Cross-module service contract (see docs/SPEC.md "Services") ----------

export interface ContactRow {
  id: number; account_id: number; email: string; name: string; status: string;
  props: Record<string, any>; token: string; created_at: string; updated_at: string;
}

export interface QueueInput {
  accountId: number;
  source: 'api' | 'smtp' | 'campaign' | 'automation' | 'test';
  to: { email: string; name?: string };
  from: { email: string; name?: string };
  cc?: { email: string; name?: string }[];
  bcc?: { email: string; name?: string }[];
  replyTo?: string;
  subject: string;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; contentType: string; base64: string; cid?: string }[];
  customId?: string;
  campaignId?: number; variantId?: number; workflowId?: number; contactId?: number;
  trackOpens?: boolean; trackClicks?: boolean;
  sandbox?: boolean;
  /** ISO time; message is not sent before this */
  sendAt?: string;
  /** add List-Unsubscribe headers + footer link token for this contact */
  unsubscribeToken?: string;
}

export interface RenderSource {
  templateId?: number;
  design?: any;
  html?: string;
  text?: string;
  subject?: string;
}
export interface RenderResult { subject: string; html: string; text: string; errors: string[] }

export interface Segment { op: 'and' | 'or'; conditions: (SegmentCondition | Segment)[] }
export interface SegmentCondition { field: string; cmp: string; value?: any }

export interface Services {
  // implemented by modules/sending
  queueMessage?(input: QueueInput): number;
  // implemented by modules/content
  renderTemplate?(accountId: number, src: RenderSource, vars: Record<string, any>): RenderResult;
  // implemented by modules/contacts
  upsertContact?(accountId: number, c: { email: string; name?: string; props?: Record<string, any>; status?: string }): ContactRow;
  getContact?(accountId: number, id: number): ContactRow | undefined;
  resolveAudience?(accountId: number, a: { listId?: number | null; segmentId?: number | null }): ContactRow[];
  matchesSegment?(accountId: number, rules: Segment, contact: ContactRow): boolean;
  addToList?(accountId: number, listId: number, contactId: number, opts?: { status?: 'subscribed' | 'pending' | 'unsubscribed' }): void;
  removeFromList?(accountId: number, listId: number, contactId: number): void;
  unsubscribeContact?(accountId: number, contactId: number, opts?: { listId?: number; reason?: string }): void;
  markContactBounced?(accountId: number, email: string, reason: string): void;
  isSuppressed?(accountId: number, email: string): boolean;
  // implemented by modules/sending: dispatch an event row to webhooks + bus
  recordEvent?(e: { accountId: number; type: string; messageId?: number; campaignId?: number; variantId?: number; contactId?: number; data?: any; ip?: string; userAgent?: string }): number;
}

/**
 * Bus events (ctx.bus.emit(name, payload)):
 *  'contact.created'      {accountId, contact}
 *  'list.joined'          {accountId, listId, contactId}
 *  'list.left'            {accountId, listId, contactId}
 *  'contact.updated'      {accountId, contact}
 *  'message.event'        {accountId, type, messageId, campaignId, variantId, contactId, data}
 *  'campaign.sent'        {accountId, campaignId}
 */
export interface Ctx {
  db: DB;
  bus: EventEmitter;
  router: Router;
  services: Services;
  config: Config;
  log: (...a: unknown[]) => void;
}

export interface Config {
  dataDir: string;
  port: number;
  host: string;
  /** public base URL used in tracking links, unsubscribe links, forms */
  baseUrl: string;
  smtpPort: number;       // authenticated submission + local capture (default 2525)
  inboundSmtpPort: number; // Parse API inbound (default 2526)
  publicDir: string;
}
