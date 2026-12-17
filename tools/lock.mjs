// 把本機的 words.json 加密成 words.locked.json。用法：npm run lock
// 單字密碼.txt：第一行是主密碼，之後每行「名字 密碼」。只寫名字會自動產生密碼，刪掉那行就停用
import { randomInt } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { lock, unlock } from '../crypt.js';
import { hasBlank, parseImport } from '../transfer.js';

const file = (name) => new URL(`../${name}`, import.meta.url);
const text = readFileSync(file('words.json'), 'utf8');
const [password, ...lines] = readFileSync(file('單字密碼.txt'), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'; // 不用容易看錯的 0 o 1 l i
const newPassword = () => Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-');
const friends = lines.map((l) => { const [name, ...rest] = l.split(/\s+/); return { name, password: rest.join('') || newPassword() }; });
const everyone = [password, ...friends.map((f) => f.password)];
if (!password || new Set(everyone).size !== everyone.length) throw new Error('單字密碼.txt 是空的，或有重複的密碼');

const { error, skipped, invalid, added } = parseImport(text, [], '2000-01-01');
const badBlank = error ? [] : JSON.parse(text).filter((w) => w.blank && !hasBlank(w)).map((w) => w.word);
if (error || skipped.length || invalid.length || badBlank.length) {
  console.error('words.json 有問題，沒有加密：', error ?? { 重複: skipped, 缺欄位: invalid, 片語裡找不到空格的字: badBlank });
  process.exit(1);
}
const locked = await lock(text, password, everyone.slice(1));
for (const p of everyone) if (await unlock(locked, p) !== text) throw new Error('加密後解不回來');
writeFileSync(file('單字密碼.txt'), [password, ...friends.map((f) => `${f.name} ${f.password}`)].join('\n') + '\n');
writeFileSync(file('words.locked.json'), JSON.stringify(locked) + '\n');
console.log(`已加密 ${added.length} 個單字，${everyone.length} 組密碼`);
