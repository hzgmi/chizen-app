'use strict';

/*
 * CHIZEN — Realtime sender watchdog
 * ---------------------------------
 * Runs at the end of the 5-minute cron (`push-sender.yml`) and makes sure a
 * realtime listener job is alive. If the last heartbeat from the long-lived
 * listener (`push-realtime.yml`, repository_dispatch event `realtime`) is
 * older than the allowed window, it dispatches a fresh run.
 *
 * Env:
 *   FIREBASE_SERVICE_ACCOUNT  (secret)
 *   FIREBASE_PROJECT_ID       (optional, default cheezan-app)
 *   GH_TOKEN                  (GITHUB_TOKEN with contents:write)
 *   GITHUB_REPOSITORY         (owner/repo)
 *   RT_STALE_MINUTES          (default 12)
 */

const admin = require('firebase-admin');
const https = require('https');

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'cheezan-app';
const GH_TOKEN = String(process.env.GH_TOKEN || '').trim();
const REPO = String(process.env.GITHUB_REPOSITORY || '').trim();
const STALE_MS = Math.max(3, Number(process.env.RT_STALE_MINUTES || 12)) * 60000;

function tsToMs(value) {
  if (!value) return 0;
  if (typeof value === 'number') return value > 0 ? value : 0;
  if (value instanceof Date) return value.getTime();
  if (typeof value.toMillis === 'function') {
    try { return value.toMillis(); } catch (e) { return 0; }
  }
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  return 0;
}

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

function dispatchRealtime() {
  return new Promise(function (resolve) {
    const body = JSON.stringify({ event_type: 'realtime' });
    const req = https.request({
      hostname: 'api.github.com',
      path: '/repos/' + REPO + '/dispatches',
      method: 'POST',
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': 'Bearer ' + GH_TOKEN,
        'User-Agent': 'chizen-ensure-realtime',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    }, function (res) {
      let out = '';
      res.on('data', function (c) { out += c; });
      res.on('end', function () {
        console.log('[ensure-realtime] dispatch -> http', res.statusCode, out.slice(0, 120));
        resolve(res.statusCode === 204);
      });
    });
    req.on('error', function (e) {
      console.error('[ensure-realtime] dispatch error:', e && e.message);
      resolve(false);
    });
    req.setTimeout(15000, function () { req.destroy(new Error('dispatch timeout')); });
    req.write(body);
    req.end();
  });
}

async function main() {
  if (!GH_TOKEN || !REPO) {
    console.log('[ensure-realtime] missing GH_TOKEN/GITHUB_REPOSITORY — skip');
    return;
  }

  initAdmin();
  const db = admin.firestore();
  const snap = await db.collection('config').doc('push_chain').get();
  const d = snap.exists ? (snap.data() || {}) : {};
  const last = tsToMs(d.realtimeAt);
  const age = last ? Date.now() - last : Infinity;
  const stopped = d.realtimeStopped === true;

  console.log('[ensure-realtime] heartbeat age:',
    Number.isFinite(age) ? Math.round(age / 1000) + 's' : 'never',
    '| stopped:', stopped);

  if (!stopped && age < STALE_MS) {
    console.log('[ensure-realtime] listener is alive');
    return;
  }

  console.log('[ensure-realtime] listener is down — dispatching a new run');
  await dispatchRealtime();
}

main().catch(function (err) {
  console.error('[ensure-realtime] FATAL', err && err.stack ? err.stack : err);
  process.exit(1);
});
