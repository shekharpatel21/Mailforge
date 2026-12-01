// SMTP relay diagnostics: connect + EHLO + STARTTLS/TLS + AUTH (+ optional MAIL FROM check) without sending, plus friendly hints.
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns';

export interface RelayCfg { host: string; port: number; secure: 'starttls' | 'tls' | 'none'; user?: string; pass?: string; allowSelfSigned?: boolean }
export interface Step { step: string; ok: boolean; detail: string }
export interface ProbeResult { ok: boolean; steps: Step[]; hint: string; error?: string }

const SKIP = (step: string, detail: string): Step => ({ step, ok: true, detail });

export function hintFor(cfg: Partial<RelayCfg>, failedStep: string | undefined, err: string, from?: string): string {
  const host = String(cfg.host ?? '').toLowerCase(), port = Number(cfg.port), sec = cfg.secure;
  const gmail = /gmail|googlemail/.test(host), outlook = /office365|outlook|hotmail|live\.com/.test(host), ses = /amazonaws\.com/.test(host) && /email-smtp/.test(host);
  const e = err.toLowerCase();
  const code = Number(/\b([245]\d\d)\b/.exec(err)?.[1] ?? 0);
  if (!failedStep) return '';
  if (!cfg.host) return 'Enter your SMTP host (for example smtp.gmail.com) or pick a provider preset.';
  if (/enotfound|eai_again|getaddrinfo|dns/.test(e)) return `The host "${cfg.host}" was not found in DNS. Check the spelling (no http:// prefix, no spaces) and that this machine has internet or DNS access.`;
  if (/econnrefused/.test(e)) return `Nothing is listening on ${cfg.host}:${port}. Check the port: 587 = STARTTLS, 465 = TLS (implicit), 25 = plain (often blocked).`;
  if (/etimedout|timeout|ehostunreach|enetunreach/.test(e)) {
    return port === 25 ? 'Port 25 is blocked by most ISPs and cloud hosts. Use port 587 (STARTTLS) or 465 (TLS) instead.'
      : `Timed out connecting to ${cfg.host}:${port}. A firewall or ISP may block this port, or the host/port is wrong. Try 587 (STARTTLS) or 465 (TLS).`;
  }
  if (/self.signed|unable to verify|certificate|cert_|altnames|hostname\/ip does not match|ssl|tls/.test(e) && failedStep !== 'auth') {
    if (/wrong version number|packet length|unknown protocol|record layer/.test(e)) {
      return port === 465 ? 'Port 465 expects Security = TLS (implicit). Change Security to "TLS".' : port === 587 ? 'Port 587 expects Security = STARTTLS, not TLS.' : 'The server does not speak TLS on this port. Try Security = STARTTLS (587) or None.';
    }
    if (/self.signed|unable to verify|certificate has expired|hostname|altnames|cert/.test(e)) return 'The server certificate is not trusted (self-signed, expired, or the name does not match). If you trust this server, enable "Allow self-signed certificates"; otherwise use the exact host name from your provider.';
    return 'TLS negotiation failed. Check the Security setting against the port: 587 = STARTTLS, 465 = TLS.';
  }
  if (failedStep === 'starttls' && /does not support starttls/.test(e)) return 'This server does not offer STARTTLS on this port. If the port is 465 choose Security = TLS; for a local/dev server choose None.';
  if (failedStep === 'connect' || failedStep === 'greeting') {
    if (port === 465 && sec !== 'tls') return 'Port 465 is implicit TLS. Set Security to "TLS".';
    if (port === 587 && sec === 'tls') return 'Port 587 uses STARTTLS. Set Security to "STARTTLS".';
    if (/closed/.test(e)) return `The server closed the connection immediately. Check host/port and the Security setting (587 = STARTTLS, 465 = TLS).`;
  }
  if (failedStep === 'auth' || code === 535 || code === 534 || code === 530) {
    if (/does not advertise auth/.test(e)) return sec === 'none' ? 'The server only offers login after TLS. Set Security to STARTTLS or TLS.' : 'The server does not offer authentication. Remove the username/password, or check the host and port.';
    if (gmail) return 'Gmail rejected the login. Turn on 2-Step Verification for the Google account, then create an App Password (myaccount.google.com/apppasswords) and use that 16-character password here, not your normal password. Username must be the full Gmail address.';
    if (outlook) return 'Microsoft rejected the login. Use the full mailbox address as username, and an app password if MFA is on. SMTP AUTH must be enabled for the mailbox (Microsoft 365 admin > Active users > Mail > Manage email apps > Authenticated SMTP).';
    if (ses) return 'Amazon SES needs SMTP credentials (created in the SES console, not your AWS login or IAM access keys) and the host for the same region as your verified identity.';
    if (code === 534 || code === 530) return 'The server requires a secure connection or a different auth method before login. Set Security to STARTTLS (587) or TLS (465).';
    return 'The server rejected the username or password (535). Re-enter the password (the saved one shows as ********; type it again to replace it). Many providers need an app-specific password or an API key as password.';
  }
  if (failedStep === 'sender' || code === 550 || code === 553 || code === 554 || code === 501) {
    const f = from ? ` "${from}"` : '';
    if (gmail || outlook || ses || /sender|from|not (owned|authorized|permitted|allowed)|verify|identity|spoof/.test(e)) {
      return `The relay rejected the From address${f}. ${gmail ? 'Gmail' : outlook ? 'Outlook/Microsoft 365' : ses ? 'Amazon SES' : 'Most relays'} only accept a From that matches the authenticated user${ses ? ' or a verified identity in the same SES region (and in sandbox, a verified recipient)' : ''}. Use ${cfg.user || 'your SMTP username'} as the From address.`;
    }
    return `The relay rejected the From address${f}. Use an address your provider has verified, typically the SMTP username (${cfg.user || 'user'}) or a verified sender/domain.`;
  }
  if (failedStep === 'recipient' && code >= 500) return 'The relay rejected the recipient address. Check it for typos; some relays in sandbox mode only deliver to verified recipients.';
  if (code === 421 || code === 450 || code === 451 || code === 452) return 'The relay is temporarily refusing mail (rate limit or greylisting). Wait a few minutes and try again.';
  if (/econnreset|closed|epipe/.test(e)) return 'The connection was dropped by the server. Check host, port and Security (587 = STARTTLS, 465 = TLS, 25 = plain).';
  return 'Check host, port, Security and credentials against your provider documentation.';
}

