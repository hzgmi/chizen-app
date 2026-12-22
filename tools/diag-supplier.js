'use strict';
const admin = require('firebase-admin');

function parseServiceAccount(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  try { return JSON.parse(text); } catch (_) {
    return JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
  }
}
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(parseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT)),
    projectId: process.env.FIREBASE_PROJECT_ID || 'cheezan-app',
  });
}
const db = admin.firestore();
const ts = (v) => (v && typeof v.toDate === 'function') ? v.toDate().toISOString() : (v || null);
const normPhone = (v) => {
  let s = String(v == null ? '' : v).replace(/\D/g, '');
  if (s.startsWith('00967')) s = s.slice(5);
  else if (s.startsWith('967') && s.length > 9) s = s.slice(3);
  if (s.startsWith('0') && s.length > 9) s = s.slice(1);
  return s;
};
const loginEmailForPhone = (v) => { const p = normPhone(v); return p ? p + '@supplier.chizen.app' : ''; };
const supIdOf = (s) => String(s && (s.id || s.supplierId || s.value) || '').trim();

(async () => {
  const out = {};

  const stateSnap = await db.collection('supplier_api').doc('state').get();
  out.workerState = stateSnap.exists ? { ...stateSnap.data(), aliveAt: ts(stateSnap.data().aliveAt), stoppedAt: ts(stateSnap.data().stoppedAt), startedAt: ts(stateSnap.data().startedAt) } : null;

  // config suppliers
  const cfgSnap = await db.collection('config').doc('suppliers').get();
  const list = cfgSnap.exists ? (cfgSnap.data().list || []) : [];
  out.configSuppliers = list.map((raw) => ({ id: supIdOf(raw), name: raw && raw.name, phone: raw && raw.phone }));
  out.configSuppliersCount = list.length;

  const supCol = await db.collection('suppliers').get();
  out.suppliersCollection = supCol.docs.map((d) => ({ docId: d.id, id: d.data().id || '', name: d.data().name || '', phone: d.data().phone || '' }));

  // supplier accounts
  const acctSnap = await db.collection('supplier_accounts').get();
  out.supplierAccounts = [];
  for (const d of acctSnap.docs) {
    const a = d.data() || {};
    let authInfo = null;
    try {
      const u = await admin.auth().getUser(d.id);
      authInfo = { email: u.email || '', phoneNumber: u.phoneNumber || '', disabled: !!u.disabled, displayName: u.displayName || '', lastSignIn: u.metadata && u.metadata.lastSignInTime, created: u.metadata && u.metadata.creationTime, providers: (u.providerData || []).map((p) => p.providerId) };
    } catch (e) {
      authInfo = { error: e && e.code ? e.code : String(e) };
    }
    const supplierExists = out.configSuppliers.some((s) => s.id === a.supplierId) || out.suppliersCollection.some((s) => s.id === a.supplierId || s.docId === a.supplierId);
    out.supplierAccounts.push({ uid: d.id, supplierId: a.supplierId || '', active: a.active, phone: a.phone || '', email: a.email || '', loginEmail: a.loginEmail || '', createdAt: ts(a.createdAt), updatedAt: ts(a.updatedAt), supplierFound: supplierExists, auth: authInfo });
  }

  // access requests
  const reqSnap = await db.collection('supplier_access_requests').limit(30).get();
  out.accessRequests = reqSnap.docs.map((d) => {
    const a = d.data() || {};
    return { uid: d.id, supplierId: a.supplierId || '', phone: a.phone || '', email: a.email || '', status: a.status || '', createdAt: ts(a.createdAt) };
  });

  // auth users with supplier synthetic emails
  const allUsers = [];
  let pageToken;
  do {
    const res = await admin.auth().listUsers(1000, pageToken);
    for (const u of res.users) {
      const em = String(u.email || '').toLowerCase();
      if (em.endsWith('@supplier.chizen.app') || out.supplierAccounts.some((a) => a.uid === u.uid)) {
        allUsers.push({ uid: u.uid, email: u.email || '', phoneNumber: u.phoneNumber || '', disabled: !!u.disabled, displayName: u.displayName || '', lastSignIn: u.metadata && u.metadata.lastSignInTime, created: u.metadata && u.metadata.creationTime, providers: (u.providerData || []).map((p) => p.providerId), inSupplierAccounts: out.supplierAccounts.some((a) => a.uid === u.uid) });
      }
    }
    pageToken = res.pageToken;
  } while (pageToken);
  out.authSupplierUsers = allUsers;

  // check expected login emails from supplier phones in config
  out.phoneLoginChecks = [];
  for (const s of out.configSuppliers) {
    if (!s.phone) continue;
    const em = loginEmailForPhone(s.phone);
    if (!em) continue;
    let found = null;
    try {
      const u = await admin.auth().getUserByEmail(em);
      found = { uid: u.uid, email: u.email || '', disabled: !!u.disabled, lastSignIn: u.metadata && u.metadata.lastSignInTime, inSupplierAccounts: out.supplierAccounts.some((a) => a.uid === u.uid) };
    } catch (e) {
      found = { error: e && e.code ? e.code : String(e) };
    }
    out.phoneLoginChecks.push({ supplierId: s.id, supplierName: s.name, phoneRaw: s.phone, normalizedPhone: normPhone(s.phone), loginEmail: em, auth: found });
  }

  // recent supplier rpc notifications
  const rpcSnap = await db.collection('notifications').where('type', '==', 'supplier_rpc').limit(100).get();
  const rpcs = rpcSnap.docs.map((d) => {
    const a = d.data() || {};
    return { id: d.id, op: a.op || '', status: a.status || '', ok: a.ok, error: a.error || null, userId: a.userId || '', client: a.client || '', createdAt: ts(a.createdAt), claimedAt: ts(a.claimedAt), completedAt: ts(a.completedAt), processedBy: a.processedBy || '' };
  });
  rpcs.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  out.rpcRecent = rpcs.slice(0, 25);
  out.rpcCount = rpcs.length;
  out.rpcByStatus = rpcs.reduce((m, r) => { m[r.status] = (m[r.status] || 0) + 1; return m; }, {});

  // recent normal supplier notifications? just count
  const notifSnap = await db.collection('notifications').where('type', '==', 'supplier_stock').limit(5).get();
  out.recentStockNotifications = notifSnap.docs.map((d) => ({ userId: d.data().userId || '', createdAt: ts(d.data().createdAt) }));

  console.log('=====DIAG_JSON_START=====');
  console.log(JSON.stringify(out, null, 2));
  console.log('=====DIAG_JSON_END=====');
  process.exit(0);
})().catch((e) => { console.error('DIAG_FATAL', e && e.stack ? e.stack : e); process.exit(1); });
