// Small ESMTP server (plain TCP). Used for authenticated submission and for inbound Parse.
import net from 'node:net';
import { makeFailLimiter } from '../../core/util.ts';

const authFails = makeFailLimiter(10, 15 * 60 * 1000);

export interface SmtpSession {
  id: number; remote: string; helo: string; mailFrom: string; rcpts: string[]; user: any; authed: boolean;
}
export interface SmtpServerOpts {
  host: string; port: number; hostname?: string; maxSize?: number; requireAuth: boolean; name: string;
  authenticate?: (user: string, pass: string) => any | null;
  /** return an error reply text ("550 ...") to reject, nothing to accept */
  rcpt?: (addr: string, s: SmtpSession) => string | void;
  /** return an error reply text ("554 ...") to reject, nothing to accept */
  message: (s: SmtpSession, raw: Buffer) => Promise<string | void> | string | void;
  log: (...a: unknown[]) => void;
}

let sessionSeq = 0;

export function createSmtpServer(o: SmtpServerOpts): net.Server {
  const max = o.maxSize ?? 25 * 1024 * 1024;
  const hostname = o.hostname ?? 'mailforge.local';
  const server = net.createServer((sock) => {
    const s: SmtpSession = { id: ++sessionSeq, remote: sock.remoteAddress ?? '', helo: '', mailFrom: '', rcpts: [], user: null, authed: false };
    let buf: Buffer = Buffer.alloc(0);
    let mode: 'cmd' | 'data' | 'auth-plain' | 'auth-user' | 'auth-pass' = 'cmd';
    let dataChunks: Buffer[] = []; let dataLen = 0; let tail: Buffer = Buffer.alloc(0);
    let tooBig = false;
    let busy = false;
    let loginUser = '';
    let sawMail = false;
    const reply = (t: string) => { if (!sock.destroyed) sock.write(t + '\r\n'); };
    sock.setTimeout(5 * 60 * 1000, () => { reply('421 4.4.2 timeout'); sock.destroy(); });
    sock.on('error', () => { /* ignore */ });
    reply(`220 ${hostname} ESMTP Mailforge ${o.name}`);

    const resetTx = () => { s.mailFrom = ''; s.rcpts = []; sawMail = false; };

    const doAuth = (user: string, pass: string) => {
      const ip = sock.remoteAddress ?? '';
      if (authFails.blocked(ip)) { reply('421 4.7.0 too many failed logins, try again later'); return sock.end(); }
      const u = o.authenticate?.(user, pass);
      if (u) { s.user = u; s.authed = true; authFails.reset(ip); reply('235 2.7.0 Authentication successful'); }
      else { authFails.fail(ip); reply('535 5.7.8 Authentication credentials invalid'); }
    };

    const handleLine = (line: string) => {
      if (mode === 'auth-plain') {
        mode = 'cmd';
        if (line === '*') return reply('501 5.0.0 auth cancelled');
        const parts = Buffer.from(line, 'base64').toString('utf8').split('\0');
        return doAuth(parts[1] ?? '', parts[2] ?? '');
      }
      if (mode === 'auth-user') { loginUser = Buffer.from(line, 'base64').toString('utf8'); mode = 'auth-pass'; return reply('334 ' + Buffer.from('Password:').toString('base64')); }
      if (mode === 'auth-pass') { mode = 'cmd'; return doAuth(loginUser, Buffer.from(line, 'base64').toString('utf8')); }

      const m = /^(\w+)(?:\s+(.*))?$/.exec(line.trim());
      if (!m) return reply('500 5.5.2 syntax error');
      const verb = m[1].toUpperCase();
      const arg = m[2] ?? '';
      switch (verb) {
        case 'EHLO': case 'HELO': {
          s.helo = arg; resetTx();
          if (verb === 'HELO') return reply(`250 ${hostname}`);
          const lines = [`${hostname} greets ${s.remote || 'you'}`, `SIZE ${max}`, '8BITMIME'];
          if (o.authenticate) lines.push('AUTH PLAIN LOGIN');
          return reply(lines.map((l, i) => `250${i === lines.length - 1 ? ' ' : '-'}${l}`).join('\r\n'));
        }
        case 'AUTH': {
          if (!o.authenticate) return reply('503 5.5.1 auth not available');
          const [mech, initial] = arg.split(/\s+/);
          if (/^PLAIN$/i.test(mech)) {
            if (initial) { const parts = Buffer.from(initial, 'base64').toString('utf8').split('\0'); return doAuth(parts[1] ?? '', parts[2] ?? ''); }
            mode = 'auth-plain'; return reply('334 ');
          }
          if (/^LOGIN$/i.test(mech)) {
            if (initial) { loginUser = Buffer.from(initial, 'base64').toString('utf8'); mode = 'auth-pass'; return reply('334 ' + Buffer.from('Password:').toString('base64')); }
            mode = 'auth-user'; return reply('334 ' + Buffer.from('Username:').toString('base64'));
          }
          return reply('504 5.5.4 unsupported mechanism');
        }
        case 'MAIL': {
          if (o.requireAuth && !s.authed) return reply('530 5.7.0 Authentication required');
          const mm = /^FROM:\s*<([^>]*)>(.*)$/i.exec(arg) ?? /^FROM:\s*(\S*)(.*)$/i.exec(arg);
          if (!mm) return reply('501 5.5.4 syntax: MAIL FROM:<address>');
          const size = /SIZE=(\d+)/i.exec(mm[2] ?? '');
          if (size && Number(size[1]) > max) return reply('552 5.3.4 message size exceeds limit');
          s.mailFrom = mm[1].trim().toLowerCase(); s.rcpts = []; sawMail = true;
          return reply('250 2.1.0 OK');
        }
        case 'RCPT': {
          if (!sawMail) return reply('503 5.5.1 need MAIL first');
          const mm = /^TO:\s*<([^>]*)>/i.exec(arg) ?? /^TO:\s*(\S+)/i.exec(arg);
          if (!mm || !mm[1].includes('@')) return reply('501 5.1.3 bad recipient address');
          if (s.rcpts.length >= 100) return reply('452 4.5.3 too many recipients');
          const addr = mm[1].trim().toLowerCase();
          const err = o.rcpt?.(addr, s);
          if (err) return reply(err);
          s.rcpts.push(addr);
          return reply('250 2.1.5 OK');
        }
        case 'DATA': {
          if (!sawMail || !s.rcpts.length) return reply('503 5.5.1 need MAIL and RCPT first');
          mode = 'data'; dataChunks = [Buffer.from('\r\n')]; dataLen = 2; tail = Buffer.from('\r\n'); tooBig = false;
          return reply('354 End data with <CR><LF>.<CR><LF>');
        }
        case 'RSET': resetTx(); return reply('250 2.0.0 OK');
        case 'NOOP': return reply('250 2.0.0 OK');
        case 'VRFY': return reply('252 2.5.2 cannot verify');
        case 'QUIT': reply('221 2.0.0 Bye'); sock.end(); return;
        case 'STARTTLS': return reply('502 5.5.1 STARTTLS not offered');
        default: return reply('502 5.5.2 command not recognized');
      }
    };

    const pump = () => {
      while (!busy && !sock.destroyed) {
        if (mode === 'data') {
          const hay = Buffer.concat([tail, buf]);
          const before = dataLen;
          const chunk = buf; buf = Buffer.alloc(0);
          const idx = hay.indexOf('\r\n.\r\n');
          if (!tooBig) { dataChunks.push(chunk); dataLen += chunk.length; }
          if (idx < 0) {
            tail = hay.subarray(-4);
            if (dataLen > max) { tooBig = true; dataChunks = []; }
            return;
          }
          let body = Buffer.alloc(0); let rest: Buffer;
          if (!tooBig) {
            const all = Buffer.concat(dataChunks);
            const end = before - tail.length + idx + 2;
            body = all.subarray(0, end); rest = all.subarray(end + 3);
          } else rest = hay.subarray(idx + 5);
          buf = Buffer.from(rest); mode = 'cmd'; dataChunks = []; dataLen = 0;
          if (tooBig || body.length > max) { reply('552 5.3.4 message too big'); resetTx(); continue; }
          const raw = Buffer.from(body.toString('latin1').replace(/\r\n\.\./g, '\r\n.').slice(2), 'latin1');
          busy = true;
          Promise.resolve().then(() => o.message(s, raw)).then((err) => {
            reply(err ? err : `250 2.0.0 OK queued as ${s.id}`);
          }).catch((e) => { o.log('smtp message error', e?.message); reply('451 4.3.0 local error in processing'); })
            .finally(() => { resetTx(); busy = false; pump(); });
          return;
        }
        const i = buf.indexOf('\n');
        if (i < 0) { if (buf.length > 8192) { reply('500 5.5.2 line too long'); sock.destroy(); } return; }
        const line = buf.subarray(0, i).toString('utf8').replace(/\r$/, '');
        buf = buf.subarray(i + 1);
        try { handleLine(line); } catch (e: any) { o.log('smtp error', e?.message); reply('451 4.3.0 error'); }
      }
    };
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); pump(); });
  });
  server.on('error', (e: any) => o.log(`smtp ${o.name} server error on port ${o.port}: ${e.message}`));
  server.listen(o.port, o.host);
  return server;
}
