// Built-in starter designs.
let n = 0;
const id = () => `b${++n}`;
const B = (type: string, props: any = {}, children?: any) => ({ id: id(), type, props, ...(children ? { children } : {}) });
const hdr = (text: string, bg: string, sub = '', color = '#ffffff') => B('header', { text, subtext: sub, bg, color, subColor: color, align: 'center', padding: '40px 24px', fontSize: 30 });
const txt = (html: string, extra: any = {}) => B('text', { html, ...extra });
const btn = (text: string, href: string, bg: string, extra: any = {}) => B('button', { text, href, bg, radius: 8, align: 'center', padding: '16px 24px 24px', ...extra });
const foot = (extra = '') => B('footer', { text: `You received this email because you signed up for updates.${extra}<br>Mailforge Demo Co., 100 Forge Street, Anvil City<br><a href="{{unsubscribe}}" style="color:inherit">Unsubscribe</a> &middot; <a href="{{view_in_browser}}" style="color:inherit">View in browser</a>`, bg: '#f9fafb', padding: '24px' });
const set = (o: any = {}) => ({ width: 600, bg: '#f4f4f7', contentBg: '#ffffff', font: 'Arial,Helvetica,sans-serif', textColor: '#222222', linkColor: '#e8590c', preheader: '', ...o });
const D = (settings: any, blocks: any[]) => ({ version: 1, settings: set(settings), blocks });
const social = () => B('social', { items: [{ network: 'twitter', url: 'https://example.com/x' }, { network: 'instagram', url: 'https://example.com/ig' }, { network: 'linkedin', url: 'https://example.com/in' }], padding: '8px 24px 16px' });

export interface Starter { key: string; name: string; kind: 'marketing' | 'transactional'; subject: string; description: string; design: any }

export function gallery(): Starter[] {
  n = 0;
  return [...base(), ...more()];
}

