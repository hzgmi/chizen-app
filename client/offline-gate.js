/* شاشة "لا يوجد إنترنت" — أول تشغيل فقط.
 * بعد أول اتصال ناجح يُحفظ علم محلي ويعمل التطبيق لاحقاً بدون إنترنت من الكاش.
 * data-store="0" على صفحة الدخول: تعرض التنبيه لكن لا تعتبر التطبيق جاهزاً للعمل دون اتصال.
 */
(function () {
  'use strict';
  try {
    var KEY = 'chz_boot_online_v1';
    var self = document.currentScript;
    var isStore = !self || self.getAttribute('data-store') !== '0';
    var gate = null;
    var probing = false;
    var retryTimer = null;

    function isFirst() {
      try { return localStorage.getItem(KEY) !== '1'; } catch (e) { return true; }
    }
    function markReady() {
      if (!isStore) return hide();
      try { localStorage.setItem(KEY, '1'); } catch (e) {}
      hide();
    }
    function probe() {
      return new Promise(function (resolve) {
        var done = false;
        var failed = 0;
        // نجرّب عدة نقاط (بعض الشبكات تحجب gstatic أو Google Fonts فقط)
        var urls = [
          'https://firestore.googleapis.com/',
          'https://identitytoolkit.googleapis.com/',
          'https://www.gstatic.com/generate_204',
          'https://fonts.gstatic.com/favicon.ico'
        ];
        var timer = setTimeout(function () {
          if (done) return; done = true; resolve(false);
        }, 7000);
        function finish(v) { if (done) return; done = true; clearTimeout(timer); resolve(v); }
        function ping(u) {
          try {
            fetch(u + (u.indexOf('?') > -1 ? '&' : '?') + 'z=' + Date.now(), {
              mode: 'no-cors', cache: 'no-store', credentials: 'omit'
            }).then(function () { finish(true); }, function () {
              failed++;
              if (failed >= urls.length) finish(false);
            });
          } catch (e) {
            failed++;
            if (failed >= urls.length) finish(false);
          }
        }
        for (var i = 0; i < urls.length; i++) ping(urls[i]);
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
      '@media (prefers-reduced-motion: reduce){.chz-og-icon:after{animation:none}}';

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

    function build() {
      if (gate) return gate;
      var style = document.createElement('style');
      style.id = 'chz-offline-gate-css';
      style.textContent = CSS;
      (document.head || document.documentElement).appendChild(style);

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
          '<p class="chz-og-text">يحتاج «شيزن» إلى الاتصال بالإنترنت في <b>أول تشغيل فقط</b>.<br>' +
          'بعد ذلك سيعمل التطبيق بدون إنترنت من الذاكرة المؤقتة.</p>' +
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
          else { setStatus('لا يزال الاتصال غير متاح — أعد المحاولة.'); }
        });
      });
      setTimeout(function () { try { gate.classList.add('chz-og-in'); } catch (e) {} }, 30);
      // إعادة فحص تلقائية كل 12 ثانية طالما الشاشة ظاهرة
      if (retryTimer) clearInterval(retryTimer);
      retryTimer = setInterval(function () {
        if (!gate) return;
        if (navigator.onLine === false) return;
        probe().then(function (ok) { if (ok) markReady(); });
      }, 12000);
      return gate;
    }

    function setStatus(t) {
      var el = document.getElementById('chz-og-status');
      if (el) el.textContent = t || '';
    }

    function show() {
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

    function boot() {
      if (!isFirst()) return;
      if (navigator.onLine === false) { show(); return; }
      // لا نزعج المستخدم: نتحقق فعلياً من الوصول للإنترنت (بعض شبكات يمن نت تظهر متصلة بلا إنترنت)
      setTimeout(function () {
        if (!isFirst() || document.getElementById('chz-offline-gate')) return;
        probe().then(function (ok) {
          if (!ok) {
            // لا نُظهر الشاشة من أول فشل: بعض الشبكات تتأخر في أول طلب
            setTimeout(function () {
              if (!isFirst()) return;
              if (window.APP && APP.products && APP.products.length) { markReady(); return; }
              probe().then(function (ok2) {
                if (ok2) { if (isStore) markReady(); return; }
                if (isFirst()) show();
              });
            }, 2500);
            return;
          }
          // متصل فعلاً: نعتبر أول تشغيل مكتملاً بعد أن تصل بيانات المتجر (حتى يعمل لاحقاً بدون إنترنت)
          if (isStore && ok) {
            setTimeout(function () {
              if (!isFirst()) return;
              if (window.APP && APP.products && APP.products.length) markReady();
            }, 5000);
          }
        });
      }, 600);
      setTimeout(function () {
        if (navigator.onLine === false && isFirst()) show();
      }, 6000);
    }

    // وصول بيانات حقيقية من Firestore = اتصال مؤكد
    document.addEventListener('chz-online', function () { if (isFirst()) markReady(); });
    window.addEventListener('online', function () {
      if (!isFirst()) return;
      probe().then(function (ok) { if (ok) markReady(); });
    });
    window.addEventListener('offline', function () {
      if (isFirst()) { show(); setStatus('انقطع الاتصال — أعد المحاولة.'); }
    });

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  } catch (e) {}
})();
