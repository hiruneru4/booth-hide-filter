// サムネイルの「見た目の指紋」を作り、似ている度合いを 0〜1 で返す。
// 指紋 = 構図(pHash 63bit) + 色の配置(4x4マスの平均色)。画像そのものは保存しない。
const BFThumb = (() => {
  const VERSION = 1;
  const N = 32;
  const LOW = 8;
  const GRID = 4;

  // DCTの係数をあらかじめ計算しておく
  const COS = Array.from({ length: LOW }, (_, u) =>
    Array.from({ length: N }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N))),
  );

  const linear = (v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  function oklab(r, g, b) {
    r = linear(r); g = linear(g); b = linear(b);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  }
  const hex2 = (n) => Math.min(255, Math.max(0, Math.round(n))).toString(16).padStart(2, '0');

  // rgba: 32x32 の RGBA 配列。模様がほとんどない画像は比較できないので null
  function fingerprint(rgba) {
    const gray = new Float64Array(N * N);
    const cells = Array.from({ length: GRID * GRID }, () => [0, 0, 0]);
    let sum = 0;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const i = (y * N + x) * 4;
        const [r, g, b] = [rgba[i], rgba[i + 1], rgba[i + 2]];
        const v = 0.299 * r + 0.587 * g + 0.114 * b;
        gray[y * N + x] = v;
        sum += v;
        const lab = oklab(r, g, b);
        const c = cells[((y * GRID) / N | 0) * GRID + ((x * GRID) / N | 0)];
        for (let k = 0; k < 3; k++) c[k] += lab[k];
      }
    }
    const mean = sum / (N * N);
    let variance = 0;
    for (const v of gray) variance += (v - mean) ** 2;
    if (Math.sqrt(variance / (N * N)) < 6) return null;

    const coef = [];
    for (let v = 0; v < LOW; v++) {
      for (let u = 0; u < LOW; u++) {
        if (u === 0 && v === 0) continue;
        let s = 0;
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) s += gray[y * N + x] * COS[u][x] * COS[v][y];
        coef.push(s);
      }
    }
    const median = [...coef].sort((a, b) => a - b)[coef.length >> 1];
    let bits = '0'; // 先頭を0で埋めて64bitにそろえる
    for (const c of coef) bits += c > median ? '1' : '0';
    let out = '';
    for (let i = 0; i < 64; i += 4) out += parseInt(bits.slice(i, i + 4), 2).toString(16);

    const per = (N / GRID) ** 2;
    for (const c of cells) out += hex2((c[0] / per) * 255) + hex2((c[1] / per) * 320 + 128) + hex2((c[2] / per) * 320 + 128);
    return out;
  }

  const VALID = /^[0-9a-f]{112}$/;
  const POP = Array.from({ length: 16 }, (_, i) => i.toString(2).replaceAll('0', '').length);

  function parts(a, b) {
    let diff = 0;
    for (let i = 0; i < 16; i++) diff += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
    let dist = 0;
    for (let c = 0; c < GRID * GRID; c++) {
      const at = (s, k) => parseInt(s.substr(16 + c * 6 + k * 2, 2), 16);
      const dl = (at(a, 0) - at(b, 0)) / 255;
      const da = (at(a, 1) - at(b, 1)) / 320;
      const db = (at(a, 2) - at(b, 2)) / 320;
      dist += Math.sqrt(dl * dl + 4 * (da * da + db * db));
    }
    return {
      shape: Math.max(0, 1 - diff / 32), // 無関係な画像は約半分のbitが違い、0に近くなる
      color: Math.max(0, 1 - dist / (GRID * GRID) / 0.35),
    };
  }

  function similarity(a, b) {
    if (!VALID.test(a ?? '') || !VALID.test(b ?? '')) return 0;
    const p = parts(a, b);
    return 0.55 * p.shape + 0.45 * p.color;
  }

  // ---- ショップの中で似た商品がどれだけ並んでいるか ----

  const pairs = (name) => {
    const c = String(name ?? '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]/gu) ?? [];
    return new Set(c.slice(1).map((x, i) => c[i] + x));
  };
  const overlap = (a, b) => (a.size + b.size ? (2 * [...a].filter((x) => b.has(x)).length) / (a.size + b.size) : 0);

  // 指紋を16マスの [明るさ, 色, 色] に戻す
  const cellsOf = (fp) => Array.from({ length: GRID * GRID }, (_, c) =>
    [255, 320, 320].map((scale, k) => parseInt(fp.substr(16 + c * 6 + k * 2, 2), 16) / scale));
  const cellGap = (a, b) => Math.sqrt((a[0] - b[0]) ** 2 + 4 * ((a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2));

  // items: 直近の商品 [{ name, fp }]
  //   same  … 題名やサムネイルが互いにそっくりな商品が、一番多く集まったところの件数
  //   frame … 7割以上の商品で色がほぼ同じマスの数(0〜16)。同じひな形のサムネイルで大きくなる
  function compare(items) {
    const rows = items.map((x) => ({ fp: VALID.test(x.fp ?? '') ? x.fp : null, p: pairs(x.name) }));
    let same = 0;
    for (const a of rows) {
      const n = rows.filter((b) => {
        if (a === b) return true;
        const name = overlap(a.p, b.p);
        if (!a.fp || !b.fp) return name >= 0.75;
        const look = similarity(a.fp, b.fp);
        return look >= 0.62 || (look >= 0.42 && name >= 0.5);
      }).length;
      same = Math.max(same, n);
    }
    const cells = rows.filter((x) => x.fp).map((x) => cellsOf(x.fp));
    let frame = 0;
    if (cells.length >= 6) {
      for (let c = 0; c < GRID * GRID; c++) {
        const most = Math.max(...cells.map((a) => cells.filter((b) => cellGap(a[c], b[c]) < 0.06).length));
        if (most >= 0.7 * cells.length) frame++;
      }
    }
    return { same: same > 1 ? same : 0, frame };
  }

  return { VERSION, SIZE: N, fingerprint, similarity, parts, compare, VALID };
})();
