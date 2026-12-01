# Mailforge SPEC (shared contract — read fully before coding)

Local-first email platform (Mailjet-style feature set, own name and look). Node 22 + TypeScript + SQLite (`node:sqlite`) + React.
**Zero runtime dependencies.** Server uses only Node built-ins (http, net, tls, dns, crypto, node:sqlite). UI is React bundled by esbuild into `dist/public`.
Do NOT copy Mailjet branding, logos, or text. Product name: **Mailforge**.

## Layout and ownership (each agent edits ONLY its own paths)

| Owner | Paths |
|---|---|
| core (done, read-only for you) | `src/server/core/*`, `src/server/server.ts`, `scripts/build.mjs`, `package.json` |
| contacts | `src/server/modules/contacts/**` |
| sending | `src/server/modules/sending/**` |
| content | `src/server/modules/content/**` |
| automation | `src/server/modules/automation/**` |
| ui | `src/ui/**` |

If you need a core change, do NOT edit core. Write the request at the end of your final report ("CORE REQUEST: ...").
Each module's entry is `src/server/modules/<name>/index.ts` exporting `register(ctx: Ctx): void` (replace the stub). Split into more files freely inside your folder.
Core gives: `ctx.db` (sync helpers `all/get/run/tx`), `ctx.router`, `ctx.bus` (EventEmitter), `ctx.services`, `ctx.config`, `ctx.log`. Schema is in `src/server/core/db.ts` (ALL tables already exist; do not add tables. If you truly need a column, put it in your report as CORE REQUEST). Types in `core/types.ts`. Helpers in `core/util.ts` (`token`, `esc`, `parseJson`, `isEmail`, `nowIso`, `addSeconds`), `core/auth.ts` (`need(req, role)`, `getSetting(ctx, accountId, key)`).

Rules:
- Import with explicit `.ts` extensions (`import x from './y.ts'`).
- Every row is scoped by `req.auth!.accountId`. Never leak across accounts.
- Routes default to auth required (session cookie, `Authorization: Basic base64(public:secret)`, or `Bearer public:secret`). Public routes pass `{auth:'none'}`.
- Handlers return plain objects (auto JSON 200) or call `res.json/html/text/redirect/send`. Throw `new HttpError(status, msg)` for errors. Lists return `{items, total}` when paged (`?page=1&limit=50`, limit max 500).
- JSON columns (`props`, `rules`, `design`, `config`, `ab`, `definition`) are stored as JSON text. Return them parsed in API responses; accept objects on input.
- Timestamps: SQLite UTC `YYYY-MM-DD HH:MM:SS`. API returns them as stored.
- Never use external packages on the server. No network calls except: user-configured SMTP relay, user-configured webhooks, DNS lookups for domain check.
- Verify your work by running the server: `cd /home/claude/mailforge && PORT=<your port> DATA_DIR=/tmp/<yourname>-data SMTP_PORT=<p> INBOUND_SMTP_PORT=<p> npx tsx --no-warnings src/server/server.ts` then curl. Use your own ports (contacts 3101, sending 3102, content 3103, automation 3104, ui 3105; SMTP ports 2601.. +10 per agent). Create the first user with `POST /api/auth/setup` then use cookie jar `curl -c/-b`. Make API keys via `POST /api/api-keys`.
- Write a small test script for your module in `tests/<module>.test.mjs` using `node:test` that boots the server in-process on a free port with a temp DATA_DIR (spawn `npx tsx` child or import). Keep it fast.
- Other modules may be stubs while you work. Code against `ctx.services` with a guard (`if (!ctx.services.x) throw ...`) and test with your own fakes if needed. Integration is done later by the lead.

## Services (cross-module functions; see `Services` type in core/types.ts)

