// Settings → Domains: add a sending domain and connect it with a step-by-step DNS wizard.
import { useEffect, useState } from 'react';
import { api, items } from '../api';
import { Async, Badge, Button, Confirm, Empty, Modal, StatusBadge, act, copy, fmtDate, parse, useApp, useAsync } from '../ui';

// How to add a TXT record at the common DNS providers.
const PROVIDERS: [string, string, string[]][] = [
  ['hostinger', 'Hostinger', ['hPanel → Domains → click your domain → "DNS / Nameservers" (left menu).', 'In "Manage DNS records": Type = TXT.', 'Name = the short Name from the table: "@" ONLY for SPF, "mailforge._domainkey" for DKIM, "_dmarc" for DMARC.', 'TXT value = paste. TTL = leave the default. Click "Add Record".', 'Repeat for each of the 3 records. They appear in the list below the form: check the Name column shows 3 different names.']],
  ['vercel', 'Vercel', ['vercel.com → Domains (top menu) → click your domain.', 'Scroll to "DNS Records". Fill the form: Name, Type = TXT, Value, TTL = leave default.', 'Name: leave EMPTY for SPF (empty = the domain itself, "@"). Type "mailforge._domainkey" for DKIM and "_dmarc" for DMARC.', 'Value: paste (no quotes). Click "Add". Repeat for each of the 3 records.']],
  ['godaddy', 'GoDaddy', ['Sign in at godaddy.com → My Products.', 'Next to your domain click "DNS" (or Domain → Manage DNS).', 'Click "Add New Record" → Type: TXT.', 'Name: the short name from the table (@ only for SPF). Value: paste. TTL: 1 hour.', 'Save. Repeat for the other 2 records.']],
  ['cloudflare', 'Cloudflare', ['dash.cloudflare.com → your domain → DNS → Records.', 'Click "Add record" → Type: TXT.', 'Name: the short name (@ only for SPF). Content: paste. TTL: Auto.', 'Save. Repeat for the other 2.']],
  ['namecheap', 'Namecheap', ['Domain List → Manage next to your domain → Advanced DNS.', 'Under "Host records" click "Add new record" → TXT Record.', 'Host: the short name (@ only for SPF). Value: paste. TTL: Automatic.', 'Click the green ✓ to save. Repeat for the other 2.']],
  ['bigrock', 'BigRock / ResellerClub / ZNetLive', ['Sign in → Manage Orders → List/Search Orders → click your domain.', 'Open "DNS Management" → Manage DNS → tab "TXT Records".', 'Click "Add TXT Record". Host Name: the short name; leave it EMPTY for SPF (the @ record).', 'Value: paste. TTL: 3600. Add Record. Repeat for the other 2.']],
  ['cpanel', 'cPanel hosting (Zone Editor)', ['cPanel → Domains → Zone Editor → "Manage" next to your domain.', 'Click "+ Add Record" → Type: TXT.', 'Name: type the short name; cPanel adds your domain itself. For SPF type just your domain name.', 'Record: paste the value. Save. Repeat for the other 2.']],
  ['google', 'Google / Squarespace Domains', ['Open your domain → DNS → Custom records → Manage custom records.', 'Create new record → Host name: the short name (empty or @ for SPF). Type: TXT.', 'Data: paste the value. TTL: 3600. Save.']],
  ['route53', 'Amazon Route 53', ['Route 53 → Hosted zones → your domain → Create record.', 'Record name: the short name (leave empty for SPF). Type: TXT.', 'Value: paste the value INSIDE double quotes. For the long DKIM key split it into two quoted parts: "part1" "part2".', 'Create records.']],
  ['other', 'Other / not sure', ['Sign in where your DNS is managed (see "Your DNS is managed at" above).', 'Find "DNS", "DNS zone", "Zone editor" or "Advanced DNS".', 'Add a TXT record for each row of the table: Name/Host = the short name, Value = the value.', 'If the panel shows ".yourdomain.com" after the Name box, type only the short name.']],
];
const NS_TO_PROVIDER: Record<string, string> = { Vercel: 'vercel', GoDaddy: 'godaddy', Hostinger: 'hostinger', Cloudflare: 'cloudflare', Namecheap: 'namecheap', BigRock: 'bigrock', Google: 'google', Squarespace: 'google', 'Amazon Route 53': 'route53' };

