'use strict';

/*
 * CHIZEN — حلقة التشغيل الذاتية (بدون أي مستمع دائم)
 * ----------------------------------------------------
 * GitHub لا يضمن تشغيل cron في وقته (وقد يتأخر ساعات أو لا يعمل إطلاقاً).
 * لذلك بعد كل إرسال ناجح ننتظر حتى بداية الدقيقة الخمسية التالية ثم نُطلق
 * تشغيلاً جديداً عبر repository_dispatch. النتيجة: إرسال كل 5 دقائق بالضبط
 * دون أي جهاز يعمل، ودون الحاجة إلى Termux أو مستمع.
 *
 * الحماية من التكرار: كل تشغيل يحاول "حجز" الفترة في مستند
 * `config/push_chain` داخل Firestore داخل معاملة (transaction).
 * فقط التشغيل الذي ينجح في الحجز هو الذي يُطلق التشغيل التالي،
 * وبذلك لا تتراكم سلاسل متوازية.
 *
 * المتغيرات:
 *   FIREBASE_SERVICE_ACCOUNT  (مطلوب)
 *   CHAIN_SLOT_SECONDS        (افتراضي 300 = 5 دقائق)
 *   CHAIN_WAIT                (1 = انتظر حتى الفترة التالية، 0 = اختبر فوراً)
 */

const admin = require('firebase-admin');

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'cheezan-app';
const SLOT_MS = Math.max(60, Number(process.env.CHAIN_SLOT_SECONDS || 300)) * 1000;
const SHOULD_WAIT = !/^(0|false|no)$/i.test(String(process.env.CHAIN_WAIT || '1'));
// إن كان التشغيل الحالي بسبب push: لا ننتظر ولا نُطلق سلسلة إن كانت السلسلة حيّة
const REQUIRE_STALE_MS = Math.max(0, Number(process.env.CHAIN_REQUIRE_STALE_SEC || 0)) * 1000;
const LEAD_MS = 8000; // نُطلق قبل الحدود بثوانٍ حتى يبدأ التشغيل التالي في وقته

function initAdmin() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is required');
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  const json = JSON.parse(text);
  admin.initializeApp({ credential: admin.credential.cert(json), projectId: PROJECT_ID });
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, ms)); });
}

async function main() {
  initAdmin();
  const db = admin.firestore();
  const FieldValue = admin.firestore.FieldValue;
  const ref = db.collection('config').doc('push_chain');

  // تشغيل بسبب push (ليس له علاقة بالجدولة): لا نُضيِّع 5 دقائق إن كانت السلسلة حيّة
  if (REQUIRE_STALE_MS > 0) {
    const snap = await ref.get();
    const last = snap.exists ? Number(snap.get('lastDispatchMs') || 0) : 0;
    const gap = Date.now() - last;
    if (last && gap < REQUIRE_STALE_MS) {
      console.log('[chain] alive (last dispatch', Math.round(gap / 1000), 's ago) — no need to start a chain');
      console.log('CHAIN_CLAIM=0');
      return;
    }
  }

  // الفترة القادمة (بداية دقيقة قابلة للقسمة على 5)
  const now = Date.now();
  const nextSlot = Math.ceil((now + 2000) / SLOT_MS) * SLOT_MS;

  if (SHOULD_WAIT) {
    const wait = nextSlot - LEAD_MS - Date.now();
    console.log('[chain] next slot', new Date(nextSlot).toISOString(), '| waiting', Math.round(wait / 1000), 's');
    await sleep(wait);
  }

  // حجز الفترة داخل معاملة: يضمن إطلاق سلسلة واحدة فقط
  const claimed = await db.runTransaction(async function (tx) {
    const snap = await tx.get(ref);
    const last = snap.exists ? Number(snap.get('lastDispatchMs') || 0) : 0;
    const gap = Date.now() - last;
    if (gap < SLOT_MS * 0.75) {
      console.log('[chain] slot already claimed', Math.round(gap / 1000), 's ago — stopping this chain');
      return false;
    }
    tx.set(ref, {
      lastDispatchMs: Date.now(),
      lastDispatchAt: FieldValue.serverTimestamp(),
      lastSlot: nextSlot,
      lastRunId: String(process.env.GITHUB_RUN_ID || ''),
      source: String(process.env.GITHUB_EVENT_NAME || 'local')
    }, { merge: true });
    return true;
  });

  if (!claimed) {
    console.log('CHAIN_CLAIM=0');
    return;
  }

  console.log('[chain] slot claimed — dispatching next run');
  console.log('CHAIN_CLAIM=1');
}

main().then(function () {
  process.exit(0);
}).catch(function (err) {
  console.error('[chain] failed:', err && err.stack ? err.stack : err);
  // لا نُفشل التشغيل بسبب الحلقة؛ الإرسال نفسه تم بنجاح
  process.exit(0);
});