Register yours in `register()` by assigning `ctx.services.<name> = ...`. Call others lazily (at request time, not at register time).
- sending: `queueMessage(QueueInput) -> messageId`, `recordEvent(...)`
- content: `renderTemplate(accountId, {templateId|design|html,text,subject}, vars) -> {subject,html,text,errors}`
- contacts: `upsertContact, getContact, resolveAudience, matchesSegment, addToList, removeFromList, unsubscribeContact, markContactBounced, isSuppressed`

Bus events: `contact.created`, `contact.updated`, `list.joined`, `list.left`, `message.event`, `campaign.sent` (payloads in types.ts). Contacts emits the first four; sending emits `message.event` (every recordEvent); content emits `campaign.sent`.

## Public URLs (all built from `ctx.config.baseUrl`)

- Open pixel `GET /t/o/:msgUuid.gif`; click `GET /t/c/:msgUuid/:linkId` (302 to original); both owned by sending.
- Unsubscribe `GET|POST /unsubscribe/:contactToken` and preference center `GET|POST /preferences/:contactToken` and double opt-in confirm `GET /confirm/:listMemberToken`; hosted form `GET /f/:formId`, `POST /f/:formId/submit`, `GET /f/:formId/embed.js`; owned by contacts.
- Landing pages `GET /p/:slug` owned by content.
- Unsubscribe from a message should also record an `unsub` event: contacts calls `ctx.services.recordEvent` (guarded) with the message uuid if `?m=<msgUuid>` is present.

---

# MODULE: contacts (`/api/contacts*`, lists, segments, forms, suppressions, compat)

Contact JSON: `{id,email,name,status,props:{...},created_at,updated_at,lists:[{id,name,status}]}` (lists only on single GET).
Status: `active|unsubscribed|bounced|blocked|pending`. Email lowercased + validated. `token` column = random per contact (used in unsubscribe URLs).

```
GET    /api/contacts?q=&status=&list=<id>&segment=<id>&page=&limit=&sort=   -> {items,total}
POST   /api/contacts {email,name?,props?,lists?:[ids]}                     -> contact (409 if exists)
GET    /api/contacts/:id | PATCH /api/contacts/:id {name?,props?,status?} | DELETE /api/contacts/:id
GET    /api/contacts/:id/timeline                    -> events + messages for contact (latest 200)
POST   /api/contacts/import {csv:"..."|rows:[...], listId?, mapping?:{csvColumn:'email'|'name'|'prop:<name>'}, updateExisting?:bool}
                                                      -> {created,updated,skipped,errors:[{row,error}]}
GET    /api/contacts/export?list=&segment=&status=    -> text/csv download
GET    /api/contacts/:id/gdpr-export                  -> JSON of everything held about contact
DELETE /api/contacts/:id/gdpr                         -> erase contact + messages + events (adds hashed email to suppressions? no: just erases) 
GET/POST /api/contact-properties {name,type}; DELETE /api/contact-properties/:id

GET/POST /api/lists {name,double_opt_in?}; PATCH/DELETE /api/lists/:id  (GET list includes counts {subscribed,pending,unsubscribed})
GET    /api/lists/:id/members?page=&limit=&status=
POST   /api/lists/:id/members {contactIds?:[], emails?:[], action:'add'|'remove'|'unsubscribe'}  -> {changed}
   add to a double_opt_in list => list_members.status='pending' and a confirm message is sent via sending.queueMessage (link /confirm/:token); else 'subscribed'.

GET/POST /api/segments {name,rules}; PATCH/DELETE /api/segments/:id
POST   /api/segments/preview {rules}                  -> {count, sample:[contact x10]}
GET    /api/segments/:id/contacts?page=&limit=

GET/POST /api/forms {name,list_id,config}; PATCH/DELETE /api/forms/:id
   config: {title,description,fields:[{name:'email'|'name'|'prop:x',label,required,type}],buttonText,successMessage,redirectUrl,theme:{...}}
GET/POST /api/suppressions {email,reason?}; DELETE /api/suppressions/:email
```
Segment rules: `{op:'and'|'or', conditions:[ {field,cmp,value} | nested {op,conditions} ]}`.
Fields: `email, name, status, created_at, prop:<name>, list` (value=list id), `engagement`.
cmp: `eq neq contains not_contains starts ends gt gte lt lte exists not_exists in_list not_in_list` and engagement-only `opened_last_days clicked_last_days not_opened_last_days not_clicked_last_days received_last_days` (value=days; uses `events`/`messages` tables). Implement `matchesSegment` in JS and also an efficient SQL path for list/preview if you want (JS filter over account contacts is fine up to ~100k).
`resolveAudience`: contacts of list (subscribed only) and/or segment, status `active`, not suppressed, de-duplicated.
Suppression: bounce/unsubscribe/spam adds to `contacts.status` too. `isSuppressed` = in suppressions table OR contact status in (unsubscribed,bounced,blocked).
Public pages (inline HTML, small clean CSS, no external assets): unsubscribe (confirm button, records `unsub`), preference center (per-list toggles + name), confirm (double opt-in -> subscribed, emits `list.joined`), hosted form + embed.js (renders the form into the page; POSTs to submit; CORS `*`), GDPR-friendly (consent checkbox config).
Mailjet-compat REST (Basic auth works): `GET/POST /v3/REST/contact`, `GET/POST /v3/REST/contactslist`, `POST /v3/REST/contactslist/:id/managecontact {Email,Name,Action:'addforce'|'addnoforce'|'remove'|'unsub',Properties}`, `POST /v3/REST/contact/managemanycontacts`-style simple version. Response shape `{Count,Data:[...],Total}` with PascalCase fields (`ID, Email, Name, IsExcludedFromCampaigns, CreatedAt`). Keep it small but working.
Emit bus events. Call `ctx.services.queueMessage` for double opt-in confirm (guard if undefined).

