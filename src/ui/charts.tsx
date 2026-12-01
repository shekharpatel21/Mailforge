// Hand-drawn SVG charts (no libraries).
import { useState } from 'react';

const nice = (max: number) => { const raw = Math.max(1, max) / 4; const p = Math.pow(10, Math.floor(Math.log10(raw))); const m = raw / p; return Math.max(1, (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p) * 4; };

export interface Series { key: string; label: string; color: string }
export function LineChart({ data, series, height = 220, xKey = 't' }: { data: any[]; series: Series[]; height?: number; xKey?: string }) {
  const W = 760, H = height, L = 38, R = 12, T = 12, B = 24;
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <div className="empty">No data in this period</div>;
  const max = nice(Math.max(1, ...data.flatMap((d) => series.map((s) => Number(d[s.key]) || 0))));
  const x = (i: number) => L + (data.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (data.length - 1));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  const step = Math.max(1, Math.ceil(data.length / 8));
  return (
    <div>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Time series chart" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--line)" /><text x={L - 6} y={y(t) + 4} textAnchor="end">{t}</text></g>)}
        {data.map((d, i) => i % step === 0 && <text key={i} x={x(i)} y={H - 6} textAnchor="middle">{(() => { const v = String(d[xKey]); return v.length > 10 && v.includes(' ') && v.slice(0, 10) === String(data[0][xKey]).slice(0, 10) && v.slice(0, 10) === String(data[data.length - 1][xKey]).slice(0, 10) ? v.slice(11, 16) : v.slice(5, 10); })()}</text>)}
        {series.map((s, si) => {
          const pts = data.map((d, i) => `${x(i)},${y(Number(d[s.key]) || 0)}`);
          return <g key={s.key}>
            {si === 0 && <path d={`M${x(0)},${y(0)} L${pts.join(' L')} L${x(data.length - 1)},${y(0)}Z`} fill={s.color} opacity=".1" />}
            <polyline points={pts.join(' ')} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" />
            {data.length < 40 && data.map((d, i) => <circle key={i} cx={x(i)} cy={y(Number(d[s.key]) || 0)} r="2.5" fill={s.color} />)}
          </g>;
        })}
        {data.map((_, i) => <rect key={i} x={x(i) - (W - L - R) / data.length / 2} y={T} width={(W - L - R) / data.length} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} />)}
        {hover !== null && <g><line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke="var(--line-2)" />
          <g transform={`translate(${Math.min(x(hover) + 8, W - 150)},${T + 4})`}><rect width="140" height={20 + series.length * 16} rx="6" fill="var(--panel)" stroke="var(--line-2)" />
            <text x="8" y="14" style={{ fontWeight: 700 }}>{String(data[hover][xKey]).slice(0, 10)}</text>
            {series.map((s, i) => <text key={s.key} x="8" y={30 + i * 16}>{s.label}: {data[hover][s.key] ?? 0}</text>)}</g></g>}
      </svg>
      <div className="legend">{series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}</div>
    </div>);
}

export function Funnel({ steps }: { steps: { label: string; value: number; color?: string }[] }) {
  const top = Math.max(1, steps[0]?.value || 1);
  return (
    <div className="col" style={{ gap: 8 }}>
      {steps.map((s, i) => (
        <div key={s.label}>
          <div className="row sm"><b className="grow">{s.label}</b><span>{s.value.toLocaleString()}</span><span className="muted" style={{ width: 52, textAlign: 'right' }}>{((s.value / top) * 100).toFixed(1)}%</span></div>
          <div className="bar" style={{ height: 14 }}><i style={{ width: `${Math.max(1, (s.value / top) * 100)}%`, background: s.color ?? `var(--c${(i % 5) + 1})` }} /></div>
        </div>))}
    </div>);
}

export function BarChart({ data, color = 'var(--accent)', height = 180 }: { data: { label: string; value: number }[]; color?: string; height?: number }) {
  const W = 520, H = height, L = 8, B = 38, T = 10;
  if (!data.length) return <div className="empty">No data</div>;
  const max = Math.max(1, ...data.map((d) => d.value));
  const bw = (W - L * 2) / data.length;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Bar chart">
      {data.map((d, i) => { const h = ((H - T - B) * d.value) / max; return <g key={i}>
        <rect x={L + i * bw + bw * 0.15} y={H - B - h} width={bw * 0.7} height={h} rx="4" fill={color}><title>{d.label}: {d.value}</title></rect>
        <text x={L + i * bw + bw / 2} y={H - B - h - 4} textAnchor="middle">{d.value}</text>
        <text x={L + i * bw + bw / 2} y={H - 22} textAnchor="middle">{d.label.length > 12 ? d.label.slice(0, 11) + '…' : d.label}</text></g>; })}
    </svg>);
}

export function Donut({ parts, size = 150 }: { parts: { label: string; value: number; color: string }[]; size?: number }) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  const r = size / 2 - 14, c = 2 * Math.PI * r;
  let off = 0;
  return (
    <div className="row gap-l">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Donut chart">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--panel-2)" strokeWidth="18" />
        {parts.map((p) => { const len = (p.value / total) * c; const el = <circle key={p.label} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={p.color} strokeWidth="18" strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-off} transform={`rotate(-90 ${size / 2} ${size / 2})`} />; off += len; return el; })}
      </svg>
      <div className="legend" style={{ flexDirection: 'column', gap: 6 }}>{parts.map((p) => <span key={p.label}><i style={{ background: p.color }} />{p.label}: <b>{p.value}</b></span>)}</div>
    </div>);
}

export function Spark({ values, color = 'var(--accent)', w = 110, h = 28 }: { values: number[]; color?: string; w?: number; h?: number }) {
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => `${(i * w) / (values.length - 1)},${h - 2 - ((h - 4) * v) / max}`).join(' ');
  return <svg width={w} height={h}><polyline points={pts} fill="none" stroke={color} strokeWidth="1.8" /></svg>;
}
