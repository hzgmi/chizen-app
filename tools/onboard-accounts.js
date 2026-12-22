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
const { FieldValue } = admin.firestore;

const normPhone = (v) => {
  let s = String(v == null ? '' : v).replace(/\D/g, '');
  if (s.startsWith('00967')) s = s.slice(5);
  else if (s.startsWith('967') && s.length > 9) s = s.slice(3);
  if (s.startsWith('0') && s.length > 9) s = s.slice(1);
  return s;
};
const tail = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(-3);
const supIdOf = (s) => String(s && (s.id || s.supplierId || s.value) || '').trim();

(async () => {
  const raw = String(process.env.ONBOARD_PAYLOAD || '').trim();
  if (!raw) throw new Error('ONBOARD_PAYLOAD is not set');
  const payload = JSON.parse(raw);
  const items = Array.isArray(payload.suppliers) ? payload.suppliers : [];
  const cfg = await db.collection('config').doc('suppliers').get();
  const list = cfg.exists ? (cfg.data().list || []) : [];
  const supMap = new Map();
  for (const rawSup of list) {
    const s = rawSup || {};
    const id = supIdOf(s);
    if (id && !supMap.has(id)) supMap.set(id, s);
  }

  const results = [];
  for (const item of items) {
    const supplierId = String(item.supplierId || '').trim();
    const sup = supMap.get(supplierId);
    if (!sup) {
      results.push({ supplierId, action: 'error', error: 'supplier_not_found' });
      continue;
    }
    const password = String(item.password || '');
    if (password.length < 10) {
      results.push({ supplierId, action: 'error', error: 'password_too_short' });
      continue;
    }
    const phone = normPhone(item.phone || sup.phone);
    if (phone.length < 6) {
      results.push({ supplierId, action: 'error', error: 'invalid_phone' });
      continue;
    }
    const loginEmail = phone + '@supplier.chizen.app';

    // Do not touch a supplier that already has a mapped account.
    const mapped = await db.collection('supplier_accounts').where('supplierId', '==', supplierId).limit(1).get();
    if (!mapped.empty) {
      results.push({ supplierId, action: 'skipped_exists', uid: mapped.docs[0].id, phoneTail: tail(phone) });
      continue;
    }

    let uid = '';
    let created = false;
    try {
      const u = await admin.auth().getUserByEmail(loginEmail);
      uid = u.uid;
    } catch (e) {
      if (e && e.code === 'auth/user-not-found') {
        const u = await admin.auth().createUser({
          email: loginEmail,
          password: password,
          displayName: String(sup.name || ''),
          disabled: false,
        });
        uid = u.uid;
        created = true;
      } else {
        results.push({ supplierId, action: 'error', error: (e && e.code) || 'auth_lookup_failed' });
        continue;
      }
    }

    if (!created) {
      try {
        await admin.auth().updateUser(uid, {
          password: password,
          displayName: String(sup.name || ''),
          disabled: false,
        });
      } catch (e) {
        results.push({ supplierId, action: 'error', error: (e && e.code) || 'auth_update_failed' });
        continue;
      }
    }

    const acctRef = db.collection('supplier_accounts').doc(uid);
    let conflict = false;
    try {
      const existing = await acctRef.get();
      if (existing.exists && String((existing.data() || {}).supplierId || '') !== supplierId) {
        conflict = true;
      }
    } catch (_) { /* treated as new doc */ }

    if (conflict) {
      if (created) { try { await admin.auth().deleteUser(uid); } catch (_) {} }
      results.push({ supplierId, action: 'error', error: 'email_mapped_to_another_supplier' });
      continue;
    }

    try {
      await acctRef.set({
        uid: uid,
        supplierId: supplierId,
        email: loginEmail,
        phone: phone,
        loginEmail: loginEmail,
        active: true,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        createdBy: 'onboarding-script',
      }, { merge: true });
    } catch (e) {
      if (created) { try { await admin.auth().deleteUser(uid); } catch (_) {} }
      results.push({ supplierId, action: 'error', error: 'firestore_write_failed' });
      continue;
    }

    results.push({ supplierId, action: created ? 'created' : 'updated', uid, phoneTail: tail(phone) });
  }

  const summary = {
    total: items.length,
    created: results.filter((r) => r.action === 'created').length,
    updated: results.filter((r) => r.action === 'updated').length,
    skipped: results.filter((r) => r.action === 'skipped_exists').length,
    errors: results.filter((r) => r.action === 'error').length,
  };
  console.log('=====ONBOARD_RESULT=====');
  console.log(JSON.stringify({ summary, results }, null, 2));
  console.log('=====END_RESULT=====');
  process.exit(0);
})().catch((e) => { console.error('ONBOARD_FATAL', e && e.stack ? e.stack : e); process.exit(1); });
