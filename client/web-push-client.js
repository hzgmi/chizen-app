/* CHIZEN — Web Push Client (Plan B) */
(function() {
  'use strict';
  var VAPID = 'BIWUd7A0NtkzJd-dJcxuvWixAA8CV3ULYSUZxP0Yu1BMC5OZtHx9ERa6V13KzVkmGY0U0HduTjl2Zz3G7cJKVJU';
  var state = { sub: null, registered: false };

  function urlB64ToUint8(b64) {
    var pad = '='.repeat((4 - b64.length % 4) % 4);
    var s = (b64 + pad).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(s);
    var arr = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  function hasCurrentKey(sub) {
    try {
      var expected = urlB64ToUint8(VAPID);
      var actual = sub && sub.options && sub.options.applicationServerKey;
      if (!actual) return false;
      var bytes = new Uint8Array(actual);
      if (bytes.length !== expected.length) return false;
      for (var i = 0; i < bytes.length; i++) {
        if (bytes[i] !== expected[i]) return false;
      }
      return true;
    } catch(e) { return false; }
  }

  async function saveSub(sub) {
    if (!window.firebase || !window.firebase.firestore) return;
    var user = window.firebase.auth().currentUser;
    if (!user || user.isAnonymous) return;
    try {
      await window.firebase.firestore().collection('users').doc(user.uid).set({
        webPushSubscription: sub.toJSON(),
        webPushUpdatedAt: window.firebase.firestore.FieldValue.serverTimestamp(),
        webPushUA: navigator.userAgent.slice(0, 200)
      }, { merge: true });
      console.log('[WebPush] ✅ saved');
    } catch(e) { console.error('[WebPush] save failed:', e); }
  }

  async function register() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      console.warn('[WebPush] not supported');
      return false;
    }
    try {
      var reg = await navigator.serviceWorker.register('sw.js');
      // تحديث الـ Service Worker فوراً لضمان تحميل النسخة السليمة
      try { await reg.update(); } catch(e) {}
      // ننتظر حتى يصبح الـ Service Worker جاهزاً قبل إنشاء اشتراك push
      try { await navigator.serviceWorker.ready; } catch(e) {}
      var perm = await Notification.requestPermission();
      if (perm !== 'granted') return false;
      var sub = await reg.pushManager.getSubscription();
      // إذا كان الاشتراك القديم بمفتاح VAPID مختلف، نستبدله باشتراك جديد
      if (sub && !hasCurrentKey(sub)) {
        try { await sub.unsubscribe(); } catch(e) {}
        sub = null;
      }
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlB64ToUint8(VAPID)
        });
      }
      state.sub = sub;
      state.registered = true;
      await saveSub(sub);
      return true;
    } catch(e) {
      console.error('[WebPush] register failed:', e);
      return false;
    }
  }

  async function ensure() {
    if (state.registered && state.sub) { await saveSub(state.sub); return true; }
    if (typeof Notification === 'undefined') return false;
    if (Notification.permission === 'granted') return register();
    return false;
  }

  async function unsubscribe(skipServer) {
    var ok = true;
    // إلغاء اشتراك المتصفح أولاً حتى لا تصل إشعارات حساب سابق بعد تسجيل الخروج
    try {
      if (state.sub) { await state.sub.unsubscribe(); }
      else if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
        var reg = await navigator.serviceWorker.getRegistration();
        if (reg && reg.pushManager) {
          var cur = await reg.pushManager.getSubscription();
          if (cur) await cur.unsubscribe();
        }
      }
    } catch(e) { ok = false; console.warn('[WebPush] unsubscribe browser failed:', e && e.message); }
    state.sub = null;
    state.registered = false;
    if (!skipServer && window.firebase && window.firebase.auth() && window.firebase.auth().currentUser) {
      try {
        await window.firebase.firestore().collection('users').doc(window.firebase.auth().currentUser.uid).update({
          webPushSubscription: window.firebase.firestore.FieldValue.delete()
        });
      } catch(e) {}
    }
    return ok;
  }

  // عند تبديل الحساب داخل نفس الجلسة: نتخلص من اشتراك الحساب السابق
  // حتى لا يستقبل المتصفح إشعارات حساب قديم مسجّل بنفس الاشتراك.
  var lastUid = null;
  function watchAuthSwitch() {
    if (!window.firebase || !window.firebase.auth) return;
    try {
      window.firebase.auth().onAuthStateChanged(async function(user) {
        if (!user || user.isAnonymous) { lastUid = null; return; }
        if (lastUid && lastUid !== user.uid) {
          try { await unsubscribe(true); } catch(e) {}
          // إعادة تسجيل اشتراك جديد للحساب الجديد إن كان الإذن ممنوحاً
          try {
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') await register();
          } catch(e) {}
        }
        lastUid = user.uid;
      });
    } catch(e) { console.warn('[WebPush] auth watch:', e && e.message); }
  }

  window.WebPush = { register: register, ensure: ensure, unsubscribe: unsubscribe, state: state };
  watchAuthSwitch();

  window.addEventListener('load', function() {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      setTimeout(ensure, 3000);
    }
  });
})();


// ═══ تشغيل نغمة مخصصة عند استقبال إشعار (في المتصفح) ═══
var CHIZEN_SOUND_URL = 'https://actions.google.com/sounds/v1/alarms/beep_short.ogg'; // نغمة مفتوحة المصدر
var chizenAudio = null;

try {
  chizenAudio = new Audio(CHIZEN_SOUND_URL);
  chizenAudio.volume = 0.6;
} catch(e) {}

window.playChizenSound = function() {
  if (chizenAudio) {
    chizenAudio.currentTime = 0;
    chizenAudio.play().catch(function(e) { console.log('Audio play failed:', e); });
  }
};

// الاستماع للرسائل القادمة من Service Worker
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', function(event) {
    if (event.data && event.data.type === 'PUSH_RECEIVED') {
      window.playChizenSound();
      if (window.updateBadges) setTimeout(window.updateBadges, 400);
      try { document.dispatchEvent(new CustomEvent('chizen:push', { detail: event.data })); } catch(e) {}
    }
  });
}
