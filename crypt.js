// 單字表的加密和解密（AES-GCM，密碼用 PBKDF2 拉長），瀏覽器和 Node 共用
const ROUNDS = 600000;
const toBase64 = (bytes) => { let s = ''; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s); };
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// 大小寫、空格、連字號打錯都沒關係
const tidy = (password) => password.toLowerCase().replace(/[\s-]/g, '');

async function deriveBits(password, salt, rounds) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(tidy(password)), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, base, 256);
}
const toKey = (bits) => crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function seal(bytes, bits) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await toKey(bits), bytes);
  return { iv: toBase64(iv), data: toBase64(data) };
}
const open = async ({ iv, data }, bits) =>
  crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(iv) }, await toKey(bits), fromBase64(data));

// 內容用主密碼的鑰匙加密；其他人的密碼各自打開一份同樣的鑰匙。
// 每次加密都換 salt，所以鑰匙也會換，拿掉的密碼打不開之後的版本
export async function lock(text, password, others = []) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const main = await deriveBits(password, salt, ROUNDS);
  const keys = await Promise.all(others.map(async (other) => seal(main, await deriveBits(other, salt, ROUNDS))));
  return { rounds: ROUNDS, salt: toBase64(salt), ...await seal(new TextEncoder().encode(text), main), keys };
}

// 密碼不對時會丟出 OperationError
export async function unlock(locked, password) {
  const bits = await deriveBits(password, fromBase64(locked.salt), locked.rounds);
  const tries = (locked.keys ?? []).map((key) => open(key, bits));
  const main = await Promise.any(tries).catch(() => bits);
  return new TextDecoder().decode(await open(locked, main));
}
