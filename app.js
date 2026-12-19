import * as S from './schedule.js';
import * as T from './transfer.js';
import { unlock } from './crypt.js';

const $ = (id) => document.getElementById(id);
const KEY = 'toeic-cards';
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

// 建立元素；字串一律走 append（等同 textContent），不碰 innerHTML
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}
function icon(id, size) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}
// 填入英文，並記下最長一段的字數，讓 CSS 縮小字級、不把單字從中間斷開
function setEnglish(node, text) {
  node.textContent = text;
  node.style.setProperty('--n', Math.max(...text.split(/[\s-]+/).map((t) => t.length)));
  return node;
}
// 中文在詞和詞之間標上可以換行的位置，同一個詞就不會被拆成兩行
const segmenter = window.Intl?.Segmenter && new Intl.Segmenter('zh-TW', { granularity: 'word' });
function zh(text) {
  if (!segmenter || !text) return text ?? '';
  let out = '';
  let before = false;
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    out += (before && isWordLike && !/^[的了嗎呢吧]/.test(segment) ? '\u200b' : '') + segment;
    before = isWordLike;
  }
  return out.replace(/…+/g, '\u2060$&\u2060'); // 「使…有資格」不從刪節號斷開
}
const english = (text) => setEnglish(el('span', { lang: 'en' }), text);
const monthDay = (s) => { const d = S.parseDate(s); return `${d.getMonth() + 1}月${d.getDate()}日`; };
const weekday = (s) => `星期${WEEKDAYS[S.parseDate(s).getDay()]}`;

/* ---------- 資料 ---------- */

let data;

function load() {
  const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  data = { words: [], days: [], removed: [], mode: 'listen', avatar: 'butterfly', session: S.newSession(S.localDate()), ...saved };
  if (!$(`avatar-${data.avatar}`)) data.avatar = 'butterfly'; // 選過的頭貼已經拿掉
  return rollOver();
}

// 換日時開始新的一輪；回傳是否換了
function rollOver() {
  const today = S.localDate();
  if (data.session.date === today) return false;
  data = { ...data, session: S.newSession(today) };
  return true;
}

function commit(next) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    toast('存不進去 手機空間可能滿了');
    return false;
  }
  data = next;
  return true;
}

// 單字表是加密的，要有密碼才拿得到。回傳 'ok'、'offline' 或 'wrong'
async function syncShared(password = data.password) {
  if (!password) return 'wrong';
  let locked;
  try {
    const res = await fetch('./words.locked.json', { cache: 'no-cache' });
    if (!res.ok) return 'offline';
    locked = await res.json();
  } catch {
    return 'offline';
  }
  if (password === data.password && locked.iv === data.version) return 'ok'; // 沒有更新就不用重新解密
  let text;
  try {
    text = await unlock(locked, password);
  } catch {
    return 'wrong';
  }
  rollOver();
  // 新字進來時，正在看的那張卡留在最前面
  const front = S.buildQueue(data.words, data.session)[0]?.word.id ?? null;
  const merged = T.mergeShared(data, text, data.session.date);
  if (!commit({ ...merged.data, password, version: locked.iv, session: { ...data.session, front } })) return 'offline';
  if (merged.count) toast(`多了 ${merged.count} 個新單字${merged.count > S.DAILY_NEW ? ` 每天排 ${S.DAILY_NEW} 個` : ''}`);
  render();
  return 'ok';
}

// 打開 App 時在背景檢查；密碼被換掉就請使用者重新輸入
async function autoSync() {
  if (!data.password || await syncShared() !== 'wrong') return;
  commit({ ...data, password: null, version: null });
  toast('密碼換過了 請到匯入單字重新輸入');
  render();
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 3000);
}

/* ---------- 使用情形 ---------- */

// Microsoft Clarity：只記操作，不記內容。整頁預設遮住（index.html 的 data-clarity-mask），事件名稱也不能帶單字
function startTracking() {
  if (data.noTrack || location.hostname !== 'hakukanojyo.github.io') return;
  window.clarity ??= (...args) => { (window.clarity.q ??= []).push(args); };
  document.head.append(el('script', { async: true, src: 'https://www.clarity.ms/tag/zu1ybffl04' }));
}
const track = (name) => { if (!data.noTrack) window.clarity?.('event', name); };

// 進度頁的標題連點 5 下，切換這支手機要不要記錄（作者用來排除自己）
let taps = [];
$('progress-title').onclick = () => {
  taps = [...taps.filter((t) => Date.now() - t < 3000), Date.now()];
  if (taps.length < 5) return;
  taps = [];
  if (!commit({ ...data, noTrack: !data.noTrack })) return;
  toast(data.noTrack ? '這支手機不再記錄' : '這支手機恢復記錄');
  if (data.noTrack) window.clarity?.('stop');
  else setTimeout(() => location.reload(), 1500); // 重新載入，Clarity 才會重新開始
};

/* ---------- 發音 ---------- */

const synth = window.speechSynthesis;
let voice = null;
let utterance; // 留著參照，避免部分瀏覽器念到一半被回收
let tapped = false; // 瀏覽器要使用者先點過才准播音

function pickVoice() {
  const en = synth.getVoices().filter((v) => v.lang.replace('_', '-') === 'en-US');
  voice = en.find((v) => v.default) ?? en.find((v) => v.name === 'Samantha') ?? en.find((v) => v.localService) ?? en[0] ?? null;
}
if (synth) {
  pickVoice();
  synth.addEventListener?.('voiceschanged', pickVoice);
}

