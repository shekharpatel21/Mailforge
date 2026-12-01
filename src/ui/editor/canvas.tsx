// Canvas: what you see is what the renderer outputs (leaf blocks use the real email renderer), plus drop zones for nesting.
import { memo, useMemo } from 'react';
import type { Block } from '../api';
import { renderRowsHtml, sides, DEFAULT_PAD } from '../../server/modules/content/render';
import { safeHtml } from '../pages/editor-model';

export interface CanvasCtx {
  sel: string | null; select: (id: string) => void; drop: (slot: string, i: number, e: React.DragEvent) => void;
  remote: Record<string, string>; mobile: boolean; settings: any; kind: 'template' | 'page'; readOnly: boolean;
  act: (a: 'up' | 'down' | 'dup' | 'del' | 'lock', id: string) => void; edit: (id: string) => void;
}

const dragFlag = (on: boolean) => setTimeout(() => document.querySelector('.ed')?.classList.toggle('dragging', on), 0);

export function Dz({ slot, index, ctx, end, empty }: { slot: string; index: number; ctx: CanvasCtx; end?: boolean; empty?: boolean }) {
  return <div className={`dz ${end ? 'end' : ''} ${empty ? 'empty-slot' : ''}`} data-slot={slot} data-index={index}
    onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.add('over'); }}
    onDragLeave={(e) => e.currentTarget.classList.remove('over')}
    onDrop={(e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('over'); dragFlag(false); ctx.drop(slot, index, e); }}>{empty ? 'Drop blocks here' : ''}</div>;
}
export function Slot({ slot, blocks, ctx }: { slot: string; blocks: Block[]; ctx: CanvasCtx }) {
  return <div data-slot-wrap={slot}>
    {blocks.map((b, i) => <div key={b.id}><Dz slot={slot} index={i} ctx={ctx} /><BlockView b={b} ctx={ctx} slot={slot} index={i} /></div>)}
    <Dz slot={slot} index={blocks.length} ctx={ctx} end={!!blocks.length} empty={!blocks.length} />
  </div>;
}

/** box styles for container blocks (columns / dynamic) that React renders itself */
function boxStyle(p: any, type: string): React.CSSProperties {
  const s: React.CSSProperties = { padding: sides(p.padding ?? (DEFAULT_PAD as any)[type] ?? '0').map((n) => `${n}px`).join(' '), background: p.bg || undefined };
  if (p.margin) s.margin = sides(p.margin).map((n) => `${n}px`).join(' ');
  if (p.bgImage) { s.backgroundImage = `url(${JSON.stringify(String(p.bgImage))})`; s.backgroundSize = p.bgSize || 'cover'; s.backgroundPosition = p.bgPosition || 'center'; s.backgroundRepeat = p.bgRepeat || 'no-repeat'; }
  if (p.borderWidth) { const w = sides(p.borderWidth); s.borderStyle = p.borderStyle || 'solid'; s.borderColor = p.borderColor || '#dddddd'; s.borderWidth = w.map((n) => `${n}px`).join(' '); }
  if (p.borderRadius) s.borderRadius = sides(p.borderRadius).map((n) => `${n}px`).join(' ');
  if (p.blockWidth) s.width = /%/.test(String(p.blockWidth)) ? String(p.blockWidth) : `${parseFloat(p.blockWidth) || 100}px`;
  if (p.maxWidth) s.maxWidth = `${parseFloat(p.maxWidth) || 600}px`;
  if (p.blockWidth || p.maxWidth) { s.marginLeft = p.blockAlign === 'left' ? 0 : 'auto'; s.marginRight = p.blockAlign === 'right' ? 0 : 'auto'; }
  return s;
}