# MODULE: sending (`/v3.1/send`, SMTP, queue, tracking, webhooks, parse, stats, senders, domains)

Deliveries: account setting `delivery.mode` = `local` (default: mark `delivered`, nothing leaves the machine, message visible in UI "Local inbox") or `relay` using settings `smtp.host, smtp.port, smtp.secure(starttls|tls|none), smtp.user, smtp.pass`. Implement a real SMTP client over `node:net`/`node:tls` (EHLO, STARTTLS, AUTH PLAIN/LOGIN, MAIL/RCPT/DATA with dot-stuffing, multipart/alternative + attachments, base64/quoted-printable, RFC2047 headers). Optional DKIM sign (rsa-sha256, relaxed/relaxed) using `domains.dkim_private` via `node:crypto`.
Queue worker (setInterval 1s): picks `queued` messages with `next_attempt_at <= now`, retries with backoff (1m,5m,30m,2h) up to 5 attempts then `failed` + `failed` event. Sandbox messages (`sandbox=true` or account setting `sandbox=1`) are stored with status `sandbox`, never sent.
`queueMessage`: insert row (uuid = random token), rewrite HTML links for click tracking (`message_links`), add open pixel before `</body>`, add `List-Unsubscribe` + `List-Unsubscribe-Post` headers and `{{unsubscribe}}` replacement when `unsubscribeToken` given, skip + record `blocked` if recipient is suppressed (`ctx.services.isSuppressed`), generate text part from HTML if missing. Emit events: `sent` (when handed to relay/local), `delivered` (local mode), `open`, `click`, `bounce`, `blocked`, `unsub`, `spam`, `failed` via `recordEvent` which inserts `events`, emits `message.event` on bus, and enqueues webhook deliveries. On `bounce` (hard) call `contacts.markContactBounced`.
Tracking endpoints are public. Pixel returns 1x1 GIF. Click redirects 302 (only http/https/mailto targets).
SMTP server (port `config.smtpPort`, default 2525): ESMTP with EHLO, AUTH PLAIN/LOGIN (username=API public key, password=secret), MAIL/RCPT/DATA/RSET/QUIT/NOOP, size limit 25MB. Parse MIME (multipart, nested, base64/qp, charsets utf-8/latin1, attachments) into QueueInput with `source:'smtp'`. Reject unauthenticated.
Inbound Parse SMTP (port `config.inboundSmtpPort`, default 2526): no auth; accepts RCPT only for addresses matching `parse_routes.address` (exact or `*@domain`); stores `inbound_messages`; POSTs JSON `{Sender,Recipient,Subject,Date,Text-part,Html-part,Headers,Parts,SpamAssassinScore:0}` to the route URL (with retries). Plus `POST /api/inbound/simulate {to,from,subject,text}` for testing without SMTP.
Mailjet-compat send API: `POST /v3.1/send` body `{Messages:[{From:{Email,Name},To:[{Email,Name}],Cc,Bcc,ReplyTo,Subject,TextPart,HTMLPart,TemplateID,TemplateLanguage:true,TemplateErrorReporting,TemplateErrorDeliver,Variables:{},CustomID,Headers:{},Attachments:[{ContentType,Filename,Base64Content}],InlinedAttachments,TrackOpens,TrackClicks,EventPayload}],SandboxMode,Priority}`.
Response `{Messages:[{Status:'success'|'error',CustomID,To:[{Email,MessageUUID,MessageID,MessageHref}],Errors:[{ErrorCode,ErrorMessage}]}]}` HTTP 200 (or 400 if all fail, like Mailjet). Each To recipient gets own message row. Uses `ctx.services.renderTemplate` when TemplateID/TemplateLanguage. Also `POST /v3/send` (legacy: `FromEmail,FromName,Subject,Text-part,Html-part,Recipients:[{Email,Name}]`).
Also compat: `GET /v3/REST/message`, `GET /v3/REST/message/:id`, `GET/POST /v3/REST/sender`, `GET/POST/PUT /v3/REST/eventcallbackurl` (map to webhooks), `GET /v3/REST/statcounters?CounterSource=APIKey&CounterTiming=Message&CounterResolution=Lifetime` (simple totals).
Native API:
```
GET  /api/messages?status=&q=&campaign=&source=&to=&page=&limit=    -> {items,total} (no html in list)
GET  /api/messages/:id        -> full message + events + links + html + text
POST /api/messages/:id/retry
POST /api/messages/:id/simulate {event:'open'|'click'|'bounce'|'spam'|'unsub'} (dev tool; works in local mode)
POST /api/send-test {from,to,subject,html,text}   -> queue a test message (source 'test')
GET  /api/stats/overview?from=&to=&campaign=&group=day|hour  -> {totals:{sent,delivered,opened,clicked,bounced,blocked,unsubscribed,spam,failed},openRate,clickRate,bounceRate,series:[{t,sent,opened,clicked,bounced}]}
GET  /api/stats/links?campaign=<id>    -> [{url,clicks,uniqueClicks}]
GET  /api/stats/domains                -> top recipient domains
GET/POST /api/senders {email,name}; DELETE /api/senders/:id; POST /api/senders/:id/verify {token?}
     (local verification: POST creates a confirmation message into the Local inbox with a link /api/senders/verify/:token (public GET) that sets status 'verified'; also allow admin 'force' flag)
GET/POST /api/domains {domain}; DELETE /api/domains/:id; GET /api/domains/:id/records  (SPF, DKIM TXT with generated RSA key, DMARC suggestions); POST /api/domains/:id/check (dns.resolveTxt checks, stores result; failures are reported not thrown)
GET/POST /api/webhooks {url,event_type:'*'|'open'|'click'|...,secret?}; PATCH/DELETE /api/webhooks/:id; POST /api/webhooks/:id/test; GET /api/webhooks/:id/deliveries
   Delivery: POST JSON `{event,time,MessageID,email,campaign_id,mj_contact_id?,customcampaign,CustomID,Payload,...}` with header `X-Mailforge-Signature: sha256=<hmac of body with secret>`; retries 3x backoff.
GET/POST/DELETE /api/parse-routes {address,url}; GET /api/inbound?page=
GET /api/mailbox/stream   -> SSE of new messages (for live Local inbox)
```
Sender enforcement: if account has any verified sender, `from` must be a verified sender or in a verified domain; if none configured, allow anything (local-first default). Campaign/automation/test messages bypass this when sender row exists.

