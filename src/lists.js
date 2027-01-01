const { api, h, send } = BF;
const $ = (s) => document.querySelector(s);
const PAGE = 50; // 一度に出すショップの数

// lists: タブに出すリスト。保存と読み込みもこの単位で行う
const TABS = {
  all: { label: 'すべて', lists: ['hiddenShops', 'hiddenItems', 'autoHidden'], about: '非表示にした商品とショップを、ショップごとにまとめています。', empty: '非表示にしたものはありません。' },
  hiddenItems: { label: '商品', lists: ['hiddenItems'], about: '自分で非表示にした商品です。これらと似たサムネイルの商品も探します。', empty: '非表示にした商品はありません。BOOTHの一覧で商品にカーソルを合わせると、右上に非表示ボタンが出ます。' },
  hiddenShops: { label: 'ショップ', lists: ['hiddenShops'], about: '自分で非表示にしたショップです。「BOOTHでも非表示」を押すと、BOOTH公式の非表示ショップに登録します(スマホや他のブラウザにも反映されます。上限200件)。', empty: '非表示にしたショップはありません。' },
  autoHidden: { label: '自動で非表示', lists: ['autoHidden'], about: 'スキ数・AI Slop判定・似たサムネイルで自動的に非表示になった商品の記録です。間違いがあれば「非表示にしない」を押してください。', empty: 'まだ記録はありません。' },
  allow: { label: '非表示にしない', lists: ['allowShops', 'allowItems'], about: 'スキ数やAI判定で自動的に非表示にしないショップと商品です。ショップを入れた場合、BOOTHの一覧にはスキ数とAI Slop度を表示したままにします。', empty: '非表示にしないショップや商品はありません。' },
  files: { label: '保存と読み込み', lists: [] },
};

let state;
let tab = Object.hasOwn(TABS, location.hash.slice(1)) ? location.hash.slice(1) : 'all';
let limit = PAGE;
let reason = ''; // 自動で非表示になった理由での絞り込み('' はすべて)
const picked = new Set();

// 1行 = { list, key, e }
const rowsOf = (name) => TABS[name].lists.flatMap((list) => Object.entries(state[list]).map(([key, e]) => ({ list, key, e })));
const isShop = (r) => r.list.endsWith('Shops');
const shopOf = (r) => (isShop(r) ? r.key : r.e.shop ?? '');
const idOf = (r) => `${r.list}/${r.key}`;
const shopName = (sub, rows = []) =>
  state.hiddenShops[sub]?.name || state.allowShops[sub]?.name || rows.find((r) => r.e.shopName)?.e.shopName || sub || 'ショップ不明';

// ---- 折りたたみの状態(次に開いたときも同じにする) ----

const fold = { closed: false, except: [], ...JSON.parse(localStorage.getItem('fold') ?? '{}') };
const saveFold = () => localStorage.setItem('fold', JSON.stringify(fold));
const isOpen = (sub) => fold.closed === fold.except.includes(sub);
function setOpen(sub, open) {
  fold.except = fold.except.filter((s) => s !== sub);
  if (open === fold.closed) fold.except.push(sub);
  saveFold();
}

// ---- 知らせと確認 ----

function say(text) {
  const box = $('#msg');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(say.t);
  say.t = setTimeout(() => (box.hidden = true), 6000);
}

async function ask(title, body, yes, extra = []) {
  const d = $('dialog');
  d.querySelector('h2').textContent = title;
  d.querySelector('p').textContent = body;
  d.querySelector('.extra').replaceChildren(...extra);
  d.querySelector('.extra').hidden = !extra.length;
  d.querySelector('[value="yes"]').textContent = yes;
  d.returnValue = 'no';
  d.showModal();
  await new Promise((r) => d.addEventListener('close', r, { once: true }));
  return d.returnValue === 'yes';
}

async function run(msg, done) {
  const res = await send(msg).catch((e) => ({ error: String(e) }));
  if (!res?.ok) {
    say(`うまくいきませんでした: ${res?.error ?? '不明なエラー'}`);
    return false;
  }
  if (done) say(done);
  return true;
}

// ---- リストの操作 ----

async function removeRows(rows) {
  const byList = {};
  for (const r of rows) (byList[r.list] ??= []).push(r.key);
  for (const [list, keys] of Object.entries(byList)) if (!(await run({ type: 'remove', list, keys }))) return;
  picked.clear();
  const native = rows.filter((r) => r.e.native).length;
  say(native ? `${rows.length}件を外しました。BOOTH公式側の登録(${native}件)は残っています` : `${rows.length}件をリストから外しました`);
}

// グループの中身から、ショップとして登録するときの情報を作る
function shopEntry(sub, rows) {
  const { name, item, uuid } = state.hiddenShops[sub] ?? state.allowShops[sub] ?? {};
  return { name: name || shopName(sub, rows), item: item ?? rows.find((r) => !isShop(r))?.key, uuid, at: Date.now() };
}

