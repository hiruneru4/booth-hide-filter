// ポップアップとリスト画面で使う、GitHubへのリンク・更新の確認・拡張機能の再読み込み
(() => {
  const { api, h, send } = BF;
  const all = (s) => document.querySelectorAll(s);
  const current = api.runtime.getManifest().version;
  for (const el of all('[data-version]')) el.textContent = `バージョン ${current}`;
  for (const el of all('[data-github]')) el.href = BF.REPO_URL;

  function show(info) {
    for (const el of all('[data-update]')) {
      el.hidden = !info?.newer;
      if (info?.newer) el.replaceChildren(h('a', { href: info.url, target: '_blank', rel: 'noreferrer' }, `バージョン ${info.latest} が出ました`));
    }
  }

  for (const el of all('[data-act="check"]')) {
    const label = el.textContent;
    el.addEventListener('click', async () => {
      el.disabled = true;
      el.textContent = '確認中…';
      const res = await send({ type: 'updateInfo', force: true }).catch(() => null);
      if (res?.ok) show(res.result);
      el.textContent = !res?.ok ? '確認できませんでした' : res.result.newer ? '更新があります' : '最新です';
      el.disabled = false;
      setTimeout(() => (el.textContent = label), 4000);
    });
  }

  for (const el of all('[data-act="reload"]')) {
    el.addEventListener('click', async () => {
      el.disabled = true;
      el.textContent = '再読み込み中…';
      await send({ type: 'reloadExtension', lists: /lists\.html$/.test(location.pathname) ? location.hash : null });
    });
  }

  // 自動で確認するかどうか(スイッチはリスト画面だけにある)
  const auto = document.querySelector('#autoupdate');
  if (auto) {
    const sync = async () => (auto.checked = (await BF.load([])).settings.updateCheck);
    auto.addEventListener('change', () => send({ type: 'settings', patch: { updateCheck: auto.checked } }));
    api.storage.onChanged.addListener((c, area) => area === 'local' && c.settings && sync());
    sync();
  }

  send({ type: 'updateInfo' }).then((res) => show(res?.result)).catch(() => {});
})();
