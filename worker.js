// Cloudflare Worker: vlastní příjem poptávek (POST /api/poptavka) → e-mail přes Cloudflare Email Routing,
// zakázky v KV (sledování stavu /zakazka, správa /sprava, recenze). Vše mimo /api/ obsluhují statické soubory.
// Když příjem poptávky selže, formulář sám zkusí FormSubmit.
import { EmailMessage } from 'cloudflare:email';
import { handleChat } from './chat-api.js';

const TO = 'samot.sulc@seznam.cz';     // musí být ověřená cílová adresa v Email Routing
const FROM = 'poptavka@sulc3d.cz';     // odesílatel na doméně se zapnutým Email Routing
const MAX_FILES = 10;
const MAX_BYTES = 10 * 1024 * 1024;    // stejný limit jako ve formuláři

// pořadí a popisky polí v e-mailu
const FIELDS = [
  ['name', 'Jméno'], ['email', 'E-mail'], ['telefon', 'Telefon'], ['sluzba', 'Služba'],
  ['material', 'Materiál'], ['pocet_kusu', 'Počet kusů'], ['termin', 'Termín'], ['message', 'Popis'], ['odhad', 'Orientační odhad']
];

// ── Zakázky (Cloudflare KV, binding ZAKAZKY) ──
// klíč z:<id> → JSON zakázky; metadata pro rychlý přehled bez čtení každé položky
// klíč r:<id> → recenze zákazníka k zakázce
const SITE = 'https://sulc3d.cz';
const TTL = 365 * 24 * 3600;           // údaje se mažou 12 měsíců po poslední změně (GDPR)
const STATUSES = {
  prijato: 'Přijato', naceneno: 'Naceněno', vyroba: 'Ve výrobě', hotovo: 'Hotovo', predano: 'Předáno přepravci', zruseno: 'Zrušeno'
};
const REVIEW_OK = ['hotovo', 'predano'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = url.pathname;
    if (!route.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      if (route === '/api/poptavka') {
        if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
        return await handleInquiry(request, env);
      }
      if (route === '/api/zakazka' && request.method === 'GET') return await publicOrder(url, env);
      if (route === '/api/recenze' && request.method === 'GET') return await publicReviews(env);
      if (route === '/api/recenze' && request.method === 'POST') return await submitReview(request, env);
      if (route === '/api/doruceni' && request.method === 'POST') return await submitShipping(request, env);
      if (route === '/api/faktura' && request.method === 'GET') return await publicInvoice(url, env);
      if (route === '/api/chat' && request.method === 'POST') return await handleChat(request, env, chatDeps);
      if (route.startsWith('/api/admin/')) {
        if (!(await isAdmin(request, env))) return json({ ok: false, error: 'auth' }, 401);
        if (route === '/api/admin/zakazky' && request.method === 'GET') return await adminList(env);
        if (route === '/api/admin/zakazka' && request.method === 'POST') return await adminUpdate(request, env);
        if (route === '/api/admin/recenze' && request.method === 'POST') return await adminReview(request, env);
        if (route === '/api/admin/smazat' && request.method === 'POST') return await adminDelete(request, env);
        if (route === '/api/admin/pozvanka' && request.method === 'POST') return await adminInvite(request, env);
        if (route === '/api/admin/faktura' && request.method === 'POST') return await adminInvoice(request, env);
        if (route === '/api/admin/faktury' && request.method === 'GET') return await adminInvoices(env, url.searchParams.get('full') === '1');
        if (route === '/api/admin/faktura-smazat' && request.method === 'POST') return await adminInvoiceDelete(request, env);
        if (route === '/api/admin/dobropis' && request.method === 'POST') return await adminCredit(request, env);
      }
      return json({ ok: false, error: 'not_found' }, 404);
    } catch (err) {
      console.error('api selhalo', route, err && err.stack || err);
      return json({ ok: false, error: 'server' }, route === '/api/poptavka' ? 502 : 500);
    }
  }
};

// Heslo správy: v konfiguraci je jen jeho otisk SHA-256 (ADMIN_KEY_SHA256 ve wrangler.jsonc),
// případně celé heslo jako tajná proměnná ADMIN_KEY v Cloudflare. Samotné heslo v repozitáři není.
async function isAdmin(request, env) {
  const got = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (got.length < 12) return false;
  const same = (a, b) => {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  };
  if (env.ADMIN_KEY && env.ADMIN_KEY.length >= 12 && same(got, env.ADMIN_KEY)) return true;
  if (!env.ADMIN_KEY_SHA256) return false;
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(got));
  const hex = [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
  return same(hex, env.ADMIN_KEY_SHA256.toLowerCase());
}

// Náhodné číslo zakázky: 10 znaků bez snadno zaměnitelných písmen
function newId() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(10));
  return [...b].map(x => abc[x % abc.length]).join('');
}
const validId = id => /^[a-z2-9]{10}$/.test(id || '');
// Číselná řada „rok + pořadí“: 2601, 2602, … 2699, 26100 – každý rok od 01. Počítadlo v KV counter:<řada>:<rok>.
async function nextNumber(env, series, date = new Date()) {
  const yy = String(date.getFullYear()).slice(2);
  const key = `counter:${series}:${date.getFullYear()}`;
  const n = (parseInt(await env.ZAKAZKY.get(key), 10) || 0) + 1;
  await env.ZAKAZKY.put(key, String(n));
  return yy + String(n).padStart(2, '0');
}
const firstName = n => (n || '').trim().split(/\s+/)[0] || '';

async function saveOrder(env, o) {
  await env.ZAKAZKY.put('z:' + o.id, JSON.stringify(o), {
    expirationTtl: TTL,
    metadata: { created: o.created, status: o.status, name: o.name, price: o.price || '' }
  });
}
async function loadOrder(env, id) {
  if (!validId(id)) return null;
  const raw = await env.ZAKAZKY.get('z:' + id);
  return raw ? JSON.parse(raw) : null;
}

