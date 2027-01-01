const { api, send } = BF;
const $ = (s) => document.querySelector(s);
const SIDE = document.body.classList.contains('side'); // 横に固定して開いている
const leave = () => SIDE || window.close();

function show(settings) {
  for (const el of document.querySelectorAll('[data-key]')) {
    const v = settings[el.dataset.key];
    if (el.type === 'checkbox') el.checked = v;
    else if (document.activeElement !== el) el.value = v;
  }
  $('#all').disabled = !settings.enabled;
  for (const el of document.querySelectorAll('[data-needs]')) el.hidden = !settings[el.dataset.needs];
}

document.addEventListener('change', async (e) => {
  const el = e.target;
  const key = el.dataset.key;
  if (!key) return;
  if (el.type === 'number' && el.value === '') el.value = BF.DEFAULT_SETTINGS[key];
  const value = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
  await send({ type: 'settings', patch: { [key]: value } });
  el.type === 'number' && el.blur();
  show((await BF.load([])).settings);
});

$('#open').addEventListener('click', () => {
  api.runtime.openOptionsPage();
  leave();
});
$('#files').addEventListener('click', async () => {
  await api.tabs.create({ url: api.runtime.getURL('lists.html#files') });
  leave();
});

async function stats() {
  try {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    const s = await api.tabs.sendMessage(tab.id, { type: 'pageStats' });
    $('#stats').textContent = s.total || s.hidden ? `このページで${s.hidden}件を非表示中` : '';
  } catch {
    $('#stats').textContent = 'BOOTHのページで動作します';
  }
}

const refresh = async () => show((await BF.load([])).settings);
refresh();
stats();

if (SIDE) { // 開いたままになるので、ほかの画面での変更やタブの切り替えに合わせる
  api.storage.onChanged.addListener((c, area) => area === 'local' && c.settings && refresh());
  api.tabs.onActivated.addListener(stats);
  api.tabs.onUpdated.addListener((_id, c) => c.status === 'complete' && stats());
  api.runtime.onMessage.addListener((msg) => { if (msg?.type === 'badge') stats(); });
} else if (api.sidePanel?.open || api.sidebarAction) {
  // 横に開く命令はクリックの直後にしか使えないので、ウィンドウの番号は先に調べておく
  let windowId;
  api.windows.getCurrent().then((w) => (windowId = w.id));
  $('#pin').hidden = false;
  $('#pin').addEventListener('click', async () => {
    await (api.sidebarAction ? api.sidebarAction.open() : api.sidePanel.open({ windowId }));
    window.close();
  });
}
