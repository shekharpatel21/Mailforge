import { api, items, totalOf, qs } from '../api';
import { Async, Badge, Button, Empty, PageHead, StatusBadge, fmtDate, num, pct, useApp, useAsync } from '../ui';
import { Funnel, LineChart, Spark } from '../charts';
import { HelpButton } from '../guides';

const day = (d: Date) => d.toISOString().slice(0, 10);

export function Dashboard() {
  const { settings, canEdit } = useApp();
  const from = day(new Date(Date.now() - 29 * 864e5)), to = day(new Date(Date.now() + 864e5));
  const stats = useAsync(() => api.get('/api/stats/overview' + qs({ from, to, group: 'day' })), []);
  const camps = useAsync(() => api.get('/api/campaigns?limit=6'), []);
  const inbox = useAsync(() => api.get('/api/messages?limit=1'), []);
  const contacts = useAsync(() => api.get('/api/contacts?limit=1'), []);
  const mode = settings['delivery.mode'] || 'local';

  return (
    <>
      <PageHead title="Dashboard" sub="Last 30 days"><HelpButton topic="dashboard" />
        {canEdit && <Button variant="primary" onClick={() => (location.hash = '#/campaigns/new')}>New campaign</Button>}
        <Button onClick={() => (location.hash = '#/contacts')}>Add contacts</Button>
      </PageHead>
      <Async q={stats}>{(s: any) => {
        const t = s?.totals ?? {}; const series: any[] = s?.series ?? [];
        const tiles = [
          ['Sent', t.sent, series.map((x) => x.sent)], ['Delivered', t.delivered, null], ['Opened', t.opened, series.map((x) => x.opened)], ['Clicked', t.clicked, series.map((x) => x.clicked)],
          ['Bounced', t.bounced, series.map((x) => x.bounced)], ['Unsubscribed', t.unsubscribed, null],
        ] as const;
        return <>
          {(t.failed ?? 0) > 0 && <div className="err mb" role="alert" data-testid="failed-banner"><span className="grow"><b>{num(t.failed)} message{t.failed === 1 ? '' : 's'} failed to send.</b> Open the Local inbox, filter by status "failed" and check the error shown on the message.</span><Button size="sm" onClick={() => (location.hash = '#/inbox')}>View</Button></div>}
          <div className="grid g4 mb">
            {tiles.slice(0, 4).map(([l, v, sp]) => <div key={l} className="card stat"><div className="l">{l}</div><div className="row"><div className="v grow">{num(v ?? 0)}</div>{sp && <Spark values={sp as number[]} />}</div></div>)}
          </div>
          <div className="grid g4 mb">
            <div className="card stat"><div className="l">Open rate</div><div className="v">{pct(s?.openRate ?? 0)}</div></div>
            <div className="card stat"><div className="l">Click rate</div><div className="v">{pct(s?.clickRate ?? 0)}</div></div>
            <div className="card stat"><div className="l">Bounce rate</div><div className="v">{pct(s?.bounceRate ?? 0)}</div><div className="s">{num(t.bounced ?? 0)} bounced · {num(t.blocked ?? 0)} blocked</div></div>
            <div className="card stat"><div className="l">Contacts</div><div className="v">{contacts.data ? num(totalOf(contacts.data)) : '–'}</div><div className="s">{num(t.unsubscribed ?? 0)} unsubscribed in period</div></div>
          </div>
          <div className="grid mb" style={{ gridTemplateColumns: '2fr 1fr' }}>
            <div className="card"><div className="card-h"><h3>Activity</h3></div><div className="card-b">
              <LineChart data={series} series={[{ key: 'sent', label: 'Sent', color: 'var(--c1)' }, { key: 'opened', label: 'Opened', color: 'var(--c2)' }, { key: 'clicked', label: 'Clicked', color: 'var(--c3)' }, { key: 'bounced', label: 'Bounced', color: 'var(--c4)' }]} /></div></div>
            <div className="card"><div className="card-h"><h3>Funnel</h3></div><div className="card-b">
              <Funnel steps={[{ label: 'Sent', value: t.sent ?? 0 }, { label: 'Delivered', value: t.delivered ?? 0 }, { label: 'Opened', value: t.opened ?? 0 }, { label: 'Clicked', value: t.clicked ?? 0 }]} /></div></div>
          </div></>;
      }}</Async>
      {stats.error && stats.data === undefined ? null : null}

      <div className="grid g2">
        <div className="card"><div className="card-h"><h3 className="grow">Recent campaigns</h3><a href="#/campaigns">All</a></div>
          <Async q={camps}>{(d: any) => items(d).length === 0 ? <Empty title="No campaigns yet">{canEdit && <Button variant="primary" onClick={() => (location.hash = '#/campaigns/new')}>Create one</Button>}</Empty> :
            <table className="t"><tbody>{items(d).map((c: any) => <tr key={c.id} className="click" onClick={() => (location.hash = `#/campaigns/${c.id}`)}><td><b>{c.name}</b><div className="muted sm">{c.subject}</div></td><td><StatusBadge s={c.status} /></td><td className="muted sm">{fmtDate(c.sent_at || c.scheduled_at || c.created_at)}</td></tr>)}</tbody></table>}</Async></div>
        <div className="card"><div className="card-h"><h3 className="grow">Local inbox</h3><a href="#/inbox">Open</a></div>
          <div className="card-b"><Async q={inbox}>{(d: any) => <div className="row gap-l"><div className="v" style={{ fontSize: 34, fontWeight: 750 }}>{num(totalOf(d))}</div><div className="muted">messages captured on this machine<br />{items(d)[0] && <>latest: <b>{items(d)[0].subject || '(no subject)'}</b></>}</div></div>}</Async>
            <div className="mt row wrap"><Badge kind={mode === 'relay' ? 'ok' : 'warn'}>{mode === 'relay' ? 'Relay delivery' : 'Local delivery'}</Badge>{settings.sandbox === '1' && <Badge kind="info">Sandbox on</Badge>}</div></div></div>
      </div>
    </>);
}
