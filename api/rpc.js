'use strict';
/* 55 PARTY — server qismi (Vercel Serverless Function + Upstash Redis).
   Bitta funksiya: POST /api/rpc  { a: 'amal', ... }
   Admin: login "akow", parol kodning ichida shifrlangan (hash) holda turadi — Vercel'da qo'shimcha sozlash shart emas.
   Parolni keyin almashtirmoqchi bo'lsangiz: Vercel > Settings > Environment Variables > ADMIN_PASSWORD (u kod ichidagi parolni bekor qiladi). */
const crypto = require('crypto');

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const ADMIN_USER = String(process.env.ADMIN_USER || 'akow').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';   // ixtiyoriy (bo'lsa, kod ichidagi parol o'rniga ishlatiladi)
const OWNER_SALT = 'bef3cbd6c6dc4816b983d7f54ab43c13';
const OWNER_HASH = 'd3f8b3502b20e1bfb13bdb88b1f460dccb1c7cc3562900c0a89d9c78d5c75f6c';
const pbk = (pw, saltHex) => crypto.pbkdf2Sync(String(pw), Buffer.from(saltHex, 'hex'), 150000, 32, 'sha256').toString('hex');
const TOKEN_TTL = 12 * 3600 * 1000;
const RLM = process.env.TEST_MODE ? 1000 : 1;
const P = 'p55:';

const secret = () => process.env.AUTH_SECRET || crypto.createHash('sha256').update('p55|' + KV_TOKEN + '|' + (ADMIN_PASSWORD || OWNER_HASH)).digest();
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const safeEq = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const now = () => new Date().toISOString();

async function kv(...cmd) {
  const r = await fetch(KV_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + KV_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd)
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
function sign(p) {
  const body = Buffer.from(JSON.stringify(p)).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', secret()).update(body).digest('base64url');
}
function verify(t) {
  if (typeof t !== 'string') return null;
  const parts = t.split('.');
  if (parts.length !== 2) return null;
  const exp = crypto.createHmac('sha256', secret()).update(parts[0]).digest('base64url');
  const a = Buffer.from(parts[1]), b = Buffer.from(exp);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let p; try { p = JSON.parse(Buffer.from(parts[0], 'base64url').toString()); } catch (e) { return null; }
  return p && p.exp && p.exp > Date.now() ? p : null;
}

// ---------- tekshiruvlar ----------
const NAME_RE = /^[\p{L}\p{M}'’‘ʻʼ`.\- ]{2,40}$/u;
const clean = s => String(s == null ? '' : s).trim().replace(/\s+/g, ' ');
const validName = s => NAME_RE.test(s) && (s.match(/\p{L}/gu) || []).length >= 2;
function normPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 9) return '998' + d;
  if (d.length === 12 && d.startsWith('998')) return d;
  return null;
}
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genToken = () => '55P:' + crypto.randomBytes(12).toString('base64url');
const TOKEN_RE = /^55P:[A-Za-z0-9_-]{16}$/;
const DEF = { price_standard: '0', price_vip: '35000', price_standard_late: '0', price_vip_late: '0', capacity: '300', event_date: '', event_time: '', venue: '55-maktab', card_number: '', card_holder: '' };
const DRINKS = ['coca', 'fanta', 'sprite', 'fusetea', 'water', 'lemonade', 'cocktails'];
// Limit: capacity ta chiptadan keyin "yangi (qimmat)" narx ishlaydi. Narx sotilgan soniga qarab belgilanadi.
function tier(s, sold) {
  const cap = Number(s.capacity) || 0, late = cap > 0 && sold >= cap;
  return { late, left: cap > 0 ? Math.max(0, cap - sold) : null,
    price: { standard: Number(late ? s.price_standard_late : s.price_standard) || 0, vip: Number(late ? s.price_vip_late : s.price_vip) || 0 } };
}
const getSold = async () => Number(await kv('GET', P + 'sold')) || 0;

