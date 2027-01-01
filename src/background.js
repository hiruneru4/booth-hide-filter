// Chromeはservice worker、Firefoxはbackground.scriptsとして読み込む
if (typeof BF === 'undefined') importScripts('common.js', 'thumb.js');

const { api } = BF;
const AUTO_LOG_MAX = 3000;
const CACHE_MAX = 4000;
const SHOP_TTL = 2 * 24 * 60 * 60 * 1000;
let shopRefused = 0;
const CACHE_TTL = 30 * 24 * 60 * 60 * 1000;

// 書き込みを1件ずつ順番に処理する
let queue = Promise.resolve();
const serialize = (fn) => {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
};

const isKey = (k) =>
  typeof k === 'string' && /^[\w-]{1,100}$/.test(k) && !['__proto__', 'constructor', 'prototype'].includes(k);
const text = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');

function cleanEntry(e = {}) {
  const out = { name: text(e.name), at: Number(e.at) || Date.now() };
  if (isKey(e.shop)) out.shop = e.shop;
  if (e.shopName) out.shopName = text(e.shopName);
  if (/^https:\/\/booth\.pximg\.net\//.test(e.thumb ?? '')) out.thumb = text(e.thumb, 500);
  if (/^\d{1,12}$/.test(e.item ?? '')) out.item = String(e.item);
  if (/^[0-9a-f-]{36}$/i.test(e.uuid ?? '')) out.uuid = e.uuid;
  if (BFThumb.VALID.test(e.fp ?? '')) out.fp = e.fp;
  if (['likes', 'ai', 'thumb'].includes(e.reason)) {
    out.reason = e.reason;
    out.value = Number(e.value) || 0;
  }
  if (Number.isInteger(e.ai) && e.ai >= 0 && e.ai <= 100) out.ai = e.ai; // AI Slopの点数。別の理由で非表示になった商品にも付く
  if (Number.isFinite(e.pub)) out.pub = e.pub; // 出品日時。0は「調べたが分からなかった」
  return out;
}

// 同じ対象が「非表示」と「非表示にしない」の両方に入らないようにする
const OPPOSITE = {
  hiddenItems: 'allowItems',
  allowItems: 'hiddenItems',
  hiddenShops: 'allowShops',
  allowShops: 'hiddenShops',
};

// 「非表示にしない」に入れた商品・ショップを、自動で非表示にした記録から除く
function withoutAllowed(log, allowItems = {}, allowShops = {}) {
  return Object.fromEntries(Object.entries(log).filter(([k, e]) => !allowItems[k] && !allowShops[e.shop]));
}

function trimLog(log) {
  const keys = Object.keys(log);
  if (keys.length > AUTO_LOG_MAX) {
    keys.sort((x, y) => log[x].at - log[y].at);
    for (const k of keys.slice(0, keys.length - AUTO_LOG_MAX)) delete log[k];
  }
  return log;
}

// ---- BOOTHからの取得(Cookieを送らないので、閲覧履歴などには影響しない) ----

async function getJson(url, options) {
  const r = await fetch(url, { credentials: 'omit', ...options });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function fingerprintOf(url) {
  const small = BF.smallThumb(url);
  if (!small) return null;
  const r = await fetch(small, { credentials: 'omit' });
  if (!r.ok) return null;
  const n = BFThumb.SIZE;
  const bmp = await createImageBitmap(await r.blob(), { resizeWidth: n, resizeHeight: n, resizeQuality: 'high' });
  const g = new OffscreenCanvas(n, n).getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff';
  g.fillRect(0, 0, n, n);
  g.drawImage(bmp, 0, 0);
  bmp.close();
  return BFThumb.fingerprint(g.getImageData(0, 0, n, n).data);
}

// BOOTH公式の非表示はショップのUUIDで登録するので、商品情報から調べる
async function findShopUuid(sub, item) {
  if (!item) {
    const r = await fetch(BF.shopUrl(sub), { credentials: 'omit' });
    item = (await r.text()).match(/\/items\/(\d+)/)?.[1];
    if (!item) return null;
  }
  const { shop } = await getJson(`${BF.itemUrl(item)}.json`);
  return shop?.subdomain === sub ? shop.uuid : null;
}

// ショップのアイコン(ショップ → 画像のURL。設定していないショップは 'none')。リストとは別に持ち、変わっていたら新しいものにする
async function mergeIcons(found) {
  const { shopIcons = {} } = await api.storage.local.get('shopIcons');
  let changed = false;
  for (const [sub, url] of found) {
    const icon = url === 'none' ? url : BF.shopIcon(url);
    if (!isKey(sub) || !icon || icon.length > 500 || shopIcons[sub] === icon) continue;
    shopIcons[sub] = icon;
    changed = true;
  }
  if (changed) await api.storage.local.set({ shopIcons });
}

// 保存済みの項目に情報を書き足す(その間にリストから外されていたら何もしない)
const patchEntry = (list, key, patch) =>
  serialize(async () => {
    const cur = (await api.storage.local.get(list))[list] ?? {};
    if (!cur[key]) return;
    Object.assign(cur[key], patch);
    await api.storage.local.set({ [list]: cur });
  });

const NATIVE_URL = 'https://accounts.booth.pm/hidden_shops';
const NATIVE_JOB_TTL = 5 * 60 * 1000;

const handlers = {
  async put({ list, key, entry }) {
    if (!OPPOSITE[list] || !isKey(key)) throw new Error('bad request');
    const other = OPPOSITE[list];
    const got = await api.storage.local.get([list, other]);
    const a = got[list] ?? {};
    const b = got[other] ?? {};
    a[key] = cleanEntry(entry);
    await mergeIcons([[list.endsWith('Shops') ? key : entry.shop, entry.icon]]);
    const patch = { [list]: a };
    if (b[key]) {
      delete b[key];
      patch[other] = b;
    }
    if (list === 'allowItems' || list === 'allowShops') {
      const { autoHidden = {} } = await api.storage.local.get('autoHidden');
      patch.autoHidden = withoutAllowed(autoHidden, list === 'allowItems' ? a : {}, list === 'allowShops' ? a : {});
    }
    await api.storage.local.set(patch);
    // 似たサムネイルを探すための指紋は、応答を待たせずに後から足す
    if (list === 'hiddenItems' && a[key].thumb && !a[key].fp) {
      fingerprintOf(a[key].thumb).then((fp) => fp && patchEntry(list, key, { fp })).catch(() => {});
    }
  },

  async remove({ list, keys }) {
    if (!BF.LISTS.includes(list)) throw new Error('bad request');
    const cur = (await api.storage.local.get(list))[list] ?? {};
    for (const k of keys) delete cur[k];
    await api.storage.local.set({ [list]: cur });
  },

  async logAuto({ entries }) {
    const { autoHidden: log = {}, allowItems, allowShops } = await api.storage.local.get(['autoHidden', 'allowItems', 'allowShops']);
    await mergeIcons(Object.values(entries).map((e) => [e.shop, e.icon]));
    const before = JSON.stringify(log);
    for (const [k, e] of Object.entries(entries)) {
      // 日時は最初に非表示になったときのまま変えない(見るたびに並び順が変わらないように)
      if (isKey(k)) log[k] = cleanEntry({ ...e, at: log[k]?.at ?? Date.now(), pub: e.pub ?? log[k]?.pub, ai: e.ai ?? log[k]?.ai });
    }
    const next = trimLog(withoutAllowed(log, allowItems, allowShops));
    if (JSON.stringify(next) !== before) await api.storage.local.set({ autoHidden: next });
  },

  // リスト画面で調べた出品日時を書き足す
  async dates({ dates }) {
    const lists = ['hiddenItems', 'autoHidden', 'allowItems'];
    const got = await api.storage.local.get(lists);
    const patch = {};
    for (const list of lists) {
      for (const [id, pub] of Object.entries(dates)) {
        if (!got[list]?.[id] || !Number.isFinite(pub)) continue;
        got[list][id].pub = pub;
        patch[list] = got[list];
      }
    }
    await api.storage.local.set(patch);
  },

  async settings({ patch }) {
    const { settings } = await api.storage.local.get('settings');
    await api.storage.local.set({ settings: BF.normalizeSettings({ ...settings, ...patch }) });
  },

  // 読み込んだファイルの内容を今のリストに追加する(既存の項目は消さない)
  async import({ data }) {
    const got = await api.storage.local.get(BF.LISTS);
    const patch = {};
    let added = 0;
    let skipped = 0;
    for (const list of BF.LISTS) {
      const src = data?.[list];
      if (!src || typeof src !== 'object') continue;
      const cur = got[list] ?? {};
      for (const [k, e] of Object.entries(src)) {
        if (!isKey(k) || !e || typeof e !== 'object') continue;
        if (cur[k] || got[OPPOSITE[list]]?.[k] || patch[OPPOSITE[list]]?.[k]) {
          skipped++;
          continue;
        }
        cur[k] = cleanEntry(e);
        added++;
      }
      patch[list] = cur;
    }
    const now = { ...got, ...patch };
    if (patch.autoHidden || patch.allowItems || patch.allowShops) {
      patch.autoHidden = trimLog(withoutAllowed(now.autoHidden ?? {}, now.allowItems, now.allowShops));
    }
    if (data?.settings && typeof data.settings === 'object') patch.settings = BF.normalizeSettings(data.settings);
    await api.storage.local.set(patch);
    return { added, skipped };
  },

  // リストのショップを、BOOTH公式の「非表示ショップ」に登録する作業を予約してページを開く
  async startNative({ subs }) {
    const { hiddenShops = {} } = await api.storage.local.get('hiddenShops');
    const shops = subs.filter((s) => isKey(s) && hiddenShops[s]).map((s) => ({ sub: s, name: hiddenShops[s].name }));
    if (!shops.length) throw new Error('対象のショップがありません');
    await api.storage.local.set({ nativeJob: { shops, at: Date.now() } });
    await api.tabs.create({ url: NATIVE_URL });
  },

  // 予約は一度だけ受け取れる。後日このページを開いただけで実行されることはない
  async takeNative() {
    const { nativeJob } = await api.storage.local.get('nativeJob');
    if (!nativeJob) return null;
    await api.storage.local.remove('nativeJob');
    return Date.now() - nativeJob.at < NATIVE_JOB_TTL ? nativeJob.shops : null;
  },

  async markNative({ subs }) {
    const { hiddenShops = {} } = await api.storage.local.get('hiddenShops');
    for (const s of subs) if (hiddenShops[s]) hiddenShops[s].native = true;
    await api.storage.local.set({ hiddenShops });
  },
};

// ショップの1ページ目の商品。2日間は使い回す
const shopLoading = new Map(); // 同じショップを同時に何度も読まない
function shopPage(sub) {
  if (!isKey(sub)) throw new Error('bad request');
  if (!shopLoading.has(sub)) shopLoading.set(sub, readShop(sub).finally(() => shopLoading.delete(sub)));
  return shopLoading.get(sub);
}
async function readShop(sub) {
  const key = `sp:${sub}`;
  const hit = (await api.storage.local.get(key))[key];
  if (hit?.list && Date.now() - hit.t < SHOP_TTL) return hit;
  if (shopRefused >= 3) return null; // アクセスを断られ続けたら、それ以上は聞かない
  const r = await fetch(`${BF.shopUrl(sub)}items`, { credentials: 'omit' });
  if (!r.ok) {
    if (r.status === 403 || r.status === 429) shopRefused++;
    return null;
  }
  const page = { list: BF.parseShop(await r.text(), sub), t: Date.now() };
  await api.storage.local.set({ [key]: page });
  return page;
}

async function itemBody(id) {
  const r = await fetch(BF.itemUrl(id), { credentials: 'omit' });
  if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
  return r.ok ? BF.parseBody(await r.text()) : [];
}

// 読み込まれた直後のChromeでは拡張機能の命令がまだ使えず失敗することがあるので、使えるようになるまで待つ
async function onceReady(fn) {
  for (let i = 0; i < 80; i++) {
    try {
      await api.storage.local.get('update');
      return await fn();
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

// ---- 新しいバージョンの確認(GitHubのリリースを見る。送る情報はない) ----

const UPDATE_EVERY = 24 * 60 * 60 * 1000;
const NOTICE_ID = 'update';
const CURRENT = api.runtime.getManifest().version;
const isNewer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

async function updateInfo(force) {
  let { update = {} } = await api.storage.local.get('update');
  const { settings } = await BF.load([]);
  if (force || (settings.updateCheck && !(Date.now() - update.at < UPDATE_EVERY))) {
    try {
      const r = await getJson(`https://api.github.com/repos/${BF.REPO}/releases/latest`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      const latest = String(r.tag_name).match(/^v?(\d+(?:\.\d+){0,3})$/)?.[1];
      if (!latest) throw new Error('バージョンを読み取れません');
      const url = String(r.html_url).startsWith(`${BF.REPO_URL}/releases/`) ? r.html_url : `${BF.REPO_URL}/releases/latest`;
      update = { ...update, latest, url, at: Date.now() };
      await api.storage.local.set({ update });
    } catch (e) {
      if (force) throw e; // 自動の確認は、次の機会にやり直す
    }
  }
  return { ...update, current: CURRENT, newer: !!update.latest && isNewer(update.latest, CURRENT) };
}

// 同じバージョンの通知は一度だけ出す。GitHubの返事を待つ間にリストの保存などを止めないよう、順番待ちには入れない
let updateJob = null;
const autoUpdateCheck = () => (updateJob ??= notifyUpdate().catch(() => {}).finally(() => (updateJob = null)));
async function notifyUpdate() {
  const info = await updateInfo();
  if (!info.newer || info.notified === info.latest || !(await BF.load([])).settings.updateCheck) return;
  await api.notifications.create(NOTICE_ID, {
    type: 'basic',
    iconUrl: api.runtime.getURL('icons/128.png'),
    title: `Booth Hide Filter ${info.latest} が出ました`,
    message: `今のバージョンは ${CURRENT} です。クリックするとダウンロードページを開きます。`,
  });
  const { update } = await api.storage.local.get('update');
  await api.storage.local.set({ update: { ...update, notified: info.latest } });
}

api.notifications.onClicked.addListener(async (id) => {
  if (id !== NOTICE_ID) return;
  api.notifications.clear(id);
  await api.tabs.create({ url: (await updateInfo()).url });
});
api.alarms.onAlarm.addListener((a) => a.name === 'update' && autoUpdateCheck());
onceReady(async () => (await api.alarms.get('update')) ?? api.alarms.create('update', { delayInMinutes: 1, periodInMinutes: 6 * 60 }));

// ---- 拡張機能の再読み込み ----

// 再読み込みすると、開いているBOOTHのページに残った古いスクリプトは動かなくなるので、ページも読み込み直す
async function afterReload() {
  const { reloading } = await api.storage.local.get('reloading');
  if (!reloading) return;
  const scripts = api.runtime.getManifest().content_scripts.filter((s) => s.js.some((j) => j.endsWith('content.js'))); // Firefoxは完全なURLで返す
  const skip = scripts.flatMap((s) => s.exclude_matches ?? []).map((m) => m.replace('*', ''));
  const only = scripts.filter((s) => !s.exclude_matches).flatMap((s) => s.matches).map((m) => m.replace('*', ''));
  const recent = Date.now() - reloading.at < 2 * 60 * 1000;
  const tabs = recent ? await api.tabs.query({ url: scripts.flatMap((s) => s.matches) }) : [];
  if (recent && typeof reloading.lists === 'string') await api.tabs.create({ url: api.runtime.getURL(`lists.html${reloading.lists}`) });
  await api.storage.local.remove('reloading'); // ここまでに失敗したら、印が残っているので最初からやり直せる
  for (const t of tabs.sort((a, b) => b.active - a.active)) {
    if (t.discarded || (skip.some((m) => t.url.startsWith(m)) && !only.some((m) => t.url.startsWith(m)))) continue;
    await api.tabs.reload(t.id).catch(() => {});
    await new Promise((r) => setTimeout(r, 300)); // たくさん開いていても、BOOTHへ一度に集中させない
  }
}
onceReady(afterReload);

// 書き込みの順番待ちに入れない処理(時間のかかる通信)
const lookups = {
  updateInfo: ({ force }) => updateInfo(force === true),

  async reloadExtension({ lists }) {
    await queue; // 保存の途中なら終わるまで待つ
    await api.storage.local.set({ reloading: { at: Date.now(), lists } });
    setTimeout(() => api.runtime.reload(), 150);
  },

  async fingerprint({ id, url }) {
    const key = `fp:${id}`;
    const u = BF.smallThumb(url).slice(-60);
    const hit = (await api.storage.local.get(key))[key];
    if (hit && hit.u === u && hit.v === BFThumb.VERSION) return hit.f;
    const f = await fingerprintOf(url);
    await api.storage.local.set({ [key]: { f, u, v: BFThumb.VERSION, t: Date.now() } });
    return f;
  },

  // ショップの1ページ目にある商品ID(出品頻度の見積もりに使う)と、調べてあれば似た商品の並び
  async shopItems({ sub }) {
    const page = await shopPage(sub);
    return page && { ids: page.list.map((x) => x.id), looks: page.looks ?? null };
  },

  // ショップの直近10商品のサムネイルと題名が、どれだけ似ているか
  async shopLooks({ sub }) {
    const page = await shopPage(sub);
    if (!page) return null;
    if (page.looks) return page.looks;
    const top = [...page.list].sort((a, b) => b.id - a.id).slice(0, 10);
    let failed = 0;
    const next = [...top];
    await Promise.all([0, 1].map(async () => {
      for (let x; (x = next.shift());) {
        x.fp = x.thumb ? await lookups.fingerprint({ id: x.id, url: x.thumb }).catch(() => (failed++, null)) : null;
      }
    }));
    const looks = BFThumb.compare(top);
    if (!failed) await api.storage.local.set({ [`sp:${sub}`]: { ...page, looks } });
    return looks;
  },

  // 商品ページの「見出しつき本文」
  async itemBody({ id }) {
    if (!/^\d{1,12}$/.test(id)) return [];
    return itemBody(id);
  },

  // 商品情報。BOOTHの別のドメイン(新着一覧)からは直接読めないので、代わりに読む
  async item({ id }) {
    if (!/^\d{1,12}$/.test(id)) return null;
    const r = await fetch(`${BF.itemUrl(id)}.json`, { credentials: 'omit' });
    if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
    return r.ok ? r.json() : null;
  },

  // 商品の出品日時。削除された商品などで分からなければ 0
  async itemDate({ id }) {
    if (!/^\d{1,12}$/.test(id)) return 0;
    const r = await fetch(`${BF.itemUrl(id)}.json`, { credentials: 'omit' });
    if (r.status === 404 || r.status === 410) return 0;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return Date.parse((await r.json()).published_at) || 0;
  },

  // ショップのアイコンを調べる。items は、そのショップの商品だと分かっているID。見つからなければ空文字
  async shopIcon({ sub, items = [] }) {
    if (!isKey(sub)) throw new Error('bad request');
    const ask = async (id) => {
      const r = await fetch(`${BF.itemUrl(id)}.json`, { credentials: 'omit' });
      if (r.status === 404 || r.status === 410) return '';
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const { shop } = await r.json();
      return shop?.subdomain === sub ? BF.shopIcon(shop.thumbnail_url) : '';
    };
    let icon = items[0] ? await ask(items[0]) : '';
    if (!icon) { // 商品が削除されていたら、今ある商品から調べる
      const [id] = (await lookups.shopItems({ sub }))?.ids ?? [];
      if (id && String(id) !== items[0]) icon = await ask(id);
    }
    if (icon) await serialize(() => mergeIcons([[sub, icon]]));
    return icon;
  },

  // 判定の理由を出すための商品情報。削除されていたら null
  async itemText({ id }) {
    if (!/^\d{1,12}$/.test(id)) return null;
    const r = await fetch(`${BF.itemUrl(id)}.json`, { credentials: 'omit' });
    if (r.status === 404 || r.status === 410) return null;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    return { description: j.description, name: j.name, category: j.category?.parent?.name };
  },

  // URLだけで追加されたショップの名前などを調べる
  async shopInfo({ sub }) {
    const [item] = (await lookups.shopItems({ sub }))?.ids ?? [];
    if (!item) return null;
    const { shop } = await getJson(`${BF.itemUrl(item)}.json`);
    return shop?.subdomain === sub ? { name: shop.name, uuid: shop.uuid, item: String(item) } : null;
  },

  async shopUuid({ sub }) {
    if (!isKey(sub)) throw new Error('bad request');
    const e = (await api.storage.local.get('hiddenShops')).hiddenShops?.[sub];
    if (e?.uuid) return e.uuid;
    const uuid = await findShopUuid(sub, e?.item);
    if (uuid) await patchEntry('hiddenShops', sub, { uuid });
    return uuid;
  },
};

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'badge') {
    if (sender.tab?.id != null) {
      const tabId = sender.tab.id;
      api.action.setBadgeText({ tabId, text: msg.count ? String(msg.count) : '' }).catch(() => {});
      api.action.setBadgeBackgroundColor({ tabId, color: '#4a5568' }).catch(() => {});
    }
    return false;
  }
  if (msg?.type === 'openLists') {
    api.runtime.openOptionsPage();
    return false;
  }
  let job;
  if (Object.hasOwn(handlers, msg?.type)) job = serialize(() => handlers[msg.type](msg));
  else if (Object.hasOwn(lookups, msg?.type)) job = lookups[msg.type](msg);
  else return false;
  job.then(
    (result) => sendResponse({ ok: true, result }),
    (err) => sendResponse({ ok: false, error: String(err?.message ?? err) }),
  );
  return true; // 非同期で応答する
});

// 古い判定キャッシュを掃除する
async function pruneCache() {
  const all = await api.storage.local.get(null);
  const now = Date.now();
  const drop = [];
  for (const prefix of ['ai:', 'fp:', 'sp:']) {
    const rows = Object.entries(all).filter(([k]) => k.startsWith(prefix));
    rows.sort((a, b) => b[1].t - a[1].t);
    rows.forEach(([k, v], i) => (i >= CACHE_MAX || now - v.t > CACHE_TTL) && drop.push(k));
  }
  if (drop.length) await api.storage.local.remove(drop);
  // どのリストにもなくなったショップのアイコンを消す
  await serialize(async () => {
    const got = await api.storage.local.get(['shopIcons', ...BF.LISTS]);
    const used = new Set(BF.LISTS.flatMap((l) => (l.endsWith('Shops') ? Object.keys(got[l] ?? {}) : Object.values(got[l] ?? {}).map((e) => e.shop))));
    const keep = Object.fromEntries(Object.entries(got.shopIcons ?? {}).filter(([sub]) => used.has(sub)));
    await api.storage.local.set({ shopIcons: keep });
  });
}
for (const ev of [api.runtime.onStartup, api.runtime.onInstalled]) {
  ev.addListener(pruneCache);
  ev.addListener(autoUpdateCheck);
}