function base(): Starter[] {
  return [
    {
      key: 'newsletter', name: 'Monthly newsletter', kind: 'marketing', subject: '{{var:month:"This month"}} at Mailforge Demo Co.', description: 'Featured story, two-column highlights and a call to action.',
      design: D({ preheader: 'The stories and updates you may have missed.' }, [
        hdr('The Monthly Forge', '#1f2937', '{{var:month:"This month"}} edition'),
        txt('<h2 style="margin:0 0 8px;font-size:22px">Hi {{data:name:"there"}},</h2><p>Here is what we have been working on. Grab a coffee and take a look at the highlights below.</p>'),
        B('image', { src: '', alt: 'Featured story', padding: '0 24px', width: 552 }),
        txt('<h3 style="margin:0 0 6px;font-size:20px">Featured story</h3><p>A short teaser for your most important story goes here. Keep it to two or three sentences and link out to the full article.</p>'),
        btn('Read the full story', 'https://example.com/story', '#e8590c'),
        B('divider', {}),
        B('columns', { cols: 2 }, [
          [txt('<h4 style="margin:0 0 6px;font-size:17px">Product update</h4><p style="font-size:14px">A quick summary of what is new in the product this month.</p>', { padding: '8px 12px' })],
          [txt('<h4 style="margin:0 0 6px;font-size:17px">Community</h4><p style="font-size:14px">Highlights from events, meetups and the people around you.</p>', { padding: '8px 12px' })],
        ]),
        social(),
        foot(),
      ]),
    },
    {
      key: 'welcome', name: 'Welcome email', kind: 'transactional', subject: 'Welcome aboard, {{data:name:"friend"}}!', description: 'Greets new subscribers with three quick steps.',
      design: D({ preheader: 'Here is how to get started in three steps.' }, [
        hdr('Welcome aboard!', '#e8590c', 'We are so glad you are here'),
        txt('<p>Hi {{data:name:"friend"}},</p><p>Thanks for joining us. Getting started takes just a few minutes:</p><ol style="padding-left:20px;margin:0"><li style="margin-bottom:8px"><strong>Complete your profile</strong> so we can personalise things.</li><li style="margin-bottom:8px"><strong>Explore the dashboard</strong> and find your way around.</li><li><strong>Say hello</strong> - reply to this email any time.</li></ol>'),
        btn('Get started', 'https://example.com/start', '#e8590c'),
        B('divider', {}),
        txt('<p style="font-size:14px;color:#6b7280">Need a hand? Just reply to this message and a real person will get back to you.</p>'),
        foot(),
      ]),
    },
    {
      key: 'order-confirmation', name: 'Order confirmation', kind: 'transactional', subject: 'Order {{var:order.number:"#0000"}} confirmed', description: 'Itemised order summary using a loop over var:items.',
      design: D({ preheader: 'Thanks for your order - here is your summary.', linkColor: '#0f766e' }, [
        hdr('Thanks for your order!', '#0f766e', 'Order {{var:order.number:"#0000"}}'),
        txt('<p>Hi {{data:name:"there"}}, we have received your order and are getting it ready.</p>'),
        B('html', { raw: '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:Arial,sans-serif;font-size:15px;color:#222"><tr style="background:#f3f4f6"><td style="padding:10px 24px;font-weight:bold">Item</td><td style="padding:10px 8px;font-weight:bold;text-align:center">Qty</td><td style="padding:10px 24px;font-weight:bold;text-align:right">Price</td></tr>{% for item in var:items %}<tr><td style="padding:10px 24px;border-bottom:1px solid #e5e7eb">{{var:item.name}}</td><td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:center">{{var:item.qty:"1"}}</td><td style="padding:10px 24px;border-bottom:1px solid #e5e7eb;text-align:right">{{var:item.price}}</td></tr>{% endfor %}<tr><td colspan="2" style="padding:14px 24px;font-weight:bold;text-align:right">Total</td><td style="padding:14px 24px;font-weight:bold;text-align:right">{{var:order.total:"$0.00"}}</td></tr></table>' }),
        txt('{% if var:order.shipping == "express" %}<p><strong>Express shipping:</strong> your parcel arrives within 2 business days.</p>{% else %}<p><strong>Standard shipping:</strong> your parcel arrives within 5-7 business days.</p>{% endif %}'),
        btn('Track your order', '{{var:order.url:"https://example.com/orders"}}', '#0f766e'),
        foot(),
      ]),
    },
    {
      key: 'password-reset', name: 'Password reset', kind: 'transactional', subject: 'Reset your password', description: 'Minimal security email with a reset button.',
      design: D({ preheader: 'Use this link to choose a new password.', bg: '#eef2f7', linkColor: '#2563eb' }, [
        B('spacer', { height: 16 }),
        B('header', { text: 'Reset your password', color: '#111827', align: 'left', padding: '32px 32px 8px', fontSize: 24 }),
        txt('<p>Hi {{data:name:"there"}},</p><p>We received a request to reset the password for your account. Click the button below to choose a new one. This link expires in {{var:expires_in:"60 minutes"}}.</p>', { padding: '8px 32px' }),
        btn('Choose a new password', '{{var:reset_url:"https://example.com/reset"}}', '#2563eb', { align: 'left', padding: '12px 32px 24px' }),
        txt('<p style="font-size:13px;color:#6b7280">If you did not request this, you can safely ignore this email - your password will not change.</p>', { padding: '8px 32px 32px' }),
        B('footer', { text: 'Sent by Mailforge Demo Co. This is a transactional message.', padding: '16px 32px', bg: '#f9fafb' }),
      ]),
    },
    {
      key: 'promo', name: 'Promotional sale', kind: 'marketing', subject: '{{var:discount:"25%"}} off - this weekend only', description: 'Bold sale announcement with a dynamic VIP section.',
      design: D({ preheader: 'Our biggest sale of the season starts now.', linkColor: '#be123c' }, [
        hdr('{{var:discount:"25%"}} OFF', '#be123c', 'Weekend sale - ends Sunday midnight'),
        txt('<p style="text-align:center;font-size:18px">Hi {{data:name:"there"}}, treat yourself. Use the code below at checkout.</p>', { padding: '24px 24px 8px' }),
        B('html', { raw: '<div style="text-align:center;padding:8px 24px 16px"><span style="display:inline-block;border:2px dashed #be123c;color:#be123c;font:bold 24px Arial,sans-serif;letter-spacing:4px;padding:12px 28px">{{var:code:"WEEKEND25"}}</span></div>' }),
        B('dynamic', { variants: [{ when: 'var:vip == true', blocks: [txt('<p style="text-align:center;background:#fff1f2;padding:12px;border-radius:6px"><strong>VIP early access:</strong> you also get free express shipping.</p>')] }], fallback: [txt('<p style="text-align:center;font-size:14px;color:#6b7280">Free standard shipping on orders over $50.</p>')] }),
        btn('Shop the sale', 'https://example.com/sale', '#be123c'),
        B('columns', { cols: 3 }, [
          [B('product', { title: 'Classic tee', price: '$19', href: 'https://example.com/p/1', imageWidth: 150, padding: '8px 4px' })],
          [B('product', { title: 'Everyday hoodie', price: '$39', href: 'https://example.com/p/2', imageWidth: 150, padding: '8px 4px' })],
          [B('product', { title: 'Canvas tote', price: '$14', href: 'https://example.com/p/3', imageWidth: 150, padding: '8px 4px' })],
        ]),
        foot(),
      ]),
    },
    {
      key: 'product-launch', name: 'Product launch', kind: 'marketing', subject: 'Introducing {{var:product:"the all-new Forge"}}', description: 'Announce a product with hero, feature columns and video.',
      design: D({ preheader: 'It is finally here.', bg: '#0f172a', contentBg: '#ffffff', linkColor: '#6366f1' }, [
        hdr('Introducing {{var:product:"the all-new Forge"}}', '#4f46e5', 'Faster. Simpler. Built for you.'),
        B('image', { src: '', alt: 'Product hero', padding: '0', width: 600 }),
        txt('<h2 style="margin:0 0 8px;font-size:24px;text-align:center">Meet the next generation</h2><p style="text-align:center">We spent a year listening to your feedback. Today we are proud to share what we built.</p>', { padding: '24px' }),
        B('columns', { cols: 3 }, [
          [txt('<p style="text-align:center"><strong>Fast</strong><br><span style="font-size:14px;color:#6b7280">Twice as quick as before.</span></p>', { padding: '8px 8px' })],
          [txt('<p style="text-align:center"><strong>Simple</strong><br><span style="font-size:14px;color:#6b7280">Designed to stay out of the way.</span></p>', { padding: '8px 8px' })],
          [txt('<p style="text-align:center"><strong>Secure</strong><br><span style="font-size:14px;color:#6b7280">Private by default.</span></p>', { padding: '8px 8px' })],
        ]),
        B('video', { thumbnail: '', href: 'https://example.com/video', label: 'Watch the 90-second tour' }),
        btn('Get it now', 'https://example.com/buy', '#4f46e5'),
        foot(),
      ]),
    },
    {
      key: 'event-invite', name: 'Event invitation', kind: 'marketing', subject: "You're invited: {{var:event:\"Annual Forge Summit\"}}", description: 'Date, venue and RSVP button.',
      design: D({ preheader: 'Save the date and reserve your seat.', linkColor: '#7c3aed' }, [
        hdr("You're invited", '#7c3aed', '{{var:event:"Annual Forge Summit"}}'),
        B('columns', { cols: 2 }, [
          [txt('<p style="text-align:center;margin:0"><span style="font-size:13px;color:#6b7280;text-transform:uppercase">When</span><br><strong style="font-size:18px">{{var:date:"12 June 2027"|date:"%B %e, %Y"}}</strong><br>{{var:time:"6:00 PM"}}</p>', { padding: '24px 12px' })],
          [txt('<p style="text-align:center;margin:0"><span style="font-size:13px;color:#6b7280;text-transform:uppercase">Where</span><br><strong style="font-size:18px">{{var:venue:"The Foundry"}}</strong><br>{{var:address:"100 Forge Street"}}</p>', { padding: '24px 12px' })],
        ]),
        txt('<p>Dear {{data:name:"guest"}}, join us for an evening of talks, food and conversation. Seats are limited, so please let us know if you can make it.</p>'),
        btn('RSVP now', '{{var:rsvp_url:"https://example.com/rsvp"}}', '#7c3aed'),
        B('menu', { items: [{ text: 'Agenda', href: 'https://example.com/agenda' }, { text: 'Speakers', href: 'https://example.com/speakers' }, { text: 'Directions', href: 'https://example.com/map' }] }),
        foot(),
      ]),
    },
    {
      key: 'receipt', name: 'Payment receipt', kind: 'transactional', subject: 'Your receipt from Mailforge Demo Co. ({{var:receipt.number:"R-0001"}})', description: 'Receipt with line items and totals.',
      design: D({ preheader: 'Payment received - thank you.', bg: '#f3f4f6', linkColor: '#111827' }, [
        B('header', { text: 'Receipt', subtext: '{{var:receipt.number:"R-0001"}} - {{var:receipt.date:"now"|date:"%b %e, %Y"}}', color: '#111827', subColor: '#6b7280', align: 'left', padding: '32px 32px 8px', fontSize: 28 }),
        txt('<p>Hi {{data:name:"there"}}, we have received your payment of <strong>{{var:receipt.total:"$0.00"}}</strong>. Thank you!</p>', { padding: '8px 32px' }),
        B('html', { raw: '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:Arial,sans-serif;font-size:15px;color:#222"><tr><td style="padding:10px 32px;border-bottom:2px solid #111827;font-weight:bold">Description</td><td style="padding:10px 32px;border-bottom:2px solid #111827;font-weight:bold;text-align:right">Amount</td></tr>{% for line in var:lines %}<tr><td style="padding:10px 32px;border-bottom:1px solid #e5e7eb">{{var:line.description}}</td><td style="padding:10px 32px;border-bottom:1px solid #e5e7eb;text-align:right">{{var:line.amount}}</td></tr>{% endfor %}<tr><td style="padding:14px 32px;font-weight:bold">Total paid</td><td style="padding:14px 32px;font-weight:bold;text-align:right">{{var:receipt.total:"$0.00"}}</td></tr></table>' }),
        txt('<p style="font-size:13px;color:#6b7280">Paid with {{var:receipt.method:"card"}}. Questions about this charge? Reply to this email.</p>', { padding: '16px 32px 24px' }),
        B('footer', { text: 'Mailforge Demo Co., 100 Forge Street, Anvil City', padding: '16px 32px', bg: '#f9fafb' }),
      ]),
    },
    {
      key: 'feedback-survey', name: 'Feedback request', kind: 'marketing', subject: 'How did we do, {{data:name:"friend"}}?', description: 'One-click rating buttons.',
      design: D({ preheader: 'It takes ten seconds.', linkColor: '#0ea5e9' }, [
        hdr('How did we do?', '#0ea5e9', 'Your opinion shapes what we build next'),
        txt('<p style="text-align:center">Hi {{data:name:"friend"}}, how likely are you to recommend us to a friend?</p>', { padding: '24px 24px 8px' }),
        B('columns', { cols: 3 }, [
          [btn('Not likely', 'https://example.com/rate/1', '#94a3b8', { padding: '8px 4px' })],
          [btn('Maybe', 'https://example.com/rate/2', '#0ea5e9', { padding: '8px 4px' })],
          [btn('Very likely', 'https://example.com/rate/3', '#16a34a', { padding: '8px 4px' })],
        ]),
        foot(),
      ]),
    },
  ];
}

