// Service Worker — CHIZEN (web)
// Network-first للصفحات + كاش للصور والخطوط = سرعة على 3G/شبكات يمن نت + عمل جزئي بدون إنترنت.

var CACHE = 'chizen-v13';
var OFFLINE_PAGE = 'chizen.html';
var SDK = [
  'client/firebasejs/10.12.2/firebase-app-compat.js',
  'client/firebasejs/10.12.2/firebase-auth-compat.js',
  'client/firebasejs/10.12.2/firebase-firestore-compat.js',
  'client/firebasejs/10.12.2/firebase-storage-compat.js',
  'client/firebasejs/10.12.2/firebase-functions-compat.js',
  'firebasejs/10.12.2/firebase-app-compat.js',
  'firebasejs/10.12.2/firebase-auth-compat.js',
  'firebasejs/10.12.2/firebase-firestore-compat.js',
  'firebasejs/10.12.2/firebase-storage-compat.js',
  'firebasejs/10.12.2/firebase-functions-compat.js'
];

function putSafe(cache, request, response) {
  try {
    if (!response) return;
    if (response.status === 0 || response.ok) cache.put(request, response.clone());
  } catch (e) {}
}

function networkFirst(request, isPage, graceMs) {
  return caches.open(CACHE).then(function(cache) {
    return cache.match(request).then(function(cached) {
      return new Promise(function(resolve) {
        var settled = false;
        var wait = cached ? (graceMs || 1200) : 9000;
        var timer = setTimeout(function() {
          if (settled) return;
          settled = true;
          if (cached) { resolve(cached); return; }
          cache.match(OFFLINE_PAGE).then(function(fallback) {
            resolve(fallback || new Response('', { status: 504 }));
          });
        }, wait);

        fetch(request).then(function(response) {
          // نُخزّن النتيجة دائماً حتى لو تأخرت (مهم على 3G: أول تحميل بطيء ثم يصبح فورياً)
          putSafe(cache, request, response);
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(response);
        }).catch(function() {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cache.match(request).then(function(hit) {
            resolve(hit || (isPage ? cache.match(OFFLINE_PAGE) : null) || new Response('', { status: 504 }));
          });
        });
      });
    });
  });
}

function cacheFirst(request) {
  return caches.open(CACHE).then(function(cache) {
    return cache.match(request).then(function(hit) {
      var network = fetch(request).then(function(response) {
        putSafe(cache, request, response);
        return response;
      }).catch(function() { return hit || new Response('', { status: 504 }); });
      return hit || network;
    });
  });
}

self.addEventListener('install', function(event) {
  event.waitUntil(
    caches.open(CACHE).then(function(cache) {
      // نكاش الصفحة الرئيسية إن وُجدت (تختلف المسارات بين الويب والتطبيق)
      return Promise.all([
        cache.add(OFFLINE_PAGE).catch(function() {}),
        cache.add('icons/icon-192.png?v=20261208').catch(function() {})
      ].concat(SDK.map(function(u) { return cache.add(u).catch(function() {}); })));
    }).then(function() { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function(event) {
  event.waitUntil(
    caches.keys().then(function(names) {
      return Promise.all(names.filter(function(n){ return n !== CACHE; }).map(function(n){ return caches.delete(n); }));
    }).then(function() { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function(event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  // فحص الاتصال الحقيقي: طلبات __chz_net تذهب للشبكة دائماً ولا تُخدم من الكاش
  // (وإلا بدت الشبكة متصلة وهي مقطوعة). v9
  if (url.searchParams && url.searchParams.has('__chz_net')) return;

  // لا نتدخل في طلبات Firebase/Firestore أو أي API (نتركها للشبكة مباشرة)
  if (/(firestore\.googleapis\.com|identitytoolkit\.googleapis\.com|securetoken\.googleapis\.com|firebaseio\.com|cloudfunctions\.net)$/.test(url.hostname)) return;

  if (url.origin !== location.origin) {
    // صور المنتجات (بما فيها Firebase Storage) والخطوط الخارجية: من الكاش فوراً ثم تحديث بالخلفية
    if (req.destination === 'image' || req.destination === 'font' ||
        /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
      event.respondWith(cacheFirst(req));
    }
    return;
  }

  if (req.mode === 'navigate' || req.destination === 'document') {
    event.respondWith(networkFirst(req, true));
    return;
  }
  if (req.destination === 'image') {
    event.respondWith(cacheFirst(req));
    return;
  }
  // ملفات التطبيق الثابتة (JS/CSS/الخطوط): من الكاش مباشرة = فتح فوري حتى على 3G
  if (req.destination === 'script' || req.destination === 'style' || req.destination === 'font' ||
      /\.(?:js|css|woff2?|ttf|otf|eot)$/.test(url.pathname)) {
    event.respondWith(cacheFirst(req));
    return;
  }
  event.respondWith(networkFirst(req, false));
});

// Web Push handlers
self.addEventListener('push', function(event) {
  let data = {};
  try { data = event.data ? event.data.json() : {}; }
  catch (e) { data = { title: 'CHIZEN', body: event.data ? event.data.text() : 'إشعار جديد' }; }
  const title = data.title || 'CHIZEN';
  const options = {
    body: data.body || '',
    icon: 'icons/icon-192.png?v=20261208',
    badge: 'icons/badge-96.png?v=20261208',
    image: data.image || null,
    data: data.data || { url: data.url || 'chizen.html' },
    vibrate: [200, 100, 200],
    tag: 'chizen-notif',
    renotify: true,
    requireInteraction: false
  };
  event.waitUntil(
    self.registration.showNotification(title, options).then(function() {
      return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(clientList) {
        clientList.forEach(function(client) {
          if ('postMessage' in client) client.postMessage({ type: 'PUSH_RECEIVED' });
        });
      });
    })
  );
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  const d = event.notification.data || {};
  const url = d.url || 'chizen.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(list) {
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c.url.indexOf('chizen') !== -1 && 'focus' in c) return c.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
    })
  );
});