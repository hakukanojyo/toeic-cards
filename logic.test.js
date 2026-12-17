import test from 'node:test';
import assert from 'node:assert/strict';
import * as s from './schedule.js';
import * as t from './transfer.js';
import { lock, unlock } from './crypt.js';

const T = '2026-12-31';
const word = (o = {}) => ({
  id: o.word ?? 'a', word: 'a', zh: '甲', stage: 0, due: T, mastered: false,
  lapses: 0, reviews: 0, last: null, added: T, ...o,
});
const data = (words, date = T, days = []) => ({ words, days, removed: [], session: s.newSession(date) });
const top = (d) => s.buildQueue(d.words, d.session)[0];
const ids = (d) => s.buildQueue(d.words, d.session).map((c) => c.word.id + (c.repeat ? '*' : ''));
const grade = (d, g) => s.rate(d, top(d), g);

test('記得：每一關的間隔，最後變成熟了', () => {
  let d = data([word()]);
  for (const [stage, gap] of [[1, 1], [2, 2], [3, 4], [4, 7], [5, 15], [6, 30]]) {
    const today = d.session.date;
    d = grade(d, 'known');
    assert.equal(d.words[0].stage, stage);
    assert.equal(d.words[0].due, s.addDays(today, gap));
    d = { ...d, session: s.newSession(d.words[0].due) };
  }
  d = grade(d, 'known');
  assert.deepEqual([d.words[0].mastered, d.words[0].due, d.words[0].reviews], [true, null, 7]);
  assert.equal(top(d), undefined);
});

test('跨月、跨年日期', () => {
  assert.equal(s.addDays(T, 1), '2027-01-01');
  assert.equal(s.addDays('2027-03-01', -1), '2027-02-28');
});

test('模糊：留在原關、明天', () => {
  const d = grade(data([word({ stage: 4 })]), 'fuzzy');
  assert.deepEqual([d.words[0].stage, d.words[0].due, d.words[0].lapses], [4, '2027-01-01', 0]);
  assert.deepEqual(ids(d), []);
});

test('忘了：第 1 關、最後再出現一次，重複那次不動排程', () => {
  for (const g of ['known', 'fuzzy', 'forgot']) {
    let d = grade(data([word({ stage: 4 }), word({ id: 'b', word: 'b' })]), 'forgot');
    assert.deepEqual([d.words[0].stage, d.words[0].due, d.words[0].lapses], [1, '2027-01-01', 1]);
    assert.deepEqual(ids(d), ['b', 'a*']);
    d = grade(d, 'known');
    const kept = d.words[0];
    d = grade(d, g);
    assert.deepEqual(ids(d), []);
    assert.equal(d.words[0], kept);
    assert.equal(s.countOn(d.days, T), 2);
    d = grade({ ...d, words: [kept], session: s.newSession('2027-01-01') }, 'known');
    assert.deepEqual([d.words[0].stage, d.words[0].due], [2, '2027-01-03']);
  }
});

test('排序：逾期先、同一天忘過多的先；未到期和今天看過的不出現', () => {
  const d = data([
    word({ id: 'a' }), word({ id: 'b', lapses: 3 }), word({ id: 'c', due: '2026-12-01' }),
    word({ id: 'd', due: '2027-01-01' }), word({ id: 'e', last: T }),
    word({ id: 'f', due: null, mastered: true }),
  ]);
  assert.deepEqual(ids(d), ['c', 'b', 'a']);
});

test('復原：一般評分、忘了、重複那次都完整還原並回到最前面', () => {
  const start = data([word(), word({ id: 'b', word: 'b' })]);
  for (const g of ['known', 'fuzzy', 'forgot']) {
    const d = s.undoLast(grade(start, g));
    assert.deepEqual([d.words, d.days, ids(d)], [start.words, start.days, ids(start)]);
    assert.equal(d.session.undo, null);
  }
  const atRepeat = grade(grade(start, 'forgot'), 'known');
  const d = s.undoLast(grade(atRepeat, 'known'));
  assert.deepEqual([d.words, d.days, ids(d)], [atRepeat.words, atRepeat.days, ['a*']]);
  const late = s.undoLast({ ...grade(start, 'known') });
  late.words = [...late.words, word({ id: 'z', due: '2026-01-01' })];
  assert.equal(top(late).word.id, 'a');
});

test('刪除：重複和復原都不會留下它', () => {
  const d = s.removeWord(grade(data([word()]), 'forgot'), 'a');
  assert.deepEqual([d.words, ids(d), d.session.undo], [[], [], null]);
});

