// booth.pm の一覧・商品ページ・ショップページと、フォロー新着商品のページで動く本体
(async () => {
  const { api, h, send } = BF;
  // トップページの「おすすめ」と「新着」は、ほかの一覧と違う作りのカード(.item-card-wrapper)になっている
  const AREAS = { recommend: '#js-recommend-items', follow: '#js-follow-shop-recommend-items' };
  const CARD = ['li.item-card[data-product-id]', ...Object.values(AREAS).map((a) => `${a} .item-card-wrapper`)].join();
  const onMain = location.hostname === 'booth.pm';
  const onFeed = location.hostname === 'accounts.booth.pm'; // フォロー新着商品の一覧
  const shopSub = onMain || onFeed ? null : location.hostname.split('.')[0];
  const pageItemId = location.pathname.match(/\/items\/(\d+)\/?$/)?.[1] ?? null;

  let state = await BF.load(['hiddenItems', 'hiddenShops', 'allowItems', 'allowShops']);
  let thumbRefs = [];
  let reveal = false; // 「隠した商品を薄く表示」を一時的にオンにしたか
  let pageItem = null; // 商品ページで見ている商品
  const facts = new Map(); // 商品ID → { likes, text, digital, ai, fp, uuid }
  const shops = new Map(); // ショップ → { ids: 1ページ目の商品ID, looks: 似た商品の並び }(調べられなかったら null)
  let latest = (await api.storage.local.get('latestItem')).latestItem ?? null; // 出品時期の見積もりに使う
  const cards = new Map(); // カード要素 → 商品の情報

  const factOf = (id) => facts.get(id) ?? facts.set(id, {}).get(id);

  function refreshRefs() {
    thumbRefs = Object.entries(state.hiddenItems)
      .filter(([, e]) => e.fp)
      .map(([id, e]) => ({ id, fp: e.fp, name: e.name }));
    for (const f of facts.values()) delete f.match;
  }
  refreshRefs();

  // ---- 判定 ----

  function bestMatch(id, f) {
    if (!f.fp || !thumbRefs.length) return null;
    if (f.match === undefined) {
      f.match = null;
      for (const r of thumbRefs) {
        if (r.id === id) continue;
        const s = BFThumb.similarity(f.fp, r.fp);
        if (!f.match || s > f.match.s) f.match = { s, name: r.name };
      }
    }
    return f.match;
  }

  // 非表示にする理由を返す。表示してよければ null。個別の指定ほど優先する
  function judge({ id, shop, own }) {
    const s = state.settings;
    if (!s.enabled) return null;
    if (state.hiddenItems[id]) return { reason: 'item' };
    if (own) return null; // ショップのページは自分で開いた場所なので、自動では隠さない
    if (state.allowItems[id]) return null;
    if (state.hiddenShops[shop]) return { reason: 'shop' };
    if (state.allowShops[shop]) return null;
    const f = factOf(id);
    if (s.likesEnabled && f.likes != null && f.likes <= s.likesMax) return { reason: 'likes', value: f.likes };
    if (s.aiEnabled && s.aiHide && f.ai?.score != null && f.ai.score >= s.aiHideAt) return { reason: 'ai', value: f.ai.score };
    if (s.thumbEnabled) {
      const m = bestMatch(id, f);
      if (m && m.s >= BF.THUMB_LEVELS[s.thumbLevel]) return { reason: 'thumb', value: Math.round(m.s * 100), of: m.name };
    }
    return null;
  }

  // ---- カードへの反映 ----

  const ICON = () => {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c5 0 8.5 4 9.7 7a13 13 0 0 1-2.6 3.7M6.6 6.6A13 13 0 0 0 2.3 12c1.2 3 4.7 7 9.7 7a9.5 9.5 0 0 0 5-1.4M9.9 9.9a3 3 0 0 0 4.2 4.2');
    for (const [k, v] of Object.entries({ fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' })) p.setAttribute(k, v);
    svg.append(p);
    return svg;
  };

  // カードのある場所。設定でオンオフできる場所でなければ null
  const areaOf = (li) => (onFeed ? 'follow' : Object.keys(AREAS).find((k) => li.closest(AREAS[k])) ?? null);
  const areaOn = (area) => !area || state.settings[{ recommend: 'inRecommend', follow: 'inFollow' }[area]];

  const wrapperItemId = (el) => el.querySelector('a[href*="/items/"]')?.getAttribute('href').match(/\/items\/(\d+)/)?.[1];
  const cardId = (li) => li.dataset.productId ?? wrapperItemId(li);

  function readWrapper(el) {
    const shopLink = [...el.querySelectorAll('a[href]')].find((a) => /^(?!www\.|accounts\.)[\w-]+\.booth\.pm$/.test(a.hostname) && a.pathname === '/');
    return {
      id: wrapperItemId(el),
      shop: shopLink?.hostname.split('.')[0] ?? '',
      name: el.querySelector('.line-clamp-2')?.textContent.trim() ?? '',
      shopName: shopLink?.textContent.trim() ?? '',
      thumb: BF.smallThumb(el.querySelector(':scope > .relative img[src*="booth.pximg.net"]')?.src),
      icon: BF.shopIcon(shopLink?.querySelector('img')?.src),
    };
  }

  function readCard(li) {
    if (!li.dataset.productId) return readWrapper(li);
    const d = li.dataset;
    const thumb = li.querySelector('[data-original]')?.dataset.original ?? '';
    return {
      id: d.productId,
      shop: d.productBrand ?? '',
      name: li.querySelector('.item-card__title')?.textContent.trim() || d.productName || '', // data属性の名前は途中で切れている
      shopName: li.querySelector('.item-card__shop-name')?.textContent.trim() ?? '',
      thumb: BF.smallThumb(thumb),
      icon: BF.shopIcon(li.querySelector('.item-card__shop-info img')?.src),
    };
  }

  function addControls(li, info) {
    const wrap = li.querySelector('.item-card__wrap') ?? (li.matches('.item-card-wrapper') ? li : null);
    if (!wrap) return;
    const label = `「${info.name}」を非表示にする`;
    const old = wrap.querySelector(':scope > .bf-btn');
    if (old) return old.getAttribute('aria-label') !== label && old.setAttribute('aria-label', label);
    wrap.classList.add('bf-wrap');
    const btn = h('button', { type: 'button', className: 'bf-btn', title: '非表示にする', 'aria-label': label, 'aria-haspopup': 'menu' }, ICON());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      ui.openMenu(btn, cards.get(li) ?? info); // カードが別の商品に使い回されることがある
    });
    wrap.append(btn);
  }

  // 「非表示にしない」ショップでも、AI Slopの可能性はそのまま知らせる
  const isSlop = (info, ai) =>
    state.settings.enabled && state.settings.aiEnabled && ai?.score != null && ai.score >= state.settings.aiWarnAt &&
    !state.allowItems[info.id];
  const fewLikes = (likes) => state.settings.likesEnabled && likes != null && likes <= state.settings.likesMax;

  // 「非表示にしない」ショップの商品に載せる「スキ 2 ・ AI Slop度 72点」
  const factText = (likes, ai) =>
    [likes != null && `スキ ${likes}`, state.settings.aiEnabled && ai && (ai.score != null ? `AI Slop度 ${ai.score}点` : 'AI判定なし')].filter(Boolean).join(' ・ ');

  function updateNotice(li, info) {
    const { likes, ai } = factOf(info.id);
    const slop = isSlop(info, ai);
    const lines = slop ? [BF.AI_NOTICE] : [];
    const kept = state.settings.enabled && state.allowShops[info.shop];
    if (kept) lines.push(factText(likes, ai));
    const text = lines.filter(Boolean).join('\n');
    const old = li.querySelector('.bf-notice');
    if (!text) return old?.remove();
    const box = li.querySelector('.item-card__thumbnail, .thumb, :scope > .relative');
    if (!box) return;
    box.classList.add('bf-anchor');
    const el = old ?? h('div', { className: 'bf-notice' });
    el.classList.toggle('bf-plain', !slop && !fewLikes(likes));
    if (el.textContent !== text) el.textContent = text;
    if (!old) box.append(el);
  }

  function render(li) {
    const info = cards.get(li);
    const v = judge(info);
    if (v) {
      li.dataset.bfHidden = v.reason;
      li.title = v.reason === 'thumb' ? `「${v.of}」と似たサムネイル(${v.value}%)` : BF.reasonText(v.reason, v.value);
      if (v.value != null) logAuto(info, v);
    } else if (li.dataset.bfHidden) {
      delete li.dataset.bfHidden;
      li.removeAttribute('title');
    }
    updateNotice(li, info);
    return v;
  }

  function renderAll() {
    document.documentElement.classList.toggle('bf-reveal', reveal || state.settings.mode === 'dim');
    for (const li of cards.keys()) {
      if (!li.isConnected) {
        cards.delete(li);
        seen.unobserve(cardBox(li));
        continue;
      }
      render(li);
      watch(li);
    }
    summarize();
  }

  // ---- 自動で非表示にした商品の記録 ----

  let logBuffer = {};
  let logTimer = 0;
  const logged = new Map();
  function logAuto(info, v) {
    const ai = state.settings.aiEnabled ? factOf(info.id).ai?.score ?? undefined : undefined;
    const mark = `${v.reason}:${v.value}:${ai}`;
    if (logged.get(info.id) === mark) return;
    logged.set(info.id, mark);
    logBuffer[info.id] = { name: info.name, shop: info.shop, shopName: info.shopName, thumb: info.thumb, icon: info.icon, reason: v.reason, value: v.value, ai, pub: factOf(info.id).pub, at: Date.now() };
    // 判定が続いている間も、ときどき書き込む
    logTimer ||= setTimeout(flushLog, quietQueue.length ? 5000 : 1500);
  }
  function flushLog() {
    clearTimeout(logTimer);
    logTimer = 0;
    if (!Object.keys(logBuffer).length) return;
    const entries = logBuffer;
    logBuffer = {};
    send({ type: 'logAuto', entries }).catch(() => {});
  }
  addEventListener('pagehide', flushLog);

  // ---- 情報の取得(Cookieを送らないので、閲覧履歴には残らない) ----

  async function loadLikes(ids) {
    const need = ids.filter((id) => factOf(id).likes == null && !factOf(id).likesAsked);
    for (let i = 0; i < need.length; i += 60) {
      const part = need.slice(i, i + 60);
      for (const id of part) factOf(id).likesAsked = true;
      try {
        const q = part.map((id) => `item_ids%5B%5D=${id}`).join('&');
        const r = await fetch(`https://accounts.booth.pm/wish_lists.json?${q}`, { credentials: 'omit' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const counts = (await r.json()).wishlists_counts ?? {};
        for (const id of part) if (typeof counts[id] === 'number') factOf(id).likes = counts[id];
      } catch {
        for (const id of part) factOf(id).likesAsked = false; // 取得できないときは隠さない
      }
    }
  }

  // スキ数が必要な商品。フィルターを切っていても「非表示にしない」ショップの分は載せるために調べる
  const likesWanted = (infos) => {
    const s = state.settings;
    return s.enabled ? [...new Set(infos.filter((c) => !c.own && (s.likesEnabled || state.allowShops[c.shop])).map((c) => c.id))] : [];
  };

  // 文章の判定結果とショップの出品頻度を合わせて、スコアを決める
  function decideAi(id, shop) {
    const f = factOf(id);
    if (!f.text) return;
    f.ai = BFDetector.combine(f.text, paceOf(shop), f.digital);
  }

  // ショップの出品の速さと、似た商品の並び
  function paceOf(shop) {
    const s = state.settings.aiFrequency ? shops.get(shop) : null;
    const freq = s ? BFDetector.frequency(s.ids, latest) : null;
    return freq && { ...freq, ...s.looks };
  }

  async function loadCache(infos) {
    const got = await api.storage.local.get(infos.flatMap((c) => [`ai:${c.id}`, `fp:${c.id}`, `sp:${c.shop}`]));
    for (const { id, shop } of infos) {
      const f = factOf(id);
      const sp = got[`sp:${shop}`];
      if (sp?.list && !shops.has(shop) && Date.now() - sp.t < 2 * 864e5) shops.set(shop, { ids: sp.list.map((x) => x.id), looks: sp.looks ?? null });
      const a = got[`ai:${id}`];
      if (a?.v === BFDetector.VERSION && !f.text) {
        f.text = a.x;
        f.digital = a.d;
        if (!needsShop(f, shop) && !needsLooks(f, shop)) decideAi(id, shop);
      }
      const p = got[`fp:${id}`];
      if (p?.v === BFThumb.VERSION && f.fp === undefined) f.fp = p.f;
    }
  }

  // 出品頻度を調べても結論が変わらない商品では、ショップを見に行かない
  function needsShop(f, shop) {
    const s = state.settings;
    if (!s.aiFrequency || !shop || shops.has(shop)) return false;
    if (state.allowShops[shop]) return true; // 点数を載せるので、必ず調べる
    return thresholds().some((t) => BFDetector.frequencyMatters(f.text, f.digital, t));
  }
  const thresholds = () => [state.settings.aiWarnAt, ...(state.settings.aiHide ? [state.settings.aiHideAt] : [])];

  // 似た商品の並びを調べるにはサムネイルを10枚読むので、結論が変わりそうなときだけにする
  function needsLooks(f, shop) {
    const s = shops.get(shop);
    if (!s || s.looks || s.looksAsked || !state.settings.aiFrequency) return false;
    const freq = BFDetector.frequency(s.ids, latest);
    return thresholds().some((t) => BFDetector.looksMatter(f.text, freq, f.digital, t));
  }

  async function fetchItem(id) {
    if (onFeed) {
      const res = await send({ type: 'item', id });
      if (!res?.ok) throw new Error('busy');
      return res.result;
    }
    const r = await fetch(`/${onMain ? 'ja/' : ''}items/${id}.json`, { credentials: 'omit' });
    if (r.status === 429 || r.status >= 500) throw new Error('busy');
    return r.ok ? r.json() : null;
  }

  async function readItem(item) {
    const id = String(item.id);
    const f = factOf(id);
    f.uuid = item.shop?.uuid;
    f.icon = BF.shopIcon(item.shop?.thumbnail_url);
    f.pub = Date.parse(item.published_at) || undefined; // 出品日時
    let sections = [];
    if (BFDetector.wantsBody(item.description)) {
      const res = await send({ type: 'itemBody', id });
      if (!res?.ok) throw new Error('busy');
      sections = res.result;
    }
    f.text = BFDetector.analyze(BFDetector.joinBody(item.description, sections), item.name);
    f.digital = BFDetector.isDigital(item.category?.parent?.name);
    api.storage.local.set({ [`ai:${item.id}`]: { x: f.text, d: f.digital, v: BFDetector.VERSION, t: Date.now() } }).catch(() => {});
    const day = Date.parse(item.published_at) / 864e5;
    if (day && item.id > (latest?.id ?? 0) + 20000) {
      latest = { id: item.id, day };
      api.storage.local.set({ latestItem: latest }).catch(() => {});
    }
    return f;
  }

  const shopJobs = new Map(); // 同じショップを同時に何度も調べない
  function loadShop(shop) {
    if (!shopJobs.has(shop)) {
      shopJobs.set(shop, send({ type: 'shopItems', sub: shop })
        .then((r) => shops.set(shop, r?.ok ? r.result : null), () => shops.set(shop, null)));
    }
    return shopJobs.get(shop);
  }
  async function loadLooks(shop) {
    const s = shops.get(shop);
    s.looksJob ??= send({ type: 'shopLooks', sub: shop }).then((r) => { s.looks = r?.ok ? r.result : null; }, () => {});
    await s.looksJob;
    s.looksAsked = true;
  }

  async function loadAi({ id, shop }) {
    const f = factOf(id);
    if (f.ai) return;
    if (!f.text) {
      const item = await fetchItem(id);
      if (!item) {
        f.ai = { score: null, reasons: [] };
        return;
      }
      await readItem(item);
    }
    if (needsShop(f, shop)) await loadShop(shop);
    if (needsLooks(f, shop)) await loadLooks(shop);
    decideAi(id, shop);
  }

  async function loadFp(info) {
    const f = factOf(info.id);
    if (f.fp !== undefined || !info.thumb) return;
    const res = await send({ type: 'fingerprint', id: info.id, url: info.thumb });
    f.fp = res?.ok ? res.result : null;
  }

  // 詳しい判定は画面に近いカードから、同時2件までで少しずつ行う(急ぎすぎるとBOOTHに断られる)
  const deepQueue = [];
  const quietQueue = []; // スキ数で隠した商品。表示中の商品の判定が終わってから、記録のためにAI判定だけを行う
  const queued = new Set();
  let workers = 0;
  let pausedUntil = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const needsDeep = (id) => {
    const s = state.settings;
    const f = factOf(id);
    return (s.aiEnabled && !f.ai) || (s.thumbEnabled && thumbRefs.length > 0 && f.fp === undefined);
  };

  // 隠した商品を薄く表示しているか。見えている商品は、隠した理由にかかわらず先にAI判定して「AI Slopの可能性」を出す
  const dimmed = () => reveal || state.settings.mode === 'dim';

  function enqueue(li) {
    const info = cards.get(li);
    if (!info || !state.settings.enabled) return;
    const v = judge(info);
    if (v ? !dimmed() || v.reason === 'item' || !state.settings.aiEnabled || factOf(info.id).ai : !needsDeep(info.id)) return;
    if (queued.has(info.id)) {
      const at = quietQueue.indexOf(li); // 裏で順番を待っていたら、表示中の商品の列に移す
      if (at < 0) return;
      quietQueue.splice(at, 1);
    }
    queued.add(info.id);
    deepQueue.push(li);
    startWork();
  }

  // 列の中で、今の画面に一番近い商品を取り出す
  function takeNearest(queue) {
    const far = (li) => { const r = cardBox(li).getBoundingClientRect(); return Math.max(0, -r.bottom, r.top - innerHeight); };
    let at = 0;
    let best = Infinity;
    queue.forEach((li, i) => { const d = far(li); if (d < best) [at, best] = [i, d]; });
    return queue.splice(at, 1)[0];
  }

  const cardBox = (li) => li.querySelector(':scope > .item') ?? li; // ショップのページのカードは li に大きさがない

  // 表示している商品は画面に近づいたときに、隠した商品は裏で少しずつ判定する
  function watch(li) {
    const v = judge(cards.get(li));
    const target = cardBox(li);
    seen.unobserve(target);
    if (!v || dimmed()) seen.observe(target); // 監視し直すと、画面の近くにあればすぐに呼ばれる
    if (v) enqueueQuiet(li);
  }

  function enqueueQuiet(li) {
    const s = state.settings;
    const info = cards.get(li);
    if (!info || !s.enabled || !s.aiEnabled || queued.has(info.id)) return;
    const f = factOf(info.id);
    if (f.ai || f.quietTries >= 2 || judge(info)?.reason !== 'likes') return;
    f.quietTries = (f.quietTries ?? 0) + 1;
    queued.add(info.id);
    quietQueue.push(li);
    startWork();
  }

  function startWork() {
    while (workers < 2 && workers < deepQueue.length + quietQueue.length) work();
  }

  async function work() {
    workers++;
    while (deepQueue.length || quietQueue.length) {
      if (Date.now() < pausedUntil) await sleep(pausedUntil - Date.now());
      const quiet = !deepQueue.length;
      const li = quiet ? quietQueue.shift() : takeNearest(deepQueue);
      const info = li && cards.get(li);
      if (!info) continue;
      let again = false;
      try {
        if (state.settings.aiEnabled) await loadAi(info);
        if (!quiet && state.settings.thumbEnabled && thumbRefs.length && !judge(info)) await loadFp(info);
      } catch {
        pausedUntil = Date.now() + 20000; // BOOTHが混んでいるときは間を空けて、あとでもう一度調べる
        const f = factOf(info.id);
        f.tries = (f.tries ?? 0) + 1;
        again = f.tries < 3;
      }
      if (again) (quiet ? quietQueue : deepQueue).push(li);
      else queued.delete(info.id);
      // 同じ商品が「おすすめ」と「新着」などに重ねて出ていることもある
      for (const [el, c] of cards) if (c.id === info.id && el.isConnected) render(el);
      summarize();
      await sleep(quiet ? 400 : 150);
    }
    workers--;
  }

  const seen = new IntersectionObserver(
    (es) => es.forEach((e) => e.isIntersecting && enqueue(e.target.closest('li, .item-card-wrapper'))),
    { rootMargin: '900px 0px' },
  );

  // ---- カードを見つける ----

  // オフにした場所のカードから、付けたものをすべて外す
  function leave(li) {
    const info = cards.get(li);
    if (!info) return;
    cards.delete(li);
    queued.delete(info.id); // 判定を待っていた分は、次にオンにしたときに入れ直す
    seen.unobserve(cardBox(li));
    delete li.dataset.bfHidden;
    li.removeAttribute('title');
    li.querySelectorAll('.bf-btn, .bf-notice').forEach((e) => e.remove());
  }

  async function scan() {
    const fresh = [];
    for (const li of document.querySelectorAll(CARD)) {
      const id = cardId(li);
      if (!id || !areaOn(areaOf(li))) {
        leave(li);
        continue;
      }
      const known = cards.get(li);
      if (known?.id === id) {
        addControls(li, known);
        continue;
      }
      const info = readCard(li);
      cards.set(li, info);
      addControls(li, info);
      fresh.push(li);
    }
    if (!fresh.length) return;
    fresh.forEach(render); // 手動リストはすぐ反映する
    summarize();
    const infos = fresh.map((li) => cards.get(li));
    await Promise.all([loadCache(infos), loadLikes(likesWanted(infos))]);
    for (const li of fresh) {
      if (!cards.has(li)) continue;
      render(li);
      watch(li);
    }
    summarize();
  }

  // ショップページのカードは、手動で非表示にした商品だけ隠し、「AI Slopの可能性があります」は一覧と同じように出す
  async function scanShopCards() {
    const fresh = [];
    for (const li of document.querySelectorAll('li.js-mount-point-shop-item-card, li.shop-item-card')) {
      const id = li.querySelector('a[href*="/items/"]')?.getAttribute('href').match(/\/items\/(\d+)/)?.[1];
      if (!id) continue;
      if (cards.get(li)?.id !== id) {
        cards.set(li, { id, shop: shopSub, own: true, name: li.querySelector('.item-name')?.textContent.trim() ?? '' });
        fresh.push(li);
      }
      render(li);
    }
    if (!fresh.length) return;
    await loadCache(fresh.map((li) => cards.get(li)));
    for (const li of fresh) if (cards.has(li)) { render(li); watch(li); }
  }

  // ---- 手動操作 ----

  const entryOfItem = (i) => ({ name: i.name, shop: i.shop, shopName: i.shopName, thumb: i.thumb, icon: i.icon || factOf(i.id).icon, fp: factOf(i.id).fp, pub: factOf(i.id).pub, at: Date.now() });
  const entryOfShop = (i) => ({ name: i.shopName || i.shop, item: i.id, uuid: i.uuid ?? factOf(i.id).uuid, icon: i.icon || factOf(i.id).icon, at: Date.now() });

  async function put(list, key, entry, message) {
    const res = await send({ type: 'put', list, key, entry }).catch((e) => ({ error: String(e) }));
    if (!res?.ok) return ui.toast('保存できませんでした。ページを再読み込みしてください');
    ui.toast(message, () => send({ type: 'remove', list, keys: [key] }));
  }
  const actions = {
    hideItem: (i) => put('hiddenItems', i.id, entryOfItem(i), '商品を非表示にしました'),
    hideShop: (i) => put('hiddenShops', i.shop, entryOfShop(i), `「${i.shopName || i.shop}」を非表示にしました`),
    allowItem: (i) => put('allowItems', i.id, entryOfItem(i), 'この商品は自動で非表示にしません'),
    allowShop: (i) => put('allowShops', i.shop, entryOfShop(i), `「${i.shopName || i.shop}」は自動で非表示にしません${state.hiddenShops[i.shop]?.native ? '。BOOTH公式の非表示は、BOOTHの「非表示ショップ一覧」で解除してください' : ''}`),
    drop: (list, key) => send({ type: 'remove', list, keys: [key] }),
  };

  // ---- 画面右下のパネルとメニュー(Shadow DOMで、BOOTHのスタイルから切り離す) ----

  const ui = (() => {
    const host = h('div', { id: 'bf-root' });
    host.style.cssText = 'position:fixed;right:0;bottom:0;z-index:2147483000;';
    const root = host.attachShadow({ mode: 'open' });
    const css = new CSSStyleSheet();
    css.replaceSync(`${BF.WHY_CSS}
      :host { all: initial; }
      * { box-sizing: border-box; font-family: system-ui, "Hiragino Sans", "Noto Sans JP", sans-serif; }
      button { font: inherit; cursor: pointer; }
      button:focus-visible, a:focus-visible, input:focus-visible { outline: 2px solid #1f6feb; outline-offset: 2px; }
      .pill { position: fixed; right: 16px; bottom: calc(16px + var(--lift, 0px)); min-height: 40px; padding: 0 16px; border: 0; border-radius: 20px;
        background: #26303a; color: #fff; font-size: 13px; font-weight: 600; box-shadow: 0 2px 10px rgba(0,0,0,.25); }
      .panel { position: fixed; right: 16px; bottom: calc(64px + var(--lift, 0px)); width: 300px; max-width: calc(100vw - 32px); max-height: calc(100vh - 90px - var(--lift, 0px)); overflow: auto;
        padding: 16px; border-radius: 10px; background: #fff; color: #26303a; font-size: 13px; line-height: 1.6;
        box-shadow: 0 6px 28px rgba(0,0,0,.24); }
      .panel h2 { margin: 0 0 6px; font-size: 14px; }
      .panel section + section { margin-top: 14px; padding-top: 14px; border-top: 1px solid #e3e8ec; }
      dl { display: grid; grid-template-columns: 1fr auto; gap: 2px 12px; margin: 0; }
      dd { margin: 0; font-variant-numeric: tabular-nums; }
      .score { font-size: 24px; font-weight: 700; line-height: 1.2; font-variant-numeric: tabular-nums; }
      .score small { font-size: 12px; font-weight: 400; color: #56636f; }
      .reasons { margin-top: 10px; padding: 10px 12px; max-height: 42vh; overflow: auto; overscroll-behavior: contain; border-radius: 6px; background: #f3f5f7; }
      label { display: flex; gap: 8px; align-items: center; margin-top: 10px; cursor: pointer; }
      .row { display: grid; gap: 6px; margin-top: 10px; }
      .act { min-height: 36px; padding: 6px 12px; border: 1px solid #c4cdd5; border-radius: 6px; background: #fff; color: #26303a; text-align: left; }
      .act:hover { background: #f1f4f6; }
      .link { padding: 0; border: 0; background: none; color: #1a5fb4; text-decoration: underline; }
      .menu { position: fixed; width: 300px; padding: 8px; border-radius: 8px; background: #fff; box-shadow: 0 6px 28px rgba(0,0,0,.28); }
      .menu button { display: block; width: 100%; min-height: 38px; padding: 6px 10px; border: 1px solid #c4cdd5; border-radius: 6px; background: #fff; color: #26303a; font-size: 13px; text-align: left; }
      .menu button + button { margin-top: 6px; }
      .menu button:hover, .menu button:focus-visible { background: #eef2f5; }
      .menu small { display: block; color: #56636f; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .why { max-height: 30vh; overflow: auto; overscroll-behavior: contain; padding: 6px 8px 10px; margin-bottom: 8px; border-bottom: 1px solid #e3e8ec; color: #4f2c00; font-size: 12px; line-height: 1.5; }
      .why > b { display: block; margin-bottom: 8px; font-size: 13px; }
      .toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); display: flex; gap: 16px; align-items: center;
        max-width: calc(100vw - 32px); padding: 10px 16px; border-radius: 8px; background: #26303a; color: #fff; font-size: 13px; }
      .toast button { border: 0; background: none; color: #ffd58a; font-weight: 700; white-space: nowrap; min-height: 28px; }
      [hidden] { display: none !important; }`);
    root.adoptedStyleSheets = [css];
    const pill = h('button', { type: 'button', className: 'pill', hidden: true, 'aria-expanded': 'false' });
    const panel = h('div', { className: 'panel', hidden: true, role: 'dialog', 'aria-label': 'Booth Hide Filter' });
    const menu = h('div', { className: 'menu', hidden: true, role: 'menu' });
    const toastBox = h('div', { className: 'toast', hidden: true, role: 'status' });
    root.append(pill, panel, menu, toastBox);
    document.body.append(host);

    // BOOTHの試聴プレーヤーも右下に出るので、出ている間はその上に逃がす
    const player = document.querySelector('.mini-player-controller');
    if (player) {
      const lift = () => {
        const shown = !player.classList.contains('opacity-0');
        host.style.setProperty('--lift', `${shown ? Math.max(0, Math.round(innerHeight - player.getBoundingClientRect().top)) : 0}px`);
      };
      new MutationObserver(lift).observe(player, { attributes: true, attributeFilter: ['class'] });
      addEventListener('resize', lift);
      lift();
    }

    let counts = {};
    let anchor = null;
    let toastTimer = 0;

    pill.addEventListener('click', () => {
      panel.hidden = !panel.hidden;
      pill.setAttribute('aria-expanded', String(!panel.hidden));
      draw();
    });

    function closeMenu(refocus) {
      if (menu.hidden) return;
      menu.hidden = true;
      anchor?.removeAttribute('aria-expanded');
      if (refocus) anchor?.focus();
      anchor = null;
    }

    function openMenu(btn, info) {
      if (anchor === btn) return closeMenu();
      closeMenu();
      anchor = btn;
      btn.setAttribute('aria-expanded', 'true');
      const item = (label, sub, fn) =>
        h('button', { type: 'button', role: 'menuitem', onclick: () => { closeMenu(); fn(); } }, label, h('small', {}, sub));
      const verdict = judge(info);
      const ai = factOf(info.id).ai;
      const rows = [];
      if (isSlop(info, ai)) {
        rows.push(h('div', { className: 'why', tabIndex: 0, role: 'group', 'aria-label': '判定の理由' }, h('b', {}, `${BF.AI_NOTICE}(${ai.score}点)`), BF.whyNodes(ai, state.settings.whyDetail)));
      }
      const kept = !!state.allowShops[info.shop];
      if (state.hiddenItems[info.id]) rows.push(item('商品の非表示を解除', info.name, () => actions.drop('hiddenItems', info.id)));
      else rows.push(item('この商品を非表示', info.name, () => actions.hideItem(info)));
      if (state.hiddenShops[info.shop]) rows.push(item('ショップの非表示を解除', info.shopName, () => actions.drop('hiddenShops', info.shop)));
      else rows.push(item('このショップを非表示', info.shopName || info.shop, () => actions.hideShop(info)));
      if (state.allowItems[info.id]) rows.push(item('商品の「非表示にしない」を解除', info.name, () => actions.drop('allowItems', info.id)));
      else if (!kept && (verdict || isSlop(info, ai))) rows.push(item('この商品は非表示にしない', '自動の非表示と警告の対象から外す', () => actions.allowItem(info)));
      if (kept) rows.push(item('ショップの「非表示にしない」を解除', info.shopName || info.shop, () => actions.drop('allowShops', info.shop)));
      else rows.push(item('このショップは非表示にしない', 'スキ数とAI判定は表示したままにする', () => actions.allowShop(info)));
      menu.replaceChildren(...rows);
      menu.hidden = false;
      const r = btn.getBoundingClientRect();
      const top = r.bottom + 6 + menu.offsetHeight > innerHeight ? r.top - menu.offsetHeight - 6 : r.bottom + 6;
      menu.style.top = `${Math.max(8, top)}px`;
      menu.style.left = `${Math.min(innerWidth - 308, Math.max(8, r.right - 300))}px`;
      menu.querySelector('button').focus({ preventScroll: true });
    }
    addEventListener('click', (e) => !e.composedPath().includes(menu) && closeMenu());
    addEventListener('scroll', () => closeMenu(), { passive: true });
    addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      closeMenu(true);
      panel.hidden = true;
      pill.setAttribute('aria-expanded', 'false');
    });
    menu.addEventListener('keydown', (e) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const list = [...menu.querySelectorAll('button')];
      list[(list.indexOf(root.activeElement) + step + list.length) % list.length].focus();
    });

    function toast(message, undo) {
      clearTimeout(toastTimer);
      toastBox.replaceChildren(
        h('span', {}, message),
        ...(undo ? [h('button', { type: 'button', onclick: () => { undo(); toastBox.hidden = true; } }, '元に戻す')] : []),
      );
      toastBox.hidden = false;
      toastTimer = setTimeout(() => (toastBox.hidden = true), 6000);
    }

    function draw() {
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      const p = pageItem;
      const on = state.settings.enabled;
      const sub = p?.shop ?? shopSub;
      pill.hidden = !on || (!total && !p && !shopSub);
      if (pill.hidden) panel.hidden = true;
      const score = p?.ai?.score;
      pill.textContent = [total ? `${total}件を非表示中` : '', p && isSlop(p, p.ai) ? BF.AI_NOTICE : ''].filter(Boolean).join(' / ') || 'フィルター';
      if (panel.hidden) return;

      const parts = [];
      if (p) {
        parts.push(h('section', {},
          h('h2', {}, 'この商品'),
          score != null
            ? h('div', { className: 'score' }, String(score), h('small', {}, ' / 100点 ', isSlop(p, p.ai) ? BF.AI_NOTICE : 'AI Slopらしさ'))
            : h('div', {}, p.ai ? '判断材料が少ないため、AI Slopらしさは判定していません' : '判定中…'),
          p.likes != null ? h('div', {}, `スキ ${p.likes}`, fewLikes(p.likes) ? `(設定の${state.settings.likesMax}以下)` : '') : null,
          p.ai?.reasons.length ? h('div', { className: 'reasons', tabIndex: 0, role: 'group', 'aria-label': '点数の理由' }, BF.whyNodes(p.ai, state.settings.whyDetail)) : null,
          h('div', { className: 'row' },
            state.hiddenItems[p.id]
              ? h('button', { type: 'button', className: 'act', onclick: () => actions.drop('hiddenItems', p.id) }, '商品の非表示を解除')
              : h('button', { type: 'button', className: 'act', onclick: () => actions.hideItem(p) }, 'この商品を非表示'))));
      }
      if (sub) {
        const name = p?.shopName || document.title.replace(/\s*-\s*BOOTH$/, '').split(' - ').pop();
        const firstItem = p?.id ?? document.querySelector('a[href*="/items/"]')?.getAttribute('href').match(/\/items\/(\d+)/)?.[1];
        parts.push(h('section', {},
          h('h2', {}, name),
          state.allowShops[sub] ? h('div', {}, '非表示にしないショップです') : null,
          h('div', { className: 'row' },
            state.hiddenShops[sub]
              ? h('button', { type: 'button', className: 'act', onclick: () => actions.drop('hiddenShops', sub) }, 'ショップの非表示を解除')
              : h('button', { type: 'button', className: 'act', onclick: () => actions.hideShop({ id: firstItem, shop: sub, shopName: name, uuid: p?.uuid }) }, 'このショップを非表示'),
            state.allowShops[sub]
              ? h('button', { type: 'button', className: 'act', onclick: () => actions.drop('allowShops', sub) }, '「非表示にしない」を解除')
              : h('button', { type: 'button', className: 'act', onclick: () => actions.allowShop({ id: firstItem, shop: sub, shopName: name, uuid: p?.uuid }) }, 'このショップは非表示にしない'))));
      }
      if (total) {
        const box = h('input', { type: 'checkbox', checked: reveal, disabled: state.settings.mode === 'dim', onchange: (e) => { reveal = e.target.checked; renderAll(); } });
        parts.push(h('section', {},
          h('h2', {}, `このページで${total}件を非表示中`),
          h('dl', {}, Object.entries(counts).filter(([, n]) => n).flatMap(([k, n]) => [h('dt', {}, BF.REASON_LABEL[k]), h('dd', {}, `${n}件`)])),
          h('label', {}, box, '隠した商品を薄く表示する')));
      }
      parts.push(h('section', {}, h('button', { type: 'button', className: 'link', onclick: () => send({ type: 'openLists' }).catch(() => {}) }, '非表示リストを開く')));
      const at = panel.querySelector('.reasons')?.scrollTop; // 読んでいる途中で描き直しても、位置を変えない
      panel.replaceChildren(...parts);
      if (at) panel.querySelector('.reasons')?.scrollTo(0, at);
    }

        const openPanel = () => {
      panel.hidden = false;
      pill.setAttribute('aria-expanded', 'true');
      draw();
      panel.querySelector('button')?.focus();
    };
    return { openPanel, openMenu, toast, setCounts: (c) => { counts = c; draw(); }, draw };
  })();

  let lastBadge = -1;
  function summarize() {
    const counts = { likes: 0, ai: 0, thumb: 0, item: 0, shop: 0 };
    for (const li of document.querySelectorAll('[data-bf-hidden]')) counts[li.dataset.bfHidden]++;
    ui.setCounts(counts);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    if (total !== lastBadge) {
      lastBadge = total;
      send({ type: 'badge', count: total }).catch(() => {});
    }
  }

  // ---- 商品ページ ----

  async function loadPageItem() {
    if (!pageItemId) return;
    const item = await fetchItem(pageItemId).catch(() => null);
    if (!item) return;
    const id = String(item.id);
    const shop = item.shop.subdomain;
    await readItem(item).catch(() => {}); // 本文を取れなかったときは、下の loadAi でもう一度調べる
    pageItem = {
      id,
      name: item.name,
      shop,
      shopName: item.shop.name,
      uuid: item.shop.uuid,
      likes: item.wish_lists_count ?? null,
      thumb: BF.smallThumb(item.images?.[0]?.resized ?? item.images?.[0]?.original),
      ai: null,
    };
    ui.draw();
    if (state.settings.enabled && state.settings.aiEnabled) await loadAi({ id, shop }).catch(() => {});
    updatePageItem();
  }

  function updatePageItem() {
    if (!pageItem) return;
    pageItem.ai = factOf(pageItem.id).ai ?? null;
    ui.draw();
    const old = document.querySelector('.bf-item-notice');
    if (!isSlop(pageItem, pageItem.ai)) return old?.remove();
    if (old) return;
    // 商品名の見出しの直後に入れる。見つからないデザインのショップでは右下のパネルだけに出す
    const squash = (t) => t.replace(/\s+/g, '');
    const title = [...document.querySelectorAll('h1, h2')].find((e) => squash(e.textContent) === squash(pageItem.name));
    title?.after(h('button', { type: 'button', className: 'bf-item-notice', onclick: (e) => { e.stopPropagation(); ui.openPanel(); } }, BF.AI_NOTICE, h('small', {}, '理由を見る')));
  }

  // ---- 開始 ----

  api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let dirty = false;
    for (const k of ['hiddenItems', 'hiddenShops', 'allowItems', 'allowShops']) {
      if (changes[k]) { state[k] = changes[k].newValue ?? {}; dirty = true; }
    }
    if (changes.hiddenItems) refreshRefs();
    if (changes.settings) {
      state.settings = BF.normalizeSettings(changes.settings.newValue);
      dirty = true;
    }
    if (!dirty) return;
    if (changes.allowShops || changes.allowItems) logged.clear();
    if (changes.settings || changes.allowShops) {
      const need = likesWanted([...cards.values()]).filter((id) => factOf(id).likes == null);
      if (need.length) loadLikes(need).then(renderAll);
    }
    if (changes.settings || changes.allowShops) {
      for (const [, c] of cards) if (factOf(c.id).text) {
        if (needsShop(factOf(c.id), c.shop) || needsLooks(factOf(c.id), c.shop)) factOf(c.id).ai = null;
        else decideAi(c.id, c.shop);
      }
      if (pageItem && state.settings.aiEnabled) loadAi(pageItem).then(updatePageItem);
    }
    updatePageItem();
    refresh(); // 使う場所の設定が変わっていたら、カードを足したり外したりする
    renderAll();
  });

  // ポップアップから件数を聞かれたら答える
  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'pageStats') return false;
    sendResponse({ hidden: document.querySelectorAll('[data-bf-hidden]').length, total: cards.size });
    return false;
  });

  const refresh = () => {
    if (!shopSub) scan();
    else { scanShopCards(); summarize(); }
  };
  let scanTimer = 0;
  new MutationObserver((ms) => {
    if (!ms.some((m) => m.addedNodes.length || (m.type === 'attributes' && m.target.closest('.item-card-wrapper')))) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(refresh, 80);
  }).observe(document.body, { childList: true, subtree: true, attributeFilter: ['href'] });

  renderAll();
  refresh();
  loadPageItem();
})();