async function getSettings() { const v = await kv('GET', P + 'settings'); return Object.assign({}, DEF, v ? JSON.parse(v) : {}); }
async function getBooking(code) { const v = await kv('GET', P + 'b:' + code); return v ? JSON.parse(v) : null; }
async function saveBooking(b) { await kv('SET', P + 'b:' + b.code, JSON.stringify(b)); }
async function newCode(booking) {
  for (let i = 0; i < 20; i++) {
    let s = '55-'; for (const x of crypto.randomBytes(6)) s += ALPHA[x % ALPHA.length];
    booking.code = s;
    if (await kv('SET', P + 'b:' + s, JSON.stringify(booking), 'NX') === 'OK') return s; // noyob kod kafolati
  }
  throw new Error('code');
}
async function issueTickets(b) {
  b.tokens = [];
  for (let i = 1; i <= b.qty; i++) { const t = genToken(); await kv('SET', P + 't:' + t, JSON.stringify({ c: b.code, i })); b.tokens.push(t); }
}
async function usedMap(tokens) {
  if (!tokens.length) return {};
  const vals = await kv('MGET', ...tokens.map(t => P + 'u:' + t));
  const m = {}; tokens.forEach((t, i) => { if (vals[i]) m[t] = vals[i]; }); return m;
}
async function limit(name, ip, max, sec) {
  const k = P + 'rl:' + name + ':' + ip, n = await kv('INCR', k);
  if (n === 1) await kv('EXPIRE', k, sec);
  return n <= max * RLM;
}
function sniffImage(b64) {
  const b = Buffer.from(b64.slice(0, 24), 'base64');
  return (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) || (b[0] === 0x89 && b.slice(1, 4).toString() === 'PNG') ||
    (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP');
}
const fail = (res, st, err, extra) => res.status(st).json(Object.assign({ ok: false, err }, extra || {}));

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return fail(res, 405, 'ERR_SERVER');
  if (!KV_URL || !KV_TOKEN) return fail(res, 500, 'ERR_NODB');
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  b = b || {};
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x';
  try {
    // ===== ochiq amallar =====
    if (b.a === 'config') {
      const s = await getSettings(), T = tier(s, await getSold());
      return res.json({ ok: true, prices: T.price, late: T.late, capacity: Number(s.capacity) || 0, left: T.left, drinks: DRINKS,
        event: { date: s.event_date, time: s.event_time, venue: s.venue }, pay: { card_number: s.card_number, card_holder: s.card_holder } });
    }
    if (b.a === 'book') {
      if (!(await limit('book', ip, 20, 600))) return fail(res, 429, 'ERR_RATE');
      const fields = {}, name = clean(b.name), surname = clean(b.surname), phone = normPhone(b.phone);
      const type = b.type, qty = Number(b.qty), lang = b.lang === 'ru' ? 'ru' : 'uz';
      if (!validName(name)) fields.name = 'ERR_NAME';
      if (!validName(surname)) fields.surname = 'ERR_SURNAME';
      if (!phone) fields.phone = 'ERR_PHONE';
      if (type !== 'standard') fields.type = 'ERR_TYPE';   // faqat Standard tarif
      if (!Number.isInteger(qty) || qty < 1 || qty > 5) fields.qty = 'ERR_QTY';
      const drinks = Array.isArray(b.drinks) ? b.drinks.slice(0, 5).map(String) : [];
      if (type === 'vip' && (drinks.length !== qty || !drinks.every(d => DRINKS.includes(d)))) fields.drinks = 'ERR_DRINK';
      const rc = b.receipt ? String(b.receipt) : '';   // chek endi majburiy emas (onlayn to'lov yo'q)
      if (rc) {
        const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(rc);
        if (!m || !sniffImage(m[1])) fields.receipt = 'ERR_FILE_TYPE';
        else if (m[1].length > 420000) fields.receipt = 'ERR_FILE_SIZE';
      }
      if (Object.keys(fields).length) return fail(res, 400, 'ERR_VALIDATION', { fields });
      const st = await getSettings();
      const before = (await kv('INCRBY', P + 'sold', qty)) - qty;   // o'rin atomik band qilinadi
      const T = tier(st, before), price = T.price[type];
      if (!(price > 0)) { await kv('DECRBY', P + 'sold', qty); return fail(res, 400, 'ERR_NOT_AVAILABLE'); }
      try {
        const bk = { code: '', type, qty, unit_price: price, late: T.late, drinks: type === 'vip' ? drinks : [], name, surname, phone, lang, status: 'pending', source: 'web', created_at: now(), tokens: [] };
        const code = await newCode(bk);
        if (rc) await kv('SET', P + 'r:' + code, rc);
        await kv('SADD', P + 'all', code);
        return res.json({ ok: true, code, price, late: T.late });
      } catch (e) { await kv('DECRBY', P + 'sold', qty); throw e; }
    }
    if (b.a === 'status') {
      if (!(await limit('status', ip, 30, 60))) return fail(res, 429, 'ERR_RATE');
      const code = String(b.code || '').trim().toUpperCase(), phone = normPhone(b.phone);
      const bk = phone && /^55-[A-Z0-9]{6}$/.test(code) ? await getBooking(code) : null;
      if (!bk || bk.phone !== phone) return fail(res, 404, 'ERR_NOT_FOUND');
      const used = bk.status === 'approved' ? await usedMap(bk.tokens) : {};
      return res.json({ ok: true, code: bk.code, status: bk.status, type: bk.type, qty: bk.qty, name: bk.name, surname: bk.surname,
        tickets: bk.status === 'approved' ? bk.tokens.map((t, i) => ({ token: t, used: !!used[t], drink: (bk.drinks && bk.drinks[i]) || null })) : [] });
    }
    if (b.a === 'login') {
      if (!(await limit('login', ip, 10, 600))) return fail(res, 429, 'ERR_RATE');
      const pw = String(b.p || '').slice(0, 200);
      const okU = safeEq(String(b.u || '').trim().toLowerCase(), ADMIN_USER);
      const okP = ADMIN_PASSWORD ? safeEq(pw, ADMIN_PASSWORD) : safeEq(pbk(pw, OWNER_SALT), OWNER_HASH);
      if (!(okU && okP)) return fail(res, 401, 'ERR_LOGIN');
      return res.json({ ok: true, token: sign({ o: 1, exp: Date.now() + TOKEN_TTL }) });
    }

    // ===== admin amallari =====
    const tok = verify(b.t);
    if (!tok || !tok.o) return fail(res, 401, 'ERR_AUTH');

    switch (b.a) {
      case 'me': return res.json({ ok: true });
      case 'list': {
        const q = clean(b.q).toLowerCase();
        const codes = (await kv('SMEMBERS', P + 'all')) || [];
        const vals = codes.length ? await kv('MGET', ...codes.map(c => P + 'b:' + c)) : [];
        let rows = vals.filter(Boolean).map(v => JSON.parse(v));
        if (['pending', 'approved', 'rejected'].includes(b.status)) rows = rows.filter(r => r.status === b.status);
        if (q) rows = rows.filter(r => [r.code, r.name, r.surname, r.phone].join(' ').toLowerCase().includes(q));
        rows.sort((x, y) => (x.created_at < y.created_at ? 1 : -1)); rows = rows.slice(0, 300);
        const used = await usedMap([].concat(...rows.map(r => r.tokens || [])));
        const hasR = rows.length ? await kv('MGET', ...rows.map(r => P + 'r:' + r.code)) : [];
        return res.json({ ok: true, items: rows.map((r, i) => ({ code: r.code, type: r.type, qty: r.qty, unit_price: r.unit_price, name: r.name, surname: r.surname,
          phone: r.phone, status: r.status, source: r.source, late: !!r.late, drinks: r.drinks || [], has_receipt: !!hasR[i], created_at: r.created_at,
          tickets: (r.tokens || []).map(t => ({ token: t, checked_in_at: used[t] || null })) })) });
      }
      case 'receipt': {
        const code = String(b.code || ''); if (!/^55-[A-Z0-9]{6}$/.test(code)) return fail(res, 404, 'ERR_NOT_FOUND');
        const v = await kv('GET', P + 'r:' + code); return v ? res.json({ ok: true, data: v }) : fail(res, 404, 'ERR_NOT_FOUND');
      }
      case 'approve': case 'reject': {
        const code = String(b.code || ''); if (!/^55-[A-Z0-9]{6}$/.test(code)) return fail(res, 404, 'ERR_NOT_FOUND');
        if ((await kv('SET', P + 'lock:' + code, '1', 'NX', 'EX', 15)) !== 'OK') return fail(res, 409, 'ERR_STATE');
        try {
          const bk = await getBooking(code);
          if (!bk) return fail(res, 404, 'ERR_NOT_FOUND');
          if (bk.status !== 'pending') return fail(res, 409, 'ERR_STATE');
          bk.status = b.a === 'approve' ? 'approved' : 'rejected'; bk.decided_at = now();
          if (b.a === 'approve') await issueTickets(bk);
          await saveBooking(bk);
          if (b.a === 'reject') await kv('DECRBY', P + 'sold', bk.qty);   // o'rin qaytadi
        } finally { await kv('DEL', P + 'lock:' + code); }
        return res.json({ ok: true });
      }
      case 'add': {
        const fields = {}, name = clean(b.name), surname = clean(b.surname), type = b.type, qty = Number(b.qty);
        const phoneRaw = clean(b.phone), phone = phoneRaw ? normPhone(phoneRaw) : '';
        if (!validName(name)) fields.name = 'ERR_NAME';
        if (!validName(surname)) fields.surname = 'ERR_SURNAME';
        if (phoneRaw && !phone) fields.phone = 'ERR_PHONE';
        if (type !== 'standard') fields.type = 'ERR_TYPE';
        if (!Number.isInteger(qty) || qty < 1 || qty > 20) fields.qty = 'ERR_QTY';
        let price = Number((await getSettings())['price_' + type]) || 0;
        if (b.price !== undefined && b.price !== '' && b.price !== null) { price = Number(b.price); if (!Number.isInteger(price) || price < 0 || price > 1e8) fields.price = 'ERR_PRICE'; }
        if (Object.keys(fields).length) return fail(res, 400, 'ERR_VALIDATION', { fields });
        const bk = { code: '', type, qty, unit_price: price, drinks: type === 'vip' && DRINKS.includes(b.drink) ? Array(qty).fill(b.drink) : [], name, surname, phone: phone || '', lang: 'uz', status: 'approved', source: 'admin', created_at: now(), decided_at: now(), tokens: [] };
        await kv('INCRBY', P + 'sold', qty);
        await newCode(bk); await issueTickets(bk); await saveBooking(bk); await kv('SADD', P + 'all', bk.code);
        return res.json({ ok: true, code: bk.code, tickets: bk.tokens });
      }
      case 'checkin': {
        let token = clean(b.token);
        if (!token || token.length > 80) return res.json({ ok: true, result: 'invalid' });
        if (!token.startsWith('55P:')) token = '55P:' + token;
        if (!TOKEN_RE.test(token)) return res.json({ ok: true, result: 'invalid' });
        const tv = await kv('GET', P + 't:' + token); if (!tv) return res.json({ ok: true, result: 'invalid' });
        const ti = JSON.parse(tv), bk = await getBooking(ti.c);
        if (!bk || bk.status !== 'approved') return res.json({ ok: true, result: 'invalid' });
        const ticket = { name: bk.name, surname: bk.surname, type: bk.type, n: ti.i, total: bk.qty, drink: (bk.drinks && bk.drinks[ti.i - 1]) || null }, at = now();
        // SET NX — atomik: bir vaqtda necha marta skan qilinmasin, faqat bittasi "OK" oladi
        if ((await kv('SET', P + 'u:' + token, at, 'NX')) === 'OK') return res.json({ ok: true, result: 'ok', ticket, checked_in_at: at });
        return res.json({ ok: true, result: 'used', ticket, checked_in_at: await kv('GET', P + 'u:' + token) });
      }
      case 'stats': {
        const codes = (await kv('SMEMBERS', P + 'all')) || [];
        const vals = codes.length ? await kv('MGET', ...codes.map(c => P + 'b:' + c)) : [];
        const rows = vals.filter(Boolean).map(v => JSON.parse(v));
        const out = { standard: { tickets: 0, checked: 0 }, vip: { tickets: 0, checked: 0 }, pending: 0, revenue: 0 };
        const appr = rows.filter(r => r.status === 'approved');
        const used = await usedMap([].concat(...appr.map(r => r.tokens || [])));
        for (const r of rows) if (r.status === 'pending') out.pending++;
        for (const r of appr) { out[r.type].tickets += r.qty; out[r.type].checked += (r.tokens || []).filter(t => used[t]).length; out.revenue += r.unit_price * r.qty; }
        const stg = await getSettings(), sold = await getSold(), cap = Number(stg.capacity) || 0;
        out.capacity = cap; out.sold = sold; out.left = cap > 0 ? Math.max(0, cap - sold) : null; out.late = cap > 0 && sold >= cap;
        out.drinks = {}; for (const r of rows) if (r.status !== 'rejected') for (const d of (r.drinks || [])) out.drinks[d] = (out.drinks[d] || 0) + 1;
        return res.json(Object.assign({ ok: true }, out));
      }
      case 'settings_get': return res.json({ ok: true, settings: await getSettings() });
      case 'settings_set': {
        const d = b.data || {}, fields = {}, upd = {};
        for (const k of ['price_standard', 'price_vip', 'price_standard_late', 'price_vip_late', 'capacity']) if (k in d) { const n = Number(d[k]); if (!Number.isInteger(n) || n < 0 || n > 1e8) fields[k] = 'ERR_PRICE'; else upd[k] = String(n); }
        const lim = { event_date: 40, event_time: 20, venue: 120, card_number: 32, card_holder: 80 };
        for (const k in lim) if (k in d) upd[k] = clean(d[k]).slice(0, lim[k]);
        if (Object.keys(fields).length) return fail(res, 400, 'ERR_VALIDATION', { fields });
        const s = Object.assign(await getSettings(), upd); await kv('SET', P + 'settings', JSON.stringify(s));
        return res.json({ ok: true, settings: s });
      }
      default: return fail(res, 400, 'ERR_SERVER');
    }
  } catch (e) {
    return fail(res, 500, 'ERR_SERVER', { msg: String((e && e.message) || e) });
  }
};
