/* زر الرجوع في تطبيق أندرويد — نفس سلوك التطبيقات الكبرى:
 *  1) يغلق النافذة/القائمة المفتوحة (حوار، ورقة سفلية، دردشة، صورة...)
 *  2) يرجع من صفحة المنتج/القسم إلى الشاشة التي جاء منها المستخدم
 *  3) يرجع من أي تبويب فرعي إلى الشاشة الأب ثم إلى الرئيسية
 *  4) على الرئيسية: يظهر تأكيد الخروج الأنيق قبل إغلاق التطبيق
 *
 * يعمل فقط داخل تطبيق أندرويد (Capacitor). في المتصفح يبقى زر الرجوع الافتراضي.
 */
(function () {
  'use strict';

  var native = false;
  try { native = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()); } catch (e) {}
  if (!native) return;

  var ROOT_TABS = ['home', 'orders', 'cart', 'profile'];
  var parent = {};          // الشاشة -> الشاشة التي جاءت منها
  var exitOpen = false;
  var exitEl = null;
  var lastBackAt = 0;

  function app() {
    try { return window.APP || null; } catch (e) { return null; }
  }
  function appPlugin() {
    try { return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) || null; } catch (e) { return null; }
  }
  function byId(id) { return document.getElementById(id); }
  function hasClass(el, c) { return !!(el && el.classList && el.classList.contains(c)); }

  function shown(el) {
    if (!el) return false;
    var cs;
    try { cs = window.getComputedStyle(el); } catch (e) { return false; }
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (cs.opacity !== '' && parseFloat(cs.opacity) === 0) return false;
    var r;
    try { r = el.getBoundingClientRect(); } catch (e) { return false; }
    return r.width > 2 && r.height > 2;
  }

  function call(fn) {
    try { if (typeof fn === 'function') { fn(); return true; } } catch (e) {}
    return false;
  }

  function exitVisible() {
    try { return !!(exitEl && exitEl.classList && exitEl.classList.contains('in')); } catch (e) { return false; }
  }

  function removeEl(el) {
    try {
      if (el.parentNode) el.parentNode.removeChild(el);
      else el.style.display = 'none';
    } catch (e) {}
  }

  function forceHide(el) {
    try {
      el.classList.remove('active');
      el.classList.remove('open');
      el.classList.remove('show');
      el.classList.remove('in');
      el.style.display = 'none';
    } catch (e) {}
  }

  function clickClose(el) {
    var sel = 'button[onclick*="close"],button[onclick*="hide"],button[onclick*="Close"],' +
              'button[onclick*="remove"],[data-close],[id*="close"],[class*="close"],' +
              '.chat-close,.cm-modal-btn,.close-btn,.pin-setup-close,.success-btn,' +
              '[aria-label*="close" i],[aria-label*="إغلاق"]';
    var btn = null;
    try { btn = el.querySelector(sel); } catch (e) {}
    if (btn) { try { btn.click(); return true; } catch (e) {} }
    return false;
  }

  function lastShown(selector) {
    var list;
    try { list = document.querySelectorAll(selector); } catch (e) { return null; }
    for (var i = list.length - 1; i >= 0; i--) {
      if (shown(list[i])) return list[i];
    }
    return null;
  }

  /* ═══════════ إغلاق النوافذ العلوية ═══════════ */
  function closeOverlay() {
    var el;

    el = byId('chz-dialog-overlay');
    if (hasClass(el, 'active') && shown(el)) {
      return call(window.chzDialogCancel) || (forceHide(el), true);
    }

    el = byId('chat-slot-modal');
    if (hasClass(el, 'active')) { el.classList.remove('active'); return true; }

    el = byId('chat-overlay');
    if (hasClass(el, 'active')) {
      var chat = window.ChizenChat;
      if (chat && typeof chat.close === 'function') { chat.close(); return true; }
      el.classList.remove('active');
      return true;
    }

    el = byId('cm-modal');
    if (shown(el)) { el.style.display = 'none'; return true; }

    el = byId('modal');
    if (hasClass(el, 'active')) {
      var A = app();
      return call(A && A.closeModal) || (forceHide(el), true);
    }

    el = byId('dlg');
    if (hasClass(el, 'active')) {
      var A2 = app();
      return call(A2 && A2.closeDlg) || (forceHide(el), true);
    }

    el = byId('pts-purchase-modal');
    if (hasClass(el, 'open') && shown(el)) {
      return call(window.closePointsModal) || (forceHide(el), true);
    }

    el = byId('universal-success-overlay');
    if (hasClass(el, 'active') && shown(el)) {
      return call(window.hideSuccess) || (forceHide(el), true);
    }

    el = byId('pin-success-overlay');
    if (hasClass(el, 'active') && shown(el)) {
      return call(window.hidePinSuccess) || (forceHide(el), true);
    }

    el = byId('pin-setup-overlay');
    if (hasClass(el, 'active') && shown(el)) {
      return call(window.closePinSetup) || clickClose(el) || (forceHide(el), true);
    }

    el = byId('ref-modal-overlay');
    if (shown(el)) {
      return call(window.closeRefModal) || clickClose(el) || (forceHide(el), true);
    }

    el = byId('ref-error-overlay');
    if (shown(el)) {
      return call(window.closeRefError) || clickClose(el) || (forceHide(el), true);
    }

    el = byId('ref-success-overlay');
    if (shown(el)) {
      return call(window.closeRefSuccess) || clickClose(el) || (forceHide(el), true);
    }

    el = byId('booking-success-modal');
    if (hasClass(el, 'active')) {
      var A3 = app();
      return call(A3 && A3.closeSuccessModal) || (forceHide(el), true);
    }

    el = byId('tvl-review-modal');
    if (shown(el)) { removeEl(el); return true; }

    el = lastShown('.pickup-overlay-v3');
    if (el) { removeEl(el); return true; }

    el = lastShown('.chz-modal, .chz-sheet, .chz-overlay');
    if (el) { return clickClose(el) || (forceHide(el), true); }

    // نتائج البحث المنسدلة
    el = byId('search-dropdown');
    if (shown(el)) {
      el.style.display = 'none';
      try { var si = byId('search-in'); if (si) si.blur(); } catch (e) {}
      return true;
    }

    return closeGenericOverlay();
  }

  function closeGenericOverlay() {
    var all;
    try { all = document.querySelectorAll('body *'); } catch (e) { return false; }
    for (var i = all.length - 1; i >= 0; i--) {
      var el = all[i];
      var id = (el.id || '').toLowerCase();
      var cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
      var key = id + ' ' + cls;
      if (!/modal|overlay|sheet|drawer|lightbox|popup/.test(key)) continue;
      if (id === 'chz-exit-overlay') continue;
      if (id.indexOf('sc-') === 0) continue;
      if (id.indexOf('chz-offline-gate') === 0) continue;
      if (!shown(el)) continue;
      var cs;
      try { cs = window.getComputedStyle(el); } catch (e) { continue; }
      if (!cs) continue;
      if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
      if (clickClose(el)) return true;
      forceHide(el);
      return true;
    }
    return false;
  }

  /* ═══════════ التنقل بين الشاشات ═══════════ */
  function goTo(sc) {
    var A = app();
    if (!A || !sc) return;
    try {
      if (typeof A.goTab === 'function') { A.goTab(sc); return; }
    } catch (e) {}
    try { if (typeof A.navigate === 'function') A.navigate(sc, true); } catch (e) {}
  }

  function closeScreen() {
    var A = app();
    if (!A) return false;

    // صفحة تفاصيل المنتج (تُفتح خارج نظام الشاشات العادي)
    var det = byId('sc-details-new');
    if (hasClass(det, 'active')) {
      if (call(A.closeDetailsNew)) return true;
      A.currentSc = A._detailReturnSc || 'home';
      forceHide(det);
      return true;
    }

    // صفحة القسم القديمة (ID مختلف)
    var catFull = byId('sc-category');
    if (catFull && shown(catFull)) {
      if (call(A.closeCategory)) return true;
      catFull.style.display = 'none';
      goTo('home');
      return true;
    }

    var cur = A.currentSc || 'home';

    // صفحة القسم الجديدة: تعود إلى الشاشة التي جئنا منها
    if (cur === 'cat') {
      goTo(A._catReturnSc || 'home');
      return true;
    }

    if (cur !== 'home') {
      var p = parent[cur];
      if (p && p !== cur) { goTo(p); return true; }
      goTo('home');
      return true;
    }

    return false;
  }

  /* ═══════════ تتبّع الشاشة الأب تلقائياً ═══════════ */
  function trackNavigation() {
    var A = app();
    if (!A || typeof A.navigate !== 'function') return;
    if (A.navigate.__chzBackWrapped) return;
    var orig = A.navigate;
    A.navigate = function (id, push) {
      try {
        var from = this.currentSc || null;
        if (id && from && id !== from) {
          if (ROOT_TABS.indexOf(id) !== -1) parent[id] = null;
          else parent[id] = from;
        }
      } catch (e) {}
      return orig.apply(this, arguments);
    };
    A.navigate.__chzBackWrapped = true;
  }

  /* ═══════════ تأكيد الخروج ═══════════ */
  function buildExitDialog() {
    if (exitEl) return exitEl;

    var css = document.createElement('style');
    css.id = 'chz-exit-css';
    css.textContent =
      '#chz-exit-overlay{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483646;display:none;' +
      'align-items:center;justify-content:center;background:rgba(6,4,15,.66);padding:22px;direction:rtl;' +
      'font-family:Tajawal,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:center;' +
      'opacity:0;transition:opacity .2s ease;-webkit-tap-highlight-color:transparent}' +
      '#chz-exit-overlay.in{display:flex;opacity:1}' +
      '#chz-exit-overlay .chz-exit-card{width:100%;max-width:332px;max-height:90vh;overflow:auto;' +
      'border-radius:26px;padding:26px 22px 20px;background:linear-gradient(160deg,#1c1533 0%,#120e24 58%,#0b0918 100%);' +
      'border:1px solid rgba(255,255,255,.10);box-shadow:0 30px 70px rgba(0,0,0,.58);' +
      'transform:translateY(10px) scale(.96);transition:transform .22s ease}' +
      '#chz-exit-overlay.in .chz-exit-card{transform:none}' +
      '#chz-exit-overlay .chz-exit-logo{width:66px;height:66px;margin:0 auto 16px;border-radius:20px;overflow:hidden;' +
      'background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);display:flex;align-items:center;justify-content:center}' +
      '#chz-exit-overlay .chz-exit-logo img{width:100%;height:100%;object-fit:cover;display:block}' +
      '#chz-exit-overlay .chz-exit-title{font-size:19px;font-weight:800;color:#fff;margin:0 0 8px;line-height:1.5}' +
      '#chz-exit-overlay .chz-exit-text{font-size:13px;line-height:1.9;color:rgba(255,255,255,.66);margin:0 0 20px}' +
      '#chz-exit-overlay .chz-exit-actions{display:flex}' +
      '#chz-exit-overlay .chz-exit-btn{flex:1 1 0;min-width:0;border:0;border-radius:15px;padding:13px 10px;' +
      'font-family:inherit;font-size:14.5px;font-weight:800;cursor:pointer;-webkit-tap-highlight-color:transparent;' +
      'transition:transform .12s ease,opacity .12s ease}' +
      '#chz-exit-overlay .chz-exit-btn:active{transform:scale(.97)}' +
      '#chz-exit-overlay .chz-exit-cancel{margin-left:10px;background:rgba(255,255,255,.10);color:#fff;' +
      'border:1px solid rgba(255,255,255,.16)}' +
      '#chz-exit-overlay .chz-exit-exit{background:linear-gradient(135deg,#ec2a79,#7c3aed);color:#fff;' +
      'box-shadow:0 10px 22px rgba(236,42,121,.35)}' +
      '@media (prefers-reduced-motion: reduce){#chz-exit-overlay,#chz-exit-overlay .chz-exit-card{transition:none}}';
    try { document.head.appendChild(css); } catch (e) { document.documentElement.appendChild(css); }

    var wrap = document.createElement('div');
    wrap.id = 'chz-exit-overlay';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'الخروج من التطبيق');
    wrap.innerHTML =
      '<div class="chz-exit-card">' +
        '<div class="chz-exit-logo"><img src="icons/icon-192.png" alt="CHIZEN"></div>' +
        '<div class="chz-exit-title">الخروج من التطبيق؟</div>' +
        '<div class="chz-exit-text">هل تريد إغلاق CHIZEN الآن؟<br>يمكنك العودة في أي وقت.</div>' +
        '<div class="chz-exit-actions">' +
          '<button type="button" class="chz-exit-btn chz-exit-cancel">إلغاء</button>' +
          '<button type="button" class="chz-exit-btn chz-exit-exit">خروج</button>' +
        '</div>' +
      '</div>';

    var cancel = wrap.querySelector('.chz-exit-cancel');
    var exitBtn = wrap.querySelector('.chz-exit-exit');

    if (cancel) cancel.addEventListener('click', function (e) { e.preventDefault(); hideExit(); });
    if (exitBtn) exitBtn.addEventListener('click', function (e) { e.preventDefault(); doExit(); });
    wrap.addEventListener('click', function (e) { if (e.target === wrap) hideExit(); });

    try { (document.body || document.documentElement).appendChild(wrap); } catch (e) { return null; }
    exitEl = wrap;
    return exitEl;
  }

  function showExit() {
    var el = buildExitDialog();
    if (!el) { doExit(); return; }
    try {
      // إذا كانت شاشة "لا يوجد إنترنت" ظاهرة نرفع التأكيد فوقها (نفس طبقتها لكنه أحدث في DOM)
      var gate = document.getElementById('chz-offline-gate');
      el.style.zIndex = (gate && shown(gate)) ? '2147483647' : '';
    } catch (e) {}
    exitOpen = true;
    el.style.display = 'flex';
    try { void el.offsetWidth; } catch (e) {}
    el.classList.add('in');
    try {
      var c = el.querySelector('.chz-exit-cancel');
      if (c && c.focus) c.focus();
    } catch (e) {}
  }

  function hideExit() {
    if (!exitEl) { exitOpen = false; return; }
    exitOpen = false;
    try { exitEl.classList.remove('in'); } catch (e) {}
    setTimeout(function () {
      if (exitVisible()) return;
      try { exitEl.style.display = 'none'; } catch (e) {}
    }, 220);
  }

  function doExit() {
    hideExit();
    var P = appPlugin();
    try {
      if (P && typeof P.exitApp === 'function') { P.exitApp(); return; }
    } catch (e) {}
    try { if (navigator.app && typeof navigator.app.exitApp === 'function') navigator.app.exitApp(); } catch (e) {}
  }

  /* ═══════════ المنطق الرئيسي ═══════════ */
  function handleBack(force) {
    var now = Date.now();
    if (!force && now - lastBackAt < 120) return; // تجاهل الضغطات المزدوجة السريعة
    lastBackAt = now;

    if (exitVisible()) { hideExit(); return; }

    try { trackNavigation(); } catch (e) {}

    try { if (closeOverlay()) return; } catch (e) {}
    try { if (closeScreen()) return; } catch (e) {}

    showExit();
  }

  window.__chzHandleBack = handleBack; // للاختبار والاستخدام اليدوي

  function attach() {
    if (attach.done) return;
    attach.done = true;
    var P = appPlugin();
    if (!P || typeof P.addListener !== 'function') {
      attach.done = false;
      setTimeout(attach, 350);
      return;
    }
    try {
      P.addListener('backButton', function () { handleBack(); });
    } catch (e) {
      attach.done = false;
    }
  }

  try { trackNavigation(); } catch (e) {}

  // نسجّل المستمع فوراً (قبل اكتمال الصفحة) حتى لا يخرج التطبيق أثناء التحميل
  attach();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      try { trackNavigation(); } catch (e) {}
      attach();
    });
  }
})();
