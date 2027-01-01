// 横に固定したメニュー(side.html)だけで使う、簡易的な非表示リスト
(() => {
  if (!document.body.classList.contains('side')) return;
  const { api, h, send } = BF;
  const $ = (s) => document.querySelector(s);
  const PAGE = 50;
  const KINDS = { hiddenItems: '商品', hiddenShops: 'ショップ', autoHidden: '自動' };
  let state;
  let kind = ''; // '' はすべて
  let limit = PAGE;
  let undo = null;

  function open(name) {
    for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-selected', String(b.dataset.view === name));
    $('#menu').hidden = name !== 'menu';
    $('#mini').hidden = name !== 'mini';
    localStorage.setItem('side', name);
  }

  function say(text, back) {
    undo = back;
    $('#done').hidden = false;
    $('#done span').textContent = text;
    clearTimeout(say.t);
    say.t = setTimeout(() => ($('#done').hidden = true), 8000);
  }

  async function act(msg, text, back) {
    const res = await send(msg).catch(() => null);
    if (res?.ok) say(text, back);
    else say('うまくいきませんでした。もう一度押してください', null);
    $('#undo').hidden = !res?.ok;
  }

  function row({ list, key, e }) {
    const shop = list === 'hiddenShops';
    const name = e.name || key;
    const auto = list === 'autoHidden';
    const button = auto
      ? ['非表示にしない', () => act({ type: 'put', list: 'allowItems', key, entry: { ...e, at: Date.now() } }, 'この商品は自動で非表示にしません', { type: 'remove', list: 'allowItems', keys: [key] })]
      : ['外す', () => act({ type: 'remove', list, keys: [key] }, 'リストから外しました', { type: 'put', list, key, entry: e })];
    const thumb = shop ? state.icons[key] : e.thumb;
    return h('li', {},
      thumb && thumb !== 'none' ? h('img', { src: thumb, alt: '', loading: 'lazy' }) : h('span', { className: 'noimg', 'aria-hidden': 'true' }, [...name][0]),
      h('div', {},
        h('a', { href: shop ? BF.shopUrl(key) : BF.itemUrl(key), target: '_blank', rel: 'noopener', title: name }, name),
        h('p', { className: 'note' }, [shop ? 'ショップごと非表示' : e.shopName || e.shop, auto && BF.reasonText(e.reason, e.value)].filter(Boolean).join(' ・ '))),
      h('button', { type: 'button', className: 'btn', onclick: button[1], 'aria-label': `「${name}」を${button[0]}` }, button[0]));
  }

  function render() {
    const rows = Object.keys(KINDS).flatMap((list) => Object.entries(state[list]).map(([key, e]) => ({ list, key, e })));
    $('.kinds').replaceChildren(...Object.entries({ '': 'すべて', ...KINDS }).map(([k, label]) =>
      h('button', { type: 'button', className: 'chip', 'data-kind': k, 'aria-pressed': String(k === kind), onclick: () => {
        kind = k;
        limit = PAGE;
        render();
        $(`[data-kind="${k}"]`).focus();
      } }, `${label} ${k ? Object.keys(state[k]).length : rows.length}`)));
    const q = $('#find').value.trim().toLowerCase();
    const hit = rows
      .filter((r) => (!kind || r.list === kind) && (!q || `${r.e.name} ${r.e.shopName ?? ''} ${r.e.shop ?? ''} ${r.key}`.toLowerCase().includes(q)))
      .sort((a, b) => b.e.at - a.e.at);
    $('#rows').replaceChildren(...hit.slice(0, limit).map(row));
    $('#none').hidden = hit.length > 0;
    $('#none').textContent = rows.length ? '条件に合うものはありません。' : '非表示にしたものはまだありません。';
    $('#more').hidden = hit.length <= limit;
  }

  async function load() {
    state = await BF.load(Object.keys(KINDS));
    state.icons = (await api.storage.local.get('shopIcons')).shopIcons ?? {};
    render();
  }

  for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => open(b.dataset.view));
  $('.views').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = $('[data-view][aria-selected="false"]');
    open(next.dataset.view);
    next.focus();
  });
  $('#find').addEventListener('input', () => { limit = PAGE; render(); });
  $('#more').addEventListener('click', () => { limit += PAGE; render(); });
  $('#undo').addEventListener('click', async () => {
    $('#done').hidden = true;
    if (undo) await send(undo);
  });
  api.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && [...Object.keys(KINDS), 'shopIcons'].some((k) => c[k])) load();
  });
  open(localStorage.getItem('side') === 'mini' ? 'mini' : 'menu');
  load();
})();
