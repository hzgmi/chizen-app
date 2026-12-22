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
const tail = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(-3);

(async () => {
  const password = String(process.env.SUPPLIER_PASSWORD || '');
  if (password.length < 6) throw new Error('SUPPLIER_PASSWORD too short');
  const snap = await db.collection('supplier_accounts').get();
  const results = [];
  for (const d of snap.docs) {
    const a = d.data() || {};
    const uid = d.id;
    try {
      const u = await admin.auth().getUser(uid);
      await admin.auth().updateUser(uid, { password, disabled: false });
      const u2 = await admin.auth().getUser(uid);
      results.push({
        uid,
        supplierId: a.supplierId || '',
        phoneTail: tail(a.phone),
        action: 'password_updated',
        disabled: !!u2.disabled,
        email: u2.email || '',
      });
    } catch (e) {
      results.push({ uid, supplierId: a.supplierId || '', phoneTail: tail(a.phone), action: 'error', error: (e && e.code) || 'unknown' });
    }
  }
  console.log('=====RESET_RESULT=====');
  console.log(JSON.stringify({
    summary: {
      total: results.length,
      updated: results.filter((r) => r.action === 'password_updated').length,
      errors: results.filter((r) => r.action === 'error').length,
    },
    results,
  }, null, 2));
  console.log('=====END_RESULT=====');
  process.exit(0);
})().catch((e) => { console.error('RESET_FATAL', e && e.stack ? e.stack : e); process.exit(1); });
