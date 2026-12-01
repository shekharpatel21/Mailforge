// Sending module: queue, delivery, SMTP submission + inbound servers, Mailjet-compatible and native APIs.
import type { Ctx } from '../../core/types.ts';
import { isEmail, sha256 } from '../../core/util.ts';
import { ROLE_RANK } from '../../core/types.ts';
import type { Role } from '../../core/types.ts';
import { createCore } from './core.ts';
import { createInbound, findRoute } from './inbound.ts';
import { createSmtpServer } from './smtp-server.ts';
import { parseMessage } from './mime.ts';
import { registerApi } from './api.ts';
import { registerCompat } from './compat.ts';

const PASS_HEADERS = /^(reply-to|in-reply-to|references|list-id|precedence|x-(?!mailforge-message$|mj-customid$|mailjet-)[a-z0-9-]+)$/i;

export function register(ctx: Ctx): void {
  const core = createCore(ctx);
  const inbound = createInbound(ctx, core);
  ctx.services.queueMessage = (input) => core.queueMessage(input);
  ctx.services.recordEvent = (e) => core.recordEvent(e);

  registerApi(ctx, core, inbound);
  registerCompat(ctx, core);
  core.start();
  inbound.resumePending();

  // ---- authenticated SMTP submission ----
  const submission = createSmtpServer({
    host: ctx.config.host, port: ctx.config.smtpPort, name: 'submission', requireAuth: true, log: ctx.log,
    authenticate: (user, pass) => {
      const k = ctx.db.get<any>('SELECT * FROM api_keys WHERE public_key = ?', user);
      if (!k || k.secret_hash !== sha256(pass) || ROLE_RANK[k.role as Role] < ROLE_RANK.editor) return null;
      ctx.db.run("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?", k.id);
      return { accountId: k.account_id };
    },
    message: (s, raw) => {
      const acct = s.user.accountId as number;
      const pm = parseMessage(raw);
      const fromEmail = pm.from?.email ?? s.mailFrom;
      if (!isEmail(fromEmail)) return '550 5.7.1 valid From address required';
      try { core.checkSender(acct, fromEmail); } catch (e: any) { return `550 5.7.1 ${e.message}`; }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(pm.headers)) if (PASS_HEADERS.test(k)) headers[k.replace(/(^|-)([a-z])/g, (_m, a, b) => a + b.toUpperCase())] = v;
      const customId = pm.headers['x-mj-customid'];
      const noOpen = pm.headers['x-mailjet-trackopen'] === '0', noClick = pm.headers['x-mailjet-trackclick'] === '0';
      try {
        for (const rcpt of s.rcpts) {
          core.queueMessage({
            accountId: acct, source: 'smtp', to: { email: rcpt, name: [...pm.to, ...pm.cc].find((a) => a.email === rcpt)?.name },
            from: { email: fromEmail, name: pm.from?.name }, replyTo: pm.replyTo?.email, subject: pm.subject, html: pm.html || undefined, text: pm.text || undefined,
            headers, attachments: pm.attachments, customId, trackOpens: !noOpen, trackClicks: !noClick,
          });
        }
      } catch (e: any) { return `554 5.3.0 ${e.message}`; }
    },
  });

  // ---- inbound parse SMTP (no auth) ----
  const inboundSrv = createSmtpServer({
    host: ctx.config.host, port: ctx.config.inboundSmtpPort, name: 'inbound', requireAuth: false, log: ctx.log,
    rcpt: (addr) => (findRoute(ctx, addr) ? undefined : '550 5.1.1 no such mailbox here'),
    message: (s, raw) => {
      const pm = parseMessage(raw);
      for (const rcpt of s.rcpts) {
        inbound.receive({ from: pm.from?.email ?? s.mailFrom, to: rcpt, subject: pm.subject, text: pm.text, html: pm.html, headers: pm.headers, raw: raw.toString('latin1') });
      }
    },
  });

  ctx.bus.on('shutdown', () => { submission.close(); inboundSrv.close(); });
}