async function allowShop(sub, rows) {
  const native = state.hiddenShops[sub]?.native;
  const own = Object.values(state.hiddenItems).filter((e) => e.shop === sub).length;
  const notes = [
    native && 'BOOTH公式の登録は残っているので、BOOTHの「非表示ショップ一覧」で解除してください',
    own && `自分で非表示にした商品(${own}件)はそのままです`,
  ].filter(Boolean);
  await run({ type: 'put', list: 'allowShops', key: sub, entry: shopEntry(sub, rows) }, [`「${shopName(sub, rows)}」を自動で非表示にしません`, ...notes].join('。'));
}

// BOOTH公式の「非表示ショップ」に登録する。公式機能はショップ単位しかない
const canNative = (rows) => [...new Set(rows.map(shopOf))].filter((sub) => sub && !state.hiddenShops[sub]?.native);
async function hideOnBooth(rows) {
  const subs = canNative(rows);
  if (!subs.length) return say('BOOTHに登録できるショップがありません');
  const shops = subs.map((sub) => [sub, shopEntry(sub, rows.filter((r) => shopOf(r) === sub))]);
  const names = shops.slice(0, 5).map(([, e]) => `・${e.name}`).join('\n') + (shops.length > 5 ? `\nほか${shops.length - 5}件` : '');
  const fromItems = subs.some((s) => !state.hiddenShops[s]);
  const ok = await ask(
    `${shops.length}ショップをBOOTHで非表示にしますか？`,
    `${names}\n\n${fromItems ? 'BOOTH公式の機能はショップ単位なので、選んだ商品だけでなくショップの全商品が表示されなくなります。\n\n' : ''}ログイン中のBOOTHアカウントに登録します。BOOTHの「非表示ショップ一覧」からいつでも解除できます。`,
    '非表示にする',
  );
  if (!ok) return;
  for (const [sub, entry] of shops) {
    if (!state.hiddenShops[sub] && !(await run({ type: 'put', list: 'hiddenShops', key: sub, entry }))) return;
  }
  picked.clear();
  await run({ type: 'startNative', subs });
}

// ---- リストの表示 ----

const button = (label, onclick, props = {}) => h('button', { type: 'button', className: 'btn', onclick, ...props }, label);
const when = (at) => new Date(at).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// ---- 出品日時(まだ分からない商品は、画面に出た分だけ少しずつBOOTHに聞く) ----

let latest = null; // 出品日時の見積もりに使う、これまでに見た一番新しい商品
// 並べ替え用の日時。未取得なら、出品順の連番になっている商品IDから見積もる
const pubOf = (r) => r.e.pub || BFDetector.dayOf(Number(r.key), latest) * 864e5;
const pubText = (pub) => (pub ? when(pub) : pub === 0 ? '出品日時は不明' : '出品日時を確認中…');

const dateQueue = new Set();
let dateFound = {};
let dateWorkers = 0;
const dateSeen = new IntersectionObserver((es) => {
  for (const e of es) {
    if (!e.isIntersecting) continue;
    dateSeen.unobserve(e.target);
    dateQueue.add(e.target.dataset.pub);
  }
  while (dateWorkers < 2 && dateWorkers < dateQueue.size) loadDates();
}, { rootMargin: '300px 0px' });

async function loadDates() {
  dateWorkers++;
  for (const id of dateQueue) {
    dateQueue.delete(id);
    const res = await send({ type: 'itemDate', id }).catch(() => null);
    if (res?.ok) {
      dateFound[id] = res.result;
      for (const list of ['hiddenItems', 'autoHidden', 'allowItems']) if (state[list][id]) state[list][id].pub = res.result;
    }
    // 見ている途中で並びが変わらないよう、ここでは日時の文字だけを書き換える
    const mark = (key, text) => document.querySelectorAll(`[data-pub="${key}"]`).forEach((el) => (el.textContent = text));
    if (res?.ok) mark(id, pubText(res.result));
    else { // BOOTHが混んでいるときは、次に更新するまで聞かない
      for (const key of [id, ...dateQueue]) mark(key, '出品日時を取得できませんでした');
      dateQueue.clear();
    }
    if (Object.keys(dateFound).length >= 10) saveDates();
    await new Promise((r) => setTimeout(r, 150));
  }
  dateWorkers--;
  if (!dateWorkers) saveDates();
}
function saveDates() {
  if (!Object.keys(dateFound).length) return;
  const dates = dateFound;
  dateFound = {};
  return send({ type: 'dates', dates }).catch(() => {});
}
addEventListener('pagehide', saveDates);

// ---- ショップのアイコン(保存していないショップは、画面に出た分だけBOOTHに聞く) ----