# MODULE: content (templates, editor engine, template language, campaigns, A/B, pages, live collab)

Design JSON (this is what the UI editor edits; render it to responsive, table-based, email-client-safe inline-styled HTML, MJML-like, 600px default):
```
{version:1, settings:{width:600,bg:'#f4f4f7',contentBg:'#fff',font:'Arial,Helvetica,sans-serif',textColor:'#222',linkColor:'#2563eb',preheader:''},
 blocks:[{id,type,props,children?}]}
types: header(logo image, text) | text(html) | image(src,alt,href,width,align) | button(text,href,bg,color,radius,align) | divider | spacer(height)
     | columns(props:{cols:2|3|4, ratio?:[..]}, children:[[blocks],[blocks]...]) | social(items:[{network,url}]) | menu(items) | footer(text, includes {{unsubscribe}} automatically if absent)
     | html(raw) | video(thumbnail, href) | product(image,title,price,href) | dynamic(props:{variants:[{when:'<expression>',blocks:[...]}],fallback:[...blocks]})
```
Every block has optional props: `padding, bg, align, hideOnMobile`. Output must stack columns on mobile via media query. Include `<!--[if mso]>` fallbacks for columns/buttons. Plain-text part auto-generated.
Template language (Mailjet-compatible subset, implement your own parser — no deps):
- variables: `{{var:name}}`, `{{var:name:"default"}}`, `{{var:user.address.city}}` dotted paths, `{{data:name:"default"}}` (contact data) and legacy `[[data:name:"default"]]`
- conditionals: `{% if var:x == "a" and var:n > 3 %}…{% elseif … %}…{% else %}…{% endif %}`; ops `== != > < >= <= and or not`, `contains`, `in`
- loops: `{% for item in var:items %}{{var:item.name}}{% endfor %}` (also `loop.index`)
- filters/helpers: `{{var:name|upper}}` `lower` `title` `date:"%Y-%m-%d"` `default:"x"` `escape`
- special: `{{unsubscribe}}`, `{{view_in_browser}}`, `{{email}}`, `{{name}}`, `{{campaign_name}}`
- errors collected in `errors[]` (unknown var w/o default renders empty; syntax error reports line); never throw.
`renderTemplate(accountId, src, vars)` where vars include contact fields/props and extra `Variables`. Escape HTML in values by default inside `html`, not in `subject`/`text`.