const cleanDomain = (v: string) => v.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^.*@/, '').replace(/^www\./, '').replace(/[/?#].*$/, '').replace(/\.$/, '');
const short = (v: string, n = 48) => (v.length > n ? v.slice(0, n) + '…' : v);

function Copyable({ text, label }: { text: string; label?: string }) {
  return <div className="dns-copy"><code className="mono" title={text}>{label ?? text}</code><Button size="sm" onClick={() => copy(text)} aria-label={`Copy ${text.slice(0, 30)}`}>Copy</Button></div>;
}

function CheckRow({ k, r, rec }: { k: string; r: any; rec?: any }) {
  if (!r) return null;
  return <div className={`dns-res ${r.ok ? 'ok' : 'bad'}`}>
    <div className="row"><span className="dns-ico">{r.ok ? '✓' : '✗'}</span><b>{k.toUpperCase()}</b><span className="muted sm mono grow">{r.host}</span><Badge kind={r.ok ? 'ok' : 'bad'}>{r.ok ? 'found & correct' : 'not OK'}</Badge></div>
    {!r.ok && r.fix && <div className="dns-fix"><b>How to fix:</b> {r.fix}</div>}
    {!r.ok && !r.fix && rec && <div className="dns-fix"><b>How to fix:</b> add a TXT record with Name <span className="mono">{rec.name}</span> and the value from step 2.</div>}
    {r.found?.length > 0 && <details className="sm"><summary className="muted">What DNS returns at {r.host} now ({r.found.length})</summary>{r.found.map((v: string, i: number) => <div key={i} className="mono dns-found">{v}</div>)}</details>}
  </div>;
}

/** Fully worked example (fake domain) so people see exactly what a finished setup looks like. */
function WorkedExample() {
  const rows = [
    ['TXT', '@', 'v=spf1 a mx include:zoho.in ~all', 'Zoho Mail (India) is allowed to send for sharmasweets.in'],
    ['TXT', 'mailforge._domainkey', 'v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA2x…IDAQAB', 'Public key (yours is in step 2, about 400 characters)'],
    ['TXT', '_dmarc', 'v=DMARC1; p=none; rua=mailto:dmarc@sharmasweets.in', 'Report-only policy, never blocks mail'],
  ];
  return <div className="col guide">
    <div>Example: <b>Sharma Sweets</b> owns <span className="mono">sharmasweets.in</span> (DNS at Hostinger) and sends through <b>Zoho Mail India</b> (Settings → Delivery → relay smtp.zoho.in).</div>
    <table className="t guide-t"><thead><tr><th>Type</th><th>Name</th><th>Value</th><th>Why</th></tr></thead><tbody>{rows.map((r) => <tr key={r[1]}><td>{r[0]}</td><td className="mono"><b>{r[1]}</b></td><td className="mono" style={{ wordBreak: 'break-all' }}>{r[2]}</td><td className="muted sm">{r[3]}</td></tr>)}</tbody></table>
    <b>What the Hostinger "Manage DNS records" form looks like for the DKIM row</b>
    <div className="dns-mock">
      <div><label>Type</label><span>TXT</span></div>
      <div><label>Name</label><span className="mono">mailforge._domainkey</span><em>✓ NOT "@"</em></div>
      <div><label>TXT value</label><span className="mono">v=DKIM1; k=rsa; p=MIIBIjANBgkq…</span><em>✓ one line, no quotes</em></div>
      <div><label>TTL</label><span>14400 (default)</span></div>
    </div>
    <b>After saving, the record list must show 3 DIFFERENT names:</b>
    <table className="t guide-t"><thead><tr><th>Type</th><th>Name</th><th>Content starts with</th></tr></thead><tbody><tr><td>TXT</td><td className="mono">@</td><td className="mono">v=spf1 …</td></tr><tr><td>TXT</td><td className="mono">mailforge._domainkey</td><td className="mono">v=DKIM1 …</td></tr><tr><td>TXT</td><td className="mono">_dmarc</td><td className="mono">v=DMARC1 …</td></tr></tbody></table>
    <div className="dns-wrong"><b>✗ Mistake 1: all 3 records on Name "@".</b> Then DKIM and DMARC sit on sharmasweets.in itself, where nobody looks for them. Fix: delete the v=DKIM1 and v=DMARC1 records that have Name "@" and add them again with Names <span className="mono">mailforge._domainkey</span> and <span className="mono">_dmarc</span>.</div>
    <div className="dns-wrong"><b>✗ Mistake 2: full name in the Name box.</b> <span className="mono">mailforge._domainkey.sharmasweets.in</span> becomes <span className="mono">mailforge._domainkey.sharmasweets.in.sharmasweets.in</span>. Type only the short name.</div>
    <div className="dns-wrong"><b>✗ Mistake 3: a second SPF record.</b> If one already exists (e.g. <span className="mono">v=spf1 include:zoho.in ~all</span>), edit it. Two records starting with v=spf1 = both ignored.</div>
    <div>Wait ~15 minutes → click <b>Check DNS</b> → all three turn green ✓ → status <StatusBadge s="verified" />. Now any address <span className="mono">@sharmasweets.in</span> can send, and emails are DKIM-signed.</div>
  </div>;
}

function Wizard({ dom, onClose, onChanged }: { dom: any; onClose: () => void; onChanged: () => void }) {
  const { isAdmin, settings } = useApp();
  const [d, setD] = useState<any>(dom);
  const [ns, setNs] = useState<any>(null);
  const [prov, setProv] = useState('');
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showEx, setShowEx] = useState(false);
  useEffect(() => {
    api.get(`/api/domains/${dom.id}/nameservers`).then((r) => { setNs(r); if (r?.provider && NS_TO_PROVIDER[r.provider]) setProv((p) => p || NS_TO_PROVIDER[r.provider]); }).catch(() => setNs({ ns: [], provider: null, error: 'lookup failed' }));
  }, [dom.id]);
  const recs: any[] = d.records ?? [];
  const res = parse(d.check_result, null);
  const relay = settings['delivery.mode'] === 'relay';
  const check = async () => {
    setBusy(true);
    const r = await act(() => api.post(`/api/domains/${d.id}/check`));
    setBusy(false);
    if (r) { setD(r); onChanged(); }
  };
  const p = PROVIDERS.find((x) => x[0] === prov);
  const all = recs.map((r) => `${r.type}\t${full ? r.host : r.name}\t${r.value}`).join('\n');
  return <Modal title={`Connect ${d.domain}`} size="xl" onClose={onClose} footer={<><Button onClick={() => setShowEx(!showEx)}>{showEx ? 'Hide example' : 'See a worked example'}</Button><span className="grow" /><Button onClick={onClose}>Close</Button>{isAdmin && <Button variant="primary" disabled={busy} onClick={check}>{busy ? 'Checking…' : 'Check DNS now'}</Button>}</>}>
    <div className="col dns-wiz">
      {showEx && <div className="card card-b dns-example"><WorkedExample /></div>}

      {!relay && <div className="dns-warn">You are in <b>Local mode</b>. If you will send through Zoho, Gmail, Outlook or SES, set it in <a href="#/settings/delivery" onClick={onClose}>Settings → Delivery</a> first. Then the SPF value below includes your provider automatically.</div>}

      <section>
        <h3><span className="dns-n">1</span> Open your DNS panel</h3>
        <div className="muted">Add the records where your domain's <b>DNS is managed</b>. That is usually where you bought it, unless you moved the nameservers (for example to Cloudflare or your hosting).</div>
        <div className="dns-ns">{ns === null ? <span className="muted">Looking up where {d.domain}'s DNS is managed…</span>
          : ns.ns?.length ? <>Your DNS is managed at: <b>{ns.provider ?? 'an unknown provider'}</b> <span className="muted sm mono">({ns.ns.join(', ')})</span></>
            : <span className="muted">Could not find nameservers for {d.domain} ({ns.error || 'no answer'}). Check the domain spelling, or your internet connection.</span>}</div>
        <div className="row wrap gap-s">{PROVIDERS.map(([k, l]) => <Button key={k} size="sm" variant={prov === k ? 'primary' : ''} onClick={() => setProv(prov === k ? '' : k)}>{l}</Button>)}</div>
        {p && <ol className="guide-steps dns-prov">{p[2].map((s, i) => <li key={i}>{s}</li>)}</ol>}
      </section>

      <section>
        <h3><span className="dns-n">2</span> Add these 3 TXT records, each with its own Name</h3>
        <div className="dns-warn"><b>Important:</b> only SPF uses Name <span className="mono">@</span>. DKIM and DMARC each have their own Name. Putting all 3 on <span className="mono">@</span> is the most common reason the check fails.</div>
        <label className="chk sm"><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />My DNS panel needs the full name (e.g. Route 53). Most panels, including Hostinger and GoDaddy, do NOT: leave this off.</label>
        <div className="dns-table" role="table">
          <div className="dns-tr dns-th" role="row"><span>Type</span><span>Name / Host</span><span>Value</span><span>TTL</span></div>
          {recs.map((r) => {
            const st = res?.[r.purpose.toLowerCase()];
            return <div key={r.purpose} className="dns-rec">
              <div className="dns-tr" role="row">
                <span><Badge kind="hot">{r.type}</Badge><div className="sm"><b>{r.purpose}</b>{st && <span className={st.ok ? 'ok-t' : 'bad-t'}> {st.ok ? '✓' : '✗'}</span>}</div></span>
                <span><Copyable text={full ? r.host : r.name} /></span>
                <span><Copyable text={r.value} label={short(r.value)} /></span>
                <span className="mono sm">{r.ttl ?? 3600}</span>
              </div>
              <div className="dns-why"><b>Why:</b> {r.why} {r.note && <><br /><b>Note:</b> {r.note}</>}</div>
            </div>;
          })}
        </div>
        <div className="row"><Button size="sm" onClick={() => copy(all)}>Copy all 3 records</Button><span className="muted sm">Name "@" means the domain itself ({d.domain}). Some panels want it empty instead.</span></div>
      </section>

      <section>
        <h3><span className="dns-n">3</span> Wait, then check</h3>
        <div className="muted">New records usually work in 5–30 minutes, sometimes up to 24 hours. Then click <b>Check DNS now</b>. Each record turns green, or shows exactly what to fix.</div>
        {res?.summary && <div className="dns-warn"><b>Main problem:</b> {res.summary}</div>}
        {res && !res.forced ? <div className="col gap-s">{['spf', 'dkim', 'dmarc'].map((k) => <CheckRow key={k} k={k} r={res[k]} rec={recs.find((x) => x.purpose.toLowerCase() === k)} />)}<div className="muted sm">Last checked {fmtDate(d.checked_at)} · status <StatusBadge s={d.status} /></div></div>
          : res?.forced ? <div className="muted">This domain was force-verified by an admin, without a DNS check.</div>
            : <div className="muted sm">Not checked yet.</div>}
        {d.status === 'verified' && <div className="ok-box dns-done">🎉 <b>{d.domain} is connected.</b> Any address @{d.domain} can be used as a sender, and every email is DKIM-signed.</div>}
        {d.status === 'partial' && <div className="dns-warn"><b>Partly connected:</b> DKIM works (emails are signed), but SPF or DMARC still need fixing for best delivery.</div>}
      </section>
    </div>
  </Modal>;
}

export function Domains() {
  const { isAdmin } = useApp();
  const q = useAsync(() => api.get('/api/domains'), []);
  const [d, setD] = useState('');
  const [open, setOpen] = useState<any>(null);
  const [del, setDel] = useState<any>(null);
  const [busy, setBusy] = useState(0);
  const typed = cleanDomain(d);
  const add = async () => {
    const r = await act(() => api.post('/api/domains', { domain: typed }), 'Domain added. Now add the DNS records.');
    if (r) { setD(''); q.reload(); setOpen(r); }
  };
  return <div className="col">
    <div className="card card-b dns-intro">
      <h3>Connect your domain in 3 steps</h3>
      <ol className="dns-steps"><li><b>Add</b> your domain below (e.g. yourcompany.com).</li><li><b>Copy</b> 3 TXT records into your DNS panel (Hostinger, GoDaddy, Cloudflare…). Each has its own Name.</li><li><b>Check DNS</b>: when all 3 are green, your mail is signed and trusted.</li></ol>
      <div className="muted sm">Why? Without these records Gmail, Outlook and Yahoo cannot tell your email is really from you, so it lands in spam or is rejected.</div>
    </div>
    <div className="card"><div className="card-h"><h3 className="grow">Sending domains</h3></div>
      {isAdmin && <div className="toolbar"><input className="inp" placeholder="yourcompany.com" aria-label="Domain" value={d} onChange={(e) => setD(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && typed) add(); }} />
        <Button variant="primary" disabled={!typed} onClick={add}>Add domain</Button>
        {d && typed !== d.trim().toLowerCase() && <span className="muted sm">Will add: <b className="mono">{typed}</b></span>}</div>}
      <Async q={q}>{(r: any) => items(r).length === 0 ? <Empty title="No domains yet">Add the domain you send from, e.g. the part after @ in hello@yourcompany.com.</Empty>
        : <table className="t"><tbody>{items(r).map((x: any) => {
          const cr = parse(x.check_result, null);
          return <tr key={x.id}>
            <td><b>{x.domain}</b><div className="muted sm">checked {fmtDate(x.checked_at)}</div></td>
            <td><StatusBadge s={x.status} />{cr && !cr.forced && cr.spf && <div className="row gap-s sm mt">{['spf', 'dkim', 'dmarc'].map((k) => <span key={k} className={cr[k]?.ok ? 'ok-t' : 'bad-t'}>{cr[k]?.ok ? '✓' : '✗'} {k.toUpperCase()}</span>)}</div>}</td>
            <td className="right"><div className="row wrap" style={{ justifyContent: 'flex-end' }}>
              <Button size="sm" variant={x.status === 'verified' ? '' : 'primary'} onClick={() => setOpen(x)}>{x.status === 'verified' ? 'DNS records' : 'Connect (step by step)'}</Button>
              {isAdmin && <><Button size="sm" disabled={busy === x.id} onClick={async () => { setBusy(x.id); const c = await act(() => api.post(`/api/domains/${x.id}/check`)); setBusy(0); q.reload(); if (c && c.status !== 'verified') setOpen(c); }}>{busy === x.id ? 'Checking…' : 'Check DNS'}</Button>
                <Button size="sm" className="danger" onClick={() => setDel(x)}>Delete</Button></>}
            </div></td></tr>;
        })}</tbody></table>}</Async>
    </div>
    {open && <Wizard dom={open} onClose={() => setOpen(null)} onChanged={q.reload} />}
    {del && <Confirm title="Delete domain" text={`Delete ${del.domain}? Its DKIM key is deleted too. If you add it again you get a NEW key and must update the DKIM record in DNS.`} onNo={() => setDel(null)} onYes={async () => { await act(() => api.del(`/api/domains/${del.id}`), 'Domain deleted'); setDel(null); q.reload(); }} />}
  </div>;
}