// Veřejný stav zakázky: jen to, co může vidět kdokoli s odkazem (bez kontaktů)
async function publicOrder(url, env) {
  if (!env.ZAKAZKY) return json({ ok: false, error: 'off' }, 503);
  const o = await loadOrder(env, url.searchParams.get('id'));
  if (!o) return json({ ok: false, error: 'not_found' }, 404);
  const review = await env.ZAKAZKY.get('r:' + o.id, 'json');
  return json({
    ok: true, id: o.id, no: o.no || '', created: o.created, name: firstName(o.name), status: o.status,
    statusLabel: STATUSES[o.status], history: o.history, items: o.items, deadline: o.deadline || '', price: o.price || '', note: o.publicNote || '',
    paid: !!o.paid, payment: payment(o, env),
    lines: o.lines || null, shipPrice: o.shipPrice || 0, shipLabel: shipLabel(o), total: orderTotal(o), invoice: o.invoice ? { number: o.invoice.number } : null, billing: o.billing || null,
    shipping: o.shipping || null, canShip: canPay(o), tracking: trackingOf(o),
    credits: (o.credits || []).map(c => ({ number: c.number, ref: c.ref, total: c.total })),
    canReview: REVIEW_OK.includes(o.status) && !review, review: review ? { stars: review.stars, approved: review.approved } : null
  });
}

// ── Platba převodem (QR Platba, formát SPAYD) ──
// Číslo účtu je proměnná BANK_ACCOUNT ve wrangler.jsonc. Variabilní symbol = datum a čas přijetí zakázky (RRMMDDHHmm).
function czIban(acc) {
  const m = (acc || '').replace(/\s/g, '').match(/^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/);
  if (!m) return null;
  const bban = m[3] + (m[1] || '').padStart(6, '0') + m[2].padStart(10, '0');
  const mod = (bban + '123500').split('').reduce((r, d) => (r * 10 + +d) % 97, 0); // „CZ00“ → 1235 00
  return 'CZ' + String(98 - mod).padStart(2, '0') + bban;
}
const orderVs = o => o.no || o.created.slice(2, 16).replace(/\D/g, '').slice(0, 10);
// „350 Kč“, „1 200 Kč“, „350,50“ → číslo; rozsah nebo text bez čísla → null
function parseAmount(price) {
  const nums = String(price || '').replace(/(\d)[\s ](?=\d{3}\b)/g, '$1').match(/\d+(?:[.,]\d{1,2})?/g);
  if (!nums || nums.length !== 1) return null;
  const v = parseFloat(nums[0].replace(',', '.'));
  return v > 0 && v < 1000000 ? v : null;
}
// Celkem k úhradě: položky (nebo jedna cena) + doprava; null = cenu nejde určit (rozsah, text)
const round2 = n => Math.round(n * 100) / 100;
const czk = n => n.toLocaleString('cs-CZ', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }) + ' Kč';
function orderBase(o) {
  if (o.lines && o.lines.length) return round2(o.lines.reduce((s, l) => s + l.qty * l.unit, 0));
  return parseAmount(o.price);
}
function orderTotal(o) {
  const base = orderBase(o);
  return base == null ? null : round2(base + (o.shipPrice || 0));
}
const shipLabel = o => ({ zasilkovna: 'Doprava – Zásilkovna', adresa: 'Doprava na adresu' }[(o.shipping || {}).method] || 'Doprava');

// ── Číslo zásilky a odkaz na sledování u dopravce ──
const CARRIERS = {
  zasilkovna: ['Zásilkovna', n => `https://tracking.packeta.com/cs/?id=${n}`],
  posta: ['Česká pošta', n => `https://www.postaonline.cz/trackandtrace/-/zasilka/cislo?parcelNumbers=${n}`],
  ppl: ['PPL', n => `https://www.ppl.cz/vyhledat-zasilku?shipmentId=${n}`],
  dpd: ['DPD', n => `https://tracking.dpd.de/status/cs_CZ/parcel/${n}`],
  gls: ['GLS', n => `https://gls-group.com/CZ/cs/sledovani-zasilek?match=${n}`],
  jiny: ['Dopravce', null]
};
function trackingOf(o) {
  const t = o.tracking;
  if (!t || !t.number) return null;
  const c = CARRIERS[t.carrier] || CARRIERS.jiny;
  return { number: t.number, carrier: c[0], url: c[1] ? c[1](encodeURIComponent(t.number)) : '' };
}

function payment(o, env) {
  const iban = czIban(env.BANK_ACCOUNT);
  if (!iban || o.paid || !canPay(o)) return null;
  const amount = orderTotal(o);
  if (!amount) return null;
  const vs = orderVs(o), msg = 'SULC3D ZAKAZKA ' + (o.no || o.id.toUpperCase());
  return {
    account: env.BANK_ACCOUNT, iban, amount: amount.toFixed(2), vs, msg,
    spayd: `SPD*1.0*ACC:${iban}*AM:${amount.toFixed(2)}*CC:CZK*X-VS:${vs}*MSG:${msg}`
  };
}

