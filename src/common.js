// 全スクリプト共通の定義(設定の初期値・ストレージの読み書き)
const BF = (() => {
  const api = globalThis.browser ?? globalThis.chrome;

  const DEFAULT_SETTINGS = {
    enabled: true,
    likesEnabled: true,
    likesMax: 3, // この数「以下」を非表示
    aiEnabled: true,
    aiWarnAt: 50, // このスコア以上に「AI Slopの可能性があります」と表示
    aiHide: true, // さらに高いスコアの商品は非表示にする
    aiHideAt: 80,
    aiFrequency: true, // ショップの出品頻度も判断材料にする
    thumbEnabled: true, // 非表示にした商品と似たサムネイルも非表示
    thumbLevel: 'normal', // 'strict' / 'normal' / 'loose'
    mode: 'hide', // 'hide' = 消す / 'dim' = 薄く表示
    inRecommend: true, // 「あなたにおすすめの商品」にも使う
    inFollow: true, // 「フォローしているショップの新着」にも使う
    whyDetail: 'full', // 判定の理由の見せ方。'short' = 簡単に / 'full' = 詳しく
    updateCheck: true, // 新しいバージョンが出ていないか1日1回GitHubで確認して知らせる
  };

  const REPO = 'hiruneru4/booth-hide-filter';
  const REPO_URL = `https://github.com/${REPO}`;

  // ユーザーが管理するリスト。どれも { キー: { name, ..., at } } の形
  const LISTS = ['hiddenItems', 'hiddenShops', 'allowItems', 'allowShops', 'autoHidden'];

  // 似ている度合いがこれ以上なら「似たサムネイル」とみなす(実際のサムネイルで調整した値)
  const THUMB_LEVELS = { strict: 0.8, normal: 0.69, loose: 0.62 };

  const clampInt = (v, min, max, fallback) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  function normalizeSettings(raw) {
    const s = { ...DEFAULT_SETTINGS };
    for (const key of Object.keys(s)) {
      if (raw && typeof raw[key] === typeof s[key]) s[key] = raw[key];
    }
    s.likesMax = clampInt(s.likesMax, 0, 999999, DEFAULT_SETTINGS.likesMax);
    s.aiWarnAt = clampInt(s.aiWarnAt, 1, 100, DEFAULT_SETTINGS.aiWarnAt);
    s.aiHideAt = clampInt(s.aiHideAt, 1, 100, DEFAULT_SETTINGS.aiHideAt);
    if (!Object.hasOwn(THUMB_LEVELS, s.thumbLevel)) s.thumbLevel = DEFAULT_SETTINGS.thumbLevel;
    if (s.mode !== 'dim') s.mode = 'hide';
    if (s.whyDetail !== 'short') s.whyDetail = 'full';
    return s;
  }

  async function load(lists = LISTS) {
    const got = await api.storage.local.get(['settings', ...lists]);
    const state = { settings: normalizeSettings(got.settings) };
    for (const k of lists) state[k] = got[k] ?? {};
    return state;
  }

  // 書き込みは必ずバックグラウンド経由にして、複数タブからの同時更新で消えないようにする
  const send = (msg) => api.runtime.sendMessage(msg);

  const itemUrl = (id) => `https://booth.pm/ja/items/${encodeURIComponent(id)}`;
  const shopUrl = (sub) => `https://${encodeURIComponent(sub)}.booth.pm/`;

  // 画像URLを小さいサイズのものに変える
  const smallThumb = (url) =>
    /^https:\/\/booth\.pximg\.net\//.test(url ?? '') ? url.replace(/\/c\/[^/]+\//, '/c/72x72_a2_g5/') : '';

  // ショップのアイコン。BOOTHで設定していないショップは 'none'、分からなければ空文字
  const shopIcon = (url) => (/\/thumbnail_placeholder/.test(url ?? '') ? 'none' : smallThumb(url));

  // ---- BOOTHのページのHTMLから情報を取り出す(DOMの使えない service worker でも動くように、文字列のまま扱う) ----

  const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  const decode = (t) => t.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (all, hex, dec, name) => {
    if (name) return ENTITY[name.toLowerCase()] ?? all;
    const n = hex ? parseInt(hex, 16) : Number(dec);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
  const plain = (html) => decode(html.replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, '')).trim();

  // 商品ページの「見出しつき本文」を [[見出し, 本文], …] で返す。商品情報のJSONには入っていない
  const parseBody = (html) =>
    [...html.matchAll(/<section class="[^"]*shop__text[^"]*">([\s\S]*?)<\/section>/g)].slice(0, 60).map(([, s]) => {
      const m = s.match(/<h2[^>]*>([\s\S]*?)<\/h2>([\s\S]*)/);
      return (m ? [plain(m[1]), plain(m[2])] : ['', plain(s)]).map((x) => x.slice(0, 8000));
    });

  // ショップの商品一覧にある商品を [{ id, name, thumb }] で返す
  function parseShop(html, sub) {
    const found = new Map();
    for (const [, raw] of html.matchAll(/ data-item="([^"]*)"/g)) {
      try {
        const d = JSON.parse(decode(raw));
        if (Number.isInteger(d.id)) found.set(d.id, { id: d.id, name: String(d.name ?? '').slice(0, 100), thumb: smallThumb(d.thumbnail_image_urls?.[0]) });
      } catch { /* 形が変わっていたら、下のリンクから番号だけを拾う */ }
    }
    if (!found.size) for (const m of html.matchAll(new RegExp(`//${sub}\\.booth\\.pm/items/(\\d+)`, 'g'))) found.set(Number(m[1]), { id: Number(m[1]), name: '', thumb: '' });
    return [...found.values()].slice(0, 40);
  }

  const AI_NOTICE = 'AI Slopの可能性があります';
  const REASON_LABEL = { likes: 'スキ数', ai: 'AI Slopの可能性', thumb: '似たサムネ', item: '非表示にした商品', shop: '非表示にしたショップ' };
  function reasonText(reason, value) {
    if (reason === 'likes') return `スキ ${value}`;
    if (reason === 'ai') return `AI Slopの可能性 ${value}点`;
    if (reason === 'thumb') return `似たサムネ ${value}%`;
    return REASON_LABEL[reason] ?? '';
  }

  // 要素を組み立てる(文字列は必ずテキストとして入れるので、商品名にHTMLが混ざっても安全)
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el && !['list', 'type', 'role'].includes(k)) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...children.flat().filter((c) => c != null && c !== false));
    return el;
  }

  // AI Slopと判定した理由の一覧(detector.js を読み込んだ画面で使う)
  const WHY_CSS = `
    .bfwhy { margin: 0; padding: 0; list-style: none; font-size: 12px; line-height: 1.55; }
    .bfwhy li + li { margin-top: 10px; }
    .bfwhy b { font-size: 13px; }
    .bfwhy .lv { display: inline-block; margin-left: 6px; padding: 0 6px; border: 1px solid currentColor; border-radius: 4px; font-size: 11px; line-height: 1.5; opacity: .8; white-space: nowrap; }
    .bfwhy q { display: block; margin-top: 3px; padding-left: 8px; border-left: 2px solid currentColor; quotes: none; opacity: .85; overflow-wrap: anywhere; }
    .bfwhy.short li + li { margin-top: 4px; }
    .bfwhy.short b { font-size: 12px; }
    .bfnote { margin: 10px 0 0; font-size: 12px; line-height: 1.55; opacity: .85; }`;
  function whyNodes(ai, detail) {
    if (detail === 'short') {
      const { rows, more, note } = BFDetector.brief(ai);
      return [
        h('ul', { className: 'bfwhy short' }, rows.map((r) => h('li', {}, h('b', {}, r.title), h('span', { className: 'lv' }, `影響 ${r.level}`)))),
        ...[more ? `ほか${more}個の特徴` : '', note].filter(Boolean).map((n) => h('p', { className: 'bfnote' }, n)),
      ];
    }
    const { rows, notes } = BFDetector.explain(ai);
    return [
      h('ul', { className: 'bfwhy' }, rows.map((r) => h('li', {},
        h('b', {}, r.title), h('span', { className: 'lv' }, `影響 ${r.level}`),
        h('div', {}, r.detail),
        r.examples.map((x) => h('q', {}, x))))),
      ...notes.map((n) => h('p', { className: 'bfnote' }, n)),
    ];
  }

  return { REPO, REPO_URL, parseBody, parseShop, shopIcon, WHY_CSS, whyNodes, AI_NOTICE, smallThumb, THUMB_LEVELS, REASON_LABEL, reasonText, h, api, DEFAULT_SETTINGS, LISTS, normalizeSettings, load, send, itemUrl, shopUrl };
})();
