'use strict';

/*
 * CHIZEN Supplier API — secure Admin-SDK backend for the supplier app.
 *
 * The supplier Flutter client cannot write `products` directly because Firestore
 * rules intentionally restrict product writes to super admins and category
 * managers. Instead of changing production security rules, this worker runs a
 * long-lived Firestore listener with the Admin SDK and executes authenticated
 * supplier RPC requests submitted through the `notifications` collection
 * (the only collection signed-in users may create documents in).
 *
 * Security:
 *   - Every request must include a fresh Firebase ID token.
 *   - The worker verifies the ID token with Admin SDK and matches it to the
 *     request owner (notifications.userId).
 *   - Supplier access is resolved from the server-only `supplier_accounts/{uid}`
 *     collection. Clients cannot read or write it (default-deny rules).
 *   - Product edits are rejected unless the product belongs to the supplier.
 *   - Superadmin-only RPCs are verified against admins/users role documents.
 *
 * Environment:
 *   FIREBASE_SERVICE_ACCOUNT  (required) service account JSON or base64
 *   GH_TOKEN                  (optional) token used to chain the listener
 *   GITHUB_REPOSITORY         (optional) owner/repo for self-dispatch
 *   SUPPLIER_API_MAX_MINUTES  (optional, default 340)
 */

const admin = require('firebase-admin');
const https = require('https');
const crypto = require('crypto');

function parseServiceAccount(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  try {
    return JSON.parse(text);
  } catch (_) {
    try {
      return JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
    } catch (_) {
      throw new Error('FIREBASE_SERVICE_ACCOUNT is not valid JSON/base64');
    }
  }
}

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(parseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT)),
    projectId: process.env.FIREBASE_PROJECT_ID || 'cheezan-app',
  });
}

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;
const Timestamp = admin.firestore.Timestamp;
const RPC_TYPE = 'supplier_rpc';
const STATE_COLLECTION = 'supplier_api';
const STATE_DOC = 'state';
const ACCOUNTS = 'supplier_accounts';
const ACCESS_REQUESTS = 'supplier_access_requests';
// نطاق داخلي لتحويل رقم جوال المورد إلى بريد دخول صالح في Firebase Auth.
// المورد يدخل برقم جواله فقط، والتطبيق يبني نفس البريد محلياً.
const LOGIN_EMAIL_DOMAIN = 'supplier.chizen.app';
const DEFAULT_THRESHOLD = 5;
const DEFAULT_RATES = { sar: 413, usd: 1600 };
// أصول الصور: نفس مستودع الصور العام المستخدم في التطبيقات (يُخدَم عبر jsDelivr).
const ASSETS_REPO = 'hzgmi/chizen-assets-1';
const ASSETS_BRANCH = 'main';
const ASSETS_DIR = 'uploads';
// حد حجم الصورة/الملف (بايت) قبل ترميز Base64 — مستند RPC في Firestore حده ~1MB.
const MAX_UPLOAD_BYTES = 720000;

function log() {
  console.log.apply(console, ['[supplier-api]'].concat([].slice.call(arguments)));
}

function shortError(e) {
  if (!e) return 'unknown';
  return String(e.message || e).slice(0, 300);
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error((label || 'operation') + ' timed out')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function tsToMs(v) {
  if (!v) return 0;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : 0;
  }
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  return 0;
}

function plain(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === 'object') {
    if (typeof v.toMillis === 'function') return new Date(v.toMillis()).toISOString();
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'function') continue;
      out[k] = plain(x);
    }
    return out;
  }
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  return v;
}

function docObj(snap) {
  return Object.assign({ id: snap.id }, snap.data() || {});
}

function normPhone(v) {
  let s = String(v == null ? '' : v).replace(/\D/g, '');
  if (s.startsWith('00967')) s = s.slice(5);
  else if (s.startsWith('967') && s.length > 9) s = s.slice(3);
  if (s.startsWith('0') && s.length > 9) s = s.slice(1);
  return s;
}

function normText(v) {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ');
}

// بريد الدخول المشتق من رقم الجوال (نفس المنطق في تطبيق الموردين).
function loginEmailForPhone(v) {
  const p = normPhone(v);
  return p ? p + '@' + LOGIN_EMAIL_DOMAIN : '';
}

function normHex(v) {
  let s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('#')) s = s.slice(1);
  s = s.replace(/[^0-9a-f]/g, '');
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  if (s.length > 6) s = s.slice(0, 6);
  return s.length === 6 ? '#' + s : '';
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function isFiniteNumber(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

function supIdOf(s) {
  return String(s && (s.id || s.supplierId || s.value) || '').trim();
}

function colorKeyOf(c) {
  if (c && typeof c === 'object') {
    const hex = normHex(c.hex || c.value || '');
    if (hex) return hex;
    return normText(c.name || c.label || '');
  }
  if (typeof c === 'string') {
    const hex = normHex(c);
    return hex || normText(c);
  }
  return '';
}

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code || 'failed';
  }
}

/* ─────────────────────────── settings / suppliers ─────────────────────────── */

let ratesCache = null;

async function getRates() {
  if (ratesCache && Date.now() - ratesCache.at < 5 * 60000) return ratesCache.value;
  let value = Object.assign({}, DEFAULT_RATES);
  try {
    const snap = await db.collection('config').doc('settings').get();
    const d = snap.exists ? (snap.data() || {}) : {};
    const r = (d.rates && typeof d.rates === 'object') ? d.rates : {};
    const sar = Number(r.sarSouth || r.sar || d.sarRate || 0);
    const usd = Number(r.usdSouth || r.usd || d.usdRate || 0);
    if (Number.isFinite(sar) && sar > 0) value.sar = sar;
    if (Number.isFinite(usd) && usd > 0) value.usd = usd;
  } catch (e) {
    log('rates fallback:', shortError(e));
  }
  ratesCache = { at: Date.now(), value };
  return value;
}

async function loadSuppliers() {
  const out = [];
  const seen = new Set();
  try {
    const cfg = await db.collection('config').doc('suppliers').get();
    const list = cfg.exists ? (cfg.data() || {}).list : [];
    if (Array.isArray(list)) {
      for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue;
        const id = supIdOf(raw);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({
          id: id,
          name: String(raw.name || '').trim(),
          phone: String(raw.phone || '').trim(),
          categories: Array.isArray(raw.categories) ? raw.categories.filter((x) => typeof x === 'string') : [],
        });
      }
    }
  } catch (e) {
    log('loadSuppliers config error:', shortError(e));
  }
  try {
    const snap = await db.collection('suppliers').get();
    for (const doc of snap.docs) {
      const raw = doc.data() || {};
      const id = String(raw.id || doc.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id: id,
        name: String(raw.name || '').trim(),
        phone: String(raw.phone || '').trim(),
        categories: Array.isArray(raw.categories) ? raw.categories.filter((x) => typeof x === 'string') : [],
      });
    }
  } catch (e) {
    log('loadSuppliers collection error:', shortError(e));
  }
  return out;
}

