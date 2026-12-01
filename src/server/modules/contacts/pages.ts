import { HttpError } from '../../core/types.ts';
import type { Ctx, Req, Res } from '../../core/types.ts';
import { esc, parseJson, isEmail } from '../../core/util.ts';
import type { Store } from './store.ts';

const CSS = `*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f5f7;color:#1f2933;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}
.card{background:#fff;max-width:480px;width:100%;border-radius:12px;padding:28px;box-shadow:0 2px 14px rgba(15,23,42,.1)}
h1{font-size:1.35rem;margin:0 0 .5rem}p{margin:.5rem 0}.muted{color:#64748b;font-size:.9rem}
label{display:block;font-weight:600;margin:.8rem 0 .25rem;font-size:.92rem}input[type=text],input[type=email],input[type=tel],input[type=number],input[type=date],select,textarea{width:100%;padding:.55rem .7rem;border:1px solid #cbd5e1;border-radius:8px;font:inherit}
input:focus,select:focus,textarea:focus,button:focus-visible{outline:2px solid #e8590c;outline-offset:1px}
button,.btn{background:#e8590c;color:#fff;border:0;border-radius:8px;padding:.6rem 1.1rem;font:inherit;font-weight:600;cursor:pointer;margin-top:1rem;text-decoration:none;display:inline-block}
.sec{background:#e2e8f0;color:#1f2933}.chk{display:flex;gap:.5rem;align-items:flex-start;font-weight:400;margin:.5rem 0}.chk input{margin-top:.3rem}
.err{background:#fee2e2;color:#991b1b;padding:.6rem .8rem;border-radius:8px;margin:.5rem 0}.ok{background:#dcfce7;color:#166534;padding:.6rem .8rem;border-radius:8px;margin:.5rem 0}
@media(prefers-color-scheme:dark){body{background:#0f172a;color:#e2e8f0}.card{background:#1e293b}input,select,textarea{background:#0f172a;color:#e2e8f0;border-color:#475569!important}.muted{color:#94a3b8}.sec{background:#334155;color:#e2e8f0}}`;

