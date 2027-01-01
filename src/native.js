// BOOTH公式の「非表示ショップ一覧」ページで動く。拡張機能のリストで「BOOTHでも非表示」を
// 押したときだけ、予約されたショップを順番に登録する。
(async () => {
  const { h, send } = BF;
  const res = await send({ type: 'takeNative' }).catch(() => null);
  const shops = res?.ok ? res.result : null;
  if (!shops?.length) return;

  const API = 'https://api.booth.pm/frontend/accounts/hidden_shops.json';
  const host = h('div');
  host.style.cssText = 'position:fixed;right:20px;top:80px;z-index:2147483000;';
  const root = host.attachShadow({ mode: 'open' });
  const css = new CSSStyleSheet();
  css.replaceSync(`
    .box { width: 340px; max-width: calc(100vw - 40px); max-height: 70vh; overflow: auto; box-sizing: border-box; padding: 18px; border-radius: 10px;
      background: #fff; color: #26303a; box-shadow: 0 6px 28px rgba(0,0,0,.26); font: 13px/1.6 system-ui, "Hiragino Sans", "Noto Sans JP", sans-serif; }
    h2 { margin: 0 0 4px; font-size: 15px; } p { margin: 0; } ul { margin: 10px 0; padding: 0; list-style: none; }
    li { display: flex; justify-content: space-between; gap: 12px; padding: 4px 0; border-top: 1px solid #e3e8ec; }
    li span:first-child { overflow-wrap: anywhere; } li span:last-child { white-space: nowrap; color: #56636f; } li.bad span:last-child { color: #a3262a; white-space: normal; }
    button { min-height: 36px; padding: 5px 14px; border: 0; border-radius: 6px; background: #26303a; color: #fff; font: inherit; cursor: pointer; }`);
  root.adoptedStyleSheets = [css];
  const status = h('p', { role: 'status' }, '準備中…');
  const list = h('ul');
  const box = h('div', { className: 'box' }, h('h2', {}, 'BOOTHでショップを非表示にする'), status, list);
  root.append(box);
  document.body.append(host);

  const rows = new Map(shops.map((s) => {
    const cell = h('span', {}, '待機中');
    const li = h('li', {}, h('span', {}, s.name), cell);
    list.append(li);
    return [s.sub, (text, bad) => { cell.textContent = text; li.classList.toggle('bad', !!bad); }];
  }));

  const call = (method, body) =>
    fetch(API, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(body && { 'Content-Type': 'application/json', 'X-CSRF-Token': document.querySelector('meta[name="csrf-token"]')?.content ?? '' }),
      },
      body: body && JSON.stringify(body),
    });

  const done = [];
  let added = 0;
  let stop = '';
  try {
    const r = await call('GET');
    if (!r.ok) throw new Error(r.status === 401 ? 'BOOTHにログインしてから、もう一度お試しください' : `BOOTHの一覧を取得できませんでした(${r.status})`);
    const now = await r.json();
    const known = new Set(now.hidden_shops.map((s) => s.shop_uuid));
    let room = now.max_hidden_shops - known.size;
    status.textContent = `${shops.length}件を登録しています…`;

    for (const { sub } of shops) {
      const mark = rows.get(sub);
      if (stop) { mark('中止', true); continue; }
      const u = await send({ type: 'shopUuid', sub });
      const uuid = u?.ok ? u.result : null;
      if (!uuid) { mark('ショップが見つかりません', true); continue; }
      if (known.has(uuid)) { mark('登録済み'); done.push(sub); continue; }
      if (room <= 0) { mark('上限に達しています', true); continue; }
      mark('登録中…');
      const p = await call('POST', { shop_uuid: uuid });
      if (p.ok) {
        known.add(uuid);
        room--;
        added++;
        done.push(sub);
        mark('非表示にしました');
      } else {
        const why = p.status === 400 ? (await p.json().catch(() => null))?.messages?.base?.[0] : null;
        mark(why || `失敗しました(${p.status})`, true);
        if (p.status !== 400) stop = `BOOTHに断られたため中止しました(${p.status})`;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    status.textContent = stop || `${added}件を登録しました(残り枠 ${Math.max(0, room)}件)`;
  } catch (e) {
    status.textContent = e.message;
    for (const mark of rows.values()) mark('未実行', true);
  }
  if (done.length) await send({ type: 'markNative', subs: done });
  if (added) box.append(h('button', { type: 'button', onclick: () => location.reload() }, '一覧を更新する'));
})();
