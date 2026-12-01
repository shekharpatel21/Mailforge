// DKIM (rsa-sha256, relaxed/relaxed) signing + key generation using node:crypto.
import { createHash, createSign, generateKeyPairSync } from 'node:crypto';

export function generateDkimKeys(): { privatePem: string; publicB64: string } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicB64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
}

export function canonBodyRelaxed(body: string): string {
  let lines = body.replace(/\r?\n/g, '\r\n').split('\r\n').map((l) => l.replace(/[ \t]+$/, '').replace(/[ \t]+/g, ' '));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.length ? lines.join('\r\n') + '\r\n' : '';
}
export const canonHeaderRelaxed = (name: string, value: string) =>
  `${name.toLowerCase()}:${value.replace(/\r?\n[ \t]/g, ' ').replace(/[ \t]+/g, ' ').trim()}\r\n`;

const SIGN = ['from', 'to', 'cc', 'subject', 'date', 'message-id', 'mime-version', 'content-type', 'reply-to', 'list-unsubscribe', 'list-unsubscribe-post'];

/** Returns the raw message with a DKIM-Signature header prepended. */
export function dkimSign(raw: string, o: { domain: string; selector: string; privateKey: string }): string {
  const i = raw.indexOf('\r\n\r\n');
  const headerBlock = i < 0 ? raw : raw.slice(0, i);
  const body = i < 0 ? '' : raw.slice(i + 4);
  const hdrs: [string, string][] = [];
  for (const line of headerBlock.split('\r\n')) {
    if (/^[ \t]/.test(line) && hdrs.length) hdrs[hdrs.length - 1][1] += '\r\n' + line;
    else { const k = line.indexOf(':'); if (k > 0) hdrs.push([line.slice(0, k), line.slice(k + 1)]); }
  }
  const signed: string[] = [];
  let canon = '';
  for (const name of SIGN) {
    for (let j = hdrs.length - 1; j >= 0; j--) {
      if (hdrs[j][0].toLowerCase() === name && !signed.includes(name)) { canon += canonHeaderRelaxed(hdrs[j][0], hdrs[j][1]); signed.push(name); break; }
    }
  }
  const bh = createHash('sha256').update(canonBodyRelaxed(body)).digest('base64');
  const base = `v=1; a=rsa-sha256; c=relaxed/relaxed; d=${o.domain}; s=${o.selector}; t=${Math.floor(Date.now() / 1000)}; h=${signed.join(':')}; bh=${bh}; b=`;
  const toSign = canon + canonHeaderRelaxed('DKIM-Signature', base).replace(/\r\n$/, '');
  const b = createSign('RSA-SHA256').update(toSign).sign(o.privateKey, 'base64');
  const folded = b.replace(/(.{70})/g, '$1\r\n\t');
  const baseFolded = base.replace(/; /g, ';\r\n\t');
  return `DKIM-Signature: ${baseFolded}${folded}\r\n` + raw;
}
