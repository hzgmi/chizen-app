/* CHIZEN — Firebase Service v4 (Ready immediately) */
window.esc = function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
    return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
  });
};

window.FB = {
  app: null, auth: null, db: null, ready: false, currentUser: null,

  init: async function() {
    // ═══ فحص سريع للتبعيات ═══
    if (!window.firebase) {
      console.error('[FB] Firebase SDK غير محمّل');
      this.ready = true;
      return false;
    }
    if (!window.FIREBASE_CONFIG || !window.FIREBASE_CONFIG.apiKey) {
      console.error('[FB] Firebase config مفقود');
      this.ready = true;
      return false;
    }

    try {
      this.app = (!firebase.apps.length) ? firebase.initializeApp(window.FIREBASE_CONFIG) : firebase.app();
      this.auth = firebase.auth();
      this.db = firebase.firestore();
      // شبكات يمن نت/3G/البروكسيات: التحوّل التلقائي إلى Long-Polling عند حجب البث
      try {
        this.db.settings({ experimentalAutoDetectLongPolling: true, ignoreUndefinedProperties: true });
      } catch (e0) {}

      // ═══ الأهم: ready = true فوراً قبل أي await ═══
      this.ready = true;
      console.log('[FB] Ready immediately');

      // ═══ كل ما يلي يعمل في الخلفية بدون تعطيل الواجهة ═══
      try {
        this.auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).then(function(){
          console.log('[FB] Persistence LOCAL ✓');
        }).catch(function(e){ console.warn('[FB] Persistence:', e); });
      } catch(e) {}

      try {
        this.db.enablePersistence().catch(function(e){ console.warn('[FB] db:', e.code); });
      } catch(e) {}

      var self = this;
      try {
        this.auth.onAuthStateChanged(function(user) {
          self.currentUser = user;
          console.log('[FB] User:', user ? user.email : 'null');
        });
      } catch(e) { console.warn('[FB] onAuth:', e); }

      return true;
    } catch (e) {
      console.error('[FB] Init failed:', e);
      this.ready = true;
      return false;
    }
  },

  onAuthChange: function(cb) {
    if (!this.auth) { cb(null); return; }
    this.auth.onAuthStateChanged(function(user){ FB.currentUser = user; cb(user); });
  },
  sendWhatsAppMessage: function(phone, message) {
    try {
      if (!phone) return false;
      var num = String(phone).replace(/[^0-9+]/g, '');
      if (!num) return false;
      if (num.length === 9 && num.charAt(0) === '7') num = '967' + num;
      var url = 'https://wa.me/' + num + '?text=' + encodeURIComponent(message || '');
      var w = window.open(url, '_blank', 'noopener,noreferrer');
      if (w) w.opener = null;
      return true;
    } catch(e) {
      console.warn('[FB] sendWhatsAppMessage failed:', e && e.message);
      return false;
    }
  },
  loginEmail: async function(email, password) {
    if (!this.auth) throw { code: 'auth/not-ready', message: 'Firebase غير جاهز' };
    return await this.auth.signInWithEmailAndPassword(email, password);
  },
  signupEmail: async function(email, password) {
    if (!this.auth) throw { code: 'auth/not-ready', message: 'Firebase غير جاهز' };
    return await this.auth.createUserWithEmailAndPassword(email, password);
  },
  loginGoogle: async function() {
    if (!this.auth) throw { code: 'auth/not-ready', message: 'Firebase غير جاهز' };
    try { this.auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL); } catch(e) {}
    var provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    return await this.auth.signInWithPopup(provider);
  },
  handleGoogleRedirect: async function() {
    if (!this.auth) return null;
    try { var r = await this.auth.getRedirectResult(); return (r && r.user) ? r.user : null; } catch(e) { return null; }
  },
  logout: async function() {
    // إلغاء إشعارات المتصفح قبل الخروج حتى لا تصل إشعارات هذا الحساب بعد خروجه
    try { if (window.WebPush && typeof window.WebPush.unsubscribe === 'function') await window.WebPush.unsubscribe(); } catch(e) { console.warn('[logout] webpush unsubscribe:', e && e.message); }
    if (!this.auth) return; await this.auth.signOut();
  },
  _authUser: function() {
    return (this.auth && this.auth.currentUser) || this.currentUser || null;
  },
  _realName: function(user) {
    if (!user) return '';
    var n = String(user.displayName || '').trim();
    if (!n && user.providerData && user.providerData.length) {
      for (var i = 0; i < user.providerData.length; i++) {
        var pd = user.providerData[i] || {};
        if (pd.displayName && String(pd.displayName).trim()) { n = String(pd.displayName).trim(); break; }
      }
    }
    return n;
  },
  _looksLikeEmail: function(v, email) {
    v = String(v || '').trim();
    if (!v) return false;
    if (v.indexOf('@') > -1) return true;
    if (!email) return false;
    email = String(email).trim().toLowerCase();
    var local = email.split('@')[0];
    return v.toLowerCase() === email || v.toLowerCase() === local;
  },
  updateDisplayName: async function(name) {
    var user = this._authUser();
    if (!user) return;
    await user.updateProfile({ displayName: name });
    this.currentUser = this.auth.currentUser;
  },
  sendPasswordReset: async function(email) {
    if (!this.auth) throw { code: 'auth/not-ready', message: 'Firebase غير جاهز' };
    return await this.auth.sendPasswordResetEmail(email);
  },
  getUserId: function() { var u = this._authUser(); return u ? u.uid : null; },
  getUserEmail: function() { var u = this._authUser(); return u ? u.email : null; },
  getUserName: function() { var u = this._authUser(); return u ? (u.displayName || '') : ''; },

  // يحفظ/يصلح بيانات المستخدم الحقيقية (الاسم من مزوّد الدخول، وليس البريد)
  syncUserProfile: async function(user) {
    user = user || this._authUser();
    if (!this.db || !user || !user.uid) return null;
    // لا ننشئ/نحدّث ملف عميل لزائر مجهول
    if (user.isAnonymous) return null;
    var ref = this.db.collection('users').doc(user.uid);
    var existing = {};
    try { var snap = await ref.get(); if (snap.exists) existing = snap.data() || {}; } catch(e) {}
    var realName = this._realName(user);
    var storedName = String(existing.name || '').trim();
    var badStored = !storedName || this._looksLikeEmail(storedName, user.email);
    var patch = {
      uid: user.uid,
      email: user.email || existing.email || '',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    if (realName && (badStored || !existing.name)) patch.name = realName;
    else if (!existing.name) patch.name = 'مستخدم';
    if (user.photoURL && !existing.avatar) patch.avatar = user.photoURL;
    if (!existing.createdAt) patch.createdAt = firebase.firestore.FieldValue.serverTimestamp();
    if (existing.loyaltyPoints == null) patch.loyaltyPoints = 240;
    try { await ref.set(patch, { merge: true }); } catch(e) { console.warn('[FB] syncUserProfile:', e.message); return existing; }
    if (realName && !String(user.displayName || '').trim()) {
      try { await user.updateProfile({ displayName: realName }); this.currentUser = this.auth.currentUser; } catch(e) {}
    }
    var out = Object.assign({}, existing, patch);
    delete out.updatedAt;
    delete out.createdAt;
    return out;
  },

  saveUserProfile: async function(data) {
    var user = this._authUser();
    if (!this.db || !user) return false;
    // لا ننشئ/نحدّث ملف عميل لزائر مجهول
    if (user.isAnonymous) return false;
    var payload = Object.assign({}, data || {});
    if (!String(payload.name || '').trim()) delete payload.name;
    payload.updatedAt = firebase.firestore.FieldValue.serverTimestamp();
    payload.email = user.email || payload.email || '';
    payload.uid = user.uid;
    await this.db.collection('users').doc(user.uid).set(payload, { merge: true });
    return true;
  },
  getUserProfile: async function() {
    var user = this._authUser();
    if (!this.db || !user) return null;
    try { var doc = await this.db.collection('users').doc(user.uid).get(); return doc.exists ? doc.data() : null; } catch(e) { return null; }
  },
  getAllUsers: async function() {
    if (!this.db) return [];
    try { var snap = await this.db.collection('users').limit(500).get(); var arr = []; snap.forEach(function(doc){ var d = doc.data(); d.uid = doc.id; arr.push(d); }); return arr; } catch(e) { return []; }
  },
  deleteUser: async function(uid) { if (!this.db) return; await this.db.collection('users').doc(uid).delete(); },

  getProducts: async function() {
    if (!this.db) return [];
    try {
      var snap = await this.db.collection('products').limit(500).get();
      var arr = [];
      snap.forEach(function(doc){ var d = doc.data(); if (d.active === false) return; d.id = doc.id; arr.push(d); });
      return arr;
    } catch(e) { return []; }
  },
  addProduct: async function(p) {
    if (!this.db) throw new Error('Firebase not ready');
    var pl = Object.assign({}, p); delete pl.id;
    pl.createdAt = firebase.firestore.FieldValue.serverTimestamp();
    var ref = await this.db.collection('products').add(pl); return ref.id;
  },
  updateProduct: async function(id, p) {
    if (!this.db) throw new Error('Firebase not ready');
    var pl = Object.assign({}, p); delete pl.id;
    pl.updatedAt = firebase.firestore.FieldValue.serverTimestamp();
    await this.db.collection('products').doc(id).update(pl);
  },
  deleteProduct: async function(id) { if (!this.db) return; await this.db.collection('products').doc(id).delete(); },

  getBanners: async function() {
    if (!this.db) return null;
    try { var doc = await this.db.collection('config').doc('banners').get(); if (!doc.exists) return null; var d = doc.data(); return (d && d.list && d.list.length) ? d.list : null; } catch(e) { return null; }
  },
  setBanners: async function(list) {
    if (!this.db) return;
    await this.db.collection('config').doc('banners').set({ list: list, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
  },
  getConfig: async function(key) {
    if (!this.db) return null;
    try { var doc = await this.db.collection('config').doc(key).get(); return doc.exists ? doc.data() : null; } catch(e) { return null; }
  },
  setConfig: async function(key, data) {
    if (!this.db) return;
    var pl = Object.assign({}, data);
    pl.updatedAt = firebase.firestore.FieldValue.serverTimestamp();
    await this.db.collection('config').doc(key).set(pl, { merge: true });
  },
  getDeal: async function() {
    if (!this.db) return null;
    try { var doc = await this.db.collection('config').doc('deal').get(); return doc.exists ? doc.data() : null; } catch(e) { return null; }
  },
  setDeal: async function(deal) {
    if (!this.db) return;
    var pl = Object.assign({}, deal);
    pl.updatedAt = firebase.firestore.FieldValue.serverTimestamp();
    await this.db.collection('config').doc('deal').set(pl, { merge: true });
  },
  deleteDeal: async function() { if (!this.db) return; await this.db.collection('config').doc('deal').delete(); },

  // ═══ دوال الاستماع اللحظي (onSnapshot) ═══

  listenToConfig: function(key, callback) {
    if (!this.db) { callback(null); return function(){}; }
    return this.db.collection('config').doc(key).onSnapshot(function(doc){
      callback(doc.exists ? doc.data() : null);
    }, function(err){ console.warn('[listenToConfig]', key, err.message); callback(null); });
  },

  listenToUserOrders: function(uid, callback) {
    if (!this.db || !uid) { callback([]); return function(){}; }
    return this.db.collection('orders')
      .where('userId', '==', uid)
      .limit(50)
      .onSnapshot(function(snap){
        var arr = [];
        snap.forEach(function(d){ var o = d.data(); o.id = d.id; arr.push(o); });
        // ترتيب محلي (بدون فهرس مركّب)
        arr.sort(function(a,b){
          function ms(v){ try { return v && v.toDate ? v.toDate().getTime() : new Date(v).getTime(); } catch(e){ return 0; } }
          return ms(b.createdAt) - ms(a.createdAt);
        });
        callback(arr);
      }, function(err){ console.warn('[listenToUserOrders]', err.message); callback([]); });
  },

  listenToNotifications: function(callback) {
    if (!this.db || !this.currentUser) { callback([]); return function(){}; }
    var uid = this.currentUser.uid;
    var mine = [], all = [];
    function emit() {
      var seen = {}, out = [];
      mine.concat(all).forEach(function(n){ if (n && n.id && !seen[n.id]) { seen[n.id] = 1; out.push(n); } });
      out.sort(function(a,b){
        function ms(v){ try { return v && v.toDate ? v.toDate().getTime() : new Date(v).getTime(); } catch(e){ return 0; } }
        return ms(b.createdAt) - ms(a.createdAt);
      });
      callback(out);
    }
    var u1 = this.db.collection('notifications').where('userId','==',uid).limit(50).onSnapshot(function(snap){
      mine = []; snap.forEach(function(d){ var n = d.data(); n.id = d.id; mine.push(n); }); emit();
    }, function(err){ console.warn('[listenToNotifications:mine]', err.message); });
    var u2 = this.db.collection('notifications').where('userId','==','ALL').limit(50).onSnapshot(function(snap){
      all = []; snap.forEach(function(d){ var n = d.data(); n.id = d.id; all.push(n); }); emit();
    }, function(err){ console.warn('[listenToNotifications:all]', err.message); });
    return function(){ try { u1(); } catch(e){} try { u2(); } catch(e){} };
  },

  listenToProducts: function(callback) {
    if (!this.db) { callback([]); return function(){}; }
    return this.db.collection('products').limit(100).onSnapshot(function(snap){
      var arr = [];
      snap.forEach(function(d){ var p = d.data(); if (p.active === false) return; p.id = d.id; arr.push(p); });
      callback(arr);
    }, function(err){ console.warn('[listenToProducts]', err.message); callback([]); });
  },

  listenToDeal: function(callback) {
    if (!this.db) { callback(null); return function(){}; }
    return this.db.collection('config').doc('deal').onSnapshot(function(doc){
      callback(doc.exists ? doc.data() : null);
    }, function(err){ console.warn('[listenToDeal]', err.message); callback(null); });
  },

  listenToBanners: function(callback) {
    if (!this.db) { callback([]); return function(){}; }
    return this.db.collection('config').doc('banners').onSnapshot(function(doc){
      callback(doc.exists ? doc.data() : null);
    }, function(err){ console.warn('[listenToBanners]', err.message); callback(null); });
  },

  listenToCategories: function(callback) {
    if (!this.db) { callback([]); return function(){}; }
    return this.db.collection('config').doc('categories').onSnapshot(function(doc){
      callback(doc.exists ? doc.data() : null);
    }, function(err){ console.warn('[listenToCategories]', err.message); callback(null); });
  },


  getUserOrders: async function() {
    if (!this.db || !this.currentUser) return [];
    try {
      var snap = await this.db.collection('orders').where('userId','==',this.currentUser.uid).limit(200).get();
      var arr = []; snap.forEach(function(doc){ var d = doc.data(); d.id = doc.id; arr.push(d); });
      arr.sort(function(a,b){ return ((b.createdAt&&b.createdAt.seconds)||0) - ((a.createdAt&&a.createdAt.seconds)||0); });
      return arr;
    } catch(e) { return []; }
  },
  getAllOrders: async function() {
    if (!this.db) return [];
    try { var snap = await this.db.collection('orders').limit(300).get(); var arr = []; snap.forEach(function(doc){ var d = doc.data(); d.id = doc.id; arr.push(d); }); return arr; } catch(e) { return []; }
  },
  addOrder: async function(order) {
    if (!this.db) throw new Error('Firebase not ready');
    order.userId = this.getUserId(); order.userEmail = this.getUserEmail();
    order.createdAt = firebase.firestore.FieldValue.serverTimestamp();
    var ref = await this.db.collection('orders').add(order); return ref.id;
  },
  updateOrderStatus: async function(id, status) {
    if (!this.db) return;
    await this.db.collection('orders').doc(id).update({ status: status, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
  },
  deleteOrder: async function(id) { if (!this.db) return; await this.db.collection('orders').doc(id).delete(); },

  getNotifications: async function() {
    if (!this.db || !this.currentUser) return [];
    try {
      var a1 = await this.db.collection('notifications').where('userId','==',this.currentUser.uid).limit(50).get();
      var a2 = await this.db.collection('notifications').where('userId','==','ALL').limit(50).get();
      var arr = []; a1.forEach(function(doc){ var d = doc.data(); d.id = doc.id; arr.push(d); }); a2.forEach(function(doc){ var d = doc.data(); d.id = doc.id; arr.push(d); });
      arr.sort(function(a,b){ return ((b.createdAt&&b.createdAt.seconds)||0) - ((a.createdAt&&a.createdAt.seconds)||0); });
      return arr.slice(0, 60);
    } catch(e) { return []; }
  },
  addNotification: async function(notif) {
    if (!this.db) return;
    var pl = Object.assign({ userId: 'ALL' }, notif);
    pl.createdAt = firebase.firestore.FieldValue.serverTimestamp();
    await this.db.collection('notifications').add(pl);
  },
  addUserNotification: async function(uid, notif) {
    if (!this.db) return;
    var pl = Object.assign({ userId: uid }, notif);
    pl.createdAt = firebase.firestore.FieldValue.serverTimestamp();
    await this.db.collection('notifications').add(pl);
  },

  updateUserPoints: async function(points) {
    if (!this.db || !this.currentUser) return;
    if (this.currentUser.isAnonymous) return;
    await this.db.collection('users').doc(this.currentUser.uid).set({ loyaltyPoints: points, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
  }
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function(){ FB.init(); });
else FB.init();
