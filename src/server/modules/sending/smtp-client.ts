// Minimal real SMTP client over node:net / node:tls (EHLO, STARTTLS, implicit TLS, AUTH PLAIN/LOGIN, dot-stuffing).
import net from 'node:net';
import tls from 'node:tls';

export class SmtpError extends Error {
  permanent: boolean; code?: number; stage?: string;
  constructor(msg: string, permanent: boolean, code?: number, stage?: string) { super(msg); this.permanent = permanent; this.code = code; this.stage = stage; }
}

export interface SmtpOpts {
  host: string; port: number; secure?: 'starttls' | 'tls' | 'none'; user?: string; pass?: string;
  helo?: string; from: string; rcpts: string[]; data: string | Buffer; timeoutMs?: number; rejectUnauthorized?: boolean;
}
export interface SmtpResult { response: string; accepted: string[]; rejected: { email: string; reason: string }[] }
interface Resp { code: number; text: string }

class Conn {
  sock: net.Socket; buf = ''; cur: string[] = []; ready: Resp[] = []; waiters: { res: (r: Resp) => void; rej: (e: Error) => void }[] = []; err?: Error;
  onData = (d: Buffer) => {
    this.buf += d.toString('utf8');
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, ''); this.buf = this.buf.slice(i + 1);
      this.cur.push(line);
      if (/^\d{3}( |$)/.test(line)) {
        const r = { code: Number(line.slice(0, 3)), text: this.cur.map((l) => l.slice(4)).join('\n') };
        this.cur = [];
        const w = this.waiters.shift();
        if (w) w.res(r); else this.ready.push(r);
      }
    }
  };
  fail = (e: Error) => { this.err ??= e; for (const w of this.waiters.splice(0)) w.rej(this.err); };
  constructor(sock: net.Socket, timeout: number) {
    this.sock = sock;
    sock.on('data', this.onData);
    sock.on('error', this.fail);
    sock.on('close', () => this.fail(new SmtpError('connection closed', false, undefined, 'connection')));
    sock.setTimeout(timeout, () => { this.fail(new SmtpError('timeout', false, undefined, 'timeout')); sock.destroy(); });
  }
  read(): Promise<Resp> {
    if (this.ready.length) return Promise.resolve(this.ready.shift()!);
    if (this.err) return Promise.reject(this.err);
    return new Promise((res, rej) => this.waiters.push({ res, rej }));
  }
  write(s: string | Buffer) { this.sock.write(s); }
}

export async function smtpSend(o: SmtpOpts): Promise<SmtpResult> {
  const timeout = o.timeoutMs ?? 30000;
  const secure = o.secure ?? 'starttls';
  const helo = o.helo ?? 'mailforge.local';
  const connect = (): Promise<net.Socket> => new Promise((res, rej) => {
    const s: net.Socket = secure === 'tls'
      ? tls.connect({ host: o.host, port: o.port, servername: net.isIP(o.host) ? undefined : o.host, rejectUnauthorized: o.rejectUnauthorized !== false }, () => res(s))
      : net.connect({ host: o.host, port: o.port }, () => res(s));
    s.once('error', rej);
    s.setTimeout(timeout, () => { s.destroy(); rej(new SmtpError('connect timeout', false, undefined, 'connect')); });
  });
  const sock = await connect().catch((e) => { throw e instanceof SmtpError ? e : new SmtpError(`connect failed: ${e.message}`, false, undefined, 'connect'); });
  sock.setTimeout(0); sock.removeAllListeners('error');
  let c = new Conn(sock, timeout);
  const cmd = async (line: string, ok: number[], stage: string): Promise<Resp> => {
    c.write(line + '\r\n');
    return expect(await c.read(), ok, stage);
  };
  const expect = (r: Resp, ok: number[], stage: string): Resp => {
    if (!ok.includes(r.code)) throw new SmtpError(`${stage}: ${r.code} ${r.text}`, r.code >= 500, r.code, stage);
    return r;
  };
  try {
    expect(await c.read(), [220], 'greeting');
    let ehlo = await cmd(`EHLO ${helo}`, [250], 'ehlo');
    if (secure === 'starttls') {
      if (!/\bSTARTTLS\b/i.test(ehlo.text)) throw new SmtpError('server does not support STARTTLS', false, undefined, 'starttls');
      await cmd('STARTTLS', [220], 'starttls');
      c.sock.removeListener('data', c.onData);
      const raw = c.sock;
      const t = await new Promise<tls.TLSSocket>((res, rej) => {
        const ts = tls.connect({ socket: raw, servername: net.isIP(o.host) ? undefined : o.host, rejectUnauthorized: o.rejectUnauthorized !== false }, () => res(ts));
        ts.once('error', rej);
      });
      t.removeAllListeners('error');
      c = new Conn(t, timeout);
      ehlo = await cmd(`EHLO ${helo}`, [250], 'ehlo');
    }
    if (o.user) {
      const mech = /AUTH[ =].*\bPLAIN\b/i.test(ehlo.text) ? 'PLAIN' : /AUTH[ =].*\bLOGIN\b/i.test(ehlo.text) ? 'LOGIN' : /\bAUTH\b/i.test(ehlo.text) ? 'PLAIN' : '';
      if (!mech) throw new SmtpError('server does not advertise AUTH', false, undefined, 'auth');
      try {
        if (mech === 'PLAIN') await cmd('AUTH PLAIN ' + Buffer.from(`\0${o.user}\0${o.pass ?? ''}`).toString('base64'), [235], 'auth');
        else {
          await cmd('AUTH LOGIN', [334], 'auth');
          await cmd(Buffer.from(o.user).toString('base64'), [334], 'auth');
          await cmd(Buffer.from(o.pass ?? '').toString('base64'), [235], 'auth');
        }
      } catch (e: any) { if (e instanceof SmtpError && e.code && e.code >= 500) e.permanent = false; throw e; } // bad creds shouldn't hard-bounce the recipient
    }
    await cmd(`MAIL FROM:<${o.from}>`, [250], 'mail');
    const accepted: string[] = []; const rejected: { email: string; reason: string }[] = [];
    let permAll = true;
    for (const r of o.rcpts) {
      c.write(`RCPT TO:<${r}>\r\n`);
      const resp = await c.read();
      if (resp.code === 250 || resp.code === 251) accepted.push(r);
      else { rejected.push({ email: r, reason: `${resp.code} ${resp.text}` }); if (resp.code < 500) permAll = false; }
    }
    if (!accepted.length) throw new SmtpError(`rcpt: ${rejected.map((x) => x.reason).join('; ')}`, permAll, Number(rejected[0]?.reason.slice(0, 3)), 'rcpt');
    await cmd('DATA', [354], 'data');
    let data = (typeof o.data === 'string' ? o.data : o.data.toString('utf8')).replace(/\r?\n/g, '\r\n');
    if (!data.endsWith('\r\n')) data += '\r\n';
    data = ('\r\n' + data).replace(/\r\n\./g, '\r\n..').slice(2);
    c.write(data + '.\r\n');
    const fin = expect(await c.read(), [250], 'data-end');
    try { c.write('QUIT\r\n'); } catch { /* ignore */ }
    c.sock.end();
    return { response: `${fin.code} ${fin.text}`, accepted, rejected };
  } catch (e) {
    c.sock.destroy();
    throw e;
  }
}
