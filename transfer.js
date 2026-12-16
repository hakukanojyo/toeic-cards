// 匯入、匯出的資料處理
const TEXT_FIELDS = ['word', 'pos', 'zh', 'example', 'exampleZh', 'family', 'note', 'usage', 'synonyms', 'blank'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
export const key = (word) => word.toLowerCase();
// 片語卡：blank 是 word 裡要挖空的介系詞，例如 be qualified for 的 for
export const hasBlank = (w) => !!w.blank && ` ${w.word} `.includes(` ${w.blank} `);
export function splitBlank({ word, blank }) {
  const at = ` ${word} `.lastIndexOf(` ${blank} `);
  return [word.slice(0, at), word.slice(at + blank.length)];
}
const int = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

// 備份檔裡的進度；欄位不合理時當成新字處理
function progress(raw, today) {
  const mastered = raw.mastered === true;
  const dated = DATE.test(raw.due);
  return {
    stage: mastered || dated ? Math.min(int(raw.stage), 6) : 0,
    due: mastered ? null : dated ? raw.due : today,
    mastered,
    lapses: int(raw.lapses),
    reviews: int(raw.reviews),
    last: DATE.test(raw.last) ? raw.last : null,
    added: DATE.test(raw.added) ? raw.added : today,
  };
}

// 貼上的內容可以是單字陣列，也可以是「匯出全部」的備份
export function parseImport(text, words, today) {
  let raw;
  try {
    raw = JSON.parse(text.trim().replace(/^```\w*\s*/, '').replace(/\s*```$/, ''));
  } catch {
    return { error: '讀不懂這段內容 請確認 Claude 回的整段都有貼到' };
  }
  const backup = !Array.isArray(raw) && Array.isArray(raw?.words);
  const list = backup ? raw.words : raw;
  if (!Array.isArray(list)) return { error: '這不是單字清單 請貼上 Claude 回的整段內容' };

  // 換手機時共用單字會先進來，所以備份要能蓋掉還沒複習過的同一個字
  const seen = new Set(words.filter((w) => !(backup && w.reviews === 0)).map((w) => key(w.word)));
  const result = { backup, added: [], skipped: [], invalid: [], days: [], removed: [] };
  list.forEach((item, i) => {
    const w = {};
    for (const f of TEXT_FIELDS) w[f] = typeof item?.[f] === 'string' ? item[f].trim() : '';
    if (!hasBlank(w)) w.blank = '';
    if (!w.word || !w.zh) {
      result.invalid.push(w.word || `第 ${i + 1} 筆`);
    } else if (seen.has(key(w.word))) {
      result.skipped.push(w.word);
    } else {
      seen.add(key(w.word));
      result.added.push({ id: newId(), ...w, ...progress(backup ? item : {}, today), shared: backup && item.shared === true });
    }
  });
  if (backup && Array.isArray(raw.removed)) result.removed = raw.removed.filter((r) => typeof r === 'string').map(key);
  if (backup && Array.isArray(raw.days)) {
    result.days = raw.days
      .filter((d) => DATE.test(d?.date) && int(d.count) > 0)
      .map(({ date, count }) => ({ date, count }));
  }
  return result;
}

export function applyImport(data, { added, days, removed }) {
  const replaced = new Set([...added.map((w) => key(w.word)), ...removed]);
  const merged = new Map(data.days.map((d) => [d.date, d.count]));
  for (const d of days) merged.set(d.date, Math.max(d.count, merged.get(d.date) ?? 0));
  return {
    ...data,
    words: [...data.words.filter((w) => w.reviews > 0 || !replaced.has(key(w.word))), ...added],
    removed: [...new Set([...data.removed, ...removed])],
    days: [...merged].map(([date, count]) => ({ date, count })),
  };
}

// 把共用單字表併進來：新字加入、共用字的內容照表更新；刪過的字不再加回來，進度不動
export function mergeShared(data, text, today) {
  const { error, added } = parseImport(text, [], today);
  if (error) return { data, count: 0 };
  const latest = new Map(added.map((w) => [key(w.word), w]));
  let changed = false;
  const words = data.words.map((w) => {
    const fresh = w.shared && latest.get(key(w.word));
    if (!fresh || TEXT_FIELDS.every((f) => w[f] === fresh[f])) return w;
    changed = true;
    return { ...w, ...Object.fromEntries(TEXT_FIELDS.map((f) => [f, fresh[f]])) };
  });
  const known = new Set([...data.words.map((w) => key(w.word)), ...data.removed]);
  const fresh = added.filter((w) => !known.has(key(w.word))).map((w) => ({ ...w, shared: true }));
  if (!changed && !fresh.length) return { data, count: 0 };
  return { data: { ...data, words: [...words, ...fresh] }, count: fresh.length };
}

export const exportText = (data, today) =>
  JSON.stringify({ exported: today, words: data.words, days: data.days, removed: data.removed }, null, 2);

const POS = {
  n: '名詞', v: '動詞', vt: '及物動詞', vi: '不及物動詞', adj: '形容詞', a: '形容詞',
  adv: '副詞', ad: '副詞', prep: '介系詞', conj: '連接詞', pron: '代名詞', phr: '片語',
};

export const posLabel = (pos) =>
  pos.split(/\s*[/,、&]\s*/).map((p) => POS[p.replace(/\./g, '').toLowerCase()] ?? p).join('、');

// "confirmation (n.) 確認；confirmed (adj.) 已確認的"
export const parseFamily = (family) =>
  family.split(/[；;\n]/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^([A-Za-z][A-Za-z' -]*?)\s*[(（]([^)）]+)[)）]\s*(.+)$/);
    return m ? { word: m[1], pos: posLabel(m[2]), zh: m[3] } : { text: s };
  });

// "be qualified *for* 有…的資格；meet expectations 符合期待"，星號中間是要標紅的介系詞
export const parseUsage = (usage) =>
  (usage ?? '').split(/[；;\n]/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^([\x20-\x7e’]+?)\s+([^\x20-\x7e’].*)$/);
    const [en, zh] = m ? [m[1], m[2]] : [s, ''];
    return { en: en.split('*').map((text, i) => ({ text, mark: i % 2 === 1 })).filter((p) => p.text), say: en.replaceAll('*', ''), zh };
  });
