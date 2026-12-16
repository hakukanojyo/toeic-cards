// 把本機的 words.json 加密成 words.locked.json。用法：npm run lock
import { readFileSync, writeFileSync } from 'node:fs';
import { lock, unlock } from '../crypt.js';
import { hasBlank, parseImport } from '../transfer.js';

const file = (name) => new URL(`../${name}`, import.meta.url);
const text = readFileSync(file('words.json'), 'utf8');
const password = readFileSync(file('單字密碼.txt'), 'utf8').trim();

const { error, skipped, invalid, added } = parseImport(text, [], '2000-01-01');
const badBlank = error ? [] : JSON.parse(text).filter((w) => w.blank && !hasBlank(w)).map((w) => w.word);
if (error || skipped.length || invalid.length || badBlank.length) {
  console.error('words.json 有問題，沒有加密：', error ?? { 重複: skipped, 缺欄位: invalid, 片語裡找不到空格的字: badBlank });
  process.exit(1);
}
const locked = await lock(text, password);
if (await unlock(locked, password) !== text) throw new Error('加密後解不回來');
writeFileSync(file('words.locked.json'), JSON.stringify(locked) + '\n');
console.log(`已加密 ${added.length} 個單字`);