const cache = new Map<string, string>();
const Leaf = memo(function Leaf({ b, settings, kind, width }: { b: Block; settings: any; kind: string; width: number }) {
  const key = JSON.stringify([b, settings, kind, width]);
  const html = useMemo(() => {
    let h = cache.get(key);
    if (h === undefined) {
      try { h = safeHtml(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">${renderRowsHtml([b], settings, { kind: kind === 'page' ? 'page' : 'email' }, width)}</table>`); } catch (e: any) { h = `<div style="padding:8px;color:#b91c1c">Render error: ${String(e?.message ?? e)}</div>`; }
      if (cache.size > 400) cache.clear();
      cache.set(key, h);
    }
    return h;
  }, [key]);
  return <div className="leaf" dangerouslySetInnerHTML={{ __html: html }} />;
});

export function BlockView({ b, ctx, slot, index }: { b: Block; ctx: CanvasCtx; slot: string; index: number }) {
  const p = b.props ?? {};
  const rem = ctx.remote[b.id];
  const locked = !!p.locked;
  let body: any;
  const w = Math.max(100, (ctx.mobile ? 375 : Number(ctx.settings?.width) || 600));
  if (b.type === 'columns') {
    const n = (b.children ?? []).length || 1;
    const ratio: number[] = Array.isArray(p.ratio) && p.ratio.length === n ? p.ratio : Array(n).fill(100 / n);
    body = <div className={`colwrap ${ctx.mobile ? 'stack' : ''}`} style={{ ...boxStyle(p, 'columns'), alignItems: p.valign === 'middle' ? 'center' : p.valign === 'bottom' ? 'flex-end' : 'stretch' }}>
      {(b.children ?? []).map((arr, i) => <div key={i} style={{ flex: `${ratio[i] ?? 1} 1 0`, padding: p.gap ? `0 ${Number(p.gap) / 2}px` : undefined, background: p.colBgs?.[i] || undefined }}><Slot slot={`${b.id}|c|${i}`} blocks={arr} ctx={ctx} /></div>)}
    </div>;
  } else if (b.type === 'dynamic') {
    body = <div style={{ border: '1.5px dashed var(--accent)', padding: 6, borderRadius: 6, ...boxStyle(p, 'dynamic') }}>
      {(p.variants ?? []).map((v: any, i: number) => <div key={i}><div className="mini">If <code>{v.when || '…'}</code></div><Slot slot={`${b.id}|v|${i}`} blocks={v.blocks ?? []} ctx={ctx} /></div>)}
      <div className="mini">Otherwise (fallback)</div><Slot slot={`${b.id}|f`} blocks={p.fallback ?? []} ctx={ctx} /></div>;
  } else body = <Leaf b={b} settings={ctx.settings} kind={ctx.kind} width={w} />;
  const dim = (p.hideOnMobile && ctx.mobile) || (p.hideOnDesktop && !ctx.mobile);
  return (
    <div className={`blk ${ctx.sel === b.id ? 'sel' : ''} ${locked ? 'locked' : ''}`} data-block={b.id} data-type={b.type} draggable={!locked && !ctx.readOnly}
      style={dim ? { opacity: 0.25 } : undefined}
      onDragStart={(e) => { e.stopPropagation(); e.dataTransfer.setData('text/mf', 'move:' + b.id); e.dataTransfer.effectAllowed = 'move'; dragFlag(true); }}
      onDragEnd={() => dragFlag(false)}
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); const top = e.clientY < r.top + r.height / 2; e.currentTarget.classList.toggle('drop-top', top); e.currentTarget.classList.toggle('drop-bot', !top); }}
      onDragLeave={(e) => { e.currentTarget.classList.remove('drop-top', 'drop-bot'); }}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); const top = e.clientY < r.top + r.height / 2; e.currentTarget.classList.remove('drop-top', 'drop-bot'); dragFlag(false); ctx.drop(slot, top ? index : index + 1, e); }}
      onClick={(e) => { e.stopPropagation(); e.preventDefault(); ctx.select(b.id); }}
      onDoubleClick={(e) => { e.stopPropagation(); ctx.edit(b.id); }}>
      <span className="tagname">{b.type}{locked ? ' 🔒' : ''}</span>
      {ctx.sel === b.id && !ctx.readOnly && <span className="acts" onClick={(e) => e.stopPropagation()}>
        <button aria-label="Move up" title="Move up" onClick={() => ctx.act('up', b.id)}>↑</button><button aria-label="Move down" title="Move down" onClick={() => ctx.act('down', b.id)}>↓</button>
        <button aria-label="Duplicate block" title="Duplicate (Ctrl+D)" onClick={() => ctx.act('dup', b.id)}>⧉</button><button aria-label="Lock block" title={locked ? 'Unlock' : 'Lock'} onClick={() => ctx.act('lock', b.id)}>{locked ? '🔓' : '🔒'}</button>
        <button aria-label="Delete block" title="Delete" onClick={() => ctx.act('del', b.id)}>✕</button></span>}
      {rem && <span className="tag" style={{ position: 'absolute', right: 2, bottom: 2, zIndex: 3, background: 'var(--accent)', color: '#fff' }}>{rem}</span>}
      {body}
    </div>);
}