let speakTimer;
function hush() {
  clearTimeout(speakTimer);
  if (synth && (synth.speaking || synth.pending)) synth.cancel();
}
function speak(text) {
  if (!synth) return toast('這個瀏覽器不能播放發音');
  hush();
  utterance = new SpeechSynthesisUtterance(text.replaceAll('/', ' or '));
  utterance.lang = 'en-US';
  utterance.rate = 0.9;
  if (voice) utterance.voice = voice;
  synth.speak(utterance);
}
// 等換卡的動畫跑完再念，聲音才不會卡
function speakSoon(text) {
  clearTimeout(speakTimer);
  speakTimer = setTimeout(() => speak(text), 400);
}
document.addEventListener('click', () => {
  if (tapped) return;
  tapped = true;
  if (!synth) return;
  // iPhone 要在點擊當下先出聲一次，之後才准延遲播放；這次是無聲的
  const silent = new SpeechSynthesisUtterance(' ');
  silent.volume = 0;
  synth.speak(silent);
}, true);

/* ---------- 按鈕按下去 ---------- */

// iPhone 輕點時 :active 會慢半拍，所以自己在碰到的瞬間加上；輕點也至少停留一下才看得到
const PRESS = 120;
document.addEventListener('pointerdown', (e) => {
  const button = e.target.closest('button:not(:disabled)');
  if (!button) return;
  button.classList.add('pressed');
  const start = performance.now();
  const release = () => {
    removeEventListener('pointerup', release);
    removeEventListener('pointercancel', release);
    setTimeout(() => button.classList.remove('pressed'), Math.max(0, PRESS - (performance.now() - start)));
  };
  addEventListener('pointerup', release);
  addEventListener('pointercancel', release);
});

// 按了會換卡的按鈕：先陷著，動畫看得到了再換
function holdThen(button, action) {
  button.classList.add('held');
  $('view-today').inert = true;
  setTimeout(() => {
    $('view-today').inert = false;
    action();
  }, PRESS);
}

/* ---------- 今天 ---------- */

let face = { key: null, flipped: false };
let demo = null; // 導覽時用的示範卡，不會存起來

function render() {
  if (view === 'today') renderToday();
  if (view === 'words') renderWords();
  if (view === 'progress') renderProgress();
  if (view === 'import') renderUnlock();
}

function renderToday() {
  const { words, days, session, mode } = demo ?? data;
  const today = session.date;
  const queue = S.buildQueue(words, session);
  const card = queue[0];
  const done = S.countOn(days, today);
  const percent = queue.length ? Math.round((done / (done + queue.length)) * 100) : 100;

  $('today-date').textContent = monthDay(today);
  $('today-weekday').textContent = weekday(today);
  $('stat-left').textContent = queue.length;
  $('stat-done').textContent = done;
  $('stat-streak').textContent = S.streak(days, today);
  $('bar-fill').style.width = `${percent}%`;
  $('bar').setAttribute('aria-label', `今天完成 ${percent}%`);
  $('today-stats').hidden = !words.length;
  $('modes').hidden = !card;
  for (const b of $('modes').children) b.setAttribute('aria-pressed', b.dataset.mode === mode);
  $('undo').hidden = !words.length;
  $('undo').disabled = !session.undo;

  if (!card) {
    face = { key: null, flipped: false };
    hush();
    return renderState(words);
  }
  const key = `${today} ${card.word.id} ${card.repeat}`;
  const fresh = face.key !== key;
  if (fresh) face = { key, flipped: false };
  if (face.flipped) renderBack(card);
  else renderFront(card, fresh);
}

function showCard(tpl, className) {
  const card = $('card');
  const next = card.cloneNode(false); // 換新節點，進場動畫才會重播
  next.className = `paper card ${className}`;
  next.append($(tpl).content.cloneNode(true));
  card.replaceWith(next);
  renderAvatar();
  return (name) => next.querySelector(`[data-f="${name}"]`);
}

function renderState(words) {
  if (!words.length) {
    showCard('tpl-empty', 'state');
    $('actions').replaceChildren(el('button', { type: 'button', className: 'primary', onclick: () => show('import') }, '匯入單字'));
  } else {
    const f = showCard('tpl-done', 'state');
    const next = words.filter((w) => !w.mastered)
      .map((w) => (w.due > data.session.date ? w.due : S.addDays(data.session.date, 1))).sort()[0];
    if (next) f('next').textContent = `${monthDay(next)} ${weekday(next)}`;
    else f('next').parentNode.remove();
    // 預設休息，還有新字在排隊時可以選擇多背一點
    const more = Math.min(S.MORE_NEW, S.waitingIds(words, data.session).size);
    $('actions').replaceChildren(...(more ? [el('button', {
      type: 'button', className: 'soft',
      onclick: () => {
        if (rollOver()) return render();
        if (!commit({ ...data, session: { ...data.session, extra: (data.session.learned ?? 0) + S.MORE_NEW - S.DAILY_NEW } })) return;
        track('多背10個');
        render();
      },
    }, `還想背 再來 ${more} 個`)] : []));
  }
}

function renderPhrase(word) {
  const f = showCard('tpl-phrase', 'read');
  const [before, after] = T.splitBlank(word);
  setEnglish(f('word'), word.word).replaceChildren(before, el('i', { className: 'gap', role: 'img', 'aria-label': '空格' }), after);
  f('zh').textContent = zh(word.zh);
  hush(); // 念出來就等於說出答案，翻面才念
}

function renderFront({ word }, fresh) {
  $('actions').replaceChildren(el('button', {
    type: 'button', className: 'primary',
    onclick: (e) => {
      if ($('view-today').inert) return;
      holdThen(e.currentTarget, () => {
        face.flipped = true;
        renderToday();
        $('card').querySelector('.zh')?.focus();
        if (word.blank && data.mode === 'listen' && view === 'today') speakSoon(word.word);
      });
    },
  }, '翻面看答案'));
  if (word.blank) return renderPhrase(word);
  const listen = data.mode === 'listen';
  const f = showCard(listen ? 'tpl-listen' : 'tpl-read', listen ? 'listen' : 'read');
  setEnglish(f('word'), word.word);
  $('card').onclick = (e) => {
    const action = e.target.closest('[data-do]')?.dataset.do;
    if (action === 'word') speak(word.word);
    if (action === 'reveal') {
      e.target.closest('button').hidden = true;
      f('word').hidden = false;
    }
  };
  if (!listen) hush();
  else if (fresh && tapped && !partying && !demo) speakSoon(word.word);
}