// ---------- additional, visually distinct starters ----------
const ph = (alt: string, c: string, extra: any = {}) => B('image', { src: '', alt, placeholder: c, padding: '0', width: 600, ratio: 0.45, ...extra });
const ft = (company: string, addr: string, extra: any = {}) => B('footer', { text: '', company, address: addr, viewInBrowser: true, padding: '28px 24px', ...extra });

function more(): Starter[] {
  return [
    {
      key: 'ecommerce-new-arrivals', name: 'Boutique: new arrivals', kind: 'marketing', subject: 'New arrivals just landed, {{data:name:"friend"}}', description: 'Minimal serif storefront with nav, hero and a product grid.',
      design: D({ font: "Georgia,'Times New Roman',serif", textColor: '#1a1a1a', linkColor: '#111111', bg: '#efece6', buttonBg: '#111111', buttonRadius: 0, preheader: 'Fresh pieces for the new season.' }, [
        B('menu', { items: [{ text: 'New', href: 'https://example.com/new' }, { text: 'Women', href: 'https://example.com/w' }, { text: 'Men', href: 'https://example.com/m' }, { text: 'Sale', href: 'https://example.com/sale' }], separator: '', textTransform: 'uppercase', letterSpacing: 2, fontSize: 12, padding: '18px 24px', linkColor: '#111111', itemPadding: '0 12px' }),
        B('header', { text: 'ATELIER NORD', color: '#111111', letterSpacing: 8, fontSize: 30, fontWeight: 'normal', padding: '10px 24px 22px', align: 'center' }),
        B('hero', { bg: '#d8cfc2', title: 'The Autumn Edit', subtitle: 'Soft wools, clean lines, made to last.', buttonText: 'Shop new arrivals', href: 'https://example.com/new', color: '#1a1a1a', buttonBg: '#111111', buttonColor: '#ffffff', buttonRadius: 0, minHeight: 320, titleSize: 44, letterSpacing: 1 }),
        B('heading', { text: 'Just in', level: 2, align: 'center', padding: '36px 24px 4px', fontWeight: 'normal', letterSpacing: 3, textTransform: 'uppercase', fontSize: 20 }),
        B('products', { cols: 2, ratio: 1.15, buttonText: 'View', buttonBg: '#111111', radius: 0, align: 'center', padding: '8px 18px 24px', items: [
          { title: 'Merino crew', price: '$128', href: 'https://example.com/p/1', placeholder: '#c9b8a6' }, { title: 'Wool overcoat', price: '$340', oldPrice: '$420', href: 'https://example.com/p/2', placeholder: '#7a6f66' },
          { title: 'Leather tote', price: '$210', href: 'https://example.com/p/3', placeholder: '#a67c52' }, { title: 'Cashmere scarf', price: '$95', href: 'https://example.com/p/4', placeholder: '#b4a7a0' }] }),
        B('divider', { color: '#111111', lineWidth: '40%', thickness: 1, padding: '12px 24px' }),
        B('text', { html: '<p style="text-align:center;font-style:italic">Free shipping and returns on every order over $100.</p>', padding: '12px 36px 28px' }),
        ft('Atelier Nord', '12 Linden Row, Copenhagen', { bg: '#faf8f5' }),
      ]),
    },
    {
      key: 'restaurant-menu', name: 'Restaurant: tasting menu', kind: 'marketing', subject: 'Autumn tasting menu at {{var:restaurant:"Casa Forno"}}', description: 'Dark, warm editorial layout with a menu table and reservation coupon.',
      design: D({ font: "Georgia,'Times New Roman',serif", bg: '#14100d', contentBg: '#221913', textColor: '#f1e6d6', linkColor: '#d9a441', buttonBg: '#d9a441', buttonColor: '#1a120b', buttonRadius: 2, preheader: 'Five courses. Twelve seats. One evening.', darkMode: false }, [
        B('header', { text: '{{var:restaurant:"Casa Forno"}}', subtext: 'Wood-fired kitchen since 1998', color: '#d9a441', subColor: '#b9a78e', letterSpacing: 6, fontSize: 32, padding: '44px 24px 28px', fontWeight: 'normal' }),
        B('divider', { color: '#d9a441', lineWidth: '60', thickness: 1, style: 'solid', padding: '0 24px 24px' }),
        B('heading', { text: 'Autumn Tasting Menu', level: 1, align: 'center', color: '#f1e6d6', fontSize: 34, fontWeight: 'normal', padding: '8px 24px 4px' }),
        B('text', { html: '<p style="text-align:center">Thursday to Saturday, from the 14th. Seasonal produce from three farms within 40 km.</p>', color: '#b9a78e', padding: '4px 48px 20px' }),
        B('table', { header: true, headerBg: '#2d2218', headerColor: '#d9a441', borderColor: '#3a2d21', cellPadding: '12px 14px', colAlign: ['left', 'right'], rows: [['Course', 'Pairing'], ['Chestnut velouté, sage oil', 'Dry amontillado'], ['Hand-rolled tagliatelle, wild mushrooms', 'Verdicchio'], ['Wood-fired duck, quince, black cabbage', 'Pinot noir'], ['Aged pecorino, honeycomb', 'Late harvest'], ['Burnt-honey tart, crème fraîche', 'Espresso']], padding: '8px 24px 24px' }),
        B('quote', { text: 'The best meal we had all year. Warm, generous and quietly brilliant.', author: 'Marta L.', role: 'Guest', quoteStyle: 'bar', accent: '#d9a441', padding: '12px 36px 24px', fontSize: 17 }),
        B('coupon', { headline: 'Reserve this week', code: 'FORNO10', text: 'A complimentary aperitivo with your booking.', expires: 'Valid until the end of the month', accent: '#d9a441', cardBg: '#221913', buttonText: 'Book a table', href: 'https://example.com/book', padding: '8px 24px 32px' }),
        ft('Casa Forno', '8 Via dei Fornai, Bologna  ·  +39 051 555 0142', { color: '#8a7a66', bg: '#1a130e' }),
      ]),
    },
    {
      key: 'saas-onboarding', name: 'SaaS onboarding: first steps', kind: 'transactional', subject: 'Get set up in 10 minutes, {{data:name:"there"}}', description: 'Friendly product email with a checklist, help links and a FAQ.',
      design: D({ font: "'Trebuchet MS',Helvetica,Arial,sans-serif", bg: '#eef2ff', textColor: '#1e1b4b', linkColor: '#4f46e5', buttonBg: '#4f46e5', buttonRadius: 8, contentRadius: 14, outerPadding: '28px 8px', preheader: 'Three steps and you are live.' }, [
        B('header', { logo: '', text: 'Welcome to Launchpad', subtext: 'Your workspace is ready. Here is how to make the most of it.', color: '#ffffff', subColor: '#c7d2fe', bg: '#4f46e5', padding: '44px 32px', align: 'left', fontSize: 30 }),
        B('text', { html: '<p>Hi {{data:name:"there"}}, you are one click away from your first win. Follow the checklist below:</p>', padding: '24px 32px 4px' }),
        B('iconlist', { items: [{ icon: '1', title: 'Connect your data', text: 'Import a CSV or connect your database in two clicks.' }, { icon: '2', title: 'Invite your team', text: 'Collaborators are free. Add as many as you need.' }, { icon: '3', title: 'Publish your first report', text: 'Pick a template and share it with a link.' }], iconBg: '#4f46e5', iconShape: 'rounded', iconSize: 36, padding: '8px 32px 8px', gap: 10 }),
        B('buttongroup', { items: [{ text: 'Open my workspace', href: 'https://example.com/app' }, { text: 'Watch 2-min tour', href: 'https://example.com/tour', bg: '#e0e7ff', color: '#3730a3' }], padding: '16px 32px 28px', align: 'left', radius: 8 }),
        B('divider', { color: '#e0e7ff', padding: '0 32px' }),
        B('heading', { text: 'Quick answers', level: 3, padding: '24px 32px 0', align: 'left' }),
        B('faq', { items: [{ q: 'Can I import my existing data?', a: 'Yes. CSV, JSON and direct database connections are supported.' }, { q: 'Is there a free plan?', a: 'The Starter plan is free forever for up to 3 members.' }], padding: '4px 32px 20px', lineColor: '#e0e7ff' }),
        B('footer', { text: 'You are receiving this because you created a Launchpad account.', company: 'Launchpad Labs', address: '500 Market Street, Suite 12, San Francisco', padding: '20px 32px 28px', align: 'left', bg: '#f5f7ff', showUnsubscribe: false }),
      ]),
    },
    {
      key: 'nonprofit-appeal', name: 'Nonprofit: year-end appeal', kind: 'marketing', subject: 'Help us reach {{var:goal:"10,000 meals"}} this winter', description: 'Story-led fundraising email with impact stats and donation amounts.',
      design: D({ font: "Verdana,Geneva,sans-serif", bg: '#f0f5ec', textColor: '#243024', linkColor: '#2f7d32', buttonBg: '#2f7d32', buttonRadius: 28, preheader: 'Every dollar becomes a meal.' }, [
        B('hero', { bg: '#2f7d32', title: 'No one should face winter hungry.', subtitle: 'Last year, you helped us serve 8,400 meals.', buttonText: 'Give today', href: 'https://example.com/donate', color: '#ffffff', buttonBg: '#ffd54f', buttonColor: '#243024', buttonRadius: 28, minHeight: 300, align: 'left', contentPadding: '56px 36px', titleSize: 34, overlay: '' }),
        B('text', { html: '<p>Dear {{data:name:"friend"}},</p><p>When Maria first came to our pantry, she was skipping meals so her kids would not have to. Today she volunteers every Saturday. <strong>Your gift makes stories like hers possible.</strong></p>', padding: '28px 36px 8px', fontSize: 15, lineHeight: 1.7 }),
        B('countdown', { label: 'Our impact so far', units: [{ value: '8,400', label: 'Meals' }, { value: '312', label: 'Families' }, { value: '45', label: 'Volunteers' }], boxBg: '#e6f0e1', boxColor: '#2f7d32', numberSize: 26, radius: 12, padding: '20px 24px' }),
        B('heading', { text: 'Choose your gift', level: 3, align: 'center', padding: '16px 24px 0' }),
        B('buttongroup', { items: [{ text: '$25', href: 'https://example.com/give/25' }, { text: '$50', href: 'https://example.com/give/50' }, { text: '$100', href: 'https://example.com/give/100' }], radius: 28, padding: '12px 24px 28px', gap: 10 }),
        B('quote', { text: 'I gave $25 and got a thank-you note from a kid. I am giving monthly now.', author: 'Daniel R.', role: 'Monthly donor', quoteStyle: 'plain', align: 'center', stars: 5, padding: '8px 40px 28px', fontSize: 16 }),
        ft('Harvest Table Foundation', 'EIN 12-3456789 · 90 Mill Road, Portland', { bg: '#e6f0e1', unsubscribeText: 'Unsubscribe' }),
      ]),
    },
    {
      key: 'real-estate-listing', name: 'Real estate: new listing', kind: 'marketing', subject: 'New listing: {{var:address:"14 Harbor Lane"}}', description: 'Gallery of photos, key facts table and agent contact.',
      design: D({ font: "Helvetica,Arial,sans-serif", bg: '#e9edf2', textColor: '#16233a', linkColor: '#b8893b', buttonBg: '#16233a', buttonRadius: 3, preheader: '4 bed · 3 bath · Open house Sunday' }, [
        B('header', { text: 'HARBOR & CO. REALTY', color: '#16233a', fontSize: 14, letterSpacing: 4, padding: '20px 24px', bg: '#ffffff', align: 'center', borderWidth: '0 0 3 0', borderColor: '#b8893b' }),
        ph('Front exterior', '#5b7a99', { ratio: 0.55 }),
        B('heading', { text: '{{var:address:"14 Harbor Lane"}}', level: 1, fontSize: 30, align: 'left', padding: '24px 28px 0' }),
        B('text', { html: '<p style="color:#b8893b;font-size:22px;font-weight:bold;margin:0">{{var:price:"$1,285,000"}}</p>', padding: '4px 28px 8px' }),
        B('table', { header: false, striped: true, stripeBg: '#f4f6f9', borderColor: '#d9dee6', colAlign: ['left', 'right'], rows: [['Bedrooms', '4'], ['Bathrooms', '3'], ['Living area', '2,450 sq ft'], ['Lot', '0.31 acres'], ['Year built', '2016']], padding: '8px 28px 16px' }),
        B('gallery', { cols: 3, gap: 6, ratio: 0.8, padding: '8px 22px 16px', items: [{ alt: 'Kitchen', placeholder: '#7f93a8' }, { alt: 'Living room', placeholder: '#9aa9b9' }, { alt: 'Garden', placeholder: '#6f8f78' }] }),
        B('buttongroup', { items: [{ text: 'Book a viewing', href: 'https://example.com/view' }, { text: 'Floor plan', href: 'https://example.com/plan', bg: '#b8893b' }], padding: '8px 28px 28px', radius: 3 }),
        B('columns', { cols: 2, ratio: [30, 70], bg: '#16233a', padding: '20px 20px', valign: 'middle' }, [
          [ph('Agent', '#b8893b', { ratio: 1, padding: '0 8px 0 0', width: 120 })],
          [B('text', { html: '<p style="margin:0"><strong>Priya Shah</strong><br>Senior agent<br>+1 555 010 4477</p>', color: '#ffffff', padding: '8px 12px' })],
        ]),
        ft('Harbor & Co. Realty', '221 Quay Street, Seattle', { bg: '#ffffff' }),
      ]),
    },
    {
      key: 'webinar-invite', name: 'Webinar: live session', kind: 'marketing', subject: 'Live on {{var:date:"Thursday"}}: {{var:topic:"Scaling email without the spam folder"}}', description: 'Dark, high-contrast invite with a countdown-style block and speakers.',
      design: D({ font: "'Segoe UI',Tahoma,Arial,sans-serif", bg: '#0b0720', contentBg: '#150d35', textColor: '#e9e5ff', linkColor: '#a78bfa', buttonBg: '#8b5cf6', buttonRadius: 10, preheader: 'Free live session with Q&A.' }, [
        B('header', { text: 'LIVE WEBINAR', color: '#a78bfa', fontSize: 13, letterSpacing: 5, padding: '32px 24px 4px', align: 'center' }),
        B('heading', { text: '{{var:topic:"Scaling email without the spam folder"}}', level: 1, fontSize: 32, align: 'center', color: '#ffffff', padding: '8px 36px 8px' }),
        B('text', { html: '<p style="text-align:center">45 minutes of practical deliverability tactics, plus live Q&amp;A.</p>', color: '#c4b5fd', padding: '4px 36px 20px' }),
        B('countdown', { label: 'Starts in', units: [{ value: '02', label: 'Days' }, { value: '06', label: 'Hours' }, { value: '30', label: 'Min' }], boxBg: '#2a1b63', boxColor: '#ffffff', numberSize: 32, radius: 12, padding: '8px 24px 8px', endText: 'Thursday 17:00 UTC' }),
        B('button', { text: 'Save my seat', href: '{{var:register_url:"https://example.com/register"}}', bg: '#8b5cf6', height: 52, radius: 10, padding: '20px 24px 28px' }),
        B('heading', { text: 'What you will learn', level: 3, color: '#ffffff', padding: '8px 36px 0' }),
        B('iconlist', { items: [{ icon: '\u2713', title: 'Authenticate like a pro', text: 'SPF, DKIM and DMARC without the headache.' }, { icon: '\u2713', title: 'Warm up a new domain', text: 'A week-by-week schedule that works.' }, { icon: '\u2713', title: 'Read the signals', text: 'Bounces, complaints and what they mean.' }], iconBg: '#8b5cf6', textColor: '#c4b5fd', padding: '4px 36px 16px', color: '#ffffff' }),
        B('columns', { cols: 2, padding: '8px 28px 28px', colPadding: '8px' }, [
          [B('quote', { text: 'Deliverability is a habit, not a hack.', author: 'Lena Ortiz', role: 'Head of Email, Northwind', quoteStyle: 'card', cardBg: '#1d1245', accent: '#8b5cf6', color: '#e9e5ff', padding: '0', fontSize: 14 })],
          [B('quote', { text: 'We cut our bounce rate in half in a month.', author: 'Sam Aoki', role: 'Growth lead, Fable', quoteStyle: 'card', cardBg: '#1d1245', accent: '#a78bfa', color: '#e9e5ff', padding: '0', fontSize: 14 })],
        ]),
        ft('Mailforge Demo Co.', '100 Forge Street, Anvil City', { color: '#8c82c4', bg: '#0f0929' }),
      ]),
    },
    {
      key: 'holiday-sale', name: 'Holiday sale', kind: 'marketing', subject: '{{var:discount:"30%"}} off everything - holiday sale', description: 'Festive red and green sale with coupon code, countdown and product trio.',
      design: D({ font: "'Trebuchet MS',Arial,sans-serif", bg: '#14452f', contentBg: '#fffaf0', textColor: '#3b2a1a', linkColor: '#b3261e', buttonBg: '#b3261e', buttonRadius: 30, preheader: 'Gifts they will actually use.', outerPadding: '20px 8px', contentBorder: '4px solid #d4a017' }, [
        B('hero', { bg: '#b3261e', eyebrow: 'Holiday sale', title: '{{var:discount:"30%"}} OFF\nEVERYTHING', subtitle: 'Gifts, stocking fillers and treats for yourself.', buttonText: 'Start shopping', href: 'https://example.com/holiday', color: '#fffaf0', buttonBg: '#d4a017', buttonColor: '#3b2a1a', buttonRadius: 30, minHeight: 300, titleSize: 44, titleSpacing: 2 }),
        B('coupon', { headline: 'Use code at checkout', code: 'MERRY30', text: 'Free gift wrap on all orders.', expires: 'Ends 26 December, 23:59', accent: '#14452f', cardBg: '#ffffff', padding: '24px 28px 8px', borderStyle: 'dashed' }),
        B('countdown', { label: 'Sale ends in', units: [{ value: '04', label: 'Days' }, { value: '11', label: 'Hours' }, { value: '52', label: 'Mins' }], boxBg: '#14452f', boxColor: '#fffaf0', numberSize: 28, padding: '16px 24px' }),
        B('products', { cols: 3, ratio: 1, gap: 10, padding: '8px 16px 16px', align: 'center', items: [{ title: 'Cocoa set', price: '$24', oldPrice: '$34', placeholder: '#8b5a3c', href: 'https://example.com/1' }, { title: 'Wool socks', price: '$14', oldPrice: '$20', placeholder: '#b3261e', href: 'https://example.com/2' }, { title: 'Candle trio', price: '$29', oldPrice: '$42', placeholder: '#14452f', href: 'https://example.com/3' }] }),
        B('button', { text: 'See all gifts', href: 'https://example.com/gifts', padding: '8px 24px 32px' }),
        ft('Evergreen Goods', '77 Pine Avenue, Burlington', { bg: '#f4ead6' }),
      ]),
    },
    {
      key: 'abandoned-cart', name: 'Abandoned cart reminder', kind: 'marketing', subject: 'You left something behind', description: 'Short, friendly reminder with cart contents and a nudge coupon.',
      design: D({ font: "Helvetica,Arial,sans-serif", bg: '#ffffff', contentBg: '#ffffff', textColor: '#262626', linkColor: '#0a7c66', buttonBg: '#0a7c66', buttonRadius: 4, outerPadding: '8px 0', preheader: 'Your cart is waiting.' }, [
        B('header', { text: 'brightside', color: '#0a7c66', fontSize: 26, align: 'left', padding: '24px 28px 8px' }),
        B('heading', { text: 'Still thinking it over?', level: 1, fontSize: 28, align: 'left', padding: '12px 28px 4px' }),
        B('text', { html: '<p>Hi {{data:name:"there"}}, the items in your cart are almost gone. We saved them for you.</p>', padding: '4px 28px 12px' }),
        B('products', { cols: 2, ratio: 0.9, padding: '4px 22px 12px', items: [{ title: '{{var:item1:"Trail backpack"}}', price: '$89', placeholder: '#9bb7ae', href: 'https://example.com/cart' }, { title: '{{var:item2:"Insulated bottle"}}', price: '$32', placeholder: '#c5d6d0', href: 'https://example.com/cart' }] }),
        B('button', { text: 'Return to my cart', href: '{{var:cart_url:"https://example.com/cart"}}', align: 'left', padding: '8px 28px 20px', height: 50 }),
        B('text', { html: '<p style="background:#e8f4f1;padding:14px 16px;border-radius:6px;margin:0">Need a nudge? Take <strong>10% off</strong> with code <strong>COMEBACK10</strong> in the next 24 hours.</p>', padding: '0 28px 24px', fontSize: 14 }),
        B('divider', { color: '#e5e5e5', padding: '0 28px' }),
        ft('Brightside Outdoors', '19 Canal Road, Denver', { align: 'left', padding: '20px 28px 28px' }),
      ]),
    },
    {
      key: 'magazine-digest', name: 'Editorial digest', kind: 'marketing', subject: 'This week: {{var:headline:"Five stories worth your time"}}', description: 'Magazine-style numbered stories in a 30/70 layout.',
      design: D({ font: "Georgia,'Times New Roman',serif", bg: '#f5f5f0', textColor: '#1b1b1b', linkColor: '#c0392b', headingFont: "Georgia,serif", width: 640, buttonBg: '#1b1b1b', buttonRadius: 0, preheader: 'Reading list for the week.' }, [
        B('header', { text: 'The Weekly Ledger', subtext: 'Issue 47 · {{var:date:"This week"}}', color: '#1b1b1b', subColor: '#777777', fontSize: 40, padding: '32px 24px 16px', borderWidth: '0 0 2 0', borderColor: '#1b1b1b', letterSpacing: -1 }),
        B('heading', { text: '{{var:headline:"Five stories worth your time"}}', level: 2, align: 'left', fontSize: 24, padding: '24px 28px 8px' }),
        ...[['01', 'The quiet return of the corner shop', 'Why small retail is growing again.'], ['02', 'Inside a 24-hour newsroom', 'How a morning edition is made.'], ['03', 'Cities that learned to nap', 'A short history of the siesta.']].map(([n2, t, d]) => B('columns', { cols: 2, ratio: [18, 82], padding: '10px 20px', borderWidth: '0 0 1 0', borderColor: '#d9d9d2' }, [
          [B('heading', { text: n2, level: 2, fontSize: 38, color: '#c0392b', padding: '4px 8px', fontWeight: 'normal' })],
          [B('text', { html: `<p style="margin:0 0 4px;font-size:19px;font-weight:bold"><a href="https://example.com/story" style="color:#1b1b1b;text-decoration:none">${t}</a></p><p style="margin:0;color:#555;font-size:14px">${d}</p>`, padding: '6px 8px' })],
        ])),
        B('quote', { text: 'A good newsletter is a conversation with someone you trust.', author: 'The editors', quoteStyle: 'bar', accent: '#c0392b', padding: '28px 36px', fontSize: 20 }),
        B('button', { text: 'Read the full issue', href: 'https://example.com/issue/47', padding: '4px 24px 32px' }),
        ft('The Weekly Ledger', '14 Press Lane, London', { bg: '#ecece4' }),
      ]),
    },
    {
      key: 'pricing-announcement', name: 'Pricing and plans', kind: 'marketing', subject: 'Simple pricing, one new plan', description: 'Three-plan comparison cards with a highlighted tier and FAQ.',
      design: D({ font: "'Helvetica Neue',Helvetica,Arial,sans-serif", bg: '#f1f5f9', textColor: '#0f172a', linkColor: '#0ea5e9', buttonBg: '#0ea5e9', buttonRadius: 6, width: 640, preheader: 'Pick the plan that fits.' }, [
        B('heading', { text: 'Plans that grow with you', level: 1, align: 'center', fontSize: 32, padding: '40px 32px 6px' }),
        B('text', { html: '<p style="text-align:center">No contracts. Switch or cancel any time.</p>', color: '#64748b', padding: '0 32px 16px' }),
        B('pricing', { accent: '#0ea5e9', padding: '8px 14px 16px', items: [
          { name: 'Starter', price: '$0', period: 'per month', features: ['1,000 emails / month', '1 sender', 'Basic templates'], buttonText: 'Start free', href: 'https://example.com/start' },
          { name: 'Growth', price: '$29', period: 'per month', badge: 'Popular', highlight: true, features: ['50,000 emails / month', 'Unlimited templates', 'A/B tests', 'Priority support'], buttonText: 'Choose Growth', href: 'https://example.com/growth' },
          { name: 'Scale', price: '$99', period: 'per month', features: ['500,000 emails / month', 'Dedicated IP', 'SSO and roles'], buttonText: 'Contact sales', href: 'https://example.com/scale' }] }),
        B('faq', { items: [{ q: 'Can I change plans later?', a: 'Yes, upgrade or downgrade whenever you like. Changes apply immediately.' }, { q: 'Do unused emails roll over?', a: 'They do, for up to three months.' }], padding: '16px 36px 24px', numbered: true }),
        ft('Mailforge Demo Co.', '100 Forge Street, Anvil City', { bg: '#e2e8f0' }),
      ]),
    },
  ];
}