```
GET    /api/template-gallery                      -> built-in starters (≥8: newsletter, welcome, order-confirmation, password-reset, promo, product-launch, event-invite, receipt) each {key,name,kind,design}
GET/POST /api/templates {name,kind,subject,design|html}  ; GET /api/templates?kind=&q=
GET/PUT/DELETE /api/templates/:id (PUT bumps version, stores template_versions, regenerates html+text from design)
POST   /api/templates/:id/duplicate
GET    /api/templates/:id/versions ; POST /api/templates/:id/restore {version}
POST   /api/render {templateId?|design?|html?, subject?, vars?}  -> {subject,html,text,errors}
POST   /api/templates/:id/test-send {to, vars?}   (uses sending.queueMessage, source 'test')
GET/POST /api/comments?target_type=template|campaign&target_id=  ; PATCH /api/comments/:id {resolved?,body?} ; DELETE
GET    /api/templates/:id/live   -> SSE presence+patches (join/leave/cursor/patch events); POST /api/templates/:id/live {clientId,name,type:'cursor'|'patch'|'select',data}
          (in-memory fan-out between browser tabs/users on the LAN; last-writer-wins by block id)
GET/POST /api/pages {name,slug,design} ; GET/PUT/DELETE /api/pages/:id ; POST /api/pages/:id/publish|unpublish ; public GET /p/:slug
          (landing pages reuse the design renderer; they may contain a subscribe form block `form(formId)` rendered by embedding /f/:id/embed.js)
GET/POST /api/campaigns {name,subject,preheader,list_id,segment_id,sender_id,template_id,ab,require_approval}
GET/PUT/DELETE /api/campaigns/:id   (GET includes variants + counts)
GET/PUT /api/campaigns/:id/variants  [{label,subject,sender_name,template_id}]  (≤10)
POST   /api/campaigns/:id/submit-approval | /approve | /reject  (approve needs role admin+; if require_approval=1 send is blocked until approved)
POST   /api/campaigns/:id/schedule {at} | /send-now | /cancel | /test-send {to}
GET    /api/campaigns/:id/audience-count
GET    /api/campaigns/:id/report -> {totals, rates, byVariant:[...], winner, links:[...], timeline:[...]}
```
Sending engine: on send, resolve audience via contacts service, for each contact render (vars=contact + props), call `queueMessage` with `campaignId`, `variantId`, `contactId`, `unsubscribeToken: contact.token`, `source:'campaign'`. Process in chunks (e.g. 200 per tick) so server stays responsive; campaign status `sending` → `sent` (emit `campaign.sent`). Scheduler tick every 15s starts campaigns whose `scheduled_at <= now` and status `scheduled`. A/B: variants split the first `testPercent` of audience equally; after `waitHours` (allow fractional for testing; setting `ab.waitMinutes` also accepted) compute winner by `metric` (open|click rate), mark `is_winner`, send winner to the remaining audience, status `sent`. Resumable after restart (derive state from DB: contacts that already have a message for this campaign are skipped).