function renderBack(card) {
  const { word } = card;
  const f = showCard('tpl-back', 'back-face');
  setEnglish(f('word'), word.word);
  if (word.blank) {
    const [before, after] = T.splitBlank(word);
    f('word').classList.add('phrase-back');
    f('word').replaceChildren(before, el('em', {}, word.blank), after);
  }
  f('zh').textContent = zh(word.zh);
  f('zh').classList.toggle('long', word.zh.length > 7);
  const optional = (name, text) => { if (text) f(name).textContent = zh(text); else f(name).remove(); };
  optional('lapses', word.lapses > 0 && `這個字忘過 ${word.lapses} 次`);
  f('pos').append(...T.posLabel(word.pos).split('、').filter(Boolean).map((p) => el('span', { className: 'pos' }, p)));
  optional('note', word.note);
  optional('synonyms', word.synonyms);
  if (!word.synonyms) f('synonym-row').remove();
  f('exampleZh').textContent = zh(word.exampleZh);
  if (word.example) f('example').textContent = word.example;
  else f('example').closest('.example').remove();
  const usage = T.parseUsage(word.usage);
  if (!usage.length) f('usage').remove();
  else f('usage').append(...usage.map((u) => el('button', { type: 'button', onclick: () => speak(u.say) },
    el('div', {}, el('span', { lang: 'en' }, ...u.en.map((p) => (p.mark ? el('em', {}, p.text) : p.text))), el('span', {}, zh(u.zh))), icon('speaker', 20))));
  f('family')?.append(...T.parseFamily(word.family).map((m) => (m.text
    ? el('div', { className: 't14' }, zh(m.text))
    : el('div', {}, english(m.word), el('small', {}, m.pos), el('span', { className: 'fzh' }, zh(m.zh))))));

  $('card').onclick = (e) => {
    const action = e.target.closest('[data-do]')?.dataset.do;
    if (action) speak(word[action]);
  };

  const grades = [['forgot', '忘了'], ['fuzzy', '模糊'], ['known', '記得']];
  $('actions').replaceChildren(...grades.map(([grade, label]) => el('button', {
    type: 'button', className: `paper grade ${grade}`,
    onclick: (e) => {
      if ($('view-today').inert) return; // 已經按過，正在等動畫
      if (rollOver()) return render();
      const before = data.celebrated;
      const today = data.session.date;
      const count = S.countOn(data.days, today);
      if (!commit(S.withCelebration(data, S.rate(data, card, grade)))) return;
      remindSeen();
      if (count < S.DAILY_GOAL && S.countOn(data.days, today) >= S.DAILY_GOAL) {
        track('今天背滿10張');
        if (S.goalDays(data.days, today) >= 3) track('一週達標3天');
      }
      // 進度先存好，等按鈕按下去的動畫跑完再換下一張
      hush();
      holdThen(e.currentTarget, () => {
        face.key = null;
        if (data.celebrated !== before) party(data.celebrated);
        else render();
      });
    },
  }, label)));

  // 下面還有內容時，底部淡出提示可以往下滑（要等按鈕放好，高度才準）
  const box = $('card');
  box.onscroll = () => box.classList.toggle('more', box.scrollTop + box.clientHeight < box.scrollHeight - 4);
  box.onscroll();
}

$('undo').onclick = () => {
  if (rollOver()) return render();
  if (commit(S.undoLast(data))) { face.key = null; render(); }
};
$('modes').onclick = (e) => {
  const mode = e.target.closest('button')?.dataset.mode;
  if (!mode || mode === data.mode) return;
  if (!commit({ ...data, mode })) return;
  if (mode === 'read') hush();
  if (!face.flipped) face.key = null;
  render();
};

/* ---------- 全部單字 ---------- */

let waiting = new Set(); // 還沒輪到的新字
const FILTERS = {
  all: ['全部', () => true],
  due: ['今天要複習', (w) => S.isDue(w, data.session.date) && !waiting.has(w.id)],
  doing: ['複習中', (w) => !w.mastered],
  done: ['熟了', (w) => w.mastered],
  forgot: ['忘過的', (w) => w.lapses > 0],
};
let filter = 'all';
let asking = null;

function stageName(w) {
  if (w.mastered) return '熟了';
  return w.stage ? `第 ${S.INTERVALS[w.stage - 1]} 天` : '新字';
}

function renderWords() {
  waiting = S.waitingIds(data.words, data.session);
  $('words-count').textContent = `共 ${data.words.length} 個`;
  $('filters').replaceChildren(...Object.entries(FILTERS).map(([id, [label]]) => el('button', {
    type: 'button', 'aria-pressed': id === filter,
    onclick: () => {
      filter = id; asking = null; renderWords();
      $('filters').querySelector('[aria-pressed=true]').focus();
    },
  }, el('span', {}, label))));
  const q = $('search').value.trim().toLowerCase();
  const rows = data.words.filter((w) => FILTERS[filter][1](w)
    && (!q || w.word.toLowerCase().includes(q) || w.zh.includes(q)));
  $('word-list').replaceChildren(...(rows.length ? rows.map(wordRow) : [
    el('p', { className: 'none' }, data.words.length ? '這裡沒有符合的字' : '還沒有單字'),
  ]));
}