async function findSupplier(supplierId) {
  const id = String(supplierId || '').trim();
  if (!id) return null;
  const all = await loadSuppliers();
  return all.find((s) => s.id === id) || null;
}

/* ─────────────────────────── auth / access ─────────────────────────── */

async function isSuperAdmin(uid) {
  try {
    const [adminSnap, userSnap] = await Promise.all([
      db.collection('admins').doc(uid).get(),
      db.collection('users').doc(uid).get(),
    ]);
    const ar = adminSnap.exists ? String((adminSnap.data() || {}).role || '').trim() : '';
    const ur = userSnap.exists ? String((userSnap.data() || {}).role || '').trim() : '';
    return ['super_admin', 'superadmin'].includes(ar) || ur === 'super_admin';
  } catch (e) {
    log('isSuperAdmin error:', shortError(e));
    return false;
  }
}

async function resolveContext(uid, decoded) {
  const [acctSnap, adminFlag] = await Promise.all([
    db.collection(ACCOUNTS).doc(uid).get(),
    isSuperAdmin(uid),
  ]);
  const acct = acctSnap.exists ? (acctSnap.data() || {}) : null;
  let supplier = null;
  if (acct && acct.active !== false && acct.supplierId) {
    supplier = await findSupplier(acct.supplierId);
  }
  const email = String((decoded && decoded.email) || (acct && acct.email) || '').trim();
  let phone = String((acct && acct.phone) || '').trim();
  if (!phone && email.toLowerCase().endsWith('@' + LOGIN_EMAIL_DOMAIN)) {
    phone = email.slice(0, email.indexOf('@'));
  }
  return {
    uid: uid,
    email: email,
    phone: phone,
    account: acct,
    supplier: supplier,
    isAdmin: adminFlag,
  };
}

function requireLinked(ctx) {
  if (!ctx.supplier) {
    if (ctx.isAdmin) {
      throw new RpcError('admin_no_supplier', 'حساب الإدارة غير مرتبط بمورد. استخدم لوحة الإدارة لإدارة حسابات الموردين.');
    }
    throw new RpcError('not_linked', 'حسابك غير مرتبط بأي مورد بعد. أرسل طلب ربط من شاشة الانتظار ليعتمده مدير النظام.');
  }
  return ctx.supplier;
}

async function isBookingsMgr(uid) {
  try {
    const [adminSnap, userSnap] = await Promise.all([
      db.collection('admins').doc(uid).get(),
      db.collection('users').doc(uid).get(),
    ]);
    const ar = adminSnap.exists ? String((adminSnap.data() || {}).role || '').trim() : '';
    const ur = userSnap.exists ? String((userSnap.data() || {}).role || '').trim() : '';
    return ar === 'bookings_mgr' || ur === 'bookings_mgr';
  } catch (e) {
    log('isBookingsMgr error:', shortError(e));
    return false;
  }
}

function requireAdmin(ctx) {
  if (!ctx.isAdmin) throw new RpcError('permission_denied', 'هذه العملية متاحة لمدير النظام فقط.');
}

/* ─────────────────────── رفع صور الحجوزات إلى مستودع الأصول ─────────────────────── */

function detectUploadType(buf) {
  if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return { ext: 'png', mime: 'image/png' };
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  if (buf.length >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') return { ext: 'pdf', mime: 'application/pdf' };
  return null;
}

async function uploadBookingImage(ctx, payload) {
  if (!ctx.isAdmin && !(await isBookingsMgr(ctx.uid))) {
    throw new RpcError('permission_denied', 'رفع الصور متاح لمدير الحجوزات أو المدير العام فقط.');
  }
  const token = String(process.env.ASSETS_GH_TOKEN || '').trim();
  if (!token) {
    throw new RpcError('failed-precondition', 'خدمة رفع الصور غير مهيأة على الخادم. تواصل مع مدير النظام.');
  }
  const raw = String(payload.dataBase64 || '').trim();
  if (!raw) throw new RpcError('invalid-argument', 'لم تصل بيانات الصورة.');
  let buf;
  try {
    buf = Buffer.from(raw, 'base64');
  } catch (_) {
    throw new RpcError('invalid-argument', 'بيانات الصورة غير صالحة.');
  }
  if (!buf.length) throw new RpcError('invalid-argument', 'بيانات الصورة فارغة.');
  if (buf.length > MAX_UPLOAD_BYTES) {
    throw new RpcError('invalid-argument', 'حجم الملف أكبر من المسموح. اختر صورة أصغر أو اضغطها.');
  }
  const type = detectUploadType(buf);
  if (!type) {
    throw new RpcError('invalid-argument', 'صيغة الملف غير مدعومة. المدعوم: JPG أو PNG أو WEBP أو PDF.');
  }
  const kindRaw = String(payload.kind || 'banner').toLowerCase();
  const kind = kindRaw.includes('program') ? 'program' : (kindRaw.includes('ticket') ? 'ticket' : 'banner');
  const name = Date.now() + '_' + kind + '_' + crypto.randomBytes(4).toString('hex') + '.' + type.ext;
  let res;
  try {
    res = await fetch('https://api.github.com/repos/' + ASSETS_REPO + '/contents/' + ASSETS_DIR + '/' + encodeURIComponent(name), {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'chizen-bookings-api',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: 'upload(' + kind + '): ' + name,
        content: buf.toString('base64'),
        branch: ASSETS_BRANCH,
      }),
      signal: AbortSignal.timeout(25000),
    });
  } catch (e) {
    log('upload asset fetch error:', shortError(e));
    throw new RpcError('upload_failed', 'تعذر الاتصال بمستودع الصور. حاول مجدداً.');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    log('upload asset failed:', res.status, body.slice(0, 200));
    throw new RpcError('upload_failed', 'تعذر رفع الملف إلى مستودع الصور (' + res.status + '). حاول مجدداً.');
  }
  return {
    url: 'https://cdn.jsdelivr.net/gh/' + ASSETS_REPO + '@' + ASSETS_BRANCH + '/' + ASSETS_DIR + '/' + name,
    name: name,
    size: buf.length,
    mime: type.mime,
    kind: kind,
  };
}

/* ─────────────────────────── products ─────────────────────────── */

function ownsProduct(p, supplier) {
  if (!p || !supplier) return false;
  const explicit = String(p.supplierId || p.supplier || '').trim();
  if (explicit) return explicit === supplier.id;
  const pPhone = normPhone(p.supplierPhone);
  const sPhone = normPhone(supplier.phone);
  if (pPhone && sPhone) return pPhone === sPhone;
  const pName = normText(p.supplierName);
  const sName = normText(supplier.name);
  return Boolean(pName && sName && pName === sName);
}