// ── Doručení: zákazník vyplní na stránce zakázky, kam zakázku poslat ──
const SHIP_OK = ['naceneno', 'vyroba', 'hotovo'];
// platit a vyplnit doručení jde od nacenění – nebo jakmile má zakázka cenu, i když zůstala ve stavu Přijato
const canPay = o => SHIP_OK.includes(o.status) || (o.status === 'prijato' && (!!str(o.price) || !!(o.lines && o.lines.length)));
const SHIP_METHODS = { zasilkovna: 'Zásilkovna – výdejní místo', adresa: 'Doručení na adresu', osobne: 'Osobní odběr' };
const COUNTRIES = { CZ: 'Česko', SK: 'Slovensko' };
async function submitShipping(request, env) {
  if (!env.ZAKAZKY) return json({ ok: false, error: 'off' }, 503);
  const d = await request.json().catch(() => ({}));
  const o = await loadOrder(env, d.id);
  if (!o) return json({ ok: false, error: 'not_found' }, 404);
  if (!canPay(o)) return json({ ok: false, error: 'closed' }, 409);
  const method = SHIP_METHODS[d.method] ? d.method : null;
  const t = (k, n = 120) => str(d[k]).slice(0, n);
  const sh = { method, country: COUNTRIES[d.country] ? d.country : 'CZ', name: t('name', 80), phone: t('phone', 30), note: t('note', 300), at: new Date().toISOString() };
  const phoneOk = /^\+?[\d\s]{9,16}$/.test(sh.phone);
  if (!method) return json({ ok: false, error: 'method' }, 400);
  if (method === 'zasilkovna') {
    sh.point = t('point', 200);
    if (!sh.point || !phoneOk) return json({ ok: false, error: 'invalid' }, 400);
  } else if (method === 'adresa') {
    Object.assign(sh, { street: t('street'), city: t('city', 80), zip: t('zip', 10) });
    if (!sh.name || !sh.street || !sh.city || !/^\d{3}\s?\d{2}$/.test(sh.zip) || !phoneOk) return json({ ok: false, error: 'invalid' }, 400);
  }
  o.shipping = sh;
  // nepovinné fakturační údaje firmy
  if (d.company && str(d.company.name)) {
    const c = d.company, ct = (k, n = 120) => str(c[k]).slice(0, n);
    const ico = ct('ico', 12).replace(/\s/g, '');
    if (!/^\d{6,8}$/.test(ico)) return json({ ok: false, error: 'ico' }, 400);
    o.billing = { name: ct('name', 120), ico, dic: ct('dic', 14).replace(/\s/g, '').toUpperCase(), street: ct('street'), city: ct('city', 80), zip: ct('zip', 10), country: COUNTRIES[c.country] ? c.country : sh.country };
  } else if (d.company === null) {
    delete o.billing;
  }
  await saveOrder(env, o);
  // dát vědět, že zákazník vyplnil doručení
  const lines = [['Zakázka', `${o.no ? 'č. ' + o.no + ' – ' : ''}${o.name}`], ['Způsob', SHIP_METHODS[method]]];
  if (method === 'zasilkovna') lines.push(['Výdejní místo', `${sh.point} (${COUNTRIES[sh.country]})`], ['Telefon', sh.phone]);
  if (method === 'adresa') lines.push(['Adresa', `${sh.name}\n${sh.street}\n${sh.zip} ${sh.city}\n${COUNTRIES[sh.country]}`], ['Telefon', sh.phone]);
  if (sh.note) lines.push(['Poznámka', sh.note]);
  lines.push(['Správa', `${SITE}/sprava#${o.id}`]);
  await env.MAIL.send(new EmailMessage(FROM, TO, await buildMime({ subject: `Doručení vyplněno – ${o.name}`, replyTo: o.email || FROM, rows: lines, files: [] }))).catch(() => {});
  return json({ ok: true, shipping: sh });
}

// Výchozí text položky: „3D tisk na zakázku – redukce, kroužek (zakázka č. 2601)“ podle názvů souborů z konfigurátorů
const PRODUCTS = [
  [/^popisky-rozvadec/, 'popisky do rozvaděče'], [/^krabicka/, 'krabička'], [/^redukce/, 'redukce'], [/^cedulka/, 'cedulka'],
  [/^klicenka/, 'klíčenka'], [/^organizer/, 'organizér'], [/^krouzek/, 'kroužek'], [/^zaslepka-jekl/, 'záslepka do jeklu'],
  [/^krytka-jekl/, 'krytka na jekl'], [/^zaslepka/, 'záslepka'], [/^krytka/, 'krytka'], [/^vykrajovatko/, 'vykrajovátko'],
  [/^gridfinity/, 'Gridfinity krabička'], [/^ozubene-kolo/, 'ozubené kolo'], [/^hreben/, 'ozubený hřeben']
];
function invoiceAuto(o) {
  const names = [];
  for (const f of o.items || []) {
    const base = String(f).toLowerCase();
    const hit = PRODUCTS.find(([re]) => re.test(base));
    const n = hit ? hit[1] : /\.(jpe?g|png|webp|heic|heif|pdf)$/.test(base) ? 'díl podle náčrtu' : 'díl podle 3D modelu';
    if (!names.includes(n)) names.push(n);
  }
  const what = names.length ? ' – ' + names.join(', ') : '';
  return `3D tisk na zakázku${what} (zakázka č. ${o.no || o.id})`.slice(0, 200);
}

