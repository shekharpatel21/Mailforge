import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type Row = Record<string, any>;

export interface DB {
  raw: DatabaseSync;
  all<T = Row>(sql: string, ...params: any[]): T[];
  get<T = Row>(sql: string, ...params: any[]): T | undefined;
  run(sql: string, ...params: any[]): { changes: number; lastInsertRowid: number };
  tx<T>(fn: () => T): T;
}

// One schema for the whole app. Every business table has account_id (a workspace or sub-account).
const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, parent_id INTEGER REFERENCES accounts(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS memberships (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','editor','viewer')),
  PRIMARY KEY (user_id, account_id));
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '', public_key TEXT NOT NULL UNIQUE, secret_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'editor', created_at TEXT NOT NULL DEFAULT (datetime('now')), last_used_at TEXT);
CREATE TABLE IF NOT EXISTS settings (
  account_id INTEGER NOT NULL, key TEXT NOT NULL, value TEXT, PRIMARY KEY (account_id, key));

CREATE TABLE IF NOT EXISTS senders (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending', token TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, email));
CREATE TABLE IF NOT EXISTS domains (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, domain TEXT NOT NULL, dkim_selector TEXT NOT NULL DEFAULT 'mailforge',
  dkim_private TEXT, dkim_public TEXT, status TEXT NOT NULL DEFAULT 'pending', checked_at TEXT, check_result TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (account_id, domain));

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active', -- active|unsubscribed|bounced|blocked|pending
  props TEXT NOT NULL DEFAULT '{}', token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, email));
CREATE INDEX IF NOT EXISTS idx_contacts_token ON contacts(token);
CREATE TABLE IF NOT EXISTS contact_properties (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'str', -- str|int|float|bool|datetime
  UNIQUE (account_id, name));
CREATE TABLE IF NOT EXISTS lists (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, name TEXT NOT NULL, double_opt_in INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS list_members (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'subscribed', -- subscribed|pending|unsubscribed
  token TEXT NOT NULL, subscribed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (list_id, contact_id));
CREATE TABLE IF NOT EXISTS segments (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, name TEXT NOT NULL, rules TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS forms (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, name TEXT NOT NULL, list_id INTEGER, config TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS suppressions (
  account_id INTEGER NOT NULL, email TEXT NOT NULL, reason TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (account_id, email));

CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'marketing', -- marketing|transactional
  subject TEXT NOT NULL DEFAULT '', design TEXT, html TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1, created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS template_versions (
  id INTEGER PRIMARY KEY, template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, subject TEXT, design TEXT, html TEXT, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, target_type TEXT NOT NULL, target_id INTEGER NOT NULL, -- template|campaign
  user_id INTEGER, body TEXT NOT NULL, block_id TEXT, resolved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS pages (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, design TEXT, html TEXT NOT NULL DEFAULT '',
  published INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', -- draft|pending_approval|approved|scheduled|sending|sent|canceled
  list_id INTEGER, segment_id INTEGER, sender_id INTEGER, subject TEXT NOT NULL DEFAULT '', preheader TEXT NOT NULL DEFAULT '',
  template_id INTEGER, ab TEXT NOT NULL DEFAULT '{}', -- {enabled,testPercent,metric:'open'|'click',waitHours}
  scheduled_at TEXT, created_by INTEGER, approved_by INTEGER, require_approval INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT, stats_cache TEXT);
CREATE TABLE IF NOT EXISTS campaign_variants (
  id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  label TEXT NOT NULL, subject TEXT, sender_name TEXT, template_id INTEGER, is_winner INTEGER NOT NULL DEFAULT 0);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, uuid TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT 'api', -- api|smtp|campaign|automation|test
  campaign_id INTEGER, variant_id INTEGER, workflow_id INTEGER, contact_id INTEGER, custom_id TEXT,
  to_email TEXT NOT NULL, to_name TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL, from_name TEXT NOT NULL DEFAULT '',
  cc TEXT, bcc TEXT, reply_to TEXT, subject TEXT NOT NULL DEFAULT '', html TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '',
  headers TEXT, attachments TEXT, track_opens INTEGER NOT NULL DEFAULT 1, track_clicks INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'queued', -- queued|sending|sent|delivered|failed|bounced|blocked|sandbox
  error TEXT, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT);
CREATE INDEX IF NOT EXISTS idx_messages_q ON messages(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_messages_campaign ON messages(campaign_id);
CREATE INDEX IF NOT EXISTS idx_messages_contact ON messages(contact_id);
CREATE TABLE IF NOT EXISTS message_links (
  id INTEGER PRIMARY KEY, message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, url TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, message_id INTEGER, campaign_id INTEGER, variant_id INTEGER, contact_id INTEGER,
  type TEXT NOT NULL, -- sent|delivered|open|click|bounce|blocked|spam|unsub|failed
  data TEXT, ip TEXT, user_agent TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_events_msg ON events(message_id);
CREATE INDEX IF NOT EXISTS idx_events_camp ON events(campaign_id, type);
CREATE INDEX IF NOT EXISTS idx_events_contact ON events(contact_id, type, created_at);

CREATE TABLE IF NOT EXISTS webhooks (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, url TEXT NOT NULL, event_type TEXT NOT NULL DEFAULT '*', secret TEXT,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id INTEGER PRIMARY KEY, webhook_id INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE, event_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, response_code INTEGER, response_body TEXT,
  payload TEXT, next_attempt_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS parse_routes (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, address TEXT NOT NULL UNIQUE, url TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS inbound_messages (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, route_id INTEGER, from_email TEXT, to_email TEXT, subject TEXT,
  text TEXT, html TEXT, headers TEXT, raw TEXT, delivered INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS workflows (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', -- draft|active|paused
  definition TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS workflow_runs (
  id INTEGER PRIMARY KEY, workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE, contact_id INTEGER NOT NULL,
  current_node TEXT, status TEXT NOT NULL DEFAULT 'running', -- running|waiting|completed|failed|canceled
  wake_at TEXT, state TEXT NOT NULL DEFAULT '{}', log TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_runs_wake ON workflow_runs(status, wake_at);
`;

export function openDb(dataDir: string): DB {
  mkdirSync(dataDir, { recursive: true });
  const raw = new DatabaseSync(dataDir === ':memory:' ? ':memory:' : join(dataDir, 'mailforge.db'));
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  raw.exec(SCHEMA);
  const norm = (p: any[]) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
  let depth = 0;
  const db: DB = {
    raw,
    all: (sql, ...p) => raw.prepare(sql).all(...norm(p)) as any[],
    get: (sql, ...p) => raw.prepare(sql).get(...norm(p)) as any,
    run: (sql, ...p) => {
      const r = raw.prepare(sql).run(...norm(p));
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
    tx<T>(fn: () => T): T {
      if (depth > 0) return fn();
      raw.exec('BEGIN');
      depth++;
      try { const r = fn(); raw.exec('COMMIT'); return r; }
      catch (e) { raw.exec('ROLLBACK'); throw e; }
      finally { depth--; }
    },
  };
  return db;
}
