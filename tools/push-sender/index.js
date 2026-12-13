'use strict';

/*
 * CHIZEN — Scheduled Web Push sender
 * ----------------------------------
 * Runs from a GitHub Actions cron every 5 minutes (free, public repo).
 * It reads due documents from Firestore `push_queue`, sends them through the
 * Web Push protocol with VAPID, and records the result. It also creates
 * in-app notifications for scheduled announcements and sends one reminder
 * per inactive customer (max once every 7 days).
 *
 * No long-running listener / Termux process is required.
 */

const admin = require('firebase-admin');
const webpush = require('web-push');
const https = require('https');
const crypto = require('crypto');

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'cheezan-app';
const VAPID_PUBLIC = String(process.env.VAPID_PUBLIC_KEY || '').trim();
const VAPID_PRIVATE = String(process.env.VAPID_PRIVATE_KEY || '').trim();
const VAPID_SUBJECT = String(process.env.VAPID_SUBJECT || 'mailto:hazimchat@gmail.com').trim();
const DRY_RUN = /^(1|true|yes)$/i.test(String(process.env.DRY_RUN || ''));
const REALTIME = /^(1|true|yes)$/i.test(String(process.env.REALTIME || ''));
const MAX_SEND = Math.max(1, Number(process.env.MAX_SEND || 200));
const CONCURRENCY = Math.max(1, Math.min(20, Number(process.env.PUSH_CONCURRENCY || 8)));
const MAX_ATTEMPTS = 5;
const RETENTION_DAYS = 7;
const MAX_QUEUE_AGE_HOURS = Math.max(1, Number(process.env.MAX_QUEUE_AGE_HOURS || 36));
const MAX_PER_USER = Math.max(1, Number(process.env.MAX_PER_USER || 5));
const REMINDER_AFTER_DAYS = 3;
const REMINDER_COOLDOWN_DAYS = 7;
const REMINDER_DAILY_MAX = Math.max(1, Number(process.env.REMINDER_DAILY_MAX || 150));

const MARKETING_TYPES = new Set(['welcome', 'returning', 'reminder']);
const ORDER_TYPES = new Set(['order', 'payment', 'payment_verified', 'shipping', 'delivery', 'delivered']);

const EMPLOYEE_ROLES = new Set([
  'super_admin', 'superadmin', 'admin', 'employee',
  'cat_manager', 'delivery_mgr', 'accountant', 'bookings_mgr'
]);

if (!VAPID_PUBLIC || !VAPID_PRIVATE) {
  throw new Error('VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are required');
}
webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);

function initAdmin() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  let credential;
  if (raw) {
    let json;
    try {
      const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
      json = JSON.parse(text);
    } catch (e) {
      throw new Error('FIREBASE_SERVICE_ACCOUNT is not valid JSON/base64');
    }
    credential = admin.credential.cert(json);
  } else {
    credential = admin.credential.applicationDefault();
  }
  admin.initializeApp({ credential: credential, projectId: PROJECT_ID });
}

initAdmin();
const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

// ─── helpers ────────────────────────────────────────────────────────────────

function tsToMs(value) {
  if (!value) return 0;
  if (typeof value === 'number') return value > 0 ? value : 0;
  if (value instanceof Date) return value.getTime();
  if (typeof value.toMillis === 'function') {
    try { return value.toMillis(); } catch (e) { return 0; }
  }
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  if (typeof value === 'string') {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
    const t = Date.parse(value);
    return Number.isNaN(t) ? 0 : t;
  }
  return 0;
}

function firstMs(obj, keys) {
  for (let i = 0; i < keys.length; i++) {
    const ms = tsToMs(obj && obj[keys[i]]);
    if (ms) return ms;
  }
  return 0;
}

function shortError(err) {
  const raw = (err && (err.body || err.message || err)) || 'unknown error';
  return String(raw).replace(/\s+/g, ' ').slice(0, 300);
}