function wordRow(w) {
  if (asking === w.id) {
    return el('div', { className: 'ask', role: 'alertdialog', 'aria-label': '確認刪除' },
      el('b', {}, `要刪除 ${w.word} 嗎`),
      el('span', { className: 't14' }, '複習紀錄也會一起拿掉 不能復原'),
      el('div', {},
        el('button', { type: 'button', onclick: () => { asking = null; renderWords(); } }, '留著'),
        el('button', {
          type: 'button', className: 'danger',
          onclick: () => { asking = null; commit({ ...S.removeWord(data, w.id), removed: [...data.removed, T.key(w.word)] }); renderWords(); },
        }, '刪除')));
  }
  const queued = waiting.has(w.id);
  const due = !queued && S.isDue(w, data.session.date);
  const level = w.mastered ? 7 : w.stage;
  const dots = Array.from({ length: 7 }, (_, i) => el('i', { className: i < level ? 'on' : '' }));
  return el('div', { className: 'row' },
    el('div', { className: 'row-main' }, english(w.word), el('span', {}, [T.posLabel(w.pos), w.zh].filter(Boolean).join(' '))),
    el('div', { className: 'row-side' },
      el('span', { className: due ? 'due' : '' }, w.mastered ? '熟了' : queued ? '排隊中' : due ? '今天' : monthDay(w.due)),
      el('span', { className: 'dots', role: 'img', 'aria-label': stageName(w) }, ...dots)),
    el('button', {
      type: 'button', className: 'icon-btn', 'aria-label': '刪除這個字',
      onclick: () => { asking = w.id; renderWords(); $('word-list').querySelector('.ask button').focus(); },
    }, icon('cross', 14)));
}
$('search').oninput = () => { asking = null; renderWords(); };

/* ---------- 深色、淺色 ---------- */

function renderTheme() {
  applyTheme(data.theme); // 定義在 index.html 最前面
  const edge = document.querySelector('.edge');
  edge.replaceWith(edge.cloneNode()); // 換一個新的，讓 iPhone 重新取狀態列的顏色
  for (const b of $('theme').children) b.setAttribute('aria-pressed', b.dataset.themeChoice === document.documentElement.dataset.theme);
}
$('theme').onclick = (e) => {
  const theme = e.target.closest('button')?.dataset.themeChoice;
  if (theme && commit({ ...data, theme })) renderTheme();
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderTheme);

/* ---------- 進度 ---------- */

function renderProgress() {
  const { words } = data;
  const active = words.filter((w) => !w.mastered);
  const totals = [
    [words.length, '全部單字'],
    [words.length - active.length, '已經熟了'],
  ];
  $('totals').replaceChildren(...totals.map(([n, label]) => el('div', {}, el('b', {}, String(n)), el('span', {}, label))));

  const worst = words.filter((w) => w.lapses > 0).sort((a, b) => b.lapses - a.lapses).slice(0, 10);
  $('lapse-list').replaceChildren(...(worst.length
    ? worst.map((w) => el('li', {}, english(w.word), el('span', {}, w.zh), el('span', {}, `${w.lapses} 次`)))
    : [el('li', { className: 'muted' }, '還沒有忘過的字')]));
  renderRemind();
}

/* ---------- 晚上提醒 ---------- */

// 每天晚上 8 點，今天還沒打開 App 的人會收到一則通知（伺服器在 push/）
// 只送不記名的編號和連續天數；iPhone 要加到主畫面才能用
const PUSH_URL = 'https://toeic-push.curve-review.workers.dev';
const PUSH_PUBLIC = 'BKzd-Owz4KYFfSEV-oBl41Y-B7bCUAA8E0IC3BCR_9C72-CYqX2Jp8rl79XSLHWiKQE01HqbCb7L-MMckeYn2Yo';
const REMIND_KEY = `${KEY}-remind`;
let remind = { id: crypto.randomUUID(), on: false, later: null, ...JSON.parse(localStorage.getItem(REMIND_KEY) ?? '{}') };
let remindSent = '';
let remindAsked = false;

const canRemind = () => 'PushManager' in window && 'Notification' in window && 'serviceWorker' in navigator && navigator.standalone !== false;
const saveRemind = (next) => { remind = { ...remind, ...next }; localStorage.setItem(REMIND_KEY, JSON.stringify(remind)); };
const postRemind = (path, body = {}) => fetch(PUSH_URL + path, { method: 'POST', body: JSON.stringify({ id: remind.id, ...body }), keepalive: true })
  .then((r) => r.ok);
const nowStreak = () => S.streak(data.days, S.localDate());

function renderRemind() {
  const b = $('remind');
  b.hidden = !('serviceWorker' in navigator);
  const denied = canRemind() && Notification.permission === 'denied';
  b.textContent = !canRemind() ? '通知 加到主畫面才能開'
    : denied ? '通知 要到手機設定打開'
      : remind.on ? '通知已開啟' : '開啟通知';
}

async function turnOnRemind() {
  const permission = await Notification.requestPermission(); // 要在按下去的當下問，iPhone 才會跳出來
  if (permission !== 'granted') {
    track('不要提醒');
    renderRemind();
    return false;
  }
  try {
    if (!await subscribe()) throw new Error();
  } catch {
    toast('現在連不上網路 等等再試');
    return false;
  }
  saveRemind({ on: true });
  remindSent = S.localDate();
  track('開啟提醒');
  toast('收到 哪天沒來 晚上 8 點我去找你');
  renderRemind();
  return true;
}

// 每次都把推播位址一起送，手機換了位址伺服器也會跟著更新
async function subscribe() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription()
    ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: PUSH_PUBLIC });
  return postRemind('/subscribe', { sub: sub.toJSON(), streak: nowStreak() });
}

async function turnOffRemind() {
  saveRemind({ on: false });
  renderRemind();
  postRemind('/unsubscribe').catch(() => {});
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  await sub?.unsubscribe();
}

$('remind').onclick = () => {
  const close = () => toggleLayer(importLayer, false, $('remind'));
  if (!canRemind()) {
    return importSheet('通知', [line('先把 App 加到主畫面 再從主畫面打開 就能開啟通知')], [sheetButton('primary', '知道了', close)]);
  }
  if (Notification.permission === 'denied') {
    return importSheet('通知', [line('之前選了不允許通知 要到手機的設定 找到曲線複習 打開允許通知')], [sheetButton('primary', '知道了', close)]);
  }
  if (remind.on) {
    return importSheet('要關掉通知嗎', [line('關掉之後 就沒人催你背單字了 QQ')], [
      sheetButton('soft', '取消', close),
      sheetButton('primary', '關掉', () => { close(); turnOffRemind(); }),
    ]);
  }
  turnOnRemind();
};