let icons = {};
const iconAsked = new Set(); // 見つからなかったショップを、この画面で何度も聞かない
const iconQueue = new Map(); // ショップ → そのショップの商品ID
let iconBusy = false;
const iconSeen = new IntersectionObserver((es) => {
  for (const e of es) {
    if (!e.isIntersecting) continue;
    iconSeen.unobserve(e.target);
    askIcon(e.target.dataset.icon);
  }
}, { rootMargin: '300px 0px' });

function askIcon(sub) {
  if (iconAsked.has(sub)) return;
  iconAsked.add(sub);
  const saved = state.hiddenShops[sub]?.item ?? state.allowShops[sub]?.item;
  const own = ['hiddenItems', 'autoHidden', 'allowItems'].flatMap((l) => Object.keys(state[l]).filter((id) => state[l][id].shop === sub));
  iconQueue.set(sub, [saved ?? own.sort((a, b) => b - a)[0]].filter(Boolean));
  if (!iconBusy) loadIcons();
}

async function loadIcons() {
  iconBusy = true;
  for (const [sub, items] of iconQueue) {
    iconQueue.delete(sub);
    const res = await send({ type: 'shopIcon', sub, items }).catch(() => null);
    if (!res?.ok) { // BOOTHが混んでいるときは、次に更新するまで聞かない
      iconQueue.clear();
      break;
    }
    if (res.result) {
      icons[sub] = res.result;
      document.querySelectorAll(`[data-icon="${sub}"]`).forEach((el) => el.replaceWith(shopIcon(sub, el.textContent)));
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  iconBusy = false;
}

// アイコンがないショップと、まだ分からない間は、ショップ名の1文字目を出しておく
function shopIcon(sub, name) {
  const letter = () => h('span', { className: 'icon', 'aria-hidden': 'true', 'data-icon': sub }, [...name][0] ?? '');
  if (icons[sub] && icons[sub] !== 'none') {
    const img = h('img', { className: 'icon', src: icons[sub], alt: '', loading: 'lazy' });
    img.addEventListener('error', () => { // ショップがアイコンを変えると、前の画像は開けなくなる
      delete icons[sub];
      const el = letter();
      img.replaceWith(el);
      askIcon(sub);
    }, { once: true });
    return img;
  }
  const el = letter();
  if (sub && !icons[sub]) iconSeen.observe(el);
  return el;
}

// ---- AI Slopと判定した理由 ----

// 自動で非表示になった商品のうち、AI Slopの可能性があるもの(スキ数などで先に隠れた商品も含む)
const aiScore = (e) => (e.reason === 'ai' ? e.value : e.ai);
const isSlop = (e) => e.reason === 'ai' || (!!e.reason && e.ai >= state.settings.aiWarnAt);
const hasReason = (e, reason) => (reason === 'ai' ? isSlop(e) : e.reason === reason);
const whyOpen = new Set(); // 開いている「理由を見る」。リストを描き直しても閉じないようにする
const whyKnown = new Map(); // 商品ID → 調べた結果

async function judgeAgain(id, sub) {
  const key = `ai:${id}`;
  let a = (await api.storage.local.get(key))[key];
  if (a?.v !== BFDetector.VERSION) {
    const res = await send({ type: 'itemText', id });
    if (!res?.ok) throw new Error('BOOTHから商品の情報を取得できませんでした');
    if (!res.result) return null;
    const { description, name, category } = res.result;
    let sections = [];
    if (BFDetector.wantsBody(description)) {
      const body = await send({ type: 'itemBody', id });
      if (!body?.ok) throw new Error('BOOTHから商品の情報を取得できませんでした');
      sections = body.result;
    }
    a = { x: BFDetector.analyze(BFDetector.joinBody(description, sections), name), d: BFDetector.isDigital(category), v: BFDetector.VERSION, t: Date.now() };
    await api.storage.local.set({ [key]: a });
  }
  const shop = state.settings.aiFrequency && sub ? (await send({ type: 'shopItems', sub }).catch(() => null))?.result : null;
  const freq = shop ? BFDetector.frequency(shop.ids, latest) : null;
  if (freq) {
    const s = state.settings;
    const ask = !shop.looks && [s.aiWarnAt, s.aiHideAt].some((t) => BFDetector.looksMatter(a.x, freq, a.d, t));
    Object.assign(freq, shop.looks ?? (ask ? (await send({ type: 'shopLooks', sub }).catch(() => null))?.result : null));
  }
  return BFDetector.combine(a.x, freq, a.d);
}

function whyBox({ key, e }) {
  const body = h('div', {}, '確認中…');
  const was = aiScore(e);
  let asked = false;
  const show = (ai) => {
    if (!ai) body.textContent = '商品がBOOTHから削除されているため、理由を確認できません。';
    else {
      const now = ai.score == null ? '今は、説明文が短いなど材料が少ないため判定できません。' : ai.score !== was ? `今の判定は${ai.score}点です(記録したときは${was}点)。` : '';
      body.replaceChildren(...(now ? [h('p', { className: 'bfnote' }, now)] : []), ...BF.whyNodes(ai, state.settings.whyDetail));
    }
  };
  if (whyKnown.has(key)) {
    asked = true;
    show(whyKnown.get(key));
  }
  return h('details', { className: 'why', open: whyOpen.has(key), ontoggle: async (ev) => {
    if (!ev.target.isConnected) return;
    if (!ev.target.open) return whyOpen.delete(key);
    whyOpen.add(key);
    if (asked) return;
    asked = true;
    try {
      const ai = await judgeAgain(key, e.shop);
      whyKnown.set(key, ai);
      show(ai);
    } catch (err) {
      asked = false; // 開き直すと、もう一度調べる
      body.textContent = `${err.message}。少し待ってから開き直してください。`;
    }
  } }, h('summary', {}, '理由を見る'), body);
}

// ショップごとにまとめ、グループもその中の商品も出品日時の順に並べる。
// 商品のないショップは出品日時がないので、追加した順にして後ろに置く
function groupsOf(rows) {
  const dir = $('#sort').value === 'old' ? 1 : -1;
  const map = new Map();
  for (const r of rows) {
    const sub = shopOf(r);
    if (!map.has(sub)) map.set(sub, []);
    map.get(sub).push(r);
  }
  return [...map]
    .map(([sub, all]) => {
      const items = all.filter((r) => !isShop(r)).sort((a, b) => dir * (pubOf(a) - pubOf(b)));
      return { sub, all, items, at: items.length ? pubOf(items[0]) : all[0].e.at };
    })
    .sort((a, b) => !a.items.length - !b.items.length || dir * (a.at - b.at));
}

function checkbox(rows, label) {
  const n = rows.filter((r) => picked.has(idOf(r))).length;
  const box = h('input', { type: 'checkbox', checked: n > 0 && n === rows.length, 'aria-label': label });
  box.indeterminate = n > 0 && n < rows.length;
  return box;
}

function pick(rows, on) {
  for (const r of rows) on ? picked.add(idOf(r)) : picked.delete(idOf(r));
}

function renderRow(r, group, refresh) {
  const { e, key, list } = r;
  const box = checkbox([r], `「${e.name}」を選択`);
  box.addEventListener('change', () => { pick([r], box.checked); refresh(); });
  const date = h('span', { 'data-pub': key }, pubText(e.pub));
  if (e.pub === undefined) dateSeen.observe(date);
  return h('li', { className: 'row' },
    box,
    e.thumb ? h('img', { src: e.thumb, alt: '', loading: 'lazy' }) : h('span', { className: 'noimg' }),
    h('div', {},
      h('a', { href: BF.itemUrl(key), target: '_blank', rel: 'noopener' }, e.name || key),
      h('div', { className: 'meta' },
        e.reason ? h('span', { className: 'tag' }, BF.reasonText(e.reason, e.value)) : null,
        e.reason !== 'ai' && isSlop(e) ? h('span', { className: 'tag' }, BF.reasonText('ai', e.ai)) : null,
        tab === 'all' && list === 'hiddenItems' ? h('span', { className: 'tag done' }, '自分で非表示') : null,
        date),
      isSlop(e) ? whyBox(r) : null),
    h('div', { className: 'acts' },
      list === 'autoHidden' ? button('非表示にしない', () => run({ type: 'put', list: 'allowItems', key, entry: { ...e, at: Date.now() } }, 'この商品は自動で非表示にしません')) : button('外す', () => removeRows([r]))));
}

function groupActions({ sub, all }) {
  if (!sub) return [];
  const drop = (list) => removeRows([{ list, key: sub, e: state[list][sub] }]);
  const hidden = state.hiddenShops[sub];
  if (state.allowShops[sub]) return [button('「非表示にしない」を解除', () => drop('allowShops'))];
  const allow = button('ショップを非表示にしない', () => allowShop(sub, all));
  if (tab === 'allow') return [allow];
  if (!hidden) return [button('ショップを非表示', () => run({ type: 'put', list: 'hiddenShops', key: sub, entry: shopEntry(sub, all) }, `「${shopName(sub, all)}」を非表示にしました`)), allow];
  return [hidden.native ? null : button('BOOTHでも非表示', () => hideOnBooth([{ list: 'hiddenShops', key: sub, e: hidden }])), button('ショップを外す', () => drop('hiddenShops')), allow].filter(Boolean);
}

function renderGroup(group) {
  const { sub, all, items } = group;
  const name = shopName(sub, all);
  const el = h('li', { className: 'group' });
  const draw = () => {
    const open = items.length > 0 && isOpen(sub);
    const box = checkbox(all, `「${name}」をまとめて選択`);
    const refresh = () => { draw(); renderBar(); };
    box.addEventListener('change', () => { pick(all, box.checked); refresh(); });
    const toggle = items.length
      ? h('button', { type: 'button', className: 'fold', 'aria-expanded': String(open), onclick: () => {
        setOpen(sub, !open);
        refresh();
        el.querySelector('.fold').focus();
      } }, name, h('span', {}, `${items.length}商品`))
      : h('div', { className: 'shopname' }, name);
    el.replaceChildren(
      h('div', { className: 'ghead' },
        box,
        shopIcon(sub, name),
        h('div', {},
          toggle,
          h('div', { className: 'meta' },
            state.hiddenShops[sub] ? h('span', { className: 'tag done' }, 'ショップごと非表示') : null,
            state.hiddenShops[sub]?.native ? h('span', { className: 'tag done' }, 'BOOTH公式にも登録済み') : null,
            state.allowShops[sub] ? h('span', { className: 'tag done' }, '非表示にしないショップ') : null,
            sub ? h('a', { href: BF.shopUrl(sub), target: '_blank', rel: 'noopener' }, `${sub}.booth.pm`) : null)),
        h('div', { className: 'acts' }, groupActions(group))),
      ...(open ? [h('ul', {}, items.map((r) => renderRow(r, group, refresh)))] : []));
  };
  draw();
  return el;
}

let visible = [];
let groups = [];
function renderBar() {
  const rows = visible.filter((r) => picked.has(idOf(r)));
  const n = rows.length;
  $('#pick').checked = n > 0 && n === visible.length;
  $('#pick').indeterminate = n > 0 && n < visible.length;
  const foldable = groups.filter((g) => g.items.length);
  $('#foldall').hidden = !foldable.length;
  $('#foldall').textContent = foldable.some((g) => isOpen(g.sub)) ? 'すべて折りたたむ' : 'すべて開く';
  const acts = [];
  if (['all', 'hiddenItems', 'hiddenShops'].includes(tab)) {
    const todo = canNative(rows).length;
    acts.push(button(`ショップをBOOTHでも非表示${n ? ` (${todo})` : ''}`, () => hideOnBooth(rows), { disabled: !todo, className: 'btn primary' }));
  }
  const log = tab === 'autoHidden';
  acts.push(button(`${log ? '記録を消す' : 'リストから外す'}${n ? ` (${n})` : ''}`, async () => {
    const auto = rows.some((r) => r.list === 'autoHidden');
    const body = tab === 'allow' ? 'スキ数やAI判定で、また自動的に非表示になることがあります。'
      : ['BOOTHの一覧にまた表示されるようになります。', auto && '自動で非表示になった商品は記録だけが消え、設定に当てはまれば次に見たときにまた非表示になります。'].slice(log ? 1 : 0).filter(Boolean).join('\n');
    if (n > 1 && !(await ask(log ? `${n}件の記録を消しますか？` : `${n}件をリストから外しますか？`, body, log ? '消す' : '外す'))) return;
    removeRows(rows);
  }, { disabled: !n }));
  $('#bulk').replaceChildren(...acts);
}

// 「AI Slop」「スキ数」などに分けて表示するボタン。自動で非表示になった商品が入るタブにだけ出す
const REASONS = { '': 'すべて', ai: 'AI Slop', likes: 'スキ数', thumb: '似たサムネ' };
function renderReasons(rows) {
  const box = $('.reasons');
  box.hidden = !TABS[tab].lists.includes('autoHidden') || !rows.some((r) => r.e.reason);
  if (box.hidden) reason = '';
  box.replaceChildren(...Object.entries(REASONS).map(([key, label]) => {
    const n = key ? rows.filter((r) => hasReason(r.e, key)).length : rows.length;
    return h('button', { type: 'button', className: 'chip', 'data-reason': key, 'aria-pressed': String(reason === key), onclick: () => {
      reason = key;
      limit = PAGE;
      picked.clear();
      render();
      $(`[data-reason="${key}"]`)?.focus();
    } }, label, h('span', {}, String(n)));
  }));
}

function render() {
  $('[role="tablist"]').replaceChildren(...Object.entries(TABS).map(([name, t]) =>
    h('button', { type: 'button', role: 'tab', 'aria-selected': String(name === tab), 'data-tab': name, onclick: () => open(name) }, t.label, t.lists.length ? h('span', {}, String(rowsOf(name).length)) : null)));
  $('#view').hidden = tab === 'files';
  $('#files').hidden = tab !== 'files';
  if (tab === 'files') return renderFiles();

  const q = $('#q').value.trim().toLowerCase();
  const rows = rowsOf(tab);
  renderReasons(rows);
  const all = groupsOf(reason ? rows.filter((r) => hasReason(r.e, reason)) : rows);
  groups = !q ? all : all
    .map((g) => {
      const hit = `${shopName(g.sub, g.all)} ${g.sub}`.toLowerCase().includes(q) ? g.all : g.all.filter(({ key, e }) => `${e.name} ${key}`.toLowerCase().includes(q));
      return { ...g, all: hit, items: hit.filter((r) => !isShop(r)) };
    })
    .filter((g) => g.all.length);
  visible = groups.flatMap((g) => g.all);
  $('.about').textContent = TABS[tab].about;
  $('.add').hidden = tab !== 'allow';
  const by = tab === 'hiddenShops' ? '追加' : '出品';
  $('#sort').options[0].textContent = `${by}の新しい順`;
  $('#sort').options[1].textContent = `${by}の古い順`;
  dateSeen.disconnect();
  iconSeen.disconnect();
  $('.groups').replaceChildren(...groups.slice(0, limit).map(renderGroup));
  $('.bar').hidden = !rows.length;
  $('.empty').hidden = groups.length > 0;
  $('.empty').textContent = rows.length ? '条件に合うものはありません。' : TABS[tab].empty;
  $('.more').hidden = groups.length <= limit;
  renderBar();
}

function open(name) {
  tab = name;
  reason = '';
  limit = PAGE;
  picked.clear();
  $('#q').value = '';
  history.replaceState(null, '', `#${name}`);
  render();
  $(`[data-tab="${name}"]`).focus();
}

// ---- 保存と読み込み ----

const KINDS = {
  whole: { group: '全体', label: '設定とすべてのリスト', file: '全体', about: 'バックアップや、別のパソコン・ブラウザへの引っ越し用です。', settings: true, lists: BF.LISTS },
  settings: { group: '設定', label: '非表示の設定', file: '設定', about: 'スキ数・AI Slop判定・似たサムネイルなどの設定だけです。リストは含みません。', settings: true, lists: [] },
  lists: { group: 'リスト', label: 'すべてのリスト', file: '全リスト', about: '下の4つのリストをまとめたものです。設定は含みません。', lists: BF.LISTS, text: TABS.all.lists },
  hiddenItems: { group: 'リスト', label: '商品', file: '商品リスト', lists: TABS.hiddenItems.lists, text: TABS.hiddenItems.lists },
  hiddenShops: { group: 'リスト', label: 'ショップ', file: 'ショップリスト', lists: TABS.hiddenShops.lists, text: TABS.hiddenShops.lists },
  autoHidden: { group: 'リスト', label: '自動で非表示', file: '自動で非表示の記録', lists: TABS.autoHidden.lists, text: TABS.autoHidden.lists },
  allow: { group: 'リスト', label: '非表示にしない', file: '非表示にしないリスト', lists: TABS.allow.lists, text: TABS.allow.lists },
};
const LIST_LABEL = { hiddenItems: '商品', hiddenShops: 'ショップ', autoHidden: '自動で非表示の記録', allowItems: '非表示にしない商品', allowShops: '非表示にしないショップ' };
const countOf = (data, lists) => lists.reduce((n, l) => n + Object.keys(data[l] ?? {}).length, 0);

async function guard(fn) {
  try {
    await fn();
  } catch (e) {
    say(`うまくいきませんでした: ${e?.message ?? e}`);
  }
}

const saveKind = (kind) => guard(async () => {
  const k = KINDS[kind];
  const data = { app: 'booth-filter', version: 1, kind };
  if (k.settings) data.settings = state.settings;
  for (const l of k.lists) data[l] = state[l];
  const where = await BFFiles.save(kind, `Booth Hide Filter_${k.file}_${BFFiles.stamp()}.json`, JSON.stringify(data, null, 1), 'application/json');
  if (where) say(`「${k.label}」を${where}`);
});

// 追加の新しい順に、ショップ名とURLだけを1行ずつ書く
const shopsIn = (lists) => {
  const rows = lists.flatMap((list) => Object.entries(state[list]).map(([key, e]) => ({ list, key, e }))).sort((a, b) => b.e.at - a.e.at);
  return [...new Set(rows.map(shopOf).filter(Boolean))].map((sub) => [sub, shopName(sub, rows.filter((r) => shopOf(r) === sub))]);
};
const saveText = (kind) => guard(async () => {
  const shops = shopsIn(KINDS[kind].text);
  if (!shops.length) return say('ショップの情報がありません');
  const where = await BFFiles.save(kind, `Booth Hide Filter_${KINDS[kind].file}_ショップ名とURL_${BFFiles.stamp()}.txt`, BFFiles.shopsToText(shops), 'text/plain');
  if (where) say(`${shops.length}ショップの名前とURLを${where}`);
});

const loadKind = (kind) => guard(async () => {
  const k = KINDS[kind];
  const file = await BFFiles.pick(kind);
  if (file) await importFile(k, file.name, await file.text());
});

async function importFile(k, fileName, text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch { // JSONでなければ「ショップ名とURL」のファイルとして読む
    const shops = BFFiles.textToShops(text);
    const to = k.lists.length <= 2 && k.lists.find((l) => l.endsWith('Shops'));
    if (shops.length && !to) return say('ショップ名とURLだけのファイルは、「ショップ」か「非表示にしない」の「読み込む」で読み込んでください');
    if (shops.length) data = { app: 'booth-filter', [to]: Object.fromEntries(shops.map(([sub, name]) => [sub, { name: name || sub, at: Date.now() }])) };
  }
  if (data?.app !== 'booth-filter') return say('このファイルは読み込めません。この画面で保存したファイルを選んでください');

  // ファイルに他の内容が入っていても、押した項目の分だけを読み込む
  const part = {};
  const lines = [];
  for (const l of k.lists) {
    const n = countOf(data, [l]);
    if (!n) continue;
    part[l] = data[l];
    lines.push(`・${LIST_LABEL[l]} ${n}件 → 今のリストに追加`);
  }
  if (k.settings && data.settings) {
    part.settings = data.settings;
    lines.push('・設定 → 今の設定を上書き');
  }
  if (!lines.length) {
    const inside = [data.settings && '設定', ...BF.LISTS.map((l) => countOf(data, [l]) && LIST_LABEL[l])].filter(Boolean).join('・');
    return say(`このファイルに「${k.label}」は入っていません(中身: ${inside || 'なし'})`);
  }
  if (!(await ask('ファイルを読み込みますか？', `${fileName}\n\n${lines.join('\n')}`, '読み込む'))) return;
  const res = await send({ type: 'import', data: part });
  if (!res?.ok) return say(`読み込めませんでした: ${res?.error ?? '不明なエラー'}`);
  const { added, skipped } = res.result;
  say([
    countOf(part, k.lists) && `${added}件を追加しました`,
    skipped && `${skipped}件は登録済みか、反対のリストにあるため追加していません`,
    part.settings && '設定を読み込みました',
  ].filter(Boolean).join('。'));
}

const chooseFolder = (slot) => guard(async () => {
  let folder;
  if (BFFiles.MODE === 'picker') {
    folder = await BFFiles.pickFolder();
  } else {
    const now = BFFiles.folders.get(slot);
    const name = h('input', { type: 'text', value: now && now !== BFFiles.ASK ? now : 'Booth Hide Filter', 'aria-label': 'フォルダー名' });
    const each = h('input', { type: 'checkbox', checked: now === BFFiles.ASK, onchange: () => (name.disabled = each.checked) });
    name.disabled = each.checked;
    const ok = await ask('保存先のフォルダー', 'ダウンロード先の中のフォルダー名を入れてください。なければ作ります。「BOOTH/リスト」のように階層も指定できます。', '決定', [name, h('label', {}, each, '保存するたびに場所を選ぶ')]);
    folder = ok && (each.checked ? BFFiles.ASK : BFFiles.cleanPath(name.value));
  }
  if (!folder) return;
  await BFFiles.set(slot, folder);
  render();
  say(`保存先を${BFFiles.nameOf(folder)}にしました`);
});
const clearFolder = (slot) => guard(async () => {
  await BFFiles.set(slot, null);
  render();
});

function renderFiles() {
  const { MODE, folders, nameOf } = BFFiles;
  const link = (label, onclick, about) => h('button', { type: 'button', className: 'link', onclick, 'aria-label': `${about}: ${label}` }, label);
  const row = ([kind, k]) => {
    const n = countOf(state, k.lists);
    const none = !k.settings && !n;
    const own = folders.get(kind);
    return h('li', { 'data-kind': kind },
      h('div', {},
        h('b', {}, `${k.label}${k.lists.length ? `(${n}件)` : ''}`),
        k.about ? h('p', {}, k.about) : null,
        MODE === 'none' ? null : h('p', {}, own ? `保存先: ${nameOf(own)} ` : '保存先: 共通のフォルダー ',
          link(own ? '変更' : '別のフォルダーにする', () => chooseFolder(kind), k.label),
          own ? link('共通に戻す', () => clearFolder(kind), k.label) : null)),
      h('div', { className: 'acts' },
        button('保存', () => saveKind(kind), { disabled: none, 'aria-label': `${k.label}を保存` }),
        button('読み込む', () => loadKind(kind), { 'aria-label': `${k.label}を読み込む` }),
        k.text ? button('ショップ名とURLだけ保存', () => saveText(kind), { disabled: !countOf(state, k.text), 'aria-label': `${k.label}のショップ名とURLだけを保存` }) : null));
  };
  const common = folders.get('common');
  const parts = [
    h('p', { className: 'about' }, '設定とリストは別々に保存できます。読み込むと、リストは今の内容に追加され、設定は上書きされます。'),
    h('h2', {}, '共通の保存先フォルダー'),
    h('ul', {}, h('li', { 'data-kind': 'common' },
      h('div', {}, h('b', {}, nameOf(common)),
        h('p', {}, {
          picker: '読み込むときも、最初にこのフォルダーを開きます。「デスクトップ」や「ダウンロード」そのものは選べないので、その中のフォルダーを選んでください。',
          sub: 'Firefoxの制限で、指定できるのはダウンロード先の中のフォルダーです。それ以外に保存するときは「保存するたびに場所を選ぶ」を使ってください。',
          none: 'このブラウザではフォルダーを指定できません。',
        }[MODE])),
      h('div', { className: 'acts' },
        MODE === 'none' ? null : button('フォルダーを選ぶ', () => chooseFolder('common')),
        common ? button('指定をやめる', () => clearFolder('common')) : null))),
  ];
  for (const g of new Set(Object.values(KINDS).map((k) => k.group))) {
    parts.push(h('h2', {}, g), h('ul', {}, Object.entries(KINDS).filter(([, k]) => k.group === g).map(row)));
  }
  $('#files').replaceChildren(...parts);
}

// ---- 操作の受け付け ----

$('[role="tablist"]').addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  const names = Object.keys(TABS);
  open(names[(names.indexOf(tab) + step + names.length) % names.length]);
});
$('#pick').addEventListener('change', (e) => { pick(visible, e.target.checked); render(); });
$('#q').addEventListener('input', () => { limit = PAGE; render(); });
$('#sort').value = localStorage.getItem('sort') === 'old' ? 'old' : 'new';
$('#sort').addEventListener('change', (e) => { localStorage.setItem('sort', e.target.value); limit = PAGE; render(); });
$('#foldall').addEventListener('click', () => {
  fold.closed = groups.some((g) => g.items.length && isOpen(g.sub));
  fold.except = [];
  saveFold();
  render();
});
$('.more').addEventListener('click', () => { limit += PAGE; render(); });

