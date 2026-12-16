// 單字表的加密和解密（AES-GCM，密碼用 PBKDF2 拉長），瀏覽器和 Node 共用
const ROUNDS = 600000;
const toBase64 = (bytes) => { let s = ''; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s); };
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// 大小寫、空格、連字號打錯都沒關係
const tidy = (password) => password.toLowerCase().replace(/[\s-]/g, '');

async function deriveKey(password, salt, rounds) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(tidy(password)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function lock(text, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ROUNDS);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
  return { rounds: ROUNDS, salt: toBase64(salt), iv: toBase64(iv), data: toBase64(data) };
}

// 密碼不對時會丟出 OperationError
export async function unlock(locked, password) {
  const key = await deriveKey(password, fromBase64(locked.salt), locked.rounds);
  const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(locked.iv) }, key, fromBase64(locked.data));
  return new TextDecoder().decode(text);
}