function lookup(host: string): Promise<string> {
  if (net.isIP(host)) return Promise.resolve(host);
  return new Promise((res, rej) => dns.lookup(host, (e, a) => (e ? rej(e) : res(a))));
}
const errText = (e: any) => String(e?.code && !String(e.message).includes(e.code) ? `${e.code}: ${e.message}` : e?.message ?? e);

/** Line-oriented reader over a socket; resolves on a full (possibly multi-line) reply. */
function reader(sock: net.Socket) {
  let buf = '', cur: string[] = []; const q: { code: number; text: string }[] = []; let w: ((r: any) => void) | null = null; let err: Error | null = null; let wr: ((e: Error) => void) | null = null;
  const on = (d: Buffer) => {
    buf += d.toString('utf8'); let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); cur.push(line);
      if (/^\d{3}( |$)/.test(line)) { const r = { code: Number(line.slice(0, 3)), text: cur.map((l) => l.slice(4)).join('\n') }; cur = []; if (w) { const f = w; w = null; wr = null; f(r); } else q.push(r); }
    }
  };
  const fail = (e: Error) => { err ??= e; if (wr) { const f = wr; w = null; wr = null; f(err); } };
  sock.on('data', on); sock.on('error', fail); sock.on('close', () => fail(new Error('connection closed by server')));
  return {
    read: (ms: number) => new Promise<{ code: number; text: string }>((res, rej) => {
      if (q.length) return res(q.shift()!);
      if (err) return rej(err);
      const t = setTimeout(() => { w = null; wr = null; rej(new Error('timeout waiting for server reply')); }, ms);
      w = (r) => { clearTimeout(t); res(r); }; wr = (e) => { clearTimeout(t); rej(e); };
    }),
    detach: () => { sock.removeListener('data', on); },
  };
}