$('.add').addEventListener('submit', (e) => {
  e.preventDefault();
  guard(async () => {
    const input = $('#shopurl');
    const raw = input.value.trim();
    const [shop] = BFFiles.textToShops(/^[a-z0-9-]+$/i.test(raw) ? `${raw}.booth.pm` : raw);
    if (!shop) return say('ショップのURL(https://ショップ名.booth.pm/)を入れてください');
    const [sub] = shop;
    if (state.allowShops[sub]) return say(`「${shopName(sub)}」はもう入っています`);
    say('ショップを確認しています…');
    const info = state.hiddenShops[sub] ? null : (await send({ type: 'shopInfo', sub }))?.result;
    if (info) await run({ type: 'put', list: 'allowShops', key: sub, entry: { ...info, at: Date.now() } }, `「${info.name}」を自動で非表示にしません`);
    else if (state.hiddenShops[sub]) await allowShop(sub, []);
    else await run({ type: 'put', list: 'allowShops', key: sub, entry: { name: sub, at: Date.now() } }, `「${sub}」を追加しました。ショップ名は確認できなかったので、URLが正しいか確かめてください`);
    input.value = '';
  });
});

async function reload(auto) {
  await saveDates();
  const next = await BF.load();
  const essence = (s) => JSON.stringify(s, (k, v) => (k === 'pub' ? undefined : v));
  const same = auto === true && essence(next) === essence(state);
  state = next;
  if (auto !== true) {
    iconAsked.clear();
    whyKnown.clear();
  }
  icons = { ...icons, ...(await api.storage.local.get('shopIcons')).shopIcons };
  if (same) return; // 出品日時を書き足しただけなら描き直さない
  latest = (await api.storage.local.get('latestItem')).latestItem ?? null;
  $('#loaded').textContent = `最終更新 ${new Date().toLocaleTimeString('ja-JP')}`;
  render();
}
$('#reload').addEventListener('click', () => guard(async () => { await reload(); say('リストを最新の状態にしました'); }));
api.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && ['settings', ...BF.LISTS].some((k) => c[k])) reload(true);
});
addEventListener('hashchange', () => {
  const name = location.hash.slice(1);
  if (Object.hasOwn(TABS, name) && name !== tab) open(name);
});

const whyCss = new CSSStyleSheet();
whyCss.replaceSync(BF.WHY_CSS);
document.adoptedStyleSheets = [whyCss];

BFFiles.init().catch(() => {}).then(() => reload());
