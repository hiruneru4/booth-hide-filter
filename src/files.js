// ファイルの保存・読み込みと、保存先フォルダーの指定
const BFFiles = (() => {
  const { api, h } = BF;

  // 'picker' … Chrome。好きなフォルダーを選べる
  // 'sub'    … Firefox。フォルダーを選ぶ機能がないので、ダウンロード先の中のフォルダー名で指定する
  const MODE = typeof showDirectoryPicker === 'function' && typeof showOpenFilePicker === 'function' ? 'picker' : api.downloads ? 'sub' : 'none';
  const ASK = '?'; // Firefoxで「毎回選ぶ」にしたときの印(フォルダー名には使えない文字)

  // 指定したフォルダーの記録。Chromeのフォルダー情報はIndexedDBにしか保存できない
  async function store(mode, fn) {
    const db = await new Promise((ok, ng) => {
      const r = indexedDB.open('bf-folders', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('folders');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ng(r.error);
    });
    try {
      return await new Promise((ok, ng) => {
        const t = db.transaction('folders', mode);
        const q = fn(t.objectStore('folders'));
        t.oncomplete = () => ok(q.result);
        t.onerror = () => ng(t.error);
      });
    } finally {
      db.close();
    }
  }

  const folders = new Map(); // 項目('common' は共通) → フォルダー
  async function init() {
    const keys = await store('readonly', (s) => s.getAllKeys());
    const values = await store('readonly', (s) => s.getAll());
    keys.forEach((k, i) => folders.set(k, values[i]));
  }
  async function set(slot, folder) {
    if (folder) folders.set(slot, folder);
    else folders.delete(slot);
    await store('readwrite', (s) => (folder ? s.put(folder, slot) : s.delete(slot)));
  }
  const folderFor = (slot) => folders.get(slot) ?? folders.get('common');

  function nameOf(folder) {
    if (!folder) return 'ブラウザの標準のダウンロード先';
    if (folder === ASK) return '保存するたびに選ぶ';
    return typeof folder === 'string' ? `ダウンロード先の中の「${folder}」` : `「${folder.name}」`;
  }

  // 「a/b」のように階層も書ける。使えない文字は取り除く
  const cleanPath = (raw) =>
    raw.split(/[\\/]+/)
      .map((p) => p.replace(/[<>:"|?*\u0000-\u001f]/g, '').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 80))
      .filter(Boolean)
      .join('/');

  const cancelled = (e) => e?.name === 'AbortError' || /cancel/i.test(e?.message ?? '');

  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return { url, filename: name };
  }

  // 保存した場所の説明を返す。取り消されたら null
  async function save(slot, name, text, type) {
    const folder = folderFor(slot);
    try {
      if (MODE === 'picker' && folder) {
        if ((await folder.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('フォルダーへの保存が許可されませんでした');
        const file = await folder.getFileHandle(name, { create: true });
        const w = await file.createWritable();
        await w.write(text);
        await w.close();
        return `${nameOf(folder)}に保存しました`;
      }
      const d = download(name, text, type);
      if (MODE === 'sub' && folder) {
        await api.downloads.download(folder === ASK ? { ...d, saveAs: true } : { url: d.url, filename: `${folder}/${name}`, saveAs: false });
        return folder === ASK ? '保存しました' : `${nameOf(folder)}に保存しました`;
      }
      h('a', { href: d.url, download: name }).click();
      return 'ブラウザの標準のダウンロード先に保存しました';
    } catch (e) {
      if (cancelled(e)) return null;
      if (e?.name === 'NotFoundError') throw new Error(`保存先のフォルダー${nameOf(folder)}が見つかりません。選び直してください`);
      throw e;
    }
  }

  // ファイルを1つ選んでもらう。Chromeでは指定したフォルダーを最初に開く
  async function pick(slot) {
    if (MODE === 'picker') {
      const types = [{ description: 'Booth Hide Filter のファイル', accept: { 'application/json': ['.json'], 'text/plain': ['.txt'] } }];
      const folder = folderFor(slot);
      try {
        const [f] = await showOpenFilePicker({ types, ...(folder && { startIn: folder }) });
        return await f.getFile();
      } catch (e) {
        if (cancelled(e)) return null;
        throw e;
      }
    }
    const input = h('input', { type: 'file', accept: '.json,.txt' });
    return new Promise((ok) => {
      input.addEventListener('change', () => ok(input.files[0] ?? null), { once: true });
      input.addEventListener('cancel', () => ok(null), { once: true });
      input.click();
    });
  }

  async function pickFolder() {
    try {
      return await showDirectoryPicker({ mode: 'readwrite', id: 'bf-folder' });
    } catch (e) {
      if (cancelled(e)) return null;
      throw e;
    }
  }

  const stamp = (d = new Date()) => {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  };

  // ---- ショップ名とURLだけの書式(1行に1ショップ) ----

  const NOT_SHOP = new Set(['www', 'accounts', 'manage', 'checkout', 'api', 'booth']);
  const shopsToText = (shops) => shops.map(([sub, name]) => `${name.replace(/\s+/g, ' ')}\t${BF.shopUrl(sub)}\r\n`).join('');
  function textToShops(text) {
    const found = new Map();
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^(.*?)(?:https?:\/\/)?([a-z0-9][a-z0-9-]*)\.booth\.pm(?![a-z0-9.-])/i);
      const sub = m?.[2].toLowerCase();
      if (sub && !NOT_SHOP.has(sub) && !found.has(sub)) found.set(sub, m[1].trim());
    }
    return [...found];
  }

  return { MODE, ASK, folders, init, set, nameOf, cleanPath, save, pick, pickFolder, stamp, shopsToText, textToShops };
})();