test('連續天數', () => {
  const days = ['2026-12-28', '2026-12-29', '2026-12-30'].map((date) => ({ date, count: 1 }));
  assert.equal(s.streak(days, T), 3);
  assert.equal(s.streak([...days, { date: T, count: 2 }], T), 4);
  assert.equal(s.streak(days, '2027-01-01'), 0);
});

test('匯入：略過重複、列出缺欄位、接受程式碼框', () => {
  const json = JSON.stringify([
    { word: 'Confirm', zh: '確認' }, { word: 'invoice', zh: '發票', pos: 'n.' },
    { word: 'INVOICE', zh: '發票' }, { word: 'x' }, null,
  ]);
  const r = t.parseImport('```json\n' + json + '\n```', [word({ word: 'confirm' })], T);
  assert.deepEqual(r.added.map((w) => [w.word, w.stage, w.due, w.last]), [['invoice', 0, T, null]]);
  assert.deepEqual([r.skipped, r.invalid], [['Confirm', 'INVOICE'], ['x', '第 5 筆']]);
  assert.ok(t.parseImport('[{', [], T).error);
  assert.ok(t.parseImport('{"a":1}', [], T).error);
  assert.ok(t.parseImport('null', [], T).error);
});

test('匯出再匯入：進度還在', () => {
  const d = grade(data([word({ stage: 5, lapses: 2 })]), 'known');
  const r = t.applyImport(data([]), t.parseImport(t.exportText(d, T), [], T));
  assert.deepEqual({ ...r.words[0], id: 'a' }, { pos: '', example: '', exampleZh: '', family: '', note: '', usage: '', synonyms: '', blank: '', shared: false, ...d.words[0] });
  assert.deepEqual(r.days, d.days);
});

test('詞性和相關詞', () => {
  assert.equal(t.posLabel('n./v.'), '名詞、動詞');
  assert.equal(t.posLabel('slang'), 'slang');
  assert.deepEqual(t.parseFamily('confirmation (n.) 確認；看不懂的格式'), [
    { word: 'confirmation', pos: '名詞', zh: '確認' }, { text: '看不懂的格式' },
  ]);
});

test('共用單字：加新字、更新內容、不動進度、刪過的不回來', () => {
  const own = word({ id: 'o', word: 'own', zh: '自己的' });
  const old = { ...word({ id: 's', word: 'invoice', zh: '舊', stage: 3, lapses: 2 }), shared: true };
  const list = JSON.stringify([
    { word: 'Own', zh: '共用的' }, { word: 'invoice', zh: '發票' }, { word: 'gone', zh: '刪過' }, { word: 'new', zh: '新' },
  ]);
  const start = { ...data([own, old]), removed: ['gone'] };
  const r = t.mergeShared(start, list, T);
  assert.equal(r.count, 1);
  assert.deepEqual(r.data.words.map((w) => [w.word, w.zh, w.stage, w.lapses]), [
    ['own', '自己的', 0, 0], ['invoice', '發票', 3, 2], ['new', '新', 0, 0],
  ]);
  assert.equal(t.mergeShared(r.data, list, T).data, r.data);
  assert.equal(t.mergeShared(start, '<html>', T).data, start);
});

test('換手機：共用單字先進來，備份仍能放回進度和刪除紀錄', () => {
  const list = JSON.stringify([{ word: 'invoice', zh: '發票' }, { word: 'gone', zh: '刪過' }]);
  const phone = t.mergeShared(data([]), list, T).data;
  const old = { ...data([{ ...word({ word: 'invoice', stage: 4, reviews: 6 }), shared: true }]), removed: ['gone'] };
  const r = t.applyImport(phone, t.parseImport(t.exportText(old, T), phone.words, T));
  assert.deepEqual(r.words.map((w) => [w.word, w.stage, w.shared]), [['invoice', 4, true]]);
  assert.equal(t.mergeShared(r, list, T).count, 0);
});

test('單字表加密：密碼對才解得開，大小寫和連字號不計較', async () => {
  const locked = await lock('[{"word":"invoice","zh":"發票"}]', 'abcd-efgh');
  assert.ok(!JSON.stringify(locked).includes('invoice'));
  assert.equal(await unlock(locked, 'ABCD efgh'), '[{"word":"invoice","zh":"發票"}]');
  await assert.rejects(unlock(locked, 'abcd-efgx'));
});

