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
const tail = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(-3);
const domainOf = (e) => {
  const s = String(e || '').trim().toLowerCase();
  const i = s.indexOf('@');
  return i >= 0 ? s.slice(i + 1) : '';
};
const supIdOf = (s) => String(s && (s.id || s.supplierId || s.value) || '').trim();
const STAFF_ROLES = ['super_admin', 'superadmin', 'cat_manager', 'delivery_mgr', 'accountant', 'bookings_mgr'];

(async () => {
  const out = { generatedAt: new Date().toISOString() };

  const stateSnap = await db.collection('supplier_api').doc('state').get();
  out.workerState = stateSnap.exists ? {
    version: stateSnap.data().version || '',
    stopped: stateSnap.data().stopped === true,
    aliveAt: ts(stateSnap.data().aliveAt),
    startedAt: ts(stateSnap.data().startedAt),
    stopReason: stateSnap.data().stopReason || '',
  } : null;

  const cfgSnap = await db.collection('config').doc('suppliers').get();
  const list = cfgSnap.exists ? (cfgSnap.data().list || []) : [];
  out.configSuppliers = list.map((raw) => ({ id: supIdOf(raw), name: raw && raw.name, phoneTail: tail(raw && raw.phone) }));
  out.configSuppliersCount = list.length;

  const acctSnap = await db.collection('supplier_accounts').get();
  out.supplierAccounts = [];
  for (const d of acctSnap.docs) {
    const a = d.data() || {};
    let auth = { exists: false };
    try {
      const u = await admin.auth().getUser(d.id);
      auth = { exists: true, disabled: !!u.disabled, lastSignIn: u.metadata && u.metadata.lastSignInTime, emailDomain: domainOf(u.email) };
    } catch (e) { auth = { exists: false, code: e && e.code ? e.code : 'unknown' }; }
    out.supplierAccounts.push({ uid: d.id, supplierId: a.supplierId || '', active: a.active !== false, phoneTail: tail(a.phone), auth });
  }

  const reqSnap = await db.collection('supplier_access_requests').limit(50).get();
  out.accessRequests = reqSnap.docs.map((d) => ({ uid: d.id, supplierId: d.data().supplierId || '', status: d.data().status || 'pending' }));

  // staff users (masked)
  out.staff = [];
  const seen = new Set();
  for (const role of STAFF_ROLES) {
    const snap = await db.collection('users').where('role', '==', role).get();
    for (const d of snap.docs) {
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      const u = d.data() || {};
      let auth = { exists: false };
      try {
        const a = await admin.auth().getUser(d.id);
        auth = { exists: true, disabled: !!a.disabled, lastSignIn: a.metadata && a.metadata.lastSignInTime, emailDomain: domainOf(a.email), phoneTail: tail(a.phoneNumber || u.phone) };
      } catch (e) { auth = { exists: false, code: e && e.code ? e.code : 'unknown' }; }
      out.staff.push({ uid: d.id, role, assignedCategory: u.assignedCategory || null, isTemporary: u.isTemporary === true, hasAuth: auth.exists, disabled: auth.disabled === true, lastSignIn: auth.lastSignIn || null, emailDomain: auth.emailDomain || '', phoneTail: auth.phoneTail || '' });
    }
  }
  out.staffCount = out.staff.length;

  // admins docs (masked)
  const admSnap = await db.collection('admins').get();
  out.adminDocs = [];
  for (const d of admSnap.docs) {
    const a = d.data() || {};
    let hasAuth = false;
    try { await admin.auth().getUser(d.id); hasAuth = true; } catch (_) {}
    out.adminDocs.push({ uid: d.id, role: a.role || '', assignedCategory: a.assignedCategory || null, hasAuth, inUsers: seen.has(d.id) });
  }
  out.adminDocsCount = out.adminDocs.length;

  // aggregate counts only
  out.roleCounts = {};
  for (const role of ['customer', 'super_admin', 'superadmin', 'cat_manager', 'delivery_mgr', 'accountant', 'bookings_mgr']) {
    try {
      const snap = await db.collection('users').where('role', '==', role).limit(5000).get();
      out.roleCounts[role] = snap.size;
    } catch (e) { out.roleCounts[role] = -1; }
  }

  const rpcSnap = await db.collection('notifications').where('type', '==', 'supplier_rpc').limit(100).get();
  out.rpcCount = rpcSnap.size;
  out.rpcByStatus = {};
  out.rpcRecent = [];
  for (const d of rpcSnap.docs) {
    const a = d.data() || {};
    const st = String(a.status || '');
    out.rpcByStatus[st] = (out.rpcByStatus[st] || 0) + 1;
  }
  out.rpcRecent = rpcSnap.docs.slice(0, 10).map((d) => {
    const a = d.data() || {};
    return { id: d.id.slice(-6), op: a.op || '', status: a.status || '', ok: a.ok, code: a.error && a.error.code ? a.error.code : null, createdAt: ts(a.createdAt), completedAt: ts(a.completedAt) };
  });

  console.log('=====DIAG_JSON_START=====');
  console.log(JSON.stringify(out, null, 2));
  console.log('=====DIAG_JSON_END=====');
  process.exit(0);
})().catch((e) => { console.error('DIAG_FATAL', e && e.stack ? e.stack : e); process.exit(1); });