// 打開 App 時問（第一次打開等導覽結束）；選先不要的話過 2 天再問
function askRemind() {
  const today = S.localDate();
  if (remindAsked || demo || partying || !canRemind() || remind.on || Notification.permission !== 'default') return;
  if (remind.later && remind.later > today) return;
  remindAsked = true;
  setTimeout(() => {
    if (view !== 'today' || demo || partying || !importLayer.hidden) return;
    const close = () => toggleLayer(importLayer, false);
    importSheet('要開啟通知嗎', [line('我來督促你背單字了 但我不會太吵啦 哈哈（拜託 求你開一下）')], [
      sheetButton('soft', '先不要', () => { saveRemind({ later: S.addDays(today, 2) }); track('不要提醒'); close(); }),
      sheetButton('primary', '開啟通知', () => { close(); turnOnRemind(); }),
    ]);
  }, 700);
}

// 打開 App 就算今天來過了；連續天數變了也再說一次
async function remindSeen() {
  if (!remind.on || !canRemind()) return;
  if (Notification.permission !== 'granted') return turnOffRemind(); // 在手機設定裡關掉了
  const key = `${S.localDate()} ${nowStreak()}`;
  if (remindSent === key) return;
  remindSent = key;
  try {
    if (!await subscribe()) throw new Error();
  } catch {
    remindSent = ''; // 沒網路，下次打開再送
  }
}

/* ---------- 匯入 ---------- */

function renderUnlock() {
  $('unlocked').hidden = !data.password;
  $('unlock-form').hidden = !!data.password;
}

$('unlock-form').onsubmit = async (e) => {
  e.preventDefault();
  const password = $('password').value.trim();
  if (!password) return $('password').focus();
  const button = e.target.querySelector('button');
  button.disabled = true;
  const before = data.words.length;
  const result = await syncShared(password);
  button.disabled = false;
  if (result === 'offline') return toast('連不上 等一下再試');
  if (result === 'wrong') return toast('密碼不對 再看一次');
  $('password').value = '';
  track('密碼解鎖成功');
  if (data.words.length === before) toast('解鎖了 目前沒有新單字');
};

// 手動加的字只存在這支手機
$('add-form').onsubmit = (e) => {
  e.preventDefault();
  const form = e.target;
  const entry = Object.fromEntries(new FormData(form));
  const empty = ['word', 'zh'].find((name) => !entry[name].trim());
  if (empty) {
    toast(empty === 'word' ? '還沒打英文單字' : '還沒打中文意思');
    return form.elements[empty].focus();
  }
  rollOver();
  const r = T.parseImport(JSON.stringify([entry]), data.words, data.session.date);
  for (const w of r.added ?? []) w.own = true;
  if (r.skipped.length) return toast(`已經有 ${r.skipped[0]} 了`);
  if (!commit(T.applyImport(data, r))) return;
  track('自己加字');
  navigator.storage?.persist?.();
  form.reset();
  form.elements.word.focus();
  toast(`加好了 ${r.added[0].word}`);
};

const importLayer = $('import-layer');
const line = (text) => el('p', { className: 't14 muted' }, zh(text));
const closeImport = () => toggleLayer(importLayer, false, $('import-check'));

// 標題和按鈕固定，中間的內容可以捲動
function importSheet(title, body, buttons) {
  const box = $('import-result');
  body = body.filter(Boolean);
  box.classList.toggle('tall', body.some((node) => node.matches('ul')));
  box.replaceChildren(el('h2', { id: 'import-title' }, title), el('div', { className: 'sheet-body' }, ...body), el('div', { className: 'sheet-foot' }, ...buttons));
  toggleLayer(importLayer, true);
  box.focus({ preventScroll: true }); // 焦點放在視窗本身，按鈕才不會出現框框
}
const sheetButton = (className, text, onclick) => el('button', { type: 'button', className, onclick }, text);

$('import-check').onclick = () => {
  rollOver();
  const r = T.parseImport($('import-text').value, data.words, data.session.date);
  if (r.error) return importSheet('匯入不了', [line(r.error)], [sheetButton('soft', '關閉', closeImport)]);

  const n = r.added.length;
  const usable = n > 0 || r.days.length > 0;
  importSheet(n ? `會加入 ${n} 個字` : '沒有新的字', [
    r.backup ? line('這是備份 會連複習進度一起放回來') : null,
    r.invalid.length ? line(`少了單字或中文 不會匯入：${r.invalid.join('、')}`) : null,
    n ? el('ul', { className: 'preview' }, ...r.added.map((w) => el('li', {}, english(w.word), el('span', {}, zh(w.zh))))) : null,
    r.skipped.length ? line(`已經有了 會略過 ${r.skipped.length} 個：${r.skipped.join('、')}`) : null,
  ], usable
    ? [sheetButton('soft', '取消', closeImport), sheetButton('primary', '確認匯入', confirmImport)]
    : [sheetButton('soft', '關閉', closeImport)]);

  function confirmImport() {
    if (!commit(T.applyImport(data, r))) return;
    track('匯入加字');
    $('import-text').value = '';
    importSheet(`加入了 ${n} 個字`, [
      r.skipped.length ? line(`略過 ${r.skipped.length} 個已經有的字`) : null,
    ], [sheetButton('soft', '關閉', closeImport), sheetButton('primary', '開始複習', () => { closeImport(); show('today'); })]);
    navigator.storage?.persist?.(); // 請瀏覽器不要自動清掉資料
  }
};

