// 排程邏輯：全部是純函式，today 由外面傳進來，方便測試
export const INTERVALS = [1, 2, 4, 7, 15, 30];

export function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s, n) {
  const d = parseDate(s);
  return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
}

// 按「記得」之後的間隔天數；null 代表熟了
export const nextInterval = (stage) => INTERVALS[stage] ?? null;

// 熟了的字每滿 10 個慶祝一次；celebrated 記住最高慶祝到幾個，復原或刪字後不會重播
export function withCelebration(before, after) {
  const count = (d) => d.words.filter((w) => w.mastered).length;
  const n = count(after);
  if (n % 10 || n <= count(before) || n <= (before.celebrated ?? 0)) return after;
  return { ...after, celebrated: n };
}

export const isDue = (w, today) => !w.mastered && w.due <= today;

export function newSession(date) {
  return { date, repeats: [], front: null, undo: null };
}

// 新字每天最多 20 個，其餘排隊；手動加的字（own）當天就出現，不佔名額
export const DAILY_NEW = 20;
export const MORE_NEW = 10; // 背完後可以自己選擇再多背幾個，記在 session.extra，隔天重算
const isNew = (w) => !w.reviews && !w.mastered && !w.own;

// 還沒輪到的新字。片語跟著前面的單字一起排，不拆到兩天；自己匯入的先於共用的
export function waitingIds(words, session) {
  const fresh = words.filter(isNew);
  const groups = [];
  for (const w of [...fresh.filter((w) => !w.shared), ...fresh.filter((w) => w.shared)]) {
    if (w.blank && groups.length) groups.at(-1).push(w.id);
    else groups.push([w.id]);
  }
  let left = DAILY_NEW + (session.extra ?? 0) - (session.learned ?? 0);
  const stop = groups.findIndex((g) => (left -= g.length) < 0);
  return new Set(stop < 0 ? [] : groups.slice(stop).flat());
}

// 今天要看的卡，repeats 是「忘了」之後要再出現一次的字
export function buildQueue(words, session) {
  const { date, repeats, front } = session;
  const waiting = waitingIds(words, session);
  const queue = words
    .filter((w) => isDue(w, date) && w.last !== date && !waiting.has(w.id))
    // 同一天到期時片語排在單字後面，才不會剛看完答案就考
    .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : !!a.blank - !!b.blank || b.lapses - a.lapses))
    .map((w) => ({ word: w, repeat: false }));
  for (const id of repeats) {
    const word = words.find((w) => w.id === id);
    if (word) queue.push({ word, repeat: true });
  }
  const i = queue.findIndex((c) => c.word.id === front);
  if (i > 0) queue.unshift(...queue.splice(i, 1));
  return queue;
}

export const countOn = (days, date) => days.find((d) => d.date === date)?.count ?? 0;

// 成效標準：一天背滿 10 張算一天，7 天內有 3 天就達標
export const DAILY_GOAL = 10;
export const goalDays = (days, today) => days.filter((d) => d.count >= DAILY_GOAL && d.date <= today && d.date > addDays(today, -7)).length;

function setCount(days, date, count) {
  const rest = days.filter((d) => d.date !== date);
  return count > 0 ? [...rest, { date, count }] : rest;
}

// grade: 'forgot' | 'fuzzy' | 'known'
export function rate(data, card, grade) {
  const { words, days, session } = data;
  const today = session.date;
  const before = card.word;
  const undo = { word: before, count: countOn(days, today), repeats: session.repeats, learned: session.learned ?? 0 };

  // 重複的那一次只是多練，不動排程：否則「忘了」的字當天就會跳到第 2 天
  if (card.repeat) {
    const repeats = session.repeats.filter((id) => id !== before.id);
    return { ...data, session: { ...session, repeats, front: null, undo } };
  }

  const after = { ...before, reviews: before.reviews + 1, last: today };
  if (grade === 'known') {
    const gap = nextInterval(before.stage);
    if (gap === null) Object.assign(after, { mastered: true, due: null });
    else Object.assign(after, { stage: before.stage + 1, due: addDays(today, gap) });
  } else {
    after.due = addDays(today, 1);
    if (grade === 'forgot') Object.assign(after, { stage: 1, lapses: before.lapses + 1 });
  }

  return {
    ...data,
    words: words.map((w) => (w.id === before.id ? after : w)),
    days: before.last === today ? days : setCount(days, today, undo.count + 1),
    session: {
      ...session,
      repeats: grade === 'forgot' ? [...session.repeats, before.id] : session.repeats,
      front: null,
      learned: undo.learned + (isNew(before) ? 1 : 0),
      undo,
    },
  };
}

export function undoLast(data) {
  const { undo, date } = data.session;
  if (!undo) return data;
  return {
    ...data,
    words: data.words.map((w) => (w.id === undo.word.id ? undo.word : w)),
    days: setCount(data.days, date, undo.count),
    session: { ...data.session, repeats: undo.repeats, learned: undo.learned ?? 0, front: undo.word.id, undo: null },
  };
}

export function removeWord(data, id) {
  const s = data.session;
  return {
    ...data,
    words: data.words.filter((w) => w.id !== id),
    session: {
      ...s,
      repeats: s.repeats.filter((r) => r !== id),
      front: s.front === id ? null : s.front,
      undo: s.undo?.word.id === id
        ? null
        : s.undo && { ...s.undo, repeats: s.undo.repeats.filter((r) => r !== id) },
    },
  };
}

// 今天還沒複習時從昨天往回算，早上打開才不會變成 0
export function streak(days, today) {
  let d = countOn(days, today) ? today : addDays(today, -1);
  let n = 0;
  while (countOn(days, d)) {
    n += 1;
    d = addDays(d, -1);
  }
  return n;
}