export const shell = (title: string, body: string, status = 200) => ({ status, html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body><main class="card">${body}</main></body></html>` });
const send = (res: Res, p: { status: number; html: string }) => res.html(p.html, p.status);

const THEME_COLOR = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|rgba?\([\d\s,.%]+\))$/;
function themeVars(t: any = {}) {
  const c = (v: any, d: string) => (typeof v === 'string' && THEME_COLOR.test(v.trim()) ? v.trim() : d);
  const r = Number(t.radius);
  return { accent: c(t.accent ?? t.primary ?? t.buttonBg, '#e8590c'), bg: c(t.bg ?? t.background, '#ffffff'), text: c(t.text ?? t.textColor, '#1f2933'), radius: isFinite(r) && r >= 0 && r <= 40 ? r : 8 };
}

export interface FormField { name: string; label?: string; required?: boolean; type?: string; options?: string[]; placeholder?: string }
export function formFields(cfg: any): FormField[] {
  const f = Array.isArray(cfg?.fields) ? cfg.fields.filter((x: any) => x && typeof x.name === 'string' && /^(email|name|prop:[\w][\w .-]{0,63})$/.test(x.name)) : [];
  if (!f.some((x: FormField) => x.name === 'email')) f.unshift({ name: 'email', label: 'Email', required: true, type: 'email' });
  return f;
}

function renderFormHtml(form: any, cfg: any, action: string): string {
  const th = themeVars(cfg.theme);
  const fields = formFields(cfg).map((f) => {
    const id = 'f_' + f.name.replace(/\W/g, '_');
    const req = f.name === 'email' || f.required ? ' required' : '';
    const label = esc((f.label || (f.name === 'email' ? 'Email' : f.name === 'name' ? 'Name' : f.name.slice(5))) + (req && f.type !== 'checkbox' ? ' *' : ''));
    const ph = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : '';
    if (f.type === 'checkbox') return `<label class="chk"><input type="checkbox" id="${id}" name="${esc(f.name)}" value="true"${req}> <span>${label}</span></label>`;
    if (f.type === 'select' && Array.isArray(f.options)) return `<label for="${id}">${label}</label><select id="${id}" name="${esc(f.name)}"${req}><option value="">Select…</option>${f.options.map((o) => `<option>${esc(o)}</option>`).join('')}</select>`;
    if (f.type === 'textarea') return `<label for="${id}">${label}</label><textarea id="${id}" name="${esc(f.name)}" rows="3"${req}${ph}></textarea>`;
    const type = f.name === 'email' ? 'email' : ['text', 'tel', 'number', 'date', 'email'].includes(f.type ?? '') ? f.type : 'text';
    return `<label for="${id}">${label}</label><input type="${type}" id="${id}" name="${esc(f.name)}"${req}${ph}${f.name === 'email' ? ' autocomplete="email"' : ''}>`;
  }).join('');
  const consent = cfg.consentRequired || cfg.consentText ? `<label class="chk"><input type="checkbox" name="consent" value="true"${cfg.consentRequired ? ' required' : ''}> <span>${esc(cfg.consentText || 'I agree to receive emails and can unsubscribe at any time.')}</span></label>` : '';
  return `<style>.mf-f{--a:${th.accent};--r:${th.radius}px}.mf-f button{background:var(--a);border-radius:var(--r)}.mf-f input,.mf-f select,.mf-f textarea{border-radius:var(--r)}</style>
<form class="mf-f" method="post" action="${esc(action)}">${cfg.title ? `<h1>${esc(cfg.title)}</h1>` : ''}${cfg.description ? `<p class="muted">${esc(cfg.description)}</p>` : ''}${fields}${consent}
<div style="position:absolute;left:-9999px" aria-hidden="true"><input type="text" name="website" tabindex="-1" autocomplete="off"></div>
<button type="submit">${esc(cfg.buttonText || 'Subscribe')}</button></form>`;
}

function embedJs(form: any, cfg: any, base: string): string {
  const th = themeVars(cfg.theme);
  const conf = { id: form.id, title: cfg.title || '', description: cfg.description || '', fields: formFields(cfg), buttonText: cfg.buttonText || 'Subscribe', successMessage: cfg.successMessage || 'Thanks for subscribing!', redirectUrl: cfg.redirectUrl || '', consentRequired: !!cfg.consentRequired, consentText: cfg.consentText || (cfg.consentRequired || cfg.consentText ? 'I agree to receive emails and can unsubscribe at any time.' : ''), theme: th, action: `${base}/f/${form.id}/submit` };
  return `(function(){var C=${JSON.stringify(conf).replace(/</g, '\\u003c')};
var host=document.getElementById('mailforge-form-'+C.id);var s=document.currentScript;
if(!host){host=document.createElement('div');if(s&&s.parentNode)s.parentNode.insertBefore(host,s.nextSibling);else document.body.appendChild(host);}
var T=C.theme;function el(t,a,k){var e=document.createElement(t);for(var x in a||{})e.setAttribute(x,a[x]);(k||[]).forEach(function(c){e.appendChild(typeof c==='string'?document.createTextNode(c):c)});return e}
var box=el('div',{style:'font:16px/1.5 system-ui,sans-serif;max-width:480px;padding:20px;background:'+T.bg+';color:'+T.text+';border-radius:'+T.radius+'px;box-sizing:border-box'});
var form=el('form',{novalidate:'novalidate'});var msg=el('div',{role:'status','aria-live':'polite'});
if(C.title)box.appendChild(el('h2',{style:'margin:0 0 6px;font-size:1.3rem'},[C.title]));
if(C.description)box.appendChild(el('p',{style:'margin:0 0 10px;opacity:.75'},[C.description]));
var inS='width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #cbd5e1;border-radius:'+T.radius+'px;font:inherit;margin:3px 0 10px';
C.fields.forEach(function(f,i){var id='mf'+C.id+'_'+i;var lab=f.label||(f.name==='email'?'Email':f.name==='name'?'Name':f.name.slice(5));var req=f.name==='email'||f.required;
if(f.type==='checkbox'){var cb=el('input',{type:'checkbox',id:id,name:f.name,value:'true'});if(req)cb.required=true;form.appendChild(el('label',{'for':id,style:'display:block;margin:6px 0'},[cb,' '+lab]));return}
var inp;if(f.type==='select'&&f.options){inp=el('select',{id:id,name:f.name,style:inS},[el('option',{value:''},['Select...'])].concat(f.options.map(function(o){return el('option',{},[o])})))}
else if(f.type==='textarea'){inp=el('textarea',{id:id,name:f.name,rows:'3',style:inS})}
else{inp=el('input',{type:f.name==='email'?'email':(['text','tel','number','date'].indexOf(f.type)>=0?f.type:'text'),id:id,name:f.name,style:inS});if(f.placeholder)inp.placeholder=f.placeholder}
if(req)inp.required=true;form.appendChild(el('label',{'for':id,style:'font-weight:600;font-size:.9rem'},[lab+(req?' *':'')]));form.appendChild(inp)});
if(C.consentText){var c=el('input',{type:'checkbox',id:'mf'+C.id+'_c',name:'consent',value:'true'});if(C.consentRequired)c.required=true;form.appendChild(el('label',{'for':'mf'+C.id+'_c',style:'display:block;margin:6px 0;font-size:.9rem'},[c,' '+C.consentText]))}
var hp=el('input',{type:'text',name:'website',tabindex:'-1',autocomplete:'off','aria-hidden':'true',style:'position:absolute;left:-9999px'});form.appendChild(hp);
var btn=el('button',{type:'submit',style:'background:'+T.accent+';color:#fff;border:0;padding:10px 18px;border-radius:'+T.radius+'px;font:inherit;font-weight:600;cursor:pointer'},[C.buttonText]);form.appendChild(btn);form.appendChild(msg);box.appendChild(form);host.appendChild(box);
form.addEventListener('submit',function(ev){ev.preventDefault();msg.textContent='';
var body=new URLSearchParams();Array.prototype.forEach.call(form.elements,function(e){if(!e.name)return;if(e.type==='checkbox'){if(e.checked)body.append(e.name,'true')}else body.append(e.name,e.value)});
btn.disabled=true;
fetch(C.action,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'},body:body.toString()}).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})}).then(function(x){btn.disabled=false;
if(x.ok){if(C.redirectUrl&&/^https?:/i.test(C.redirectUrl)){window.location.href=C.redirectUrl;return}form.style.display='none';box.appendChild(el('p',{style:'background:#dcfce7;color:#166534;padding:10px;border-radius:'+T.radius+'px'},[x.j.message||C.successMessage]))}
else{msg.setAttribute('style','color:#b91c1c;margin-top:8px');msg.textContent=x.j.error||'Something went wrong'}}).catch(function(){btn.disabled=false;msg.setAttribute('style','color:#b91c1c;margin-top:8px');msg.textContent='Network error, please try again.'})});
})();`;
}

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, accept' };

export function registerPages(ctx: Ctx, S: Store) {
  const { db, router: r } = ctx;
  const pub = { auth: 'none' as const };
  const base = ctx.config.baseUrl;

  const msgFor = (c: any, uuid: string | null) => uuid ? db.get<any>('SELECT * FROM messages WHERE uuid=? AND account_id=? AND (contact_id=? OR to_email=?)', uuid, c.account_id, c.id, c.email) : undefined;
  const notFound = (res: Res) => send(res, shell('Link not valid', '<h1>Link not valid</h1><p class="muted">This link is invalid or has expired.</p>', 404));
  const mParam = (req: Req) => { const m = req.query.get('m') ?? (req.body && typeof req.body === 'object' ? req.body.m : null); return m ? String(m).slice(0, 80) : null; };

  // ----- unsubscribe -----
  r.get('/unsubscribe/:ctoken', (req, res) => {
    const c = S.getByToken(req.params.ctoken);
    if (!c) return notFound(res);
    const m = mParam(req); const l = req.query.get('l');
    if (c.status === 'unsubscribed') return send(res, shell('Unsubscribed', `<h1>You are unsubscribed</h1><p>${esc(c.email)} will no longer receive our emails.</p><p><a href="/preferences/${esc(c.token)}">Manage preferences</a></p>`));
    send(res, shell('Unsubscribe', `<h1>Unsubscribe</h1><p>Stop sending emails to <b>${esc(c.email)}</b>?</p><form method="post" action="/unsubscribe/${esc(c.token)}">${m ? `<input type="hidden" name="m" value="${esc(m)}">` : ''}${l ? `<input type="hidden" name="l" value="${esc(l)}">` : ''}<button type="submit">Yes, unsubscribe me</button> <a class="btn sec" href="/preferences/${esc(c.token)}">Manage preferences</a></form>`));
  }, pub);
  r.post('/unsubscribe/:ctoken', (req, res) => {
    const c = S.getByToken(req.params.ctoken);
    if (!c) return notFound(res);
    const lraw = req.query.get('l') ?? (req.body?.l ?? null);
    const listId = lraw ? Number(lraw) : 0;
    S.unsubscribeContact(c.account_id, c.id, listId ? { listId } : { reason: 'unsubscribe' });
    const m = msgFor(c, mParam(req));
    if (m && ctx.services.recordEvent) {
      try { ctx.services.recordEvent({ accountId: c.account_id, type: 'unsub', messageId: m.id, campaignId: m.campaign_id ?? undefined, variantId: m.variant_id ?? undefined, contactId: c.id, data: { via: 'contacts', listId: listId || undefined }, ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') }); } catch (e: any) { ctx.log('unsub event failed', e?.message); }
    }
    send(res, shell('Unsubscribed', `<h1>You are unsubscribed</h1><p><b>${esc(c.email)}</b> has been removed${listId ? ' from this list' : ''}. Sorry to see you go.</p><p class="muted"><a href="/preferences/${esc(c.token)}">Changed your mind? Manage preferences</a></p>`));
  }, pub);

  // ----- preference center -----
  const prefPage = (c: any, flash = '') => {
    const lists = db.all<any>("SELECT l.id, l.name, lm.status FROM list_members lm JOIN lists l ON l.id=lm.list_id WHERE lm.contact_id=? AND l.account_id=? ORDER BY l.name", c.id, c.account_id);
    const boxes = lists.map((l) => `<label class="chk"><input type="checkbox" name="list_${l.id}" value="1"${l.status === 'subscribed' || l.status === 'pending' ? ' checked' : ''}${c.status === 'bounced' || c.status === 'blocked' ? ' disabled' : ''}> <span>${esc(l.name)}${l.status === 'pending' ? ' <span class="muted">(awaiting confirmation)</span>' : ''}</span></label>`).join('');
    return shell('Email preferences', `<h1>Email preferences</h1><p class="muted">${esc(c.email)}</p>${c.status === 'unsubscribed' ? '<div class="err">You are currently unsubscribed from all emails.</div>' : ''}${flash ? `<div class="ok">${esc(flash)}</div>` : ''}
<form method="post" action="/preferences/${esc(c.token)}"><label for="pn">Name</label><input type="text" id="pn" name="name" value="${esc(c.name)}" maxlength="200">
<label>Subscriptions</label>${boxes || '<p class="muted">You are not on any lists.</p>'}
<label class="chk"><input type="checkbox" name="unsubscribe_all" value="1"> <span>Unsubscribe from everything</span></label><button type="submit">Save preferences</button></form>`);
  };
  r.get('/preferences/:ctoken', (req, res) => { const c = S.getByToken(req.params.ctoken); if (!c) return notFound(res); send(res, prefPage(c)); }, pub);
  r.post('/preferences/:ctoken', (req, res) => {
    const c = S.getByToken(req.params.ctoken);
    if (!c) return notFound(res);
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as any;
    db.tx(() => {
      if (typeof b.name === 'string' && b.name.trim() !== c.name && b.name.length <= 200) db.run("UPDATE contacts SET name=?, updated_at=datetime('now') WHERE id=?", b.name.trim(), c.id);
      if (b.unsubscribe_all) { S.unsubscribeContact(c.account_id, c.id, { reason: 'unsubscribe' }); return; }
      const lists = db.all<any>('SELECT l.id, lm.status FROM list_members lm JOIN lists l ON l.id=lm.list_id WHERE lm.contact_id=? AND l.account_id=?', c.id, c.account_id);
      let resub = false;
      for (const l of lists) {
        const want = b['list_' + l.id] === '1';
        if (want && l.status === 'unsubscribed' && c.status !== 'bounced' && c.status !== 'blocked') { S.addToList(c.account_id, l.id, c.id, { status: 'subscribed' }); resub = true; }
        else if (!want && l.status !== 'unsubscribed') S.unsubscribeFromList(c.account_id, l.id, c.id);
      }
      if (resub && c.status === 'unsubscribed') S.setStatus(c.account_id, c, 'active');
    });
    ctx.bus.emit('contact.updated', { accountId: c.account_id, contact: S.getContact(c.account_id, c.id) });
    send(res, prefPage(S.getContact(c.account_id, c.id)!, b.unsubscribe_all ? 'You have been unsubscribed from all emails.' : 'Your preferences were saved.'));
  }, pub);

  // ----- double opt-in confirm -----
  r.get('/confirm/:mtoken', (req, res) => {
    const out = S.confirmMember(req.params.mtoken);
    if (!out.ok) return notFound(res);
    send(res, shell('Subscription confirmed', `<h1>${out.already ? 'Already confirmed' : 'Subscription confirmed'}</h1><p>You are subscribed to <b>${esc(out.list.name)}</b>. Thank you!</p>`));
  }, pub);

  // ----- forms -----
  const getForm = (id: string) => {
    const f = db.get<any>('SELECT * FROM forms WHERE id=?', Number(id));
    if (!f) return null;
    const cfg = parseJson<any>(f.config, {});
    if (cfg.consent && cfg.consentRequired === undefined) cfg.consentRequired = true; // builder alias
    else if (cfg.consent === false && !cfg.consentRequired) cfg.consentText = '';
    return { form: f, cfg };
  };
  r.get('/f/:formId', (req, res) => {
    const f = getForm(req.params.formId);
    if (!f) return notFound(res);
    send(res, shell(f.cfg.title || f.form.name, renderFormHtml(f.form, f.cfg, `/f/${f.form.id}/submit`)));
  }, pub);
  r.get('/f/:formId/embed.js', (req, res) => {
    const f = getForm(req.params.formId);
    if (!f) return res.send(404, '/* form not found */', { 'content-type': 'text/javascript; charset=utf-8', ...CORS });
    res.send(200, embedJs(f.form, f.cfg, base), { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=60', ...CORS });
  }, pub);
  r.add('OPTIONS', '/f/:formId/submit', (_req, res) => res.send(204, '', { ...CORS, 'access-control-max-age': '86400' }), pub);

  const hits = new Map<string, number[]>();
  const limited = (key: string) => {
    const now = Date.now(); const a = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
    a.push(now); hits.set(key, a);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < 60_000)) hits.delete(k);
    return a.length > 20;
  };

  r.post('/f/:formId/submit', (req, res) => {
    const f = getForm(req.params.formId);
    const wantsJson = String(req.headers.accept ?? '').includes('json') || String(req.headers['content-type'] ?? '').includes('json') || req.query.get('format') === 'json';
    const fail = (status: number, message: string) => wantsJson
      ? res.send(status, JSON.stringify({ error: message }), { 'content-type': 'application/json', ...CORS })
      : send(res, shell('Error', `<h1>Could not subscribe</h1><div class="err">${esc(message)}</div><p><a href="javascript:history.back()">Go back</a></p>`, status));
    if (!f) return fail(404, 'form not found');
    if (limited(`${req.ip}:${f.form.id}`)) return fail(429, 'too many requests, try again later');
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, any>;
    const done = (message: string, pending: boolean) => {
      const ru = String(f.cfg.redirectUrl ?? '');
      if (!wantsJson && /^https?:\/\//i.test(ru)) return res.redirect(ru);
      if (wantsJson) return res.send(200, JSON.stringify({ ok: true, pending, message, redirectUrl: /^https?:\/\//i.test(ru) ? ru : undefined }), { 'content-type': 'application/json', ...CORS });
      send(res, shell('Thank you', `<h1>Thank you!</h1><div class="ok">${esc(message)}</div>`));
    };
    const success = String(f.cfg.successMessage || 'Thanks for subscribing!');
    if (b.website) return done(success, false); // honeypot: pretend success
    const email = String(b.email ?? '').trim().toLowerCase();
    if (!isEmail(email) || email.length > 254) return fail(400, 'Please enter a valid email address');
    const fields = formFields(f.cfg);
    if (f.cfg.consentRequired && !(b.consent === 'true' || b.consent === true || b.consent === 'on')) return fail(400, 'Please accept the consent checkbox');
    const props: Record<string, any> = {}; let name: string | undefined;
    for (const fld of fields) {
      let v = b[fld.name]; if (Array.isArray(v)) v = v[v.length - 1];
      if (fld.type === 'checkbox') v = v === 'true' || v === true || v === 'on';
      const empty = v === undefined || v === '' || (fld.type === 'checkbox' && v === false);
      if (empty) { if (fld.required && fld.name !== 'email') return fail(400, `${fld.label || fld.name} is required`); continue; }
      if (fld.name === 'email') continue;
      if (fld.name === 'name') name = String(v).slice(0, 200);
      else props[fld.name.slice(5)] = typeof v === 'string' ? v.slice(0, 1000) : v;
    }
    try {
      const list = f.form.list_id ? S.getList(f.form.account_id, f.form.list_id) : null;
      const existing = S.getByEmail(f.form.account_id, email);
      const doi = !!list?.double_opt_in;
      let contact = S.upsertContact(f.form.account_id, { email, name, props, status: existing ? undefined : doi ? 'pending' : 'active' });
      if (existing && !doi && contact.status === 'unsubscribed') { S.setStatus(f.form.account_id, contact, 'active'); contact = S.getContact(f.form.account_id, contact.id)!; }
      let pending = false;
      if (list) {
        const m = db.get<any>('SELECT status, token FROM list_members WHERE list_id=? AND contact_id=?', list.id, contact.id);
        if (m?.status === 'pending') { S.sendConfirm(f.form.account_id, list, contact, m.token); pending = true; }
        else if (m?.status !== 'subscribed' || contact.status === 'blocked') {
          if (contact.status === 'blocked' || contact.status === 'bounced') return done(success, false); // silently ignore
          S.addToList(f.form.account_id, list.id, contact.id);
          pending = doi;
        }
      }
      return done(pending ? 'Almost done! Check your inbox and click the confirmation link.' : success, pending);
    } catch (e: any) {
      if (e instanceof HttpError) return fail(e.status, e.message);
      throw e;
    }
  }, pub);
}