// «توريد شيزن» فقط هو من يملك تعديل سعر البيع والكلفة في تطبيق الموردين.
const CHIZEN_SUPPLIER_ID = 'sup_1797707685937';
const CHIZEN_SUPPLIER_PHONE = '780692117';
const PRICING_PATCH_KEYS = [
  'price',
  'oldPrice',
  'cost',
  'costPrice',
  'priceYER',
  'priceSAR',
  'priceUSD',
  'oldPriceYER',
  'basePrice',
  'purchasePrice',
];

function isChizenSupplier(supplier) {
  if (!supplier) return false;
  const name = normText(supplier.name);
  if (name.includes('شيزن') || name.includes('chizen')) return true;
  if (String(supplier.id || '').trim() === CHIZEN_SUPPLIER_ID) return true;
  return normPhone(supplier.phone) === CHIZEN_SUPPLIER_PHONE;
}

function publicProduct(raw, id) {
  const out = plain(raw) || {};
  out.id = id || out.id || '';
  return out;
}

async function listProductsFor(ctx) {
  const supplier = requireLinked(ctx);
  const snap = await db.collection('products').get();
  const out = [];
  for (const doc of snap.docs) {
    const raw = doc.data() || {};
    if (ownsProduct(raw, supplier)) out.push(publicProduct(raw, doc.id));
  }
  out.sort((a, b) => {
    const ta = tsToMs(a.updatedAt) || tsToMs(a.createdAt);
    const tb = tsToMs(b.updatedAt) || tsToMs(b.createdAt);
    return tb - ta;
  });
  return out;
}

function cleanStockMap(raw, label) {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RpcError('invalid-argument', label + ' يجب أن تكون خريطة كميات.');
  }
  const out = {};
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    const key = String(rawKey || '').trim().slice(0, 120);
    if (!key) continue;
    if (rawVal === null || rawVal === undefined || rawVal === '') {
      out[key] = 0;
      continue;
    }
    const n = Number(rawVal);
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
      throw new RpcError('invalid-argument', 'كمية غير صالحة في ' + label + ' (' + key + ').');
    }
    if (n > 1000000) throw new RpcError('invalid-argument', 'الكمية كبيرة جداً في ' + label + '.');
    out[key] = n;
  }
  return out;
}

function sumMap(m) {
  let total = 0;
  for (const v of Object.values(m || {})) total += Number(v) || 0;
  return total;
}

// تنظيف متسامح للقيم القديمة المخزنة مسبقاً في المنتجات (قد تحتوي قيماً غير صالحة)
// حتى لا يمنع منتجٌ قديم تعديل السعر أو الكلفة أو المخزون.
function cleanLegacyStockMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    const key = String(rawKey || '').trim().slice(0, 120);
    if (!key) continue;
    const n = Number(rawVal);
    if (rawVal === null || rawVal === undefined || rawVal === '' || !Number.isFinite(n) || n < 0) continue;
    out[key] = Math.min(100000000, Math.floor(n));
  }
  return out;
}

function sortedEntries(m) {
  return Object.entries(m || {}).sort((a, b) => {
    const an = Number(a[0]);
    const bn = Number(b[0]);
    if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
    return String(a[0]).localeCompare(String(b[0]), 'ar');
  });
}

function stockSummary(mode, product, sizeStock, colorStock, variantStock) {
  if (mode === 'sizes') return sumMap(sizeStock);
  if (mode === 'colors') return sumMap(colorStock);
  if (mode === 'matrix') return sumMap(variantStock);
  const n = Number(product.stock);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function productCurrency(p) {
  const c = String(p.currency || p.baseCurrency || '').toUpperCase();
  if (c.includes('USD')) return 'USD';
  if (c.includes('SAR')) return 'SAR';
  if (c.includes('YER')) return 'YER';
  return p.priceYER != null ? 'YER' : 'SAR';
}

function toYer(amount, currency, rates) {
  if (currency === 'SAR') return amount * rates.sar;
  if (currency === 'USD') return amount * rates.usd;
  return amount;
}

function numOrNull(v, label, opts) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new RpcError('invalid-argument', label + ' يجب أن يكون رقماً.');
  const min = opts && opts.min != null ? opts.min : 0;
  const max = opts && opts.max != null ? opts.max : 1e9;
  if (n < min || n > max) throw new RpcError('invalid-argument', label + ' خارج النطاق المسموح.');
  return n;
}

function inferMode(p, sizeStock, colorStock, variantStock) {
  const m = String(p.stockMode || '').trim();
  if (['sizes', 'colors', 'matrix', 'total'].includes(m)) return m;
  if (Object.keys(variantStock).length) return 'matrix';
  if (Object.keys(sizeStock).length) return 'sizes';
  if (Object.keys(colorStock).length) return 'colors';
  return 'total';
}

function productColorList(p) {
  const out = [];
  const seen = new Set();
  const add = (c) => {
    const key = colorKeyOf(c);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(key);
  };
  if (Array.isArray(p.colors)) p.colors.forEach(add);
  if (Array.isArray(p.imageColors)) {
    for (const link of p.imageColors) {
      if (link && typeof link === 'object' && link.color) add(link.color);
    }
  }
  return out;
}

function buildLowItems(mode, sizeStock, colorStock, variantStock, threshold) {
  const items = [];
  if (mode === 'sizes' || mode === 'matrix') {
    for (const [k, v] of sortedEntries(sizeStock)) {
      if (v <= threshold) items.push((k) + ': ' + v);
    }
  }
  if (mode === 'colors' || mode === 'matrix') {
    for (const [k, v] of sortedEntries(colorStock)) {
      if (v <= threshold) items.push(k + ': ' + v);
    }
  }
  if (mode === 'matrix') {
    // Variant-level shortages are represented by the per-size/per-color totals above.
    // Include empty exact combinations only when both totals look healthy.
    if (!items.length) {
      for (const [k, v] of sortedEntries(variantStock)) {
        if (v <= threshold) items.push(k.replace('|', ' / ') + ': ' + v);
      }
    }
  }
  return items;
}