const CLAUDE_PROMPT = `我接下來會傳單字書的照片，或直接打幾個單字。請整理成 JSON 陣列，放在一個程式碼區塊裡，不要加其他文字。每個單字一筆，格式如下：
[
  {
    "word": "confirm",
    "pos": "v.",
    "zh": "確認",
    "example": "Please confirm your reservation by Friday.",
    "exampleZh": "請在週五前確認您的預約。",
    "family": "confirmation (n.) 確認；confirmed (adj.) 已確認的",
    "note": "",
    "usage": "confirm a reservation 確認預約；confirm *with* 向…確認",
    "synonyms": "verify 核實",
    "blank": ""
  }
]
usage 放常考片語，重要的介系詞用星號包起來。固定搭配的介系詞另外加一筆片語，緊接在單字後面，例如 word 是 "be qualified for"、pos 是 "phr."、blank 是 "for"。
word 和 zh 一定要有。

如果是照片，請照這些規則，一個字都不要漏：
1. 每張照片都從頭讀到尾，由上到下、由左到右；有分欄就先讀完左欄再讀右欄。
2. 書上列出的主要單字，每一個都要有一筆，不要只挑幾個，也不要因為簡單就略過。照書上的順序排。
3. 衍生字放進那個單字的 family，同義字放進 synonyms，都不要另外加一筆。
4. 片語只收照片上有的。
5. 內容照照片，沒有的就留空字串。
6. 回覆前，從頭對一次照片，把漏掉的主要單字補上。

如果是我直接打的單字：請查字典補上詞性、多益常考的中文意思、例句和例句中文。中文用台灣繁體。看不清楚的字先問我，不要猜。`;

$('prompt-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(CLAUDE_PROMPT);
    toast('複製好了 去貼給 AI');
  } catch {
    $('import-text').value = CLAUDE_PROMPT;
    $('import-text').select();
    toast('請從下面的文字框自己複製');
  }
};

/* ---------- 匯出 ---------- */

$('export-copy').onclick = async () => {
  const box = $('export-text');
  try {
    await navigator.clipboard.writeText(box.value);
    toast('複製好了');
  } catch {
    box.select();
    toast('請長按文字框 自己複製');
  }
};
$('export-file').onclick = async () => {
  const name = `words-${data.session.date}.json`;
  const file = new File([$('export-text').value], name, { type: 'application/json' });
  // iPhone 加到主畫面後不能直接下載，改走分享選單
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') toast('存不了 請改用複製'); }
    return;
  }
  const url = URL.createObjectURL(file);
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/* ---------- 彈跳視窗 ---------- */

// 關掉時把焦點還給 opener
function toggleLayer(layer, open, opener) {
  if (open === !layer.hidden) return;
  layer.hidden = !open;
  for (const node of document.body.children) if (node !== layer && !node.matches('#toast, .edge')) node.inert = open;
  document.documentElement.classList.toggle('touring', open); // 後面不能捲動
  opener?.focus({ preventScroll: true });
}

/* ---------- 換頭貼 ---------- */

const AVATARS = {
  butterfly: '醜蝴蝶', monkey: '醜猴子', giraffe: '醜長頸鹿', dog: '醜狗狗', elephant: '醜大象',
  'braised-pork-rice': '怪滷肉飯',
};
const avatarLayer = $('avatar-layer');
const closeAvatar = () => toggleLayer(avatarLayer, false, document.querySelector('button.avatar'));

// 自己的照片只存在這支手機，另外放，才不會每翻一張卡就重存一次
const PHOTO_KEY = `${KEY}-photo`;
let photo = JSON.parse(localStorage.getItem(PHOTO_KEY) ?? 'null'); // { image, name }
let draft = null; // 還沒按完成的照片

// 畫面上只用 blob 網址，照片內容不會出現在網頁裡，Clarity 就讀不到
const blobUrl = async (image) => URL.createObjectURL(await (await fetch(image)).blob());
async function renderPhoto() {
  if (photo) document.querySelector('#avatar-photo image').setAttribute('href', await blobUrl(photo.image));
}

// 取正中間，裁成圓形縮小
async function cropPhoto(file) {
  const img = new Image();
  img.src = URL.createObjectURL(file);
  try {
    await img.decode();
    const size = 320;
    const canvas = el('canvas', { width: size, height: size });
    const c = canvas.getContext('2d');
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    c.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    c.clip();
    c.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(img.src);
  }
}

async function editPhoto(image) {
  draft = image;
  $('photo-preview').src = await blobUrl(image);
  $('avatar-title').textContent = '自己的照片';
  $('avatar-list').hidden = $('photo-edit').hidden = true;
  $('photo-form').hidden = false;
}
$('photo-change').onclick = () => $('photo-file').click();
$('photo-edit').onclick = () => { $('photo-name').value = photo.name; editPhoto(photo.image); };
$('photo-file').onchange = async (e) => {
  const [file] = e.target.files;
  e.target.value = ''; // 選同一張也要有反應
  if (!file) return;
  try {
    await editPhoto(await cropPhoto(file));
  } catch {
    toast('這張照片打不開 換一張試試');
  }
};
// 注音還沒選字時不能截斷
const fourChars = (e) => {
  if (!e.isComposing) e.target.value = [...e.target.value].slice(0, 4).join('');
};
$('photo-name').oninput = fourChars;
$('photo-name').addEventListener('compositionend', (e) => fourChars({ target: e.target }));
$('photo-form').onsubmit = async (e) => {
  e.preventDefault();
  const next = { image: draft, name: [...$('photo-name').value.trim()].slice(0, 4).join('') };
  try {
    localStorage.setItem(PHOTO_KEY, JSON.stringify(next));
  } catch {
    return toast('存不進去 手機空間可能滿了');
  }
  photo = next;
  await renderPhoto();
  if (commit({ ...data, avatar: 'photo' })) renderAvatar();
  closeAvatar();
};

