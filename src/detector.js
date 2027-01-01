// 「AI Slop」らしさを 0〜100 で採点する。ここでは通信をしない。
//   1. 説明文の日本語の癖 … ChatGPT公開前(2022年10月以前)の商品と最近の商品の説明文を比べて決めた
//   2. ショップの出品頻度 … 直近の商品がどれだけ短い間に出されたか
//   3. 似た商品の並び … その中に、題名やサムネイルがそっくりな商品がどれだけあるか
// どちらも状況証拠なので、結果は「可能性」でしかない。
const BFDetector = (() => {
  // ルールや重みを変えたら上げる(保存済みの判定が無効になり、再判定される)
  const VERSION = 4;
  // ひらがな・カタカナ・漢字がこれより少ない文章は判定しない
  const MIN_JA = 100;
  // 点数がこれより小さい特徴は、理由として見せない
  const SHOW_MIN = 2;

  const count = (t, re) => (t.match(re) || []).length;
  // lo以下で0、hi以上で1
  const ramp = (v, lo, hi) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));

  // 生成AIの文章でよく見る言い回し
  const PHRASES = [
    /寄り添(う|い|った|って)/, /彩(る|り|ります)/, /シームレス/, /直感的(に|な)/, /没入感/, /洗練された/,
    /を実現(し|する|でき)/, /に最適(です|な|。)/, /幅広(い|く)/, /(さまざま|様々)な(シーン|場面|用途)/,
    /包み込/, /あなた(の|だけの)/, /お届けします/, /ぎゅっと/, /詰め込(んだ|みました)/, /に仕上げ(ました|ています)/,
    /ワンランク上/, /魅力を(引き出|最大限)/, /心地(よ|良)い/, /にぴったり/, /をサポートします/, /に特化した/,
    /(手間|時間)を(省|減ら|かけず)/, /に役立(つ|ちます)/, /活用(して|いただけ|でき)/, /織りなす/, /息づ(く|いて)/,
    /静か(に|な)[^。\n]{0,12}(夜|時間|余韻)/, /余韻/, /一冊(です|に)/, /迷わ(ず|ない)/, /すぐに?使(える|えます)/,
  ];

  // 機能と制限を細かく並べる言い回し。最近のAIの説明文に多い
  const SPEC = [
    /自動で/, /だけで/, /(変えられ|選べ|切り替えられ|入れ替えられ|入れられ)ます/, /対象外/, /(その|元の|今の|の)まま/,
    /約 ?[\d０-９]/, /(で|を|は)確認(しています|済み)/, /(付いてい|含まれ|入ってい|付属し)ません/, /ではありません/,
  ];

  // re: 数える対象 / test: 0〜1の強さ(n = 見つかった数) / ex: 実例の見せ方 / say: 数の説明 / why: AIらしいと考える理由
  const per1000 = (n, len) => Math.round((10000 * n) / len) / 10;
  const RULES = [
    {
      id: 'markdown', label: 'Markdown記号の消し忘れ', weight: 30, ex: 'line',
      re: /\*\*[^*\n]+\*\*|^#{1,4} \S/gm,
      test: (n) => (n > 1 ? 1 : n / 2),
      say: (n) => `「**」や「##」が${n}か所に残っています。`, why: 'AIの回答をそのまま貼り付けたときに残りやすい記号です。',
    },
    {
      id: 'colonList', label: '「・項目：説明」の羅列', weight: 16, ex: 'line',
      re: /^\s*[・\-•*●✔✅].{1,20}(?:[：:]|\s…)\s*\S/gm,
      test: (n) => ramp(n, 0, 4),
      say: (n) => `この形の行が${n}行あります。`, why: 'AIが特徴をまとめるときによく使う書き方です。',
    },
    {
      id: 'spacing', label: '日本語と数字・英字の間の半角スペース', weight: 10, ex: 'around',
      re: /[ぁ-んァ-ヶ一-龠] [A-Za-z0-9]+(?= ?[ぁ-んァ-ヶ一-龠])|[A-Za-z0-9] (?=[ぁ-んァ-ヶ一-龠])/g,
      test: (n) => ramp(n, 2, 9),
      say: (n) => `${n}か所にあります。`, why: '手で入力した文章では、ここまで続けて空けることは多くありません。',
    },
    {
      id: 'nounEnd', label: '体言止めの短文が続く', weight: 8, ex: 'around',
      re: /[ァ-ヶー一-龠]。/g,
      test: (n, t, c) => { c.all = count(t, /。/g); return c.all >= 5 ? ramp(n / c.all, 0.12, 0.4) : 0; },
      say: (n, len, all) => `「。」で終わる${all}文のうち${n}文が、名詞などで言い切る形です。`, why: 'AIが書く宣伝文に多いリズムです。',
    },
    {
      id: 'negation', label: '「〜ではなく」「〜は不要」「〜は含みません」の多用', weight: 16, ex: 'around',
      re: /(では|じゃ)(なく|ありません)|不要(です|。|で)|含(み|まれ)ません|(いり|入ってい|必要あり)ません/g,
      test: (n, t, c) => ramp((1000 * n) / c.len, 0.3, 4),
      say: (n, len) => `${n}か所(1000文字あたり${per1000(n, len)}か所)あります。`, why: 'AIは「AではなくB」のように、否定してから説明する文をよく書きます。',
    },
    {
      id: 'nakaguro', label: '「A・B・C」と中黒でつなぐ列挙', weight: 14, ex: 'around',
      re: /[^\s・、。\n]・(?=[^\s・、。\n])/g,
      test: (n, t, c) => ramp((1000 * n) / c.len, 3, 16),
      say: (n, len) => `中黒でのつなぎが${n}か所(1000文字あたり${per1000(n, len)}か所)あります。`, why: 'AIは単語を並べるときに、中黒を多く使う傾向があります。',
    },
    {
      id: 'comma', label: '読点での列挙が多い', weight: 10, ex: 'sentence',
      re: /、/g,
      test: (n, t, c) => ramp((1000 * n) / c.len, 12, 28),
      say: (n, len) => `読点が${n}個(1000文字あたり${per1000(n, len)}個)あります。`, why: 'AIは用途や特徴を、読点でいくつも並べる傾向があります。',
    },
    {
      id: 'just', label: '「〜するだけ」「そのまま使えます」', weight: 14, ex: 'around',
      re: /[るすくぶむつぐう]だけ(で|。|です)|そのまま(使|お使い|ご利用|貼)|すぐに?(使え|お使い)/g,
      test: (n) => ramp(n, 0, 2),
      say: (n) => `手軽さを強調する決まり文句が${n}か所あります。`, why: 'AIが書く宣伝文によく出てきます。',
    },
    {
      id: 'phrases', label: 'AIがよく使う言い回し', weight: 22, ex: 'word',
      test: (n) => ramp(n, 0, 4),
      say: (n) => `調べている${PHRASES.length}種類のうち${n}種類が使われています。`, why: '1つだけなら珍しくありませんが、重なるほどAIらしくなります。',
    },
    {
      id: 'spec', label: '機能と制限を細かく並べる説明', weight: 24, ex: 'word',
      test: (n) => ramp(n, 1, 5),
      say: (n) => `「自動で」「変えられます」「対象外」「約◯」など、調べている${SPEC.length}種類のうち${n}種類が使われています。`, why: '最近のAIに説明文を頼むと、できることとできないことを細かく書き並べる傾向があります。',
    },
    {
      id: 'opener', label: '問いかけから始まる宣伝文', weight: 10, ex: 'around',
      find: (t) => t.match(/^\s*.{0,60}[？?][」』]?\s*(\n|$)/) ?? t.match(/そんな(とき|時|あなた|方|悩み|お悩み|人)/),
      test: (n) => n,
      say: () => '冒頭で読み手に問いかけたり、「そんなときに」と受けたりして、商品を紹介する流れです。', why: 'AIに宣伝文を頼んだときの定番の構成です。',
    },
    {
      id: 'emojiHead', label: '絵文字つきの見出し', weight: 12, ex: 'line',
      re: /^\s*(?:✨|🎯|📌|💡|🚀|📦|🎁|✅|📝|🎨|🌟|🛠|📖|🔧|⚙|📁|🎮|🎵|🌸|🌙|💎|🔥)/gmu,
      test: (n) => ramp(n, 0, 3),
      say: (n) => `絵文字で始まる行が${n}行あります。`, why: 'AIは見出しや箇条書きの先頭に、内容に合わせた絵文字をよく付けます。',
    },
    {
      id: 'dash', label: '「——」での言い換え', weight: 8, ex: 'around',
      re: /[^\s—―─\-](—|―){1,2}[^\s—―─\-]/g,
      test: (n) => ramp(n, 0, 2),
      say: (n) => `${n}か所にあります。`, why: '日本語の商品説明ではあまり使われない、AIの文章に多い記号です。',
    },
    {
      id: 'heads', label: '■見出しで均一に区切った構成', weight: 8, ex: 'line',
      re: /^\s*■/gm,
      test: (n) => ramp(n, 1, 5),
      say: (n) => `■の見出しが${n}個あります。`, why: '人もよく使う形なので、他の特徴と重なったときの補助として見ています。',
    },
    {
      id: 'boiler', label: '定型的な注意書き', weight: 7, ex: 'around',
      re: /デジタル(商品|データ|コンテンツ)の(ため|性質上|特性上)|購入者(ご)?本人|返品・返金|再配布・|自作発言/g,
      test: (n) => ramp(n, 0, 3),
      say: (n) => `よくある注意書きの文言が${n}か所あります。`, why: '人もよく使う文言なので、他の特徴と重なったときの補助として見ています。',
    },
    {
      id: 'flat', label: '長文なのに感情や口語が出てこない', weight: 14,
      test: (n, t, c) => (c.human === 0 ? ramp(c.len, 200, 500) : 0),
      say: (n, len) => `${len.toLocaleString('ja-JP')}文字の中に、「！」「〜と思います」「ちょっと」「♪」「(笑)」のようなくだけた表現が1つもありません。`, why: '人が書いた長い説明文では、どれかが混ざることが多いです。',
    },
    {
      id: 'title', label: '「商品名｜キャッチコピー」型の題名', weight: 5,
      test: (n, t, c) => (/[｜|]/.test(c.title) ? 1 : 0),
      say: () => '商品名を「｜」で区切って、説明を付けています。', why: 'AIに題名を考えさせたときに多い形です。',
    },
  ];
  const RULE = Object.fromEntries(RULES.map((r) => [r.id, r]));

  // 人が書いた文章に出やすい揺れ(点数を下げる)
  const HUMAN = [
    { label: '「！」', weight: 12, test: (t) => ramp(count(t, /[！!]/g), 0, 3) },
    { label: '「〜と思います」「かも」などの話し言葉', weight: 10, test: (t) => ramp(count(t, /と思い(ます|まし)|かも(しれ|。|で|\n)|けれ?ど|ちょっと|なんか|っぽい|かな[ぁ。\n]|たぶん|多分|すみません|m\(_ _\)m/g), 0, 2) },
    { label: '「♪」「☆」「〜！」などの記号', weight: 10, test: (t) => ramp(count(t, /[^\n][♪☆★♡♥]|[〜～~][！!\s。]|ー{2,}/g), 0, 3) },
    { label: '「(笑)」や顔文字', weight: 14, test: (t) => (/[（(]笑[）)]|笑$|[ぁ-ん。]w{1,}(\s|$)|[（(][^（()）\n]{0,6}[ωд∀´`｀＾^･ﾟ▽][^（()）\n]{0,8}[）)]/m.test(t) ? 1 : 0) },
  ];

  // ---- 実例の切り出し ----

  const cut = (str, max) => { const a = [...str.trim()]; return a.length > max ? `${a.slice(0, max).join('')}…` : a.join(''); };

  // 見つかった場所を含む文を、前後を切りつめて返す
  function around(t, at, size) {
    const left = t.slice(Math.max(0, at - 60), at).split(/[\n。！？!?]/).pop();
    const right = t.slice(at + size, at + size + 60).split(/(?<=[。！？!?])|\n/)[0];
    const l = [...left.trimStart()];
    const r = [...(/[\n。！？!?]$/.test(t.slice(at, at + size)) ? '' : right).trimEnd()];
    return `${l.length > 14 ? '…' : ''}${l.slice(-14).join('')}${t.slice(at, at + size).replace(/\n/g, '')}${r.slice(0, 14).join('')}${r.length > 14 ? '…' : ''}`.trim();
  }

  function examples(rule, t, found) {
    if (rule.ex === 'sentence') {
      const most = t.split(/[。\n]/).map((x) => [count(x, /、/g), x]).sort((a, b) => b[0] - a[0])[0];
      return most?.[0] > 1 ? [cut(most[1], 48)] : [];
    }
    const out = [];
    let end = -1;
    for (const m of found) {
      if (out.length >= 2) break;
      if (m.index < end) continue; // 前の実例に含まれている
      let text;
      if (rule.ex === 'line') {
        const from = m.index + m[0].length - m[0].trimStart().length;
        const stop = t.indexOf('\n', from);
        const start = t.lastIndexOf('\n', from - 1) + 1;
        text = cut(t.slice(start, stop < 0 ? undefined : stop), 34);
        end = stop < 0 ? t.length : stop;
      } else {
        text = around(t, m.index, m[0].length);
        end = m.index + m[0].length + 14;
      }
      if (text && !out.includes(text)) out.push(text);
    }
    return out;
  }

  // 規約や更新履歴など、ひな形を貼ることが多い欄。文章の癖を見るときは除く
  const PASTED = /規約|ライセンス|免責|著作|禁止事項|権利|更新|履歴|クレジット|対応アバター|terms|licen[sc]e|change ?log|update|credit/i;
  const HEADING = /^\s*(?:[■◆●▼★◇□▶]|#{1,4} |【[^】\n]{1,24}】\s*$|\+{3}|[─━—\-=]{2,} ?\S)/;

  // 貼り付けの欄と、日本語以外の行を除いた文章
  function ownWords(t) {
    let skip = false;
    return t.split('\n').filter((line) => {
      if (HEADING.test(line)) skip = line.length < 50 && PASTED.test(line);
      if (skip) return false;
      return !line.trim() || (/[ぁ-んァ-ヶ一-龠々]/.test(line) && !/[가-힣]/.test(line));
    }).join('\n');
  }

  // 商品情報の説明文に、「見出しつき本文」([[見出し, 本文], …])をつなげる
  const joinBody = (description, sections = []) =>
    [description ?? '', ...sections.map(([head, body]) => `${head ? `■ ${head.replace(/^\s*■\s*/, '')}\n` : ''}${body}`)].join('\n');

  // 説明文が短い商品は、見出しつき本文に続きを書いていることが多い
  const wantsBody = (description) => count(ownWords(String(description ?? '')), /[ぁ-んァ-ヶ一-龠々]/g) < 500;

  // 説明文だけを見て、AIらしさの点数 net を出す(40でスコア50に当たる)。短すぎる文章は short = true
  // reasons は [ルール, 点数, 見つかった数, 実例, 補足の数]。保存する量を減らすため、文章にするのは表示するとき(explain)
  function analyze(raw, title = '') {
    const whole = String(raw ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/https?:\/\/\S+/g, '')
      .slice(0, 20000);
    const text = ownWords(whole).slice(0, 8000);
    const ja = count(text, /[ぁ-んァ-ヶ一-龠々]/g);
    const ctx = { len: Math.max(1, text.length), human: 0, title };
    const human = [];
    HUMAN.forEach((h, i) => {
      const v = h.weight * h.test(text);
      ctx.human += v;
      if (v > 0) human.push(i);
    });
    if (ja < MIN_JA) return { net: -0.5 * ctx.human, short: true, len: text.length, reasons: [], human };

    let points = 0;
    const reasons = [];
    for (const r of RULES) {
      ctx.all = undefined;
      const words = { phrases: PHRASES, spec: SPEC }[r.id];
      const found = words ? words.map((re) => text.match(re)).filter(Boolean)
        : r.id === 'boiler' ? [...whole.matchAll(r.re)] // 注意書きは規約の欄にあることが多い
        : r.find ? [r.find(text)].filter(Boolean)
        : r.re ? [...text.matchAll(r.re)] : [];
      const v = r.test(found.length, text, ctx) * r.weight;
      if (v <= 0) continue;
      points += v;
      if (v < SHOW_MIN) continue;
      const ex = r.id === 'title' ? [cut(title, 40)] : r.ex === 'word' ? found.slice(0, 6).map((m) => m[0]) : r.ex ? examples(r, r.id === 'boiler' ? whole : text, found) : [];
      reasons.push([r.id, Math.round(v * 10) / 10, found.length, ex, ctx.all]);
    }
    // 短い文章は根拠が少ないので控えめに見る
    const net = (points - ctx.human) * (0.7 + 0.3 * ramp(ja, MIN_JA, 300));
    reasons.sort((a, b) => b[1] - a[1]);
    return { net: Math.round(net * 10) / 10, short: false, len: text.length, reasons, human };
  }

  // ---- 出品頻度 ----

  // 商品IDは出品順の連番なので、IDから出品時期を見積もれる。[商品ID, 日付] の目安(実際の商品で調べた値)
  const ANCHORS = [
    [2207020, '2020-07-10'], [5999810, '2024-08-13'], [8054941, '2026-03-05'], [8654677, '2026-07-26'],
    [8886321, '2026-09-23'], [9163745, '2026-11-19'], [9339874, '2026-12-10'], [9505249, '2026-12-25'], [9564598, '2026-12-30'],
  ].map(([id, d]) => [id, Date.parse(d) / 864e5]);
  const IDS_PER_DAY = 9000; // 表より新しいIDに使う目安

  // latest: これまでに見た一番新しい商品 { id, day }。表が古くなっても見積もりがずれないようにする
  function dayOf(id, latest) {
    const last = ANCHORS[ANCHORS.length - 1];
    const pts = latest && latest.id > last[0] + 50000 && latest.day > last[1] ? [...ANCHORS, [latest.id, latest.day]] : ANCHORS;
    let i = pts.findIndex((p) => p[0] >= id);
    if (i === -1) return pts[pts.length - 1][1] + (id - pts[pts.length - 1][0]) / IDS_PER_DAY;
    i = Math.max(1, i);
    const [a, b] = [pts[i - 1], pts[i]];
    return a[1] + ((id - a[0]) * (b[1] - a[1])) / (b[0] - a[0]);
  }

  // ids: ショップの1ページ目にある商品ID。直近(最大10件)が何日間に出されたかを返す
  function frequency(ids, latest) {
    const top = [...new Set(ids.map(Number))].filter(Number.isFinite).sort((a, b) => b - a).slice(0, 10);
    if (top.length < 5) return null;
    const days = Math.max(0, dayOf(top[0], latest) - dayOf(top[top.length - 1], latest));
    return { count: top.length, days: Math.round(days * 10) / 10 };
  }

  const FREQ_MAX = 44; // デジタル商品
  const FREQ_MAX_GOODS = 12; // 物販は一括登録が普通なので軽く見る
  // 10件に半年以上かけているショップは、量産とは考えにくいので点数を下げる
  const SLOW_MAX = 12;
  const slowPoints = (freq) => (freq ? SLOW_MAX * ramp(Math.log(freq.days * (10 / freq.count)), Math.log(180), Math.log(330)) : 0);
  const DIGITAL = /3Dモデル|ソフトウェア|素材|ゲーム|音楽|音声|イラスト|漫画|小説|書籍|写真|映像|動画/;
  const isDigital = (parentCategory) => DIGITAL.test(parentCategory ?? '');

  function frequencyPoints(freq, digital) {
    if (!freq) return 0;
    // 10件を4日以内で最大、30日以上かかっていれば0
    const pace = 1 - ramp(Math.log(Math.max(freq.days, 0.1) * (10 / freq.count)), Math.log(4), Math.log(30));
    return (digital ? FREQ_MAX : FREQ_MAX_GOODS) * pace * (0.5 + 0.05 * freq.count);
  }

  // ---- 似た商品の並び ----

  // freq.same: そっくりな商品の数 / freq.frame: サムネイルで同じ配置を使い回しているマスの数(どちらも BFThumb.compare で調べる)
  const SAME_MAX = 24;
  const SAME_MAX_GOODS = 6;
  const FRAME_MAX = 18;
  // 10件を2週間以内で最大、2か月以上かかっていれば0。似た商品が4件以下なら数えない
  const samePoints = (freq, digital) =>
    (freq?.same ? (digital ? SAME_MAX : SAME_MAX_GOODS) * ramp(freq.same, 4, 8) * (1 - ramp(Math.log(Math.max(freq.days, 1)), Math.log(14), Math.log(60))) : 0);

  // 同じひな形のサムネイルは普通のショップにもあるので、文章にもAIらしさがあって、出品が続いているときだけ補助として足す
  const FRAME_NET = 20;
  const FRAME_DAYS = 180;
  const framePoints = (freq, digital, net) =>
    (freq?.frame && digital && net >= FRAME_NET && freq.days <= FRAME_DAYS ? FRAME_MAX * ramp(freq.frame, 3, 6) : 0);

  const toScore = (net) => Math.round(100 / (1 + Math.exp(-(net - 40) / 11)));

  // 文章と出品頻度を合わせた最終スコア。どちらの材料もなければ null
  function combine(textResult, freq = null, digital = true) {
    const pace = frequencyPoints(freq, digital);
    const same = samePoints(freq, digital);
    const frame = framePoints(freq, digital, textResult.net);
    const fp = pace + Math.max(same, frame); // 同じことを二重に数えない
    const { short, len, human } = textResult;
    const slow = slowPoints(freq);
    if (short && !fp) return { score: null, reasons: [] };
    const reasons = [...textResult.reasons];
    if (Math.max(same, frame) >= SHOW_MIN) reasons.unshift(same >= frame ? ['same', same, freq.same, [], freq.count] : ['frame', frame, freq.frame, [], freq.count]);
    if (pace >= SHOW_MIN) reasons.unshift(['freq', pace, freq.count, [], freq.days]);
    // 大量出品しているショップでは、くだけた文体による減点を抑える
    const text = fp > 0 ? Math.max(textResult.net, -4) : textResult.net - slow;
    return { score: toScore(text + fp), reasons, short, len, human, slow: slow > 0 ? freq.days : 0 };
  }

  const levelOf = (v) => (v >= 10 ? '大' : v >= 5 ? '中' : '小');
  const spanOf = (days) => (days < 1 ? '1日以内' : `約${Math.round(days)}日`);

  // 点数の理由を、影響の大きい順に短い見出しだけで返す
  const BRIEF_MAX = 4;
  const BRIEF = {
    freq: (n, days) => `直近${n}商品を${spanOf(days)}で出品`,
    same: (n, all) => `直近${all}商品のうち${n}商品がそっくり`,
    frame: () => 'サムネイルの配置がほぼ同じ',
  };
  function brief({ reasons = [], short }) {
    const all = [...reasons].sort((a, b) => b[1] - a[1]);
    return {
      rows: all.slice(0, BRIEF_MAX).map(([id, v, n, , extra]) => ({ title: BRIEF[id]?.(n, extra) ?? RULE[id].label, level: levelOf(v) })),
      more: Math.max(0, all.length - BRIEF_MAX),
      note: short ? '説明文が短いため、文章では判定していません。' : '',
    };
  }

  // 点数の理由を、読める文章にする
  function explain({ reasons = [], short, len = 1, human = [], slow = 0 }) {
    const rows = reasons.map(([id, v, n, ex, extra]) => {
      const level = levelOf(v);
      if (id === 'freq') {
        const span = extra < 1 ? '1日以内' : `約${Math.round(extra)}日の間`;
        const pace = n / Math.max(Math.round(extra), 1);
        return {
          title: '短期間に大量出品', level, examples: [],
          detail: `このショップの直近${n}商品は、${span}に出品されています${extra >= 1 ? `(1日あたり約${pace >= 2 ? Math.round(pace) : Math.round(pace * 10) / 10}商品)` : ''}。日数は商品番号からの見積もりです。`,
        };
      }
      if (id === 'same') {
        return {
          title: 'そっくりな商品が並んでいる', level, examples: [],
          detail: `このショップの直近${extra}商品のうち${n}商品は、サムネイルや題名がよく似ています。同じ商品を対応アバターごとに分けて出しているショップでも、当てはまることがあります。`,
        };
      }
      if (id === 'frame') {
        return {
          title: 'サムネイルのひな形を使い回している', level, examples: [],
          detail: `このショップの直近${extra}商品のサムネイルは、色と配置がほぼ同じ部分が${Math.round((n / 16) * 100)}%あります。普通のショップにもあるので、文章の特徴と重なったときの補助として見ています。`,
        };
      }
      const r = RULE[id];
      return { title: r.label, level, examples: ex, detail: r.say(n, len, extra) + r.why };
    });
    const notes = [];
    if (short) notes.push('説明文が短いので、文章では判定せず、出品の速さだけで点数を付けています。');
    else if (human.length) notes.push(`人が書いた文章に多い${human.map((i) => HUMAN[i].label).join('、')}もあるので、その分は点数を下げています。`);
    if (slow) notes.push(`このショップは直近の商品を約${Math.round(slow / 30)}か月かけて出しているので、その分は点数を下げています。`);
    return { rows, notes };
  }

  // 出品頻度を調べると、しきい値をまたぐ可能性があるか(通信を減らすために使う)
  const frequencyMatters = (textResult, digital, threshold) =>
    toScore(textResult.net) < threshold
      ? toScore(Math.max(textResult.net, -4) + (digital ? FREQ_MAX + SAME_MAX : FREQ_MAX_GOODS + SAME_MAX_GOODS)) >= threshold
      : toScore(textResult.net - SLOW_MAX) < threshold;

  // 似た商品の並びを調べると、しきい値をまたぐ可能性があるか(ショップのサムネイル10枚を読むので、必要なときだけにする)
  function looksMatter(textResult, freq, digital, threshold) {
    if (!freq) return false;
    const now = Math.max(textResult.net, -4) + frequencyPoints(freq, digital);
    const more = Math.max(samePoints({ ...freq, same: 10 }, digital), framePoints({ ...freq, frame: 16 }, digital, textResult.net));
    return toScore(now) < threshold && toScore(now + more) >= threshold;
  }

  return { VERSION, looksMatter, joinBody, wantsBody, analyze, combine, brief, explain, frequency, frequencyMatters, isDigital, dayOf };
})();
