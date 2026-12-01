import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { openDb } from './core/db.ts';
import { createRouter, startHttp } from './core/http.ts';
import { makeResolveAuth, registerAuthRoutes } from './core/auth.ts';
import type { Config, Ctx } from './core/types.ts';
import { register as registerContacts } from './modules/contacts/index.ts';
import { register as registerContent } from './modules/content/index.ts';
import { register as registerSending } from './modules/sending/index.ts';
import { register as registerAutomation } from './modules/automation/index.ts';

const env = process.env;
const port = Number(env.PORT ?? 3000);
const config: Config = {
  dataDir: resolve(env.DATA_DIR ?? './data'),
  port,
  host: env.HOST ?? '127.0.0.1',
  baseUrl: (env.BASE_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
  smtpPort: Number(env.SMTP_PORT ?? 2525),
  inboundSmtpPort: Number(env.INBOUND_SMTP_PORT ?? 2526),
  publicDir: resolve(env.PUBLIC_DIR ?? './dist/public'),
};

const db = openDb(config.dataDir);
const router = createRouter();
const bus = new EventEmitter();
bus.setMaxListeners(100);
const ctx: Ctx = { db, bus, router, services: {}, config, log: (...a) => console.log(new Date().toISOString().slice(11, 19), ...a) };

registerAuthRoutes(ctx);
// order matters only for services other modules call at runtime, not at registration
registerContacts(ctx);
registerContent(ctx);
registerSending(ctx);
registerAutomation(ctx);

const server = startHttp(ctx, router, makeResolveAuth(ctx));
server.listen(config.port, config.host, () => {
  ctx.log(`Mailforge UI + API   ${config.baseUrl}`);
  ctx.log(`SMTP submission      ${config.host}:${config.smtpPort}  (auth with API key public/secret)`);
  ctx.log(`Inbound parse SMTP   ${config.host}:${config.inboundSmtpPort}`);
  ctx.log(`Data folder          ${config.dataDir}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { bus.emit('shutdown'); server.close(); db.raw.close(); process.exit(0); });