test('每人一組密碼 都打得開 拿掉的打不開', async () => {
  const locked = await lock('[]', 'main-pass', ['friend-a', 'friend-b']);
  for (const p of ['main-pass', 'FRIEND a', 'friend-b']) assert.equal(await unlock(locked, p), '[]');
  await assert.rejects(unlock(locked, 'friend-c'));
  await assert.rejects(unlock(await lock('[]', 'main-pass', ['friend-b']), 'friend-a'));
});

test('彩蛋：熟了每滿 10 個慶祝一次，復原、刪字、匯入後不重播', () => {
  const at = (n, celebrated) => ({ celebrated, words: Array.from({ length: n }, () => ({ mastered: true })) });
  const go = (from, to, celebrated) => s.withCelebration(at(from, celebrated), at(to, celebrated)).celebrated;
  assert.equal(go(8, 9, 0), 0);
  assert.equal(go(9, 10, undefined), 10);
  assert.equal(go(9, 10, 10), 10); // 復原後再按一次，數字沒變就不播
  assert.equal(go(10, 10, undefined), undefined); // 按「忘了」時數量沒增加
  assert.equal(go(19, 20, 10), 20);
  assert.equal(go(37, 38, undefined), undefined);
});

test('片語卡：挖空介系詞，同一天排在單字後面', () => {
  assert.deepEqual(t.splitBlank({ word: 'be qualified for', blank: 'for' }), ['be qualified ', '']);
  assert.deepEqual(t.splitBlank({ word: 'look forward to it', blank: 'to' }), ['look forward ', ' it']);
  const { added } = t.parseImport('[{"word":"be fond of","zh":"甲","blank":"of"},{"word":"cat","zh":"乙","blank":"of"}]', [], T);
  assert.deepEqual(added.map((w) => w.blank), ['of', '']);
  assert.deepEqual(s.buildQueue(added, s.newSession(T)).map((c) => c.word.word), ['cat', 'be fond of']);
});

test('常考片語：拆出英文、中文和要標紅的介系詞', () => {
  const [a, b] = t.parseUsage('be fond *of* …的愛好；meet needs 滿足需要');
  assert.deepEqual(a, { en: [{ text: 'be fond ', mark: false }, { text: 'of', mark: true }], say: 'be fond of', zh: '…的愛好' });
  assert.equal(b.zh, '滿足需要');
  assert.deepEqual(t.parseUsage(undefined), []);
});

test('新字每天最多 20 個，片語不拆開，沒背的不會累積', async () => {
  const { waitingIds, buildQueue, rate, undoLast, newSession, DAILY_NEW } = await import('./schedule.js');
  const make = (i, extra = {}) => ({ id: `n${i}`, word: `w${i}`, stage: 0, due: '2026-01-01', mastered: false, lapses: 0, reviews: 0, last: null, shared: true, ...extra });
  const words = Array.from({ length: 300 }, (_, i) => make(i, i === 20 ? { blank: 'of' } : {}));
  const old = make('old', { reviews: 2, stage: 2 });
  let data = { words: [old, ...words], days: [], session: newSession('2026-01-01') };
  const run = (grade) => { data = rate(data, buildQueue(data.words, data.session)[0], grade); };

  // 第 20 個單字帶著片語，放不下就整組排到明天；到期的舊字不佔名額
  assert.equal(buildQueue(data.words, data.session).length, 1 + 19);
  run('known');
  for (let i = 19; i > 0; i--) {
    assert.equal(buildQueue(data.words, data.session).length, i);
    run('known');
    if (i === 10) { data = undoLast(data); assert.equal(buildQueue(data.words, data.session).length, 10); run('fuzzy'); }
  }
  assert.equal(buildQueue(data.words, data.session).length, 0);

  // 背完可以再多背 10 個，隔天恢復 20 個
  const more = { ...data.session, extra: data.session.learned + 10 - DAILY_NEW };
  assert.equal(buildQueue(data.words, more).length, 10);

  // 手動加的字當天出現
  const own = { ...data, words: [...data.words, make('own', { id: 'own', own: true })] };
  assert.deepEqual(buildQueue(own.words, own.session).map((c) => c.word.id), ['own']);

  // 隔了好幾天才打開，新字還是只有一天的份，單字和片語在同一天
  const later = { ...data, session: newSession('2026-01-05') };
  const fresh = buildQueue(later.words, later.session).filter((c) => !c.word.reviews).map((c) => c.word.id);
  assert.equal(fresh.length, DAILY_NEW);
  assert.ok(fresh.includes('n19') && fresh.includes('n20'));
  assert.equal(waitingIds(later.words, later.session).size, 300 - 19 - 20);
});