// ── E-maily zákazníkům (Resend) ──
// Cloudflare Email Routing umí posílat jen na ověřené adresy, proto zákazníkům přes Resend (resend.com).
// Bez tajné proměnné RESEND_API_KEY se nic neposílá. Odesílatel musí být na doméně ověřené v Resend.
const MAIL_FROM = 'sulc3d.cz <zakazky@sulc3d.cz>';
function customerMail(o, type, env, x = {}) {
  const link = `${SITE}/zakazka?id=${o.id}`, no = o.no || o.id, hi = `Dobrý den${o.name ? ', ' + o.name.trim().split(/\s+/)[0] : ''},`;
  const total = orderTotal(o), tr = trackingOf(o);
  const trLine = tr ? `Číslo zásilky (${tr.carrier}): <strong>${tr.number}</strong>${tr.url ? ` – <a href="${tr.url}">sledovat zásilku</a>` : ''}` : '';
  const T = {
    zasilka: [`Zakázka č. ${no} je odeslaná – číslo zásilky`, ['vaše zakázka je na cestě.', trLine].filter(Boolean), tr && tr.url ? 'Sledovat zásilku' : 'Stav zakázky', tr && tr.url],
    dobropis: [`Opravný doklad (dobropis) č. ${x.number} k faktuře č. ${x.ref}`, [`k faktuře č. ${x.ref} jsem vystavil opravný doklad (dobropis) na <strong>${x.total != null ? czk(x.total) : ''}</strong>.`, x.reason ? 'Důvod: ' + x.reason : '', 'Doklad si můžete stáhnout jako PDF:'].filter(Boolean), 'Otevřít dobropis', `${SITE}/faktura?id=${o.id}&d=${x.number}`],
    prijato: [`Poptávka č. ${no} přijata – sulc3d.cz`, ['děkuji za poptávku. Do 24 hodin se ozvu s cenou.', 'Stav zakázky můžete sledovat na této stránce:'], 'Stav zakázky'],
    naceneno: [`Zakázka č. ${no} je naceněná${total ? ' – ' + czk(total) : ''}`, [`vaše zakázka je naceněná${total ? ' na <strong>' + czk(total) + '</strong>' : ''}.`, 'Na stránce zakázky najdete QR kód k platbě a vyberete, kam ji poslat (Zásilkovna, adresa nebo osobní odběr).'], 'Zaplatit a vybrat doručení'],
    vyroba: [`Zakázka č. ${no} se tiskne`, ['vaše zakázka je ve výrobě – právě se tiskne.'], 'Stav zakázky'],
    hotovo: [`Zakázka č. ${no} je hotová`, ['vaše zakázka je hotová a připravená k odeslání nebo předání.'], 'Stav zakázky'],
    predano: [`Zakázka č. ${no} je ${(o.shipping || {}).method === 'osobne' ? 'předaná' : 'předaná přepravci'}`, [`vaše zakázka je ${(o.shipping || {}).method === 'osobne' ? 'předaná' : 'předaná přepravci a je na cestě k vám'}. Děkuji, že jste si vybrali sulc3d.cz!`, trLine, (o.shipping || {}).method === 'osobne' ? 'Budu moc rád za krátké hodnocení – na stránce zakázky to zabere minutku:' : 'Až zásilku převezmete, budu moc rád za krátké hodnocení – na stránce zakázky to zabere minutku:'].filter(Boolean), 'Napsat hodnocení'],
    faktura: [`Faktura č. ${o.invoice && o.invoice.number} – zakázka č. ${no}`, ['děkuji za platbu. Fakturu si můžete stáhnout jako PDF:'], 'Otevřít fakturu']
  }[type];
  if (!T) return null;
  const url = T[3] || (type === 'faktura' ? `${SITE}/faktura?id=${o.id}` : link);
  const html = `<!doctype html><meta charset="utf-8"><div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#1b2030;max-width:560px">
<p>${hi}</p>${T[1].map(p => `<p>${p}</p>`).join('')}
<p><a href="${url}" style="display:inline-block;background:#4f7bef;color:#fff;text-decoration:none;padding:10px 20px;border-radius:24px;font-weight:bold">${T[2]}</a></p>
<p style="color:#667;font-size:13px">Odkaz: <a href="${url}">${url}</a></p>
<p>Tomáš Šulc<br>sulc3d.cz – 3D tisk na zakázku<br>733 524 062 · samot.sulc@seznam.cz</p></div>`;
  const text = [hi, '', ...T[1].map(p => p.replace(/<a href="([^"]+)">([^<]+)<\/a>/g, '$2: $1').replace(/<[^>]+>/g, '')), '', url, '', 'Tomáš Šulc – sulc3d.cz, 733 524 062'].join('\n');
  return { subject: T[0], html, text };
}
async function sendCustomer(env, o, type, x) {
  if (!env.RESEND_API_KEY || !o.email) return false;
  const m = customerMail(o, type, env, x);
  if (!m) return false;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ from: MAIL_FROM, to: [o.email], reply_to: TO, subject: m.subject, html: m.html, text: m.text })
    });
    if (!r.ok) { console.error('resend', r.status, await r.text()); return false; }
    (o.mails = o.mails || []).push({ type, at: new Date().toISOString() });
    return true;
  } catch (err) { console.error('resend selhal', err); return false; }
}

