'use strict';
const admin = require('firebase-admin');

function parseServiceAccount(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  try { return JSON.parse(text); } catch (_) { return JSON.parse(Buffer.from(text, 'base64').toString('utf8')); }
}
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(parseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT)),
    projectId: process.env.FIREBASE_PROJECT_ID || 'cheezan-app',
  });
}
const db = admin.firestore();
const iso = (v) => (v && typeof v.toDate === 'function') ? v.toDate().toISOString() : (v && v._seconds ? new Date(v._seconds * 1000).toISOString() : null);
const tail = (v, n) => String(v == null ? '' : v).replace(/\D/g, '').slice(-(n || 3));
const inc = (obj, k) => { const key = (k == null || k === '') ? '(empty)' : String(k); obj[key] = (obj[key] || 0) + 1; };
const num = (v) => Number(v || 0) || 0;
const keysOf = (x) => (x && typeof x === 'object' && !Array.isArray(x)) ? Object.keys(x) : [];

(async () => {
  const out = { generatedAt: new Date().toISOString() };

  // collections
  try {
    const cols = await db.listCollections();
    out.collections = cols.map((c) => c.id).sort();
  } catch (e) { out.collectionsError = String(e && e.message || e); }

  // config/suppliers raw
  const supSnap = await db.collection('config').doc('suppliers').get();
  const supData = supSnap.exists ? (supSnap.data() || {}) : {};
  const supList = Array.isArray(supData.list) ? supData.list : [];
  out.suppliers = {
    exists: supSnap.exists,
    docKeys: Object.keys(supData),
    listCount: supList.length,
    itemKeys: supList.length ? keysOf(supList[0]) : [],
    sample: supList.slice(0, 3).map((s) => ({
      id: s && (s.id || s.supplierId || s.value) || null,
      name: s && s.name || null,
      active: s && s.active !== false,
      keys: keysOf(s),
      phoneTail: tail(s && s.phone),
    })),
    missingIds: supList.filter((s) => !(s && (s.id || s.supplierId || s.value))).length,
  };

  // settings
  const setSnap = await db.collection('config').doc('settings').get();
  const setData = setSnap.exists ? (setSnap.data() || {}) : {};
  const ratesSnap = await db.collection('config').doc('commission_rates').get();
  out.settings = {
    exists: setSnap.exists,
    keys: Object.keys(setData),
    commission_rates: setData.commission_rates || null,
    hasEmployeeConfigKeys: Object.keys(setData).filter((k) => /employ|staff|worker|salary|percent|rate/i.test(k)),
  };
  out.commissionRates = ratesSnap.exists ? (ratesSnap.data() || {}) : null;

  // supplier_accounts
  const saSnap = await db.collection('supplier_accounts').get().catch(() => null);
  out.supplierAccounts = saSnap ? {
    count: saSnap.size,
    withSupplierId: saSnap.docs.filter((d) => !!(d.data() || {}).supplierId).length,
    sampleKeys: saSnap.size ? keysOf(saSnap.docs[0].data()) : [],
  } : null;

  // users
  const usersSnap = await db.collection('users').get();
  const roleCounts = {};
  const staff = [];
  const staffRoles = new Set(['super_admin', 'superadmin', 'cat_manager', 'delivery_mgr', 'accountant', 'bookings_mgr']);
  for (const d of usersSnap.docs) {
    const u = d.data() || {};
    const role = String(u.role || '(empty)');
    inc(roleCounts, role);
    if (staffRoles.has(role)) {
      staff.push({
        uidTail: d.id.slice(-5),
        role,
        hasName: !!(u.name || u.displayName),
        name: u.name || u.displayName || null,
        hasPhone: !!u.phone,
        phoneTail: tail(u.phone),
        assignedCategory: u.assignedCategory || null,
        active: u.active !== false,
        isTemporary: u.isTemporary === true,
      });
    }
  }
  out.users = { total: usersSnap.size, roleCounts, staffCount: staff.length, staff };

  // admins
  const adminsSnap = await db.collection('admins').get();
  out.admins = adminsSnap.docs.map((d) => {
    const a = d.data() || {};
    const uSnap = usersSnap.docs.find((x) => x.id === d.id);
    const u = uSnap ? (uSnap.data() || {}) : {};
    return {
      uidTail: d.id.slice(-5),
      role: a.role || '',
      assignedCategory: a.assignedCategory || null,
      inUsers: !!uSnap,
      userRole: uSnap ? (u.role || '') : null,
      name: a.name || u.name || u.displayName || null,
    };
  });

  // products
  const productsSnap = await db.collection('products').get();
  let pWithSupId = 0, pWithSupName = 0, pWithCost = 0;
  const pSupplierValues = {};
  const prodById = {};
  for (const d of productsSnap.docs) {
    const p = d.data() || {};
    if (p.supplierId) pWithSupId++;
    if (p.supplierName) pWithSupName++;
    if (num(p.costPrice || p.cost || p.purchasePrice) > 0) pWithCost++;
    inc(pSupplierValues, p.supplierId ? 'has_supplierId' : (p.supplier ? 'only_supplier_field' : '(none)'));
    if (p.supplierId) prodById[String(p.supplierId)] = (prodById[String(p.supplierId)] || 0) + 1;
  }
  out.products = {
    total: productsSnap.size,
    withSupplierId: pWithSupId,
    withSupplierName: pWithSupName,
    withCost: pWithCost,
    supplierIdDistinct: Object.keys(prodById).length,
    supplierFieldKinds: pSupplierValues,
    sampleKeys: productsSnap.size ? keysOf(productsSnap.docs[0].data()) : [],
  };

  // orders
  const ordersSnap = await db.collection('orders').get();
  const byStatus = {}, byStage = {}, byWorkflow = {};
  let hasTopItems = 0, hasCatItems = 0, hasBothItems = 0, hasDeliveredAt = 0, hasCompletedAt = 0, hasSupplierOnTop = 0, hasSupplierOnCat = 0;
  let missedByStatusOnly = 0;
  const deliveredSamples = [];
  let deliveredCount = 0;
  const itemKeyCounts = {};
  const catItemKeyCounts = {};
  const supplierIdOnItems = { top: {}, cat: {} };

  const extractSupplier = (it, field) => {
    const sid = String((it && (it.supplierId || it.supplier)) || '').trim();
    if (sid) supplierIdOnItems[field][sid] = (supplierIdOnItems[field][sid] || 0) + 1;
    return sid;
  };

  for (const d of ordersSnap.docs) {
    const o = d.data() || {};
    const st = String(o.status || '').toLowerCase();
    const fs = String(o.fulfillmentStage || '').toLowerCase();
    const ws = String(o.workflowStatus || '').toLowerCase();
    inc(byStatus, st); inc(byStage, fs); inc(byWorkflow, ws);
    const topItems = Array.isArray(o.items) ? o.items : [];
    const cats = (o.categories && typeof o.categories === 'object') ? o.categories : {};
    const catItems = [];
    for (const k of Object.keys(cats)) {
      const c = cats[k];
      if (c && Array.isArray(c.items)) for (const it of c.items) catItems.push(it);
    }
    if (topItems.length) hasTopItems++;
    if (catItems.length) hasCatItems++;
    if (topItems.length && catItems.length) hasBothItems++;
    if (o.deliveredAt) hasDeliveredAt++;
    if (o.completedAt) hasCompletedAt++;
    if (topItems.some((it) => extractSupplier(it, 'top'))) hasSupplierOnTop++;
    if (catItems.some((it) => extractSupplier(it, 'cat'))) hasSupplierOnCat++;
    for (const it of topItems.slice(0, 3)) for (const k of keysOf(it)) inc(itemKeyCounts, k);
    for (const it of catItems.slice(0, 3)) for (const k of keysOf(it)) inc(catItemKeyCounts, k);

    const deliveredSignal = ['delivered', 'completed'].includes(st) || ['delivered', 'completed'].includes(fs) || ['delivered', 'completed'].includes(ws) || !!o.deliveredAt;
    if (!deliveredSignal) continue;
    deliveredCount++;
    const statusOnly = ['delivered', 'completed'].includes(st);
    if (!statusOnly) missedByStatusOnly++;
    if (deliveredSamples.length < 25) {
      const top3 = topItems.slice(0, 3).map((it) => ({
        keys: keysOf(it),
        productIdTail: String(it.productId || it.id || '').slice(-8),
        qty: num(it.qty || it.quantity) || 1,
        costPrice: num(it.costPrice || it.cost || it.purchasePrice),
        supplierId: it.supplierId || it.supplier || null,
        supplierName: it.supplierName || null,
      }));
      const cat3 = catItems.slice(0, 3).map((it) => ({
        productIdTail: String(it.productId || it.id || '').slice(-8),
        qty: num(it.qty || it.quantity) || 1,
        costPrice: num(it.costPrice || it.cost || it.purchasePrice),
        supplierId: it.supplierId || it.supplier || null,
        supplierName: it.supplierName || null,
      }));
      deliveredSamples.push({
        idTail: d.id.slice(-8),
        status: st, fulfillmentStage: fs, workflowStatus: ws,
        createdAt: iso(o.createdAt), deliveredAt: iso(o.deliveredAt), completedAt: iso(o.completedAt), updatedAt: iso(o.updatedAt),
        total: num(o.total),
        topItemsCount: topItems.length, catItemsCount: catItems.length,
        statusCountsAsCompletedInApp: statusOnly,
        top3, cat3,
        catKeys: Object.keys(cats),
      });
    }
  }
  out.orders = {
    total: ordersSnap.size,
    byStatus, byStage, byWorkflow,
    hasTopItems, hasCatItems, hasBothItems, hasDeliveredAt, hasCompletedAt,
    hasSupplierOnTop, hasSupplierOnCat,
    deliveredSignalCount: deliveredCount,
    missedByAppStatusFilter: missedByStatusOnly,
    itemKeyCounts, catItemKeyCounts,
    supplierIdOnItems,
    samples: deliveredSamples,
  };

  // transactions
  const txSnap = await db.collection('transactions').get();
  const txByType = {}, txByRole = {}, txByStatus = {};
  const txSamples = [];
  for (const d of txSnap.docs) {
    const t = d.data() || {};
    inc(txByType, t.type); inc(txByRole, t.userRole); inc(txByStatus, t.status);
    if (txSamples.length < 30 && (['supplier_due', 'supplier_debt', 'paid', 'advance', 'salary', 'deduction'].includes(String(t.type || '')) || t.supplierId)) {
      txSamples.push({
        idTail: d.id.slice(-6),
        type: t.type || '', userRole: t.userRole || '', status: t.status || '',
        amount: num(t.amount),
        userIdTail: String(t.userId || '').slice(-5),
        userName: t.userName || null,
        supplierId: t.supplierId || null,
        supplierName: t.supplierName || null,
        orderIdsCount: Array.isArray(t.orderIds) ? t.orderIds.length : 0,
        orderIdTail: String(t.orderId || '').slice(-6),
        reason: String(t.reason || '').slice(0, 80),
        createdAt: iso(t.createdAt),
      });
    }
  }
  out.transactions = { total: txSnap.size, byType: txByType, byRole: txByRole, byStatus: txByStatus, samples: txSamples };

  // commissions
  const commSnap = await db.collection('commissions').get();
  const commByStatus = {}, commByRole = {};
  const commSamples = [];
  let commZeroEmployee = 0;
  for (const d of commSnap.docs) {
    const c = d.data() || {};
    inc(commByStatus, c.status); inc(commByRole, c.employeeRole);
    if (!c.employeeId && !c.userId) commZeroEmployee++;
    if (commSamples.length < 6) {
      commSamples.push({
        idTail: d.id.slice(-6),
        status: c.status || '',
        employeeIdTail: String(c.employeeId || c.userId || '').slice(-5),
        employeeName: c.employeeName || c.userName || null,
        employeeRole: c.employeeRole || '',
        amount: num(c.amount || c.commissionAmount),
        type: c.type || '',
        createdAt: iso(c.createdAt),
        earnedAt: iso(c.earnedAt),
      });
    }
  }
  out.commissions = { total: commSnap.size, byStatus: commByStatus, byRole: commByRole, zeroEmployee: commZeroEmployee, samples: commSamples };

  // receipts
  const recSnap = await db.collection('receipts').limit(500).get();
  const recByStatus = {};
  for (const d of recSnap.docs) inc(recByStatus, (d.data() || {}).status);
  out.receipts = { totalSampled: recSnap.size, byStatus: recByStatus };

  console.log('=====DIAG_ACCOUNTANT_START=====');
  console.log(JSON.stringify(out, null, 2));
  console.log('=====DIAG_ACCOUNTANT_END=====');
  process.exit(0);
})().catch((e) => { console.error('DIAG_FATAL', e && e.stack ? e.stack : e); process.exit(1); });