# MODULE: automation (workflows)

```
GET/POST /api/workflows {name,definition} ; GET/PUT/DELETE /api/workflows/:id
POST   /api/workflows/:id/activate | /pause
GET    /api/workflows/:id/runs?status=&page= ; GET /api/workflows/:id/stats -> {entered,completed,running,waiting,failed,emailsSent,opens,clicks, perNode:{nodeId:{entered,waiting}}}
POST   /api/workflows/:id/trigger {email}  (manual/API entry; also upserts contact if missing)
POST   /api/workflows/:id/runs/:runId/cancel
```
definition:
```
{trigger:{type:'list_join'|'contact_created'|'segment_enter'|'property_changed'|'date_property'|'email_event'|'api', listId?,segmentId?,property?,event?:'open'|'click'|'unsub'..., campaignId?, allowReentry?:false},
 nodes:[{id,type:'send_email'|'wait'|'condition'|'update_contact'|'add_to_list'|'remove_from_list'|'webhook'|'end', config:{...}, next?:id, yes?:id, no?:id}],
 start:'<node id>'}
send_email.config: {templateId, subject?, fromEmail, fromName}  (renders via content service; source 'automation', workflowId set; unsubscribeToken)
wait.config: {seconds} or {minutes|hours|days} or {until:'property:birthday'} 
condition.config: {rules: <segment rules for this contact>} or {check:'opened_last_email'|'clicked_last_email', withinHours} -> yes/no
update_contact.config:{set:{name?, 'prop:x': value|template}} ; add_to_list/remove_from_list.config:{listId} ; webhook.config:{url,method,body}
```
Engine: runs persisted in `workflow_runs` (current_node, wake_at, state, log). Scheduler tick every 5s processes due runs (status running/waiting with wake_at<=now) in batches; each tick advances until a wait or end; errors set status failed with log. Triggers via bus events (`list.joined`, `contact.created`, `message.event`, `contact.updated`) and periodic checks (segment_enter: every 60s evaluate new matches, date_property: daily-at-time). No re-entry unless allowReentry. Validate definitions on save (unknown node ids, missing start, cycles without wait → reject with 400 and clear message). Respect suppression: skip send to suppressed contacts (log "suppressed"). All timing must also be test-friendly: setting env `MF_TIME_SCALE` (default 1) divides wait durations.