export async function probeSmtp(cfg: RelayCfg, opts: { from?: string; timeoutMs?: number; helo?: string } = {}): Promise<ProbeResult> {
  const steps: Step[] = []; const to = opts.timeoutMs ?? 10000; const helo = opts.helo ?? 'mailforge.local';
  let sock: net.Socket | undefined;
  const fail = (step: string, e: any): ProbeResult => {
    const msg = errText(e); steps.push({ step, ok: false, detail: msg });
    try { sock?.destroy(); } catch { /* */ }
    return { ok: false, steps, hint: hintFor(cfg, step, msg, opts.from), error: `${step}: ${msg}` };
  };
  if (!cfg.host) return fail('config', new Error('SMTP host is empty'));
  if (!(cfg.port > 0 && cfg.port < 65536)) return fail('config', new Error('SMTP port is invalid'));
  let addr: string;
  try { addr = await lookup(cfg.host); steps.push({ step: 'dns', ok: true, detail: `${cfg.host} -> ${addr}` }); } catch (e) { return fail('dns', e); }
  const rejectUnauthorized = !cfg.allowSelfSigned;
  const servername = net.isIP(cfg.host) ? undefined : cfg.host;
  try {
    sock = await new Promise<net.Socket>((res, rej) => {
      const s: net.Socket = cfg.secure === 'tls' ? tls.connect({ host: addr, port: cfg.port, servername, rejectUnauthorized }, () => res(s)) : net.connect({ host: addr, port: cfg.port }, () => res(s));
      s.once('error', rej); s.setTimeout(to, () => { s.destroy(); rej(Object.assign(new Error(`timeout after ${to}ms`), { code: 'ETIMEDOUT' })); });
    });
    sock.setTimeout(0); sock.removeAllListeners('error');
    steps.push({ step: 'connect', ok: true, detail: `connected to ${cfg.host}:${cfg.port}${cfg.secure === 'tls' ? ' (TLS established)' : ''}` });
  } catch (e) { return fail('connect', e); }
  let rd = reader(sock);
  const cmd = async (line: string) => { sock!.write(line + '\r\n'); return rd.read(to); };
  try {
    let g;
    try { g = await rd.read(to); } catch (e) { return fail('greeting', e); }
    if (g.code !== 220) return fail('greeting', new Error(`${g.code} ${g.text}`));
    steps.push({ step: 'greeting', ok: true, detail: `${g.code} ${g.text.split('\n')[0]}` });
    let eh = await cmd(`EHLO ${helo}`);
    if (eh.code !== 250) return fail('ehlo', new Error(`${eh.code} ${eh.text}`));
    steps.push({ step: 'ehlo', ok: true, detail: `250 ${eh.text.split('\n').slice(1).join(', ').slice(0, 200) || 'ok'}` });
    if (cfg.secure === 'starttls') {
      if (!/\bSTARTTLS\b/i.test(eh.text)) return fail('starttls', new Error('server does not support STARTTLS'));
      const r = await cmd('STARTTLS');
      if (r.code !== 220) return fail('starttls', new Error(`${r.code} ${r.text}`));
      rd.detach();
      const raw = sock;
      let ts: tls.TLSSocket;
      try {
        ts = await new Promise<tls.TLSSocket>((res, rej) => { const t = tls.connect({ socket: raw, servername, rejectUnauthorized }, () => res(t)); t.once('error', rej); });
      } catch (e) { return fail('starttls', e); }
      ts.removeAllListeners('error'); sock = ts; rd = reader(ts);
      steps.push({ step: 'starttls', ok: true, detail: `TLS established (${ts.getProtocol() ?? 'tls'}${ts.authorized ? ', certificate trusted' : ', certificate NOT verified'})` });
      eh = await cmd(`EHLO ${helo}`);
      if (eh.code !== 250) return fail('ehlo', new Error(`${eh.code} ${eh.text}`));
    } else steps.push(SKIP('starttls', cfg.secure === 'tls' ? 'implicit TLS, no STARTTLS needed' : 'skipped (Security = None, connection is NOT encrypted)'));
    if (cfg.user) {
      const adv = /(?:^|\n)AUTH[ =](.*)/i.exec(eh.text)?.[1] ?? '';
      if (!/AUTH/i.test(eh.text)) return fail('auth', new Error('server does not advertise AUTH' + (cfg.secure === 'none' ? ' (before TLS)' : '')));
      let r;
      if (/\bPLAIN\b/i.test(adv) || !/\bLOGIN\b/i.test(adv)) r = await cmd('AUTH PLAIN ' + Buffer.from(`\0${cfg.user}\0${cfg.pass ?? ''}`).toString('base64'));
      else {
        r = await cmd('AUTH LOGIN');
        if (r.code === 334) { r = await cmd(Buffer.from(cfg.user).toString('base64')); if (r.code === 334) r = await cmd(Buffer.from(cfg.pass ?? '').toString('base64')); }
      }
      if (r.code !== 235) return fail('auth', new Error(`${r.code} ${r.text}`));
      steps.push({ step: 'auth', ok: true, detail: `authenticated as ${cfg.user}` });
    } else steps.push(SKIP('auth', 'no username configured, skipping authentication'));
    if (opts.from) {
      const r = await cmd(`MAIL FROM:<${opts.from}>`);
      if (r.code !== 250) return fail('sender', new Error(`${r.code} ${r.text}`));
      steps.push({ step: 'sender', ok: true, detail: `From <${opts.from}> accepted (nothing was sent)` });
      await cmd('RSET').catch(() => null);
    }
    try { sock.write('QUIT\r\n'); } catch { /* */ }
    sock.end(); setTimeout(() => sock?.destroy(), 500).unref();
    return { ok: true, steps, hint: '' };
  } catch (e) {
    const last = steps[steps.length - 1]?.step;
    const next = !last ? 'greeting' : last === 'greeting' ? 'ehlo' : last === 'ehlo' ? (cfg.secure === 'starttls' ? 'starttls' : cfg.user ? 'auth' : 'sender') : last === 'starttls' ? (cfg.user ? 'auth' : 'sender') : last === 'auth' ? 'sender' : 'connect';
    return fail(next, e);
  }
}