async function updateProduct(ctx, payload) {
  const supplier = requireLinked(ctx);
  const body = payload && typeof payload === 'object' ? payload : {};
  const productId = String(body.productId || '').trim();
  const patch = body.patch && typeof body.patch === 'object' ? body.patch : {};
  if (!productId) throw new RpcError('invalid-argument', 'معرّف المنتج مفقود.');
  if (!Object.keys(patch).length) throw new RpcError('invalid-argument', 'لا توجد تعديلات للحفظ.');
  if (!isChizenSupplier(supplier) && PRICING_PATCH_KEYS.some((k) => Object.prototype.hasOwnProperty.call(patch, k))) {
    throw new RpcError('permission-denied', 'تعديل السعر والكلفة متاح فقط لمورد «توريد شيزن».');
  }

  const ref = db.collection('products').doc(productId);
  const rates = await getRates();

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new RpcError('not-found', 'المنتج غير موجود.');
    const old = snap.data() || {};
    if (!ownsProduct(old, supplier)) {
      throw new RpcError('permission-denied', 'لا يمكنك تعديل منتج لا يتبع لموردك.');
    }

    const update = {};
    const currency = productCurrency(old);

    // Price / discount / cost — supplier has full control over these values.
    const hasPrice = Object.prototype.hasOwnProperty.call(patch, 'price');
    if (hasPrice) {
      const price = numOrNull(patch.price, 'السعر', { min: 0, max: 1e9 });
      if (price === null) throw new RpcError('invalid-argument', 'السعر مطلوب.');
      const priceYer = toYer(price, currency, rates);
      update.price = currency === 'YER' ? Math.round(price) : round2(price);
      update.priceYER = Math.round(priceYer);
      update.priceSAR = round2(priceYer / rates.sar);
      update.priceUSD = round2(priceYer / rates.usd);
      update.currency = currency;
    }

    const hasOldPrice = Object.prototype.hasOwnProperty.call(patch, 'oldPrice');
    if (hasOldPrice) {
      const oldPrice = numOrNull(patch.oldPrice, 'السعر قبل الخصم', { min: 0, max: 1e9 });
      if (oldPrice === null || oldPrice <= 0) {
        update.oldPrice = null;
        update.oldPriceYER = null;
      } else {
        update.oldPrice = currency === 'YER' ? Math.round(oldPrice) : round2(oldPrice);
        update.oldPriceYER = Math.round(toYer(oldPrice, currency, rates));
      }
    }

    const hasCost = Object.prototype.hasOwnProperty.call(patch, 'cost');
    if (hasCost) {
      const cost = numOrNull(patch.cost, 'الكلفة', { min: 0, max: 1e9 });
      if (cost === null) {
        update.cost = null;
        update.costPrice = null;
      } else {
        update.cost = currency === 'YER' ? Math.round(cost) : round2(cost);
        update.costPrice = update.cost;
      }
    }

    // Per-product cash-on-delivery toggle (not a pricing field).
    if (Object.prototype.hasOwnProperty.call(patch, 'codEnabled')) {
      const v = patch.codEnabled;
      if (typeof v !== 'boolean') {
        throw new RpcError('invalid-argument', 'قيمة الدفع عند الاستلام غير صالحة.');
      }
      update.codEnabled = v;
    }

    let threshold = Number(old.threshold != null ? old.threshold : old.lowStockThreshold);
    if (!Number.isFinite(threshold) || threshold < 0) threshold = DEFAULT_THRESHOLD;
    const hasThreshold = Object.prototype.hasOwnProperty.call(patch, 'threshold');
    if (hasThreshold) {
      threshold = numOrNull(patch.threshold, 'حد التنبيه', { min: 0, max: 1000000 });
      if (threshold === null || !Number.isInteger(threshold)) {
        throw new RpcError('invalid-argument', 'حد التنبيه يجب أن يكون رقماً صحيحاً غير سالب.');
      }
      update.threshold = threshold;
      update.lowStockThreshold = threshold;
    }

    // Stock: total, per-size, per-color, or a size×color matrix.
    const hasStockFields = ['stockMode', 'stock', 'sizeStock', 'colorStock', 'variantStock']
      .some((k) => Object.prototype.hasOwnProperty.call(patch, k));
    const legacySizeStock = cleanLegacyStockMap(old.sizeStock);
    const legacyColorStock = cleanLegacyStockMap(old.colorStock);
    const legacyVariantStock = cleanLegacyStockMap(old.variantStock);
    let mode = inferMode(old, legacySizeStock, legacyColorStock, legacyVariantStock);
    let sizeStock = legacySizeStock;
    let colorStock = legacyColorStock;
    let variantStock = legacyVariantStock;
    let totalStock = Number(old.stock) || 0;

    if (hasStockFields) {
      if (Object.prototype.hasOwnProperty.call(patch, 'stockMode')) {
        const m = String(patch.stockMode || '').trim();
        if (!['total', 'sizes', 'colors', 'matrix'].includes(m)) {
          throw new RpcError('invalid-argument', 'نمط المخزون غير صالح.');
        }
        mode = m;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'sizeStock')) sizeStock = cleanStockMap(patch.sizeStock, 'المقاسات');
      if (Object.prototype.hasOwnProperty.call(patch, 'colorStock')) colorStock = cleanStockMap(patch.colorStock, 'الألوان');
      if (Object.prototype.hasOwnProperty.call(patch, 'variantStock')) variantStock = cleanStockMap(patch.variantStock, 'المتغيرات');
      if (mode === 'total') {
        const s = numOrNull(patch.stock, 'المخزون', { min: 0, max: 100000000 });
        if (s === null || !Number.isInteger(s)) {
          throw new RpcError('invalid-argument', 'إجمالي المخزون يجب أن يكون رقماً صحيحاً غير سالب.');
        }
        totalStock = s;
      } else {
        totalStock = stockSummary(mode, { stock: old.stock }, sizeStock, colorStock, variantStock);
      }
      update.stockMode = mode;
      update.sizeStock = sizeStock;
      update.colorStock = colorStock;
      update.variantStock = variantStock;
      update.stock = totalStock;
    } else {
      // Even when only price/cost changes, keep derived totals in sync if a mode is stored.
      const storedMode = String(old.stockMode || '').trim();
      if (['sizes', 'colors', 'matrix'].includes(storedMode)) {
        totalStock = stockSummary(storedMode, old, sizeStock, colorStock, variantStock);
      } else {
        totalStock = Number(old.stock) || 0;
      }
    }

    const lowItems = buildLowItems(mode, sizeStock, colorStock, variantStock, threshold);
    const lowByTotal = mode === 'total' ? totalStock <= threshold : false;
    const isLow = lowByTotal || lowItems.length > 0;
    const alertFingerprint = isLow
      ? JSON.stringify({ total: totalStock, threshold: threshold, mode: mode, low: lowItems })
      : null;
    if (alertFingerprint && alertFingerprint !== String(old.lowStockAlertFingerprint || '')) {
      update.lowStockAlertFingerprint = alertFingerprint;
      update.lowStockAlertAt = FieldValue.serverTimestamp();
    } else if (!alertFingerprint && old.lowStockAlertFingerprint) {
      update.lowStockAlertFingerprint = null;
    }

    update.updatedAt = FieldValue.serverTimestamp();
    update.updatedBy = ctx.uid;
    update.lastSupplierUpdateAt = FieldValue.serverTimestamp();
    update.lastSupplierUpdateBy = ctx.uid;
    update.lastSupplierUpdateEmail = ctx.email || null;

    tx.update(ref, update);
    const merged = Object.assign({}, old, update);
    merged.updatedAt = new Date();
    merged.lastSupplierUpdateAt = new Date();
    return {
      product: publicProduct(merged, productId),
      lowStock: isLow,
      alertFingerprint: alertFingerprint,
      lowItems: lowItems,
      lowByTotal: lowByTotal,
      totalStock: totalStock,
      threshold: threshold,
      productName: String(old.name || '').trim() || 'منتج بدون اسم',
      alertChanged: Boolean(alertFingerprint && alertFingerprint !== String(old.lowStockAlertFingerprint || '')),
    };
  });

  // Instant in-app notification for the supplier (outside the transaction so a
  // notification failure never rolls back a successful stock/price save).
  if (result.alertChanged) {
    try {
      const title = 'تنبيه مخزون منخفض';
      let body;
      if (result.lowItems.length) {
        const shown = result.lowItems.slice(0, 5).join('، ');
        const more = result.lowItems.length > 5 ? ' و' + (result.lowItems.length - 5) + ' أخرى' : '';
        body = result.productName + ': ' + shown + more;
      } else {
        body = result.productName + ': المتبقي ' + result.totalStock + ' (حد التنبيه ' + result.threshold + ')';
      }
      await db.collection('notifications').add({
        userId: ctx.uid,
        type: 'supplier_stock',
        title: title,
        body: body,
        productId: productId,
        productName: result.productName,
        stock: result.totalStock,
        threshold: result.threshold,
        lowItems: result.lowItems.slice(0, 20),
        read: false,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    } catch (e) {
      log('low-stock notification failed:', shortError(e));
    }
  }

  return {
    product: result.product,
    lowStock: result.lowStock,
    lowItems: result.lowItems,
    stock: result.totalStock,
    threshold: result.threshold,
  };
}

/* ─────────────────────────── admin operations ─────────────────────────── */

function publicSupplier(s) {
  return { id: s.id, name: s.name, phone: s.phone, categories: s.categories || [] };
}

async function adminList(ctx) {
  requireAdmin(ctx);
  const suppliers = await loadSuppliers();
  const supMap = new Map(suppliers.map((s) => [s.id, s]));
  const [acctSnap, reqSnap] = await Promise.all([
    db.collection(ACCOUNTS).get(),
    db.collection(ACCESS_REQUESTS).get(),
  ]);

  const accounts = [];
  for (const doc of acctSnap.docs) {
    const d = doc.data() || {};
    let email = String(d.email || '');
    let disabled = false;
    let lastSignInAt = null;
    try {
      const u = await admin.auth().getUser(doc.id);
      email = u.email || email;
      disabled = Boolean(u.disabled);
      lastSignInAt = u.metadata && u.metadata.lastSignInTime ? u.metadata.lastSignInTime : null;
    } catch (_) { /* deleted auth user: show orphan mapping */ }
    const sup = supMap.get(String(d.supplierId || ''));
    accounts.push({
      uid: doc.id,
      email: email,
      phone: String(d.phone || ''),
      supplierId: String(d.supplierId || ''),
      supplierName: sup ? sup.name : 'مورد غير معروف',
      active: d.active !== false,
      disabled: disabled,
      createdAt: plain(d.createdAt),
      updatedAt: plain(d.updatedAt),
      lastSignInAt: lastSignInAt,
    });
  }
  accounts.sort((a, b) => String(a.supplierName).localeCompare(String(b.supplierName), 'ar'));

  const requests = [];
  for (const doc of reqSnap.docs) {
    const d = doc.data() || {};
    if (d.status && d.status !== 'pending') continue;
    const sup = supMap.get(String(d.supplierId || ''));
    requests.push({
      uid: doc.id,
      email: String(d.email || ''),
      supplierId: String(d.supplierId || ''),
      supplierName: sup ? sup.name : 'مورد غير معروف',
      phone: String(d.phone || ''),
      note: String(d.note || ''),
      status: String(d.status || 'pending'),
      createdAt: plain(d.createdAt),
    });
  }
  requests.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  return {
    suppliers: suppliers.map(publicSupplier),
    accounts: accounts,
    requests: requests,
  };
}

async function requestAccess(ctx, payload) {
  if (ctx.supplier) throw new RpcError('already_linked', 'حسابك مرتبط بمورد بالفعل.');
  if (ctx.isAdmin) throw new RpcError('admin_no_need', 'حساب الإدارة لا يحتاج طلب ربط.');
  const body = payload && typeof payload === 'object' ? payload : {};
  const supplierId = String(body.supplierId || '').trim();
  const phone = String(body.phone || '').trim();
  const note = String(body.note || '').trim().slice(0, 500);
  if (!supplierId) throw new RpcError('invalid-argument', 'اختر اسم المورد.');
  if (!phone) throw new RpcError('invalid-argument', 'أدخل رقم جوال المورد المسجل.');
  const supplier = await findSupplier(supplierId);
  if (!supplier) throw new RpcError('not-found', 'المورد المحدد غير موجود.');
  await db.collection(ACCESS_REQUESTS).doc(ctx.uid).set({
    uid: ctx.uid,
    email: ctx.email || '',
    supplierId: supplierId,
    phone: phone,
    phoneMatches: normPhone(phone) === normPhone(supplier.phone),
    note: note,
    status: 'pending',
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  return { requested: true, supplierId: supplierId, supplierName: supplier.name };
}

async function adminCreateAccount(ctx, payload) {
  requireAdmin(ctx);
  const body = payload && typeof payload === 'object' ? payload : {};
  const supplierId = String(body.supplierId || '').trim();
  const phoneRaw = String(body.phone || '').trim();
  const emailRaw = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const supplier = await findSupplier(supplierId);
  if (!supplier) throw new RpcError('not-found', 'المورد المحدد غير موجود.');
  if (password.length < 6) throw new RpcError('invalid-argument', 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.');

  const phone = normPhone(phoneRaw || supplier.phone);
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw);
  if (!emailValid && phone.length < 6) {
    throw new RpcError('invalid-argument', 'أدخل رقم جوال صحيحاً للمورد (6 أرقام على الأقل) ليتمكن من الدخول.');
  }
  const loginEmail = emailValid ? emailRaw : loginEmailForPhone(phone);

  // إن كان للمورد حساب دخول مسبق، حدّث كلمة مروره بدل إنشاء حساب مكرر.
  let existingUid = '';
  try {
    const snap = await db.collection(ACCOUNTS).where('supplierId', '==', supplier.id).limit(1).get();
    if (!snap.empty) existingUid = snap.docs[0].id;
  } catch (e) {
    log('account lookup by supplier failed:', shortError(e));
  }

  let uid = '';
  let created = false;
  let finalEmail = loginEmail;
  if (existingUid) {
    try {
      const cur = await admin.auth().getUser(existingUid);
      const patch = {
        password: password,
        displayName: supplier.name || undefined,
        disabled: false,
      };
      if (loginEmail && String(cur.email || '').toLowerCase() !== loginEmail) {
        patch.email = loginEmail;
      }
      const u = await admin.auth().updateUser(existingUid, patch);
      uid = u.uid;
      finalEmail = String(u.email || loginEmail).trim().toLowerCase();
    } catch (e) {
      if (e && e.code === 'auth/user-not-found') {
        existingUid = '';
      } else if (e && e.code === 'auth/email-already-exists') {
        throw new RpcError('email_in_use', 'رقم الجوال مستخدم بحساب آخر. جرّب بريداً إلكترونياً بديلاً.');
      } else {
        throw new RpcError('auth_error', 'تعذر تحديث حساب المورد: ' + shortError(e));
      }
    }
  }

  if (!uid) {
    let found = null;
    try {
      found = await admin.auth().getUserByEmail(loginEmail);
    } catch (_) { /* not found */ }
    if (found) {
      const mapSnap = await db.collection(ACCOUNTS).doc(found.uid).get();
      const mappedSid = mapSnap.exists ? String((mapSnap.data() || {}).supplierId || '') : '';
      if (mappedSid && mappedSid !== supplier.id) {
        throw new RpcError('email_in_use', 'رقم الجوال مستخدم بحساب مورد آخر. استخدم رقماً مختلفاً أو بريداً بديلاً.');
      }
      const isAdminAccount = (await db.collection('admins').doc(found.uid).get()).exists;
      if (isAdminAccount) {
        throw new RpcError('email_in_use', 'رقم الجوال مرتبط بحساب إدارة. استخدم رقماً مختلفاً أو بريداً بديلاً.');
      }
      try {
        const u = await admin.auth().updateUser(found.uid, {
          password: password,
          displayName: supplier.name || undefined,
          disabled: false,
        });
        uid = u.uid;
        finalEmail = String(u.email || loginEmail).trim().toLowerCase();
      } catch (e) {
        throw new RpcError('auth_error', 'تعذر تحديث حساب المورد: ' + shortError(e));
      }
    } else {
      try {
        const u = await admin.auth().createUser({
          email: loginEmail,
          password: password,
          displayName: supplier.name || undefined,
          disabled: false,
        });
        uid = u.uid;
        finalEmail = String(u.email || loginEmail).trim().toLowerCase();
        created = true;
      } catch (e) {
        if (e && e.code === 'auth/email-already-exists') {
          throw new RpcError('email_in_use', 'رقم الجوال مستخدم بحساب آخر. جرّب بريداً إلكترونياً بديلاً.');
        }
        if (e && e.code === 'auth/invalid-password') {
          throw new RpcError('invalid-argument', 'كلمة المرور ضعيفة جداً.');
        }
        throw new RpcError('auth_error', 'تعذر إنشاء الحساب: ' + shortError(e));
      }
    }
  }

  try {
    await db.collection(ACCOUNTS).doc(uid).set({
      uid: uid,
      supplierId: supplier.id,
      email: finalEmail,
      phone: phone,
      loginEmail: loginEmail,
      active: true,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      createdBy: ctx.uid,
    }, { merge: true });
  } catch (e) {
    if (created) {
      // Roll back only a brand-new auth user so we never leave an unmapped account behind.
      try { await admin.auth().deleteUser(uid); } catch (_) {}
    }
    throw new RpcError('internal', 'تعذر حفظ ربط الحساب: ' + shortError(e));
  }
  return {
    uid: uid,
    email: finalEmail,
    phone: phone,
    loginPhone: phone,
    supplierId: supplier.id,
    supplierName: supplier.name,
    created: created,
  };
}

async function adminResetPassword(ctx, payload) {
  requireAdmin(ctx);
  const body = payload && typeof payload === 'object' ? payload : {};
  const uid = String(body.uid || '').trim();
  const password = String(body.password || '');
  if (!uid) throw new RpcError('invalid-argument', 'معرّف الحساب مفقود.');
  if (password.length < 6) throw new RpcError('invalid-argument', 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.');
  try {
    await admin.auth().updateUser(uid, { password: password });
  } catch (e) {
    throw new RpcError('auth_error', 'تعذر تغيير كلمة المرور: ' + shortError(e));
  }
  return { uid: uid, updated: true };
}

async function adminApprove(ctx, payload) {
  requireAdmin(ctx);
  const body = payload && typeof payload === 'object' ? payload : {};
  const uid = String(body.uid || '').trim();
  const supplierId = String(body.supplierId || '').trim();
  if (!uid || !supplierId) throw new RpcError('invalid-argument', 'بيانات الاعتماد غير مكتملة.');
  const supplier = await findSupplier(supplierId);
  if (!supplier) throw new RpcError('not-found', 'المورد المحدد غير موجود.');
  let user;
  try {
    user = await admin.auth().getUser(uid);
  } catch (_) {
    throw new RpcError('not-found', 'حساب المستخدم غير موجود في Firebase Auth.');
  }
  await db.collection(ACCOUNTS).doc(uid).set({
    uid: uid,
    supplierId: supplier.id,
    email: String(user.email || '').trim().toLowerCase(),
    active: true,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    createdBy: ctx.uid,
  }, { merge: true });
  try {
    await db.collection(ACCESS_REQUESTS).doc(uid).set({
      status: 'approved',
      approvedAt: FieldValue.serverTimestamp(),
      approvedBy: ctx.uid,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  } catch (_) {}
  return { uid: uid, supplierId: supplier.id, supplierName: supplier.name, email: user.email || '' };
}

async function adminRevoke(ctx, payload) {
  requireAdmin(ctx);
  const body = payload && typeof payload === 'object' ? payload : {};
  const uid = String(body.uid || '').trim();
  if (!uid) throw new RpcError('invalid-argument', 'معرّف الحساب مفقود.');
  await db.collection(ACCOUNTS).doc(uid).delete();
  try {
    await db.collection(ACCESS_REQUESTS).doc(uid).set({
      status: 'rejected',
      rejectedAt: FieldValue.serverTimestamp(),
      rejectedBy: ctx.uid,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  } catch (_) {}
  return { uid: uid, revoked: true };
}

/* ─────────────────────────── RPC dispatcher ─────────────────────────── */

async function handleRpc(data, decoded) {
  const op = String(data.op || '').trim();
  const payload = data.payload && typeof data.payload === 'object' ? data.payload : {};
  const ctx = await resolveContext(decoded.uid, decoded);

  switch (op) {
    case 'bootstrap': {
      const suppliers = await loadSuppliers();
      const r = await getRates();
      const rates = { sar: r.sar, usd: r.usd };
      const loginPhone = ctx.phone || (ctx.account ? String(ctx.account.phone || '') : '');
      if (!ctx.supplier) {
        return {
          linked: false,
          role: ctx.isAdmin ? 'super_admin' : 'unlinked',
          isAdmin: ctx.isAdmin,
          uid: ctx.uid,
          email: ctx.email,
          phone: loginPhone,
          supplier: null,
          rates: rates,
          supplierOptions: ctx.isAdmin ? suppliers.map(publicSupplier) : suppliers.map((s) => ({ id: s.id, name: s.name })),
        };
      }
      return {
        linked: true,
        role: 'supplier',
        isAdmin: ctx.isAdmin,
        uid: ctx.uid,
        email: ctx.email,
        phone: loginPhone || String(ctx.supplier.phone || ''),
        supplier: publicSupplier(ctx.supplier),
        rates: rates,
        supplierOptions: ctx.isAdmin ? suppliers.map(publicSupplier) : suppliers.map((s) => ({ id: s.id, name: s.name })),
      };
    }
    case 'list_products':
      return { products: await listProductsFor(ctx) };
    case 'update_product':
      return await updateProduct(ctx, payload);
    case 'request_access':
      return await requestAccess(ctx, payload);
    case 'admin_list':
      return await adminList(ctx);
    case 'admin_create_account':
      return await adminCreateAccount(ctx, payload);
    case 'admin_reset_password':
      return await adminResetPassword(ctx, payload);
    case 'admin_approve':
      return await adminApprove(ctx, payload);
    case 'admin_revoke':
      return await adminRevoke(ctx, payload);
    case 'booking_upload_image':
      return await uploadBookingImage(ctx, payload);
    default:
      throw new RpcError('unimplemented', 'عملية غير معروفة: ' + op);
  }
}

async function claimRequest(ref) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const d = snap.data() || {};
    if (d.type !== RPC_TYPE || d.status !== 'pending') return null;
    const created = tsToMs(d.createdAt);
    if (created && Date.now() - created > 2 * 60000) {
      tx.update(ref, {
        status: 'expired',
        ok: false,
        error: { code: 'timeout', message: 'انتهت مهلة الطلب قبل المعالجة. حاول مرة أخرى.' },
        idToken: FieldValue.delete(),
        payload: FieldValue.delete(),
        completedAt: FieldValue.serverTimestamp(),
        read: true,
      });
      return null;
    }
    tx.update(ref, { status: 'processing', claimedAt: FieldValue.serverTimestamp() });
    return d;
  });
}

async function processRequest(ref) {
  let claimed;
  try {
    claimed = await withTimeout(claimRequest(ref), 15000, 'claim');
  } catch (e) {
    log('claim failed', ref.id.slice(-6), shortError(e));
    return;
  }
  if (!claimed) return;
  const data = claimed || {};
  const idShort = ref.id.slice(-6);
  try {
    if (!data.userId || typeof data.userId !== 'string') {
      throw new RpcError('invalid-argument', 'طلب غير صالح.');
    }
    if (!data.idToken || typeof data.idToken !== 'string') {
      throw new RpcError('unauthenticated', 'جلسة الدخول غير صالحة. أعد تسجيل الدخول.');
    }
    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(data.idToken, false);
    } catch (e) {
      throw new RpcError('unauthenticated', 'انتهت جلسة الدخول. أعد تسجيل الدخول وحاول مجدداً.');
    }
    if (decoded.uid !== data.userId) {
      throw new RpcError('permission-denied', 'هوية الطلب لا تطابق المستخدم.');
    }
    const result = await handleRpc(data, decoded);
    await ref.update({
      status: 'done',
      ok: true,
      result: result === undefined ? null : plain(result),
      error: null,
      idToken: FieldValue.delete(),
      payload: FieldValue.delete(),
      completedAt: FieldValue.serverTimestamp(),
      read: true,
      processedBy: 'supplier-api',
    });
    log('rpc', idShort, String(data.op || '?'), '-> ok');
  } catch (e) {
    const code = e instanceof RpcError ? e.code : 'internal';
    const message = e instanceof RpcError ? e.message : 'تعذر تنفيذ العملية على الخادم. حاول مرة أخرى.';
    if (!(e instanceof RpcError)) log('rpc error', idShort, shortError(e));
    try {
      await ref.update({
        status: 'done',
        ok: false,
        result: null,
        error: { code: code, message: message },
        idToken: FieldValue.delete(),
        payload: FieldValue.delete(),
        completedAt: FieldValue.serverTimestamp(),
        read: true,
        processedBy: 'supplier-api',
      });
    } catch (writeErr) {
      log('rpc error write failed', idShort, shortError(writeErr));
    }
  }
}

async function cleanupRequest(ref, data) {
  const status = String(data.status || '');
  const created = tsToMs(data.createdAt) || tsToMs(data.claimedAt) || tsToMs(data.completedAt);
  const age = created ? Date.now() - created : 0;
  if (status === 'processing' && age > 2 * 60000) {
    try {
      await ref.update({ status: 'pending', requeuedAt: FieldValue.serverTimestamp() });
    } catch (_) {}
    return;
  }
  if ((status === 'done' || status === 'expired') && age > 3 * 60000) {
    try { await ref.delete(); } catch (_) {}
  }
}

// تنظيف دوري لطلبات RPC القديمة حتى لا تتراكم مستنداتها في مجموعة notifications.
async function sweepRpcDocs() {
  try {
    const snap = await db.collection('notifications').where('type', '==', RPC_TYPE).get();
    const now = Date.now();
    let batch = db.batch();
    let count = 0;
    for (const doc of snap.docs) {
      const d = doc.data() || {};
      const status = String(d.status || '');
      let drop = false;
      if (status === 'done' || status === 'expired') {
        const done = tsToMs(d.completedAt) || tsToMs(d.createdAt);
        if (!done || now - done > 3 * 60000) drop = true;
      } else if (status === 'pending') {
        const created = tsToMs(d.createdAt);
        if (created && now - created > 5 * 60000) drop = true;
      } else if (status === 'processing') {
        const claimed = tsToMs(d.claimedAt) || tsToMs(d.createdAt);
        if (claimed && now - claimed > 5 * 60000) drop = true;
      }
      if (!drop) continue;
      batch.delete(doc.ref);
      count++;
      if (count >= 400) {
        await batch.commit();
        batch = db.batch();
        count = 0;
      }
    }
    if (count > 0) await batch.commit();
  } catch (e) {
    log('sweep error:', shortError(e));
  }
}

// مزامنة دليل الموظفين العام (config/staff_directory) ليتمكن تطبيق المحاسب من
// عرض جميع الموظفين (بمن فيهم من يوجد في admins فقط) دون قراءة مجموعة admins.
const STAFF_ROLES = new Set([
  'super_admin',
  'superadmin',
  'cat_manager',
  'delivery_mgr',
  'accountant',
  'bookings_mgr',
]);

async function syncStaffDirectory() {
  try {
    const [usersSnap, adminsSnap] = await Promise.all([
      withTimeout(db.collection('users').get(), 30000, 'staff-users'),
      withTimeout(db.collection('admins').get(), 30000, 'staff-admins'),
    ]);
    const byUid = new Map();
    for (const doc of usersSnap.docs) {
      const d = doc.data() || {};
      const role = String(d.role || '').trim();
      if (!STAFF_ROLES.has(role)) continue;
      byUid.set(doc.id, {
        uid: doc.id,
        name: String(d.name || d.displayName || '').trim(),
        role,
        assignedCategory: String(d.assignedCategory || '').trim(),
        active: d.active !== false,
        phone: String(d.phone || '').trim(),
      });
    }
    for (const doc of adminsSnap.docs) {
      const d = doc.data() || {};
      const role = String(d.role || '').trim();
      if (!STAFF_ROLES.has(role)) continue;
      const prev = byUid.get(doc.id) || {};
      const name = String(d.name || '').trim() || String(prev.name || '').trim();
      const phone = String(d.phone || '').trim() || String(prev.phone || '').trim();
      const assignedCategory =
        String(d.assignedCategory || '').trim() || String(prev.assignedCategory || '').trim();
      byUid.set(doc.id, {
        uid: doc.id,
        name,
        role,
        assignedCategory,
        active: d.active === false ? false : prev.active !== false,
        phone,
      });
    }
    const list = Array.from(byUid.values()).sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      return String(a.name || '').localeCompare(String(b.name || ''), 'ar');
    });
    await withTimeout(db.collection('config').doc('staff_directory').set({
      list,
      count: list.length,
      source: 'supplier-api',
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true }), 20000, 'staff-directory-write');
    log('staff directory synced:', list.length);
  } catch (e) {
    log('staff directory sync error:', shortError(e));
  }
}

/* ─────────────────────────── listener / self-chaining ─────────────────────────── */

function dispatchContinuation(reason) {
  const token = String(process.env.GH_TOKEN || '').trim();
  const repo = String(process.env.GITHUB_REPOSITORY || '').trim();
  if (!token || !repo) {
    log('continuation skipped (missing GH_TOKEN/GITHUB_REPOSITORY)');
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const body = JSON.stringify({ event_type: 'supplier-api', client_payload: { reason: String(reason || 'chain') } });
    const req = https.request({
      hostname: 'api.github.com',
      path: '/repos/' + repo + '/dispatches',
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + token,
        'User-Agent': 'chizen-supplier-api',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => {
        log('continuation dispatch', reason, '-> http', res.statusCode, out.slice(0, 120));
        resolve(res.statusCode === 204);
      });
    });
    req.on('error', (e) => {
      log('continuation dispatch error:', shortError(e));
      resolve(false);
    });
    req.setTimeout(15000, () => req.destroy(new Error('dispatch timeout')));
    req.write(body);
    req.end();
  });
}