# MODULE: ui (React SPA, `src/ui/**`)

Single page app, hash or history routing (server falls back to index.html for unknown non-API GET paths). Entry `src/ui/main.tsx`, HTML shell `src/ui/index.html` already references `/app.js` and `/app.css`; build script bundles `main.tsx`; CSS imported from main.tsx gets emitted as `dist/public/app.css` by esbuild automatically (import `./styles.css`).
No UI libraries available (only react, react-dom). Write your own small components (Button, Table, Modal, Tabs, Toast, Form fields, Pager, EmptyState). Look: **own visual identity**, clean, modern, light + dark (prefers-color-scheme), forge/amber accent (#e8590c) + slate neutrals, system font stack, sidebar nav, responsive down to tablet. Accessible (labels, focus rings, keyboard).
Screens (all talk to the REST API in this spec; read it per module):
1. First-run setup + login. Workspace switcher (accounts/sub-accounts), user menu, role-aware UI (hide admin actions for viewers).
2. Dashboard: totals, rates, 30-day chart (SVG, hand-drawn), recent campaigns, local-inbox count, health banner if relay unconfigured ("Local mode: emails stay on this machine").
3. Contacts: table w/ search, filters, bulk actions, detail drawer (props, lists, timeline), add/edit, CSV import wizard with column mapping + preview, export, custom properties manager, GDPR export/erase.
4. Lists, Segments (visual rule builder with nested and/or groups + live count preview), Forms (builder with field list, theme, live preview, embed code/URL copy), Suppressions.
5. Templates: gallery + list; **drag-and-drop email editor** (palette of blocks, canvas with drag reorder/nesting in columns, properties panel, mobile/desktop preview iframe using `/api/render`, undo/redo, dynamic-section editor, variables inserter, test-send, versions, comments, live presence avatars via SSE, HTML/text tabs, autosave).
6. Campaigns: list; wizard (details → audience → content → A/B → review/schedule); approval flow buttons; campaign report page (funnel, per-variant table, link clicks, timeline chart, winner badge).
7. Automations: visual flow editor (nodes as cards connected top-to-bottom, add/remove/branch, node config forms), activate/pause, runs table, stats overlay.
8. Local Inbox / Message log: live list (SSE), message detail with rendered HTML iframe (sandboxed), headers, events timeline, simulate open/click/bounce buttons, retry; filters.
9. Developer: API keys (create → show secret once, copy), send-API playground (editable JSON → POST /v3.1/send → response), webhooks manager (+ test, deliveries), parse routes + inbound log + simulate, SMTP connection info, code samples (curl, node, python).
10. Settings: delivery mode (local/relay + SMTP fields + "send test"), senders (verify), domains (records, check), team members and roles, sub-accounts, sandbox toggle.
Landing pages list/editor (reuse the block editor) under Templates tab "Pages".
Handle loading/empty/error states everywhere. Send `X-Account-Id` header for the selected workspace (store in localStorage, in try/catch). Use `fetch` with credentials same-origin. Toast on errors.
Because other modules are built in parallel, write a typed `api.ts` client against the spec; if an endpoint is not live yet, the screen must degrade gracefully (show error state), never crash. Lead will integrate-test after.

---
# Definition of done for every module
1. Works against the spec routes above (names, fields, status codes).
2. `tests/<module>.test.mjs` passes with `node --no-warnings --test tests/<module>.test.mjs`.
3. No file outside your ownership changed. No new runtime deps.
4. Final report: what's done, what's partial, any CORE REQUEST, any spec deviations (list endpoint + reason).