// ── Faktury (neplátce DPH) ──
// Číslo RRnn (2601, 2602…), řada po rocích (počítadlo v KV „counter:faktura:RRRR“). Faktura je snímek údajů v klíči
// f:<číslo> BEZ expirace – daňový doklad se musí uchovávat, i když zakázka po 12 měsících zmizí.
function seller(env) {
  return {
    name: env.SELLER_NAME || 'Tomáš Šulc', ico: env.SELLER_ICO || '', address: env.SELLER_ADDRESS || '',
    note: env.SELLER_NOTE || 'Nejsem plátce DPH.', email: TO, phone: env.SELLER_PHONE || '', web: 'sulc3d.cz',
    account: env.BANK_ACCOUNT || '', iban: czIban(env.BANK_ACCOUNT) || ''
  };
}
function buyerOf(o) {
  const c = { CZ: 'Česko', SK: 'Slovensko' };
  if (o.billing) {
    const b = o.billing;
    return { name: b.name, ico: b.ico, dic: b.dic, lines: [b.street, [b.zip, b.city].filter(Boolean).join(' '), c[b.country] || ''].filter(Boolean), email: o.email || '' };
  }
  const s = o.shipping || {};
  const lines = s.method === 'adresa' ? [s.street, [s.zip, s.city].filter(Boolean).join(' '), c[s.country] || ''].filter(Boolean) : [];
  return { name: (s.method === 'adresa' && s.name) || o.name, ico: '', dic: '', lines, email: o.email || '' };
}
async function issueInvoice(env, o, keepNumber) {
  const amount = orderTotal(o);
  if (!amount) return 'price';                       // rozsah nebo text – nejde vystavit
  const paidAt = o.paidAt || new Date().toISOString();
  if (!o.no) o.no = await nextNumber(env, 'zakazka'); // starší zakázka bez čísla dostane číslo s první fakturou
  const number = keepNumber || await nextNumber(env, 'faktura', new Date(paidAt));
  const day = paidAt.slice(0, 10);
  const inv = {
    number, orderId: o.id, orderNo: o.no || '', issued: day, taxDate: day, paidAt: day, vs: orderVs(o),
    seller: seller(env), buyer: buyerOf(o),
    items: [
      ...(o.lines && o.lines.length
        ? o.lines.map(l => ({ text: l.text, qty: l.qty, unit: l.unit, total: round2(l.qty * l.unit) }))
        : [{ text: o.invoiceText || invoiceAuto(o), qty: 1, unit: round2(amount - (o.shipPrice || 0)), total: round2(amount - (o.shipPrice || 0)) }]),
      ...(o.shipPrice ? [{ text: shipLabel(o), qty: 1, unit: o.shipPrice, total: o.shipPrice }] : [])
    ],
    total: amount, currency: 'CZK', paid: true, created: new Date().toISOString()
  };
  // aktualizace faktury nesmí zapomenout vystavené dobropisy
  const old = keepNumber && await env.ZAKAZKY.get('f:' + number, 'json');
  if (old && old.credits) inv.credits = old.credits;
  await putInvoice(env, inv);
  o.invoice = { number, issued: day };
  return null;
}
// Faktura pro zákazníka: přes číslo zakázky (bez kontaktů navíc oproti faktuře samotné)
async function publicInvoice(url, env) {
  const o = await loadOrder(env, url.searchParams.get('id'));
  // ?d=číslo → dobropis k zakázce, jinak aktuální faktura
  const d = url.searchParams.get('d');
  const number = d ? ((o && o.credits || []).find(c => c.number === d) || {}).number : o && o.invoice && o.invoice.number;
  if (!number) return json({ ok: false, error: 'not_found' }, 404);
  const inv = await env.ZAKAZKY.get('f:' + number, 'json');
  return inv ? json({ ok: true, invoice: inv }) : json({ ok: false, error: 'not_found' }, 404);
}
// Uložení dokladu i se souhrnem do metadat (seznam ve správě se načítá jen z metadat)
async function putInvoice(env, inv) {
  const credited = round2((inv.credits || []).reduce((s, c) => s + c.total, 0));
  await env.ZAKAZKY.put('f:' + inv.number, JSON.stringify(inv), {
    metadata: { orderId: inv.orderId, total: inv.total, issued: inv.issued, buyer: inv.buyer.name, type: inv.type || 'faktura', ref: inv.ref || '', credited }
  });
}
// Dobropis (opravný daňový doklad) k faktuře: celý nebo částečný. Číslo je ze stejné řady jako faktury.
// Celý dobropis = zakázka se vrátí na nezaplacenou (peníze vráceny); po novém zaplacení vznikne nová faktura.
async function adminCredit(request, env) {
  const d = await request.json().catch(() => ({}));
  const inv = await env.ZAKAZKY.get('f:' + String(d.number || '').replace(/\D/g, ''), 'json');
  if (!inv) return json({ ok: false, error: 'not_found' }, 404);
  if (inv.type === 'dobropis') return json({ ok: false, error: 'is_credit' }, 400);
  const credited = round2((inv.credits || []).reduce((s, c) => s + c.total, 0));
  const left = round2(inv.total - credited);
  if (left <= 0) return json({ ok: false, error: 'done' }, 409);
  const amount = d.amount == null || d.amount === '' ? left : round2(+String(d.amount).replace(/\s/g, '').replace(',', '.'));
  if (!(amount > 0 && amount <= left)) return json({ ok: false, error: 'amount', left }, 400);
  const reason = str(d.reason).slice(0, 200);
  const whole = credited === 0 && amount === inv.total;   // storno celé faktury = všechny položky se záporným znaménkem
  const day = new Date().toISOString().slice(0, 10);
  const number = await nextNumber(env, 'faktura');
  const cn = {
    type: 'dobropis', number, ref: inv.number, refIssued: inv.issued, orderId: inv.orderId, orderNo: inv.orderNo, issued: day, taxDate: day,
    vs: inv.vs, seller: seller(env), buyer: inv.buyer, reason,
    items: whole ? inv.items.map(i => ({ ...i, unit: -i.unit, total: -i.total }))
      : [{ text: `Oprava faktury č. ${inv.number}${reason ? ' – ' + reason : ''}`, qty: 1, unit: -amount, total: -amount }],
    total: -amount, currency: 'CZK', paid: false, created: new Date().toISOString()
  };
  await putInvoice(env, cn);
  inv.credits = [...(inv.credits || []), { number, total: amount, issued: day }];
  await putInvoice(env, inv);
  let sent = false;
  const o = await loadOrder(env, inv.orderId);
  if (o) {
    (o.credits = o.credits || []).push({ number, ref: inv.number, total: amount, issued: day });
    // vše vráceno → zakázka zpět na nezaplacenou, původní faktura zůstává v archivu
    if (round2(credited + amount) === inv.total && o.invoice && o.invoice.number === inv.number) {
      o.cancelledInvoices = [...(o.cancelledInvoices || []), inv.number];
      delete o.invoice; o.paid = false; delete o.paidAt;
    }
    if (d.notify) sent = await sendCustomer(env, o, 'dobropis', { number, ref: inv.number, total: amount, reason });
    await saveOrder(env, o);
  }
  return json({ ok: true, number, sent });
}
// Správa: znovu vystavit (aktualizovat údaje odběratele a text, číslo a datum zůstanou), nebo načíst podle čísla
async function adminInvoice(request, env) {
  const d = await request.json().catch(() => ({}));
  if (d.number) {
    const inv = await env.ZAKAZKY.get('f:' + String(d.number).replace(/\D/g, ''), 'json');
    return inv ? json({ ok: true, invoice: inv }) : json({ ok: false, error: 'not_found' }, 404);
  }
  const o = await loadOrder(env, d.id);
  if (!o) return json({ ok: false, error: 'not_found' }, 404);
  if (!o.paid) return json({ ok: false, error: 'not_paid' }, 409);
  const err = await issueInvoice(env, o, o.invoice && o.invoice.number);
  if (err) return json({ ok: false, error: err }, 400);
  await saveOrder(env, o);
  return json({ ok: true, order: o });
}
// Smazat jde jen POSLEDNÍ fakturu v roce (oprava omylu) – řada tak nikdy nemá díru; počítadlo se vrátí o 1
async function adminInvoiceDelete(request, env) {
  const d = await request.json().catch(() => ({}));
  const number = String(d.number || '').replace(/\D/g, '');
  const inv = number && await env.ZAKAZKY.get('f:' + number, 'json');
  if (!inv) return json({ ok: false, error: 'not_found' }, 404);
  const year = new Date(inv.paidAt || inv.issued).getFullYear();
  const key = `counter:faktura:${year}`;
  const n = parseInt(await env.ZAKAZKY.get(key), 10) || 0;
  if (number !== String(year).slice(2) + String(n).padStart(2, '0')) return json({ ok: false, error: 'not_last' }, 409);
  if (inv.credits && inv.credits.length) return json({ ok: false, error: 'has_credit' }, 409);
  await env.ZAKAZKY.delete('f:' + number);
  await env.ZAKAZKY.put(key, String(n - 1));
  const o = await loadOrder(env, inv.orderId);
  if (inv.type === 'dobropis') {
    // smazaný dobropis: odebrat ho z původní faktury a ze zakázky; stornovaná faktura znovu platí
    const orig = await env.ZAKAZKY.get('f:' + inv.ref, 'json');
    if (orig) { orig.credits = (orig.credits || []).filter(c => c.number !== number); await putInvoice(env, orig); }
    if (o) {
      o.credits = (o.credits || []).filter(c => c.number !== number);
      if ((o.cancelledInvoices || []).includes(inv.ref) && !o.invoice && orig) {
        o.cancelledInvoices = o.cancelledInvoices.filter(x => x !== inv.ref);
        o.invoice = { number: inv.ref, issued: orig.issued }; o.paid = true; o.paidAt = orig.paidAt;
      }
      await saveOrder(env, o);
    }
    return json({ ok: true });
  }
  if (o && o.invoice && o.invoice.number === number) { delete o.invoice; o.paid = false; await saveOrder(env, o); }
  return json({ ok: true });
}