function renderAvatar() {
  document.documentElement.dataset.avatar = data.avatar;
  for (const use of document.querySelectorAll('.avatar > svg use, .scene-avatar')) use.setAttribute('href', `#avatar-${data.avatar}`);
}
// 只有進度頁的頭貼是按鈕
document.querySelector('button.avatar').onclick = () => {
  $('avatar-title').textContent = '換頭貼';
  $('photo-form').hidden = true;
  $('avatar-list').hidden = false;
  $('photo-edit').hidden = !photo;
  const choices = Object.entries(photo ? { ...AVATARS, photo: photo.name || '我的照片' } : AVATARS);
  $('avatar-list').replaceChildren(...choices.map(([id, name]) => el('button', {
    type: 'button', 'aria-pressed': id === data.avatar,
    onclick: (e) => {
      if (!commit({ ...data, avatar: id })) return closeAvatar();
      renderAvatar();
      for (const other of $('avatar-list').children) other.setAttribute('aria-pressed', other === e.currentTarget);
      setTimeout(() => closeAvatar(), 350); // 讓外框先跑到新選的那隻
    },
  }, icon(`avatar-${id}`, 64), name)));
  if (!photo) {
    $('avatar-list').append(el('button', { type: 'button', onclick: () => { $('photo-name').value = ''; $('photo-file').click(); } },
      el('span', { className: 'add-photo', 'aria-hidden': 'true' }, '+'), '放照片'));
  }
  toggleLayer(avatarLayer, true);
  $('avatar-list').querySelector('[aria-pressed=true]').focus({ preventScroll: true });
};
for (const [layer, close] of [[avatarLayer, closeAvatar], [importLayer, closeImport]]) {
  layer.onclick = (e) => { if (e.target === layer) close(); }; // 點旁邊就關掉
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
}

/* ---------- 彩蛋 ---------- */

// 每個頭貼前幾個圖形是身體，其餘是頭；蝴蝶和滷肉飯不分，整隻一起搖
const BODY_PARTS = { monkey: 5, giraffe: 14, dog: 5, elephant: 4 };
const PARTY_STEPS = [['enter', 2600], ['talk', 2400], ['dance', 4200], ['leave', 2600]];
let partying = false;

// 不能跳過，所以只靠計時結束，不等動畫事件，以免卡在這個畫面
function party(count) {
  partying = true;
  hush();
  const svg = (tag, className) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    node.setAttribute('class', className);
    return node;
  };
  const shapes = [...document.getElementById(`avatar-${data.avatar}`).cloneNode(true).children];
  const split = BODY_PARTS[data.avatar] ?? shapes.length;
  const body = svg('g', 'hips');
  const head = svg('g', 'head');
  body.append(...shapes.slice(0, split));
  head.append(...shapes.slice(split));
  const dancer = svg('svg', 'dancer');
  for (const [k, v] of Object.entries({ viewBox: '0 0 140 140', fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) dancer.setAttribute(k, v);
  dancer.append(body, head);

  const confetti = Array.from({ length: 14 }, (_, i) => {
    const bit = icon(i % 3 ? 'spark' : 'butterfly', i % 3 ? 22 : 34);
    bit.setAttribute('class', 'bit');
    bit.style.cssText = `left:${4 + (i * 37) % 90}%;--delay:${(i * 0.23) % 1.6}s;--turn:${i % 2 ? 200 : -160}deg;color:${['#F1C569', 'var(--red)', 'var(--play)'][i % 3]}`;
    return bit;
  });
  const stage = el('div', { className: 'party' },
    el('div', { className: 'confetti', 'aria-hidden': 'true' }, ...confetti),
    el('p', { className: 'party-count' }, '熟了 ', el('b', {}, String(count)), ' 個字'),
    el('p', { className: 'bubble', role: 'status' }, el('b', {}, '哎呦你真棒'), el('span', {}, '我來跳個舞給你看')),
    el('div', { className: 'walker', 'aria-hidden': 'true' }, el('div', { className: 'mover' }, dancer), el('i', { className: 'floor' })));

  const behind = [...document.body.children];
  for (const node of behind) node.inert = true;
  document.body.append(stage);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let at = 0;
  for (const [step, ms] of still ? [['talk', 4000]] : PARTY_STEPS) {
    setTimeout(() => { stage.dataset.step = step; }, at);
    stage.style.setProperty(`--${step}`, `${ms}ms`);
    at += ms;
  }
  setTimeout(() => {
    for (const node of behind) node.inert = false;
    stage.remove();
    partying = false;
    face.key = null;
    render();
  }, at);
}

/* ---------- 新手導覽 ---------- */

// 電腦回傳 null；iPad 會自稱 Mac，用觸控點分辨
function phoneSystem() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  return /Android/.test(ua) ? 'android' : null;
}

// 已經從主畫面打開，或用電腦，就不用這一步
function installStep() {
  const system = phoneSystem();
  if (!system || navigator.standalone || matchMedia('(display-mode: standalone)').matches) return [];
  const ios = system === 'ios';
  const steps = ios
    ? [['按 ', icon('share-icon', 18), ' 分享 沒看到就先按 ⋯（三個點）'], ['往下滑 選 加入主畫面'], ['按右上角的 加入']]
    : [['按右上角的 ⋮（三個點）'], ['選 加到主畫面 或 安裝'], ['照畫面按 安裝']];
  // LINE、IG 等內建的瀏覽器不能加到主畫面
  if (/Line\/|FBAN|FBAV|Instagram/.test(navigator.userAgent)) steps.unshift([`先改用 ${ios ? 'Safari' : 'Chrome'} 打開這一頁`]);
  return [{
    title: '先加到主畫面', next: '先不加',
    body: [el('p', {}, '加好後 從主畫面的圖示打開'), el('ol', { className: 'steps' }, ...steps.map((s) => el('li', {}, ...s)))],
  }];
}

