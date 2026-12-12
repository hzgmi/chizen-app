#!/usr/bin/env node
/*
 * Builds the self-contained `www` bundle that goes inside the Android APK.
 *
 * The web app lives in `client/` for the login screen, while the store itself
 * is `chizen.html` at the repository root (served as `../chizen.html` on the
 * web).  Inside the APK there is no parent folder, so the bundle must contain
 * every file the store needs, at paths the store expects.
 *
 * Steps:
 *   1. copy client/*        -> www/
 *   2. copy chizen.html     -> www/chizen.html
 *   3. copy sw.js           -> www/sw.js
 *   4. copy any root file referenced by chizen.html that is missing in www
 *   5. patch www/index.html   ../chizen.html -> chizen.html
 *   6. patch www/chizen.html  "client/xxx"   -> "xxx"
 *   7. verify that every local reference resolves inside www
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const www = path.join(root, 'www');

function rimraf(p) { fs.rmSync(p, { recursive: true, force: true }); }

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function localRefs(html) {
  const refs = new Set();
  const re = /(?:src|href)=["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(html))) {
    let u = m[1].trim();
    if (!u) continue;
    if (/^(https?:|data:|blob:|#|mailto:|tel:|javascript:)/i.test(u)) continue;
    if (u.includes('${')) continue; // inline JS template, not a file
    u = u.split('?')[0].split('#')[0];
    if (u.startsWith('./')) u = u.slice(2);
    if (!u || u.endsWith('/')) continue;
    refs.add(u);
  }
  return [...refs];
}

function copyIfMissingFromRoot(rel) {
  const inWww = path.join(www, rel);
  if (fs.existsSync(inWww)) return;
  const inRoot = path.join(root, rel);
  if (!fs.existsSync(inRoot)) return;
  const stat = fs.statSync(inRoot);
  if (stat.isDirectory()) copyDir(inRoot, inWww);
  else {
    fs.mkdirSync(path.dirname(inWww), { recursive: true });
    fs.copyFileSync(inRoot, inWww);
  }
}

rimraf(www);
copyDir(path.join(root, 'client'), www);
fs.copyFileSync(path.join(root, 'chizen.html'), path.join(www, 'chizen.html'));
// الخدمة الأساسية للتطبيق هي النسخة الجذرية (تحتوي على مستمعات Firestore الحقيقية)
if (fs.existsSync(path.join(root, 'firebase-service.js'))) {
  fs.copyFileSync(path.join(root, 'firebase-service.js'), path.join(www, 'firebase-service.js'));
}
if (fs.existsSync(path.join(root, 'sw.js'))) {
  fs.copyFileSync(path.join(root, 'sw.js'), path.join(www, 'sw.js'));
}

// 4. bring in root-level files the store references (booking css/js, reviews, ...)
for (const rel of localRefs(fs.readFileSync(path.join(root, 'chizen.html'), 'utf8'))) {
  // client/* موجودة أصلاً في جذر الحزمة بعد النسخ، وstep 6 يعيد كتابة المسارات
  if (rel.indexOf('client/') === 0) continue;
  copyIfMissingFromRoot(rel);
}

// 5. the login page must land on the local copy of the store
let index = fs.readFileSync(path.join(www, 'index.html'), 'utf8');
const before = index;
index = index.split('../chizen.html').join('chizen.html');
if (index !== before) fs.writeFileSync(path.join(www, 'index.html'), index);

// 6. store refs that point at the web `client/` folder resolve to the bundle root
let store = fs.readFileSync(path.join(www, 'chizen.html'), 'utf8');
store = store.split('="client/').join('="');
store = store.split("='client/").join("='");
// 6b. داخل تطبيق الأندرويد: فحص الإنترنت يتم في شاشة Flutter الأصلية، لذلك نُعطّل بوابة الويب المحلية فقط
//     (نسخة الموقع الخارجية تبقى محمية بالبوابة كما هي).
if (store.indexOf('__CHZ_NATIVE_GATE') === -1) {
  const gateLine = 'window.__CHZ_STRICT_GATE = true;';
  if (store.indexOf(gateLine) === -1) {
    console.error('[prepare-www] gate line not found; cannot mark native shell');
    process.exit(1);
  }
  store = store.replace(
    gateLine,
    gateLine + ' window.__CHZ_NET_OK = true; window.__CHZ_NATIVE_GATE = true; return;'
  );
}
fs.writeFileSync(path.join(www, 'chizen.html'), store);

// 7. verify everything the store needs is really inside www
const missing = localRefs(store).filter(rel => !fs.existsSync(path.join(www, rel)));
if (missing.length) {
  console.error('[prepare-www] missing files in www:', missing);
  process.exit(1);
}
if (/\.\.\/chizen\.html/.test(fs.readFileSync(path.join(www, 'index.html'), 'utf8'))) {
  console.error('[prepare-www] index.html still points outside the bundle');
  process.exit(1);
}
console.log('[prepare-www] ok:', fs.readdirSync(www).length, 'entries');