// أي عملية شبكة/قاعدة بيانات قد تتعلق إلى ما لا نهاية (شبكة GitHub أو Google).
// نضع سقفاً زمنياً حتى لا يتجمد المرسل الفوري ويمنع كل الإشعارات اللاحقة.
function withTimeout(promise, ms, label) {
  return new Promise(function (resolve, reject) {
    const timer = setTimeout(function () {
      reject(new Error((label || 'operation') + ' timeout after ' + Math.round(ms / 1000) + 's'));
    }, ms);
    promise.then(function (value) {
      clearTimeout(timer);
      resolve(value);
    }, function (err) {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function dayKey(date) {
  // Yemen is UTC+3 (no DST)
  const yemen = new Date(date.getTime() + 3 * 60 * 60 * 1000);
  return yemen.toISOString().slice(0, 10);
}

function yemenHour(date) {
  return new Date(date.getTime() + 3 * 60 * 60 * 1000).getUTCHours();
}

function displayName(user) {
  const raw = String((user && (user.name || user.displayName)) || '').trim();
  if (!raw || raw.indexOf('@') !== -1) return 'صديقنا';
  return raw.split(/\s+/)[0] || 'صديقنا';
}

const userCache = new Map();

async function getUser(uid) {
  if (userCache.has(uid)) return userCache.get(uid);
  const snap = await db.collection('users').doc(uid).get();
  const data = snap.exists ? snap.data() : null;
  userCache.set(uid, data);
  return data;
}

function subscriptionOf(user) {
  const sub = user && user.webPushSubscription;
  if (!sub || !sub.endpoint || !sub.keys) return null;
  return sub;
}

function fcmTokenOf(user) {
  const token = user && user.fcmToken;
  return typeof token === 'string' && token.trim().length > 20 ? token.trim() : null;
}

function deepLinkOf(item) {
  const data = (item && item.data) || {};
  return String(item.deepLink || data.deepLink || data.url || item.url || 'chizen.html');
}

function isPushDisabled(user) {
  return !!(user && user.notif_prefs && user.notif_prefs.externalDisabled === true);
}

const OFFICIAL_ICON = 'https://hzgmi.github.io/chizen-app/icons/icon-192.png';
const OFFICIAL_BADGE = 'https://hzgmi.github.io/chizen-app/icons/badge-96.png';

// الأيقونة قد تكون إيموجي (مثل 👋) — لا تصلح كرابط؛ نستخدم الشعار الرسمي حينها
function iconUrlOf(item) {
  const v = String((item && item.icon) || '').trim();
  if (/^(https?:)?\/\//i.test(v) || v.charAt(0) === '/' || v.indexOf('data:') === 0) return v;
  return OFFICIAL_ICON;
}

function buildPayload(item) {
  const data = Object.assign({}, item.data || {});
  const deepLink = item.deepLink || data.deepLink || data.url || item.url || 'chizen.html';
  data.url = deepLink;
  if (item.event && !data.event) data.event = item.event;
  if (item.type && !data.type) data.type = item.type;
  const payload = {
    title: item.title || 'CHIZEN',
    body: item.body || item.text || '',
    icon: iconUrlOf(item),
    badge: OFFICIAL_BADGE,
    data: data,
    requireInteraction: item.important === true
  };
  if (item.image) payload.image = item.image;
  return JSON.stringify(payload);
}

async function mark(ref, patch) {
  if (DRY_RUN) return;
  await ref.set(Object.assign({ processedAt: FieldValue.serverTimestamp() }, patch), { merge: true });
}

// إرسال متسلسل لكل مستخدم: يمنع إرسال عدة رسائل متزامنة لنفس الاشتراك
// (بعض خدمات Push ترفض الطلبات المتزامنة لنفس الاشتراك بـ 403).
const sendLocks = new Map();
function withUserLock(key, fn) {
  const prev = sendLocks.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  sendLocks.set(key, run.then(function () {}, function () {}));
  return run;
}

async function createInAppNotification(item, uid) {
  const data = item.data || {};
  const deepLink = item.deepLink || data.deepLink || data.url || null;
  await db.collection('notifications').add({
    userId: uid,
    title: item.title || 'CHIZEN',
    body: item.body || item.text || '',
    type: item.type || 'info',
    event: item.event || data.event || 'scheduled_broadcast',
    icon: item.icon || 'ℹ️',
    important: item.important === true,
    deepLink: deepLink,
    read: false,
    audience: item.audience || 'customer',
    createdAt: FieldValue.serverTimestamp()
  });
}

// ─── queue ──────────────────────────────────────────────────────────────────

async function deliverFcm(item, uid, token, important, attempts) {
  if (DRY_RUN) return 'dry_run';
  // إشعارات الطلب والدفع والتوصيل تُرسل دائماً بأولوية عالية حتى لا يؤجلها وضع Doze
  const highPriority = important || ORDER_TYPES.has(itemType(item));
  try {
    await withTimeout(admin.messaging().send({
      token: token,
      notification: {
        title: item.title || 'CHIZEN',
        body: item.body || item.text || ''
      },
      data: {
        url: deepLinkOf(item),
        type: String(item.type || 'info'),
        event: String(item.event || 'scheduled_broadcast')
      },
      android: {
        priority: highPriority ? 'high' : 'normal',
        ttl: Math.max(0, Number(item.ttl || 86400)) * 1000,
        notification: {
          channelId: 'chizen_alerts_v2',
          sound: 'default',
          imageUrl: item.image || undefined,
          color: '#a855f7',
          visibility: 'public',
          defaultVibrateTimings: true
        }
      },
      apns: highPriority ? {
        headers: { 'apns-priority': '10' },
        payload: { aps: { sound: 'default', 'content-available': 1 } }
      } : undefined
    }), 20000, 'fcm');
    await item.ref.set({
      status: 'sent',
      channel: 'fcm',
      sentAt: FieldValue.serverTimestamp(),
      attempts: attempts,
      lastError: FieldValue.delete(),
      nextAttemptAt: FieldValue.delete()
    }, { merge: true });
    return 'sent';
  } catch (err) {
    const codeRaw = String((err && err.code) || (err && err.errorInfo && err.errorInfo.code) || '');
    const msg = shortError(err);

    // التوكن لم يعد صالحاً (تطبيق أُعيد تثبيته أو حُذف)
    if (/not-registered|invalid-argument|invalid-registration|unregistered|registration-token/i.test(codeRaw + ' ' + msg)) {
      try {
        await db.collection('users').doc(uid).update({
          fcmToken: FieldValue.delete(),
          fcmTokenUpdatedAt: FieldValue.delete()
        });
        userCache.delete(uid);
      } catch (e) { /* ignore */ }
      await item.ref.set({
        status: 'expired',
        attempts: attempts,
        lastError: 'fcm token invalid',
        processedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      return 'expired';
    }

    if (attempts >= MAX_ATTEMPTS) {
      await item.ref.set({
        status: 'failed',
        attempts: attempts,
        lastError: 'FCM: ' + msg,
        processedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      return 'failed';
    }

    const delaySec = Math.min(3600, 60 * Math.pow(2, attempts));
    await item.ref.set({
      status: 'pending',
      attempts: attempts,
      lastError: 'FCM: ' + msg,
      nextAttemptAt: new Date(Date.now() + delaySec * 1000)
    }, { merge: true });
    return 'retry';
  }
}

// رسائل موجّهة لدور (مثل مدير الحجوزات) بدل مستخدم محدد
function roleTargetOf(item) {
  const data = (item && item.data) || {};
  return String(item.targetRole || data.role || data.targetRole || '').trim();
}

async function findRoleRecipients(role, category) {
  const found = new Map();
  for (const col of ['users', 'admins']) {
    try {
      const snap = await db.collection(col).where('role', '==', role).limit(50).get();
      snap.forEach(function (doc) {
        const u = doc.data() || {};
        if (category) {
          const cat = String(u.category || u.cat || '');
          if (cat && cat !== category) return;
        }
        found.set(doc.id, true);
      });
    } catch (e) { /* تجاهل */ }
  }
  return Array.from(found.keys());
}

async function fanOutByRole(item) {
  if (DRY_RUN) {
    console.log('[dry-run] would fan out role item', item.id, '->', roleTargetOf(item));
    return { status: 'dry_run' };
  }
  const role = roleTargetOf(item);
  const category = item.data && item.data.category;
  const ids = await findRoleRecipients(role, category);
  const batch = db.batch();
  let queued = 0;

  for (const uid of ids) {
    const snap = await db.collection('users').doc(uid).get();
    if (!snap.exists) continue;
    const u = snap.data() || {};
    if (!subscriptionOf(u) && !fcmTokenOf(u)) continue;
    const ref = db.collection('push_queue').doc(item.id + '_' + uid);
    batch.set(ref, {
      userId: uid,
      title: item.title || 'CHIZEN',
      body: item.body || item.text || '',
      type: item.type || 'info',
      event: item.event || (item.data && item.data.event) || 'role_broadcast',
      icon: item.icon || null,
      deepLink: item.deepLink || (item.data && (item.data.deepLink || item.data.url)) || null,
      important: item.important === true,
      audience: item.audience || 'staff',
      data: item.data || {},
      status: 'pending',
      fanoutFrom: item.id,
      createdAt: FieldValue.serverTimestamp()
    }, { merge: true });
    queued++;
  }

  if (!queued) {
    await mark(item.ref, { status: 'no_subscription', lastError: 'no subscribed recipients for role ' + role });
    return { status: 'no_subscription' };
  }

  batch.update(item.ref, {
    status: 'fanout',
    fanoutCount: queued,
    processedAt: FieldValue.serverTimestamp()
  });
  await batch.commit();
  return { status: 'fanout' };
}

// قفل ذرّي على عنصر الطابور: يمنع إرسال نفس الإشعار مرتين عند تشغيل
// المرسل الفوري (realtime) وجدولة كل 5 دقائق في نفس اللحظة.
const CLAIM_TTL_MS = 3 * 60000;

async function claimItem(item) {
  if (DRY_RUN) return true;
  try {
    const claimId = crypto.randomUUID();
    return await withTimeout(db.runTransaction(async function (tx) {
      const snap = await tx.get(item.ref);
      if (!snap.exists) return false;
      const d = snap.data() || {};
      if (d.status !== 'pending') return false;
      const claimedAt = tsToMs(d.claimedAt);
      if (d.claimId && claimedAt && Date.now() - claimedAt < CLAIM_TTL_MS) return false;
      tx.set(item.ref, {
        claimId: claimId,
        claimedAt: FieldValue.serverTimestamp()
      }, { merge: true });
      return true;
    }), 15000, 'claim');
  } catch (e) {
    console.error('[claim] failed:', shortError(e));
    return false;
  }
}

async function releaseClaim(item) {
  if (DRY_RUN || !item || !item.ref) return;
  try {
    await item.ref.set({
      claimId: FieldValue.delete(),
      claimedAt: FieldValue.delete()
    }, { merge: true });
  } catch (e) { /* ignore */ }
}

async function processQueueItem(item) {
  const claimed = await claimItem(item);
  if (!claimed) return { status: 'claimed' };

  const uid = item.userId || item.uid || (item.data && item.data.userId);
  if (!uid) {
    if (roleTargetOf(item)) return await fanOutByRole(item);
    await mark(item.ref, { status: 'invalid', lastError: 'missing userId' });
    return { status: 'invalid' };
  }

  const user = await getUser(uid);
  if (!user) {
    await mark(item.ref, { status: 'no_user', lastError: 'user document not found' });
    return { status: 'no_user' };
  }

  const important = item.important === true || item.force === true;
  if (isPushDisabled(user) && !important) {
    await mark(item.ref, { status: 'disabled', lastError: 'external notifications disabled by user' });
    return { status: 'disabled' };
  }

  // Scheduled announcement: create the in-app notification exactly when due
  if (item.createNotification === true && item.notificationCreated !== true) {
    if (!DRY_RUN) {
      await createInAppNotification(item, uid);
      await item.ref.set({ notificationCreated: true }, { merge: true });
    }
    item.notificationCreated = true;
  }

  if (item.deliverPush === false) {
    await mark(item.ref, { status: 'sent', sentAt: FieldValue.serverTimestamp(), channel: 'internal' });
    return { status: 'sent' };
  }

  const subscription = subscriptionOf(user);
  const fcmToken = fcmTokenOf(user);
  if (!subscription && !fcmToken) {
    await mark(item.ref, { status: 'no_subscription', lastError: 'no webPushSubscription / fcmToken on user' });
    return { status: 'no_subscription' };
  }

  if (DRY_RUN) {
    console.log('[dry-run] would push to', uid.slice(-6), '| web:', !!subscription, '| fcm:', !!fcmToken, '|', item.type || 'info', '|', item.title || '');
    return { status: 'dry_run' };
  }

  const attempts = Number(item.attempts || 0) + 1;

  if (subscription) {
    const payload = buildPayload(item);
    try {
      await withTimeout(webpush.sendNotification(subscription, payload, {
        TTL: Number(item.ttl || 86400),
        urgency: important ? 'high' : 'normal'
      }), 20000, 'webpush');
      await item.ref.set({
        status: 'sent',
        channel: 'push',
        sentAt: FieldValue.serverTimestamp(),
        attempts: attempts,
        lastError: FieldValue.delete(),
        nextAttemptAt: FieldValue.delete()
      }, { merge: true });
      return { status: 'sent' };
    } catch (err) {
      const code = Number(err && err.statusCode) || 0;

      // المفتاح تغيّر أو انتهى اشتراك المتصفح: نسلّم عبر FCM (تطبيق الأندرويد) إن أمكن
      if (fcmToken) {
        const viaFcm = await deliverFcm(item, uid, fcmToken, important, attempts);
        if (viaFcm === 'sent') return { status: 'sent_fcm' };
      }

      // VAPID key changed / subscription belongs to an older key:
      // keep the message pending until the client re-subscribes with the new key.
      // 403 may also be a transient per-endpoint rejection, so retry sooner too.
      if (code === 401 || code === 403) {
        if (attempts >= 96) {
          await item.ref.set({
            status: 'failed',
            attempts: attempts,
            lastError: 'HTTP ' + code + ': ' + shortError(err),
            processedAt: FieldValue.serverTimestamp()
          }, { merge: true });
          return { status: 'failed' };
        }
        await item.ref.set({
          status: 'pending',
          attempts: attempts,
          lastError: 'HTTP ' + code + ': ' + shortError(err),
          nextAttemptAt: new Date(Date.now() + (code === 401 ? 15 * 60 * 1000 : 2 * 60 * 1000))
        }, { merge: true });
        return { status: code === 401 ? 'wait_resubscribe' : 'retry_403' };
      }

      // Subscription is gone on this browser: clean it so we stop retrying it.
      if (code === 404 || code === 410) {
        try {
          await db.collection('users').doc(uid).update({
            webPushSubscription: FieldValue.delete(),
            webPushUpdatedAt: FieldValue.delete()
          });
          userCache.delete(uid);
        } catch (e) { /* ignore */ }
        await item.ref.set({
          status: 'expired',
          attempts: attempts,
          lastError: 'push subscription expired',
          processedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        return { status: 'expired' };
      }

      // Permanent client error (bad request, payload too large...)
      if (code >= 400 && code < 500 && code !== 408 && code !== 429) {
        await item.ref.set({
          status: 'failed',
          attempts: attempts,
          lastError: 'HTTP ' + code + ': ' + shortError(err),
          processedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        return { status: 'failed' };
      }

      // Transient failure: retry with backoff.
      if (attempts >= MAX_ATTEMPTS) {
        await item.ref.set({
          status: 'failed',
          attempts: attempts,
          lastError: shortError(err),
          processedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        return { status: 'failed' };
      }

      const delaySec = Math.min(3600, 60 * Math.pow(2, attempts));
      await item.ref.set({
        status: 'pending',
        attempts: attempts,
        lastError: shortError(err),
        nextAttemptAt: new Date(Date.now() + delaySec * 1000)
      }, { merge: true });
      return { status: 'retry' };
    }
  }

  // لا يوجد اشتراك ويب — تطبيق الأندرويد عبر FCM
  return { status: await deliverFcm(item, uid, fcmToken, important, attempts) };
}

function isDue(item) {
  const now = Date.now();
  const scheduled = firstMs(item, ['scheduledAt', 'sendAt', 'scheduledFor']);
  if (scheduled && scheduled > now) return false;
  const retry = firstMs(item, ['nextAttemptAt', 'retryAt']);
  if (retry && retry > now) return false;
  return true;
}

function itemUid(item) {
  return item.userId || item.uid || (item.data && item.data.userId) || '';
}

// الوقت الفعلي للرسالة: وقت الجدولة إن وُجد، وإلا وقت الإنشاء.
// بهذا لا يُعتبر إشعار مجدول لشهر قادم «قديماً» عند وصول موعده.
function itemCreatedAt(item) {
  return firstMs(item, ['scheduledAt', 'createdAt']) || Date.now();
}

function itemType(item) {
  return String(item.type || (item.data && item.data.type) || 'info').toLowerCase();
}

// يمنع إغراق العميل برسائل قديمة/مكررة عند أول تشغيل أو بعد انقطاع.
function selectBatch(items) {
  const byUser = new Map();
  items.forEach(function (item) {
    const uid = itemUid(item);
    if (!byUser.has(uid)) byUser.set(uid, []);
    byUser.get(uid).push(item);
  });

  const selected = [];
  const dropped = [];

  byUser.forEach(function (list) {
    list.sort(function (a, b) { return itemCreatedAt(a) - itemCreatedAt(b); });
    let kept = list.slice();

    // رسائل الترحيب/العودة/التذكير: الأحدث فقط
    const marketing = list.filter(function (x) { return MARKETING_TYPES.has(itemType(x)); });
    if (marketing.length > 1) {
      const latest = marketing[marketing.length - 1];
      marketing.forEach(function (m) {
        if (m !== latest && m.important !== true) dropped.push({ item: m, reason: 'duplicate_marketing' });
      });
      kept = kept.filter(function (x) {
        return !MARKETING_TYPES.has(itemType(x)) || x === latest;
      });
    }

    // نفس النص (نفس الحدث) خلال 10 دقائق: نُبقي الأحدث فقط (يمنع إشعار مكرر)
    const byText = new Map();
    kept.forEach(function (x) {
      const key = itemType(x) + '|' + String(x.title || '').trim();
      if (!byText.has(key)) byText.set(key, []);
      byText.get(key).push(x);
    });
    byText.forEach(function (group) {
      if (group.length < 2) return;
      group.sort(function (a, b) { return itemCreatedAt(a) - itemCreatedAt(b); });
      for (let i = 1; i < group.length; i++) {
        if (itemCreatedAt(group[i]) - itemCreatedAt(group[i - 1]) < 10 * 60000 && group[i].important !== true) {
          dropped.push({ item: group[i - 1], reason: 'duplicate_text' });
          group[i - 1].__drop = true;
        }
      }
    });
    kept = kept.filter(function (x) { return x.__drop !== true; });
    kept.forEach(function (x) { delete x.__drop; });

    // تحديثات الطلب: آخر تحديثين فقط
    const orders = kept.filter(function (x) { return ORDER_TYPES.has(itemType(x)); });
    if (orders.length > 2) {
      const keepOrders = orders.slice(-2);
      orders.forEach(function (o) {
        if (keepOrders.indexOf(o) === -1 && o.important !== true) dropped.push({ item: o, reason: 'stale_order_update' });
      });
      kept = kept.filter(function (x) {
        return !ORDER_TYPES.has(itemType(x)) || keepOrders.indexOf(x) !== -1 || x.important === true;
      });
    }

    // سقف عام لكل مستخدم في الدورة الواحدة
    if (kept.length > MAX_PER_USER) {
      const keep = kept.slice(-MAX_PER_USER);
      kept.forEach(function (x) {
        if (keep.indexOf(x) === -1 && x.important !== true) dropped.push({ item: x, reason: 'per_user_cap' });
      });
      kept = keep;
    }

    kept.forEach(function (x) { selected.push(x); });
  });

  selected.sort(function (a, b) { return itemCreatedAt(a) - itemCreatedAt(b); });
  return { selected: selected, dropped: dropped };
}

async function processQueue() {
  const snap = await db.collection('push_queue')
    .where('status', '==', 'pending')
    .limit(Math.max(500, MAX_SEND))
    .get();

  const now = Date.now();
  const ageCutoff = now - MAX_QUEUE_AGE_HOURS * 3600000;
  const due = [];
  const stale = [];

  snap.forEach(function (doc) {
    const item = Object.assign({ id: doc.id, ref: doc.ref }, doc.data());
    if (!isDue(item)) return;
    if (itemCreatedAt(item) < ageCutoff) { stale.push(item); return; }
    due.push(item);
  });

  // لا نرسل إشعارات قديمة متراكمة من فترات انقطاع المستمع
  for (const item of stale) {
    if (item.important === true) { due.push(item); continue; }
    await mark(item.ref, { status: 'expired_stale', lastError: 'older than ' + MAX_QUEUE_AGE_HOURS + 'h' });
  }

  const picked = selectBatch(due);
  for (const drop of picked.dropped) {
    await mark(drop.item.ref, { status: 'skipped_duplicate', lastError: drop.reason });
  }

  const batch = picked.selected.slice(0, MAX_SEND);
  const counts = {};
  let cursor = 0;

  async function worker() {
    while (cursor < batch.length) {
      const item = batch[cursor++];
      let result;
      try {
        result = await withUserLock(itemUid(item) || item.id, function () { return processQueueItem(item); });
      } catch (e) {
        console.error('[queue] item failed:', item.id, shortError(e));
        await releaseClaim(item);
        result = { status: 'error' };
      }
      counts[result.status] = (counts[result.status] || 0) + 1;
    }
  }

  const workers = [];
  for (let i = 0; i < Math.min(CONCURRENCY, batch.length); i++) workers.push(worker());
  await Promise.all(workers);

  counts.stale = (counts.stale || 0) + stale.length;
  counts.skipped_duplicate = (counts.skipped_duplicate || 0) + picked.dropped.length;

  return { scanned: snap.size, due: due.length, processed: batch.length, counts: counts };
}

// ─── automatic reminders ────────────────────────────────────────────────────

async function runReminders() {
  const now = new Date();
  const hour = yemenHour(now);
  if (hour < 9 || hour > 20) return { skipped: 'outside_daytime_window' };

  const today = dayKey(now);
  const stateRef = db.collection('config').doc('push_jobs');
  const state = await stateRef.get();
  if (state.exists && state.data().reminderDate === today) {
    return { skipped: 'already_ran_today' };
  }

  const snap = await db.collection('users').limit(2000).get();
  const activeCutoff = Date.now() - REMINDER_AFTER_DAYS * 86400000;
  const reminderCutoff = Date.now() - REMINDER_COOLDOWN_DAYS * 86400000;
  const targets = [];

  snap.forEach(function (doc) {
    const u = doc.data();
    if (!subscriptionOf(u)) return;
    if (isPushDisabled(u)) return;
    if (EMPLOYEE_ROLES.has(String(u.role || '').toLowerCase())) return;
    if (!u.email && !u.phone) return;

    const lastActive = firstMs(u, ['lastActiveAt', 'lastSeen', 'lastActiveDate', 'updatedAt', 'createdAt']);
    if (!lastActive || lastActive > activeCutoff) return;

    const lastReminder = firstMs(u, ['lastReminderPushAt', 'lastReminderAt']);
    if (lastReminder && lastReminder > reminderCutoff) return;

    targets.push({ id: doc.id, user: u, lastActive: lastActive });
  });

  targets.sort(function (a, b) { return a.lastActive - b.lastActive; });
  const chosen = targets.slice(0, REMINDER_DAILY_MAX);

  if (DRY_RUN) {
    console.log('[dry-run] reminders eligible:', targets.length, '| would send:', chosen.length);
    return { dryRun: true, eligible: targets.length, selected: chosen.length };
  }

  // Reserve today before sending so overlapping runs cannot duplicate.
  await stateRef.set({
    reminderDate: today,
    reminderStartedAt: FieldValue.serverTimestamp()
  }, { merge: true });

  let queued = 0;
  for (const target of chosen) {
    const name = displayName(target.user);
    try {
      await db.collection('push_queue').add({
        userId: target.id,
        title: '👋 اشتقنا لك يا ' + name,
        body: 'لدينا عروض جديدة ومنتجات مختارة تنتظرك في CHIZEN 🛍️',
        type: 'reminder',
        event: 'reminder',
        icon: '👋',
        status: 'pending',
        audience: 'customer',
        createNotification: true,
        scheduledAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp()
      });
      await db.collection('users').doc(target.id).update({
        lastReminderPushAt: FieldValue.serverTimestamp()
      });
      queued++;
    } catch (e) {
      console.error('[reminder] failed for', target.id.slice(-6), shortError(e));
    }
  }

  return { eligible: targets.length, selected: chosen.length, queued: queued };
}

// ─── retention ──────────────────────────────────────────────────────────────

async function cleanupOldQueue() {
  if (DRY_RUN) return 0;
  const cutoff = Date.now() - RETENTION_DAYS * 86400000;
  const statuses = ['sent', 'expired', 'expired_stale', 'failed', 'disabled', 'no_subscription', 'no_user', 'invalid', 'skipped_duplicate', 'fanout'];
  let deleted = 0;

  for (const status of statuses) {
    let snap;
    try {
      snap = await db.collection('push_queue').where('status', '==', status).limit(200).get();
    } catch (e) { continue; }

    const batch = db.batch();
    let n = 0;
    snap.forEach(function (doc) {
      const q = doc.data();
      const t = firstMs(q, ['processedAt', 'sentAt', 'createdAt']);
      if (t && t < cutoff) {
        batch.delete(doc.ref);
        n++;
      }
    });
    if (n) {
      await batch.commit();
      deleted += n;
    }
  }
  return deleted;
}

// ─── realtime listener ──────────────────────────────────────────────────────
// يعمل داخل مهمة GitHub Actions طويلة العمر: يستمع لمجموعة push_queue عبر
// Firestore onSnapshot ويرسل الإشعار فور إنشائه (تأخير أقل من ثانية) بدل
// انتظار جدولة كل 5 دقائق، مع نبضة حياة وسلسلة إعادة تشغيل ذاتية.

function reqLog() {
  console.log.apply(console, ['[rt]'].concat([].slice.call(arguments)));
}

function dispatchContinuation(reason) {
  const token = String(process.env.GH_TOKEN || '').trim();
  const repo = String(process.env.GITHUB_REPOSITORY || '').trim();
  if (!token || !repo) {
    reqLog('continuation skipped (missing GH_TOKEN/GITHUB_REPOSITORY)');
    return Promise.resolve(false);
  }
  return new Promise(function (resolve) {
    const body = JSON.stringify({ event_type: 'realtime' });
    const req = https.request({
      hostname: 'api.github.com',
      path: '/repos/' + repo + '/dispatches',
      method: 'POST',
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': 'Bearer ' + token,
        'User-Agent': 'chizen-push-realtime',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    }, function (res) {
      let out = '';
      res.on('data', function (c) { out += c; });
      res.on('end', function () {
        reqLog('continuation dispatch', reason, '-> http', res.statusCode, out.slice(0, 120));
        resolve(res.statusCode === 204);
      });
    });
    req.on('error', function (e) {
      reqLog('continuation dispatch error:', shortError(e));
      resolve(false);
    });
    req.setTimeout(15000, function () { req.destroy(new Error('dispatch timeout')); });
    req.write(body);
    req.end();
  });
}

const LEASE_ALIVE_MS = 2 * 60000;

async function acquireRealtimeLease(runId) {
  const ref = db.collection('config').doc('push_chain');
  try {
    return await withTimeout(db.runTransaction(async function (tx) {
      const snap = await tx.get(ref);
      const d = snap.exists ? (snap.data() || {}) : {};
      const last = tsToMs(d.realtimeAt);
      const alive = last && (Date.now() - last) < LEASE_ALIVE_MS && d.realtimeStopped !== true;
      if (alive && d.realtimeRunId !== runId) return false;
      tx.set(ref, {
        realtimeRunId: runId,
        realtimeAt: FieldValue.serverTimestamp(),
        realtimeStartedAt: FieldValue.serverTimestamp(),
        realtimeStopped: false
      }, { merge: true });
      return true;
    }), 15000, 'lease');
  } catch (e) {
    reqLog('lease failed:', shortError(e));
    return false;
  }
}

async function runRealtime() {
  const runId = crypto.randomUUID();
  const budgetMinutes = Math.max(5, Number(process.env.RT_MAX_MINUTES || 340));
  const budgetMs = budgetMinutes * 60000;

  if (!(await acquireRealtimeLease(runId))) {
    reqLog('another realtime sender is alive — exiting');
    return;
  }

  reqLog('started', runId.slice(0, 8), '| budget', budgetMinutes, 'min');

  const stateRef = db.collection('config').doc('push_chain');
  const inflight = new Set();
  let listener = null;
  let finishing = false;
  let lastPulseOk = Date.now();
  const timers = [];

  async function pulse() {
    try {
      await withTimeout(stateRef.set({
        realtimeAt: FieldValue.serverTimestamp(),
        realtimeRunId: runId,
        realtimeStopped: false
      }, { merge: true }), 12000, 'pulse');
      lastPulseOk = Date.now();
    } catch (e) {
      reqLog('pulse failed:', shortError(e));
    }
  }

  async function processDoc(ref) {
    const snap = await withTimeout(ref.get(), 15000, 'doc.get');
    if (!snap.exists) return;
    const data = snap.data() || {};
    if (data.status !== 'pending' || !isDue(data)) return;
    const item = Object.assign({ id: snap.id, ref: ref }, data);
    try {
      const result = await withUserLock(itemUid(item) || item.id, function () { return processQueueItem(item); });
      if (result && result.status && result.status !== 'claimed') {
        reqLog('item', snap.id.slice(-6), '->', result.status);
      }
    } catch (e) {
      reqLog('item error', snap.id.slice(-6), shortError(e));
      await releaseClaim(item);
    }
  }

  function scheduleDoc(ref) {
    const id = ref.id;
    if (inflight.has(id)) return;
    inflight.add(id);
    processDoc(ref).catch(function (e) { reqLog('doc fail', shortError(e)); })
      .then(function () { inflight.delete(id); });
  }

  async function sweep(label) {
    try {
      const r = await withTimeout(processQueue(), 30000, 'sweep');
      if (r.processed || (r.counts && Object.keys(r.counts).length)) {
        reqLog('sweep', label, JSON.stringify(r));
      }
      return r;
    } catch (e) {
      reqLog('sweep failed', label, shortError(e));
      return null;
    }
  }

  async function finish(reason) {
    if (finishing) return;
    finishing = true;
    reqLog('finishing:', reason);
    // خروج اضطراري إن تعلّقت الكتابة في Firestore أثناء الإغلاق
    const hardExit = setTimeout(function () { process.exit(0); }, 20000);
    if (hardExit.unref) hardExit.unref();
    timers.forEach(function (t) { clearInterval(t); clearTimeout(t); });
    try { if (listener) listener(); } catch (e) {}
    try {
      await stateRef.set({
        realtimeStopped: true,
        realtimeStoppedAt: FieldValue.serverTimestamp(),
        realtimeStopReason: String(reason)
      }, { merge: true });
    } catch (e) {}
    await dispatchContinuation(reason);
    process.exit(0);
  }

  // 1) دفعة أولى: العناصر المستحقة والرسائل المجدولة في الماضي
  await sweep('startup');

  // 2) المستمع الفوري
  try {
    listener = db.collection('push_queue')
      .where('status', '==', 'pending')
      .limit(500)
      .onSnapshot(function (snap) {
        snap.docChanges().forEach(function (change) {
          if (change.type === 'removed') return;
          const d = change.doc.data() || {};
          if (d.status !== 'pending' || !isDue(d)) return;
          scheduleDoc(change.doc.ref);
        });
      }, function (err) {
        reqLog('listener error:', shortError(err));
      });
  } catch (e) {
    reqLog('listener start failed:', shortError(e));
  }

  // 3) مسح دوري للرسائل المجدولة/المعادت جدولتها بعد فشل الشبكة
  timers.push(setInterval(function () { if (!finishing) sweep('tick'); }, 45000));
  timers.push(setInterval(function () { if (!finishing) pulse(); }, 60000));

  // كاشف التعليق: إن فشلت النبضة أكثر من 4 دقائق نخرج ليعيد الحارس/الجدولة تشغيلنا
  timers.push(setInterval(function () {
    if (finishing) return;
    if (Date.now() - lastPulseOk > 4 * 60000) finish('pulse_stuck');
  }, 30000));

  // 4) تذكيرات مرة كل ساعة، وتنظيف كل 6 ساعات (حماية من استهلاك قراءات Firestore)
  timers.push(setInterval(async function () {
    if (finishing) return;
    try { await runReminders(); } catch (e) { reqLog('reminders failed', shortError(e)); }
  }, 3600000));
  timers.push(setInterval(async function () {
    if (finishing) return;
    try { await cleanupOldQueue(); } catch (e) { /* ignore */ }
  }, 6 * 3600000));

  timers.push(setTimeout(function () { finish('time_budget'); }, budgetMs));
  ['SIGTERM', 'SIGINT'].forEach(function (sig) {
    process.on(sig, function () { finish(sig); });
  });

  reqLog('listening for pending notifications');
  await new Promise(function () {});
}

// ─── main ───────────────────────────────────────────────────────────────────

async function main() {
  const startedAt = new Date();
  console.log('CHIZEN push sender start', startedAt.toISOString(), DRY_RUN ? '(DRY RUN)' : '');

  const queue = await processQueue();
  console.log('[queue]', JSON.stringify(queue));

  let reminders;
  try {
    reminders = await runReminders();
    console.log('[reminders]', JSON.stringify(reminders));
  } catch (e) {
    console.error('[reminders] failed:', shortError(e));
    reminders = { error: shortError(e) };
  }

  let cleaned = 0;
  try {
    cleaned = await cleanupOldQueue();
    console.log('[cleanup] deleted', cleaned);
  } catch (e) {
    console.warn('[cleanup] failed:', shortError(e));
  }

  console.log('CHIZEN push sender done in', Date.now() - startedAt.getTime(), 'ms');
}

(REALTIME ? runRealtime() : main()).catch(function (err) {
  console.error('FATAL', err && err.stack ? err.stack : err);
  process.exit(1);
});
