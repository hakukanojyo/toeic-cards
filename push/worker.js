// 晚上提醒：每天台灣時間 8 點，通知今天還沒打開 App 的人
// 只存不記名的編號、推播位址、最後打開的日期和連續天數，不存名字或單字
// 部署和設定見 README.md「晚上提醒」

const ORIGIN = 'https://hakukanojyo.github.io';
const PUSH_HOSTS = /^(fcm\.googleapis\.com|[\w.-]+\.push\.apple\.com|[\w.-]+\.notify\.windows\.com|updates\.push\.services\.mozilla\.com)$/;
const ID = /^[0-9a-f-]{36}$/;

const SCHEMA = 'CREATE TABLE IF NOT EXISTS subs (id TEXT PRIMARY KEY, sub TEXT NOT NULL, seen TEXT, streak INTEGER DEFAULT 0)';

const taipei = (offset = 0) => new Date(Date.now() + offset * 864e5).toLocaleDateString('sv', { timeZone: 'Asia/Taipei' });

export default {
  async fetch(req, env) {
    const cors = { 'access-control-allow-origin': ORIGIN, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const reply = (status) => new Response(null, { status, headers: cors });
    if (req.method !== 'POST') return reply(404);

    const text = await req.text();
    if (text.length > 4096) return reply(413);
    let body;
    try { body = JSON.parse(text); } catch { return reply(400); }
    if (!ID.test(body?.id ?? '')) return reply(400);
    const streak = Math.max(0, Math.min(9999, Number(body.streak) | 0));
    await env.DB.exec(SCHEMA);

    const path = new URL(req.url).pathname;
    if (path === '/subscribe') {
      const sub = body.sub;
      let host = '';
      try { host = new URL(sub.endpoint).protocol === 'https:' ? new URL(sub.endpoint).hostname : ''; } catch {}
      if (!PUSH_HOSTS.test(host) || typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string') return reply(400);
      const clean = JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
      await env.DB.prepare('INSERT INTO subs (id, sub, seen, streak) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET sub = ?2, seen = ?3, streak = ?4')
        .bind(body.id, clean, taipei(), streak).run();
      return reply(204);
    }
    if (path === '/seen') {
      await env.DB.prepare('UPDATE subs SET seen = ?2, streak = ?3 WHERE id = ?1').bind(body.id, taipei(), streak).run();
      return reply(204);
    }
    if (path === '/unsubscribe') {
      await env.DB.prepare('DELETE FROM subs WHERE id = ?1').bind(body.id).run();
      return reply(204);
    }
    // 測試用：帶著 TEST_KEY 才能叫伺服器馬上發一則給指定的編號
    if (path === '/test' && env.TEST_KEY && req.headers.get('x-test-key') === env.TEST_KEY) {
      const row = await env.DB.prepare('SELECT * FROM subs WHERE id = ?1').bind(body.id).first();
      if (!row) return reply(404);
      const status = await deliver(env, row, { title: '曲線複習', body: '測試通知 收到就成功了' });
      return new Response(String(status), { headers: cors });
    }
    return reply(404);
  },

  async scheduled(event, env) {
    await env.DB.exec(SCHEMA);
    const today = taipei();
    const yesterday = taipei(-1);
    const { results } = await env.DB.prepare('SELECT * FROM subs WHERE seen IS NULL OR seen <> ?1').bind(today).all();
    await Promise.all(results.map((row) => deliver(env, row, {
      title: '曲線複習',
      body: row.seen === yesterday && row.streak >= 2 ? `已經連續 ${row.streak} 天 今天還沒翻卡` : '今天還沒翻卡 來看幾張吧',
    })));
  },
};

// 送出一則通知；手機已經關掉通知的（404、410）就刪掉
async function deliver(env, row, message) {
  try {
    const status = await send(env, JSON.parse(row.sub), JSON.stringify(message));
    if (status === 404 || status === 410) await env.DB.prepare('DELETE FROM subs WHERE id = ?1').bind(row.id).run();
    return status;
  } catch {
    return 0;
  }
}

/* ---------- Web Push（RFC 8291 加密、RFC 8292 VAPID 簽章），只用 Web Crypto ---------- */

const enc = new TextEncoder();
const b64u = {
  decode: (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
  encode: (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
};
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

async function vapid(env, endpoint) {
  const header = b64u.encode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u.encode(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: `${ORIGIN}/toeic-cards/`,
  })));
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${claims}`));
  return `vapid t=${header}.${claims}.${b64u.encode(sig)}, k=${env.VAPID_PUBLIC}`;
}

export async function encrypt(sub, payload) {
  const uaPublic = b64u.decode(sub.keys.p256dh);
  const auth = b64u.decode(sub.keys.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const peer = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, local.privateKey, 256));

  const ikm = await hmac(await hmac(auth, shared), concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, [1]));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), [1]))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), [1]))).slice(0, 12);

  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(payload), [2])));
  return concat(salt, [0, 0, 16, 0], [asPublic.length], asPublic, body); // 記錄大小 4096
}

async function send(env, sub, payload) {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      authorization: await vapid(env, sub.endpoint),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: '43200',
      urgency: 'normal',
    },
    body: await encrypt(sub, payload),
  });
  return res.status;
}