async function adminInvoices(env, full) {
  if (full) {
    const all = [];
    let c;
    do {
      const page = await env.ZAKAZKY.list({ prefix: 'f:', cursor: c });
      for (const k of page.keys) { const v = await env.ZAKAZKY.get(k.name, 'json'); if (v) all.push(v); }
      c = page.list_complete ? null : page.cursor;
    } while (c);
    all.sort((a, b) => a.number.localeCompare(b.number));
    return json({ ok: true, invoices: all });
  }
  const list = [];
  let cursor;
  do {
    const page = await env.ZAKAZKY.list({ prefix: 'f:', cursor });
    page.keys.forEach(k => list.push({ number: k.name.slice(2), ...(k.metadata || {}) }));
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  list.sort((a, b) => b.number.localeCompare(a.number));
  return json({ ok: true, invoices: list });
}

async function publicReviews(env) {
  if (!env.ZAKAZKY) return json({ ok: true, reviews: [] });
  const raw = await env.ZAKAZKY.get('reviews:approved');
  return json({ ok: true, reviews: raw ? JSON.parse(raw) : [] }, 200, { 'cache-control': 'public, max-age=300' });
}

async function submitReview(request, env) {
  if (!env.ZAKAZKY) return json({ ok: false, error: 'off' }, 503);
  const d = await request.json().catch(() => ({}));
  const o = await loadOrder(env, d.id);
  if (!o) return json({ ok: false, error: 'not_found' }, 404);
  if (!REVIEW_OK.includes(o.status)) return json({ ok: false, error: 'not_yet' }, 409);
  if (await env.ZAKAZKY.get('r:' + o.id)) return json({ ok: false, error: 'exists' }, 409);
  const stars = Math.round(+d.stars), text = str(d.text).slice(0, 800), name = str(d.name).slice(0, 40) || firstName(o.name);
  if (!(stars >= 1 && stars <= 5) || text.length < 5) return json({ ok: false, error: 'invalid' }, 400);
  const r = { id: o.id, stars, text, name, created: new Date().toISOString(), approved: false };
  await env.ZAKAZKY.put('r:' + o.id, JSON.stringify(r), { expirationTtl: TTL * 3, metadata: { approved: false } });
  // dát vědět e-mailem, ať recenzi schválíš
  await env.MAIL.send(new EmailMessage(FROM, TO, await buildMime({
    subject: `Nová recenze (${stars}★) – čeká na schválení`, replyTo: FROM,
    rows: [['Hodnocení', '★'.repeat(stars) + '☆'.repeat(5 - stars)], ['Jméno', name], ['Text', text], ['Schválit', `${SITE}/sprava`]], files: []
  }))).catch(() => {});
  return json({ ok: true });
}

async function adminList(env) {
  if (!env.ZAKAZKY) return json({ ok: false, error: 'off' }, 503);
  const orders = [], reviews = [];
  let cursor;
  do {
    const page = await env.ZAKAZKY.list({ prefix: 'z:', cursor });
    for (const k of page.keys) {
      const raw = await env.ZAKAZKY.get(k.name);
      if (raw) orders.push(JSON.parse(raw));
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  cursor = undefined;
  do {
    const page = await env.ZAKAZKY.list({ prefix: 'r:', cursor });
    for (const k of page.keys) {
      const raw = await env.ZAKAZKY.get(k.name);
      if (raw) reviews.push(JSON.parse(raw));
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  orders.sort((a, b) => b.created.localeCompare(a.created));
  orders.forEach(o => { o.invoiceAuto = invoiceAuto(o); }); // náhled výchozího textu položky pro správu
  return json({ ok: true, orders, reviews, statuses: STATUSES });
}

async function adminUpdate(request, env) {
  const d = await request.json().catch(() => ({}));
  const o = await loadOrder(env, d.id);
  if (!o) return json({ ok: false, error: 'not_found' }, 404);
  const before = { status: o.status, invoice: !!o.invoice };
  if (d.status && STATUSES[d.status] && d.status !== o.status) {
    o.status = d.status;
    o.history.push({ status: d.status, at: new Date().toISOString() });
  }
  if (!o.no) o.no = await nextNumber(env, 'zakazka'); // starší zakázka bez čísla ho dostane při první úpravě (VS = číslo)
  if (typeof d.price === 'string') o.price = d.price.slice(0, 60);
  // položky (text, počet, cena za kus); prázdný seznam = zpět na jednu cenu
  if (Array.isArray(d.lines)) {
    const lines = d.lines.map(l => ({ text: str(l.text).slice(0, 160), qty: Math.max(1, Math.round(+l.qty) || 1), unit: round2(Math.max(0, +String(l.unit).replace(',', '.') || 0)) }))
      .filter(l => l.text).slice(0, 30);
    if (lines.length) { o.lines = lines; o.price = czk(orderBase(o)); } else delete o.lines;
  }
  if (d.shipPrice !== undefined) {
    const v = round2(Math.max(0, +String(d.shipPrice).replace(',', '.') || 0));
    if (v) o.shipPrice = v; else delete o.shipPrice;
  }
  // vyplněná cena u přijaté zakázky = naceněno
  if (o.status === 'prijato' && (str(o.price) || (o.lines && o.lines.length))) {
    o.status = 'naceneno';
    o.history.push({ status: 'naceneno', at: new Date().toISOString() });
  }
  // kontakt zákazníka (oprava překlepu, doplnění u pozvánky)
  if (typeof d.name === 'string' && str(d.name)) o.name = str(d.name).slice(0, 80);
  if (typeof d.email === 'string') { const e = str(d.email); if (!e || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) o.email = e.slice(0, 120); }
  if (typeof d.phone === 'string') o.phone = str(d.phone).slice(0, 30);
  if (typeof d.note === 'string') o.note = d.note.slice(0, 2000);           // jen pro tebe
  if (typeof d.publicNote === 'string') o.publicNote = d.publicNote.slice(0, 400); // uvidí zákazník
  if (typeof d.invoiceText === 'string') o.invoiceText = d.invoiceText.slice(0, 200);
  // číslo zásilky: první zadání u rozpracované zakázky ji rovnou posune na „Předáno“
  let trackingNew = false;
  if (typeof d.trackingNumber === 'string') {
    const n = str(d.trackingNumber).replace(/\s/g, '').toUpperCase().slice(0, 40);
    const carrier = CARRIERS[d.trackingCarrier] ? d.trackingCarrier : ((o.shipping || {}).method === 'zasilkovna' ? 'zasilkovna' : 'posta');
    if (!n) delete o.tracking;
    else if (!o.tracking || o.tracking.number !== n || o.tracking.carrier !== carrier) {
      trackingNew = !o.tracking || o.tracking.number !== n;
      o.tracking = { number: n, carrier, at: new Date().toISOString() };
      if (trackingNew && ['naceneno', 'vyroba', 'hotovo'].includes(o.status)) {
        o.status = 'predano';
        o.history.push({ status: 'predano', at: new Date().toISOString() });
      }
    }
  }
  if (typeof d.paid === 'boolean') {
    if (d.paid && !o.paid) o.paidAt = new Date().toISOString();
    o.paid = d.paid;
  }
  // po zaplacení vystavit fakturu (jednou; číslo zůstává i při odškrtnutí)
  let invoiceError = null;
  if (o.paid && !o.invoice) invoiceError = await issueInvoice(env, o);
  // e-mail zákazníkovi (pokud ve správě nebylo odškrtnuto „Poslat e-mail“)
  const sent = [];
  if (d.notify !== false) {
    if (o.status !== before.status && ['naceneno', 'vyroba', 'hotovo', 'predano'].includes(o.status) && await sendCustomer(env, o, o.status)) sent.push(o.status);
    if (o.invoice && !before.invoice && await sendCustomer(env, o, 'faktura')) sent.push('faktura');
    // nové číslo zásilky u už předané zakázky (e-mail „předáno“ ho obsahuje sám)
    if (trackingNew && !sent.includes('predano') && await sendCustomer(env, o, 'zasilka')) sent.push('zasilka');
  }
  await saveOrder(env, o);
  return json({ ok: true, order: o, invoiceError, sent, mailOn: !!env.RESEND_API_KEY });
}

// Schválení / zamítnutí recenze; schválené se skládají do jednoho klíče pro rychlé čtení na webu
async function adminReview(request, env) {
  const d = await request.json().catch(() => ({}));
  if (!validId(d.id)) return json({ ok: false, error: 'invalid' }, 400);
  const r = await env.ZAKAZKY.get('r:' + d.id, 'json');
  if (!r) return json({ ok: false, error: 'not_found' }, 404);
  const list = JSON.parse(await env.ZAKAZKY.get('reviews:approved') || '[]').filter(x => x.id !== r.id);
  if (d.action === 'approve') {
    r.approved = true;
    list.unshift({ id: r.id, stars: r.stars, text: r.text, name: r.name, created: r.created });
    await env.ZAKAZKY.put('r:' + r.id, JSON.stringify(r), { metadata: { approved: true } });
  } else {
    await env.ZAKAZKY.delete('r:' + r.id);
  }
  await env.ZAKAZKY.put('reviews:approved', JSON.stringify(list.slice(0, 50)));
  return json({ ok: true });
}

// Pozvánka k hodnocení pro dřívějšího zákazníka: založí rovnou předanou zakázku, na jejíž stránce jde napsat recenzi
async function adminInvite(request, env) {
  const d = await request.json().catch(() => ({}));
  const name = str(d.name).slice(0, 80);
  if (!name) return json({ ok: false, error: 'invalid' }, 400);
  const now = new Date().toISOString(), id = newId(), no = await nextNumber(env, 'zakazka');
  const o = {
    id, no, created: now, status: 'predano', history: [{ status: 'predano', at: now }], source: 'pozvanka',
    name, email: str(d.email).slice(0, 120), phone: '', service: 'Pozvánka k hodnocení', material: '', qty: '',
    message: str(d.what).slice(0, 2000), estimate: '', items: [], price: '', note: '', publicNote: str(d.what).slice(0, 400)
  };
  await saveOrder(env, o);
  return json({ ok: true, order: o });
}

async function adminDelete(request, env) {
  const d = await request.json().catch(() => ({}));
  if (!validId(d.id)) return json({ ok: false, error: 'invalid' }, 400);
  await env.ZAKAZKY.delete('z:' + d.id);
  return json({ ok: true });
}

// ── Pomocníci pro AI asistenta (chat-api.js) ──
async function findOrderByNo(env, no) {
  let cursor;
  do {
    const page = await env.ZAKAZKY.list({ prefix: 'z:', cursor });
    for (const k of page.keys) {
      const o = await env.ZAKAZKY.get(k.name, 'json');
      if (o && String(o.no) === String(no)) return o;
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return null;
}
async function notifyOwner(env, subject, replyTo, rows) {
  await env.MAIL.send(new EmailMessage(FROM, TO, await buildMime({ subject, replyTo: replyTo || FROM, rows, files: [] })));
}
const chatDeps = { json: (...a) => json(...a), loadOrder, findOrderByNo, notifyOwner, trackingOf, STATUSES, handleInquiry: (req, env) => handleInquiry(req, env) };

async function handleInquiry(request, env) {
  const form = await request.formData();
  // honeypot: robot vyplní skryté pole → tváříme se, že je vše v pořádku
  if (str(form.get('_honey'))) return json({ ok: true });

  const name = str(form.get('name')), email = str(form.get('email'));
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ ok: false, error: 'invalid' }, 400);

  const files = [];
  for (const [key, val] of form.entries()) {
    if (/^attachment\d+$/.test(key) && typeof val === 'object' && val && val.size > 0) files.push(val);
  }
  const total = files.reduce((s, f) => s + f.size, 0);
  if (files.length > MAX_FILES || total > MAX_BYTES) return json({ ok: false, error: 'too_large' }, 413);

  const rows = FIELDS.map(([k, label]) => [label, str(form.get(k))]).filter(([, v]) => v);
  if (files.length) rows.push(['Přílohy', files.map(f => `${f.name} (${kb(f.size)})`).join('\n')]);

  // zakázka pro sledování stavu a přehled ve správě (soubory jen jménem, data jdou e-mailem)
  let id = null, orderNo = null;
  if (env.ZAKAZKY) {
    try {
      id = newId();
      const now = new Date().toISOString();
      orderNo = await nextNumber(env, 'zakazka');
      const f = k => str(form.get(k));
      await saveOrder(env, {
        id, no: orderNo, created: now, status: 'prijato', history: [{ status: 'prijato', at: now }],
        name, email, phone: f('telefon'), service: f('sluzba'), material: f('material'), qty: f('pocet_kusu'), deadline: f('termin'),
        message: f('message').slice(0, 5000), estimate: f('odhad').slice(0, 5000),
        items: files.map(x => x.name), price: '', note: '', publicNote: ''
      });
      rows.unshift(['Číslo zakázky', orderNo]);
      rows.push(['Sledování zakázky', `${SITE}/zakazka?id=${id}`], ['Správa', `${SITE}/sprava#${id}`]);
    } catch (err) {
      console.error('uložení zakázky selhalo', err && err.stack || err);
      id = null; // poptávka se i tak odešle e-mailem
    }
  }

  // potvrzení zákazníkovi (jen s Resend a uloženou zakázkou)
  if (id) {
    const o = await loadOrder(env, id);
    if (o && await sendCustomer(env, o, 'prijato')) await saveOrder(env, o);
  }
  const subject = `${/^Expres/.test(str(form.get('termin'))) ? '⚡ EXPRES – ' : ''}Nová poptávka${orderNo ? ' č. ' + orderNo : ''} – 3D tisk – ${name}`;
  const raw = await buildMime({ subject, replyTo: email, rows, files });
  await env.MAIL.send(new EmailMessage(FROM, TO, raw));
  return json({ ok: true, id });
}

// ── MIME ──
async function buildMime({ subject, replyTo, rows, files }) {
  const boundary = 'b' + crypto.randomUUID().replace(/-/g, '');
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const html = '<!doctype html><meta charset="utf-8"><h2 style="font-family:sans-serif">Nová poptávka ze sulc3d.cz</h2>' +
    '<table cellpadding="6" style="border-collapse:collapse;font-family:sans-serif;font-size:14px">' +
    rows.map(([k, v]) => `<tr><th align="left" valign="top" style="border:1px solid #ccc;background:#f3f3f3;color:#222">${esc(k)}</th>` +
      `<td style="border:1px solid #ccc;white-space:pre-wrap">${esc(v)}</td></tr>`).join('') + '</table>';
  const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n\n');

  const parts = [
    `From: =?UTF-8?B?${b64str('sulc3d.cz poptávka')}?= <${FROM}>`,
    `To: <${TO}>`,
    `Reply-To: <${replyTo.replace(/[<>\r\n]/g, '')}>`,
    `Subject: =?UTF-8?B?${b64str(subject)}?=`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@sulc3d.cz>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    `Content-Type: multipart/alternative; boundary="${boundary}a"`,
    '',
    `--${boundary}a`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(b64str(text)),
    `--${boundary}a`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(b64str(html)),
    `--${boundary}a--`
  ];
  for (const f of files) {
    const fname = (f.name || 'soubor').replace(/[\r\n"\\]/g, '_');
    parts.push(
      `--${boundary}`,
      'Content-Type: application/octet-stream',
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="=?UTF-8?B?${b64str(fname)}?="; filename*=UTF-8''${encodeURIComponent(fname)}`,
      '',
      wrap(b64bytes(new Uint8Array(await f.arrayBuffer())))
    );
  }
  parts.push(`--${boundary}--`, '');
  return parts.join('\r\n');
}

const str = v => (typeof v === 'string' ? v.trim() : '');
const kb = n => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} kB` : `${(n / 1048576).toFixed(1).replace('.', ',')} MB`);
const b64str = s => b64bytes(new TextEncoder().encode(s));
function b64bytes(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const wrap = s => s.replace(/.{76}/g, '$&\r\n');
const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }
});
