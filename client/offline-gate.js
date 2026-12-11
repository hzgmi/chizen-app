/* شاشة "لا يوجد إنترنت" — أول تشغيل فقط.
 * بعد أول اتصال ناجح يُحفظ علم محلي ويعمل التطبيق لاحقاً بدون إنترنت من الكاش.
 * data-store="0" على صفحة الدخول: تعرض التنبيه لكن لا تعتبر التطبيق جاهزاً للعمل دون اتصال.
 *
 * v4:
 *  - فحص اتصال صارم: لا يُغلق البوابة إلا بعد رد حقيقي من خادمنا (بصمة محتوى)،
 *    لأن الشبكات الضعيفة/الاعتراضية كانت تُوهم المتصفح بالاتصال عند الضغط على "إعادة المحاولة".
 *  - لا يوجد أي مخرج من البوابة عبر بيانات مخزنة مؤقتاً (منتجات الكاش لا تعني وجود إنترنت).
 *  - بعد أول اتصال ناجح: سؤال اختياري لتحديد الموقع (يُستخدم للتحقق من دولة الشراء).
 */
(function () {
  'use strict';
  try {
    window.__chzGateLoaded = true;
    var KEY = 'chz_boot_online_v1';
    var GEO_KEY = 'chz_geo_v1';
    var GEO_ASK_KEY = 'chz_geo_asked_v1';
    var self = document.currentScript;
    var isStore = !self || self.getAttribute('data-store') !== '0';
    var gate = null;
    var probing = false;
    var retryTimer = null;
    var strictExternal = !!window.__CHZ_STRICT_GATE;

    function isFirst() {
      if (strictExternal) return false;
      try { return localStorage.getItem(KEY) !== '1'; } catch (e) { return true; }
    }
    function veilOff() {
      try { if (window.__chzFirstVeilOff) window.__chzFirstVeilOff(); } catch (e) {}
    }
    function markReady() {
      if (!isStore) { hide(); veilOff(); return; }
      try { localStorage.setItem(KEY, '1'); } catch (e) {}
      hide();
      veilOff();
      setTimeout(maybeAskLocation, 700);
    }

    /* ── فحص اتصال حقيقي ───────────────────────────────────────────────
     * نطلب ملفاً من نطاقنا نفسه (sw.js) ونتأكد أن الرد يحتوي بصمة محتواه،
     * حتى لا تُقنعنا صفحة شبكة اعتراضية أو نسخة كاش بأن هناك إنترنت.
     * الطلب يحمل __chz_net ليتم تجاوز الـ Service Worker تماماً. */
    function probe() {
      return new Promise(function (resolve) {
        var done = false;
        var timer = setTimeout(function () {
          if (done) return; done = true; resolve(false);
        }, 11000);
        function finish(v) { if (done) return; done = true; clearTimeout(timer); resolve(v); }
        function retry(n) {
          if (n >= 2) { finish(false); return; }
          setTimeout(function () { attempt(n + 1); }, 1400);
        }
        function attempt(n) {
          var url = 'sw.js?__chz_net=1&z=' + Date.now() + '-' + n;
          var p;
          try {
            p = fetch(url, { cache: 'no-store', credentials: 'omit' });
          } catch (e) { retry(n); return; }
          p.then(function (r) {
            return r.text().then(function (t) {
              if (r.ok && t && t.length > 500 && t.indexOf('addEventListener') > -1) finish(true);
              else retry(n);
            });
          }).catch(function () { retry(n); });
        }
        attempt(0);
      });
    }

    var CSS =
      '#chz-offline-gate{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;' +
      'background:radial-gradient(120% 90% at 15% 0%,#2a1350 0%,#120a26 45%,#080614 100%);' +
      'padding:28px 22px;padding:calc(24px + env(safe-area-inset-top)) 22px calc(24px + env(safe-area-inset-bottom));' +
      'font-family:Tajawal,system-ui,-apple-system,"Segoe UI",sans-serif;direction:rtl;text-align:center;' +
      'opacity:0;transition:opacity .35s ease;-webkit-tap-highlight-color:transparent}' +
      '#chz-offline-gate.chz-og-in{opacity:1}' +
      '.chz-og-card{width:100%;max-width:360px;background:rgba(255,255,255,.055);border:1px solid rgba(255,255,255,.12);' +
      'border-radius:26px;padding:28px 22px 24px;box-shadow:0 30px 60px rgba(0,0,0,.45)}' +
      '.chz-og-logo{font-family:"Bodoni Moda",Georgia,serif;font-weight:900;font-size:34px;letter-spacing:.14em;line-height:1;' +
      'background:linear-gradient(135deg,#ff5eb3,#b06bff 55%,#6f9bff);-webkit-background-clip:text;background-clip:text;' +
      '-webkit-text-fill-color:transparent;color:#ff5eb3;padding:4px 0}' +
      '.chz-og-sub{font-size:11px;letter-spacing:.28em;color:rgba(255,255,255,.55);margin-bottom:20px}' +
      '.chz-og-icon{width:74px;height:74px;margin:0 auto 18px;border-radius:50%;display:flex;align-items:center;justify-content:center;' +
      'background:linear-gradient(135deg,rgba(255,94,179,.20),rgba(111,155,255,.20));border:1px solid rgba(255,255,255,.14);' +
      'position:relative}' +
      '.chz-og-icon:after{content:"";position:absolute;top:-8px;right:-8px;bottom:-8px;left:-8px;border-radius:50%;border:1px solid rgba(255,94,179,.35);' +
      'animation:chzOgPulse 2.2s ease-out infinite}' +
      '@keyframes chzOgPulse{0%{transform:scale(.9);opacity:.9}70%{transform:scale(1.16);opacity:0}100%{opacity:0}}' +
      '.chz-og-title{font-size:19px;font-weight:800;color:#fff;margin:0 0 10px;line-height:1.5}' +
      '.chz-og-text{font-size:13.5px;line-height:1.9;color:rgba(255,255,255,.72);margin:0 0 8px}' +
      '.chz-og-note{display:inline-block;margin:2px 0 20px;font-size:11.5px;color:#ffd7ec;background:rgba(255,94,179,.12);' +
      'border:1px solid rgba(255,94,179,.28);border-radius:999px;padding:5px 12px}' +
      '.chz-og-btn{display:block;width:100%;border:0;border-radius:14px;padding:14px 16px;font-family:inherit;font-size:15px;' +
      'font-weight:800;color:#fff;background:linear-gradient(135deg,#ec2a79,#7c3aed);box-shadow:0 10px 24px rgba(236,42,121,.35);' +
      'cursor:pointer;transition:transform .15s ease,opacity .15s ease}' +
      '.chz-og-btn:active{transform:scale(.97)}' +
      '.chz-og-btn[disabled]{opacity:.6;cursor:default}' +
      '.chz-og-status{min-height:18px;margin-top:12px;font-size:12px;color:rgba(255,255,255,.6)}' +
      '.chz-og-ghost{display:block;width:100%;margin-top:10px;border:1px solid rgba(255,255,255,.18);border-radius:14px;padding:12px 16px;' +
      'font-family:inherit;font-size:14px;font-weight:700;color:rgba(255,255,255,.85);background:transparent;cursor:pointer}' +
      '@media (prefers-reduced-motion: reduce){.chz-og-icon:after{animation:none}}' +
      /* تحديد الموقع */
      '#chz-geo-ask{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483646;display:flex;align-items:flex-end;justify-content:center;' +
      'background:rgba(8,6,20,.66);font-family:Tajawal,system-ui,-apple-system,"Segoe UI",sans-serif;direction:rtl;text-align:center;' +
      'opacity:0;transition:opacity .25s ease;padding:18px 14px;padding-bottom:calc(18px + env(safe-area-inset-bottom))}' +
      '#chz-geo-ask.chz-geo-in{opacity:1}' +
      '.chz-geo-card{width:100%;max-width:400px;background:#fff;border-radius:22px;padding:22px 20px 18px;box-shadow:0 24px 60px rgba(0,0,0,.35)}' +
      'html[data-theme="dark"] .chz-geo-card,html.chz-dark .chz-geo-card{background:#171029;border:1px solid rgba(168,85,247,.25)}' +
      '.chz-geo-pin{width:52px;height:52px;margin:0 auto 12px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:24px;' +
      'background:linear-gradient(135deg,rgba(236,42,121,.12),rgba(168,85,247,.16))}' +
      '.chz-geo-title{font-size:16.5px;font-weight:900;color:#1b1229;margin:0 0 8px}' +
      'html[data-theme="dark"] .chz-geo-title,html.chz-dark .chz-geo-title{color:#fff}' +
      '.chz-geo-text{font-size:12.5px;line-height:1.9;color:#6b6478;margin:0 0 16px}' +
      'html[data-theme="dark"] .chz-geo-text,html.chz-dark .chz-geo-text{color:rgba(255,255,255,.7)}' +
      '.chz-geo-status{min-height:16px;margin-top:10px;font-size:11.5px;color:#8b8299}' +
      '.chz-geo-card .chz-og-ghost{color:#6f6680;border-color:rgba(0,0,0,.14)}' +
      'html[data-theme="dark"] .chz-geo-card .chz-og-ghost,html.chz-dark .chz-geo-card .chz-og-ghost{color:rgba(255,255,255,.85);border-color:rgba(255,255,255,.2)}';

    function icon() {
      return '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#ff8fc6" stroke-width="1.9" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M1.5 8.5a16 16 0 0 1 8-4.3"></path>' +
        '<path d="M22.5 8.5a16 16 0 0 0-4.1-2.7"></path>' +
        '<path d="M5 12a11 11 0 0 1 3.2-1.6"></path>' +
        '<path d="M19 12a11 11 0 0 0-3.2-1.6"></path>' +
        '<path d="M8.5 15.2A6.5 6.5 0 0 1 12 14a6.5 6.5 0 0 1 3.5 1.2"></path>' +
        '<path d="M12 18.5h.01"></path>' +
        '<path d="M2 2l20 20"></path></svg>';
    }

    function ensureCss() {
      if (document.getElementById('chz-offline-gate-css')) return;
      var style = document.createElement('style');
      style.id = 'chz-offline-gate-css';
      style.textContent = CSS;
      (document.head || document.documentElement).appendChild(style);
    }

    function build() {
      if (gate) return gate;
      ensureCss();

      gate = document.createElement('div');
      gate.id = 'chz-offline-gate';
      gate.setAttribute('role', 'alertdialog');
      gate.setAttribute('aria-modal', 'true');
      gate.setAttribute('aria-label', 'لا يوجد اتصال بالإنترنت');
      gate.innerHTML =
        '<div class="chz-og-card">' +
          '<div class="chz-og-logo">CHIZEN</div>' +
          '<div class="chz-og-sub">شيزن</div>' +
          '<div class="chz-og-icon">' + icon() + '</div>' +
          '<h2 class="chz-og-title">لا يوجد اتصال بالإنترنت</h2>' +
          '<p class="chz-og-text">يحتاج «شيزن» إلى اتصال حقيقي بالإنترنت في <b>أول تشغيل فقط</b>.<br>' +
          'شبكة ضعيفة تكفي — لكن بدون اتصال لن تُفتح الصفحة.</p>' +
          '<span class="chz-og-note">تحقّق من الواي فاي أو بيانات الجوال</span>' +
          '<button type="button" class="chz-og-btn" id="chz-og-retry">إعادة المحاولة</button>' +
          '<div class="chz-og-status" id="chz-og-status"></div>' +
        '</div>';
      (document.body || document.documentElement).appendChild(gate);
      try {
        document.documentElement.style.overflow = 'hidden';
        document.body.style.overflow = 'hidden';
      } catch (e) {}
      var btn = gate.querySelector('#chz-og-retry');
      btn.addEventListener('click', function () {
        if (probing) return;
        probing = true;
        btn.disabled = true;
        setStatus('جارٍ التحقق من الاتصال...');
        probe().then(function (ok) {
          probing = false;
          btn.disabled = false;
          if (ok) { markReady(); }
          else { setStatus('لا يوجد اتصال حقيقي — أعد المحاولة بعد تشغيل الإنترنت.'); }
        });
      });
      setTimeout(function () { try { gate.classList.add('chz-og-in'); } catch (e) {} }, 30);
      // إعادة فحص تلقائية كل 12 ثانية طالما الشاشة ظاهرة
      if (retryTimer) clearInterval(retryTimer);
      retryTimer = setInterval(function () {
        if (!gate) return;
        if (probing) return;
        if (navigator.onLine === false) return;
        probing = true;
        probe().then(function (ok) {
          probing = false;
          if (ok) markReady();
        });
      }, 12000);
      return gate;
    }

    function setStatus(t) {
      var el = document.getElementById('chz-og-status');
      if (el) el.textContent = t || '';
    }

    function show() {
      veilOff();
      if (document.getElementById('chz-offline-gate')) return;
      build();
    }

    function hide() {
      if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
      var g = document.getElementById('chz-offline-gate');
      if (!g) return;
      g.classList.remove('chz-og-in');
      try {
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';
      } catch (e) {}
      setTimeout(function () { if (g.parentNode) g.parentNode.removeChild(g); gate = null; }, 360);
    }

    /* ── تحديد الموقع (اختياري) ─────────────────────────────────────── */
    function geoFetchJson(url, ms) {
      return new Promise(function (resolve) {
        var done = false;
        var t = setTimeout(function () { if (done) return; done = true; resolve(null); }, ms || 7000);
        function finish(j) { if (done) return; done = true; clearTimeout(t); resolve(j); }
        try {
          fetch(url, { cache: 'no-store' }).then(function (r) { return r.json(); })
            .then(finish).catch(function () { finish(null); });
        } catch (e) { finish(null); }
      });
    }
    function saveGeo(cc, country, src) {
      try {
        localStorage.setItem(GEO_KEY, JSON.stringify({
          cc: String(cc || '').toUpperCase(), country: country || '', src: src || 'ip', ts: Date.now()
        }));
      } catch (e) {}
    }
    function reverseGeo(lat, lng) {
      return geoFetchJson('https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' + lat +
        '&longitude=' + lng + '&localityLanguage=ar', 7000).then(function (j) {
        if (j && j.countryCode) return { cc: j.countryCode, country: j.countryName || j.countryCode };
        return geoFetchJson('https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=' + lat +
          '&lon=' + lng + '&accept-language=ar', 7000).then(function (k) {
          if (k && k.address && k.address.country_code) {
            return { cc: String(k.address.country_code).toUpperCase(), country: k.address.country || '' };
          }
          return null;
        });
      });
    }
    function ipGeo() {
      return geoFetchJson('https://ipwho.is/?fields=success,country,country_code', 7000).then(function (j) {
        if (j && j.success !== false && j.country_code) return { cc: j.country_code, country: j.country || '' };
        return geoFetchJson('https://ipapi.co/json/', 7000).then(function (k) {
          if (k && k.country_code) return { cc: k.country_code, country: k.country_name || '' };
          return null;
        });
      });
    }

    function closeGeoAsk() {
      var el = document.getElementById('chz-geo-ask');
      if (!el) return;
      el.classList.remove('chz-geo-in');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 260);
    }
    function geoStatus(t) {
      var el = document.getElementById('chz-geo-status');
      if (el) el.textContent = t || '';
    }

    function maybeAskLocation() {
      if (!isStore) return;
      try { if (localStorage.getItem(GEO_ASK_KEY) === '1') return; } catch (e) {}
      try {
        var g = JSON.parse(localStorage.getItem(GEO_KEY) || 'null');
        if (g && g.cc && (Date.now() - (g.ts || 0)) < 30 * 864e5) return;
      } catch (e) {}
      if (document.getElementById('chz-geo-ask')) return;
      ensureCss();

      var ov = document.createElement('div');
      ov.id = 'chz-geo-ask';
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'false');
      ov.innerHTML =
        '<div class="chz-geo-card">' +
          '<div class="chz-geo-pin">📍</div>' +
          '<h3 class="chz-geo-title">تحديد موقعك؟</h3>' +
          '<p class="chz-geo-text">اختياري: يساعدنا في معرفة دولة التوصيل والتأكد من دعم الشراء لمنطقتك.<br>' +
          'لن نستخدم موقعك إلا لهذا الغرض، ويمكنك المتابعة بدون تحديد.</p>' +
          '<button type="button" class="chz-og-btn" id="chz-geo-yes">تحديد موقعي</button>' +
          '<button type="button" class="chz-og-ghost" id="chz-geo-skip">لاحقاً، متابعة بدون تحديد</button>' +
          '<div class="chz-geo-status" id="chz-geo-status"></div>' +
        '</div>';
      (document.body || document.documentElement).appendChild(ov);
      setTimeout(function () { try { ov.classList.add('chz-geo-in'); } catch (e) {} }, 30);

      function finishOk(geo, note) {
        saveGeo(geo.cc, geo.country, geo.src || 'ip');
        geoStatus(note || ('✅ تم تحديد موقعك: ' + (geo.country || geo.cc)));
        try { localStorage.setItem(GEO_ASK_KEY, '1'); } catch (e) {}
        setTimeout(closeGeoAsk, 1600);
      }

      var yes = ov.querySelector('#chz-geo-yes');
      var skip = ov.querySelector('#chz-geo-skip');
      if (skip) skip.addEventListener('click', function () {
        try { localStorage.setItem(GEO_ASK_KEY, '1'); } catch (e) {}
        closeGeoAsk();
      });
      if (yes) yes.addEventListener('click', function () {
        if (yes.disabled) return;
        yes.disabled = true;
        geoStatus('جارٍ تحديد موقعك...');
        function fallbackIp() {
          ipGeo().then(function (geo) {
            if (geo && geo.cc) finishOk(geo, 'تم تحديد موقعك حسب الشبكة: ' + (geo.country || geo.cc));
            else {
              geoStatus('تعذّر تحديد الموقع — يمكنك المتابعة بدون تحديد.');
              yes.disabled = false;
            }
          });
        }
        try {
          if (!navigator.geolocation || !navigator.geolocation.getCurrentPosition) { fallbackIp(); return; }
          navigator.geolocation.getCurrentPosition(function (pos) {
            reverseGeo(pos.coords.latitude, pos.coords.longitude).then(function (geo) {
              if (geo && geo.cc) finishOk({ cc: geo.cc, country: geo.country, src: 'gps' });
              else fallbackIp();
            });
          }, function () { fallbackIp(); }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });
        } catch (e) { fallbackIp(); }
      });
    }

    function boot() {
      if (!isFirst()) { veilOff(); return; }
      if (navigator.onLine === false) { show(); return; }
      // فحص صارم: لا تُفتح الصفحة إلا بعد رد حقيقي من الخادم
      setTimeout(function () {
        if (!isFirst()) { veilOff(); return; }
        if (document.getElementById('chz-offline-gate')) return;
        probe().then(function (ok) {
          if (ok) markReady();
          else if (isFirst()) show();
        });
      }, 500);
      setTimeout(function () {
        if (navigator.onLine === false && isFirst()) show();
      }, 6000);
    }

    // وصول بيانات حقيقية من Firestore = اتصال مؤكد (metadata.fromCache === false فقط)
    document.addEventListener('chz-online', function () { if (isFirst()) markReady(); });
    window.addEventListener('online', function () {
      if (!isFirst()) return;
      probe().then(function (ok) { if (ok) markReady(); });
    });
    window.addEventListener('offline', function () {
      if (isFirst()) { show(); setStatus('انقطع الاتصال — أعد المحاولة.'); }
    });

    // البوابة الصارمة تعمل داخل chizen.html نفسه (لا تعتمد على هذا الملف إطلاقاً).
    // هنا نكتفي بطلب تحديد الموقع بعد نجاح فحص الإنترنت.
    if (strictExternal) {
      var onStrictReady = function () { setTimeout(maybeAskLocation, 700); };
      if (window.__CHZ_NET_OK) onStrictReady();
      else document.addEventListener('chz-net-ready', onStrictReady, { once: true });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  } catch (e) {}
})();
