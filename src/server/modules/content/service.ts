import type { Ctx, RenderResult } from '../../core/types.ts';
import { parseJson } from '../../core/util.ts';
import { renderString } from './lang.ts';
import { renderDesign, htmlToText } from './render.ts';

export interface TplRow { id: number; account_id: number; name: string; kind: string; subject: string; design: string | null; html: string; text: string; version: number; [k: string]: any }

export function designToHtml(ctx: Ctx, design: any, opts: { kind?: 'email' | 'page'; subject?: string; preheader?: string; dark?: boolean } = {}): string {
  return renderDesign(design, { baseUrl: ctx.config.baseUrl, ...opts });
}

/** Core pipeline: pre-resolved sources -> evaluated result. Never throws. */
export function evaluate(ctx: Ctx, s: { subject?: string; html?: string; text?: string | null; design?: any; preheader?: string; dark?: boolean }, vars: Record<string, any>): RenderResult {
  const errors: string[] = [];
  let html = s.html ?? '';
  try {
    if (s.design && (!html || s.preheader !== undefined)) html = designToHtml(ctx, s.design, { subject: s.subject, preheader: s.preheader, dark: s.dark });
  } catch (e: any) { errors.push(`design render failed: ${e?.message ?? e}`); }
  if (!s.design && s.preheader && html) {
    const pre = `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${s.preheader.replace(/[<>]/g, '')}</div>`;
    html = /<body[^>]*>/i.test(html) ? html.replace(/<body[^>]*>/i, (m) => m + pre) : pre + html;
  }
  const v = { ...(vars ?? {}) };
  if (v.email === undefined) v.email = '';
  const sub = renderString(s.subject ?? '', v, { escape: false });
  errors.push(...sub.errors.map((e) => `subject: ${e}`));
  const h = renderString(html, v, { escape: true });
  errors.push(...h.errors);
  let text: string;
  if (s.text) { const t = renderString(s.text, v, { escape: false }); errors.push(...t.errors.map((e) => `text: ${e}`)); text = t.out; }
  else text = htmlToText(h.out);
  return { subject: sub.out.replace(/[\r\n]+/g, ' ').trim(), html: h.out, text, errors };
}

export function loadTemplate(ctx: Ctx, accountId: number, id: number): TplRow | undefined {
  return ctx.db.get<TplRow>('SELECT * FROM templates WHERE id = ? AND account_id = ?', id, accountId);
}

export function renderRow(ctx: Ctx, row: TplRow, vars: Record<string, any>, over: { subject?: string; preheader?: string } = {}): RenderResult {
  const design = parseJson<any>(row.design, null);
  return evaluate(ctx, {
    subject: over.subject || row.subject, html: row.html, design: design ?? undefined,
    text: design ? null : row.text, preheader: over.preheader || undefined,
  }, vars);
}

export function renderSource(ctx: Ctx, accountId: number, src: any, vars: Record<string, any>): RenderResult {
  src = src ?? {};
  if (src.templateId !== undefined && src.templateId !== null && src.templateId !== '') {
    const row = loadTemplate(ctx, accountId, Number(src.templateId));
    if (!row) return { subject: src.subject ?? '', html: '', text: '', errors: [`template ${src.templateId} not found`] };
    return renderRow(ctx, row, vars, { subject: src.subject, preheader: src.preheader });
  }
  if (src.design) return evaluate(ctx, { subject: src.subject, design: src.design, preheader: src.preheader, text: src.text, html: '', dark: !!src.dark }, vars);
  return evaluate(ctx, { subject: src.subject, html: src.html, text: src.text }, vars);
}
