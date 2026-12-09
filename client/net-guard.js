/* CHIZEN — حارس الشبكة
 * يعمل مع أي اتصال: 3G / 4G / 5G / 6G / واي فاي / يمن نت / بيانات الجوال / شبكات خارجية.
 * - يكشف الشبكات البطيئة فيخفف المؤثرات (وضع lite) تلقائياً.
 * - يعرض شريطاً صغيراً عند انقطاع الاتصال ويخفيه فور عودته.
 * - عند العودة يوقظ Firestore ويعيد المزامنة بدون تدخل المستخدم.
 * - يتحقق فعلياً من الوصول للإنترنت (بعض شبكات يمن نت تظهر "متصلة" بلا إنترنت).
 */
(function () {
  'use strict';
  try {
    var doc = document;
    var root = doc.documentElement;
    var banner = null;
    var hideTimer = null;
    var watchdog = null;
    var lastOnline = (typeof navigator.onLine === 'boolean') ? navigator.onLine : true;

    function conn() {
      return navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
    }

    function isSlow() {
      var c = conn();
      if (!c) return false;
      if (c.saveData) return true;
      var t = String(c.effectiveType || '');
      if (t === 'slow-2g' || t === '2g' || t === '3g') return true;
      if (typeof c.rtt === 'number' && c.rtt > 450) return true;
      if (typeof c.downlink === 'number' && c.downlink > 0 && c.downlink < 1.2) return true;
      return false;
    }

    function notifySlow() {
      var c = conn();
      if (!c) return false;
      var t = String(c.effectiveType || '');
      if (t === 'slow-2g' || t === '2g') return true;
      if (typeof c.rtt === 'number' && c.rtt > 900) return true;
      if (typeof c.downlink === 'number' && c.downlink > 0 && c.downlink < 0.45) return true;
      return false;
    }

    function applySpeed() {
      try {
        if (isSlow()) root.classList.add('chz-lite', 'chz-net-slow');
        else root.classList.remove('chz-net-slow');
      } catch (e) {}
    }

    var CSS =
      '#chz-net-bar{position:fixed;top:8px;top:calc(8px + env(safe-area-inset-top));left:50%;' +
      '-webkit-transform:translateX(-50%);transform:translateX(-50%);z-index:2147483000;pointer-events:none;' +
      'display:flex;align-items:center;gap:8px;max-width:calc(100% - 32px);padding:8px 14px;border-radius:999px;' +
      'background:rgba(18,10,38,.92);border:1px solid rgba(255,94,179,.38);color:#ffe6f5;' +
      'font-family:Tajawal,system-ui,-apple-system,"Segoe UI",sans-serif;font-size:12.5px;font-weight:700;' +
      'box-shadow:0 10px 26px rgba(0,0,0,.35);opacity:0;-webkit-transition:opacity .25s ease,transform .25s ease;' +
      'transition:opacity .25s ease,transform .25s ease;direction:rtl;text-align:center;line-height:1.4}' +
      '#chz-net-bar.chz-net-in{opacity:1}' +
      '#chz-net-bar.chz-net-ok{background:rgba(10,46,32,.94);border-color:rgba(34,197,94,.45);color:#d8ffe8}' +
      '.chz-net-dot{width:8px;height:8px;border-radius:50%;background:#ff5eb3;flex:0 0 auto;' +
      'box-shadow:0 0 0 3px rgba(255,94,179,.18);animation:chzNetPulse 1.6s ease-in-out infinite}' +
      '#chz-net-bar.chz-net-ok .chz-net-dot{background:#22c55e;box-shadow:0 0 0 3px rgba(34,197,94,.18);animation:none}' +
      '@keyframes chzNetPulse{0%,100%{opacity:.45}50%{opacity:1}}' +
      '@media (prefers-reduced-motion: reduce){.chz-net-dot{animation:none}}' +
      '.chz-net-slow .chz-veil-word span{animation-duration:2.4s!important}';

    function injectCss() {
      if (doc.getElementById('chz-net-css')) return;
      var st = doc.createElement('style');
      st.id = 'chz-net-css';
      st.textContent = CSS;
      (doc.head || root).appendChild(st);
    }

    function build() {
      if (banner) return banner;
      injectCss();
      banner = doc.createElement('div');
      banner.id = 'chz-net-bar';
      banner.setAttribute('role', 'status');
      banner.setAttribute('aria-live', 'polite');
      banner.innerHTML = '<span class="chz-net-dot"></span><span id="chz-net-txt"></span>';
      (doc.body || root).appendChild(banner);
      return banner;
    }

    function setText(t) {
      var el = doc.getElementById('chz-net-txt');
      if (el) el.textContent = t;
    }

    function show(t, ok) {
      try {
        var b = build();
        setText(t);
        b.classList.toggle('chz-net-ok', !!ok);
        b.classList.add('chz-net-in');
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      } catch (e) {}
    }

    function hideLater(ms) {
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(function () {
        try { if (banner) banner.classList.remove('chz-net-in'); } catch (e) {}
      }, ms || 900);
    }

    function probe(cb) {
      var done = false;
      var ended = 0;
      var urls = [
        'https://firestore.googleapis.com/',
        'https://www.gstatic.com/generate_204',
        'https://identitytoolkit.googleapis.com/'
      ];
      var timer = setTimeout(function () { if (!done) { done = true; cb(false); } }, 7000);
      function finish(v) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cb(v);
      }
      function one(u) {
        try {
          return fetch(u + '?z=' + Date.now(), { mode: 'no-cors', cache: 'no-store', credentials: 'omit' })
            .then(function () { finish(true); }, function () {
              ended++;
              if (ended >= urls.length) finish(false);
            });
        } catch (e) {
          ended++;
          if (ended >= urls.length) finish(false);
        }
      }
      for (var i = 0; i < urls.length; i++) one(urls[i]);
    }

    function wakeDb() {
      try {
        if (window.FB && FB.db && typeof FB.db.enableNetwork === 'function') FB.db.enableNetwork();
        if (window.FB && FB.db) {
          FB.db.collection('config').doc('banners').get({ source: 'server' }).catch(function () {});
        }
      } catch (e) {}
      try { doc.dispatchEvent(new Event('chz-reconnect')); } catch (e) {}
      try { window.dispatchEvent(new Event('chz-reconnect')); } catch (e) {}
    }

    function goOnline(silent) {
      if (watchdog) { clearInterval(watchdog); watchdog = null; }
      lastOnline = true;
      if (!silent) show('تم استعادة الاتصال — جارٍ التحديث', true);
      if (!silent) hideLater(1800);
      wakeDb();
    }

    function goOffline() {
      lastOnline = false;
      show('لا يوجد اتصال — التطبيق يعمل من الذاكرة المؤقتة', false);
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      // مراقبة خفيفة: كل 8 ثوانٍ نتحقق فعلياً (فقط عندما تكون الشاشة ظاهرة)
      if (watchdog) clearInterval(watchdog);
      watchdog = setInterval(function () {
        if (doc.hidden) return;
        probe(function (ok) { if (ok) goOnline(false); });
      }, 8000);
    }

    window.addEventListener('online', function () { goOnline(false); });
    window.addEventListener('offline', function () { goOffline(); });

    // Network Information API: تغيّر النوع/السرعة
    try {
      var c = conn();
      if (c && typeof c.addEventListener === 'function') {
        var slowNoticeShown = false;
        c.addEventListener('change', function () {
          applySpeed();
          if (!navigator.onLine || slowNoticeShown) return;
          if (notifySlow()) {
            slowNoticeShown = true;
            show('شبكة بطيئة — جارٍ التحميل بأقل استهلاك', true);
            hideLater(2600);
          }
        });
      }
    } catch (e) {}

    doc.addEventListener('visibilitychange', function () {
      if (doc.hidden) return;
      applySpeed();
      if (navigator.onLine === false) { goOffline(); return; }
      if (!lastOnline) probe(function (ok) { if (ok) goOnline(false); });
    });

    // إن كانت الصفحة أقلعت بلا إنترنت
    if (navigator.onLine === false) setTimeout(goOffline, 1200);
    applySpeed();

    // إشعار لطيف مرة واحدة فقط عند شبكة شديدة البطء (2G مثلاً)
    if (navigator.onLine !== false && notifySlow()) {
      setTimeout(function () { show('شبكة بطيئة — جارٍ التحميل بأقل استهلاك', true); hideLater(2600); }, 2500);
    }

    window.CHZ_NET = {
      isSlow: isSlow,
      isOnline: function () { return navigator.onLine !== false; },
      probe: probe,
      refresh: wakeDb
    };
  } catch (e) {}
})();