const LEASE_ALIVE_MS = 3 * 60000;

async function acquireLease(runId) {
  const ref = db.collection(STATE_COLLECTION).doc(STATE_DOC);
  return withTimeout(db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? (snap.data() || {}) : {};
    const last = tsToMs(d.aliveAt);
    const alive = last && (Date.now() - last) < LEASE_ALIVE_MS && d.stopped !== true;
    if (alive && d.runId !== runId) return false;
    tx.set(ref, {
      runId: runId,
      aliveAt: FieldValue.serverTimestamp(),
      startedAt: FieldValue.serverTimestamp(),
      stopped: false,
      version: 'supplier-api-1',
    }, { merge: true });
    return true;
  }), 15000, 'lease');
}

async function main() {
  const runId = crypto.randomUUID();
  const budgetMinutes = Math.max(5, Number(process.env.SUPPLIER_API_MAX_MINUTES || 340));
  const budgetMs = budgetMinutes * 60000;

  await syncStaffDirectory();

  if (!(await acquireLease(runId))) {
    log('another supplier-api worker is alive — exiting');
    return;
  }

  log('started', runId.slice(0, 8), '| budget', budgetMinutes, 'min');

  const stateRef = db.collection(STATE_COLLECTION).doc(STATE_DOC);
  const inflight = new Set();
  let listener = null;
  let finishing = false;
  const timers = [];
  timers.push(setInterval(() => { syncStaffDirectory(); }, 10 * 60 * 1000));

  async function pulse() {
    try {
      await withTimeout(stateRef.set({ aliveAt: FieldValue.serverTimestamp(), runId: runId, stopped: false }, { merge: true }), 12000, 'pulse');
    } catch (e) {
      log('pulse failed:', shortError(e));
    }
  }

  function schedule(ref, data) {
    const id = ref.id;
    if (inflight.has(id)) return;
    if (data && data.status === 'processing') return;
    inflight.add(id);
    const job = data && (data.status === 'done' || data.status === 'expired')
      ? cleanupRequest(ref, data)
      : processRequest(ref);
    job.catch((e) => log('rpc task failed', shortError(e))).finally(() => inflight.delete(id));
  }

  async function finish(reason) {
    if (finishing) return;
    finishing = true;
    log('finishing:', reason);
    const hardExit = setTimeout(() => process.exit(0), 20000);
    if (hardExit.unref) hardExit.unref();
    for (const t of timers) { clearInterval(t); clearTimeout(t); }
    try { if (listener) listener(); } catch (_) {}
    try {
      await withTimeout(stateRef.set({
        stopped: true,
        stoppedAt: FieldValue.serverTimestamp(),
        stopReason: String(reason || ''),
        runId: runId,
      }, { merge: true }), 10000, 'stop');
    } catch (_) {}
    await dispatchContinuation(reason);
    process.exit(0);
  }

  timers.push(setInterval(() => { pulse(); }, 60000));
  timers.push(setInterval(() => { sweepRpcDocs(); }, 60000));
  sweepRpcDocs();
  timers.push(setTimeout(() => { finish('budget'); }, Math.max(60000, budgetMs - 4 * 60000)));
  process.on('SIGTERM', () => finish('sigterm'));
  process.on('SIGINT', () => finish('sigint'));

  listener = db.collection('notifications')
    .where('type', '==', RPC_TYPE)
    .onSnapshot((snap) => {
      for (const change of snap.docChanges()) {
        if (change.type === 'removed') continue;
        const data = change.doc.data() || {};
        if (data.type !== RPC_TYPE) continue;
        if (data.status === 'pending' || data.status === 'done' || data.status === 'expired' || data.status === 'processing') {
          schedule(change.doc.ref, data);
        }
      }
    }, (err) => {
      log('listener error:', shortError(err));
      finish('listener-error');
    });
}

main().catch((e) => {
  console.error('[supplier-api] fatal:', e);
  process.exit(1);
});