const TOUR = [
  { view: 'today', target: '#modes', title: '兩種複習方式', lines: [['聽發音', '先聽再想意思'], ['看單字', '先看字再想意思']] },
  { view: 'today', flipped: true, target: '#actions', title: '看完答案 照實選', lines: [['忘了', '今天會再出現'], ['模糊', '明天再看'], ['記得', '隔幾天再看']] },
  { view: 'import', target: '#add-panel', title: '自己打一個字', lines: [['適合', '臨時看到一個生字'], ['做法', '打英文和中文 馬上加入'], ['在哪', '全部單字 的 匯入單字']] },
  { view: 'import', target: '#ai-panel', title: '請 AI 幫忙整理', lines: [['適合', '一次加很多字'], ['做法', '傳照片或打單字給 AI'], ['好處', '例句和詞性 AI 幫你補']] },
  { view: 'progress', target: '#view-progress > .paper', title: '每熟 10 個字 有小驚喜', lines: [['頭貼', '點一下可以換'], ['顏色', '淺色 深色 自己選']], note: '為了改進 App 會記錄操作方式 不會記錄單字和密碼' },
];

function tour(steps) {
  if (demo) return;
  hush();
  const today = S.localDate();
  const blank = { ...data, words: [], days: [], removed: [], session: S.newSession(today) };
  demo = T.applyImport(blank, T.parseImport(JSON.stringify([{
    word: 'butterfly', pos: 'n.', zh: '蝴蝶', example: 'A butterfly landed on my hand.', exampleZh: '一隻蝴蝶停在我手上。',
  }]), [], today));

  const behind = [...document.body.children].filter((n) => !n.matches('#toast, .edge'));
  const spot = el('div', { className: 'spot' });
  const box = el('div', { className: 'tour-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tour-title' });
  const stage = el('div', { className: 'tour' }, spot, box);
  for (const node of behind) node.inert = true;
  document.documentElement.classList.add('touring');
  document.body.append(stage);
  let i = 0;

  const place = () => {
    const target = steps[i].target && document.querySelector(steps[i].target);
    // 框的地方在畫面下面就先捲上來
    $('app').scrollTo(0, 0);
    if (target && steps[i].view === 'import') $('app').scrollTo(0, target.getBoundingClientRect().top - 24);
    const r = target && target.getBoundingClientRect();
    spot.style.cssText = r
      ? `left:${r.left - 6}px;top:${r.top - 6}px;width:${r.width + 12}px;height:${r.height + 12}px`
      : `left:50%;top:50%;width:0;height:0`;
    const below = r && r.top + r.height / 2 < innerHeight / 2;
    box.style.cssText = !r ? 'top:50%;translate:0 -50%' : below ? `top:${Math.min(r.bottom + 22, innerHeight - box.offsetHeight - 12)}px` : `bottom:${innerHeight - r.top + 22}px`;
  };
  const finish = (how) => {
    if (steps.length > 1) track(how);
    removeEventListener('resize', place);
    for (const node of behind) node.inert = false;
    document.documentElement.classList.remove('touring');
    stage.remove();
    demo = null;
    face.key = null;
    commit({ ...data, toured: true });
    show('today');
    askRemind();
  };
  const go = () => {
    const step = steps[i];
    const last = i === steps.length - 1;
    show(step.view ?? 'today');
    if (step.flipped) { face.flipped = true; renderToday(); }
    const next = el('button', { type: 'button', className: 'primary', onclick: () => { if (last) finish('導覽看完'); else { i += 1; go(); } } }, step.next ?? (last ? '開始' : '下一步'));
    const back = el('button', { type: 'button', className: 'soft', onclick: () => { i -= 1; go(); } }, '上一步');
    box.replaceChildren(
      el('h2', { id: 'tour-title' }, step.title),
      ...(step.body ?? [el('dl', {}, ...step.lines.map(([b, t]) => el('div', {}, el('dt', {}, b), el('dd', {}, t))))]),
      step.note ? el('p', { className: 'tour-note' }, step.note) : '',
      el('div', { className: 'tour-nav' }, i ? back : '', next),
      steps.length > 1 ? el('div', { className: 'tour-foot' }, el('span', {}, `${i + 1} / ${steps.length}`),
        last ? '' : el('button', { type: 'button', onclick: () => finish('導覽跳過') }, '跳過')) : '');
    place();
    next.focus({ preventScroll: true });
  };
  addEventListener('resize', place);
  go();
}
$('tour-again').onclick = () => tour([...installStep(), ...TOUR]);

/* ---------- 切換畫面 ---------- */

let view = 'today';

function show(name) {
  view = name;
  asking = null;
  rollOver();
  if (name !== 'today') hush();
  for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== `view-${name}`;
  const tab = name === 'import' || name === 'export' ? 'words' : name;
  for (const b of document.querySelectorAll('nav button')) {
    if (b.dataset.view === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  if (name === 'export') $('export-text').value = T.exportText(data, data.session.date);
  render();
  $('app').scrollTo(0, 0);
}
document.addEventListener('click', (e) => {
  const target = e.target.closest('[data-view]');
  if (target) show(target.dataset.view);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) hush();
  else {
    if (rollOver()) render();
    autoSync();
    remindSeen();
  }
});
window.addEventListener('storage', (e) => { if (e.key === KEY) { load(); renderAvatar(); renderTheme(); render(); } });

load();
renderAvatar();
renderPhoto();
renderTheme();
startTracking();
show('today');
// 看過導覽但還沒加到主畫面的人，打開網址時只提醒怎麼加
const firstSteps = [...installStep(), ...(data.toured ? [] : TOUR)];
if (firstSteps.length) tour(firstSteps);
else askRemind();
if (navigator.standalone || matchMedia('(display-mode: standalone)').matches) track('從主畫面打開');
autoSync();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js');
  navigator.serviceWorker.onmessage = (e) => { if (e.data === 'from-push') track('從通知打開'); };
}
remindSeen();
// 從通知點進來的，網址後面會帶 from=push
if (new URLSearchParams(location.search).get('from') === 'push') {
  track('從通知打開');
  const url = new URL(location.href);
  url.searchParams.delete('from');
  history.replaceState(null, '', url);
}
