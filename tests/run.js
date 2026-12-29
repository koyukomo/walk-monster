// ウォークモンスター 自動テスト
// 実行: npm test(ふだん用・重いテストなし) / npm run test:full(全部) / npm test -- --only dungeon(グループを指定。カンマで複数)
// グループ: home(ホーム・お世話・一生) / battle(バトル) / dungeon(ダンジョン) / sound(音) / other(その他)
// 結果は「OK/NG と理由」の一覧で表示し、NG があれば終了コード 1 を返す。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) {
  console.error('playwright が見つかりません。先に npm install を実行してください。');
  process.exit(2);
}

const ROOT = path.resolve(__dirname, '..');
const URL = 'file://' + path.join(ROOT, 'index.html');
const OUT = path.join(__dirname, 'output');
const WIDTHS = [{ w: 375, h: 667 }, { w: 390, h: 844 }];
// --full: 重いテスト(ダンジョンの通し・修行バトル15戦)も動かす。--only: グループ(またはテスト名の一部)を指定
const argv = process.argv.slice(2), FULL = argv.includes('--full'), optOnly = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
// 古い4段階の頃の言葉(画面に出ていたら NG)
// 「最終形態」が画面に無いことも、ここで確認する
const OLD_WORDS = ['最終形態', '幼年期', '成長期', '成熟期', '最終進化'];

const results = [];
const add = (name, ok, msg) => {
  results.push({ name, ok, msg });
  console.log(`${ok ? 'OK' : 'NG'}  ${name} … ${msg}`);
};
const screenTexts = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 1. 構文チェック ----------
function syntaxCheck() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-'));
  const errs = [];
  const check = (file, label) => {
    try { execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }); }
    catch (e) { errs.push(label + ': ' + String(e.stderr).split('\n').slice(0, 4).join(' ')); }
  };
  check(path.join(ROOT, 'sprites.js'), 'sprites.js');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
  let m, i = 0;
  while ((m = re.exec(html))) {
    const f = path.join(tmp, `inline-${++i}.js`);
    fs.writeFileSync(f, m[1]);
    check(f, `index.html の script ${i}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  add('構文チェック', !errs.length, errs.length ? errs.join(' / ') : `sprites.js と index.html 内の script ${i}個 すべてOK`);
}

// ---------- ブラウザ準備 ----------
async function newPage(browser, size, opt = {}) {
  const ctx = await browser.newContext({
    viewport: { width: size.w, height: size.h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    reducedMotion: opt.reduce ? 'reduce' : 'no-preference', colorScheme: opt.dark ? 'dark' : 'light', locale: 'ja-JP',
  });
  const errors = [];
  await ctx.addInitScript(({ speed, yoko }) => {
    // 音: オシレーターが鳴らされた回数を数える
    // ダンジョンの選択肢はテストでは自動で選ぶ: イベントはランダム、進むか帰るかは「進む」、ひきかえすの確認は「はい」
    window.DAUTO = (o, kind) => kind == 'path' || kind == 'back' ? o[0].k : o[Math.floor(Math.random() * o.length)].k;
    window.__osc = 0;
    if (window.OscillatorNode) {
      const st = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...a) { window.__osc++; return st.apply(this, a); };
    }
    // バトル・ダンジョンを早回しするため、タイマーを speed 倍速にする
    if (speed > 1) {
      const sT = window.setTimeout, sI = window.setInterval;
      window.setTimeout = (f, ms, ...a) => sT(f, (ms || 0) / speed, ...a);
      window.setInterval = (f, ms, ...a) => sI(f, (ms || 0) / speed, ...a);
    }
    // 水の洞窟の横スクロール(yoko_water.js)は、それを確かめるテスト(opt.yoko)だけで使う。ほかは読めないときと同じ一人称の画面で確かめる
    if (!yoko) Object.defineProperty(window, 'YOKO', { value: Object.freeze({}), writable: false });
  }, { speed: opt.speed || 1, yoko: !!opt.yoko });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(URL);
  await page.waitForFunction(() => typeof S !== 'undefined' && window.SPR);
  // 横スクロールを使わないテストは、最初から全エリアを「読めなかった」扱いにする(読み込み中の暗い画面で測らない)
  if (!opt.yoko) await page.evaluate(() => YKA.forEach(d => YKF[d] = 1));
  // テスト用ヘルパー(ゲームの状態を指定キャラ・指定時刻にする)
  await page.evaluate(() => {
    window.__T = {
      all: () => Object.values(SPR).flat(),
      setup(k, hour, stageDay) {
        const c = __T.all().find(x => x.k == k);
        S = fresh(); S.name = 'テスト'; S.attr = ATR(k); S.chr = k; S.type = 'dra'; S.stage = c.g; setTypeFor(k);
        S.dgSteps = 1e7; // ダンジョン用の歩数(テストでは十分に持たせる。歩数切れのテストでは個別に減らす)
        const now = Date.now(), g = new Date(now);
        let skip = ((hour * 60 + 1) - (g.getHours() * 60 + g.getMinutes())) / 1440;
        if (skip < 0) skip += 1;
        const day = stageDay != null ? stageDay : TH[c.g] + 0.5;
        S.skip = skip; S.born = now + skip * 864e5 - day * 864e5;
        care(dNow()); Object.assign(S.cr, { hu: 4, hz: null, po: 0, p0: null });
        tab = null; CB = 0; document.getElementById('ov').hidden = true;
        document.querySelectorAll('.cine').forEach(e => e.remove());
        save(); render();
      },
    };
  });
  return { ctx, page, errors };
}

// たまごを選んで「そだてる」→ 名前をつけて決定
async function pickEgg(page, attr, name = 'テスト') {
  await page.click(`.egc[data-a="${attr}"]`); await page.click('#egok');
  await page.fill('#nmi', name); await page.click('#nmok');
}

// 画像の読み込み・左右のはみ出しを調べる(アニメーションの途中も数か所見る)
const measureFn = async sel => {
  const img = document.querySelector(sel);
  if (!img) return { err: '画像の要素がない' };
  // ポーズの切り替え(poseTick)で src が変わると decode が中断されるので、数回やり直す
  for (let i = 0; ; i++) { try { await img.decode(); break; } catch (e) { if (i >= 5) return { err: '画像が読み込めない' }; } }
  if (!img.complete || !img.naturalWidth) return { err: '画像が読み込めない' };
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const VW = document.documentElement.clientWidth;
  const anims = document.getAnimations().filter(a => a.effect && a.effect.target &&
    (a.effect.target.contains(img) || a.effect.target === img));
  const samples = anims.length ? [0, .15, .3, .45, .6, .75, .9] : [0];
  let minL = 1e9, maxR = -1e9;
  for (const f of samples) {
    for (const a of anims) {
      const d = a.effect.getComputedTiming().duration;
      if (isFinite(d) && d > 0) { a.pause(); a.currentTime = d * f; }
    }
    const r = img.getBoundingClientRect();
    minL = Math.min(minL, r.left); maxR = Math.max(maxR, r.right);
  }
  anims.forEach(a => a.play());
  const r = img.getBoundingClientRect();
  return { VW, minL, maxR, w: r.width, h: r.height, scrollW: document.documentElement.scrollWidth };
};

// ---------- 2. 読み込み時のコンソールエラー・音 ----------
async function loadAndSound(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0]);
  await sleep(1500);
  add('読み込み時のコンソールエラー', !errors.length, errors.length ? errors.slice(0, 3).join(' / ') : 'エラーなし');
  screenTexts.push(['たまご選び', await page.evaluate(() => document.body.innerText)]);
  // 音: タップで音が始まり、効果音で音が鳴らされるか
  await page.mouse.click(5, 300);
  await sleep(800);
  const s = await page.evaluate(async () => {
    const a = window.__osc; AU.sfx('coin'); AU.jingle('win');
    await new Promise(r => setTimeout(r, 300));
    const c0 = window.__osc; AU.sfx('chrn'); const ch = window.__osc - c0;
    return { bgm: a, after: window.__osc, ch };
  });
  add('音(動作確認のみ・聞こえ方は未確認)', s.bgm > 0 && s.after > s.bgm && s.ch >= 4,
    s.bgm > 0 && s.after > s.bgm ? `BGMと効果音の発音を確認(${s.after}音・チャリン${s.ch}音)。聞こえ方は自動テストでは確認できません` : `音が鳴らされていない(BGM ${s.bgm}, 効果音後 ${s.after})`);
  await ctx.close();
}

// ---------- 3. 全105体(昼)・寝姿98体(夜) ----------
async function charaCheck(browser, size) {
  const { ctx, page, errors } = await newPage(browser, size, { reduce: false });
  const list = await page.evaluate(() => __T.all().map(c => ({ k: c.k, n: c.n, g: c.g, z: !!c.z })));
  const bad = [], badBt = [], badZ = [], scroll = [];
  let nZ = 0;
  for (const c of list) {
    await page.evaluate(([k]) => __T.setup(k, 12), [c.k]);
    const r = await page.evaluate(measureFn, '.stage .petw img.pm');
    if (r.err) bad.push(`${c.n}(${r.err})`);
    else if (r.minL < -0.5 || r.maxR > r.VW + 0.5) bad.push(`${c.n}(左${r.minL.toFixed(0)} 右${r.maxR.toFixed(0)} / 画面${r.VW})`);
    if (!r.err && r.scrollW > r.VW) scroll.push(c.n);
    // バトル画面の自分のキャラ
    const rb = await page.evaluate(async () => {
      document.getElementById('psp').innerHTML = pet(S.stage); view('ob');
      return null;
    }).then(() => page.evaluate(measureFn, '#psp img.pm'));
    if (rb.err) badBt.push(`${c.n}(${rb.err})`);
    else if (rb.minL < -0.5 || rb.maxR > rb.VW + 0.5) badBt.push(`${c.n}(左${rb.minL.toFixed(0)} 右${rb.maxR.toFixed(0)})`);
    await page.evaluate(() => { document.getElementById('ov').hidden = true; });
    // 夜の寝姿
    if (c.z) {
      nZ++;
      await page.evaluate(([k]) => __T.setup(k, 23), [c.k]);
      const rz = await page.evaluate(measureFn, '.stage .petw.sleep img.pm.zs');
      if (rz.err) badZ.push(`${c.n}(${rz.err})`);
      else if (rz.minL < -0.5 || rz.maxR > rz.VW + 0.5) badZ.push(`${c.n}(左${rz.minL.toFixed(0)} 右${rz.maxR.toFixed(0)})`);
      if (rz.err && badZ.length <= 3) await page.screenshot({ path: path.join(OUT, `sleep-${size.w}-${c.k}.png`) });
    }
    if ((r.err || bad.length) && bad.length <= 3 && bad[bad.length - 1] && bad[bad.length - 1].startsWith(c.n))
      await page.screenshot({ path: path.join(OUT, `home-${size.w}-${c.k}.png`) });
  }
  const W = `[${size.w}px]`;
  add(`${W} 全${list.length}体 ホーム表示`, list.length === 105 && !bad.length,
    list.length !== 105 ? `キャラ数が${list.length}体(105体のはず)` : bad.length ? `${bad.length}体NG: ${bad.slice(0, 6).join('、')}` : '画像読み込み・左右はみ出しなし');
  add(`${W} 全${list.length}体 バトル画面表示`, !badBt.length, badBt.length ? `${badBt.length}体NG: ${badBt.slice(0, 6).join('、')}` : '画像読み込み・左右はみ出しなし');
  add(`${W} 夜の寝姿${nZ}体`, nZ === 98 && !badZ.length,
    nZ !== 98 ? `寝姿が${nZ}体(98体のはず)` : badZ.length ? `${badZ.length}体NG: ${badZ.slice(0, 6).join('、')}` : '全員 寝姿で表示・はみ出しなし');
  add(`${W} 横スクロールが出ない`, !scroll.length, scroll.length ? `横にはみ出す: ${scroll.slice(0, 6).join('、')}` : 'なし');
  // 各タブの画面(言葉チェック・はみ出し用)
  await page.evaluate(() => __T.setup('fire5', 12));
  const tabBad = [];
  for (const t of [null, 'st', 'tr', 'ts']) {
    const o = await page.evaluate(async t => {
      tab = t; render(); await new Promise(r => setTimeout(r, 400));
      const VW = document.documentElement.clientWidth;
      return { txt: document.body.innerText, sw: document.documentElement.scrollWidth, VW };
    }, t);
    screenTexts.push([`タブ ${t || 'ホーム'} ${size.w}px`, o.txt]);
    if (o.sw > o.VW) tabBad.push(`${t || 'ホーム'}(幅${o.sw})`);
  }
  add(`${W} 各タブの横はみ出し`, !tabBad.length, tabBad.length ? tabBad.join('、') : 'ホーム/ステータス/おでかけ/設定 すべてOK');
  // 下のタブ: ステータスのアイコンは今の子のドット絵。5つのアイコンの高さがそろう
  const FT = await page.evaluate(() => { tab = null; render(); const im = document.querySelector('.foot [data-t="st"] img.fti'), sp = [...document.querySelectorAll('.foot button span')].map(e => Math.round(e.getBoundingClientRect().top)); return { ok: !!im && im.getAttribute('src') == chr().u && Math.abs(im.getBoundingClientRect().height - 30) < 2, n: sp.length, same: new Set(sp).size == 1 }; });
  add(`${W} ステータスのタブに今の子の絵`, FT.ok && FT.n == 5 && FT.same, `絵${FT.ok ? 'あり' : 'なし'}・タブ${FT.n}個・アイコンの高さ${FT.same ? 'そろう' : 'ずれる'}`);
  add(`${W} キャラ表示中のコンソールエラー`, !errors.length, errors.length ? errors.slice(0, 3).join(' / ') : 'エラーなし');
  await ctx.close();
}

// 進化の選択画面が出ていたら1つ目を選ぶ
const handleChoice = page => page.evaluate(async () => {
  const o = document.querySelector('.cine.cho');
  if (!o) return false;
  o.querySelector('.chc').click(); o.querySelector('.chok').click();
  await new Promise(r => setTimeout(r, 700));
  return true;
});

// ---------- 4. 一生を通しで(たまご選び→孵化→進化→寿命→選び直し) ----------
async function lifeCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  async function oneLife(attr, strong) {
    if (await page.isVisible('#ohs')) await page.click('#hsl .hsc.no');
    const shown = await page.isVisible('#eg');
    if (!shown) return { err: 'たまご選びが表示されない' };
    await pickEgg(page, attr);
    const gen = await page.evaluate(() => S.gen || 1);
    const stages = [], names = [], nts = [];
    let endAge = null, ended = false;
    for (let i = 0; i < 40; i++) {
      await page.evaluate(() => advance(24));
      await sleep(80);
      while (await handleChoice(page)) {}
      // 育成ミスの「がっかり」の動き中は画面の描き直しが止まるので、終わるまで待つ
      await page.waitForFunction(() => !CB, null, { timeout: 10000 }).catch(() => {});
      const st = await page.evaluate(() => ({ nt: (document.querySelector('.info .chip') || {}).textContent, stage: S.stage, end: S.end, chr: S.chr, gen: S.gen || 1, d: dNow(), eg: (!document.getElementById('eg').hidden || !document.getElementById('ohs').hidden) && !document.getElementById('ov').hidden, n: (chr() || {}).n }));
      screenTexts.push([`一生 ${attr} ${i + 1}日目`, await page.evaluate(() => document.body.innerText)]);
      if (st.gen !== gen) { ended = true; endAge = i + 1; if (!st.eg) return { err: '寿命後にたまご選びが出ない', stages, names }; break; }
      if (!stages.includes(st.stage)) { stages.push(st.stage); names.push(st.n); }
      if (st.stage >= 1) nts.push({ stage: st.stage, nt: st.nt });
      if (strong && st.stage === 4) await page.evaluate(() => { for (let j = 0; j < 5; j++) ['atk', 'def', 'spd', 'matk', 'mdef'].forEach(testStat); });
    }
    return { stages, names, ended, endAge, nts };
  }
  const a = await oneLife('fire', true);
  const okA = !a.err && a.ended && [1, 2, 3, 4, 5].every(s => a.stages.includes(s)) && a.endAge >= 20 && a.endAge <= 24;
  add('一生(究極体まで育てる)', okA, a.err ? a.err : `段階 ${a.stages.join('→')}(${a.names.join('→')})、${a.ended ? a.endAge + '日目に寿命→たまご選び直し' : '40日たっても寿命が来ない'}`);
  // 進化までの欄: 究極体は「究極体」、それ以外は「進化まで あと○」
  if (!a.err) {
    const ult = a.nts.filter(x => x.stage === 5), mid = a.nts.filter(x => x.stage < 5);
    const badU = ult.filter(x => x.nt !== '究極体'), badM = mid.filter(x => !/^進化まで あと\d+(日|時間)$/.test(x.nt || ''));
    add('進化までの欄の表示', ult.length > 0 && !badU.length && !badM.length,
      !ult.length ? '究極体まで進まず確認できない' : badU.length ? `究極体で「${badU[0].nt}」と表示` : badM.length ? `段階${badM[0].stage}で「${badM[0].nt}」と表示` : `究極体は「究極体」、それ以外は「進化まで あと○」(${a.nts.length}日分を確認)`);
  }
  const b = await oneLife('water', false);
  const okB = !b.err && b.ended && b.endAge >= 15 && b.endAge <= 16;
  add('一生(究極体の条件不足)', okB, b.err ? b.err : `段階 ${b.stages.join('→')}、${b.ended ? b.endAge + '日目に終了→たまご選び直し' : '終わらない'}`);
  const again = await page.isVisible('#eg') || await page.isVisible('#ohs');
  add('寿命後のたまご選び直し', again, again ? '2回とも たまご選び画面に戻った' : 'たまご選び画面が出ていない');
  // 寿命: スタミナの最大値は10に戻り、招待状は持ち越す
  const SM = await page.evaluate(() => {
    const k = SPR.fire.find(c => c.g == 3).k; __T.setup(k, 12); S.stamMax = 11; S.stam = 11; S.items = { inv: 2 }; render();
    const h0 = (document.querySelector('.sbar span') || {}).textContent; newEgg(); const r = { h0, mx: S.stamMax, stam: S.stam, inv: S.items && S.items.inv };
    __T.setup(k, 12); render(); r.h1 = (document.querySelector('.sbar span') || {}).textContent; return r;
  });
  add('寿命で最大スタミナが10に戻る(招待状は持ち越す)', /\/11$/.test(SM.h0) && SM.mx == 10 && SM.stam <= 10 && SM.inv == 2 && /\/10$/.test(SM.h1),
    `前「${SM.h0}」→ 新しいたまご 最大${SM.mx}・今${SM.stam}・招待状${SM.inv}枚・表示「${SM.h1}」`);
  // ホームの「持ち物」: 薬草を使うと、ダンジョンの続き(S.dg)のHPが回復して1個減る
  const HI = await page.evaluate(async () => {
    const k = SPR.fire.find(c => c.g == 3).k; __T.setup(k, 12); S.items = { herb: 2, catk: 1 }; S.dg = { fl: 3, pg: 20, hp: 3, mp: 4, evs: [], inc: {}, pend: {} }; tab = 'tr'; render();
    const q = s => document.querySelector(s), r = {}; q('.omap .mbag').click(); await new Promise(f => setTimeout(f, 100));
    r.open = !q('#dit').hidden; r.head = q('#dit p').textContent; q('#dit .itr[data-k="herb"]').click(); await new Promise(f => setTimeout(f, 50));
    r.hp = S.dg.hp; r.n = S.items.herb; r.want = 3 + Math.max(1, Math.round(S.st.hp * .1));
    q('#dit .itt [data-t="ch"]').click(); r.chip = q('#dit .itr[data-k="catk"]').disabled; q('#itc').click(); r.closed = q('#dit').hidden; S.dg = null; tab = null; render(); return r;
  });
  add('ホームで薬草を使うと、続きのHPが回復して1個減る', HI.open && /ダンジョンのHP 3\//.test(HI.head) && HI.hp == HI.want && HI.n == 1 && HI.chip && HI.closed,
    `表示「${HI.head}」、HP 3→${HI.hp}(期待${HI.want})・薬草 2→${HI.n}、チップ${HI.chip ? 'グレー' : '押せる'}、閉じる${HI.closed ? 'OK' : 'NG'}`);
  add('一生テスト中のコンソールエラー', !errors.length, errors.length ? errors.slice(0, 3).join(' / ') : 'エラーなし');
  await ctx.close();
}

// ---------- 5. ごはん・そうじ・放置 ----------
async function careCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 2).k);
  await page.evaluate(k => { __T.setup(k, 9); advance(6); }, k);
  const waitCB = () => page.waitForFunction(() => !CB, null, { timeout: 15000 });
  // ごはん
  const hu0 = await page.evaluate(() => S.cr.hu);
  await page.evaluate(() => feed());
  await waitCB();
  const hu1 = await page.evaluate(() => S.cr.hu);
  add('ごはん', hu0 < 4 && hu1 === hu0 + 1, `おなか ${hu0}→${hu1}`);
  // そうじ
  await page.evaluate(() => { S.cr.po = Math.max(1, S.cr.po); S.cr.p0 = S.cr.p0 ?? S.cr.pt; save(); render(); });
  const po0 = await page.evaluate(() => S.cr.po);
  const pooShown = await page.evaluate(() => document.querySelectorAll('.stage .poo').length);
  await page.evaluate(() => clean());
  await waitCB();
  const po1 = await page.evaluate(() => S.cr.po);
  add('そうじ', po0 > 0 && po1 === 0 && pooShown > 0, `うんち ${po0}→${po1}(画面に${pooShown}個表示されていた)`);
  // 放置
  const m0 = await page.evaluate(() => S.cr.mis);
  for (let i = 0; i < 4; i++) { await page.evaluate(() => advance(12)); await sleep(50); while (await handleChoice(page)) {} }
  const m1 = await page.evaluate(() => S.cr.mis);
  add('放置で育成ミスが増える', m1 > m0, `2日放置で 育成ミス ${m0}→${m1}`);
  add('お世話テスト中のコンソールエラー', !errors.length, errors.length ? errors.slice(0, 3).join(' / ') : 'エラーなし');
  await ctx.close();
}

// ---------- 5c. テストタブの「キャラ表示」で段階・年齢も合う ----------
async function chrPickCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  await pickEgg(page, 'fire');
  await page.evaluate(() => advance(24 * 13)); await sleep(200);
  while (await handleChoice(page)) {}
  const ng = [];
  const now = () => page.waitForFunction(() => !CB, null, { timeout: 10000 }).catch(() => {}).then(() => page.evaluate(() => {
    tick(); return { g: S.stage, st: ST[S.stage], age: Math.floor(dNow()), n: chr().n, nt: (document.querySelector('.info .chip') || {}).textContent, mis: S.cr ? S.cr.mis : 0 };
  }));
  const pick = async k => { await page.evaluate(() => { tab = 'ts'; render(); }); await page.selectOption('.csel', k); await page.evaluate(() => { tab = null; render(); }); return now(); };
  const b0 = await now();
  // 完全体・13才 → 究極体を選ぶ / 成熟体を選ぶ / 同じ段階の範囲内なら年齢そのまま
  const cases = await page.evaluate(() => ({ u: SPR.fire.find(c => c.g == 5), m: SPR.fire.find(c => c.g == 3), m2: SPR.fire.filter(c => c.g == 3)[1] }));
  const a = await pick(cases.u.k);
  if (a.g !== 5 || a.age !== 15 || a.nt !== '究極体' || a.n !== cases.u.n) ng.push(`究極体を選んで ${a.st}・${a.age}才・「${a.nt}」`);
  if (a.mis !== b0.mis) ng.push(`年齢を動かしたら育成ミスが ${b0.mis}→${a.mis}`);
  const b = await pick(cases.m.k);
  if (b.g !== 3 || b.age !== 6 || !/^進化まで あと/.test(b.nt || '')) ng.push(`成熟体を選んで ${b.st}・${b.age}才・「${b.nt}」`);
  await page.evaluate(() => advance(24)); 
  const c = await pick(cases.m2.k);
  if (c.g !== 3 || c.age !== 7 || c.n !== cases.m2.n) ng.push(`同じ段階のキャラを選んで ${c.st}・${c.age}才(7才のままのはず)`);
  add('テストタブのキャラ表示で段階・年齢が合う', !ng.length, ng.length ? ng.join('、') :
    `完全体${b0.age}才→${cases.u.n}で究極体15才「究極体」/${cases.m.n}で成熟体6才/同じ段階なら年齢そのまま、育成ミスも増えない`);
  if (errors.length) add('キャラ表示テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 5e. 寿命をむかえた子の記録(歴代の子) ----------
async function histCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const ng = [];
  // 1人目: 火の究極体・育成ミス2回・1500歩 / 2人目: 水の成熟体
  const pick = await page.evaluate(() => ({ u: SPR.fire.find(c => c.g == 5), m: SPR.water.find(c => c.g == 3) }));
  const exp = [];
  for (const [c, mis, steps] of [[pick.u, 2, 1500], [pick.m, 0, 300]]) {
    const want = await page.evaluate(([k, mis, steps]) => {
      const h = S.hist, g = S.gen; __T.setup(k, 12); S.hist = h; S.gen = g; S.cr.mis = mis; addSteps(steps); S.st.atk = 123; checkLearn(); save();
      return { gen: S.gen || 1, attr: S.attr, key: S.chr, name: petName(), stage: S.stage, type: S.type, st: Object.assign({}, S.st), sk: (S.kn || []).slice(), age: Math.floor(dNow()), mis: S.cr.mis, steps: S.steps, ult: S.stage >= 5 ? 1 : 0 };
    }, [c.k, mis, steps]);
    exp.push(want);
    await page.evaluate(() => { tab = 'ts'; render(); });
    await page.click('button:has-text("今の子を寿命にする")');
    await page.waitForFunction(g => (S.gen || 1) === g + 1 && !document.getElementById('ohs').hidden, want.gen, { timeout: 10000 });
    await page.click('#hsl .hsc.no');
    await pickEgg(page, 'fire');
  }
  const same = (h, w, i) => {
    const keys = ['gen', 'attr', 'key', 'name', 'stage', 'type', 'age', 'mis', 'steps', 'ult'];
    keys.forEach(k => { if (h[k] !== w[k]) ng.push(`${i + 1}件目の${k}が ${h[k]}(正しくは ${w[k]})`); });
    if (JSON.stringify(h.st) !== JSON.stringify(w.st)) ng.push(`${i + 1}件目の能力が違う`);
    if (JSON.stringify(h.sk.map(x => x.id)) !== JSON.stringify(w.sk) || h.sk.some(x => !x.n)) ng.push(`${i + 1}件目の技が違う`);
  };
  const h1 = await page.evaluate(() => S.hist);
  if (h1.length !== 2) ng.push(`記録が ${h1.length}件`); else h1.forEach((h, i) => same(h, exp[i], i));
  add('寿命を2回むかえると記録が2件・内容が正しい', !ng.length, ng.length ? ng.join('、') :
    `${h1.map(h => `${h.gen}代目 ${h.name}(${["たまご","幼体","成長体","成熟体","完全体","究極体"][h.stage]}・${h.age}才・ミス${h.mis}・${h.steps}歩・技${h.sk.length}つ)`).join(' / ')}`);
  // 再読み込みしても残る・一覧に出る
  await page.reload(); await sleep(300);
  const r = await page.evaluate(() => { tab = 'ts'; render(); return { n: S.hist.length, same: JSON.stringify(S.hist), li: document.querySelectorAll('.hist li').length }; });
  add('再読み込みしても記録が残る', r.n === 2 && r.same === JSON.stringify(h1) && r.li === 2, `記録 ${r.n}件、テストメニューの一覧 ${r.li}行`);
  // 古いセーブ(記録なし)でも壊れない / 「最初から」で消える
  const o = await page.evaluate(() => { const x = JSON.parse(localStorage.getItem('walkmon-v1')); delete x.hist; localStorage.setItem('walkmon-v1', JSON.stringify(x)); return Array.isArray(load().hist) && load().hist.length === 0; });
  await page.evaluate(() => { reset(); reset(); });
  const z = await page.evaluate(() => S.hist.length);
  add('古いセーブ・「最初から」で記録', o && z === 0, `記録なしのセーブ→${o ? '空の一覧' : 'NG'}、最初から→${z}件`);
  if (errors.length) add('記録テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 5d. 端末のダークモードでも、昼は明るい空 ----------
async function darkCheck(browser) {
  const look = async (dark, hour) => {
    const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { dark });
    await page.evaluate(h => __T.setup('fire5', h), hour);
    const r = await page.evaluate(() => {
      const st = document.querySelector('.stage'), cs = getComputedStyle(document.documentElement);
      return { night: st.classList.contains('night'), bg: getComputedStyle(st).backgroundImage, dark: matchMedia('(prefers-color-scheme: dark)').matches,
        vars: ['--sky1', '--sky2', '--c1', '--c2', '--gr', '--ink', '--card'].map(v => cs.getPropertyValue(v).trim()).join(' ') };
    });
    await ctx.close();
    return Object.assign(r, { errors });
  };
  const ld = await look(false, 12), dd = await look(true, 12), ln = await look(false, 23), dn = await look(true, 23);
  const ng = [];
  if (!dd.dark) ng.push('ダークモードの設定がテストで効いていない');
  if (dd.night || ld.night) ng.push('昼なのに夜の見た目');
  if (dd.bg !== ld.bg) ng.push('ダークモードだと昼の空の色が変わる');
  if (dd.vars !== ld.vars) ng.push(`ダークモードだと色の設定が変わる(${dd.vars})`);
  if (!dn.night || !ln.night) ng.push('夜(23時)に夜の見た目にならない');
  if (dn.bg !== ln.bg) ng.push('ダークモードだと夜の空の色が変わる');
  const errs = [...ld.errors, ...dd.errors, ...ln.errors, ...dn.errors];
  if (errs.length) ng.push('コンソールエラー: ' + errs[0]);
  add('ダークモード(prefers-color-scheme: dark)でも、昼は明るい空', !ng.length,
    ng.length ? ng.join('、') : '昼も夜も、ダークモードとライトモードで空・色が同じ(昼と夜はゲーム内の時刻で切り替え)');
}

// ---------- 5e. 空は時刻だけで決まり、寝るかどうかは段階ごとの時間 ----------
async function skyCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0]);
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);  // 成熟体
  const at = h => page.evaluate(([k, h]) => {
    __T.setup(k, h);
    const st = document.querySelector('.stage'), w = document.querySelector('.stage .petw');
    return { sky: st.classList.contains('night') ? '夜空' : st.classList.contains('eve') ? '夕方' : '昼', star: (st.querySelector('.hbg') || {}).dataset?.t === 'night' && st.querySelector('.hbg').height > 0,
      sleep: w.classList.contains('sleep'), zs: !!w.querySelector('img.zs'), zzz: !!st.querySelector('.zzz') };
  }, [k, h]);
  const ng = [], R = {};
  for (const h of [12, 16, 17, 18, 19, 21, 22, 23, 2, 5, 6]) R[h] = await at(h);
  for (const h of [12, 16, 6]) if (R[h].sky !== '昼') ng.push(`${h}時が${R[h].sky}`);
  for (const h of [17, 18]) if (R[h].sky !== '夕方' || R[h].star) ng.push(`${h}時が夕方の空でない(${R[h].sky})`);
  for (const h of [19, 21, 22, 23, 2, 5]) if (R[h].sky !== '夜空' || !R[h].star) ng.push(`${h}時が夜空でない(${R[h].sky})`);
  for (const h of [19, 21]) if (R[h].sleep || R[h].zs) ng.push(`${h}時に成熟体が寝ている`);
  for (const h of [22, 23, 2, 5]) if (!R[h].sleep || !R[h].zs || !R[h].zzz) ng.push(`${h}時に成熟体が寝ていない`);
  if (errors.length) ng.push('コンソールエラー: ' + errors[0]);
  add('19時は夜空で成熟体は起きている', ![19, 21].some(h => ng.some(x => x.startsWith(h + '時'))), `19時: ${R[19].sky}・${R[19].sleep ? '寝ている' : '起きている'}`);
  add('22時以降は夜空で寝ている', ![22, 23, 2, 5].some(h => ng.some(x => x.startsWith(h + '時'))), [22, 23, 2, 5].map(h => `${h}時: ${R[h].sky}・${R[h].sleep ? '寝姿' : '起きている'}`).join('、'));
  add('17時台は夕方の空', ![17, 18].some(h => ng.some(x => x.startsWith(h + '時'))), `17時: ${R[17].sky}、18時: ${R[18].sky}`);
  add('空の切り替え(昼6〜17時・夕方17〜19時・夜19〜6時)', !ng.length, ng.length ? ng.join('、') : '6・12・16時は昼、17・18時は夕方、19〜5時は夜空');
  await ctx.close();
}

// ---------- 5b. ホームのメッセージ(約2秒でフェードアウト) ----------
async function msgCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0]);
  const st = () => page.evaluate(() => { const c = document.querySelector('.info .chip.lg'); return c ? { t: c.textContent, o: +getComputedStyle(c).opacity } : null; });
  const ng = [];
  await pickEgg(page, 'fire'); await sleep(300);
  let r = await st(); if (!r || !r.t.includes('とどいた') || r.o < 0.9) ng.push('たまごが届いたメッセージが出ない');
  await sleep(1500); r = await st(); if (!r || r.o < 0.9) ng.push('約2秒より前に消えた');
  await sleep(1500); r = await st(); if (r && r.o > 0.05) ng.push(`3秒後も消えていない(濃さ${r.o.toFixed(2)})`);
  await page.evaluate(() => { say('テスト1'); render(); }); await sleep(2200);
  await page.evaluate(() => { say('テスト2'); render(); }); await sleep(1000);
  r = await st(); if (!r || r.t !== 'テスト2' || r.o < 0.9) ng.push('消えている途中の新しいメッセージで数え直さない');
  await page.evaluate(() => render()); r = await st(); if (!r || r.o < 0.9) ng.push('画面の描き直しで表示が変わる');
  await page.reload(); await page.waitForFunction(() => typeof S !== 'undefined'); await sleep(500);
  r = await st(); if (r && r.o > 0.05) ng.push(`再読み込みで古いメッセージ「${r.t}」が出る`);
  add('ホームのメッセージのフェード', !ng.length, ng.length ? ng.join('、') : '表示→約2秒で消える・途中で来た新しいメッセージで数え直し・再読み込みで出ない');
  if (errors.length) add('メッセージテスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 5f. たまごを選んだあとの名前 ----------
async function nameCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  await page.click('.egc[data-a="water"]'); await page.click('#egok');
  const dis = async v => { await page.fill('#nmi', v); return page.isDisabled('#nmok'); };
  const shown = await page.isVisible('#nmi'), e0 = await page.isDisabled('#nmok'), e1 = await dis('   '), e2 = await dis(' ポチ ');
  await page.fill('#nmi', '   '); await page.click('#nmok', { force: true });
  const still = await page.isVisible('#nmi');
  add('名前が空だと決定できない', shown && e0 && e1 && !e2 && still,
    !shown ? '名前の画面が出ない' : `空:${e0 ? 'グレー' : '押せる'}・空白だけ:${e1 ? 'グレー' : '押せる'}・「ポチ」:${e2 ? 'グレー' : '押せる'}・空白で押しても${still ? '閉じない' : '閉じた'}`);
  await page.fill('#nmi', ' ポチ '); await page.click('#nmok'); await sleep(200);
  const a = await page.evaluate(() => ({ n: S.name, hud: (document.querySelector('.hl b') || {}).textContent || '', ov: document.getElementById('ov').hidden }));
  await page.reload(); await page.waitForFunction(() => typeof S !== 'undefined' && window.SPR); await sleep(300);
  const b = await page.evaluate(() => ({ hud: (document.querySelector('.hl b') || {}).textContent || '', nm: !document.getElementById('onm').hidden && !document.getElementById('ov').hidden }));
  add('付けた名前がホームに出る', a.n === 'ポチ' && a.ov && a.hud.startsWith('ポチ') && b.hud.startsWith('ポチ') && !b.nm,
    `保存「${a.n}」・ホーム「${a.hud}」・再読み込み後「${b.hud}」${b.nm ? '・名前の画面がまた出た' : ''}`);
  if (errors.length) add('名前テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 5g. 寿命で残る心 ----------
async function heartCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const K = ['hp', 'mp', 'atk', 'def', 'spd', 'matk', 'mdef'];
  // 1代目(心なし)が寿命 → 心の力 = 能力×HRT.r(四捨五入)、心を選ぶ画面が出る
  const a = await page.evaluate(() => {
    const k = SPR.fire.find(c => c.g == 5).k; __T.setup(k, 12); S.name = 'ぽんた';
    Object.assign(S.st, { hp: 300, mp: 120, atk: 90, def: 61, spd: 49, matk: 70, mdef: 30 }); const st = Object.assign({}, S.st);
    newEgg(); const h = S.hearts[S.hearts.length - 1];
    return { r: HRT.r, st, h, n: S.hearts.length, scr: !document.getElementById('ohs').hidden, cards: document.querySelectorAll('#hsl .hsc:not(.no)').length };
  });
  const bad = K.filter(k => a.h.pw[k] !== Math.round(a.st[k] * a.r));
  add(`寿命で心ができ、力が能力の${Math.round(a.r * 100)}%`, a.n === 1 && a.h.name === 'ぽんた' && a.h.gen === 1 && !bad.length && a.scr && a.cards === 1,
    `「${a.h.name}の心」${a.h.gen}代目 力 ${K.map(k => k + '+' + a.h.pw[k]).join(' ')}${bad.length ? '(ずれ: ' + bad.join(',') + ')' : ''}・選ぶ画面${a.scr ? 'あり' : 'なし'}(心${a.cards}つ)`);
  // 心を引き継いで、水のたまご → 修行バトル・ダンジョンの能力に足され、S.st は変わらない
  await page.click('#hsl .hsc:not(.no)'); await pickEgg(page, 'water');
  const b = await page.evaluate(() => {
    const pw = S.heart && S.heart.pw, k = SPR.water.find(c => c.g == 3).k; __T.setup(k, 12); S.heart = { name: 'ぽんた', pw };
    const st = Object.assign({}, S.st); bfight(mkEnemy(EN[0], 1, 0), S.st.hp, null, false);
    const bt = Object.assign({}, BT.st), dg = dgSt(); document.getElementById('ov').hidden = true;
    tab = 'st'; render(); const tx = (document.querySelector('.hrt') || {}).textContent || '';
    return { pw, st, bt, dg, st2: Object.assign({}, S.st), tx };
  });
  const ng = [];
  if (!b.pw) ng.push('心を引き継いでいない');
  else K.forEach(k => {
    if (b.bt[k] !== b.st[k] + b.pw[k]) ng.push(`修行バトルの${k} ${b.bt[k]}(正しくは ${b.st[k] + b.pw[k]})`);
    if (b.dg[k] < b.st[k] + b.pw[k]) ng.push(`ダンジョンの${k}に足されていない`);
  });
  if (JSON.stringify(b.st) !== JSON.stringify(b.st2)) ng.push('S.st が変わった');
  if (!b.tx.includes('ぽんたの心')) ng.push('ステータス画面に心が出ない');
  add('引き継いだ心の力がバトルの能力に足され、S.st は変わらない', !ng.length, ng.length ? ng.join('、') : `攻撃 ${b.st.atk}→バトル ${b.bt.atk}・ダンジョン ${b.dg.atk}、ステータス画面「${b.tx.slice(0, 30)}」`);
  if (errors.length) add('心テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 5h. 必殺技を強くするボタン(SPは必殺技のレベルだけ。長押しで連続) ----------
async function spHoldCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  // SP35でレベル2になる(34ではグレー)・能力は変わらない(わざのタブの必殺技の1行:強化→はい)
  const L = await page.evaluate(() => { __T.setup(SPR.fire.find(c => c.g == 3).k, 12); S.spLv = 1; S.pts = 34; tab = 'st'; STT = 'waza'; render(); const st = JSON.stringify(S.st), b = () => document.querySelector('#sprow .spup');
    const r = { gray: b().disabled }; S.pts = 35; render(); r.on = !b().disabled; b().click(); r.q = (document.getElementById('spq') || {}).textContent || ''; document.getElementById('spyes').click(); r.lv = S.spLv; r.pts = S.pts; r.st = JSON.stringify(S.st) == st; r.tx = document.getElementById('sprow').textContent;
    r.tiles = document.querySelectorAll('.tile button').length; return r; });
  add('SP35でレベル2になる', L.gray && L.on && L.lv == 2 && L.pts == 0 && L.st && !L.tiles && /Lv2/.test(L.tx) && /SP65/.test(L.tx),
    `SP34 ${L.gray ? 'グレー' : 'NG'}・SP35でボタン${L.on ? 'あり' : 'なし'} → Lv${L.lv}・残りSP${L.pts}・能力${L.st ? 'そのまま' : '変わった'}・能力の＋ボタン${L.tiles}個・表示「${L.tx.slice(0, 40)}」`);
  // わざのタブの必殺技の1行: 強化→確認(Lv○→Lv○・SP○)→いいえでは上がらない→はいで上がる
  const Q = await page.evaluate(() => { S.spLv = 3; S.pts = 500; render(); const b = () => document.querySelector('#sprow .spup'), r = {};
    b().click(); r.q = document.getElementById('spq').textContent; document.getElementById('spno').click(); r.no = S.spLv; r.gone = !document.getElementById('spq');
    b().click(); document.getElementById('spyes').click(); r.lv = S.spLv; r.pts = S.pts; r.saved = JSON.parse(localStorage.getItem('walkmon-v1')).spLv; return r; });
  add('わざのタブの必殺技の1行で、強化→はい でレベルが上がる', /Lv3.*Lv4/.test(Q.q) && /SP100 を使う/.test(Q.q) && Q.no == 3 && Q.gone && Q.lv == 4 && Q.pts == 400 && Q.saved == 4,
    `確認「${Q.q.slice(0, 40)}」・いいえ Lv${Q.no}・はい Lv${Q.lv}(SP${Q.pts}・保存 Lv${Q.saved})`);
  if (errors.length) add('SP長押しテスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 5i. ダンジョンのレアモンスター ----------
async function rareCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 4 });
  await page.evaluate(() => __T.setup(SPR.fire.find(c => c.g == 4).k, 12));
  const r = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 500 && !f(); i++) await w(40); return f(); }, r = {};
    window.__noClick = 1; if (DAU) dauto(); window.DAUTO = () => 'go';
    const start = async (fl, st) => { Object.assign(S.st, st); S.dg = null; S.dgSteps = 1e6; openDungeon(); dstop(); clearInterval(DG.iv); DG.fl = fl; DG.inc = {}; DG.pend = {};
      devent('foe', { sudden: 1, rare: 1 }); await until(() => !$('ob').hidden && BT && BT.dun && BT.en && BT.en.rare && !BT.busy); };
    // 1) 3ターン(ぼうぎょ)で逃げる・報酬なし
    await start(12, { hp: 5000, atk: 1, matk: 1, sp: 0 });
    const c = spK(BT.en.rare); r.n = BT.en.n; r.attr = ATR(c.k); r.g = c.g; r.t0 = $('bturn').textContent;
    for (let i = 0; i < 3; i++) { bturn({ k: 'g' }); await until(() => !BT.busy || BT.rrun); }
    await until(() => /逃げていった/.test($('odm').textContent)); r.msg = $('odm').textContent; r.turn = BT.turn; r.inc = Object.keys(DG.inc).length; r.pend = Object.keys(DG.pend).length; dstop(); clearInterval(DG.iv);
    // 2) 倒すとカギが未確定に → ひきかえすで確定・気絶で消える
    const oK = RARE.key; RARE.key = 1;
    try {
      const win = async () => { await start(3, {}); r.k = BT.en.rare; BT.busy = 1; const p = BT.dun(1, {}, BT.php); await until(() => $('brs').querySelector('.brk')); r.res = ($('brs').querySelector('.brk') || {}).textContent; await p; dstop(); clearInterval(DG.iv); };
      await win(); r.p1 = !!DG.pend['key:' + r.k]; dend(3); r.keys1 = Object.keys(S.keys || {}); ITT = 'key'; itList(); r.list = ($('dit').querySelector('.kk') || {}).textContent || ''; $('dit').innerHTML = '';
      S.keys = {}; await win(); r.p2 = !!DG.pend['key:' + r.k]; dend(0); r.keys2 = Object.keys(S.keys || {}).length; r.pend2 = Object.keys(DG.pend).length;
    } finally { RARE.key = oK; DG.run = 0; $('ov').hidden = true; }
    return r;
  });
  const area = ['water', 'wind', 'fire', 'earth', 'thunder', 'light', 'dark'][2];
  add('レアが3ターンで逃げる', r.n.startsWith('✨') && r.attr === area && r.g >= 4 && /逃げるまで あと3/.test(r.t0) && r.turn === 3 && !r.inc && !r.pend,
    `「${r.n}」(${r.attr}・段階${r.g})・表示「${r.t0}」→${r.turn}ターンで「${r.msg}」・報酬 ${r.inc + r.pend}件`);
  add('倒したカギが未確定に入り、ひきかえすで確定・気絶で消える', r.p1 && r.keys1.length === 1 && /のカギ/.test(r.res || '') && /のカギ/.test(r.list) && r.p2 && r.keys2 === 0 && r.pend2 === 0,
    `リザルト「${r.res}」・未確定${r.p1 ? 'あり' : 'なし'}→ひきかえす後 ${r.keys1.join(',')}・持ち物「${r.list}」/ 2回目 未確定${r.p2 ? 'あり' : 'なし'}→気絶後 カギ${r.keys2}個・未確定${r.pend2}件`);
  if (errors.length) add('レアモンスターテスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 5j. 進化のカギ ----------
// ---------- 進化の候補(ステータス画面): 攻撃を上げると、攻撃が条件の候補が最有力になる ----------
async function evoCandCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  // 当てはまる数が多い方に進化する: ヒダマ(fire1)→ ヒノコドラ(攻撃・HP)/ボッコロ(素早さ・攻撃>防御・なつき♥2)
  const r = await page.evaluate(() => {
    const go = (st, nt) => { __T.setup('fire1', 12, 2.95); Object.assign(S.st, st); S.nt = nt; save(); const D = document.createElement('div'); D.innerHTML = evoPanel(); const t = D.querySelector('.evc.top');
      const o = { top: t && t.dataset.k, cnt: [...D.querySelectorAll('.evc')].map(e => e.dataset.k + ':' + ((e.querySelector('.evn b') || {}).textContent || '')).join(' '), ck: D.querySelectorAll('.evcl li.ok i').length }; advance(2); o.chr = S.chr; o.cho = !!document.querySelector('.cho'); return o; };
    return [go({ atk: 400, hp: 2000, spd: 10, def: 5 }, 0), go({ atk: 50, hp: 100, spd: 300, def: 10 }, 60)];
  });
  add('当てはまる数が多い方に進化する', r[0].top == 'fire2' && r[0].chr == 'fire2' && /fire2:2\/2/.test(r[0].cnt) && /fire3:1\/3/.test(r[0].cnt) && r[1].top == 'fire3' && r[1].chr == 'fire3' && /fire3:3\/3/.test(r[1].cnt) && !r[0].cho && !r[1].cho && r[0].ck == 3,
    `攻撃・HPが高い → 最有力 ${r[0].top}・進化 ${r[0].chr}(${r[0].cnt})/素早さ・なつき → ${r[1].top}・進化 ${r[1].chr}(${r[1].cnt})`);
  // 同じ数なら選ぶ画面: どちらも1つずつ → 2体の影から選んで進化
  const T = await page.evaluate(async () => { __T.setup('fire1', 12, 2.95); Object.assign(S.st, { atk: 400, hp: 100, spd: 10, def: 5 }); S.nt = 0; save(); advance(2);
    const w = ms => new Promise(f => setTimeout(f, ms)), o = { stage: S.stage, n: document.querySelectorAll('.cho .chc').length, ks: [...document.querySelectorAll('.cho .chc')].map(b => b.dataset.k).join(',') };
    const b = document.querySelectorAll('.cho .chc')[1]; if (b) { b.click(); document.querySelector('.cho .chok').click(); } await w(900); o.chr = S.chr; o.left = !!document.querySelector('.cho'); return o; });
  add('当てはまる数が同じなら、選ぶ画面が出て選んだ姿に進化する', T.stage == 1 && T.n == 2 && T.ks == 'fire2,fire3' && T.chr == 'fire3' && !T.left,
    `選ぶ前 段階${T.stage}・候補${T.n}(${T.ks})→ 2つ目を選んで ${T.chr}`);
  // しんかタブの進化図: 今の子に「いま」の札、候補のマスを押すと条件の窓が出て、外を押すと閉じる
  const M = await page.evaluate(async () => { __T.setup('fire4', 12); S.st.atk = 300; tab = 'st'; STT = 'shin'; render(); const w = ms => new Promise(f => setTimeout(f, ms));
    const me = document.querySelector('.evm.me'), r = { me: me && me.dataset.k, tag: me && (me.querySelector('.evtg') || {}).textContent, n: document.querySelectorAll('.evm').length, cd: document.querySelectorAll('.evm.cd').length, ln: (document.querySelector('.evln') || {}).textContent || '' };
    document.querySelector('.evm.cd').click(); await w(50); const q = document.getElementById('evq'); r.win = !!q && !!q.querySelector('.evc .evcl li'); q.click(); await w(50); r.closed = !document.getElementById('evq'); return r; });
  add('しんかタブの進化図に「いま」の札があり、候補を押すと条件の窓が出る', M.me == 'fire4' && M.tag == 'いま' && M.n == 15 && M.cd == 2 && M.win && M.closed && /最有力/.test(M.ln),
    `マス${M.n}個・いま=${M.me}(${M.tag})・候補${M.cd}個・窓${M.win ? 'あり' : 'なし'}・外で${M.closed ? '閉じた' : '閉じない'}・「${M.ln}」`);
  if (errors.length) add('進化の候補テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- ステータスのわざのタブ: 枠を選んで一覧の技を押すと入れかわる ----------
async function skSwapCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const r = await page.evaluate(async () => {
    __T.setup(SPR.fire.find(c => c.g == 3).k, 12); const K = known().map(s => s.n); S.set = K.slice(0, 4); tab = 'st'; STT = 'tsu'; render();
    document.querySelector('.stt [data-k="waza"]').click(); await new Promise(f => setTimeout(f, 100));
    const out = K.find(n => !S.set.includes(n)), b0 = S.set[1];
    document.querySelectorAll('.skst .sks')[1].click(); const sel = document.querySelectorAll('.skst .sks')[1].classList.contains('sel');
    [...document.querySelectorAll('.skt .skr')].find(e => e.textContent.includes(out)).click();
    return { n: K.length, sel, out, b0, set: S.set.slice(), slot: document.querySelectorAll('.skst .sks')[1].textContent, tag: [...document.querySelectorAll('.skt .skr')].filter(e => e.querySelector('.skin')).length };
  });
  add('わざのタブで枠を選んで一覧の技を押すと入れかわる', r.n > 4 && r.sel && r.set[1] == r.out && !r.set.includes(r.b0) && r.slot.includes(r.out) && r.tag == 4,
    `覚えた技${r.n}個、2番の枠「${r.b0}」→「${r.set[1]}」(入れる技「${r.out}」)、SETの印${r.tag}個`);
  if (errors.length) add('わざのタブのテスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- ホームの上の時計: .emb に時計があり、ゲームの時刻が出ている ----------
async function clockCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const r = await page.evaluate(() => { __T.setup(SPR.fire.find(c => c.g == 3).k, 13); const e = document.querySelector('.emb'), g = new Date(gTs(dNow()));
    return { svg: !!e.querySelector('svg circle'), t: (e.querySelector('.ct') || {}).textContent, want: g.getHours() + ':' + String(g.getMinutes()).padStart(2, '0'), age: /年齢/.test(e.textContent) }; });
  add('ホームの上に時計があり、ゲームの時刻が出ている', r.svg && r.t == r.want && !r.age, `時計${r.svg ? 'あり' : 'なし'}・表示「${r.t}」(ゲーム時刻 ${r.want})${r.age ? '・年齢の字が残っている' : ''}`);
  // 成熟体(22時に寝て6時に起きる): 紺の弧は path の円弧で、始まり=22時・終わり=6時の位置(上が0時・時計回り)
  const A = await page.evaluate(() => { const d = (document.querySelector('.emb .cslp') || { getAttribute: () => '' }).getAttribute('d'), n = (d.match(/-?[\d.]+/g) || []).map(Number), P = t => [35 + 30 * Math.sin(t / 12 * Math.PI), 35 - 30 * Math.cos(t / 12 * Math.PI)];
    return { d, st: S.stage, ok: n.length == 9 && Math.hypot(n[0] - P(22)[0], n[1] - P(22)[1]) < .2 && Math.hypot(n[7] - P(6)[0], n[8] - P(6)[1]) < .2 && n[5] == 0 && n[6] == 1, dash: !!document.querySelector('.emb [stroke-dasharray]'), line: document.querySelectorAll('.emb line').length }; });
  add('成熟体の時計: 紺の弧が22時から6時まで(円弧)', A.st == 3 && A.ok && !A.dash && !A.line, `d="${A.d}"${A.dash ? '・dasharrayが残っている' : ''}${A.line ? '・目盛りが残っている' : ''}`);
  if (errors.length) add('時計テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

async function keyCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  // 段階が合わない: 成熟体で究極体のカギ → 使うがグレー・理由
  const pk = await page.evaluate(() => { const u = SPR.water.find((c, i) => c.g == 5 && i != EVT.water.h); return { u: u.k, un: u.n, m: SPR.fire.find(c => c.g == 3).k, p: SPR.fire.find(c => c.g == 4).k }; });
  const open = async (k, key) => { await page.evaluate(([k, key]) => { __T.setup(k, 12); S.keys = { [key]: 1 }; save(); itHome(); ITT = 'key'; itList(); }, [k, key]); await sleep(350); await page.click(`#dit .itr[data-k="key:${key}"]`); };
  await open(pk.m, pk.u);
  const a = await page.evaluate(() => ({ dis: document.getElementById('kuse').disabled, why: (document.querySelector('#dit .kng') || {}).textContent || '' }));
  await page.evaluate(() => itClose());
  add('段階が合わないと使えない', a.dis && /完全体のときだけ/.test(a.why), `使う ${a.dis ? 'グレー' : '押せる'}・「${a.why}」`);
  // 完全体で究極体のカギ → そのキャラに進化・能力が最低値以上・カギはなくなる
  await open(pk.p, pk.u);
  const need = await page.evaluate(k => Object.entries(keyNeed(spK(k))), pk.u);
  const st0 = await page.evaluate(() => Object.assign({}, S.st));
  await page.click('#kuse'); await page.click('#kyes'); await page.waitForFunction(() => !CB && document.getElementById('dit').hidden, null, { timeout: 10000 }); await sleep(200);
  const b = await page.evaluate(() => ({ chr: S.chr, stage: S.stage, attr: S.attr, type: S.type, st: Object.assign({}, S.st), keys: Object.keys(S.keys || {}).length, kev: S.kev, hud: (document.querySelector('.hl b') || {}).textContent }));
  const low = need.filter(([k, v]) => b.st[k] < v), drop = Object.keys(st0).filter(k => b.st[k] < st0[k]);
  add('完全体で究極体のカギを使うと、そのキャラに進化して能力が最低値以上になる', b.chr === pk.u && b.stage === 5 && b.attr === 'water' && !low.length && !drop.length && b.keys === 0 && (b.kev || []).includes(pk.un),
    `${pk.un}(${b.chr}・段階${b.stage}・${b.attr}・${b.type})・条件 ${need.map(([k, v]) => k + ' ' + st0[k] + '→' + b.st[k] + '/' + v).join('、')}${drop.length ? '・下がった ' + drop.join(',') : ''}・カギ残り${b.keys}・記録 ${JSON.stringify(b.kev)}`);
  if (errors.length) add('カギテスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 6b. バトル画面の配置・「にげる」 ----------
let BATTLE_BASE = null;
async function battleLayoutCheck(browser, size) {
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 4).k);
  // サイズごとに見比べるので、敵は毎回同じ(EN[0]の強さ・見た目はオルガロウ)にする
  await page.evaluate(k => { __T.setup(k, 12); bfight(mkEnemy(Object.assign({}, EN[0], { sp: 'water7' }), 1, 0), S.st.hp, null, false); }, k);
  await sleep(400);
  const L = await page.evaluate(() => {
    const r = e => (typeof e == 'string' ? document.querySelector(e) : e).getBoundingClientRect();
    const sw = document.documentElement.scrollWidth;
    const bs = ['c0', 'c2', 'c3', 'c4'].map(id => { const b = r('#' + id); return { id, t: document.getElementById(id).firstChild.textContent, w: b.width, h: b.height, top: b.top, bot: b.bottom, l: b.left, rt: b.right }; });
    const en = r('#en'), pl = r('#pl'), es = r('#esp'), ps = r('#psp'), eh = r('#en .hpb'), ph = r('#pl .hpb'), cmd = r('#cmd');
    return { W: innerWidth, H: innerHeight, sw, bs, en: { l: en.left, r: en.right, t: en.top, b: en.bottom }, pl: { l: pl.left, r: pl.right, t: pl.top, b: pl.bottom },
      gap: pl.top - en.bottom, es: { l: es.left, t: es.top, cx: es.left + es.width / 2, cy: es.top + es.height / 2 }, ps: { r: ps.right, b: ps.bottom, cx: ps.left + ps.width / 2, cy: ps.top + ps.height / 2 }, eg: { r: r('#en .gg').right, t: r('#en .gg').top }, pg: { l: r('#pl .gg').left, b: r('#pl .gg').bottom }, dt: Math.min(...[...document.querySelectorAll('#esp svg *, #esp img')].map(e => e.getBoundingClientRect()).filter(q => q.width || q.height).map(q => q.top)),
      arH: r('#ar').height, blogH: r('#blog').height, blogGap: r('#blog').top - r('#ar').bottom,
      geo: { '味方の大きさ': ps.width, '敵の大きさ': es.width, '味方の足の高さ': r('#ar').bottom - ps.bottom, '敵の頭の高さ': r('#ar').bottom - Math.min(...[...document.querySelectorAll('#esp svg *, #esp img')].map(e => e.getBoundingClientRect()).filter(q => q.width || q.height).map(q => q.top)), '敵と味方の横の距離': (es.left + es.width / 2) - (ps.left + ps.width / 2), 'ボタンの高さ': r('#c0').height, 'メッセージ欄の高さ': r('#blog').height }, top: Math.min(...[...document.querySelectorAll('#esp svg *, #esp img')].map(e => e.getBoundingClientRect()).filter(q => q.width || q.height).map(q => q.top), r('#en .gg').top) - r('#ar').top,
      flip: /matrix\(-1/.test(getComputedStyle(document.querySelector('#psp .pm')).transform), feet: (ps.bottom - r('.flr').top) / r('.flr').height, cmdBot: cmd.bottom };
  });
  const ng = [];
  const names = L.bs.map(b => b.t).join('・');
  if (names !== 'こうげき・ぼうぎょ・必殺技・にげる') ng.push(`ボタンが ${names}`);
  L.bs.forEach(b => { if (b.h < 44 || b.w < 44) ng.push(`${b.t}が小さい(${Math.round(b.w)}×${Math.round(b.h)})`); if (b.bot > L.H || b.rt > L.W || b.l < 0) ng.push(`${b.t}が画面からはみ出す`); });
  if (L.sw > L.W) ng.push('横スクロールが出る');
  if (!(L.es.cx > L.ps.cx && L.es.cy < L.ps.cy)) ng.push('敵が右上・味方が左下になっていない');
  if (L.gap > 0) ng.push(`敵と味方の間が ${Math.round(L.gap)}px あいている`);
  if (Math.abs(L.eg.t - L.dt) > 4 || Math.abs(L.pg.b - L.ps.b) > 4) ng.push('ゲージが 敵=頭・味方=足元 の高さにない');
  // 空が伸びる方式: 床からボタンまでの見た目は 375×667 と同じで、違うのは空の高さだけ
  if (L.blogGap > 8) ng.push(`枠とメッセージ欄の間が ${Math.round(L.blogGap)}px あいている`);
  if (size.w === 375) BATTLE_BASE = L.geo;
  else if (BATTLE_BASE) Object.keys(L.geo).forEach(k => { if (Math.abs(L.geo[k] - BATTLE_BASE[k]) > 6) ng.push(`${k} が 375px と ${Math.round(L.geo[k] - BATTLE_BASE[k])}px ちがう`); });
  if (L.blogH > 60) ng.push(`メッセージ欄が高い(${Math.round(L.blogH)}px)`);
  if (!L.flip) ng.push('味方が敵の方を向いていない');
  if (L.feet < 0.6) ng.push('味方の足が床の下の方にない');
  if (!(L.eg.r <= L.es.l + 1) || !(L.pg.l >= L.ps.r - 1)) ng.push('ゲージがキャラの横にない(敵は左・味方は右)');
  if (L.H - L.cmdBot > 30) ng.push(`画面の下に ${Math.round(L.H - L.cmdBot)}px の余白`);
  await page.screenshot({ path: path.join(OUT, `battle-${size.w}.png`) });
  // 全105体で、キャラとゲージが重ならない・味方は枠内に比率を保って収まる・ドット絵のまま
  const O = await page.evaluate(async () => {
    const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const R = q => document.querySelector(q).getBoundingClientRect(), bad = [];
    let minG = 1e9, cut = 0;
    for (const c of Object.values(SPR).flat()) {
      __T.setup(c.k, 12); bfight(mkEnemy(eLook(EN[0], c.g), 1, 0), S.st.hp, null, false);
      await Promise.all(document.querySelector('#ov .box').getAnimations().map(a => a.finished.catch(() => 0)));
      const img = document.querySelector('#psp img.pm'); try { await img.decode(); } catch (e) {}
      const pi = img.getBoundingClientRect(), box = R('#psp'), pg = R('#pl .gg'), eg = R('#en .gg'), snd = R('#snd');
      const why = [];
      // 味方の絵の見えている部分(左右反転して表示している)
      const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
      const cx = cv.getContext('2d'); cx.drawImage(img, 0, 0); const D = cx.getImageData(0, 0, cv.width, cv.height).data;
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) if (D[(y * cv.width + x) * 4 + 3] > 20) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      const k = pi.width / cv.width, po = { left: pi.right - (x1 + 1) * k, right: pi.right - x0 * k, top: pi.top + y0 * k, bottom: pi.top + (y1 + 1) * k };
      if (hit(po, pg)) why.push('味方とゲージ'); if (hit(po, eg)) why.push('味方と敵ゲージ');
      if (hit(pg, snd) || hit(eg, snd)) why.push('ゲージと音ボタン');
      // 敵: 同じ段階の全キャラ+ボス(ひとつ上の段階)。強さは EN の5種を順に
      const foes = [...ePool(c.g), ...ePool(Math.min(5, c.g + 1))];
      for (let j = 0; j < foes.length; j++) {
        const fe = Object.assign({}, EN[j % EN.length], { sp: foes[j].k, n: foes[j].n });
        BT.en = mkEnemy(fe, 1, 0); document.getElementById('esp').innerHTML = esv(fe); fitPx(); eCap(); eAlign(); __T.ek = Math.min(__T.ek || 9, parseFloat(document.querySelector('#esp img').style[document.querySelector('#esp img').dataset.d == 'w' ? 'width' : 'height']) / document.querySelector('#esp img').dataset.p);
        const ei = document.querySelector('#esp img'); poseTick();
        if (ei.getBoundingClientRect().right > R('#esp').right + 1 || ei.getBoundingClientRect().top < R('#ar').top + 2) { if (!why.includes('敵が枠からはみ出す')) why.push('敵が枠からはみ出す'); }
        if (getComputedStyle(ei).imageRendering !== 'auto' && !why.includes('敵がギザギザ')) why.push('敵がギザギザ');
        if (R('#en .gg').top - ei.getBoundingClientRect().top > 4 && !why.includes('敵ゲージが頭の高さにない')) why.push('敵ゲージが頭の高さにない');
        const es = [...document.querySelectorAll('#esp svg *, #esp img')].map(e => e.getBoundingClientRect()).filter(q => q.width || q.height)
          .reduce((a, q) => ({ left: Math.min(a.left, q.left), top: Math.min(a.top, q.top), right: Math.max(a.right, q.right), bottom: Math.max(a.bottom, q.bottom) }), { left: 1e9, top: 1e9, right: -1e9, bottom: -1e9 });
        const eg = R('#en .gg'); if (hit(eg, snd) && !why.includes('ゲージと音ボタン')) why.push('ゲージと音ボタン');
        if (hit(eg, po) && !why.includes('味方と敵ゲージ')) why.push('味方と敵ゲージ:' + foes[j].n);
        if (hit(es, eg) && !why.includes('敵とゲージ')) why.push('敵とゲージ'); if (hit(es, pg) && !why.includes('敵と味方ゲージ')) why.push('敵と味方ゲージ');
        if (hit(es, po) && !why.includes('味方と敵')) why.push('味方と敵:' + foes[j].n);
      }
      if (pi.left < box.left - 1 || pi.right > box.right + 1 || pi.top < box.top - 1 || pi.bottom > box.bottom + 1) why.push('味方が枠からはみ出す');
      if (Math.abs(pi.width / pi.height - img.naturalWidth / img.naturalHeight) > 0.05 * img.naturalWidth / img.naturalHeight) why.push('比率がくずれた');
      if (getComputedStyle(img).imageRendering !== 'auto') why.push('新しい絵がギザギザになる');
      if (why.length) bad.push(c.n + '(' + why.join('・') + ')');
      minG = Math.min(minG, pg.width, eg.width);
      document.querySelectorAll('#ob .nm span').forEach(e => { if (e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > e.closest('.gg').getBoundingClientRect().right + 1) cut++; });
    }
    BT.busy = 1; document.getElementById('ov').hidden = true;
    return { n: Object.values(SPR).flat().length, bad, minG, cut, ek: __T.ek };
  });
  add(`[${size.w}px] 全${O.n}体で、バトル画面のキャラとゲージが重ならない`, !O.bad.length && O.minG >= 100 && !O.cut,
    O.bad.length ? `${O.bad.length}体: ${O.bad.slice(0, 4).join('、')}` : O.minG < 100 ? `ゲージの幅が ${Math.round(O.minG)}px しかない` : O.cut ? '名前か数字がゲージからはみ出す' :
    `重なりなし(同じ段階の敵全員・ボスとも・音ボタンとも、敵の縮小は最小 ${Math.round(O.ek * 100)}%)・味方は枠内で比率そのまま・なめらか表示、ゲージの幅 ${Math.round(O.minG)}px 以上`);
  add(`[${size.w}px] バトル画面の配置とボタン`, !ng.length, ng.length ? ng.join('、') :
    `${names}(${L.bs.map(b => Math.round(b.w) + '×' + Math.round(b.h)).join(', ')})、敵と味方の重なり ${Math.round(-L.gap)}px、上の空き ${Math.round(L.top)}px、下の余白 ${Math.round(L.H - L.cmdBot)}px`);
  // こうげき→技の一覧→もどる で、バトルの枠・背景・キャラ・ゲージの位置と大きさが変わらない(技が多いときは一覧の中でスクロール)
  {
    await page.evaluate(() => { const k = SPR.fire.find(c => c.g == 5).k; __T.setup(k, 12); for (const q in S.st) S.st[q] *= 12; bfight(mkEnemy(EN[0], 1, 0), S.st.hp, null, false); });
    await sleep(400);
    const snap = () => page.evaluate(() => {
      const r = s => { const q = document.querySelector(s).getBoundingClientRect(); return [q.left, q.top, q.width, q.height].map(v => Math.round(v * 10) / 10).join(','); };
      const ar = document.getElementById('ar'), cv = document.getElementById('abg');
      return { box: ['#ar', '#abg', '#esp', '#psp', '#en .hpb', '#pl .hpb'].map(r).join(' / '), sky: cv.getBoundingClientRect().top <= ar.getBoundingClientRect().top + ar.clientTop + .5, sy: scrollY };
    });
    const s0 = await snap();
    await page.click('#c0'); await sleep(300);
    const s1 = await snap();
    const sk = await page.evaluate(() => { const m = document.getElementById('skm').getBoundingClientRect(), c = document.getElementById('cmd').getBoundingClientRect(), l = document.getElementById('skl');
      return { same: Math.abs(m.bottom - c.bottom) < 1 && m.top >= document.getElementById('ar').getBoundingClientRect().bottom - .5, n: l.children.length, scroll: l.scrollHeight > l.clientHeight + 1 ? getComputedStyle(l).overflowY : 'fit' }; });
    await page.click('#skm .big'); await sleep(300);
    const s2 = await snap();
    const ok = s0.box === s1.box && s0.box === s2.box && s0.sky && s1.sky && s0.sy === s1.sy && sk.same && (sk.scroll === 'fit' || sk.scroll === 'auto');
    add(`[${size.w}px] こうげき→技の一覧→もどる で枠と背景が動かない`, ok, ok ? `位置・大きさ同じ、技の一覧はメッセージ欄〜ボタンの場所(技${sk.n}個・${sk.scroll === 'fit' ? '全部入る' : '中でスクロール'})、空は枠の上まで`
      : `変化: ${s0.box !== s1.box ? '一覧で動いた ' : ''}${s0.box !== s2.box ? 'もどるで動いた ' : ''}${sk.same ? '' : '一覧がボタンの場所とずれる・枠にかかる '}${s0.sky && s1.sky ? '' : '空が上まで届かない '}${sk.scroll}`);
  }
  // セットした技が1〜4個: 技のボタン同士・「← もどる」・通常攻撃が重ならず、全部押せる。全タイプ・属性の技の名前・数字がボタンに収まる
  {
    const res = await page.evaluate(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms)), R = e => e.getBoundingClientRect(), ng = [];
      const hit = e => { const q = R(e), t = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return !!t && e.contains(t); };
      const ov = (a, b) => a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5 && b.top < a.bottom - .5;
      const ty = S.type, at = S.attr, sg = S.stage, org = S.set; S.stage = 5;
      for (let n = 1; n <= 4; n++) {
        S.set = known().slice(0, n).map(s => s.n);
        BT.busy = 0; BT.mp = 999; bmenu(0); bmenu(1); await wait(50);
        const l = document.getElementById('skl'), bk = document.querySelector('#skm .big'), bs = [...l.querySelectorAll('.sk2')];
        if (bs.length != n) { ng.push(`${n}個: ボタンが${bs.length}個`); continue; }
        const rs = bs.map(R), rb = R(bk), rl = R(l), na = document.getElementById('bna');
        if (ov(rb, R(na)) || !hit(na)) ng.push(`${n}個: 通常攻撃が押せない`);
        for (let i = 0; i < n; i++) { if (ov(rs[i], rb) || ov(rs[i], R(na))) ng.push(`${n}個: 技${i + 1}ともどる・通常攻撃が重なる`); for (let j = i + 1; j < n; j++) if (ov(rs[i], rs[j])) ng.push(`${n}個: 技${i + 1}と技${j + 1}が重なる`); }
        if (n <= 4 && l.scrollHeight > l.clientHeight + 1) ng.push(`${n}個: スクロールしないと見えない`);
        for (const b of bs) { b.scrollIntoView({ block: 'nearest' }); await wait(20); if (!hit(b)) ng.push(`${n}個: 「${b.querySelector('b').textContent}」が押せない`); if (!hit(bk)) ng.push(`${n}個: スクロール中にもどるが押せない`); }
        if (n == 4 && Math.abs(rs[2].left - rs[0].left) > 1) ng.push('4個: 2×2 に並ばない');
      }
      // 全タイプ・全属性の技の文字がボタンからはみ出さない(4つずつセットして確認)
      for (const t of Object.keys(TY).filter(t => t != 'mao')) for (const a of EGA.map(e => e[0])) {
        S.type = t; S.attr = a; const K = known().map(s => s.n);
        for (let i = 0; i < K.length; i += 4) {
          S.set = K.slice(i, i + 4); BT.mp = 999; bmenu(0); bmenu(1); await wait(20);
          document.querySelectorAll('#skl .sk2 b,#skl .sk2 small,#bna b,#bna small').forEach(e => { if (e.scrollWidth > e.clientWidth + 1) ng.push(`${t}/${a}: 「${e.textContent}」が切れる`); });
        }
      }
      S.type = ty; S.attr = at; S.stage = sg; S.set = org; bmenu(0);
      return ng;
    });
    add(`[${size.w}px] 技が1〜4個でボタン・もどる・通常攻撃が重ならず全部押せる`, !res.length, res.length ? res.slice(0, 4).join(' / ') : '1〜4個とも重ならず全部押せる・4個は2×2・全タイプ・属性の技の文字が収まる');
  }
  // コマンドと技のボタン: 高さ56px以上・すき間10px以上(技は4つで確認)
  {
    const res = await page.evaluate(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms)), ng = [];
      const chk = (bs, nm) => { const rs = bs.map(b => b.getBoundingClientRect()); rs.forEach((r, i) => { if (r.height < 56) ng.push(`${nm}${i + 1}の高さ ${r.height.toFixed(1)}px`); });
        for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) { const p = rs[i], q = rs[j], gx = Math.max(q.left - p.right, p.left - q.right), gy = Math.max(q.top - p.bottom, p.top - q.bottom);
          if (Math.max(gx, gy) < 9.5) ng.push(`${nm}${i + 1}と${j + 1}のすき間 ${Math.max(gx, gy).toFixed(1)}px`); } return rs; };
      bmenu(0); await wait(30);
      const rc = chk([...document.querySelectorAll('#cmd button:not([hidden])')], 'コマンド');
      const sg = S.stage, org = S.set; S.stage = 5; S.set = known().slice(0, 4).map(s => s.n);
      BT.busy = 0; BT.mp = 999; bmenu(1); await wait(50);
      const rk = chk([...document.querySelectorAll('#skl .sk2')], '技');
      rk.forEach((r, i) => { if (Math.abs(r.height - rc[i].height) > 1) ng.push(`技${i + 1}の高さがコマンドと違う(${r.height.toFixed(1)}/${rc[i].height.toFixed(1)})`); });
      S.stage = sg; S.set = org; bmenu(0);
      return { ng, h: rc[0].height, hk: rk[0] && rk[0].height };
    });
    add(`[${size.w}px] コマンドと技のボタンが高さ56px以上・すき間10px以上`, !res.ng.length, res.ng.length ? res.ng.slice(0, 4).join(' / ') : `コマンド ${res.h}px・技 ${res.hk}px、すき間10px以上`);
  }
  if (errors.length) add(`[${size.w}px] バトル配置テスト中のコンソールエラー`, false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
// ---------- 6c. 敵はドット絵キャラ(全段階)・ボスの見た目・写真 ----------
async function enemyLookCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const R = await page.evaluate(async () => {
    const bad = [], seen = {};
    const typ = (c, en) => { const t = EVT[ATR(c.k)].t[+c.k.replace(/\D/g, '')]; return TYC[t] || en.ty; };
    const chk = (e, g, boss, where) => {
      const c = e.sp && Object.values(SPR).flat().find(x => x.k == e.sp);
      if (!c) { bad.push(`${where}: ドット絵キャラでない(${e.n})`); return; }
      const hid = SPR[ATR(c.k)].indexOf(c) == EVT[ATR(c.k)].h;
      const base = EN.find(x => x.t == e.t) || BOSS;
      if (c.g != g) bad.push(`${where}: ${c.n} の段階が ${ST6[c.g]}(${ST6[g]}のはず)`);
      if (hid) bad.push(`${where}: 隠し進化の ${c.n} が出た`);
      if (e.n != (boss ? '👑 ' : '') + c.n) bad.push(`${where}: 名前が「${e.n}」(${c.n})`);
      if (e.ty != typ(c, base)) bad.push(`${where}: ${c.n} のタイプが ${e.ty}(${typ(c, base)}のはず)`);
      (seen[g] = seen[g] || new Set()).add(ATR(c.k));
    };
    for (let g = 1; g <= 5; g++) {
      const me = SPR.fire.find(c => c.g == g);
      __T.setup(me.k, 12);
      for (let n = 0; n < 40; n++) {
        S.stam = 10; S.wins = n % 5 == 0 ? 4 : 0; openBattle();
        BT.cands.forEach((e, k) => {
          chk(e, e.boss ? Math.min(5, g + 1) : g, e.boss, `${ST6[g]}の修行${e.boss ? 'ボス' : ''}`);
          // 強さは元の敵のまま
          const base = e.boss ? BOSS : EN.find(x => x.t == e.t), a = mkEnemy(e, e.f, e.boss), b = mkEnemy(base, e.f, e.boss);
          if (['hp', 'atk', 'def', 'spd', 'matk', 'mdef'].some(x => a[x] != b[x])) bad.push(`${ST6[g]}: ${e.n} の強さが変わった`);
          const im = document.querySelectorAll('#oel .esp img')[k], sp = Object.values(SPR).flat().find(x => x.k == e.sp);
          if (!im || !sp || im.src != sp.u) bad.push(`${ST6[g]}: 敵選び画面の絵がドット絵でない`);
          else { poseTick(); if (getComputedStyle(im).imageRendering != 'auto') bad.push('敵選び画面の絵がギザギザ'); }
        });
        if (n == 0) { const e = BT.cands[0]; bfight(mkEnemy(e, e.f, e.boss), S.st.hp, null, false);
          const im = document.querySelector('#esp img'), sp = Object.values(SPR).flat().find(x => x.k == e.sp);
          if (!im || im.src != sp.u || document.getElementById('enm').textContent != e.n) bad.push(`${ST6[g]}: バトル画面の敵の絵・名前がちがう`);
          BT.busy = 1; }
      }
    }
    return { bad, seen: Object.keys(seen).map(g => ST6[g] + seen[g].size + '属性').join('・') };
  });
  add('全段階で、敵がドット絵キャラになり、名前とタイプが設定と合う', !R.bad.length,
    R.bad.length ? R.bad.slice(0, 4).join('、') : `幼体〜究極体で修行(ボスは1つ上・👑つき)、隠し進化なし・強さは元のまま(出た属性: ${R.seen})`);
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 4).k);
  if (errors.length) add('敵の見た目テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
  // 写真: 成長体・究極体のバトル(ふつう・ボス)、ダンジョンのボス
  const files = []; const maoR = [];
  for (const size of WIDTHS) {
    const { ctx, page } = await newPage(browser, size, { reduce: true });
    for (const g of [2, 5]) {
      const k = await page.evaluate(g => SPR.fire.find(c => c.g == g).k, g);
      for (const boss of [0, 1]) {
        await page.evaluate(([k, boss]) => { __T.setup(k, 12); S.stam = 10; S.wins = boss ? 4 : 0; openBattle(); const i = BT.cands.findIndex(e => !!e.boss == !!boss); bstart(i); }, [k, boss]);
        await sleep(400);
        const f = `enemy-${size.w}-${g == 2 ? 'seichou' : 'kyukyoku'}${boss ? '-boss' : ''}.png`;
        await page.screenshot({ path: path.join(OUT, f) }); files.push(f);
        await page.evaluate(() => { BT.busy = 1; });
      }
    }
    await page.evaluate(k => { __T.setup(k, 12); S.dg = null; openDungeon(); dstop(); DG.fl = 4; dnext(); }, k);
    await page.waitForFunction(() => !document.getElementById('ob').hidden && BT && BT.en.boss, null, { timeout: 15000 });
    await sleep(400);
    const f = `enemy-${size.w}-dungeon-boss.png`; await page.screenshot({ path: path.join(OUT, f) }); files.push(f);
    // 魔王戦の専用画面: 味方は映らない・魔王のゲージは魔王のすぐ上・味方のゲージは枠の下でボタンと重ならない
    const M = await page.evaluate(() => {
      const R = e => e.getBoundingClientRect(), ar = R(document.getElementById('ar')), im = document.querySelector('#esp img'), r = im ? R(im) : null,
        eg = R(document.querySelector('#en .gg')), pl = R(document.getElementById('pl')), lg = R(document.getElementById('blog')), cm = R(document.getElementById('cmd')),
        pet = [...document.querySelectorAll('#psp img, #psp svg')].some(e => { const q = R(e); return q.width > 0 && q.height > 0; });
      return { mao: document.getElementById('ar').classList.contains('mao'), pet, w: r ? r.width / ar.width : 0, h: r ? r.height / ar.height : 0,
        gap: r ? r.top - eg.bottom : -99, gx: r ? (eg.left < r.left + r.width / 2 && eg.right > r.left + r.width / 2) : false,
        pIn: pl.left >= ar.left && pl.right <= ar.right && pl.bottom <= ar.bottom + .5 && pl.bottom > ar.bottom - 30, pOv: pl.bottom > lg.top || pl.bottom > cm.top, wide: pl.width / ar.width,
        bossOv: r ? r.bottom > pl.top + 2 : true };
    });
    maoR.push([size.w, M]);
    await page.evaluate(() => { clearInterval(DG.iv); DG.run = 0; BT.busy = 1; });
    await ctx.close();
  }
  const mt = M => `${M[0]}px`;
  const m1 = maoR.filter(([, M]) => !M.mao || M.pet);
  add('魔王戦の画面に味方キャラが映らない', !m1.length, m1.length ? `映っている: ${m1.map(mt).join('、')}` : maoR.map(([w, M]) => `${w}px: 魔王 幅${Math.round(M.w * 100)}%・高さ${Math.round(M.h * 100)}%`).join(' / '));
  const m2 = maoR.filter(([, M]) => !(M.gap >= -40 && M.gap <= 24 && M.gx) || M.w > .81 || M.h > .66);
  add('魔王のゲージが魔王の上にある(魔王は幅80%・高さ65%まで)', !m2.length, maoR.map(([w, M]) => `${w}px: すき間${Math.round(M.gap)}px${M.gx ? '' : '・中央からずれ'}・幅${Math.round(M.w * 100)}%・高さ${Math.round(M.h * 100)}%`).join(' / '));
  const m3 = maoR.filter(([, M]) => !M.pIn || M.pOv || M.wide < .8 || M.bossOv);
  add('魔王戦: 味方のゲージが枠の一番下に横長で、ボタン・メッセージと重ならない', !m3.length, maoR.map(([w, M]) => `${w}px: 枠内${M.pIn ? 'OK' : 'NG'}・重なり${M.pOv ? 'あり' : 'なし'}・幅${Math.round(M.wide * 100)}%${M.bossOv ? '・魔王と重なる' : ''}`).join(' / '));
  add('敵の写真', true, `tests/output/ に ${files.length}枚(${files.join(', ')})`);
  // ボス戦の敵の大きさ: 段階で変わる(幼年体・成長体は小さめ、完全体・究極体は枠いっぱい)
  {
    const { ctx, page } = await newPage(browser, { w: 375, h: 667 }, { reduce: true });
    const SZ = [];
    for (const g of [2, 3, 5]) {
      await page.evaluate(g => { const t = SPR.wind.find(c => c.g == g); __T.setup(SPR.fire.find(c => c.g == 4).k, 12); S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); DG.fl = 7;
        DG.be = Object.assign(dgBoss(7), { n: '👑 ' + t.n, sp: t.k }); window.DAUTO = () => 'go'; dnext(); }, g);
      await page.waitForFunction(() => !document.getElementById('ob').hidden && BT && BT.en.boss, null, { timeout: 15000 }); await sleep(400);
      SZ.push(await page.evaluate(g => { const i = document.querySelector('#esp img'), r = i.getBoundingClientRect(), a = document.getElementById('esp').getBoundingClientRect(), k = r.width / i.naturalWidth;
        BT.busy = 1; clearInterval(DG.iv); DG.run = 0; window.DAUTO = null; return { g, w: r.width / a.width, k }; }, g));
    }
    await ctx.close();
    const [a, b, c] = SZ;
    add('ボス戦の敵の大きさが段階で変わる(成長体<成熟体<究極体)', a.w < b.w && b.w < c.w && a.w < .6 * c.w,
      SZ.map(x => `${['', '幼年体', '成長体', '成熟体', '完全体', '究極体'][x.g]}: 枠の${Math.round(x.w * 100)}%・${x.k.toFixed(2)}倍`).join(' / '));
  }
}
// ---------- ダンジョン: オートボタンが切れない・長いメッセージでも動かない・使わない選択パネルは見えない ----------
async function autoLayoutCheck(browser, size) {
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  const L = await page.evaluate(async k => {
    const w = ms => new Promise(r => setTimeout(r, ms)), until = async (f, n = 300) => { for (let i = 0; i < n && !f(); i++) await w(40); return f(); },
      $ = id => document.getElementById(id), R = e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; },
      VW = document.documentElement.clientWidth, bad = [], LONG = '魔王の影のぜつぼうのいかずち!なかまに123のダメージ。からだがしびれて動けない…';
    // 画面内に完全に収まるか
    const inside = (id, where) => { const b = $(id), r = R(b); if (!(r.w > 0 && r.l >= 0 && r.r <= VW + .5 && r.b <= innerHeight + .5)) bad.push(`${where}: オートボタンが切れる(左${Math.round(r.l)}・右${Math.round(r.r)}/${VW})`); return r; };
    const same = (a, b) => ['l', 't', 'w', 'h'].every(x => Math.abs(a[x] - b[x]) < .6);
    // 中身がメッセージ欄に収まるか(高さは固定)
    const fits = (id, where) => { const b = $(id), cs = getComputedStyle(b), av = b.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) + 1, sum = [...b.children].reduce((a, c) => a + c.offsetHeight, 0); if (sum > av) bad.push(`${where}: メッセージがはみ出す(${sum}/${Math.round(av)}px)`); };
    const panel = where => { const c = $('dch'), r = R(c), vis = getComputedStyle(c).display != 'none' || r.h > 0 || [...document.querySelectorAll('#dcb button, #dgn')].some(e => R(e).h > 0); if (vis) bad.push(`${where}: 選択パネルが見える`); };
    __T.setup(k, 12); window.DAUTO = null; if (DAU) dauto();
    // 歩く画面
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); await w(400); panel('歩く画面');
    const a0 = inside('dau', '歩く画面'), m0 = R($('odm')), k0 = R($('dbk'));
    dm(LONG); await w(50); const a1 = inside('dau', '歩く画面・長いメッセージ'); fits('odm', '歩く画面');
    if (!same(a0, a1) || !same(m0, R($('odm'))) || !same(k0, R($('dbk')))) bad.push('歩く画面: 長いメッセージでボタンの位置・大きさが変わる');
    // 選択の画面と、選び終わったあと
    const pr = devent('shr'); await until(() => !$('dch').hidden); await w(200); inside('dau', '祠の選択'); $('dcb').querySelector('button').click(); await pr; dstop(); await w(100); panel('選択のあと');
    dauto(); inside('dau', '歩く画面・オートON'); dauto();
    // 通常の敵とのバトル・魔王戦(長いメッセージ)
    const bat = async (where, boss) => {
      window.__b0 = BT; if (boss) { window.DAUTO = () => 'go'; DG.fl = 4; dnext(); } else devent('foe');
      await until(() => BT !== window.__b0 && !$('ob').hidden && !!BT.en.boss == boss); await w(1200); BT.busy = 1; window.DAUTO = null;
      const b0 = inside('bau', where), l0 = R($('blog')), c0 = [...document.querySelectorAll('#cmd button')].map(R);
      blg(LONG); blg(LONG + 'もう一度!'); await w(50); const b1 = inside('bau', where + '・長いメッセージ'); fits('blog', where);
      if (!same(b0, b1) || !same(l0, R($('blog'))) || [...document.querySelectorAll('#cmd button')].map(R).some((r, i) => !same(r, c0[i]))) bad.push(where + ': 長いメッセージでボタンの位置・大きさが変わる');
      return { w: Math.round(b1.w), h: Math.round(b1.h), r: Math.round(b1.r) };
    };
    const foe = await bat('通常の敵', false); BT.auto = false; clearInterval(DG.iv); DG.run = 0;
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); const boss = await bat('魔王戦', true);
    DG.run = 0; return { bad, foe, boss, dau: { w: Math.round(a0.w), h: Math.round(a0.h) }, VW };
  }, k);
  add(`[${size.w}px] どの画面でもオートボタンが画面内に完全に収まる`, !L.bad.some(x => /切れる/.test(x)), `歩く画面 ${L.dau.w}×${L.dau.h}px・バトル ${L.foe.w}×${L.foe.h}px(右端 ${L.boss.r}/${L.VW}px)` + (L.bad.length ? ' / ' + L.bad.filter(x => /切れる/.test(x)).slice(0, 3).join('、') : ''));
  add(`[${size.w}px] 長いメッセージ(40文字ほど)でもオートボタンの位置と大きさが変わらない`, !L.bad.some(x => /変わる|はみ出す/.test(x)), L.bad.filter(x => /変わる|はみ出す/.test(x)).join('、') || '歩く画面・通常の敵・魔王戦とも変わらず、メッセージは欄の中に収まる');
  add(`[${size.w}px] 選択がないときに、選択パネルの枠が見えない`, !L.bad.some(x => /パネル/.test(x)), L.bad.filter(x => /パネル/.test(x)).join('、') || '歩く画面・選び終わったあと とも非表示(display:none)');
  if (errors.length) add(`[${size.w}px] オートボタンのテスト中のコンソールエラー`, false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
// ---------- おでかけ: 地図のダンジョンを押すとダンジョンが開く ----------
async function mapCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  await page.evaluate(() => { __T.setup(SPR.fire.find(c => c.g == 3).k, 12); S.dg = null; setTab('tr'); }); await sleep(400);
  const map = await page.evaluate(() => !!document.querySelector('.omap .mapb') && document.querySelectorAll('.omap .msp').length);
  await page.evaluate(() => mapGo('dg')); await sleep(500);
  const r = await page.evaluate(() => ({ ov: !$('ov').hidden, od: !$('odn').hidden && /ダンジョン/.test($('odn').innerText) }));
  add('おでかけ: 地図のダンジョンを押すとダンジョンが開く', map == 4 && r.ov && r.od, `地図の場所 ${map}個、ダンジョン画面${r.od ? 'あり' : 'なし'}`);
  // 町を歩く: ジムをタップするとキャラが道を歩き、着いたらジムの受付が開く
  await page.evaluate(() => { $('ov').hidden = true; tab = null; setTab('tr'); }); await sleep(400);
  const p0 = await page.evaluate(() => [TW.m, TW.last == twP('center').m.home, $('twme').style.left]);
  await page.click('.omap [data-m="gym"]'); await sleep(600);
  const mid = await page.evaluate(() => ({ mv: TW.q.length > 0 && $('twme').classList.contains('mv'), x: $('twme').style.left, gy: !$('ogy').hidden }));
  await page.waitForFunction(() => !$('ogy').hidden, null, { timeout: 8000 }).catch(() => {});
  const G = await page.evaluate(() => ({ gy: !$('ogy').hidden, at: TW.last == twP('center').m.gym, nm: document.querySelector('.twn').textContent }));
  add('おでかけ: ジムをタップするとキャラが歩いて、着いたらジムの受付が開く', p0[0] == 'center' && p0[1] && mid.mv && mid.x != p0[2] && !mid.gy && G.gy && G.at && G.nm == '中央の町',
    `はじめ ${p0[0]}・広場${p0[1] ? 'に立つ' : 'でない'} → 0.6秒後 ${mid.mv ? '歩いている' : '止まっている'}(${p0[2]}→${mid.x})→ 着いて受付${G.gy ? 'が開いた' : 'が開かない'}・入口${G.at ? 'に立つ' : 'でない'}`);
  await page.evaluate(() => { $('ov').hidden = true; tab = 'tr'; render(); });
  // 修行場の受付(ナミガル): 相手を選ぶ/説明/やめる。やめると「またな」と言ってから閉じる。相手を選ぶで対戦相手えらびへ
  await page.evaluate(() => { $('ov').hidden = true; S.stam = 10; S.wins = 4; if (tab != 'tr') setTab('tr'); }); await sleep(400);
  await page.evaluate(() => mapGo('bt')); await sleep(300);
  const T = await page.evaluate(async () => { const w = ms => new Promise(r => setTimeout(r, ms)), r = { v: !$('otr').hidden, b: [...$('otr').querySelectorAll('button')].map(b => b.textContent), t: $('otr').innerText, au: AU.cur(), alt: ($('otr').querySelector('.gyfa') || {}).alt || '' };
    $('trx').click(); r.bye = $('otr').innerText; await w(1300); r.cl = $('ov').hidden; trEntry(); $('trgo').click(); r.oe = !$('oe').hidden; $('ov').hidden = true; return r; });
  add('おでかけ: 修行場の受付は 相手を選ぶ/説明/やめる', T.v && T.b.length == 3 && /^相手を選ぶ/.test(T.b[0]) && T.b[1] == '説明' && T.b[2] == 'やめる' && /第5戦/.test(T.t) && /次はボス戦/.test(T.t) && T.au == 'train' && /ナミガル/.test(T.alt) && /またな/.test(T.bye) && T.cl && T.oe,
    `ボタン「${T.b.join(' / ')}」・曲 ${T.au}・やめる →「${T.bye.split('\n').pop()}」→ ${T.cl ? '閉じた' : '閉じない'}・相手を選ぶ → ${T.oe ? '対戦相手えらび' : '開かない'}`);
  // すごろくの位置合わせ(テストメニュー): タップで曲がり角が増え、「ここは板」5つで保存 → すごろくの板がその位置になる
  await page.evaluate(() => { $('ov').hidden = true; if (tab != 'ts') setTab('ts'); }); await sleep(300);
  await page.click('#tsge'); await page.waitForFunction(() => window.DGMAPART); await sleep(200);
  const n0 = await page.evaluate(() => { $('sgec').click(); return document.querySelectorAll('#osge .sgec').length; });
  const pts = [[30, 90, 1], [60, 92, 0], [75, 72, 1], [20, 56, 1], [80, 40, 0], [76, 36, 1], [50, 17, 1]];
  for (const [x, y, pl] of pts) { await page.evaluate(y => { const w = $('sgew'); w.scrollTop = $('sgem').offsetHeight * y / 100 - w.clientHeight / 2; }, y); const m = await page.locator('#sgem').boundingBox(); await page.mouse.click(m.x + m.width * x / 100, m.y + m.height * y / 100); if (pl) await page.click('#sgep'); }
  const E = await page.evaluate(async () => { const r = { n: document.querySelectorAll('#osge .sgec').length, s: $('sges').textContent }; $('sgesv').click();
    r.sv = JSON.parse(localStorage.getItem('walkmon-sgp') || '{}').water; S.dg = null; S.dgCk = 0; save(); sgOpen(); await new Promise(z => setTimeout(z, 200));
    const b = $('osg').querySelector('.sgp[data-f="1"]'); r.pl = [parseFloat(b.style.left), parseFloat(b.style.top)]; r.w1 = sgP('water').w[0].length; $('ov').hidden = true; SG = null; return r; });
  add('設定: すごろくの位置合わせ(タップで角が増え、保存した値がすごろくに使われる)', n0 == 0 && E.n == 7 && /板 5\/5/.test(E.s) && E.sv && E.sv.p.length == 5 && Math.abs(E.pl[0] - 30) < .6 && Math.abs(E.pl[1] - 90) < .6 && E.pl[0] == E.sv.p[0][0] && E.w1 == 1,
    `全部消す → ${n0}個、タップ7回 → ${E.n}個「${E.s}」、保存 → 第1階層の板 ${E.pl.join(',')}%(保存 ${E.sv ? E.sv.p[0].join(',') : 'なし'})`);
  if (errors.length) add('地図テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 進化図: たまご→進化2回で S.route がその順になり、黄色い道もその通り ----------
async function routeCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  await pickEgg(page, 'fire'); await sleep(300);
  const r = await page.evaluate(async () => { const w = ms => new Promise(f => setTimeout(f, ms)), r = { r0: (S.route || []).join() };
    S.st.spd = 300; S.skip += TH[2] + .5 - dNow(); tick(); await w(300);
    r.route = (S.route || []).slice(); r.chr = S.chr; r.stage = S.stage; tab = 'st'; STT = 'shin'; render();
    const X = k => parseFloat(document.querySelector(`.evm[data-k="${k}"]`).style.left).toFixed(2);
    r.paths = [...document.querySelectorAll('.evl.w')].map(p => p.getAttribute('d').match(/^M([\d.]+).*?([\d.]+) [\d.]+$/).slice(1).join('>'));
    r.want = r.route.slice(1).map((k, i) => X(r.route[i]) + '>' + X(k)); return r; });
  add('たまご→進化2回で、S.route と黄色い道がその通りになる', r.r0 == 'fire0' && r.stage == 2 && r.route.join() == ['fire0', 'fire1', r.chr].join() && r.paths.length == 2 && r.want.every(x => r.paths.includes(x)),
    `はじめ[${r.r0}] → [${r.route.join(',')}]・黄色の線${r.paths.length}本${r.want.every(x => r.paths.includes(x)) ? '(道どおり)' : '(ずれ: ' + r.paths.join(' ') + ' / ' + r.want.join(' ') + ')'}`);
  if (errors.length) add('進化の道テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 進化図: 1代目で通った途中の姿は、2代目の進化図でも影にならない(S.met) ----------
async function metCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  await pickEgg(page, 'fire'); await sleep(300);
  const r = await page.evaluate(async () => { const w = ms => new Promise(f => setTimeout(f, ms)), r = {};
    S.st.spd = 300; S.skip += TH[3] + .5 - dNow(); tick(); await w(300); r.r1 = S.route.join();
    newEgg(); await w(200); document.querySelectorAll('.cine').forEach(e => e.remove()); $('ov').hidden = true; CB = 0;
    egSel = 'fire'; pickEgg(); S.name = '2代目'; $('ov').hidden = true; S.st.atk = 300; S.skip += TH[2] + .5 - dNow(); tick(); await w(300);
    r.gen = S.gen; r.r2 = S.route.join(); r.met = S.met.join(); tab = 'st'; STT = 'shin'; render();
    const u = k => { const e = document.querySelector(`.evm[data-k="${k}"]`); return !e || e.classList.contains('unk'); };
    r.mid = r.r1.split(',').filter(k => !r.r2.split(',').includes(k)); r.unk = r.mid.filter(u); r.w = document.querySelectorAll('.evl.w').length; return r; });
  add('1代目で通った途中の姿が、2代目の進化図でも影にならない', r.gen == 2 && r.r1 == 'fire0,fire1,fire3,fire5' && r.r2 == 'fire0,fire1,fire2' && r.mid.length == 2 && !r.unk.length && r.w == 2,
    `1代目[${r.r1}]・2代目[${r.r2}]・met[${r.met}]・1代目だけの姿 ${r.mid.join(',')} ${r.unk.length ? '影: ' + r.unk.join(',') : 'すべて表示'}・黄色の線${r.w}本`);
  if (errors.length) add('育てた姿テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 🔊ボタンが何にも重ならない(ホーム・バトル・ダンジョン・トレーニング) ----------
async function sndCheck(browser, size) {
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  const probe = () => page.evaluate(() => {
    const sb = document.getElementById('snd').getBoundingClientRect(), hit = [];
    const ov = (q, nm) => { if (q.width && q.height && q.left < sb.right - .5 && sb.left < q.right - .5 && q.top < sb.bottom - .5 && sb.top < q.bottom - .5) hit.push(nm); };
    // 全画面の画面が開いているときは、その中だけを見る(下のホームは隠れている)
    const o = document.getElementById('ov'), shown = e => e.getClientRects().length && getComputedStyle(e).visibility != 'hidden' && !e.closest('[hidden]') && (o.hidden || o.contains(e));
    // 枠・ボタン・ゲージなどは箱で、見出しや文字は文字の範囲で調べる
    document.querySelectorAll('button:not(#snd),.arena,.dsc,.hpb,.dpr,.chip,.pill,.emb,.sbar,.sheet,.hud,.blog,.ts,.mach').forEach(e => { if (shown(e)) ov(e.getBoundingClientRect(), e.id || e.className || e.tagName); });
    document.querySelectorAll('h2,.bh b,.bh span,small,p').forEach(e => { if (!shown(e)) return; const r = document.createRange(); r.selectNodeContents(e); [...r.getClientRects()].forEach(q => ov(q, (e.textContent || '').trim().slice(0, 10))); });
    // 🔊が押せる(上に何もかぶっていない)
    const t = document.elementFromPoint(sb.left + sb.width / 2, sb.top + sb.height / 2);
    if (!t || t.id != 'snd') hit.push('🔊の上に別の要素');
    return [...new Set(hit)];
  });
  const R = {};
  const step = async (nm, f, ms = 400) => { await page.evaluate(f, k); await sleep(ms); R[nm] = await probe(); };
  await step('ホーム', k => { __T.setup(k, 12); });
  await step('ホーム(夜)', k => { __T.setup(k, 23); });
  await step('トレーニングのタブ', () => setTab('tr'), 600);
  await step('ジムの受付', k => { __T.setup(k, 12); S.tkDay = null; gymOpen(); });
  await step('ジムのメニュー表', () => gymMenu());
  await step('トレーニング中', () => gymGo('atk'), 1500);
  await step('対戦相手えらび', k => { __T.setup(k, 12); S.stam = 10; openBattle(); });
  await step('修行バトル', () => bstart(BT.cands.findIndex(c => !c.boss)));
  await step('技の一覧', () => bmenu(1));
  await step('ダンジョン', k => { __T.setup(k, 12); S.dg = null; openDungeon(); dstop(); });
  const ng = Object.entries(R).filter(([, v]) => v.length).map(([n, v]) => `${n}: ${v.slice(0, 3).join('・')}`);
  if (errors.length) ng.push('コンソールエラー: ' + errors[0]);
  add(`[${size.w}px] 🔊ボタンが何にも重ならない`, !ng.length, ng.length ? ng.join(' / ') : Object.keys(R).join('・') + ' で重ならない');
  await ctx.close();
}
async function fleeCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 4 });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  const vis = id => page.evaluate(id => !document.getElementById('ov').hidden && !document.getElementById(id).hidden, id);
  // 修行バトル: ごほうびなしでホームへ
  const a0 = await page.evaluate(k => { __T.setup(k, 12); S.stam = 10; openBattle(); bstart(BT.cands.findIndex(c => !c.boss)); return { wins: S.wins, st: JSON.stringify(S.st), stam: S.stam }; }, k);
  await sleep(300);
  await page.click('#c4'); await sleep(300);
  const a1 = await page.evaluate(() => ({ wins: S.wins, st: JSON.stringify(S.st), stam: S.stam, ov: document.getElementById('ov').hidden, home: !!document.querySelector('.stage .petw') }));
  const okA = a1.ov && a1.home && a1.wins === a0.wins && a1.st === a0.st && Math.abs(a1.stam - a0.stam) < 0.1;
  add('修行バトルで にげる', okA, okA ? 'ホームに戻った・勝利数も能力も変わらない(ごほうびなし)' : `ホーム${a1.ov ? 'に戻った' : 'に戻らない'}・勝利数 ${a0.wins}→${a1.wins}・能力${a1.st === a0.st ? '同じ' : 'が変わった'}`);
  // 修行バトルのボス: グレーで押せない
  await page.evaluate(() => { bfight(mkEnemy(BOSS, BOSSF2, 1), S.st.hp, null, false); }); await sleep(300);
  const b = await page.evaluate(() => { const d = document.getElementById('c4').disabled; brun(); return { d, ob: !document.getElementById('ob').hidden && !document.getElementById('ov').hidden, g: getComputedStyle(document.getElementById('c4')).filter }; });
  add('ボス戦では にげられない(修行)', b.d && b.ob && /grayscale/.test(b.g), b.d ? 'にげるがグレーで、押してもバトルが続く' : 'にげるが押せる');
  await page.evaluate(() => { BT.busy = 1; document.getElementById('ov').hidden = true; });
  // ダンジョンの通常の敵: にげる(成功率は素早さで決まる)。成功 → 歩く画面に戻る(報酬なし)/失敗 → そのターンは敵の攻撃を受ける
  const FL = await page.evaluate(async k => {
    const w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 400 && !f(); i++) await w(25); return f(); }, $ = id => document.getElementById(id), oR = Math.random, r = {}, oA = window.DAUTO, oL = blg, logs = [];
    blg = t => { logs.push(t); return oL(t); };
    const start = async () => { __T.setup(k, 12); DENC.foe = DENC.trp = 0; window.DAUTO = null; if (DAU) dauto(); S.dg = null; S.dgSteps = 1e6; openDungeon(); dstop(); DG.inc = { atk: 4 }; devent('foe'); await until(() => !$('ob').hidden && BT && BT.dun && !BT.busy && !$('c4').disabled); };
    await start(); r.label = $('c4').textContent; const one = v => { let n = 0; Math.random = () => n++ ? oR() : v; };
    one(0); $('c4').click(); await until(() => !$('od').hidden); Math.random = oR; await w(300);
    r.ok = { od: !$('od').hidden, or: !$('or').hidden, m: $('odm').textContent, inc: DG.inc.atk, walk: DG.run && !DG.pause }; dstop(); clearInterval(DG.iv); DG.run = 0;
    await start(); BT.php = BT.pmax = 99999; const hp0 = BT.php; one(.999); $('c4').click(); await until(() => !BT.busy); Math.random = oR;
    r.ng = { log: $('blog').textContent, all: logs.join(' / '), ob: !$('ob').hidden, turn: BT.turn, hp: hp0 - BT.php, en: BT.en.n }; BT.busy = 1; clearInterval(DG.iv); DG.run = 0; $('ov').hidden = true; window.DAUTO = oA; blg = oL; return r;
  }, k);
  add('ダンジョン: にげるに成功すると、歩く画面に戻って歩きつづける(報酬なし)', FL.ok.od && !FL.ok.or && /うまく逃げきった/.test(FL.ok.m) && FL.ok.inc == 4 && FL.ok.walk && /成功 \d+%/.test(FL.label),
    `ボタン「${FL.label}」→ ${FL.ok.od ? '歩く画面' : '戻らない'}「${FL.ok.m}」・獲得 攻撃+${FL.ok.inc}のまま・${FL.ok.walk ? '歩きだした' : '止まったまま'}`);
  add('ダンジョン: にげるに失敗すると、そのターンは敵の攻撃を受ける', FL.ng.ob && FL.ng.turn == 1 && /にげられなかった/.test(FL.ng.all) && new RegExp(FL.ng.en + '(の|は)').test(FL.ng.all.split('にげられなかった')[1] || ''),
    `「${FL.ng.all.slice(-60)}」・HP-${FL.ng.hp}・バトル${FL.ng.ob ? 'つづく' : '終わった'}`);
  // ダンジョンのボス: グレーで押せない
  await page.evaluate(k => { __T.setup(k, 12); S.dg = null; openDungeon(); dstop(); DG.fl = 4; dnext(); }, k);
  await page.waitForFunction(() => !document.getElementById('ob').hidden && BT && BT.en.boss, null, { timeout: 15000 });
  const c = await page.evaluate(() => { const d = document.getElementById('c4').disabled; brun(); return { d, ob: !document.getElementById('ob').hidden, run: DG.run }; });
  add('ボス戦では にげられない(ダンジョン)', c.d && c.ob && c.run, c.d ? 'にげるがグレーで、押してもバトルが続く' : 'にげるが押せる');
  await page.evaluate(() => { clearInterval(DG.iv); DG.run = 0; BT.busy = 1; });
  if (errors.length) add('にげるテスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 6. 修行バトル・ダンジョンを自動で回す ----------
// ---------- MP: 技で減り、ターン・ぼうぎょでは回復しない。MP0の通常攻撃はいつでも使える ----------
async function mpCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 8 });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  const R = await page.evaluate(async k => {
    __T.setup(k, 12); S.stam = 10; S.wins = 0; S.st.mp = 10; openBattle(); bstart(0); BT.en.hp = BT.en.max = 1e6; BT.php = BT.pmax = 1e6; BT.mp = 5;
    const s = Object.assign({}, setSk()[0], { mp: 2, acc: 100 });
    await bturn({ k: 'sk', s }); const a = BT.mp;
    await bturn({ k: 'g' }); const g = BT.mp;
    BT.mp = 0; bmenu(1); const na = document.getElementById('bna'), dis = na.disabled, gray = [...document.querySelectorAll('#skl .sk2')].every(b => b.disabled); bmenu(0);
    const h0 = BT.en.hp, ob = blg, L = []; blg = t => { L.push(t); return ob(t); }; na.click(); await new Promise(r => { const f = () => BT.busy ? setTimeout(f, 30) : r(); f(); });
    blg = ob; return { a, g, dis, gray, hit: BT.en.hp < h0 || L.some(t => /ミス/.test(t)), end: BT.mp, plus: /\+/.test(document.getElementById('phv').textContent), c2: document.getElementById('c2').textContent };
  }, k);
  add('MP0の通常攻撃がいつでも使え、ターンでMPが回復しない', R.a == 3 && R.g == 3 && !R.dis && R.gray && R.hit && R.end == 0 && !R.plus && !/MP/.test(R.c2),
    `MP5 → 消費2の技 ${R.a} → ぼうぎょ ${R.g}・MP0で通常攻撃 ${R.dis ? '押せない' : '使えた'}(MP${R.end})・技は${R.gray ? 'グレー' : 'グレーでない'}・「+」表示${R.plus ? 'あり' : 'なし'}・ぼうぎょ「${R.c2}」`);
  if (errors.length) add('MPテストのエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
// ---------- 相性: 火の技で風の敵に1.5倍、水の敵に0.7倍 ----------
async function affCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 8 });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  const R = await page.evaluate(async k => {
    __T.setup(k, 12); S.stam = 10; S.wins = 0; openBattle(); bstart(0);
    const s = known().find(x => x.at == 'fire'), r = {}, rn = Math.random; Math.random = () => .5;
    for (const a of ['wind', 'water', 'earth']) {
      const c = SPR[a].find(x => x.g == 3); Object.assign(BT.en, { sp: c.k, hp: 1e6, max: 1e6, ch: 0, gd: 0, spd: 0, def: 0, mdef: 0, fx: {} }); BT.fx = {}; Object.assign(BT.st, { atk: 200, matk: 200 }); BT.php = BT.pmax = 1e6; BT.mp = 99; BT.lg = [];
      const h0 = BT.en.hp, ob = blg, L = []; blg = t => { L.push(t); return ob(t); }; await bturn({ k: 'sk', s }); blg = ob; r[a] = { d: h0 - BT.en.hp, log: L.filter(t => t.includes(s.n + '! ')).join(' ') };
    }
    Math.random = rn; r.base = Math.round(dmg(s, BT.st, BT.en)); return r;
  }, k);
  const x = a => R[a].d / R.earth.d;
  add('火の技で風の敵に1.5倍、水の敵に0.7倍', Math.abs(x('wind') - 1.5) < .02 && Math.abs(x('water') - .7) < .02 && /こうかばつぐん/.test(R.wind.log) && /いまひとつ/.test(R.water.log) && !/こうかばつぐん|いまひとつ/.test(R.earth.log),
    `土 ${R.earth.d} → 風 ${R.wind.d}(×${x('wind').toFixed(2)})・水 ${R.water.d}(×${x('water').toFixed(2)})、表示 ${/こうかばつぐん/.test(R.wind.log) ? 'ばつぐん○' : 'ばつぐん×'} ${/いまひとつ/.test(R.water.log) ? 'いまひとつ○' : 'いまひとつ×'}`);
  if (errors.length) add('相性テストのエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
// ---------- 技の効果: 攻撃+30%は3ターンで切れる・バリアシールドでダメージ半分 ----------
async function skFxCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 8 });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  const R = await page.evaluate(async k => {
    __T.setup(k, 12); S.stam = 10; S.wins = 0; openBattle(); bstart(0); const r = {}, sk = n => SKD.find(x => x.n == n), ob = blg, L = [];
    BT.en.hp = BT.en.max = 1e6; BT.php = BT.pmax = 1e6; BT.mp = 99; blg = t => { L.push(t); return ob(t); };
    const a0 = est(sdP()).atk; r.t = [];
    await bturn({ k: 'sk', s: sk('ドラゴンハウル') }); r.up = est(sdP()).atk / a0; r.t.push(BT.fx.upatk && BT.fx.upatk.t);
    await bturn({ k: 'g' }); r.t.push(BT.fx.upatk && BT.fx.upatk.t);
    await bturn({ k: 'g' }); r.t.push(BT.fx.upatk ? BT.fx.upatk.t : 0); r.after = est(sdP()).atk / a0; r.msg = L.some(t => /攻撃アップが切れた/.test(t));
    // バリア: 敵の同じ攻撃を、バリアなし・ありで受ける(乱数は固定)
    const rn = Math.random; Math.random = () => .5; Object.assign(BT.en, { atk: 400, matk: 400 }); BT.fx = {}; BT.guard = 0;
    const hit = async () => { const h = BT.php; await useSk(sdE(), sdP(), NATK(null)); return h - BT.php; };
    r.d0 = await hit(); await useSk(sdP(), sdE(), sk('バリアシールド')); r.bar = BT.fx.bar && BT.fx.bar.t; r.d1 = await hit();
    // 防御が敵の攻撃よりずっと高くても、攻撃の DMIN(2割)は通る(1にならない)
    r.ico = document.getElementById('pfx').textContent;
    Object.assign(BT.en, { atk: 50, matk: 50 }); BT.fx = {}; BT.guard = 0; BT.st.def = BT.st.mdef = 1e5; r.d2 = await hit(); r.w2 = dmg({ k: 'b', pw: 1 }, BT.en, BT.st) * EDM;
    Math.random = rn; blg = ob; return r;
  }, k);
  add('攻撃+30%が3ターンで切れる', Math.abs(R.up - 1.3) < .01 && R.t.join() == '2,1,0' && Math.abs(R.after - 1) < .01 && R.msg,
    `攻撃 ×${R.up.toFixed(2)}、残りターン ${R.t.join('→')}、切れたあと ×${R.after.toFixed(2)}、「切れた」表示${R.msg ? 'あり' : 'なし'}`);
  add('バリアシールドでダメージが半分になる', R.bar == 2 && Math.abs(R.d1 / R.d0 - .5) < .02 && /🔰2/.test(R.ico),
    `バリアなし ${R.d0} → あり ${R.d1}(×${(R.d1 / R.d0).toFixed(2)})、残り${R.bar}ターン、アイコン「${R.ico}」`);
  add('防御が敵の攻撃より高くても、ダメージが1にならない', R.d2 > 1 && R.d2 >= R.w2 * .5 && R.d2 <= R.w2 * 2, `敵の攻撃50・防御10万 → ${R.d2}ダメージ(攻撃の2割の目安 ${Math.round(R.w2)})`);
  if (errors.length) add('効果テストのエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
// ---------- 必殺技: レベル5の火でやけど ----------
async function burnCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 8 });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  const R = await page.evaluate(async k => {
    __T.setup(k, 12); S.stam = 10; S.wins = 0; S.spLv = 5; openBattle(); bstart(0); const r = { at: myAt() };
    BT.en.hp = BT.en.max = 10000; BT.php = BT.pmax = 1e6; BT.stock = 1; BT.en.spd = 0; BT.en.fx = {}; const ob = blg, L = []; blg = t => { L.push(t); return ob(t); };
    await bturn({ k: 'sp' }); r.burn = BT.en.fx.burn && { v: BT.en.fx.burn.v, t: BT.en.fx.burn.t }; r.ico = document.getElementById('efx').textContent;
    r.tick = L.find(t => /やけどで/.test(t)) || ''; blg = ob;
    S.spLv = 4; BT.stock = 1; BT.en.fx = {}; BT.busy = 0; await bturn({ k: 'sp' }); r.none = !BT.en.fx.burn; return r;
  }, k);
  add('レベル5の火の必殺技でやけどがかかる', R.at == 'fire' && R.burn && R.burn.v == .05 && R.burn.t == 2 && /🔥2/.test(R.ico) && /やけどで500のダメージ/.test(R.tick) && R.none,
    `やけど ${R.burn ? R.burn.v * 100 + '%・残り' + R.burn.t + 'ターン' : 'なし'}・アイコン「${R.ico}」・「${R.tick}」・Lv4では${R.none ? 'かからない' : 'かかる'}`);
  if (errors.length) add('やけどテストのエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
// ---------- ボスのためる大技: 次のターンの攻撃が3倍・ぼうぎょで半分 ----------
// トレーニングジム: パワーで攻撃だけが上がりスタミナが3減る / 今日のスペシャルは1日1回でスタミナを使わない
// ---------- なつき度(なでる・おねだり)と食べ物 ----------
async function natCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  await page.evaluate(() => { __T.setup('fire1', 12); S.cr.hu = 0; S.nd = { d: Math.floor(dNow()), n: 0, a: null }; save(); render(); });
  // なでる: キャラの上で指を左右に動かす
  const rub = async () => {
    const b = await page.evaluate(() => { const r = document.querySelector('.stage .pet .pm').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    await page.mouse.move(b[0], b[1]); await page.mouse.down();
    for (const dx of [40, -40, 40, -40]) await page.mouse.move(b[0] + dx, b[1], { steps: 4 });
    await page.mouse.up(); await sleep(500);
  };
  const n0 = await page.evaluate(() => S.nt || 0);
  await rub();
  const n1 = await page.evaluate(() => S.nt || 0);
  await page.evaluate(() => { S.nd.a = { k: 'pat', t: dNow() }; render(); });
  const bub = await page.evaluate(() => (document.querySelector('.petw .ndb') || {}).textContent || '');
  await rub();
  const P = await page.evaluate(() => ({ nt: S.nt, a: S.nd.a, hud: (document.querySelector('.ntv') || {}).textContent || '' }));
  add('なでる・おねだりでなつき度が上がる', n0 == 0 && n1 == 1 && /なでて/.test(bub) && P.nt == 7 && !P.a && /なつき/.test(P.hud),
    `なでる 0→${n1}、おねだり「${bub}」→ ${P.nt}(期待7)、ホーム「${P.hud}」`);
  // 食べ物: ヒダマ(fire1)は好物=ほのおトマト。いも(ふつう)は防御+3、トマト(好物)は攻撃+3×1.5
  const F = await page.evaluate(async () => {
    const w = () => new Promise(r => { const t = setInterval(() => { if (!CB) { clearInterval(t); r(); } }, 50); });
    S.items = { ftom: 1, fimo: 1 }; S.nt = 0; save(); render();
    const a0 = S.st.atk, d0 = S.st.def, r = { like: [fdLike('fimo'), fdLike('ftom')], kn0: fdKn('ftom') };
    feed('fimo'); await w(); r.def = S.st.def - d0; r.nt1 = S.nt;
    feed('ftom'); await w(); r.atk = S.st.atk - a0; r.nt2 = S.nt; r.left = S.items.ftom; r.kn = fdKn('ftom'); r.hu = S.cr.hu; return r;
  });
  add('食べ物で決まった能力が上がり、好物は1.5倍', F.like[0] == 0 && F.like[1] == 1 && F.def == 2 && F.atk == 3 && F.nt1 == 1 && F.nt2 == 4 && F.left == 0 && !F.kn0 && F.kn && F.hu == 2,
    `いも 防御+${F.def}・なつき${F.nt1}、トマト(好物) 攻撃+${F.atk}(期待3)・なつき${F.nt2}(期待4)、好物${F.kn0 ? '最初から' : '?→'}${F.kn ? '分かった' : '?'}、おなか${F.hu}`);
  if (errors.length) add('なつき度テスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- ひとこと: タップでしゃべり、なつき度でセリフが変わる ----------
async function talkCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  await page.evaluate(() => { __T.setup('fire4', 12); S.nt = 0; S.nd = { d: Math.floor(dNow()), n: 3, a: null }; save(); render(); });
  const b = await page.evaluate(() => { const r = document.querySelector('.stage .pet .pm').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  await page.mouse.click(b[0], b[1]); await sleep(200);
  const r = await page.evaluate(() => {
    const t = (document.querySelector('.stage .petw .tkb') || {}).textContent || '', T = HKT[S.type], o = { t, nt: S.nt, type: S.type };
    S.nt = 0; o.lo = [0, 1, 2, 3, 4, 5].map(() => tkPick('nat')); S.nt = 100; o.hi = [0, 1, 2, 3, 4, 5].map(() => tkPick('nat'));
    o.okLo = o.lo.every(x => T.nat0.split('|').includes(x)); o.okHi = o.hi.every(x => (T.nat3 + '|' + T.nat2).split('|').includes(x)); o.rep = o.lo.some((x, i) => i && x == o.lo[i - 1]); return o;
  });
  add('タップでしゃべり、なつき度でセリフが変わる', r.t.length > 1 && r.nt === 0 && r.okLo && r.okHi && !r.rep && !r.lo.some(x => r.hi.includes(x)),
    `タップ「${r.t}」(なつき度 ${r.nt} のまま)/♥0「${r.lo[0]}」・♥5「${r.hi[0]}」${r.rep ? '・同じセリフが続いた' : ''}`);
  if (errors.length) add('ひとことテスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- 食べたときのセリフ: トマトでお肉用のセリフが出ない ----------
async function yumCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const r = await page.evaluate(async () => {
    __T.setup('fire4', 12); const w = () => new Promise(f => { const t = setInterval(() => { if (!CB) { clearInterval(t); f(); } }, 50); });
    const o = { lk: fdLike('ftom'), L: [] }; let b = null; const ob = new MutationObserver(() => { const e = document.querySelector('.yumb'); if (e && e !== b) { b = e; o.L.push(e.textContent); } });
    ob.observe(document.body, { childList: true, subtree: true });
    for (let i = 0; i < 6; i++) { S.cr.hu = 0; S.items = { ftom: 1 }; save(); render(); feed('ftom'); await w(); }
    ob.disconnect(); o.ok = YUMF.ftom.concat(YUMC); o.meat = YUM.filter(t => !YUMC.includes(t)); return o;
  });
  const bad = r.L.filter(t => !r.ok.includes(t)), meat = r.L.filter(t => r.meat.includes(t)), rep = r.L.some((t, i) => i && t == r.L[i - 1]);
  add('トマトを食べたとき、お肉用のセリフが出ない', r.lk === 0 && r.L.length === 6 && !bad.length && !meat.length && !rep,
    `セリフ ${r.L.join(' / ')}${bad.length ? '(トマト以外: ' + bad.join(',') + ')' : ''}${rep ? '・同じセリフが続いた' : ''}`);
  if (errors.length) add('食べたときのセリフのテスト中のコンソールエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}

// ---------- おもちゃ・模様替え: 買った飾りを置くと保存される/拡大しても枠からはみ出さない ----------
async function decoCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  await page.evaluate(() => { __T.setup('fire4', 12); S.coin = 3000; save(); render(); });
  // ショップで買う → 持ち物の「かざり」→ 模様替え → 下から置く → 指で動かす → 完了
  await page.evaluate(() => { shopOpen(); });
  await page.click('#shbuy'); await page.click('.shr.dcs[data-dc="tent"]'); await page.click('#shok');
  await page.click('#shx'); await sleep(1200);
  await page.click('.care button[aria-label="持ち物"]'); await page.click('.itt button[data-t="dc"]'); await page.click('#dcgo'); await sleep(200);
  await page.click('.dctray button[data-k="tent"]'); await sleep(100);
  const x0 = await page.evaluate(() => S.deco.pl[0].x);
  const bb = await (await page.$('.stage .dco')).boundingBox();
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await page.mouse.down();
  await page.mouse.move(bb.x + bb.width / 2 - 60, bb.y + bb.height / 2, { steps: 4 }); await page.mouse.up();
  await page.click('.dcbar button[data-t="ok"]'); await sleep(100);
  const sv = await page.evaluate(() => { const d = JSON.parse(localStorage.getItem('walkmon-v1')).deco; return { own: d.own, pl: d.pl, coin: S.coin }; });
  await page.reload(); await page.waitForFunction(() => typeof S !== 'undefined' && window.SPR); await sleep(300);
  const after = await page.evaluate(() => ({ n: document.querySelectorAll('.stage .dco').length, zone: document.querySelectorAll('.dzn,.dcbar,.dctray').length }));
  const p0 = sv.pl[0] || {};
  add('模様替え: 買った飾りを置くと保存される', Object.keys(sv.own).join() == 'tent' && sv.coin == 3000 - 400 && sv.pl.length == 1 && p0.i == 'tent' && p0.x < x0 - .1 && after.n == 1 && after.zone == 0,
    `持っている ${Object.keys(sv.own).join(',')}・🪙${sv.coin}・置いた ${sv.pl.map(o => o.i + '(x' + o.x.toFixed(2) + '←' + x0.toFixed(2) + ')').join(',')}・読み直して ${after.n}個・枠とボタン ${after.zone}`);
  // 2本指で大きく広げても、大きさの上限(DCS)を超えず、下のはしは置ける範囲(手前〜奥)に残る。飾りは勝手に配られない
  const R = await page.evaluate(async () => {
    S.deco.own.flower = 1; S.deco.own.ball = 1; DEC = { t: 'mv', sel: -1 }; render();
    dcAdd('flower'); dcAdd('ball'); const out = [];
    for (const n of [0, 1]) {
      DEC.sel = n; render();
      const e = document.querySelector(`.stage .dco[data-n="${n}"]`), r = e.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, s0 = S.deco.pl[n].s;
      const f = (t, id, x, y) => e.dispatchEvent(new PointerEvent(t, { pointerId: id, clientX: x, clientY: y, bubbles: true, isPrimary: id == 1 }));
      f('pointerdown', 1, cx - 5, cy); f('pointerdown', 2, cx + 5, cy);
      for (let k = 1; k <= 12; k++) { f('pointermove', 1, cx - 5 - k * 30, cy - k * 20); f('pointermove', 2, cx + 5 + k * 30, cy + k * 20); }
      f('pointerup', 1, 0, 0); f('pointerup', 2, 0, 0);
      const q = document.querySelector(`.stage .dco[data-n="${n}"]`).getBoundingClientRect(), lo = document.querySelector('.dzn.dzf').getBoundingClientRect().bottom, hi = document.querySelector('.dzn.dzb').getBoundingClientRect().top;
      out.push({ i: S.deco.pl[n].i, s0, s: S.deco.pl[n].s, in: S.deco.pl[n].s <= DCS[1] && q.bottom <= lo + 1 && q.bottom >= hi - 1 });
    }
    DEC = null; render(); return out;
  });
  add('模様替え: 2本指で拡大しても上限と置ける範囲を守る', R.every(r => r.in && r.s > r.s0 * 1.2) && !errors.length,
    R.map(r => `${r.i} ×${r.s0.toFixed(2)}→×${r.s.toFixed(2)} ${r.in ? '範囲の中' : '範囲の外'}`).join('・') + (errors.length ? ' / ' + errors.slice(0, 2).join(' / ') : ''));
  await ctx.close();
}

// ---------- 日記・アルバム: 寝ると日記が1件増える/進化するとアルバムに1ページ増える ----------
async function diaryCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const R = await page.evaluate(async () => {
    __T.setup('fire4', 12); const o = { d0: (S.dia || []).length };
    lgAdd('fl', 5); const [sl] = sched(S.stage); goHour(sl, '夜になった…'); goHour(sl + 1, '');
    o.d1 = S.dia.length; o.t = S.dia[0] && S.dia[0].t.join('/');
    // 進化(2体の影は1体目を選んだことにする)
    const a0 = (S.alb || []).length, n = nextChr(); if (n && n.ch) S.evPick = n.ch[0];
    S.born -= (TH[S.stage + 1] - dNow() + .05) * 864e5; tick(); await new Promise(r => setTimeout(r, 50));
    const A = S.alb || [], a = A[A.length - 1] || {}; o.a = [a0, A.length, a.k, a.c == S.chr, (a.t || []).length, S.stage];
    bkOpen(); bkTab('al'); o.ph = !!document.querySelector('#obk .alph .phs .alpet') && /進化した/.test(document.querySelector('#obk h3').textContent); bkClose();
    return o;
  });
  add('日記: 寝ると日記が1件増える(1晩に1件)', R.d0 == 0 && R.d1 == 1 && /5/.test(R.t), `日記 ${R.d0}→${R.d1}件「${R.t}」`);
  add('アルバム: 進化するとアルバムに1ページ増える', R.a[1] == R.a[0] + 1 && R.a[2] == 'evo' && R.a[3] && R.a[4] == 2 && R.a[5] == 4 && R.ph && !errors.length,
    `ページ ${R.a[0]}→${R.a[1]}(${R.a[2]}・言葉${R.a[4]}行・段階${R.a[5]})・写真${R.ph ? 'あり' : 'なし'}` + (errors.length ? ' / ' + errors.slice(0, 2).join(' / ') : ''));
  await ctx.close();
}

async function gymCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const R = await page.evaluate(async () => {
    const w = ms => new Promise(r => setTimeout(r, ms)), $ = id => document.getElementById(id), r = {};
    // 1回のトレーニング: 結果の画面が出るまで待つ。長押しは1回だけ(3段目がいっぱいになるところで離す)
    const play = async k => {
      const st0 = Object.assign({}, S.st), s0 = S.stam; gymOpen(); r.rc = r.rc || !$('ogy').hidden && /トレーニングを選ぶ/.test($('ogy').innerText); $('gysel').click();
      const menu = $('ogy').innerText; gymGo(k); for (let i = 0; i < 100 && !$('gyb') && !$('gyc'); i++) await w(30);
      if (k == 'atk') { await w(1400); const b = $('gyb'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await w(PWS * 3000 + 60); b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); }
      // マジック: 光った魔法陣を順に覚えて、「いまだ!」になったら0.15秒ごとに同じ順でタップ(上手な人の速さ)。ゲームが終わるまで正解し続ける
      if (k == 'matk') { const bs = [...$('gyc').querySelectorAll('button')], seen = []; const mo = new MutationObserver(ms => ms.forEach(m => { if (m.target.classList.contains('on') && !(m.oldValue || '').includes(' on')) seen.push(bs.indexOf(m.target)); }));
        bs.forEach(b => mo.observe(b, { attributes: true, attributeFilter: ['class'], attributeOldValue: true }));
        while ($('gysy') && !/フィニッシュ/.test($('gysy').textContent)) { if ($('gysy').textContent == 'いまだ!' && seen.length) { const q = seen.splice(0); for (const x of q) { bs[x].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await w(150); } } await w(10); }
        mo.disconnect(); }
      for (let i = 0; i < 600 && $('or').hidden; i++) await w(25);
      const out = { up: Object.keys(st0).filter(x => S.st[x] != st0[x]), add: S.st[k] - st0[k], ds: s0 - S.stam, menu, res: $('or').innerText }; $('ov').hidden = true; return out;
    };
    __T.setup(SPR.fire.find(c => c.g == 3).k, 12);
    S.tkDay = null; S.stam = 8; r.sp = await play('def'); r.sp.day = S.tkDay == Math.floor(gDay()); r.sp.can = tkCan();
    S.stam = 8; r.pw = await play('atk');
    S.stam = 8; r.mg = await play('matk');
    return r;
  });
  const P = R.pw, Q = R.sp;
  add('トレーニングジム: パワーで攻撃だけが上がり、スタミナが3減る', R.rc && P.up.join() == 'atk' && P.add > 0 && Math.abs(P.ds - 3) < .05 && !/準備中/.test(P.menu) && /すばらしい|すごいぞ|なかなか|いい調子|まだまだ/.test(P.res),
    `上がった能力 ${P.up.join('・') || 'なし'}(+${P.add})・スタミナ -${P.ds.toFixed(2)}・メニュー「${P.menu.replace(/\n/g, ' ').slice(0, 30)}」`);
  add('トレーニングジム: 今日のスペシャルは1日1回でスタミナを使わない', /今日のスペシャル 1回/.test(Q.menu) && Q.up.join() == 'def' && Math.abs(Q.ds) < .05 && Q.day && !Q.can && /おわり/.test(P.menu) && /スペシャル/.test(Q.res),
    `1回目: 防御+${Q.add}・スタミナ -${Q.ds.toFixed(2)}・2回目のメニュー「${(P.menu.match(/今日のスペシャル[^\n]*/) || [''])[0]}」・スタミナ -${P.ds.toFixed(2)}`);
  add('トレーニングジム: マジックで全部正解するとパーフェクトになる', /パーフェクト/.test(R.mg.res), `結果「${R.mg.res.replace(/\n/g, ' ').slice(0, 80)}」`);
  add('トレーニングジム: マジックで魔攻だけが上がる', R.mg.up.join() == 'matk' && R.mg.add > 0 && Math.abs(R.mg.ds - 3) < .05 && !/準備中/.test(R.mg.menu), `上がった能力 ${R.mg.up.join('・') || 'なし'}(+${R.mg.add})・スタミナ -${R.mg.ds.toFixed(2)}`);
  if (errors.length) add('トレーニングジムのテストのエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
async function bossChgCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 8 });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  const R = await page.evaluate(async k => {
    __T.setup(k, 12); S.stam = 10; S.wins = 4; openBattle(); bstart(2); const E = BT.en, r = { tr: E.tr.slice(), hint: document.getElementById('ehn').textContent };
    // 必殺技の追加効果がほかの数字を変えないよう、水(与えたダメージの回復)のボスにする
    E.tr = ['chg']; E.cd = 99; E.sp = SPR.water.find(c => c.g == 3).k; Object.assign(E, { hp: 1e6, max: 1e6, atk: 400, matk: 400, fx: {} }); Object.assign(BT.st, { spd: 9999 }); BT.php = BT.pmax = 1e7; BT.fx = {};
    const rn = Math.random; Math.random = () => .5; const top = bskSp(E), hit = async f => { const h = BT.php; await f(); return h - BT.php; };
    r.d0 = await hit(() => useSk(sdE(), sdP(), top));
    E.c3 = 1; bupd(); r.glow = document.getElementById('esp').classList.contains('chg');
    r.d1 = await hit(() => bturn({ k: 'sk', s: NATK(null) }));
    E.c3 = 1; E.cd = 99; BT.busy = 0; r.d2 = await hit(() => bturn({ k: 'g' }));
    E.cd = 1; BT.busy = 0; await bturn({ k: 'g' }); r.chg = E.c3 == 1 && document.getElementById('esp').classList.contains('chg');
    Math.random = rn;
    // 階層で技が増える(6〜10階層: 風の①②、①〜③、①〜④、①〜⑤、守護者も①〜⑤)
    r.fl = [6, 7, 8, 9, 10].map(n => { const fp = floorParams(n), be = dgBoss(n), e = bossMod(mkEnemy(be, fp.boss.f, 1), n, fp.boss.strong); return eskills(e).map(x => x.n); });
    // 属性なしの守護者3体: 技は持っている属性の④⑤だけ(①〜③なし)・属性の必殺技も持っている属性から
    const low = new Set(Object.values(BSK).flatMap(T => T.n.slice(0, 3)));
    r.ga = [40, 45, 50].map(n => { const fp = floorParams(n), be = dgBoss(n), e = bossMod(mkEnemy(be, fp.boss.f, 1), n, fp.boss.strong), M = BSKX.ga[be.ga], L = eskills(e), sp = new Set();
      for (let i = 0; i < 30; i++) { e.spa = M[Math.floor(Math.random() * M.length)]; sp.add(bskSp(e).n); }
      return { n, len: L.length, M: M.length, low: L.filter(x => low.has(x.n)).length, own: L.every(x => M.includes(x.at)), sp: [...sp].every(x => M.some(a => BSK[a].n[5] == x)) }; });
    // 封魔の波動: こちらの補助(能力アップ・バリア・カウンター・フルチャージ・毎ターン回復)が全部消え、弱体とボスの強化は残る
    const ob = blg, L2 = []; blg = t => { L2.push(t); return ob(t); };
    BT.fx = { upatk: { v: .3, t: 3 }, upspd: { v: .5, t: 3 }, bar: { v: .5, t: 2 }, ctr: { v: .5, t: 2 }, chg: { v: 2, t: 0 }, regen: { v: .08, t: 3 }, dnatk: { v: .2, t: 3 } };
    E.fx = { upatk: { v: .4, t: 3 } }; const h0 = BT.php; await bFuma(); blg = ob;
    r.fm = { left: Object.keys(BT.fx).join(), boss: Object.keys(E.fx).join(), dmg: h0 - BT.php, msg: L2.some(t => /封魔の波動!/.test(t)) };
    return r;
  }, k);
  add('属性なしの守護者3体が①〜③を使わず、持っている属性の④⑤と必殺技を使う', R.ga.every(x => x.low == 0 && x.len == x.M * 2 && x.own && x.sp),
    R.ga.map(x => `${x.n}階層: ${x.M}属性・技${x.len}個(①〜③ ${x.low}個)${x.own && x.sp ? '' : '・属性ちがいあり'}`).join(' / '));
  add('封魔の波動で、こちらの補助が全部消える(弱体・ボスの強化は残る・ダメージなし)', R.fm.left == 'dnatk' && R.fm.boss == 'upatk' && R.fm.dmg == 0 && R.fm.msg,
    `残った効果: こちら「${R.fm.left}」・ボス「${R.fm.boss}」・ダメージ ${R.fm.dmg}`);
  add('ボスの技が階層で増える(エリアの1階層目は①②、4階層目と守護者は①〜⑤)', R.fl.map(x => x.length).join() == '2,3,4,5,5' && R.fl.every(x => x[0] == 'かぜのやいば') && R.fl[3].join() == R.fl[4].join(),
    R.fl.map((x, i) => `${6 + i}階層: ${x.join('・')}`).join(' / '));
  const x1 = R.d1 / R.d0, x2 = R.d2 / R.d0;
  add('ためたボスの次のターンの必殺技が3倍で、ぼうぎょで半分になる', Math.abs(x1 - 3) < .03 && Math.abs(x2 - 1.5) < .03 && R.glow && R.chg && R.hint.length > 0,
    `ふつう ${R.d0} → ためた次 ${R.d1}(×${x1.toFixed(2)})・ぼうぎょ ${R.d2}(×${x2.toFixed(2)})、ためると光る ${R.glow && R.chg ? 'OK' : 'NG'}、ヒント「${R.hint}」`);
  if (errors.length) add('ボスのテストのエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
// 守護者の必殺技: 本気(HPが半分を切る)のあと1回だけ撃つ。名前を大きく出し、ダメージは最大HPの55%(ぼうぎょで半分)
async function guardSpCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 8 });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 4).k);
  await page.evaluate(k => { __T.setup(k, 12); S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); DG.fl = 5; DG.fire = [0, 0]; DFX.off = 1; window.DAUTO = () => 'go'; dnext(); }, k);
  await page.waitForFunction(() => !document.getElementById('ob').hidden && BT && BT.en.ga && !BT.busy, null, { timeout: 20000 });
  const R = await page.evaluate(async () => {
    const w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 500 && !f(); i++) await w(20); return f(); }, E = BT.en, r = { cut: [], d: [] };
    const ob = new MutationObserver(() => { const c = document.querySelector('.gspc b'); if (c && !r.cut.includes(c.textContent)) r.cut.push(c.textContent); }); ob.observe(document.getElementById('ar'), { childList: true, subtree: true });
    BT.pmax = BT.php = 1e5; BT.fx = {}; BT.st.spd = 0; E.hp = Math.floor(E.max * .45); E.cd = 99; bupd();
    for (let t = 0; t < 4; t++) { await until(() => !BT.busy); const h = BT.php; await bturn({ k: 'g' }); r.d.push(h - BT.php); }
    ob.disconnect(); r.n = [...document.querySelectorAll('#blog *')].filter(e => /天水竜神波で/.test(e.textContent)).length; r.gsd = E.gsd; BT.busy = 1; clearInterval(DG.iv); DG.run = 0; window.DAUTO = null; return r;
  });
  add('守護者が本気のあと必殺技を1回だけ撃つ(名前を大きく出す・最大HPの55%・ぼうぎょで半分)', R.gsd == 1 && R.cut.join() == '天水竜神波' && R.d.filter(x => x == 27500).length == 1,
    `名前「${R.cut.join('・') || 'なし'}」・受けたダメージ ${R.d.join('・')}(最大HP 100000)`);
  if (errors.length) add('守護者の必殺技のエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
// ラスボスの2連戦: 第50階層のハオウリュウは1段階目を倒すと勝利にならず、2段階目(yoko_king.js の gd2 の絵・HP満タン・攻撃 GK2.atk 倍・HPはそのまま)になり、2段階目を倒すと勝利
async function kingCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 8, yoko: 1 });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 4).k);
  await page.evaluate(k => { __T.setup(k, 12); S.dgCk = 50; S.dg = null; DENC.foe = DENC.trp = 0; openDungeon(50); }, k);
  await page.waitForFunction(() => YK && YK.Y && YK.d == 'king', null, { timeout: 20000 });
  await page.evaluate(() => { dstop(); clearInterval(DG.iv); DG.fire = [0, 0]; DFX.off = 1; window.DAUTO = () => 'go'; dnext(); });
  await page.waitForFunction(() => !document.getElementById('ob').hidden && BT && BT.en.ga == 'haouryuu' && !BT.busy, null, { timeout: 20000 });
  const R = await page.evaluate(async () => {
    const w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 500 && !f(); i++) await w(20); return f(); }, E1 = BT.en, r = { a1: E1.atk, k: GK2.atk };
    BT.php = r.p0 = Math.max(1, BT.pmax - 5); BT.busy = 1; E1.hp = 0; bend(1);
    await until(() => BT.en !== E1 && !BT.busy && !document.getElementById('ob').hidden);
    const E2 = BT.en; r.g2 = E2.g2; r.a2 = E2.atk; r.full = E2.hp == E2.max; r.php = BT.php; r.win1 = (S.alb || []).some(a => a.g == 'haouryuu');
    r.img = document.querySelector('#esp img').getAttribute('src') == YOKO.king.gd2[0]; r.sz = getComputedStyle(document.getElementById('ar')).getPropertyValue('--esz').trim();
    BT.busy = 1; E2.hp = 0; bend(1); await until(() => (S.alb || []).some(a => a.g == 'haouryuu'));
    r.win2 = (S.alb || []).some(a => a.g == 'haouryuu'); r.same = BT.en === E2; DG.run = 0; window.DAUTO = null; return r;
  });
  add('ダンジョン: ラスボスは2連戦(1段階目を倒すと gd2 の真の姿・HP満タン・攻撃 GK2.atk 倍・HPそのまま、2段階目を倒して勝利)',
    R.g2 == 1 && !R.win1 && R.full && R.img && R.php == R.p0 && R.a2 == Math.round(R.a1 * R.k) && R.sz == '1.2' && R.win2 && R.same,
    `2段階目 ${R.g2 ? 'OK' : 'NG'}・1段階目で勝利 ${R.win1 ? 'NG' : 'なし'}・絵 ${R.img ? 'gd2' : 'NG'}(×${R.sz})・攻撃 ${R.a1} → ${R.a2}・HP満タン ${R.full ? 'OK' : 'NG'}・プレイヤーHP ${R.p0} → ${R.php}・2段階目で勝利 ${R.win2 ? 'OK' : 'NG'}`);
  if (errors.length) add('ラスボスの2連戦のエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
// 補助技を3つ持つ敵(fire3: 攻撃1・補助3)が、補助だけを使い続けず3ターンに少なくとも2回は攻撃する
async function enemySupCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 8 });
  const R = await page.evaluate(async () => {
    __T.setup(SPR.fire.find(c => c.g == 3).k, 12); S.stam = 10; S.wins = 0; openBattle(); bstart(0); const E = BT.en;
    Object.assign(E, { sp: 'fire3', ty: eTy('fire3') || 'dra', hp: 1e7, max: 1e7, fx: {} }); BT.php = BT.pmax = 1e9;
    const nSup = eskills(E).filter(x => SUPK.includes(x.k)).length, log = [], oU = useSk;
    useSk = function (A, D, s) { if (A.w == 'e') log.push(SUPK.includes(s.k) ? 's' : 'a'); return oU.apply(this, arguments); };
    const rn = Math.random; Math.random = () => .5;
    for (let i = 0; i < 12; i++) { BT.busy = 0; await bturn({ k: 'g' }); }
    Math.random = rn; useSk = oU; return { nSup, log: log.join('') };
  });
  let ok = R.nSup >= 3 && R.log.length >= 9;
  for (let i = 0; i + 3 <= R.log.length; i++) if ([...R.log.slice(i, i + 3)].filter(c => c == 'a').length < 2) ok = false;
  add('補助技3つの敵が、3ターンに少なくとも2回は攻撃する', ok, `補助技${R.nSup}つ・敵の行動 ${R.log}(a=攻撃 s=補助・弱体)`);
  if (errors.length) add('補助技の敵のテストのエラー', false, errors.slice(0, 3).join(' / '));
  await ctx.close();
}
async function battleCheck(browser) {
  const SPEED = 8;
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: SPEED });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  await page.evaluate(k => __T.setup(k, 12), k);
  // 突然のイベント(ランダムエンカウント)は、決まった動きを見るテストでは止める(ダンジョンの通しの前に戻す)
  await page.evaluate(() => { window.__E0 = Object.assign({}, DENC); DENC.foe = DENC.trp = 0; });
  // ボス戦(手動操作の戦い)はテスト側で自動でコマンドを選ぶ
  await page.evaluate(() => setInterval(() => {
    const $ = id => document.getElementById(id);
    if (!window.__noClick && !$('ov').hidden && !$('ob').hidden && BT && BT.en && !BT.auto && !BT.busy && !$('c0').disabled) bturn(autoPick());
  }, 40));
  const N = FULL ? 15 : 3, stuck = [];
  let win = 0, bossN = 0, bossWin = 0;
  for (let i = 0; i < N; i++) {
    const r0 = await page.evaluate(() => {
      S.stam = 10; openBattle();
      const k = Math.max(0, BT.cands.findIndex(c => c.boss)), e = BT.cands[k];
      S.stam -= 3; bfight(mkEnemy(e, e.f, e.boss), S.st.hp, null, true);
      return { boss: !!e.boss, wins: S.wins };
    });
    try {
      await page.waitForSelector('#or:not([hidden])', { timeout: 60000 });
    } catch (e) { stuck.push(`${i + 1}戦目`); await page.evaluate(() => { document.getElementById('ov').hidden = true; }); continue; }
    const w = await page.evaluate(w0 => S.wins > w0, r0.wins);
    screenTexts.push(['バトル結果', await page.evaluate(() => document.body.innerText)]);
    if (w) win++;
    if (r0.boss) { bossN++; if (w) bossWin++; }
    await page.click('#or button.ok');
  }
  await page.evaluate(() => { window.__noClick = true; });
  add('修行バトル 自動' + N + '戦', !stuck.length,
    (stuck.length ? `止まった: ${stuck.join('、')}。` : '全戦 最後まで終了。') + `勝ち ${win}/${N}、ボス勝率 ${bossN ? bossWin + '/' + bossN : '(ボス戦なし)'}`);
  // ダンジョンの一人称視点: 層ごとの色・奥に見える敵・なめらかさ
  const V = await page.evaluate(async () => {
    const fr = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    DPAL.forEach(P => { if (P) DVL[P.d] = 2; }); window.DGVIEW = {}; window.CVVIEW = {}; // 通路の絵を読まず、コードで描く通路(dcave)で測る
    S.dg = null; openDungeon(); dstop();
    const avg = () => { const c = document.getElementById('dcv'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; } const n = d.length / 4; return [r / n, g / n, b / n].map(Math.round); };
    const cols = [];
    DG.fl = 1; DG.pg = 5; DG.evs = [{ at: 19, k: 'box', done: 1 }]; for (let i = 0; i < 5; i++) await fr(); // 入った直後の画面が落ち着くまで待つ
    for (const fl of [1, 6, 11, 16, 21, 3, 26]) { DG.fl = fl; DG.pg = 5; DG.evs = [{ at: 19, k: 'box', done: 1 }]; await fr(); cols.push(avg()); }
    DG.fl = 1; window.__pal = [1, 3, 5, 6, 26, 50].map(n => floorParams(n).pal).join(','); window.__a6 = DPAL[floorParams(6).pal].n;
    DG.fl = 6; DG.evs = [{ at: 60, k: 'foe', done: 0 }];
    const ws = [];
    for (const pg of [20, 40, 55, 59.8]) { DG.pg = pg; await fr(); const im = document.querySelector('#dob img'); ws.push(im ? im.getBoundingClientRect().width : 0); }
    const en = DG.evs[0].en, sp = en && Object.values(SPR).flat().find(x => x.k == en.sp), im0 = document.querySelector('#dob img');
    const okSrc = !!(im0 && sp && im0.src == sp.u), pet = !!document.querySelector('#od .dpet, #od .pet');
    // そのまま進めてイベントを起こす: 出現の演出のあと、見えていたのと同じ敵とバトルになる(バトルには入らない)
    const oF = bfight; let fe = null; bfight = e => { fe = e; }; dgo();
    await new Promise(r => { const t = setInterval(() => { if (fe) { clearInterval(t); r(); } }, 5); setTimeout(r, 40000); });
    const same = !!(fe && sp && fe.sp == sp.k), dw = 0;
    clearInterval(DG.iv); await new Promise(r => setTimeout(r, 300)); bfight = oF;
    // 一歩ずつ進む: 1歩=DSTEP.pg(1)進んで止まり、イベントの位置でちょうど止まる
    const oD = devent; let at = null; devent = () => { at = DG.pg; };
    DG.run = 1; DG.pause = 0; DG.fl = 1; DG.pg = 0; DG.sk = null; DG.evs = [{ at: 5, k: 'box', done: 0 }];
    const lands = [], iv = setInterval(() => { dtick(); if (DG.sk == DSN() && lands[lands.length - 1] !== +DG.pg.toFixed(2)) lands.push(+DG.pg.toFixed(2)); }, 50);
    await new Promise(r => { const t = setInterval(() => { if (at != null) { clearInterval(t); r(); } }, 10); setTimeout(r, 8000); });
    clearInterval(iv); devent = oD; DG.run = 0;
    // 歩いているときの描画回数
    DG.run = 1; DG.pause = 0; DG.fl = 1; DG.pg = 0; DG.evs = [{ at: 99, k: 'box', done: 0 }]; dview();
    const tk = setInterval(() => { DG.pg = Math.min(98, DG.pg + .75); }, 50);
    await new Promise(r => setTimeout(r, 300)); const n0 = DGV.n, t0 = performance.now();
    await new Promise(r => setTimeout(r, 1500)); const fps = (DGV.n - n0) / ((performance.now() - t0) / 1000);
    clearInterval(tk); DG.run = 0;
    return { cols, ws, okSrc, pet, same, dw, fps, lands, at, step: DSTEP.pg };
  });
  // イベントの絵: 絵文字ではなくドット絵(コードで描いた画像)。近づくとき・目の前に来たとき・階段・たき火
  const EV = await page.evaluate(async () => {
    const fr = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))), bad = [], seen = [];
    const emo = el => /\p{Extended_Pictographic}/u.test(el.textContent);
    const ok = (el, where) => { const d = el && el.querySelector('.dpx'); if (!d) { bad.push(where + ': ドット絵がない'); return; }
      const cs = getComputedStyle(d), r = d.getBoundingClientRect();
      if (!/^url\("data:image\/png/.test(cs.backgroundImage)) bad.push(where + ': 画像でない');
      if (!/^(pixelated|crisp-edges)$/.test(cs.imageRendering)) bad.push(where + ': ぼやける');
      if (!r.width || !r.height) bad.push(where + ': 大きさ0');
      if (emo(el)) bad.push(where + ': 絵文字がある');
      el.querySelectorAll('.dpx').forEach(x => seen.push(x.dataset.k)); };
    const oA = window.DAUTO; window.DAUTO = o => o[0].k;
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); await fr();
    for (const k of ['box', 'spr', 'trp', 'shr']) { DG.fl = 6; DG.pg = 20; DG.evs = [{ at: 30, k, done: 0, gold: false }]; await fr(); ok(document.querySelector('#dob .dobj'), k + 'が近づく') }
    DG.evs = []; DG.pg = 90; await fr(); ok(document.querySelector('#dob .dstr'), '階段');
    const oR = Math.random;
    for (const [k, m] of [['spr'], ['trp'], ['shr'], ['box', .9], ['box', .05]]) {
      if (m != null) Math.random = () => m;
      const pr = devent(k, { gold: false }); ok(document.getElementById('dev'), k + 'が目の前');
      if (m != null) { for (let i = 0; i < 200 && !document.querySelector('#dev .dpx[data-k="open"],#dev .dpx[data-k="mimic"]'); i++) await new Promise(r => setTimeout(r, 20)); Math.random = oR; ok(document.getElementById('dev'), m < .2 ? 'ミミック' : '開いた宝箱'); }
      await pr; dstop();
    }
    const oF = bfight; let bc = 0; bfight = () => { bc = 1; }; DG.run = 1; DG.fl = 4; dnext(); ok(document.getElementById('dev'), 'ボス前のたき火');
    for (let i = 0; i < 300 && !bc; i++) await new Promise(r => setTimeout(r, 40)); bfight = oF; DG.run = 0; window.DAUTO = oA;
    return { bad, seen: [...new Set(seen)] };
  });
  add('ダンジョン: イベントの絵が絵文字でなくドット絵', !EV.bad.length && ['box', 'open', 'fx', 'mimic', 'spr', 'trp', 'shr', 'stair', 'fire'].every(k => EV.seen.includes(k)),
    EV.bad.length ? EV.bad.slice(0, 4).join('、') : `出てきた絵: ${EV.seen.join('・')}`);
  const cd = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  const AFL = [1, 6, 11, 16, 21], dup = []; V.cols.slice(0, 5).forEach((a, i) => V.cols.slice(0, 5).forEach((b, j) => { if (i < j && cd(a, b) < 15) dup.push(`${AFL[i]}階層と${AFL[j]}階層`); }));
  const pal = await page.evaluate(() => window.__pal), same = pal == '1,1,1,2,6,10' && cd(V.cols[0], V.cols[5]) < 45;
  add('ダンジョン: 5階層ごとのエリアで色が変わる(同じエリアは同じ色・10エリア)', !dup.length && same, (dup.length ? `似ている: ${dup.join('、')} / ` : '') + AFL.map((f, i) => `${f}階層 rgb(${V.cols[i]})`).join(' / ') + `、色の番号(1,3,5,6,26,50階層) ${pal}、3階層 rgb(${V.cols[5]})・26階層 rgb(${V.cols[6]})`);
  const a6 = await page.evaluate(() => window.__a6), c6 = V.cols[1];
  add('ダンジョン: 6階層は風の遺跡の色になる', a6 == '風の遺跡' && c6[1] > c6[0] && c6[1] > c6[2] && cd(c6, V.cols[0]) >= 15, `6階層: ${a6}、rgb(${c6})`);
  const grow = V.ws.every((w, i) => w > 0 && (i == 0 || w > V.ws[i - 1]));
  add('ダンジョン: 敵イベントの前に、奥に敵が見えて近づくほど大きくなる(同じ敵とバトル)', grow && V.okSrc && V.same && !V.pet,
    `幅 ${V.ws.map(Math.round).join('→')}px、ドット絵${V.okSrc ? '一致' : '不一致'}、出てきた敵${V.same ? '同じ' : 'ちがう'}${V.pet ? '、自分のキャラが映っている' : ''}`);
  add('ダンジョン: 一歩ずつ進み、イベントの位置でちょうど止まる', V.at === 5 && V.step == 1 && V.lands.join() == '1,2,3,4,5', `止まった位置 ${V.lands.join('→')}、イベント ${V.at}`);
  add('ダンジョン: 描画が30fps以上', V.fps >= 30, `${Math.round(V.fps)}fps`);
  // ダンジョンの音: 入るとダンジョンBGM・出るとホーム。ふつうの敵はバトルBGMで終わると戻る。魔王戦は たき火 → 魔王戦の曲 → 結果
  const AUR = await page.evaluate(async () => {
    AU.init(); const w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 300 && !f(); i++) await w(40); return f(); };
    const r = {}; S.dg = null; openDungeon(); r.in = AU.cur(); const o0 = window.__osc; await w(1600); r.osc = window.__osc - o0;
    dstop(); clearInterval(DG.iv); window.__b0 = BT; devent('foe'); await until(() => BT !== window.__b0 && BT.en && !BT.en.boss && !document.getElementById('ob').hidden); r.foe = AU.cur();
    BT.busy = 1; await BT.dun(1, {}, BT.php); r.back = AU.cur(); dstop(); dend(3); r.out = AU.cur();
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); window.__b0 = BT; DG.fl = 4; dnext(); r.fire = AU.cur();
    await until(() => BT !== window.__b0 && BT.en && BT.en.boss && !document.getElementById('ob').hidden); r.boss = AU.cur(); const o1 = window.__osc; await w(1600); r.bosc = window.__osc - o1;
    const oA = window.DAUTO; BT.busy = 1; window.DAUTO = (o, kind) => kind == 'back' ? 'yes' : 'back'; bend(1); await until(() => !document.getElementById('od').hidden && document.getElementById('brs').hidden); r.end = AU.cur(); await until(() => !document.getElementById('or').hidden); r.out2 = AU.cur(); window.DAUTO = oA; document.getElementById('ov').hidden = true; return r;
  });
  add('ダンジョンに入るとダンジョンBGMになり、出るとホームに戻る(動作確認のみ・聞こえ方は未確認)', AUR.in == 'dun' && AUR.osc > 0 && AUR.foe == 'train' && AUR.back == 'dun' && AUR.out == 'home',
    `入る ${AUR.in}(${AUR.osc}音)→ 敵とのバトル ${AUR.foe} → 戻る ${AUR.back} → 出る ${AUR.out}`);
  add('魔王戦でBGMが切り替わる(動作確認のみ・聞こえ方は未確認)', AUR.fire == 'fire' && AUR.boss == 'boss' && AUR.bosc > 0 && AUR.end == 'dun' && AUR.out2 == 'home',
    `たき火 ${AUR.fire} → 魔王戦 ${AUR.boss}(${AUR.bosc}音)→ 勝って次の階層 ${AUR.end} → 帰る ${AUR.out2}`);
  // ダンジョンのMP: HPと同じく持ち越す。階段・泉で回復、たき火で全回復。修行バトルは毎戦最大
  const MP = await page.evaluate(async () => {
    const w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 300 && !f(); i++) await w(40); return f(); },
      ob = () => !document.getElementById('ob').hidden, r = {};
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); r.mx = S.st.mp; r.start = DG.mp; r.top = document.getElementById('odhv').textContent;
    window.__b0 = BT; devent('foe'); await until(() => BT !== window.__b0 && BT.en && ob() && !BT.busy); r.b1 = BT.mp;
    // 1戦目: 一番MPを使う技を1回使ってから勝ったことにする
    const s = known().filter(x => x.mp > 0 && x.mp <= BT.mp).sort((a, b) => b.mp - a.mp)[0] || Object.assign({}, known()[0], { mp: 3 });
    BT.en.hp = 99999; BT.php = 9999; await bturn({ k: 'sk', s }); r.e1 = BT.mp;
    BT.busy = 1; bend(1); r.d1 = DG.mp; DG.hp = DG.mx; dstop();
    window.__b0 = BT; devent('foe'); await until(() => BT !== window.__b0 && BT.en && ob() && !BT.busy); r.b2 = BT.mp;
    // MPが足りない技はグレー
    BT.mp = 0; bmenu(1); const sk = [...document.querySelectorAll('#skl .sk2')]; r.gray = setSk().every((x, i) => sk[i] && !!sk[i].disabled == (x.mp > 0)); bmenu(0);
    BT.busy = 1; BT.dun(1, {}, DG.mx); dstop();
    // 階段・泉
    r.mmx = DG.mmx; DG.mp = 1; DG.fl = 1; await dclear(); r.st = DG.mp; dstop();
    DG.mp = 1; devent('spr'); r.sp = DG.mp; await w(1700); dstop();
    // ボス前のたき火
    // ボス前のたき火: HP・MPを最大の50%分だけ回復(最大値は超えない)。回復量を表示
    const oF = bfight, oA = window.DAUTO; r.fire = [];
    for (const [h, m] of [[1, 0], [DG.mx - 1, DG.mmx - 1], [DG.mx, DG.mmx]]) {
      let arg = null, gn = ''; bfight = (...a) => { arg = a; }; window.DAUTO = (o, kind) => { gn = document.getElementById('dgn').textContent; return 'go'; };
      DG.run = 1; DG.hp = h; DG.mp = m; DG.fl = 4; DG.fire = null; dnext(); const now = [DG.hp, DG.mp];
      await until(() => arg); r.fire.push({ h, m, hp: now[0], mp: now[1], mx: DG.mx, mmx: DG.mmx, boss: [arg[1], arg[5]], gn: /たき火で回復 HP \+\d+ \/ MP \+\d+/.test(gn) });
    }
    bfight = oF; window.DAUTO = oA; DG.run = 0;
    // 修行バトル: 毎戦最大で始まる
    S.stam = 10; S.wins = 0; openBattle(); bstart(0); r.t1 = BT.mp; BT.mp = 1; BT.busy = 1; S.stam = 10; openBattle(); bstart(0); r.t2 = BT.mp; BT.busy = 1;
    document.getElementById('ov').hidden = true; return r;
  });
  add('ダンジョン: 1戦目の終了MPが2戦目の開始MPと同じ(足りない技はグレー)', MP.start == MP.mx && MP.b1 == MP.mx && MP.e1 < MP.mx && MP.d1 == MP.e1 && MP.b2 == MP.e1 && MP.gray && /MP/.test(MP.top),
    `開始 ${MP.b1}/${MP.mx} → 1戦目終了 ${MP.e1} → 2戦目開始 ${MP.b2}、グレー${MP.gray ? 'OK' : 'NG'}、上の表示「${MP.top}」`);
  const eSt = Math.min(MP.mmx, 1 + Math.round(MP.mmx * .12)), eSp = Math.min(MP.mmx, 1 + Math.round(MP.mmx * .35));
  add('ダンジョン: ボスを倒して次の階層へ・泉でMPが回復する', MP.st == eSt && MP.sp == eSp, `MP1から 次の階層 ${MP.st}(期待${eSt})・泉 ${MP.sp}(期待${eSp})`);
  { const [a, b, c] = MP.fire, half = (v, x) => Math.min(x, v + Math.round(x * .5));
    add('ダンジョン: たき火でHP・MPが最大の50%分だけ回復する(回復量を表示)', a.hp == half(a.h, a.mx) && a.mp == half(a.m, a.mmx) && a.boss[0] == a.hp && a.boss[1] == a.mp && a.gn,
      `HP ${a.h}→${a.hp}/${a.mx}・MP ${a.m}→${a.mp}/${a.mmx}、魔王戦の開始 HP${a.boss[0]}・MP${a.boss[1]}、表示${a.gn ? 'あり' : 'なし'}`);
    add('ダンジョン: たき火の回復は最大値を超えない・満タンでも壊れない', b.hp == b.mx && b.mp == b.mmx && c.hp == c.mx && c.mp == c.mmx && c.gn && c.boss[0] == c.mx,
      `満タン-1 → HP ${b.hp}/${b.mx}・MP ${b.mp}/${b.mmx}、満タン → HP ${c.hp}/${c.mx}・MP ${c.mp}/${c.mmx}(+0の表示${c.gn ? 'あり' : 'なし'})`); }
  add('修行バトルは毎戦MPが最大で始まる', MP.t1 == MP.mx && MP.t2 == MP.mx, `1戦目 ${MP.t1}・2戦目 ${MP.t2}(最大 ${MP.mx})`);
  // 選べるイベント: 乱数を固定して、各選択肢の成功・失敗が説明どおりか
  const CH = await page.evaluate(async () => {
    const bad = [], log = [], oR = Math.random, oA = window.DAUTO, sum = o => Object.values(o).reduce((a, b) => a + b, 0);
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv);
    // k: イベント, ev, c: 選ぶキー, r: 乱数, want(前, 後): 期待どおりなら空、ちがえば理由
    const run = async (name, k, ev, c, r, want) => {
      DG.hp = DG.mx; DG.mp = Math.floor(DG.mmx / 2); const b = { hp: DG.hp, mp: DG.mp, inc: Object.assign({}, DG.inc) };
      let shown = null; window.DAUTO = o => { shown = o; return c; }; Math.random = () => r;
      try { await devent(k, ev); } finally { Math.random = oR; }
      const a = { hp: DG.hp, mp: DG.mp, inc: Object.assign({}, DG.inc) }, d = {}; for (const x in a.inc) if (a.inc[x] != (b.inc[x] || 0)) d[x] = a.inc[x] - (b.inc[x] || 0);
      const why = want({ dhp: a.hp - b.hp, dmp: a.mp - b.mp, d, shown });
      if (why) bad.push(name + ': ' + why); else log.push(name); dstop();
    };
    const mx = () => DG.mx, mm = () => DG.mmx;
    // 宝箱(ふつう: ミミック10% HP-16% / コインかアイテム、豪華: ミミック35% HP-24% / コインかアイテム、やめる: 何もなし)。アイテムは乱数がコインの確率(CNF.boxP)以上のとき
    S.items = {};
    for (const [g, mi, hp] of DBOX.map((b, i) => [!!i, b.mi, b.hp])) {
      const nm = g ? '豪華な宝箱' : '宝箱';
      await run(nm + '・開ける→ミミック', 'box', { gold: g }, 'open', mi - .01, x => x.dhp == -Math.round(mx() * hp) && !Object.keys(x.d).length ? '' : `HP${x.dhp}・能力${JSON.stringify(x.d)}`);
      const n0 = sum(S.items);
      await run(nm + '・開ける→アイテム', 'box', { gold: g }, 'open', Math.max(mi, CNF.boxP) + .01, x => x.dhp == 0 && !Object.keys(x.d).length && sum(S.items) == n0 + 1 ? '' : `HP${x.dhp}・能力${JSON.stringify(x.d)}・持ち物${JSON.stringify(S.items)}`);
      await run(nm + '・やめる', 'box', { gold: g }, 'no', .01, x => x.dhp == 0 && !Object.keys(x.d).length ? '' : `HP${x.dhp}・能力${JSON.stringify(x.d)}`);
    }
    // 罠(避ける=素早さ・解除する=魔攻 の成功率は 能力/(能力+定数)、20〜90%。耐える=必ずダメージ+防御・魔防)
    const P = S.st, l = Math.max(1, Math.round(DG.mx * DTRAP * (1 - Math.min(.6, (P.def + P.mdef) / 80)))), pa = dtrp(P.spd), pb = dtrp(P.matk);
    const rate = (x, i, p) => { const m = x.shown && x.shown[i].s.match(/(\d+)%/); if (!m || +m[1] != Math.round(p * 100)) return `表示${m ? m[1] : '?'}%・計算${Math.round(p * 100)}%`; return ''; };
    // 表示の%のすぐ下・すぐ上の乱数で、成功・失敗が分かれる(=表示が実際と一致)
    await run('罠・避ける→成功', 'trp', null, 'dodge', Math.round(pa * 100) / 100 - .006, x => rate(x, 0, pa) || (x.dhp == 0 && sum(x.d) == GR('spd', 1) && x.d.spd ? '' : `HP${x.dhp}・能力${JSON.stringify(x.d)}`));
    await run('罠・避ける→失敗', 'trp', null, 'dodge', Math.round(pa * 100) / 100 + .006, x => x.dhp == -l && !Object.keys(x.d).length ? '' : `HP${x.dhp}(期待-${l})・能力${JSON.stringify(x.d)}`);
    await run('罠・解除する→成功', 'trp', null, 'undo', Math.round(pb * 100) / 100 - .006, x => rate(x, 1, pb) || (x.dhp == 0 && x.dmp == Math.min(mm() - Math.floor(mm() / 2), Math.round(mm() * .1)) && x.d.matk && Object.keys(x.d).length == 1 ? '' : `HP${x.dhp}・MP${x.dmp}・能力${JSON.stringify(x.d)}`));
    await run('罠・解除する→失敗', 'trp', null, 'undo', Math.round(pb * 100) / 100 + .006, x => x.dhp == -Math.round(l * 1.3) && !Object.keys(x.d).length ? '' : `HP${x.dhp}(期待-${Math.round(l * 1.3)})・能力${JSON.stringify(x.d)}`);
    await run('罠・耐える', 'trp', null, 'bear', .01, x => x.dhp == -l && x.d.def && x.d.mdef && Object.keys(x.d).length == 2 ? '' : `HP${x.dhp}・能力${JSON.stringify(x.d)}`);
    // 祠(修行する=HP-6%・能力+2、祈る=HP・MP+15%、通り過ぎる=何もなし)
    await run('祠・修行する', 'shr', null, 'train', .5, x => x.dhp == -Math.round(mx() * .06) && Object.keys(x.d).length == 1 && sum(x.d) == GR(Object.keys(x.d)[0], 2) ? '' : `HP${x.dhp}・能力${JSON.stringify(x.d)}`);
    DG.hp = 1; await run('祠・祈る', 'shr', null, 'pray', .5, x => x.dhp == 0 && x.dmp == Math.min(mm() - Math.floor(mm() / 2), Math.round(mm() * .15)) && !Object.keys(x.d).length ? '' : `MP${x.dmp}・能力${JSON.stringify(x.d)}`);
    { const hp0 = Math.max(1, DG.mx - Math.round(DG.mx * .15) - 3); DG.hp = hp0; window.DAUTO = () => 'pray'; await devent('shr'); if (DG.hp != hp0 + Math.round(DG.mx * .15)) bad.push(`祠・祈る: HP ${hp0}→${DG.hp}`); dstop(); }
    await run('祠・通り過ぎる', 'shr', null, 'pass', .5, x => x.dhp == 0 && x.dmp == 0 && !Object.keys(x.d).length ? '' : `HP${x.dhp}・能力${JSON.stringify(x.d)}`);
    // 成功率は20〜90%におさまる
    const st0 = Object.assign({}, S.st); S.st.spd = 1; S.st.matk = 9999; const lo = dtrp(S.st.spd), hi = dtrp(S.st.matk); S.st = st0;
    if (lo != .2 || hi != .9) bad.push(`成功率の範囲 ${lo}〜${hi}`); else log.push('成功率は20〜90%');
    window.DAUTO = oA; DG.run = 0; document.getElementById('ov').hidden = true;
    return { bad, log, pa: Math.round(pa * 100), pb: Math.round(pb * 100), K: DTK[S.stage], stg: S.stage };
  });
  add('ダンジョン: 乱数を固定して、宝箱・罠・祠の各選択肢の成功と失敗が説明どおり', !CH.bad.length, CH.bad.length ? CH.bad.slice(0, 4).join('、') : `${CH.log.length}通りOK(${CH.log.join('、')})`);
  add('ダンジョン: 罠の成功率の表示が実際の計算と一致', ['罠・避ける→成功', '罠・避ける→失敗', '罠・解除する→成功', '罠・解除する→失敗'].every(n => CH.log.includes(n)),
    `段階${CH.stg}(定数${CH.K}): 避ける ${CH.pa}%・解除する ${CH.pb}%。表示の%のすぐ下の乱数で成功、すぐ上で失敗`);
  // 持ち物: 宝箱でアイテムが手に入り、9個で止まる / 歩く画面の「持ち物」で使うとHPが回復して1個減る
  const IT2 = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), oR = Math.random, oA = window.DAUTO, r = {};
    S.dg = null; S.dgSteps = 1e6; openDungeon(); dstop(); clearInterval(DG.iv);
    // ふつうの宝箱・乱数0.5 → ミミックでなく、薬草40%のあとの魔力の欠片
    S.items = { shard: 8 }; window.DAUTO = () => 'open'; Math.random = () => .5;
    try { await devent('box', { gold: false }); r.a = S.items.shard; r.m1 = $('odm').textContent; await devent('box', { gold: false }); r.b = S.items.shard; r.m2 = $('odm').textContent; } finally { Math.random = oR; window.DAUTO = oA; }
    dstop(); S.items = { herb: 2 }; DG.hp = 5; DG.pause = 0; $('dbk').hidden = false; await w(50);
    r.vis = getComputedStyle($('dib')).display != 'none'; $('dib').click(); await w(100);
    r.open = !$('dit').hidden; r.stop = !!DG.pause; const it = document.querySelector('#dit .itr[data-k="herb"]'); r.txt = it && it.textContent;
    r.h0 = DG.hp; it.click(); await w(50); r.h1 = DG.hp; r.n = S.items.herb; r.want = 5 + Math.max(1, Math.round(DG.mx * .1));
    DG.hp = DG.mx; itList(); r.gray = document.querySelector('#dit .itr[data-k="herb"]').disabled;
    $('itc').click(); await w(100); r.closed = $('dit').hidden; r.walk = !DG.pause;
    DG.run = 0; clearInterval(DG.iv); $('ov').hidden = true; return r;
  });
  add('ダンジョン: 宝箱でアイテムが手に入り、9個で止まる', IT2.a == 9 && IT2.b == 9 && /魔力の欠片を手に入れた/.test(IT2.m1) && /持ちきれない/.test(IT2.m2), `8個→${IT2.a}個「${IT2.m1}」→${IT2.b}個「${IT2.m2}」`);
  add('ダンジョン: 持ち物で薬草を使うとHPが回復して1個減る(満タンはグレー・閉じると歩く)', IT2.vis && IT2.open && IT2.stop && IT2.h1 == IT2.want && IT2.n == 1 && IT2.gray && IT2.closed && IT2.walk,
    `ボタン${IT2.vis ? 'あり' : 'なし'}・開くと${IT2.stop ? '止まる' : '止まらない'}、HP ${IT2.h0}→${IT2.h1}(期待${IT2.want})・薬草 2→${IT2.n}、満タンで${IT2.gray ? 'グレー' : '押せる'}、閉じると${IT2.walk ? '歩く' : '止まったまま'}`);
  // チップ: 戦闘中だけ能力が上がり、戦闘後に戻る / 同じ種類は1戦闘に1回まで(使ったらグレー)
  const CP = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 300 && !f(); i++) await w(40); return f(); },
      q = s => document.querySelector(s), oA = window.DAUTO, oN = window.__noClick, r = {};
    window.__noClick = 1; if (DAU) dauto(); S.dg = null; S.dgSteps = 1e6; openDungeon(); dstop(); clearInterval(DG.iv);
    const fight = async () => { DG.hp = DG.mx; devent('foe', {}); await until(() => !$('ob').hidden && BT && BT.dun && !BT.busy && !$('c5').disabled); };
    const chipTab = async () => { $('c5').click(); await w(50); r.tab0 = q('#dit .itt .on').dataset.t; q('#dit .itt [data-t="ch"]').click(); await w(30); return q('#dit .itr[data-k="catk"]'); };
    const win = async () => { window.DAUTO = () => 'go'; bend(1); await until(() => $('brn')); r.after = BT.st.atk; r.pmax = BT.pmax; $('brn').click(); await w(100); dstop(); clearInterval(DG.iv); };
    S.items = { catk: 3, herb: 1 }; r.base = S.st.atk; r.want = r.base + Math.max(1, Math.round(r.base * .2));
    try {
      await fight(); r.t0 = BT.turn; (await chipTab()).click(); await until(() => !BT.busy);
      r.in = BT.st.atk; r.turn = BT.turn - r.t0; r.ico = !!q('#pch .ico[data-k="catk"]'); r.n1 = S.items.catk;
      const b2 = await chipTab(); r.gray = b2.disabled; r.txt = b2.textContent; b2.click(); await w(100); r.n2 = S.items.catk; r.t2 = BT.turn; itClose();
      await win(); r.st = S.st.atk;
      await fight(); r.next = BT.st.atk; r.ico2 = !!q('#pch .ico'); r.gray2 = (await chipTab()).disabled; itClose(); await win();
    } finally { window.DAUTO = oA; window.__noClick = oN; DG.run = 0; $('ov').hidden = true; }
    return r;
  });
  add('ダンジョン: 攻撃チップで戦闘中だけ攻撃が20%上がり、戦闘後に戻る', CP.tab0 == 'hp' && CP.in == CP.want && CP.turn == 1 && CP.ico && CP.n1 == 2 && CP.after == CP.st && CP.st == CP.base && CP.next == CP.base && !CP.ico2,
    `最初のタブ${CP.tab0}、攻撃 ${CP.base}→戦闘中${CP.in}(期待${CP.want})・${CP.turn}ターン使う・アイコン${CP.ico ? 'あり' : 'なし'} → 戦闘後${CP.after}・本体${CP.st}・次の戦闘${CP.next}`);
  add('ダンジョン: 同じ種類のチップは1戦闘に1回まで(グレー・次の戦闘でまた使える)', CP.gray && /使用済み/.test(CP.txt) && CP.n2 == 2 && CP.t2 == CP.t0 + 1 && !CP.gray2,
    `2回目 ${CP.gray ? 'グレー' : '押せる'}「${CP.txt}」・タップ後 ${CP.n2}個、次の戦闘で${CP.gray2 ? 'グレーのまま' : '使える'}`);
  // 普通のボスを倒すと、招待状とスタミナのたね(最大スタミナ+1)。強ボス(5の倍数の階層)はなし
  const BR = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 3000 && !f(); i++) await w(40); return f(); },
      oA = window.DAUTO, oF = bfight, r = {};
    S.stamMax = 10; S.stam = 5; S.items = {}; window.DAUTO = () => 'go';
    bfight = (en, php, dun) => { BT = { en, php, pmax: S.st.hp, st: Object.assign({}, S.st), chip: {}, mp: S.st.mp, turn: 3 }; setTimeout(() => dun(1, {}, php), 50); };
    try {
      for (const fl of [1, 5]) {
        S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); DG.fl = fl; DG.fire = [0, 0]; dnext();
        $('brs').innerHTML = ''; await until(() => $('brs').querySelector('.brg')); const g = $('brs').querySelector('.brg'); r['g' + fl] = g ? g.textContent : '(結果画面なし: ' + $('odm').textContent + ')'; if (!g) continue; $('brn').click(); await until(() => DG.fl == fl + 1); await w(4000); dstop(); clearInterval(DG.iv); DG.run = 0;
        r['m' + fl] = S.stamMax; r['s' + fl] = Math.round(S.stam); r['i' + fl] = (S.items || {}).inv || 0;
      }
    } finally { bfight = oF; window.DAUTO = oA; $('ov').hidden = true; S.gems = {}; S.gemOn = []; }
    return r;
  });
  add('ダンジョン: 普通のボスで招待状とたねが手に入り、最大スタミナが11になる', /コロッセオの招待状/.test(BR.g1) && /スタミナのたね/.test(BR.g1) && BR.i1 == 1 && BR.m1 == 11 && BR.s1 == 6 && BR.i5 == 1 && BR.m5 == 11,
    `第1階層: 獲得「${BR.g1}」・招待状${BR.i1}枚・スタミナ ${BR.s1}/${BR.m1}、第5階層(強ボス): 獲得「${BR.g5}」・招待状${BR.i5}枚・最大${BR.m5}`);
  // 宝玉: 5階層の強ボスで水の宝玉(空きがあれば自動ではめる)→ 薬草の回復量が1.5倍 / 同じ属性の宝玉で全ステータス+10%(ダンジョンだけ)、外すと戻る
  const GM = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 3000 && !f(); i++) await w(40); return f(); },
      oA = window.DAUTO, oF = bfight, r = {};
    S.gems = {}; S.gemOn = []; S.items = {}; window.DAUTO = () => 'go';
    bfight = (en, php, dun) => { BT = { en, php, pmax: S.st.hp, st: Object.assign({}, S.st), chip: {}, mp: S.st.mp, turn: 3 }; setTimeout(() => dun(1, {}, php), 50); };
    try {
      S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); DG.fl = 5; DG.fire = [0, 0]; $('brs').innerHTML = ''; dnext();
      // 守護者: 倒されたときのセリフ → 宝玉が浮かぶ → 宝玉を手に入れた → 結果
      await until(() => $('brs').querySelector('.gfx')); r.fx = $('brs').querySelector('.gfx b').textContent;
      await until(() => $('brs').querySelector('.brg')); r.g = $('brs').querySelector('.brg').textContent; $('brn').click();
      await until(() => DG.fl == 6); await w(4000); dstop(); clearInterval(DG.iv); DG.run = 0;
      r.has = !!S.gems.water; r.on = S.gemOn.join(); r.inv = (S.items || {}).inv || 0;
    } finally { bfight = oF; window.DAUTO = oA; $('ov').hidden = true; }
    // 薬草: 歩く画面で、はめているとき・外したときの回復量
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); S.items = { herb: 3 }; r.mx = DG.mx;
    DG.hp = 1; r.g1 = itUse('herb'); r.h1 = DG.hp; S.gemOn = []; DG.hp = 1; r.g0 = itUse('herb'); r.n = S.items.herb;
    r.w1 = Math.max(1, Math.round(r.mx * .1 * 1.5)); r.w0 = Math.max(1, Math.round(r.mx * .1));
    // 同じ属性: 子の属性(一時的に水)の宝玉をはめる → ダンジョンだけ全ステータス+10%、外すと戻る
    const a0 = S.attr, st = Object.assign({}, S.st), want = {}; for (const k in st) want[k] = Math.round(st[k] * 1.1);
    S.attr = 'water'; S.gemOn = ['water']; r.same = JSON.stringify(dgSt()) == JSON.stringify(want); openDungeon(); dstop(); clearInterval(DG.iv); r.mxS = DG.mx; r.wantMx = want.hp;
    bfight(mkEnemy(EN[0], 1, 0), S.st.hp, null, false); r.train = BT.st.atk == st.atk; BT.busy = 1; $('ov').hidden = true;
    S.gemOn = []; r.off = JSON.stringify(dgSt()) == JSON.stringify(st); openDungeon(); dstop(); clearInterval(DG.iv); r.mxOff = DG.mx; r.hp0 = st.hp; DG.run = 0; $('ov').hidden = true;
    S.attr = a0; S.gems = {}; S.gemOn = []; return r;
  });
  add('ダンジョン: 5階層の強ボスで水の宝玉が手に入り、はめると薬草の回復量が1.5倍', /水の宝玉/.test(GM.g) && /水の宝玉を手に入れた/.test(GM.fx) && GM.has && GM.on == 'water' && GM.inv == 0 && GM.g1 == GM.w1 && GM.h1 == 1 + GM.w1 && GM.g0 == GM.w0 && GM.n == 1,
    `獲得「${GM.g}」・演出「${GM.fx}」・はめた宝玉「${GM.on}」・招待状${GM.inv}枚、薬草(最大HP${GM.mx}) はめて+${GM.g1}(期待${GM.w1})・外して+${GM.g0}(期待${GM.w0})`);
  add('ダンジョン: 同じ属性の宝玉で全ステータス+10%、外すと戻る', GM.same && GM.mxS == GM.wantMx && GM.train && GM.off && GM.mxOff == GM.hp0,
    `はめる: 全ステータス${GM.same ? '+10%' : 'ちがう'}・ダンジョンの最大HP ${GM.mxS}(期待${GM.wantMx})・修行バトル${GM.train ? 'は変わらない' : 'も変わった'}、外す: ${GM.off ? '元どおり' : '戻らない'}・最大HP ${GM.mxOff}`);
  // 進むか帰るか: 帰ると獲得がそのままもらえる(階段の前・たき火のあと)
  const BK = await page.evaluate(async () => {
    const w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 300 && !f(); i++) await w(40); return f(); }, oA = window.DAUTO, out = [];
    for (const fl of [1, 4]) {
      S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); DG.inc = { atk: 3, def: 2, hp: 5 }; const st0 = Object.assign({}, S.st); let seen = null;
      window.DAUTO = (o, kind) => { if (kind == 'back') return 'yes'; const g = document.getElementById('dgn'); seen = { kind, t: o.map(x => x.t).join('/'), gn: g.hidden ? '' : g.textContent, h: Math.min(...[...document.querySelectorAll('#dcb button')].map(b => b.offsetHeight)) }; return 'back'; };
      DG.fl = fl; dnext(); await until(() => !document.getElementById('or').hidden);
      const em = {}; document.querySelectorAll('#or .gr').forEach(g => { em[g.querySelector('span').textContent.replace(/^\S+\s/, '')] = +g.querySelector('em').textContent.replace('+', ''); });
      const ds = {}; for (const k in S.st) if (S.st[k] != st0[k]) ds[k] = S.st[k] - st0[k];
      out.push({ fl, seen, ds, em, title: document.querySelector('#or .rt').textContent });
      document.getElementById('ov').hidden = true;
    }
    window.DAUTO = oA; return out;
  });
  const bkOk = BK.every(b => b.seen && b.seen.kind == 'path' && /ここまでの獲得/.test(b.seen.gn) && /半分/.test(b.seen.gn) && b.seen.h >= 56 && JSON.stringify(b.ds) == JSON.stringify({ hp: 5, atk: 3, def: 2 }) && b.title == '帰還');
  add('ダンジョン: 進むか帰るかで帰ると、獲得がそのままもらえる', bkOk, BK.map(b => `第${b.fl}階層のたき火のあと: 「${b.seen ? b.seen.t : '選択肢なし'}」→ ${b.title}、増えた能力 ${JSON.stringify(b.ds)}${b.seen && /ここまでの獲得/.test(b.seen.gn) ? '' : '・獲得の表示なし'}`).join(' / '));
  // オート: 無難な選択・進むか帰るかは待つ・バトルの自動/手動・にげる・バトル中の切り替え
  const AT = await page.evaluate(async () => {
    const w = ms => new Promise(r => setTimeout(r, ms)), until = async (f, n = 300) => { for (let i = 0; i < n && !f(); i++) await w(40); return f(); },
      $ = id => document.getElementById(id), oA = window.DAUTO, r = { bad: [] }, setAuto = on => { if (DAU != on) dauto(); };
    window.DAUTO = null; r.init = DAU;
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); setAuto(true);
    // A: 無難ルール。選んだボタンが強調されるまでの時間も見る
    const pick = async (name, k, ev, prep, want) => {
      DG.hp = DG.mx; DG.mp = DG.mmx; const st0 = Object.assign({}, S.st); prep(); const t0 = performance.now(); const pr = devent(k, ev);
      await until(() => document.querySelector('#dcb .pick')); const e = document.querySelector('#dcb .pick'), got = e && e.dataset.k, ms = performance.now() - t0;
      await pr; dstop(); S.st = st0; (got == want && ms >= 100 ? r.ok = (r.ok || []) : r.bad).push(`${name}→${got}${got == want ? '' : '(期待' + want + ')'}`);
    };
    await pick('ふつうの宝箱', 'box', { gold: false }, () => { DG.hp = Math.round(DG.mx * .3); }, 'open');
    await pick('豪華な宝箱・HP60%以上', 'box', { gold: true }, () => { DG.hp = Math.ceil(DG.mx * .6); }, 'open');
    await pick('豪華な宝箱・HP60%未満', 'box', { gold: true }, () => { DG.hp = Math.floor(DG.mx * .6) - 1; }, 'no');
    await pick('罠・素早さが高い', 'trp', null, () => { S.st.spd = 300; S.st.matk = 5; }, 'dodge');
    await pick('罠・魔攻が高い', 'trp', null, () => { S.st.spd = 5; S.st.matk = 300; }, 'undo');
    await pick('罠・同じ', 'trp', null, () => { S.st.spd = 40; S.st.matk = 40; }, 'bear');
    await pick('祠・元気', 'shr', null, () => {}, 'train');
    await pick('祠・HP60%未満', 'shr', null, () => { DG.hp = Math.floor(DG.mx * .6) - 1; }, 'pray');
    await pick('祠・MP60%未満', 'shr', null, () => { DG.mp = Math.floor(DG.mmx * .6) - 1; }, 'pray');
    // B: 進むか帰るかは、オートONでも止まって待つ
    DG.fl = 1; const pn = dclear(); await w(3000); r.wait1 = !$('dch').hidden && DG.fl == 2 && $('dcb').textContent.includes('進む');
    $('dcb').querySelector('[data-k="go"]').click(); await pn; dstop();
    DG.fl = 4; const oF = bfight; let bc = 0; bfight = () => { bc = 1; }; const pb = dnext(); await w(4000); r.wait2 = !$('dch').hidden && !bc && $('dcb').textContent.includes('ボスに挑む');
    $('dcb').querySelector('[data-k="go"]').click(); await until(() => bc); bfight = oF; await pb; DG.run = 0;
    // C: オートONで通常の敵・魔王戦が自動で進む(押さなくてもターンが進む)
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); DG.hp = DG.mx = 99999; window.__b0 = BT; devent('foe');
    await until(() => BT !== window.__b0 && !$('ob').hidden); r.foeAuto = BT.auto; await until(() => $('ob').hidden, 4000); r.foeDone = $('ob').hidden && !$('od').hidden;
    DG.fl = 4; window.DAUTO = (o, kind) => 'go'; window.__b0 = BT; dnext(); await until(() => BT !== window.__b0 && BT.en.boss && !$('ob').hidden);
    // 魔王が1ターンで倒れないように、HPを多くしておく
    BT.en.hp = BT.en.max = 99999; r.bossAuto = BT.auto; await until(() => BT.turn >= 2, 3000); r.bossTurn = BT.turn; BT.busy = 1; BT.auto = false; DG.run = 0; window.DAUTO = null;
    // D・E: オートOFFでは通常の敵でもコマンドが出る。にげるで脱出して獲得はそのまま
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); setAuto(false); DG.inc = { atk: 2 }; window.__b0 = BT; devent('foe');
    await until(() => BT !== window.__b0 && !$('ob').hidden); await w(2500);
    r.manual = { turn: BT.turn, c0: !$('c0').disabled, cmd: $('cmd').style.visibility != 'hidden', bau: !$('bau').hidden && $('bau').textContent.includes('OFF'), c4: !$('c4').disabled };
    const oR = Math.random; let n0 = 0; Math.random = () => n0++ ? oR() : 0; $('c4').click(); await until(() => !$('od').hidden); Math.random = oR; r.flee = { od: !$('od').hidden, d: DG.inc.atk || 0 }; dstop(); clearInterval(DG.iv); DG.run = 0; $('ov').hidden = true;
    // F: バトル中に切り替えても壊れない(ON→進む、OFF→そのターンで止まる、ON→また進む)
    S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); DG.hp = DG.mx = 99999; window.__b0 = BT; devent('foe');
    await until(() => BT !== window.__b0 && !$('ob').hidden); const b = BT; b.en.hp = b.en.max = 99999; await w(1500); const t0 = b.turn;
    dauto(); await until(() => b.turn >= t0 + 2, 3000); dauto(); await until(() => !b.busy); const t1 = b.turn; await w(2500); const t2 = b.turn, en = !$('c0').disabled;
    dauto(); await until(() => b.turn >= t2 + 1, 3000); const t3 = b.turn; b.busy = 1; b.auto = false; DG.run = 0; setAuto(true);
    r.sw = { t0, t1, t2, t3, en, ok: t0 == 0 && t1 >= 2 && t2 == t1 && en && t3 >= t2 + 1 };
    $('ov').hidden = true; window.DAUTO = oA; return r;
  });
  add('オートONで、宝箱・罠・祠の選択が無難ルールどおり(約1秒見せて強調)', !AT.bad.length, AT.bad.length ? AT.bad.join('、') : AT.ok.join('、'));
  add('オートONでも、進むか帰るか・ボスに挑むかは止まって待つ', AT.wait1 && AT.wait2, `ボスを倒したあと ${AT.wait1 ? '待つ' : '待たない'}・たき火のあと ${AT.wait2 ? '待つ' : '待たない'}`);
  add('オートONで通常の敵・魔王戦が自動で進む', AT.foeAuto && AT.foeDone && AT.bossAuto && AT.bossTurn >= 2, `通常の敵 ${AT.foeDone ? '自動で決着' : '止まった'}・魔王戦 ${AT.bossTurn}ターン自動で進行`);
  add('オートOFFで通常の敵でもコマンドが出る', AT.manual.turn == 0 && AT.manual.c0 && AT.manual.cmd && AT.manual.bau, `待ってもターン ${AT.manual.turn}・こうげき${AT.manual.c0 ? '押せる' : '押せない'}・オート表示${AT.manual.bau ? 'OFF' : '?'}`);
  add('ダンジョン中のバトルで にげるが使える(獲得はそのまま)', AT.manual.c4 && AT.flee.od && AT.flee.d == 2, `にげる${AT.manual.c4 ? '押せる' : 'グレー'} → ${AT.flee.od ? '歩く画面' : '戻らない'}・獲得 攻撃+${AT.flee.d}`);
  add('バトル中にオートを切り替えても壊れない', AT.sw.ok, `ON→${AT.sw.t1}ターン目で OFF→待っても${AT.sw.t2}ターン(こうげき${AT.sw.en ? '押せる' : '押せない'})→ON→${AT.sw.t3}ターン`);
  // 分かれ道
  const FK = await page.evaluate(async () => {
    DPAL.forEach(P => { if (P) DVL[P.d] = 2; }); window.DGVIEW = {}; window.CVVIEW = {}; // 通路の絵を読まず、コードで描く通路(dcave)で測る
    const w = ms => new Promise(r => setTimeout(r, ms)), until = async (f, n = 300) => { for (let i = 0; i < n && !f(); i++) await w(40); return f(); },
      $ = id => document.getElementById(id), oA = window.DAUTO, oR = Math.random, r = { bad: [] };
    if (DAU) dauto(); S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv);
    // 1. 配置: 階層の長さ L=歩数÷100。分かれ道は20歩ごと(前後 DFK.jit 歩)に、L 未満の数だけ。ほかのイベント(宝箱・泉・祠)は100歩あたり3〜4個を長さに比例、分かれ道の間(区間に1個まで)
    const cnt = {};
    for (const fl of [1, 2, 3, 6, 11, 21, 31]) for (let n = 0; n < 60; n++) {
      DG.fl = fl; dfloor(); const L = dLen(fl), f = DG.evs.filter(e => e.k == 'frk'), o = DG.evs.filter(e => e.k != 'frk'), nf = Math.floor((L - 1) / 20);
      (cnt[fl] = cnt[fl] || {})[f.length] = (cnt[fl][f.length] || 0) + 1;
      if (f.length != nf) r.bad.push(`${fl}層: 分かれ道${f.length}回(期待${nf})`);
      if (o.length < Math.max(1, Math.round(3 * L / 100)) || o.length > Math.max(1, Math.round(4 * L / 100)) || o.some(e => !['box', 'spr', 'shr'].includes(e.k))) r.bad.push(`${fl}層: ほかのイベント ${o.map(e => e.k)}`);
      const seg = o.map(e => f.filter(x => x.at < e.at).length);
      if (o.some(e => f.some(x => Math.abs(x.at - e.at) < 4) || e.at < 4 || e.at > L - 4) || new Set(seg).size != seg.length) r.bad.push(`${fl}層: ほかのイベントの位置 ${o.map(e => e.at)}`);
      if (f.some((x, i) => !x.p.includes('m') || Math.abs(x.at - 20 * (i + 1)) > DFK.jit)) r.bad.push(`${fl}層: 位置・道 ${f.map(x => Math.round(x.at) + x.p.join(''))}`);
      if (DG.evs.some((e, i) => i && e.at < DG.evs[i - 1].at)) r.bad.push(`${fl}層: 順番`);
    }
    r.cnt = cnt;
    // 何も起きない区間: 1歩ずつ進めて(本物の乱数・配置)、イベントとイベントの間が DENC.quiet 歩をこえないか(200階層ぶん)
    { const E = window.__E0 || DENC, oE = Object.assign({}, DENC); Object.assign(DENC, E, { quiet: oE.quiet }); let mx = 0, forced = 0;
      for (let n = 0; n < 200; n++) { DG.fl = [1, 2, 6, 31][n % 4]; dfloor(); let last = 0; const L = dLen();
        for (let pg = 1; pg <= L; pg++) { DG.pg = pg; const v = DG.evs.find(e => e.at == pg); let hit = pg == L || !!v;
          if (!hit) { const q = pg - DG.le > DENC.quiet, k = denc(); if (k) { hit = true; if (q) forced++; if (k == 'foe') DG.lb = pg; } }
          if (hit) { mx = Math.max(mx, pg - last - 1); last = pg; DG.le = pg; } } }
      Object.assign(DENC, oE); r.quiet = { mx, forced }; if (mx > DENC.quiet) r.bad.push(`何も起きない区間 ${mx}歩`); }
    // 層のイベントの出やすさ(DEVW)どおりか。泉・祠は1層あたり約0.3(分かれ道の先のぶんを足して約0.5)
    { const q = {}; let tot = 0; for (let n = 0; n < 3000; n++) { DG.fl = 6; dfloor(); for (const e of DG.evs) if (e.k != 'frk') { q[e.k] = (q[e.k] || 0) + 1; tot++; } }
      r.evw = DEVW.map(([k, w]) => `${k} ${Math.round((q[k] || 0) / tot * 100)}%(${Math.round(w * 100)}%)`).join('・'); r.heal1 = ((q.spr || 0) + (q.shr || 0)) / 3000;
      if (DEVW.some(([k, w]) => Math.abs((q[k] || 0) / tot - w) > .03) || Math.abs(DEVW.reduce((a, [, w]) => a + w, 0) - 1) > 1e-9) r.bad.push('層のイベントの割合: ' + r.evw); }
    // 2. 画面: 道のボタン(高さ・画面内)と、通路の分かれ(左の道があると左の壁が暗い)
    DG.fl = 2; DG.pg = 50; DG.evs = [{ at: 50, k: 'frk', done: 1, p: ['l', 'm', 'r'] }]; let shown = null; window.DAUTO = null;
    const pr = devent('frk', DG.evs[0]); await until(() => !$('dch').hidden); await w(200);
    const bs = [...document.querySelectorAll('#dcb button')]; r.btn = { t: bs.map(b => b.firstChild.textContent).join('/'), h: Math.min(...bs.map(b => b.offsetHeight)), bottom: Math.max(...bs.map(b => b.getBoundingClientRect().bottom)) <= innerHeight };
    const lum = () => { const c = $('dcv'), x = c.getContext('2d'), y = Math.round(c.height * .45), d = x.getImageData(0, y, Math.round(c.width / 8), Math.round(c.height * .08)).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]; return s / (d.length / 4); };
    const l3 = lum(); DG.fkCur.p = ['m', 'r']; await w(200); const l2 = lum(); DG.fkCur.p = ['l', 'm', 'r']; r.dark = { l3: Math.round(l3), l2: Math.round(l2) };
    // オートOFFは止まって待つ
    await w(2500); r.wait = !$('dch').hidden; window.DAUTO = o => o[0].k; const oP0 = dfkPick; dfkPick = () => 'heal'; bs[1].click(); await pr; dfkPick = oP0; dstop();
    // 3. 重み(4000回)と、強めの敵・罠のすぐあとは出ない
    DG.fkL = null; const fq = {}; for (let n = 0; n < 4000; n++) { const o = dfkPick(); fq[o] = (fq[o] || 0) + 1; }
    const tot = Object.values(DFW).reduce((a, b) => a + b, 0); r.fq = Object.keys(DFW).map(k => `${k} ${Math.round((fq[k] || 0) / 40)}%(${Math.round(DFW[k] / tot * 100)}%)`).join('・');
    if (Object.keys(DFW).some(k => Math.abs((fq[k] || 0) / 4000 - DFW[k] / tot) > .035)) r.bad.push('重みとちがう: ' + r.fq);
    for (const L of ['foe', 'trp']) { DG.fkL = L; for (let n = 0; n < 500; n++) { const o = dfkPick(); if (o == 'foe' || o == 'trp') { r.bad.push(`${L}のあとに${o}`); break; } } }
    // 4. 選んだ先: 回復・宝箱・罠はそのイベント、強めの敵は強さと報酬が倍率どおり、近道は1〜2個飛ばす
    const oP = dfkPick, oF = bfight, oM = mkEnemy; window.DAUTO = o => o[0].k; DG.hp = DG.mx = 9999;
    for (const [o, want] of [['heal', /spr|shr/], ['box', /box/], ['trp', /trp/]]) {
      dfkPick = () => o; let seen = ''; const pe = devent('frk', { p: ['l', 'm'] }); await until(() => { const d = document.querySelector('#dev .dpx'); if (d) seen = d.dataset.k; return d; }); await pe; dstop();
      if (!want.test(seen)) r.bad.push(`${o}→${seen || '何も出ない'}`);
    }
    let fArg = null, cb = null; dfkPick = () => 'foe'; mkEnemy = (en, f, b, B) => { fArg = f; return oM(en, f, b, B); }; bfight = (e, php, dun) => { cb = dun; };
    DG.fl = 3; await devent('frk', { p: ['m', 'r'] }); await until(() => cb); mkEnemy = oM; bfight = oF;
    const atk0 = DG.inc.atk || 0; if (cb) { if (!BT) BT = { mp: DG.mp }; cb(1, { atk: 10 }, DG.hp); } dstop();
    r.foe = { f: fArg, want: floorParams(3).lv * DFS.str, rew: (DG.inc.atk || 0) - atk0, wrew: Math.min(DWMAX, Math.max(1, Math.round(10 * derew(3) * DFS.rew))) };
    if (!cb || Math.abs(r.foe.f - r.foe.want) > 1e-9 || r.foe.rew != r.foe.wrew) r.bad.push(`強めの敵: 倍率${r.foe.f}(期待${r.foe.want})・報酬+${r.foe.rew}(期待+${r.foe.wrew})`);
    // 通常の敵のHPは層ごとの倍率(DEHP)とふつうの敵のHP倍率(DFL.fh。1〜5階層は fh[0])で増え、攻撃力は変わらない。報酬は DEHP の半分だけ増える
    r.hpm = [];
    for (const fl of [1, 2, 3, 4]) {
      let base = null, got = null, cb2 = null; mkEnemy = (en, f, b, B) => { const o = oM(en, f, b, B); base = Object.assign({}, o); return o; }; bfight = (e, php, dun) => { got = e; cb2 = dun; };
      DG.fl = fl; DG.inc = {}; await devent('foe', {}); await until(() => cb2); mkEnemy = oM; bfight = oF;
      if (!BT) BT = { mp: DG.mp }; cb2(1, { atk: 10 }, DG.hp); dstop();
      const wr = Math.min(DWMAX, Math.max(1, Math.round(10 * derew(fl))));
      r.hpm.push(`${fl}層 HP×${(got.max / base.hp).toFixed(2)}・報酬10→${DG.inc.atk}`);
      const wh = Math.round(base.hp * DEHP[fl] * DFL.fh[0]);
      const wa = dAtk(Object.assign({}, base), fl, DEA.foe).atk;
      if (got.max != wh || got.hp != got.max || got.atk != wa || got.def != base.def || DG.inc.atk != wr) r.bad.push(`敵HP: ${fl}層 HP${got.max}(期待${wh})・攻撃${got.atk}(期待${wa})・報酬${DG.inc.atk}(期待${wr})`);
    }
    dfkPick = () => 'short'; r.short = [];
    for (const m of [.7, .3]) {
      DG.pg = 30; DG.evs = [{ at: 30, k: 'frk', done: 1, p: ['l', 'm'] }, { at: 40, k: 'box', done: 0 }, { at: 55, k: 'spr', done: 0 }, { at: 70, k: 'trp', done: 0 }];
      const pe = devent('frk', DG.evs[0]); await until(() => !$('dch').hidden || DG.pg > 30); Math.random = () => m; await pe; Math.random = oR; dstop();
      r.short.push(DG.evs.filter(e => e.done && e.k != 'frk').length + '個飛ばし・進行' + Math.round(DG.pg));
    }
    if (r.short.join() != '1個飛ばし・進行54,2個飛ばし・進行69') r.bad.push('近道: ' + r.short.join('、'));
    dfkPick = oP;
    // 5. オートONは「まっすぐ」を強調して選ぶ
    window.DAUTO = null; dauto(); DG.pg = 50; const t0 = performance.now(), pa = devent('frk', { p: ['l', 'm', 'r'] }); await until(() => document.querySelector('#dcb .pick'));
    const pk = document.querySelector('#dcb .pick'); r.auto = { k: pk && pk.dataset.k, ms: Math.round(performance.now() - t0) }; dfkPick = () => 'short'; await pa; dfkPick = oP; dauto(); dstop();
    // 6. 効果音
    AU.init(); const o0 = window.__osc; AU.sfx('fork'); await w(100); r.snd = window.__osc - o0;
    window.DAUTO = oA; DG.run = 0; document.getElementById('ov').hidden = true; return r;
  });
  add('分かれ道が20歩ごとに階層の長さぶん出る(ほかの配置イベントは100歩あたり3〜4個、分かれ道の間)', !FK.bad.some(x => /層/.test(x)), Object.entries(FK.cnt).map(([fl, c]) => `${fl}層 ${Object.entries(c).map(([n, k]) => n + '回×' + k).join(' ')}`).join(' / ') + (FK.bad.length ? ' / ' + FK.bad.filter(x => /層/.test(x)).slice(0, 2).join('、') : ''));
  add('分かれ道の画面: 通路が分かれて見え、道のボタンが375×667でも収まる', FK.btn.t == '左の道/まっすぐ/右の道' && FK.btn.h >= 44 && FK.btn.bottom && FK.dark.l3 < FK.dark.l2 * .7, `ボタン「${FK.btn.t}」高さ${FK.btn.h}px${FK.btn.bottom ? '' : '・はみ出し'}、左の壁の明るさ 左の道あり${FK.dark.l3}/なし${FK.dark.l2}`);
  add('ダンジョン: 配置イベント(宝箱・泉・祠)の割合が設定どおり', !FK.bad.some(x => /層のイベント/.test(x)), `${FK.evw}、泉・祠 1階層あたり ${FK.heal1.toFixed(2)}`);
  add('ダンジョン: 何も起きない区間が7歩をこえない', FK.quiet && FK.quiet.mx <= 7 && !FK.bad.some(x => /区間/.test(x)), FK.quiet ? `いちばん長い区間 ${FK.quiet.mx}歩(200階層・7歩で必ず出たモンスター ${FK.quiet.forced}回)` : '測れない');
  add('分かれ道の先: 重みどおりで、強めの敵・罠は続かない', !FK.bad.some(x => /重み|のあとに/.test(x)), FK.fq);
  add('分かれ道の先: 回復・宝箱・罠・強めの敵(倍率)・近道が説明どおり', !FK.bad.some(x => /→|強めの敵|近道/.test(x)), `強めの敵 強さ×${FK.foe.f && (FK.foe.f / FK.foe.want * 1.2).toFixed(2)}・報酬 10→${FK.foe.rew}、近道 ${FK.short.join('、')}` + (FK.bad.length ? ' / ' + FK.bad.join('、') : ''));
  add('ダンジョン: 通常の敵のHPが層ごとの倍率で増え、攻撃力は想定の子のHPの割合(DEA)・報酬は半分だけ増える(1つの能力は最大+2)', !FK.bad.some(x => /敵HP/.test(x)), FK.hpm.join('、') + (FK.bad.some(x => /敵HP/.test(x)) ? ' / ' + FK.bad.filter(x => /敵HP/.test(x)).join('、') : ''));
  add('分かれ道: オートONは「まっすぐ」を約1秒見せて選ぶ・オートOFFは止まって待つ', FK.auto.k == 'm' && FK.auto.ms >= 100 && FK.wait, `オートON→${FK.auto.k}(${FK.auto.ms}ms・8倍速)、オートOFF→${FK.wait ? '待つ' : '待たない'}`);
  add('分かれ道の効果音(動作確認のみ・聞こえ方は未確認)', FK.snd > 0, `${FK.snd}音`);
  // ダンジョン: オートONで5回、オートOFF(選択はランダム・コマンドはテストが自動で押す)で2回。毎回1階層から。進むか帰るかは「進む」で、5階層のボスを倒したら帰る
  await page.evaluate(() => { window.__fw = { n: 0, w: 0 }; const oB = bfight;
    bfight = (en, php, dun, ...a) => oB(en, php, dun && !en.boss ? (win, ...b) => { __fw.n++; if (win) __fw.w++; return dun(win, ...b); } : dun, ...a); });
  await page.evaluate(() => Object.assign(DENC, window.__E0));
  const runD = async (on, D) => {
    await page.evaluate(on => { if (DAU != on) dauto(); __fw.n = __fw.w = 0; }, on);
    const dstuck = [], floors = [], secs = []; let clear = 0, reach5 = 0;
    for (let i = 0; i < D; i++) {
      const t0 = Date.now();
      await page.evaluate(() => { const oA = window.DAUTO; window.__oA = window.__oA || oA; window.DAUTO = (o, kind) => kind == 'path' && DG.fl > 5 ? 'back' : window.__oA(o, kind); S.dg = null; openDungeon(); });
      try {
        await page.waitForSelector('#or:not([hidden])', { timeout: 300000 });
      } catch (e) {
        dstuck.push(`${i + 1}回目(${await page.evaluate(() => '第' + DG.fl + '層 ' + document.getElementById('odm').textContent)})`);
        await page.evaluate(() => { clearInterval(DG.iv); DG.run = 0; document.getElementById('ov').hidden = true; });
        continue;
      }
      const r = await page.evaluate(() => ({ fl: DG.fl, t: document.querySelector('#or .rt').textContent }));
      screenTexts.push(['ダンジョン結果', await page.evaluate(() => document.body.innerText)]);
      floors.push(r.fl); secs.push(Math.round((Date.now() - t0) / 1000));
      if (r.fl >= 5) reach5++;
      if (r.fl > 5) clear++;
      await page.click('#or button.ok');
    }
    const fw = await page.evaluate(() => __fw);
    return { dstuck, floors, clear, reach5, fw, txt: (dstuck.length ? `止まった: ${dstuck.join('、')}。` : '全回 最後まで終了。') + `到達階層 ${floors.join(',')}(${secs.join('・')}秒)、5階層の強ボスに勝った ${reach5 ? clear + '/' + reach5 : '(5階層まで行けず)'}、通常の敵 ${fw.w}/${fw.n}勝` };
  };
  // 重いテスト(1回1〜2分): --full のときだけ
  if (FULL) {
    const D = 5, on5 = await runD(true, D);
    add('ダンジョン 自動' + D + '回(オートON)', !on5.dstuck.length, on5.txt);
    await page.evaluate(() => { window.__noClick = false; });
    const off2 = await runD(false, 2);
    add('ダンジョン 2回(オートOFF・選択とコマンドはテストが自動操作)', !off2.dstuck.length, off2.txt);
  }
  // 設定が再読み込みで残る
  const RL = [];
  for (const on of [true, false]) {
    await page.evaluate(on => { if (DAU != on) dauto(); }, on);
    await page.reload(); await page.waitForFunction(() => typeof S !== 'undefined' && window.SPR);
    RL.push(await page.evaluate(() => ({ dau: DAU, cls: document.getElementById('dau').className })));
  }
  add('オートの設定が再読み込みで残る(最初はオフ)', AT.init === false && RL[0].dau === true && /on/.test(RL[0].cls) && RL[1].dau === false && /off/.test(RL[1].cls), `最初 ${AT.init ? 'ON' : 'OFF'}、ON→再読み込み ${RL[0].dau ? 'ON' : 'OFF'}、OFF→再読み込み ${RL[1].dau ? 'ON' : 'OFF'}`);
  add('バトル・ダンジョン中のコンソールエラー', !errors.length, errors.length ? errors.slice(0, 3).join(' / ') : 'エラーなし');
  await ctx.close();
}

// ---------- 7. 古い4段階の言葉 ----------
function oldWordCheck() {
  const found = [];
  for (const [where, txt] of screenTexts)
    for (const w of OLD_WORDS)
      if (txt.includes(w) && !found.some(f => f.w === w)) found.push({ w, where });
  add('古い4段階の言葉が画面にない', !found.length,
    found.length ? found.map(f => `「${f.w}」(${f.where})`).join('、') : `${screenTexts.length}画面を確認、見つからず(${OLD_WORDS.join('/')})`);
}

// ---------- 冒険ダンジョン: 歩数ストック・階層・途中セーブ ----------
async function dgCheck(browser) {
  const size = WIDTHS[0];
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  const W = `const w = ms => new Promise(r => setTimeout(r, ms)), until = async (f, n = 300) => { for (let i = 0; i < n && !f(); i++) await w(40); return f(); }, $ = id => document.getElementById(id);
    window.__E0 = window.__E0 || Object.assign({}, DENC); if (!window.__enc) { DENC.foe = DENC.trp = 0; }`;
  const ev = (src, arg) => page.evaluate(new Function('arg', `return (async () => { ${W} ${src} })()`), arg);
  await page.evaluate(k => __T.setup(k, 12), k);
  // 歩数がSPとダンジョン用に同時に入る(ダンジョン用だけのボタンはSPを増やさない)
  const A = await ev(`const d0 = S.dgSteps = 0, p0 = S.pts; addSteps(1000); const a = { dg: S.dgSteps, sp: S.pts - p0 };
    addDgSteps(500); a.dg2 = S.dgSteps; a.sp2 = S.pts - p0; setTab('ts'); a.btn = [...document.querySelectorAll('button')].some(b => b.textContent == 'ダンジョン歩数+1000'); setTab(null); return a;`);
  add('ダンジョン: 歩数がSPとダンジョン用に同時に入る', A.dg == 1000 && A.sp == 10 && A.dg2 == 1500 && A.sp2 == 10 && A.btn,
    `1000歩 → ダンジョン用 ${A.dg}・SP+${A.sp}、ダンジョン用だけ+500 → ${A.dg2}(SP+${A.sp2})、テストメニューのボタン${A.btn ? 'あり' : 'なし'}`);
  // 敵の見た目(DLOOK): 6〜9階層のボスは風属性の成長体・成熟体(同じキャラが続かない)、11階層のボスは成熟体で👑つき(バトルには入らない)
  const LV = await ev(`const oF = bfight, g = e => Object.values(SPR).flat().find(c => c.k == e.sp), r = { w: [], b11: [] }; bfight = () => {};
    S.dg = null; openDungeon(); dstop(); for (let fl = 6; fl <= 9; fl++) { DG.fl = fl; DG.be = null; const c = g(dbe()); r.w.push(c ? [c.n, c.g, ATR(c.k)] : ['絵なし', 0, '']); }
    DG.fl = 11; for (let n = 0; n < 10; n++) { DG.be = null; const b = dbe(), c = g(b); r.b11.push([c ? c.g : 0, b.n.startsWith('👑 ') && c && b.n == '👑 ' + c.n]); }
    bfight = oF; clearInterval(DG.iv); DG.run = 0; S.dg = null; DG = null; r.nm = ST6; return r;`);
  add('ダンジョン: 6〜9階層のボスがすべて風属性で、成長体・成熟体', LV.w.every(([, x, a]) => a == 'wind' && (x == 2 || x == 3)) && new Set(LV.w.map(([n]) => n)).size == 4, LV.w.map(([n, x]) => n + '(' + (LV.nm[x] || '?') + ')').join('・'));
  add('ダンジョン: 11階層のボスが成熟体(👑つき)', LV.b11.every(([x, n]) => x == 3 && n), `10回: ${[...new Set(LV.b11.map(([x, n]) => (LV.nm[x] || '絵なし') + (n ? '👑' : '・名前NG')))].join('・')}`);
  // 入り口(はじめから)
  const E0 = await ev(`S.dg = null; S.dgSteps = 0; save(); dgEntry(); await w(300); return { t: $('odn').innerText, b: [...$('odn').querySelectorAll('button')].map(b => b.textContent), alt: ($('odn').querySelector('.gyfa') || {}).alt || '' };`);
  await page.screenshot({ path: path.join(OUT, `dungeon-entry-new-${size.w}.png`) });
  // 歩数がないと進まない → 歩数が入ると進む(進んだぶんだけ減る)
  const B = await ev(`openDungeon(); DG.evs = [{ at: 15, k: 'box', done: 0 }]; await w(1500);
    const r = { pg: DG.pg, dns: !$('dns').hidden && $('dns').textContent, bk: !$('dbk').hidden };
    S.dgSteps = 250; await until(() => DG.pg > 0); await w(1500); r.pg2 = DG.pg; r.left = S.dgSteps; r.dns2 = !$('dns').hidden && $('dns').textContent;
    r.top = $('odt').textContent; return r;`);
  await page.screenshot({ path: path.join(OUT, `dungeon-nosteps-${size.w}.png`) });
  add('ダンジョン: 歩数がないと進まない(あと何歩かを表示・帰れる)', B.pg == 0 && /歩数がたまったら進めるよ/.test(B.dns) && /あと100歩/.test(B.dns) && /画面の1歩=100歩/.test(B.dns) && /画面の20歩/.test(B.dns) && B.bk,
    `進み ${B.pg}、表示「${B.dns || 'なし'}」、ひきかえす${B.bk ? 'あり' : 'なし'}`);
  add('ダンジョン: 歩数が入ると進み、進んだぶん減る', B.pg2 == 2 && B.left == 50 && /あと50歩/.test(B.dns2 || ''),
    `1階層で250歩 → 進み ${+B.pg2.toFixed(2)}(画面の2歩)・残り ${B.left}歩・また止まる「${B.dns2 || 'なし'}」・上の表示「${B.top}」`);
  // 6階層(1万歩)では1歩で減る歩数はいつも100(イベントの手前でも)。最後まで歩くとちょうど1万歩(イベントは中身を飛ばして通過)。1階層は1歩20歩
  const P = await ev(`clearInterval(DG.iv); dstop(); const oE = devent, oN = dnext; let end = 0; devent = () => { dgo(); }; dnext = () => { end = 1; };
    S.dgSteps = 1e6; DG.fl = 6; dfloor(); dgo(); const evs = DG.evs.map(e => e.at), d = [], s0 = S.dgSteps; let n = 0;
    for (let i = 0; i < 5000 && !end; i++) { const b = S.dgSteps; dtick(); if (S.dgSteps != b) { d.push(b - S.dgSteps); n++; } }
    const used = s0 - S.dgSteps;
    // 1階層: 1歩で100歩・20歩で階層の終わり
    const end6 = end, d1 = []; end = 0; S.dgSteps = 1e6; DG.fl = 1; dfloor(); DG.evs = []; dgo(); for (let i = 0; i < 600 && !end; i++) { const b = S.dgSteps; dtick(); if (S.dgSteps != b) d1.push(b - S.dgSteps); }
    // 6階層で歩数150 → 1歩だけ進んで止まり、あと50歩
    S.dgSteps = 150; DG.fl = 6; dfloor(); DG.evs = []; dgo(); for (let i = 0; i < 100; i++) dtick();
    const r = { evs, d: [...new Set(d)], d1: [...new Set(d1)], n1: d1.length, n, used, end: end6, pg: DG.pg, left: S.dgSteps, dns: !$('dns').hidden && $('dns').textContent };
    // イベントの位置はすべて整数・重ならない(各階層で何度も作る)
    let bad = 0; for (let t = 0; t < 2000; t++) { DG.fl = 1 + t % 6; dfloor(); const a = DG.evs.map(e => e.at); if (a.some((x, i) => !Number.isInteger(x) || x < 1 || x > dLen() - 1 || (i && x <= a[i - 1]))) bad++; }
    r.bad = bad; devent = oE; dnext = oN; DG.run = 0; $('ov').hidden = true; return r;`);
  add('ダンジョン: 6階層では、どの1歩でも歩数が100ずつ減る(イベントの手前でも)', P.d.join() == '100', `減り方 ${P.d.join('・')}歩/1歩(イベントの位置 ${P.evs.join(',')})`);
  add('ダンジョン: 1歩はどの階層も100歩(1階層は20歩で終わり)', P.d1.join() == '100' && P.n1 == 20 && P.d.join() == '100', `1階層 ${P.d1.join('・')}歩/1歩(${P.n1}歩)・6階層 ${P.d.join('・')}歩/1歩`);
  add('ダンジョン: 6階層を最後まで歩くと、近道なしでちょうど1万歩減る', P.end && P.used == 10000 && P.n == 100, `${P.n}歩で ${P.used.toLocaleString()}歩減って階層の終わり${P.end ? 'に着いた' : 'に着かない'}`);
  add('ダンジョン: イベントの位置がすべて整数(重ならない)', !P.bad, P.bad ? `整数でない・重なる階層 ${P.bad}/2000` : '2000回作ってすべて整数・階層の中・重なりなし');
  add('ダンジョン: 歩数が150のとき、1歩だけ進んで止まり、あと50歩と表示', P.pg == 1 && P.left == 50 && /あと50歩/.test(P.dns || ''), `進み ${P.pg}・残り ${P.left}歩・表示「${P.dns || 'なし'}」`);
  await page.evaluate(k => __T.setup(k, 12), k);
  await ev(`S.dgSteps = 1e6; S.dg = null; openDungeon(); return 0;`);
  // 途中セーブ: 2階層目を歩いている途中で再読み込み → 入り口に「つづきから(第2階層)」→ 続きから再開
  const C0 = await ev(`S.dgSteps = 1e6; DG.fl = 2; dfloor(); DG.evs = [{ at: 70, k: 'box', done: 0 }, { at: 90, k: 'trp', done: 0 }]; DG.hp = DG.mx - 7; dui();
    await until(() => DG.pg >= 5 && DG.sk == DSN()); dstop(); await w(100); return { pg: DG.pg, hp: DG.hp, mx: DG.mx, steps: S.dgSteps };`);
  await page.screenshot({ path: path.join(OUT, `dungeon-floor2-${size.w}.png`) });
  await page.reload(); await page.waitForFunction(() => typeof S !== 'undefined' && window.SPR);
  const C = await ev(`const r = {}; dgEntry(); await w(300); r.t = $('odn').innerText; r.b = [...$('odn').querySelectorAll('button')].map(b => b.textContent); return r;`);
  await page.screenshot({ path: path.join(OUT, `dungeon-entry-cont-${size.w}.png`) });
  const C2 = await ev(`$('odn').querySelector('.big.ok').click(); const r = { fl: DG.fl, pg: DG.pg, hp: DG.hp, evs: DG.evs.map(e => e.k + '@' + e.at).join(','), steps: S.dgSteps, top: $('odt').textContent }; await w(300); dstop(); return r;`);
  add('ダンジョン: 画面を再読み込みしても続きから再開できる', /つづきから/.test(C.b.join()) && /第2階層/.test(C.b.join()) && C2.fl == 2 && Math.abs(C2.pg - C0.pg) < .01 && C2.hp == C0.hp && C2.evs == 'box@70,trp@90' && C2.steps == C0.steps,
    `入り口「${C.b.join(' / ')}」→ 第${C2.fl}階層・進み ${Math.round(C2.pg)}(前 ${Math.round(C0.pg)})・HP ${C2.hp}(前 ${C0.hp})・イベント ${C2.evs}・歩数 ${C2.steps}`);
  add('ダンジョン: 受付(マケン)は つづきから/階層を選ぶ/もどる(やり直すボタンはなし)', E0.b.length == 3 && /^つづきから/.test(E0.b[0]) && /第1階層/.test(E0.b[0]) && /^階層を選ぶ/.test(E0.b[1]) && E0.b[2] == 'もどる' && /マケン/.test(E0.alt) && /歩/.test(E0.t) && !C.b.some(b => b.includes('やり直す')),
    `続きなし「${E0.b.join(' / ')}」、続きあり「${C.b.join(' / ')}」`);
  // 戦闘中に閉じると、その戦闘の前に戻る
  const D0 = await ev(`DG.evs = [{ at: DG.pg + 4, k: 'foe', done: 0 }]; dsave(); dgo(); await until(() => !$('ob').hidden && BT && BT.dun); return { pg: DG.pg };`);
  await page.reload(); await page.waitForFunction(() => typeof S !== 'undefined' && window.SPR);
  const D = await ev(`return { pg: S.dg.pg, done: S.dg.evs[0].done, k: S.dg.evs[0].k };`);
  add('ダンジョン: 戦闘中に閉じると、その戦闘の前から', D.k == 'foe' && !D.done && Math.abs(D.pg - D0.pg) < .01, `保存された進み ${Math.round(D.pg)}・敵のイベント ${D.done ? '済み' : 'まだ'}`);
  // やり直す(確認つき)
  const R = await ev(`dgEntry(); await w(200); $('dkpk').click(); await w(200); $('osg').querySelector('.sgp[data-f="1"]').click(); await until(() => !SG.busy && SG.f == 1); $('sgok').click(); await w(100); const q = $('sgs').innerText; const b0 = !$('osg').hidden && $('od').hidden;
    [...$('sgs').querySelectorAll('button')].find(b => b.textContent == '始める').click(); await w(300); dstop(); return { q, b0, fl: DG.fl, hp: DG.hp == DG.mx };`);
  add('ダンジョン: すごろくでほかの階層を選ぶと、確認を出してから始める', R.b0 && /いまの進み.*消えます/.test(R.q) && R.fl == 1 && R.hp, `確認${R.b0 ? 'あり' : 'なし'} → 第${R.fl}階層・HP${R.hp ? '満タン' : '満タンでない'}`);
  // ボスを倒すと次の階層へ。5の倍数の階層は強ボス
  const F = await ev(`const oF = bfight, oM = mkEnemy, out = {}; let cb = null, f = null; bfight = (e, h, d) => { cb = d; out['t' + DG.fl] = (e.tr || []).length; }; mkEnemy = (en, x, b, B) => { if (b) f = x; return oM(en, x, b, B); };
    window.DAUTO = (o, kind) => 'go'; const msg = [];
    for (const fl of [1, 4, 5, 10]) { DG.fl = fl; dfloor(); cb = null; f = null; DG.hp = DG.mx; const p = dnext(); await until(() => cb, 1200); msg.push($('odm').textContent); out[fl] = f; if (fl == 1) { BT = { mp: DG.mp }; cb(1, {}, DG.hp); await until(() => DG.fl == 2 && !DG.pause); out.next = { fl: DG.fl, pg: DG.pg, bs: DG.bs, saved: S.dg.fl, savedPg: S.dg.pg, ob: $('od').hidden }; dstop(); } }
    bfight = oF; mkEnemy = oM; dstop(); out.msg = msg; out.p = [1, 4, 5, 6, 10, 50].map(n => floorParams(n).boss.strong ? 1 : 0).join(''); return out;`);
  add('ダンジョン: ボスを倒すと次の階層に進む(セーブも次の階層)', F.next.fl == 2 && F.next.pg < 9 && !F.next.bs && F.next.saved == 2 && !F.next.ob, `第1階層のボスに勝つ → 第${F.next.fl}階層(進み ${Math.round(F.next.pg)})・セーブ 第${F.next.saved}階層`);
  // 強ボス: 見せ場3つ全部・HPの倍率が普通のボスより大きい(BOSSX.hp)
  const hpx = await page.evaluate(() => BOSSX.hp);
  add('ダンジョン: 5の倍数の階層が強ボス(見せ場3つ・HP多め)', F.p == '001011' && F.t4 == 1 && F.t5 == 3 && F.t10 == 3 && hpx[1] > hpx[0] && /強大な|守護者/.test(F.msg[2]) && !/強大な/.test(F.msg[1]),
    `強ボスの階層(1,4,5,6,10,50) ${F.p}、見せ場の数 4階層${F.t4}・5階層${F.t5}・10階層${F.t10}、HP倍率 普通${hpx[0]}・強${hpx[1]}、5階層「${F.msg[2]}」`);
  // 気絶: その階層の初めから全回復 / 帰還: HPそのままでその階層の初め
  const G = await ev(`const r = {}; window.DAUTO = (o, kind) => kind == 'trp' ? 'bear' : kind == 'back' ? 'yes' : 'go';
    S.dg = null; openDungeon(); dstop(); DG.fl = 3; dfloor(); DG.pg = 40; DG.hp = 1; await devent('trp'); r.t0 = document.querySelector('#or .rt').textContent; r.s0 = Object.assign({}, S.dg); $('ov').hidden = true;
    openDungeon(); dstop(); r.a = { fl: DG.fl, pg: DG.pg, full: DG.hp == DG.mx }; DG.pg = 40; DG.hp = 17; DG.mp = 3; $('dbk').click(); await until(() => !$('or').hidden); r.t1 = document.querySelector('#or .rt').textContent; $('ov').hidden = true;
    openDungeon(); dstop(); r.b = { fl: DG.fl, pg: DG.pg, hp: DG.hp, mp: DG.mp }; clearInterval(DG.iv); DG.run = 0; $('ov').hidden = true; return r;`);
  add('ダンジョン: 気絶するとその階層の初めから全回復', G.t0 == '力尽きた…' && G.a.fl == 3 && G.a.pg == 0 && G.a.full, `「${G.t0}」→ 第${G.a.fl}階層・進み ${G.a.pg}・HP${G.a.full ? '全回復' : '回復していない'}`);
  add('ダンジョン: 帰還するとHPそのままでその階層の初め', G.t1 == '帰還' && G.b.fl == 3 && G.b.pg == 0 && G.b.hp == 17 && G.b.mp == 3, `「${G.t1}」→ 第${G.b.fl}階層・進み ${G.b.pg}・HP ${G.b.hp}・MP ${G.b.mp}`);
  // ひきかえす: 確認(ゲーム内・はい/いいえ)。いいえで続く。オートONでも自動では選ばない
  const K = await ev(`window.DAUTO = null; if (DAU) dauto(); S.dg = null; S.dgSteps = 1e6; openDungeon(); DG.evs = [{ at: 60, k: 'box', done: 0 }];
    await until(() => DG.pg >= 2); $('dbk').click(); await until(() => !$('dch').hidden);
    const r = { gn: $('dgn').textContent, bt: [...$('dcb').querySelectorAll('button')].map(b => b.textContent), h: Math.min(...[...$('dcb').querySelectorAll('button')].map(b => b.offsetHeight)), bk: $('dbk').hidden };
    const p0 = DG.pg; await w(1500); r.still = DG.pg == p0; return r;`);
  await page.screenshot({ path: path.join(OUT, `dungeon-back-confirm-${size.w}.png`) });
  const K2 = await ev(`const p0 = DG.pg; $('dcb').querySelector('[data-k="no"]').click(); await w(1500); const r = { go: DG.pg > p0, ch: $('dch').hidden, bk: !$('dbk').hidden };
    dauto(); $('dbk').click(); await until(() => !$('dch').hidden); await w(2500); r.autoWait = !$('dch').hidden && !document.querySelector('#dcb .pick'); $('dcb').querySelector('[data-k="no"]').click(); dauto();
    // はい: その階層の初めへ(HPそのまま)
    await w(300); DG.hp = DG.mx - 5; $('dbk').click(); await until(() => !$('dch').hidden); $('dcb').querySelector('[data-k="yes"]').click(); await until(() => !$('or').hidden);
    r.t = document.querySelector('#or .rt').textContent; r.s = { fl: S.dg.fl, evs: !!S.dg.evs, hp: S.dg.hp == DG.mx - 5 }; $('ov').hidden = true; openDungeon(); r.re = { fl: DG.fl, pg: DG.pg, hp: DG.hp == DG.mx - 5 }; dstop();
    // たき火のあと: ここで帰る → 確認 → たき火から再開(回復は1回だけ)
    clearInterval(DG.iv); DG.run = 1; DG.evs.forEach(e => e.done = 1); DG.pg = 100; DG.hp = 3; dnext(); await until(() => !$('dch').hidden); const hp1 = DG.hp;
    $('dcb').querySelector('[data-k="back"]').click(); await until(() => !$('dch').hidden && /本当に/.test($('dgn').textContent)); r.fireMsg = $('dgn').textContent;
    $('dcb').querySelector('[data-k="yes"]').click(); await until(() => !$('or').hidden); r.ft = document.querySelector('#or p') ? [...document.querySelectorAll('#or p')].map(x => x.textContent).join(' ') : ''; $('ov').hidden = true;
    r.fs = { pg: S.dg.pg, fire: !!S.dg.fire }; openDungeon(); await until(() => !$('dch').hidden); r.fre = { gn: $('dgn').textContent, t: $('dcb').textContent, hp: DG.hp == hp1 };
    clearInterval(DG.iv); DG.run = 0; DCQ = null; $('dch').hidden = true; $('ov').hidden = true; window.DAUTO = (o, kind) => kind == 'path' || kind == 'back' ? o[0].k : o[0].k; return r;`);
  add('ダンジョン: ひきかえすで確認が出る(ゲーム内・はい/いいえ・44px以上)', /本当にひきかえしますか/.test(K.gn) && /第1階層の初めから再開/.test(K.gn) && K.bt.length == 2 && /^はい/.test(K.bt[0]) && /^いいえ/.test(K.bt[1]) && K.h >= 44 && K.still,
    `「${K.gn}」ボタン ${K.bt.join(' / ')}(高さ${K.h}px)・確認中は${K.still ? '止まる' : '進んでしまう'}`);
  add('ダンジョン: ひきかえすで「いいえ」なら続く・オートONでも自分で選ぶまで待つ', K2.go && K2.ch && K2.bk && K2.autoWait, `いいえ → ${K2.go ? '歩き続ける' : '進まない'}・オートON ${K2.autoWait ? '待つ' : '自動で選んだ'}`);
  add('ダンジョン: ひきかえすで「はい」なら階層の初め(HPそのまま)、たき火のあとはたき火から', K2.t == '帰還' && K2.re.fl == 1 && K2.re.pg == 0 && K2.re.hp && !K2.s.evs && /たき火から再開/.test(K2.fireMsg) && K2.fs.pg == 100 && K2.fs.fire && /たき火から再開/.test(K2.fre.gn) && /ボスに挑む/.test(K2.fre.t) && K2.fre.hp,
    `はい → 「${K2.t}」→ 第${K2.re.fl}階層・進み ${K2.re.pg}・HP${K2.re.hp ? 'そのまま' : 'ちがう'}。たき火のあと「${K2.fireMsg}」→ 再開「${K2.fre.gn.slice(0, 20)}」・HP${K2.fre.hp ? '同じ(回復は1回)' : 'ちがう'}`);
  // 中断(歩数切れで止まる → 画面を閉じる)と未確定のもの
  const M0 = await ev(`S.dg = null; S.dgSteps = 300; openDungeon(); DG.pend = { key: 2 }; DG.evs = [{ at: 15, k: 'box', done: 0 }]; await until(() => !$('dns').hidden); return { pg: DG.pg };`);
  await page.reload(); await page.waitForFunction(() => typeof S !== 'undefined' && window.SPR);
  const M = await ev(`const r = { s: S.dg.pg }; S.dgSteps = 0; openDungeon(); await w(300); r.pg = DG.pg; r.pend = DG.pend.key || 0; r.dns = !$('dns').hidden;
    const it0 = (S.items || {}).key || 0; window.DAUTO = (o, kind) => 'yes'; $('dbk').click(); await until(() => !$('or').hidden); $('ov').hidden = true;
    r.back = ((S.items || {}).key || 0) - it0; r.left = Object.keys(S.dg.pend || {}).length;
    openDungeon(); dstop(); DG.pend = { key: 1 }; DG.hp = 1; window.DAUTO = (o, kind) => 'bear'; await devent('trp'); $('ov').hidden = true;
    r.ko = ((S.items || {}).key || 0) - it0; r.koLeft = Object.keys(S.dg.pend || {}).length; openDungeon(); r.koRe = Object.keys(DG.pend).length; clearInterval(DG.iv); DG.run = 0; $('ov').hidden = true; return r;`);
  add('ダンジョン: 中断して再読み込みすると、同じ位置から再開する', M0.pg == 3 && M.s == 3 && M.pg == 3 && M.dns, `歩数切れで止まった位置 ${M0.pg} → 保存 ${M.s} → 再開 ${M.pg}${M.dns ? '(歩数切れの表示あり)' : ''}`);
  add('ダンジョン: 未確定のものが、ひきかえすで確定・中断で保持・気絶で消える', M.pend == 2 && M.back == 2 && !M.left && M.ko == 2 && !M.koLeft && !M.koRe,
    `中断→再開で ${M.pend}個・ひきかえすで +${M.back}個確定・気絶で ${M.koRe ? '残る' : '消える'}(確定済みは ${M.ko}個のまま)`);
  // 歩数切れで止まったとき: 「中断してホームへ」と「ひきかえす」
  const PS0 = await ev(`window.DAUTO = null; if (DAU) dauto(); S.dg = null; S.dgSteps = 300; openDungeon(); DG.evs = [{ at: 15, k: 'box', done: 0 }]; DG.pend = { key: 3 }; DG.inc = { atk: 2 }; DG.hp = DG.mx - 4; DG.mp = DG.mmx - 1;
    await until(() => !$('dns').hidden); await w(300);
    const R = e => e.getBoundingClientRect(), ov = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    const ps = $('dps'), bk = $('dbk'), r = { ps: !ps.hidden && ps.textContent, bk: !bk.hidden && bk.textContent, h: Math.min(R(ps).height, R(bk).height) };
    r.hit = [ps, bk].some(b => [$('dau'), $('snd')].some(x => x && ov(R(b), R(x)))) || ov(R(ps), R(bk)); r.in = [ps, bk].every(b => R(b).right <= innerWidth && R(b).bottom <= innerHeight && R(b).left >= 0);
    r.pg = DG.pg; r.hp = DG.hp; r.mp = DG.mp; return r;`);
  await page.screenshot({ path: path.join(OUT, `dungeon-nosteps-pause-${size.w}.png`) });
  const PS1 = await ev(`$('dps').click(); await w(200); return { home: $('ov').hidden, s: { pg: S.dg.pg, hp: S.dg.hp, mp: S.dg.mp, pend: S.dg.pend.key, inc: S.dg.inc.atk } };`);
  await page.reload(); await page.waitForFunction(() => typeof S !== 'undefined' && window.SPR);
  const PS2 = await ev(`S.dgSteps = 1000; dgEntry(); await w(200); const b = $('odn').querySelector('.big.ok').textContent; $('odn').querySelector('.big.ok').click();
    const r = { b, pg: DG.pg, hp: DG.hp, mp: DG.mp, pend: DG.pend.key, inc: DG.inc.atk }; await until(() => DG.pg > r.pg); r.walk = DG.pg > r.pg;
    // ひきかえすは今までどおり(確認 → 階層の初め)
    S.dgSteps = 0; await until(() => !$('dns').hidden); window.DAUTO = (o, k) => k == 'back' ? 'yes' : o[0].k; $('dbk').click(); await until(() => !$('or').hidden);
    r.t = document.querySelector('#or .rt').textContent; r.back = { evs: !!S.dg.evs, pend: Object.keys(S.dg.pend || {}).length, items: (S.items || {}).key || 0 }; $('ov').hidden = true;
    openDungeon(); r.re = DG.pg; clearInterval(DG.iv); DG.run = 0; $('ov').hidden = true; window.DAUTO = null; return r;`);
  add('ダンジョン: 歩数0で止まると「中断してホームへ」と「ひきかえす」の2つが出る(44px以上・重ならない)', /中断してホームへ/.test(PS0.ps) && /ひきかえす/.test(PS0.bk) && PS0.h >= 44 && !PS0.hit && PS0.in,
    `「${PS0.ps}」「${PS0.bk}」高さ${Math.round(PS0.h)}px・${PS0.hit ? '重なりあり' : '重なりなし'}・${PS0.in ? '画面内' : 'はみ出し'}`);
  add('ダンジョン: 中断すると、同じ位置・同じHP・MP・未確定のものから再開して歩きだせる', PS1.home && PS1.s.pg == PS0.pg && PS2.pg == PS0.pg && PS2.hp == PS0.hp && PS2.mp == PS0.mp && PS2.pend == 3 && PS2.inc == 2 && /つづきから/.test(PS2.b) && PS2.walk,
    `中断 → ${PS1.home ? 'ホーム' : 'ホームに戻らない'} → 再読み込み →「${PS2.b}」→ 進み ${PS2.pg}(前 ${PS0.pg})・HP ${PS2.hp}(前 ${PS0.hp})・MP ${PS2.mp}(前 ${PS0.mp})・未確定 ${PS2.pend}個・獲得 攻撃+${PS2.inc}・${PS2.walk ? '歩きだした' : '進まない'}`);
  add('ダンジョン: 歩数0でひきかえすと、今までどおり階層の初めに戻る(未確定は確定)', PS2.t == '帰還' && !PS2.back.evs && !PS2.back.pend && PS2.back.items >= 3 && PS2.re == 0,
    `「${PS2.t}」→ 再開の進み ${PS2.re}・未確定 ${PS2.back.pend}個(確定 ${PS2.back.items}個)`);
  // 突然のイベント(ランダムエンカウント)
  // 1歩ごとの確率のルールを見るので、「7歩なにもなければ必ず出る」(DENC.quiet)はここでは止める(次の ev で元に戻す)
  const N = await ev(`window.__enc = 1; Object.assign(DENC, window.__E0 || DENC, { quiet: 1e9 }); const r = {};
    // 配置イベントにモンスター・罠がない(見えるイベントは3〜4個+分かれ道)
    let bad = 0, cnt = {}; for (let t = 0; t < 2000; t++) { DG.fl = 6 + t % 5; dfloor(); const o = DG.evs.filter(e => e.k != 'frk'); cnt[o.length] = (cnt[o.length] || 0) + 1; if (DG.evs.some(e => e.k == 'foe' || e.k == 'trp')) bad++; }
    r.place = { bad, cnt, w: DEVW.map(([k]) => k).join(',') };
    // 1歩ごとの出現率(たき火・間隔の条件の外で多数回)
    DG.fl = 6; let f = 0, tp = 0; const M = 200000; for (let i = 0; i < M; i++) { DG.pg = 10 + i % 80; DG.lb = -99; const k = denc(); if (k == 'foe') f++; else if (k == 'trp') tp++; } r.rate = { foe: f / M, trp: tp / M };
    // 歩き続けるシミュレーション(出たらすぐ戻る)。間隔・たき火の手前・見えるイベントの位置を調べる
    const oS = dsudden, oE = devent, oN = dnext, hits = []; let fl = 0;
    dsudden = k => { hits.push({ k, pg: DG.pg, fl, at: DG.evs.map(e => e.at) }); if (k == 'foe') DG.lb = DG.pg; dgo(); }; devent = () => { dgo(); }; dnext = () => { fl++; dfloor(); dgo(); };
    clearInterval(DG.iv); DG.run = 1; S.dgSteps = 1e9; DG.fl = 6; dfloor(); dgo();
    for (let i = 0; i < 400000 && fl < 200; i++) dtick();
    dsudden = oS; devent = oE; dnext = oN; DG.run = 0;
    const foes = hits.filter(h => h.k == 'foe'); let gap = 99, near = 0, onEv = 0, last = {};
    for (const h of hits) { if (h.at.includes(h.pg)) onEv++; if (h.k != 'foe') continue; if (h.pg >= 100 - DENC.fire) near++; const p = last[h.fl] != null ? last[h.fl] : 0; gap = Math.min(gap, h.pg - p); last[h.fl] = h.pg; }
    r.sim = { floors: fl, foe: foes.length / fl, trp: hits.filter(h => h.k == 'trp').length / fl, gap, near, onEv, maxPg: Math.max(...foes.map(h => h.pg)) };
    return r;`);
  add('ダンジョン: モンスターと罠が配置イベントに入っていない(見えるイベントは3〜4個)', !N.place.bad && N.place.w == 'box,spr,shr' && Object.keys(N.place.cnt).every(n => n == 3 || n == 4),
    `配置: ${N.place.w}・個数 ${Object.entries(N.place.cnt).map(([n, c]) => n + '個×' + c).join(' ')}・モンスター/罠 ${N.place.bad}回`);
  add('ダンジョン: 1歩ごとの出現率がだいたい7%(罠は1%)', Math.abs(N.rate.foe - .07) < .004 && Math.abs(N.rate.trp - .01) < .002, `モンスター ${(N.rate.foe * 100).toFixed(2)}%・罠 ${(N.rate.trp * 100).toFixed(2)}%(20万回)`);
  add('ダンジョン: バトルの間が最低5歩あく・たき火の手前と見えるイベントの位置では出ない', N.sim.gap >= 5 && !N.sim.near && !N.sim.onEv && N.sim.maxPg < 95,
    `${N.sim.floors}階層歩いて 1階層あたり モンスター${N.sim.foe.toFixed(1)}回・罠${N.sim.trp.toFixed(2)}回、最短の間 ${N.sim.gap}歩、いちばん奥 ${N.sim.maxPg}歩目、たき火の手前 ${N.sim.near}回・イベントの位置 ${N.sim.onEv}回`);
  // 出たときにバトルになる(写真: 出た瞬間)
  await ev(`window.__enc = 1; S.dg = null; S.dgSteps = 1e6; window.DAUTO = null; if (DAU) dauto(); openDungeon(); DG.evs = [{ at: 60, k: 'box', done: 0 }]; DG.lb = -99; DENC.foe = 1;
    await until(() => !$('dex').hidden); await w(150); return 0;`);
  await page.screenshot({ path: path.join(OUT, `dungeon-encounter-${size.w}.png`) });
  const Q = await ev(`await until(() => !$('ob').hidden && BT && BT.dun); const m = $('blog').textContent; const img = !!$('esp').querySelector('img,svg'); const r = { m, img, bt: !$('ob').hidden && !!BT.dun && !BT.en.boss, n: BT.en.n };
    BT.busy = 1; Object.assign(DENC, window.__E0); clearInterval(DG.iv); DG.run = 0; $('ov').hidden = true; window.__enc = 0; return r;`);
  add('ダンジョン: モンスターが突然出たときにバトルになる', Q.bt && Q.img && /あらわれた/.test(Q.m), `「${Q.m}」→ ${Q.bt ? Q.n + 'とバトル' : 'バトルにならない'}`);
  // ボスを倒して次の階層へ(中断・たき火から再開・帰還・オートの切り替えのあと)。バトルは横取りしてすぐ勝ち(結果を2回送って、二重でも1つだけ進むか見る)
  const NF = await ev(`window.__enc = 0; DENC.foe = DENC.trp = 0; if (DAU) dauto(); const oF = bfight, out = {};
    bfight = (e, h, d) => { BT = { en: e, mp: DG.mp, turn: 2 }; setTimeout(() => { d(1, {}, h); d(1, {}, h); }, 100); };
    const AUTO = (o, kind) => kind == 'back' ? 'yes' : kind == 'path' ? 'go' : o[0].k;
    const toEnd = () => { DG.evs.forEach(e => e.done = 1); DG.pg = dLen() - 3; DG.sk = null; dsave(); };
    const watch = async (name, fl0) => { await until(() => DG.fl != fl0 && !DG.pause && !DCQ, 400); const s0 = S.dgSteps; await w(3000); dstop();
      out[name] = { fl: DG.fl - fl0, pg: DG.pg, done: DG.evs.filter(e => e.done).map(e => e.at), used: (s0 - S.dgSteps) / 100 }; clearInterval(DG.iv); DG.run = 0; $('ov').hidden = true; };
    // たき火から再開
    window.DAUTO = AUTO; S.dg = null; S.dgSteps = 1e6; openDungeon(); DG.fl = 6; dfloor(); toEnd(); window.DAUTO = (o, kind) => kind == 'back' ? 'yes' : kind == 'path' ? 'back' : o[0].k;
    await until(() => !$('or').hidden, 400); $('ov').hidden = true; window.DAUTO = AUTO; openDungeon(); await watch('fire', 6);
    // 歩数切れで中断 → 再開
    S.dg = null; openDungeon(); DG.fl = 3; dfloor(); toEnd(); S.dgSteps = 200; await until(() => !$('dns').hidden, 400); $('dps').click(); S.dgSteps = 1e6; openDungeon(); await watch('pause', 3);
    // 帰還 → 再開(階層の初めから)
    S.dg = null; openDungeon(); DG.fl = 4; dfloor(); await w(300); $('dbk').click(); await until(() => !$('or').hidden, 400); $('ov').hidden = true; openDungeon(); toEnd(); await watch('back', 4);
    // オートON(リザルトは自動で閉じる)→ 途中でOFFに
    S.dg = null; openDungeon(); DG.fl = 2; dfloor(); dauto(); toEnd(); await until(() => DG.bs, 400); dauto(); await watch('auto', 2);
    // リザルトをタップで閉じる(オートOFF・テストの自動選択なし)
    S.dg = null; openDungeon(); DG.fl = 7; dfloor(); toEnd(); window.DAUTO = null; await until(() => !$('dch').hidden, 400); $('dcb').querySelector('[data-k="go"]').click();
    await until(() => !$('brs').hidden, 400); $('brn').click(); await until(() => !$('dch').hidden, 400); $('dcb').querySelector('[data-k="go"]').click(); await watch('tap', 7);
    bfight = oF; window.DAUTO = AUTO;
    // dtick が二重に動かない: 帰らずにもう一度開いても、歩く速さは同じ(約0.6秒に1歩)
    S.dg = null; openDungeon(); openDungeon(); const p0 = DG.pg; await w(3000); out.rate = DG.pg - p0; clearInterval(DG.iv); DG.run = 0; $('ov').hidden = true;
    return out;`);
  const okNF = x => x && x.fl == 1 && x.pg <= 8 && x.done.every(a => a <= x.pg) && Math.abs(x.used - Math.round(x.pg)) <= 1;
  const nfTxt = x => x ? `+${x.fl}階層・進み${Math.round(x.pg)}・歩数${x.used}歩ぶん・起きたイベント${x.done.length}` : 'なし';
  add('ダンジョン: ボスを倒して次の階層に進むと、進み具合が0から始まる', ['fire', 'pause', 'back', 'auto', 'tap'].every(k => NF[k] && NF[k].pg <= 8), ['fire', 'pause', 'back', 'auto', 'tap'].map(k => k + ' ' + nfTxt(NF[k])).join(' / '));
  add('ダンジョン: 次の階層で、歩数を使わずにイベントが起きない', ['fire', 'pause', 'back', 'auto', 'tap'].every(k => okNF(NF[k])), ['fire', 'pause', 'back', 'auto', 'tap'].map(k => k + ' ' + nfTxt(NF[k])).join(' / '));
  add('ダンジョン: 中断・たき火からの再開・帰還・オート切り替えのあとに、ボスを倒しても階層が1つだけ進む(結果が2回来ても)', ['fire', 'pause', 'back', 'auto', 'tap'].every(k => NF[k] && NF[k].fl == 1), ['fire', 'pause', 'back', 'auto', 'tap'].map(k => `${k} +${NF[k] ? NF[k].fl : '?'}`).join('・'));
  // 1階層(20歩)の最後に階段が見える / ボス戦で気絶すると、たき火から全回復で再開
  const SB = await ev(`window.__enc = 0; DENC.foe = DENC.trp = 0; S.dg = null; S.dgSteps = 1e6; openDungeon(); dstop(); clearInterval(DG.iv); DG.fl = 1; dfloor(); DG.evs = []; DG.pg = 10; await w(300);
    const r = { L: dLen(), st: !!document.querySelector('#dob .dstr') || !!dStImg() }; // 階段の絵が読めているときは道の終わりで絵に切りかわる(物は出さない)
    const oF = bfight; bfight = (e, h, d) => { BT = { en: e, mp: 0, turn: 2 }; setTimeout(() => d(0, {}, 0), 50); }; window.DAUTO = (o, kind) => kind == 'path' ? 'go' : o[0].k;
    DG.fl = 6; dfloor(); DG.evs.forEach(e => e.done = 1); DG.pg = dLen(); DG.hp = 5; DG.mp = 0; DG.run = 1; dnext(); await until(() => !$('or').hidden, 400); bfight = oF;
    r.s = { pg: S.dg.pg, L: dLen(6), fire: !!S.dg.fire, hp: S.dg.hp, fl: S.dg.fl }; r.msg = $('or').innerText; $('ov').hidden = true;
    window.DAUTO = null; openDungeon(); await until(() => !$('dch').hidden, 400); r.re = { fl: DG.fl, gn: $('dgn').textContent, t: [...$('dcb').querySelectorAll('button')].map(b => b.firstChild.textContent), hp: DG.hp == DG.mx, mp: DG.mp == DG.mmx };
    DCQ = null; $('dch').hidden = true; clearInterval(DG.iv); DG.run = 0; S.dg = null; $('ov').hidden = true; window.DAUTO = (o, kind) => o[0].k; return r;`);
  add('ダンジョン: 1階層(20歩)の最後に階段が見える', SB.L == 20 && SB.st, `階層の長さ ${SB.L}歩・10歩目で階段${SB.st ? 'が見える(または階段の絵がある)' : 'が見えない'}`);
  add('ダンジョン: ボス戦で気絶すると、たき火から全回復で再開', SB.s.fl == 6 && SB.s.pg >= SB.s.L && SB.s.fire && SB.s.hp == null && /たき火から/.test(SB.msg) && SB.re.fl == 6 && /たき火から再開/.test(SB.re.gn) && SB.re.t.join() == 'ボスに挑む,ここで帰る' && SB.re.hp && SB.re.mp,
    `保存 第${SB.s.fl}階層・進み ${SB.s.pg}/${SB.s.L}・たき火${SB.s.fire ? 'あり' : 'なし'} → 再開「${SB.re.gn.slice(0, 12)}」${SB.re.t.join('/')}・HP${SB.re.hp ? '全回復' : 'ちがう'}・MP${SB.re.mp ? '全回復' : 'ちがう'}`);
  add('ダンジョン: dtick が二重に動いていない(もう一度開いても約0.6秒に1歩)', NF.rate >= 3 && NF.rate <= 6, `3秒で ${NF.rate}歩`);
  // 50階層をクリアしたら「ここまでが今の最後」
  const H = await ev(`window.DAUTO = (o, kind) => 'go'; openDungeon(); dstop(); DG.fl = 50; dclear(); await until(() => !$('or').hidden); const r = { t: $('or').innerText, s: S.dg.fl }; $('ov').hidden = true; dgEntry(); await w(200); r.e = $('odn').innerText; r.b = $('odn').querySelector('.big.ok').textContent; r.dis = $('odn').querySelector('.big.ok').disabled; $('ov').hidden = true; return r;`);
  add('ダンジョン: 50階層クリアで「ここまでが今の最後」', /ここまでが今の最後/.test(H.t) && /ここまでが今の最後/.test(H.e) && /ここまでが今の最後/.test(H.b) && H.dis, `結果「${H.t.split('\n')[0]}」・入り口「${H.b}」`);
  // 寿命で新しいたまごになると1階層に戻る(歴代の記録は残る)
  const L = await ev(`S.dg = { fl: 7, pg: 30, hp: 5, mp: 1 }; save(); const h0 = (S.hist || []).length; newEgg(); await w(300); const r = { dg: S.dg || null, cont: dgCont(), h: S.hist.length - h0 }; $('ov').hidden = true; return r;`);
  add('ダンジョン: 寿命で新しいたまごになると1階層に戻る', !L.dg && !L.cont && L.h == 1, `ダンジョンの状態 ${L.dg ? JSON.stringify(L.dg) : 'なし(1階層から)'}・歴代 +${L.h}`);
  // (再読み込みで __T が消えているので、ダンジョンに入れる最小の準備だけする)
  const SU = `const SU = k => { const c = Object.values(SPR).flat().find(x => x.k == k); S = fresh(); S.name = 'テスト'; S.attr = ATR(k); S.chr = k; S.type = 'dra'; S.stage = c.g; setTypeFor(k); S.dgSteps = 1e7; S.born = Date.now() - (TH[c.g] + .5) * 864e5; S.skip = 0; care(dNow()); Object.assign(S.cr, { hu: 4, hz: null, po: 0, p0: null }); $('ov').hidden = true; save(); };`;
  // 区切り(S.dgCk・5階層ごと): 5階層クリアで5になり、寿命で新しいたまごになっても残る
  const CK = await ev(SU + `SU(arg); S.dg = null; S.dgCk = 0; openDungeon(); dstop(); const r = {};
    DG.fl = 4; dclear(null); r.c9 = S.dgCk || 0; await w(100); clearInterval(DG.iv); DG.run = 0;
    S.dg = null; openDungeon(); dstop(); DG.fl = 5; dclear(null); r.c10 = S.dgCk; await w(100); clearInterval(DG.iv); DG.run = 0;
    newEgg(); await w(300); r.egg = S.dgCk; r.dg = S.dg || null; $('ov').hidden = true; return r;`, k);
  add('ダンジョン: 5階層クリアで区切りが5になり、寿命のあとも残る', CK.c9 == 0 && CK.c10 == 5 && CK.egg == 5 && !CK.dg,
    `4階層クリア → ${CK.c9}・5階層クリア → ${CK.c10}・新しいたまご → ${CK.egg}(今の位置 ${CK.dg ? 'あり' : 'リセット'})`);
  // 楽園: 5階層の強ボスを倒すと楽園に着き、宿屋で全回復。ホームに帰ると次は楽園から
  const PA = await ev(SU + `SU(arg); S.dg = null; openDungeon(); dstop(); DG.fl = 5; DG.hp = 1; DG.mp = 0; dclear(null); const r = {};
    await until(() => DCQ && DCQ.kind == 'para' && $('dob').querySelector('.dpm')); r.a = { para: DG.para, fl: DG.fl, mon: $('dob').querySelectorAll('.dpm').length, bt: [...$('dcb').querySelectorAll('button')].map(b => b.getBoundingClientRect().height >= 44 && (b.disabled ? 'x' : 'o')).join('') };
    DCQ.done('rest'); await w(100); r.a.full = DG.hp == DG.mx && DG.mp == DG.mmx;
    await until(() => DCQ && DCQ.kind == 'para'); DCQ.done('home'); await until(() => !$('or').hidden); r.s = JSON.stringify(S.dg); $('ov').hidden = true;
    dgEntry(); r.e = $('odn').querySelector('.big.ok').textContent; openDungeon(); await until(() => DCQ && DCQ.kind == 'para'); r.re = { para: DG.para, fl: DG.fl };
    DCQ = null; $('dch').hidden = true; clearInterval(DG.iv); DG.run = 0; S.dg = null; $('ov').hidden = true; return r;`, k);
  add('ダンジョン: 5階層の強ボスを倒すと楽園に着き、宿屋で全回復', PA.a.para == 1 && PA.a.fl == 6 && PA.a.mon >= 3 && PA.a.mon <= 5 && PA.a.bt == 'ooooo' && PA.a.full,
    `楽園 ${PA.a.para ? 'あり' : 'なし'}・次の階層 ${PA.a.fl}・モンスター ${PA.a.mon}体・ボタン ${PA.a.bt}・宿屋で${PA.a.full ? '全回復' : '回復しない'}`);
  // 守護者: 5階層の強ボスはミズチ(水属性・守護者の曲)。HPが半分を切ると本気のセリフ・攻撃アップ
  const GD = await ev(SU + `SU(arg); S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv); DG.fl = 5; DG.be = null; const be = dbe(), fp = dfp(), r = { n: be.n, at: eAt(be), img: !!eChr(be) && eChr(be).u == GUARDART.mizuchi.u };
    const en = bossMod(mkEnemy(be, fp.boss.f, 1, dgB(5, fp.boss.x, enG(be, 5))), 5, true); bfight(en, DG.hp, () => {}, 0, null, DG.mp); await w(300); r.au = AU.cur(); r.ob = !$('ob').hidden;
    const a0 = BT.en.atk; BT.en.hp = Math.floor(BT.en.max * .6); bupd(); r.before = !$('ar').querySelector('.gsay'); BT.en.hp = Math.floor(BT.en.max * .45); bupd(); await w(1500);
    const b = $('ar').querySelector('.gsay'); r.say = b ? b.textContent : ''; r.up = BT.en.atk > a0; r.aura = $('ar').classList.contains('ghk');
    BT.busy = 1; $('ov').hidden = true; S.dg = null; return r;`, k);
  add('ダンジョン: 5階層の強ボスがミズチで、HPが半分で本気のセリフが出る', GD.n == '水の守護者 ミズチ' && GD.at == 'water' && GD.img && GD.ob && GD.au == 'guard' && GD.before && GD.say == 'まだ…終わらぬ!' && GD.up && GD.aura,
    `名前「${GD.n}」・属性 ${GD.at}・絵${GD.img ? 'ミズチ' : 'ちがう'}・曲 ${GD.au}・本気のセリフ「${GD.say}」・攻撃${GD.up ? 'アップ' : 'そのまま'}・オーラ${GD.aura ? 'あり' : 'なし'}`);
  add('ダンジョン: 楽園から帰ると、次は楽園から始まる', /"para":1/.test(PA.s) && /つづきから.*楽園\(第5階層のあと\)/.test(PA.e) && PA.re.para == 1 && PA.re.fl == 6,
    `保存 ${PA.s}・入り口「${PA.e}」・再開 ${PA.re.para ? '楽園' : 'ちがう'}(第${PA.re.fl}階層の前)`);
  // 区切り10: すごろくで押せる板は第1〜11階層だけ(灰色は押せない)。10階層を選ぶとHP・MP満タンでその階層の初めから。区切りなしは「つづきから」で1階層
  const PK = await ev(SU + `SU(arg); S.dg = null; S.dgCk = 0; dgEntry(); const r = {};
    $('dkgo').click(); await w(200); r.no = DG.fl; clearInterval(DG.iv); DG.run = 0;
    S.dg = null; S.dgCk = 10; save(); dgEntry(); $('dkpk').click(); await w(200); r.first = SG.a; r.ok = [];
    for (let a = 0; a < 10; a++) { SG.a = a; sgDraw(); r.ok.push(...[...$('osg').querySelectorAll('.sgp:not(:disabled)')].map(b => +b.dataset.f)); }
    r.gold = SG.a = 2; sgDraw(); r.gold = [...$('osg').querySelectorAll('.sgp')].filter(b => /ffcf3a/i.test(decodeURIComponent(b.querySelector('img').src))).map(b => +b.dataset.f);
    r.h = Math.min(...[...$('osg').querySelectorAll('.sgn button,.sgx')].map(b => b.getBoundingClientRect().height));
    SG.a = 1; sgDraw(); $('osg').querySelector('.sgp[data-f="10"]').click(); await until(() => !SG.busy && SG.f == 10); r.cf = !!$('sgs').querySelector('#sgok'); $('sgok').click(); await w(300); r.st = { fl: DG.fl, hp: DG.hp == DG.mx, mp: DG.mp == DG.mmx, od: !$('od').hidden }; clearInterval(DG.iv); DG.run = 0; S.dg = null; return r;`, k);
  // すごろくの矢印: ▶で1マス上へ・◀で1マス下へ(エリアをまたぐと画面も切り替わる)。行けない階層(区切り5のときの第7階層)へは進めない
  const MV = await ev(SU + `SU(arg); S.dg = null; S.dgCk = 5; save(); dgEntry(); $('dkpk').click(); await w(200); const r = { f0: SG.f, r0: $('sgr').disabled };
    $('sgl').click(); r.busy = SG.busy; await until(() => !SG.busy); r.f1 = SG.f; r.a1 = SG.a; r.r1 = $('sgr').disabled;
    $('sgr').click(); await until(() => !SG.busy); r.f2 = SG.f; r.a2 = SG.a; sgMove(1); await w(100); r.f3 = SG.f; r.t = $('sgs').innerText; $('ov').hidden = true; SG = null; return r;`, k);
  add('ダンジョン: すごろくの▶で1マス進み、行けない階層には進めない', MV.f0 == 6 && MV.r0 && MV.busy && MV.f1 == 5 && MV.a1 == 0 && !MV.r1 && MV.f2 == 6 && MV.a2 == 1 && MV.f3 == 6 && /第6階層/.test(MV.t),
    `最初 第${MV.f0}階層(▶${MV.r0 ? '押せない' : '押せる'})→ ◀ 第${MV.f1}階層(エリア${MV.a1 + 1})→ ▶ 第${MV.f2}階層(エリア${MV.a2 + 1})→ もう一度▶ 第${MV.f3}階層`);
  add('ダンジョン: 区切り10のとき、すごろくで押せるのは第1〜11階層', PK.no == 1 && PK.ok.join() == [...Array(11)].map((_, i) => i + 1).join() && PK.first == 2 && PK.gold.join() == '11' && PK.h >= 44 && PK.cf && PK.st.fl == 10 && PK.st.hp && PK.st.mp && PK.st.od,
    `区切りなし → 第${PK.no}階層から・区切り10 → 押せる板 ${PK.ok.join(',')}(最初のエリア ${PK.first + 1}・金の板 ${PK.gold.join(',')})・ボタンの高さ最小${Math.round(PK.h)}px・10階層を選ぶ → 第${PK.st.fl}階層 HP${PK.st.hp ? '満タン' : 'NG'} MP${PK.st.mp ? '満タン' : 'NG'}`);
  // 歩くときの揺れ(視差効果を減らす設定なしの画面で): 歩いている間は揺れ、止まっているとき(イベント・歩数切れ)は揺れない
  {
    const { ctx: c2, page: p2 } = await newPage(browser, size, { reduce: false });
    await p2.evaluate(k => __T.setup(k, 12), k);
    const BB = await p2.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), samp = async ms => { let m = 0; const t0 = performance.now(); while (performance.now() - t0 < ms) { await new Promise(r => requestAnimationFrame(r)); if (DGV) m = Math.max(m, Math.abs(DGV.bx || 0), Math.abs(DGV.by || 0)); } return +m.toFixed(2); };
      DENC.foe = DENC.trp = 0; window.DAUTO = null; S.dgSteps = 1e6; S.dg = null; openDungeon(); DG.evs = [{ at: 60, k: 'box', done: 0 }];
      const walk = await samp(2000); dstop(); await w(300); const stop = await samp(1000); S.dgSteps = 0; dgo(); await w(1200); const nost = await samp(1000);
      S.dgSteps = 1e6; for (let i = 0; i < 200 && !(DGV && Math.abs(DGV.bx) > .8 * DBOB.x * 187); i++) await new Promise(r => requestAnimationFrame(r)); return { walk, stop, nost };
    });
    await p2.screenshot({ path: path.join(OUT, `dungeon-walk-${size.w}.png`) });
    await c2.close();
    add('ダンジョン: 止まっているとき(イベント・歩数切れ)は揺れない', BB.walk > 0 && BB.stop == 0 && BB.nost == 0, `揺れの最大(画面のドット) 歩いている間 ${BB.walk}・止まったとき ${BB.stop}・歩数切れ ${BB.nost}`);
  }
  // 通路の絵(dgview_エリア.js): 入ったエリアのファイルだけ読み込み、歩くと拡大しても画面の下に黒い帯が出ない。2本の分かれ道では使わない入口が暗い
  {
    const { ctx: c3, page: p3 } = await newPage(browser, size, { reduce: false });
    await p3.evaluate(k => __T.setup(k, 12), k);
    const GV = await p3.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), fr = () => new Promise(r => requestAnimationFrame(r)), c = document.getElementById('dcv');
      DVCV.length = 0; DENC.foe = DENC.trp = 0; window.DAUTO = null; S.dgSteps = 1e6; S.dg = null; openDungeon(1); DG.evs = [{ at: 200, k: 'box', done: 0 }];
      for (let i = 0; i < 300 && !c.classList.contains('im'); i++) await w(20);
      const r = { im: c.classList.contains('im'), sc: [...document.scripts].map(e => e.getAttribute('src') || '').filter(x => /dgview_/.test(x)), band: 0 };
      const x = c.getContext('2d'), dark = () => { const d = x.getImageData(0, c.height - 2, c.width, 1).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 6) n++; return n / (d.length / 4); };
      for (let i = 0; i < 90; i++) { await fr(); r.band = Math.max(r.band, dark()); }
      await w(2400); dstop(); await w(300);
      const mid = () => { const G = DGVIEW.water, K = DVFK.water[1], L = dvLay(G, 0, c.width, c.height), s = Math.max(c.width / G.fi.naturalWidth, c.height / G.fi.naturalHeight) * 1.04, X0 = (c.width - G.fi.naturalWidth * s) / 2, Y0 = (c.height - G.fi.naturalHeight * s) / 2;
        const d = x.getImageData(Math.round(X0 + K[0] * G.fi.naturalWidth * s) - 4, Math.round(Y0 + K[1] * G.fi.naturalHeight * s) - 4, 8, 8).data; let t = 0; for (let i = 0; i < d.length; i += 4) t += d[i] + d[i + 1] + d[i + 2]; return t / 64; };
      DG.fkCur = { k: 'frk', p: ['l', 'm', 'r'] }; DG.evs = [{ at: DG.pg, k: 'frk', p: ['l', 'm', 'r'], done: 0 }]; await fr(); await fr(); r.m3 = mid();
      DG.fkCur.p = DG.evs[0].p = ['l', 'r']; await fr(); await fr(); r.m2 = mid(); DG.fkCur = null; return r;
    });
    await c3.close();
    add('ダンジョン: 通路は水の洞窟の絵(そのファイルだけ読み込む・下に黒い帯なし・2本の分かれ道は使わない入口が暗い)', GV.im && GV.sc.join() == 'dgview_water.js' && GV.band == 0 && GV.m2 < GV.m3 * .5,
      `絵 ${GV.im ? 'あり' : 'なし'}・読み込んだファイル ${GV.sc.join(',') || 'なし'}・下のはしの黒 ${Math.round(GV.band * 100)}%・まん中の入口の明るさ 3本 ${Math.round(GV.m3)} → 2本 ${Math.round(GV.m2)}`);
  }
  // ボス部屋: 守護者の階層(水の第5階層)のたき火は守護者の部屋の絵(gr)の止め絵で、CSS の扉(.ddr)は出さない
  {
    const { ctx: c4, page: p4 } = await newPage(browser, size, { reduce: false });
    await p4.evaluate(k => __T.setup(k, 12), k);
    const GR = await p4.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), c = document.getElementById('dcv');
      DVCV.length = 0; DENC.foe = DENC.trp = 0; window.DAUTO = null; S.dgSteps = 1e6; S.dg = null; openDungeon(1); dstop(); clearInterval(DG.iv); DG.fl = 5; dnext();
      for (let i = 0; i < 300 && !(c.classList.contains('im') && DGVIEW.water && DGVIEW.water.gi); i++) await w(20); await w(300);
      const o = document.createElement('canvas'); o.width = c.width; o.height = c.height; dvStill(o.getContext('2d'), DGVIEW.water, o.width, o.height, 4, 1);
      const a = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, b = o.getContext('2d').getImageData(0, 0, c.width, c.height).data; let d = 0; for (let i = 0; i < a.length; i += 4) d += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      return { fw: DG.fw, im: c.classList.contains('im'), diff: +(d / (a.length / 4)).toFixed(2), ddr: !!document.querySelector('#dob .ddr'), bss: !!document.querySelector('#dob .bss') };
    });
    if (size.w == 375) await p4.screenshot({ path: path.join(OUT, `dungeon-guardroom-${size.w}.png`) });
    await c4.close();
    add('ダンジョン: 守護者の階層のボス部屋は gr の絵(扉 .ddr は出さない)', GR.fw && GR.im && GR.diff < 1 && !GR.ddr && !GR.bss, `たき火 ${GR.fw ? 'あり' : 'なし'}・絵 ${GR.im ? 'あり' : 'なし'}・gr との差 ${GR.diff}・扉 ${GR.ddr ? 'あり' : 'なし'}・ボスの絵 ${GR.bss ? 'あり' : 'なし'}`);
  }
  // 守護者の登場(gIntro): 扉の絵に近づいて開く(キャンバス)→ 影 → 姿を現す(鳴き声 roar)→ 名前のカットイン の順に進む
  {
    const { ctx: c5, page: p5 } = await newPage(browser, size, { reduce: false });
    await p5.evaluate(k => __T.setup(k, 12), k);
    const GI = await p5.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), seen = [], snd = [], s0 = AU.sfx; AU.sfx = (n, o) => { snd.push(n + (o ? ':' + o.f : '')); return s0(n, o); };
      DENC.foe = DENC.trp = 0; S.dgSteps = 1e6; S.dg = null; openDungeon(1); dstop(); clearInterval(DG.iv); DG.fl = 5; window.DAUTO = () => 'go';
      for (let i = 0; i < 300 && !dvImg('water'); i++) await w(20);
      dnext(); const t0 = performance.now();
      while (performance.now() - t0 < 12000 && !(BT && !$('ob').hidden)) { const o = document.getElementById('gov'); const st = !o || o.hidden ? '' : o.querySelector('.gcv') ? 'cv' : o.querySelector('.gsh') ? 'sh' : o.querySelector('.gcut') ? 'cut' : o.classList.contains('grv') ? 'rv' : ''; if (st && seen[seen.length - 1] != st) seen.push(st); await w(30); }
      AU.sfx = s0; return { seen: seen.join('>'), roar: snd.filter(x => /^roar/.test(x)).join(), door: snd.includes('door'), gdoor: !!document.querySelector('.gdoor') };
    });
    await c5.close();
    add('ダンジョン: 守護者の登場は 扉が開く→影→姿を現す(鳴き声)→名前 の順', GI.seen == 'cv>sh>rv>cut' && GI.roar == 'roar:170' && GI.door && !GI.gdoor, `順番 ${GI.seen || 'なし'}・鳴き声 ${GI.roar || 'なし'}・扉の音 ${GI.door ? 'あり' : 'なし'}`);
  }
  // テストメニュー「階層を選んで試す」: 50階層のボタン(5つ目は守護者の名前つき)→ 守護者の階層(第35階層)はたき火の選択から始まる(HP・MP 満タン)
  {
    const { ctx: c6, page: p6 } = await newPage(browser, size, { reduce: true });
    await p6.evaluate(k => __T.setup(k, 12), k);
    const GT = await p6.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)); window.DAUTO = null; tab = 'ts'; render(); $('tsga').click(); await w(100);
      const bs = [...document.querySelectorAll('#gaq [data-f]')].map(b => b.textContent); document.querySelector('#gaq [data-f="35"]').click();
      for (let i = 0; i < 200 && $('dch').hidden; i++) await w(25);
      return { bs, fl: DG.fl, bs2: DG.bs, fw: DG.fw, ch: $('dch').hidden ? '' : $('dch').innerText, full: DG.hp == DG.mx && DG.mp == DG.mmx, ga: dbe().ga, q: !!$('gaq') };
    });
    await c6.close();
    add('テストメニュー: 階層を選んで試す(守護者の階層 → たき火から)', GT.bs.length == 50 && GT.bs[4] == '5ミズチ' && GT.bs[0] == '1' && GT.fl == 35 && GT.bs2 && GT.fw && /ボスに挑む/.test(GT.ch) && /ここで帰る/.test(GT.ch) && GT.full && GT.ga == 'noxbane' && !GT.q,
      `ボタン ${GT.bs.length}個(5つ目 ${GT.bs[4]})・第${GT.fl}階層・たき火 ${GT.fw ? 'あり' : 'なし'}・選択 ${GT.ch.replace(/\s+/g, ' ').slice(0, 30)}・HP/MP ${GT.full ? '満タン' : 'NG'}`);
  }
  // 守護者戦を試す(おためし): 第5階層の守護者に勝って帰っても、本当の記録(進んだ階層・アルバム・宝玉・ログ・コイン・持ち物)は始める前のまま
  {
    const { ctx: c7, page: p7 } = await newPage(browser, size, { reduce: true });
    await p7.evaluate(k => __T.setup(k, 12), k);
    const GB = await p7.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), pick = () => JSON.stringify({ ck: S.dgCk || 0, alb: S.alb || [], gems: S.gems || {}, lg: S.lg || {}, coin: S.coin || 0, items: S.items || {}, dg: S.dg || null });
      S.coin = 321; save(); const b0 = pick(), oF = bfight; let won = 0, badge = 0;
      DFX.off = 1; window.DAUTO = (o, kind) => kind == 'para' ? 'home' : 'go';
      bfight = (e, h, d) => { BT = { en: e, mp: DG.mp, turn: 3 }; badge = !!document.getElementById('gatb'); won = 1; setTimeout(() => d(1, {}, DG.hp), 50); };
      gaGo(5); const t0 = performance.now();
      while (performance.now() - t0 < 20000 && (S.gaT || !won)) { const b = document.getElementById('brn'), h = document.querySelector('#dcb [data-k="home"]'); if (b && b.offsetParent) b.click(); else if (h && !$('dch').hidden) h.click(); await w(100); }
      bfight = oF; const r = { won, badge, same: pick() == b0, gaT: !!S.gaT, bk: !!localStorage.getItem('walkmon-gabk'), badge2: !!document.getElementById('gatb') };
      if (!r.same) r.diff = [b0.slice(0, 120), pick().slice(0, 120)]; return r;
    });
    await c7.close();
    add('ダンジョン: 守護者戦のおためしで勝っても本当の記録は変わらない', GB.won && GB.badge && GB.same && !GB.gaT && !GB.bk && !GB.badge2,
      `勝った ${GB.won ? 'はい' : 'いいえ'}・おためし中の表示 ${GB.badge ? 'あり' : 'なし'}・記録 ${GB.same ? '始める前と同じ' : '変わった ' + JSON.stringify(GB.diff)}・おためしの印 ${GB.gaT || GB.bk ? '残った' : '消えた'}`);
  }
  // 階段: 道の終わりでは階段のつきあたりの絵(st)に切りかわり、階段の物(.dstr)は出さない。着くと入る演出(DG.stE)をしてから次へ
  {
    const { ctx: c8, page: p8 } = await newPage(browser, size, { reduce: false });
    await p8.evaluate(k => __T.setup(k, 12), k);
    const ST = await p8.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), c = document.getElementById('dcv');
      DVCV.length = 0; DENC.foe = DENC.trp = 0; window.DAUTO = null; S.dgSteps = 1e6; S.dg = null; openDungeon(1); dstop(); DG.fl = 2; dfloor(); DG.evs = []; DG.pg = dLen(); dui();
      for (let i = 0; i < 300 && !(window.DGVIEW && DGVIEW.water && DGVIEW.water.si && dvImg('water')); i++) await w(20); await w(300);
      const G = DGVIEW.water, m = dvMix(G, 1, 'st'), o = document.createElement('canvas'); o.width = c.width; o.height = c.height; const x = o.getContext('2d'), sc = Math.max(o.width / m.width, o.height / m.height) * 1.04;
      x.fillStyle = '#000'; x.fillRect(0, 0, o.width, o.height); x.drawImage(m, (o.width - m.width * sc) / 2, (o.height - m.height * sc) / 2, m.width * sc, m.height * sc);
      const a = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, b = x.getImageData(0, 0, c.width, c.height).data; let d = 0; for (let i = 0; i < a.length; i += 4) d += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      return { diff: +(d / (a.length / 4)).toFixed(2), dstr: !!document.querySelector('#dob .dstr') };
    });
    const ST2 = await p8.evaluate(async () => { const w = ms => new Promise(r => setTimeout(r, ms)); DG.pg = dLen(); dgo(); let e = 0; for (let i = 0; i < 100 && !DG.bs; i++) { if (DG.stE) e = 1; await w(30); } return { e, bs: !!DG.bs }; });
    await c8.close();
    add('ダンジョン: 道の終わりは階段の絵(st)に切りかわり、階段の物(.dstr)は出ない', ST.diff < 1 && !ST.dstr && ST2.e && ST2.bs, `st との差 ${ST.diff}・階段の物 ${ST.dstr ? 'あり' : 'なし'}・入る演出 ${ST2.e ? 'あり' : 'なし'} → ${ST2.bs ? 'ボス部屋へ' : '進まない'}`);
  }
  // 階段が奥から近づく: 残り1段ぶん(PER)では st のぼかした絵が画面の 1/K の大きさで描かれ、着くと止め絵(画面いっぱい)
  {
    const { ctx: cC, page: pC } = await newPage(browser, size, { reduce: false });
    await pC.evaluate(k => __T.setup(k, 12), k);
    const AP = await pC.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), fr = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))), c = document.getElementById('dcv');
      DVCV.length = 0; DENC.foe = DENC.trp = 0; window.DAUTO = null; S.dgSteps = 1e6; S.dg = null; openDungeon(1); dstop(); DG.fl = 2; dfloor(); DG.evs = []; DG.pg = dLen() - DVW.PER / DK; dui();
      for (let i = 0; i < 300 && !(window.DGVIEW && DGVIEW.water && DGVIEW.water.si && dvImg('water') && c.classList.contains('im')); i++) await w(20); await w(200);
      const G = DGVIEW.water, M = dvMix(G, 1, 'st'), x = c.getContext('2d'), o0 = x.drawImage, ws = []; x.drawImage = function (...a) { if (a[0] === M || a[0] === DVM.get(M)) ws.push({ m: a[0] === M ? 'st' : 'mask', w: a[a.length - 2] }); return o0.apply(this, a); };
      await fr(); const near = ws.slice(-1)[0], full = Math.max(c.width / M.width, c.height / M.height) * 1.04 * M.width;
      ws.length = 0; DG.pg = dLen(); await fr(); const at = ws.slice(-1)[0]; x.drawImage = o0; return { near, at, full, cw: c.width };
    });
    await pC.evaluate(() => { DG.pg = dLen() - 2 * DVW.PER / DK; });
    await pC.waitForTimeout(300);
    if (size.w == 375) await pC.screenshot({ path: path.join(OUT, `dungeon-stair-${size.w}.png`) });
    await cC.close();
    const r1 = AP.near ? AP.near.w / AP.full : 0;
    add('ダンジョン: 階段は奥から近づく(残り1段で画面の1/2.6の大きさ → 着くと止め絵)', AP.near && AP.near.m == 'mask' && Math.abs(r1 - 1 / 2.6) < .02 && AP.near.w < AP.cw && AP.at && AP.at.m == 'st' && Math.abs(AP.at.w - AP.full) < 1,
      `残り1段 ${AP.near ? (AP.near.m == 'mask' ? 'ぼかした絵' : '止め絵') + '・止め絵の ' + r1.toFixed(3) + '倍' : '描いていない'} → 着く ${AP.at ? (AP.at.m == 'st' ? '止め絵' : 'ぼかした絵') + '・はば ' + Math.round(AP.at.w) + '/' + Math.round(AP.full) : '描いていない'}`);
  }
  // 階段の合成の絵: 水の第2階層は通路の絵 f[1] に st の入口を楕円で切りぬいてのせた 600x800 の絵を作り、2回目は同じ物(キャッシュ)。消失点は vy[1]
  {
    const { ctx: cM, page: pM } = await newPage(browser, size, { reduce: true });
    await pM.evaluate(k => __T.setup(k, 12), k);
    const MX = await pM.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)); DVCV.length = 0; dvImg('water'); for (let i = 0; i < 300 && !dvImg('water'); i++) await w(20);
      const G = dvImg('water'), a = dvMix(G, 1, 'st'), b = dvMix(G, 1, 'st'), x = a.getContext('2d'), px = (u, v) => [...x.getImageData(Math.round(u * 600), Math.round(v * 800), 1, 1).data.slice(0, 3)];
      const t = document.createElement('canvas'); t.width = 600; t.height = 800; const y = t.getContext('2d'); y.drawImage(G.im[1], 0, 0, 600, 800); const q = [...y.getImageData(30, 760, 1, 1).data.slice(0, 3)];
      return { same: a === b, w: a.width, h: a.height, vy: a.vy == G.vy[1], edge: px(.05, .95).join() == q.join(), cache: G.mx && G.mx.st1 === a };
    });
    await cM.close();
    add('ダンジョン: 階段の合成の絵(水の第2階層。600x800・キャッシュ・消失点 vy[1]・はしは通路の絵)', MX.same && MX.cache && MX.w == 600 && MX.h == 800 && MX.vy && MX.edge,
      `大きさ ${MX.w}x${MX.h}・2回目 ${MX.same ? '同じ物' : '作り直し'}・消失点 ${MX.vy ? 'vy[1]' : 'NG'}・はし ${MX.edge ? '通路の絵' : 'ちがう'}`);
  }
  // Canvaの絵(CVVIEW): 水の洞窟・風の遺跡は cvview_エリア.js を使い、階段=st[fi]・分かれ道=fork[fi](選べない入口は f[fi] でふさぐ)。風は br=1
  {
    const { ctx: cV, page: pV } = await newPage(browser, size, { reduce: true });
    await pV.evaluate(k => __T.setup(k, 12), k);
    const CV = await pV.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)); for (let i = 0; i < 400 && !(dvImg('water') && dvImg('wind')); i++) await w(20);
      const G = dvImg('water'), V = dvImg('wind'), sc = [...document.scripts].map(e => e.getAttribute('src') || '').filter(x => /view_(water|wind)/.test(x)).sort().join();
      const st = [0, 1, 2, 3].every(fi => { const e = dvMix(G, fi, 'st'); return e === G.sis[fi] && e.vy == G.vy[fi]; }), fk = [0, 1, 2, 3, 4].every(fi => dvMix(G, fi, 'fork', ['l', 'm', 'r']) === G.fis[fi]);
      const m = dvMix(G, 0, 'fork', ['l', 'm']), pt = (im, u, v) => { const c = document.createElement('canvas'); c.width = 600; c.height = 800; const x = c.getContext('2d'); x.drawImage(im, 0, 0, 600, 800); return [...x.getImageData(u * 600, v * 800, 1, 1).data.slice(0, 3)].join(); };
      return { cv: G === CVVIEW.water && !!G.cv, sc, st, fk, cache: m === dvMix(G, 0, 'fork', ['l', 'm']) && m !== G.fis[0], r: pt(m, .72, .47) == pt(G.im[0], .72, .47), l: pt(m, .28, .47) == pt(G.fis[0], .28, .47), wind: V === CVVIEW.wind && !!V.cv && V.br == 1 && dvMix(V, 0, 'fork', ['m', 'r']) !== V.fis[0] && !!CVFK.wind && !!CVST.wind && !!CVGDR.wind };
    });
    await cV.close();
    add('ダンジョン: 水の洞窟・風の遺跡は Canva の絵(CVVIEW。階ごとの st・fork、選べない入口は通路の絵でふさぐ。風は br=1)', CV.cv && CV.sc == 'cvview_water.js,cvview_wind.js' && CV.st && CV.fk && CV.cache && CV.r && CV.l && CV.wind,
      `水 ${CV.cv ? 'CVVIEW' : 'NG'}・読み込み ${CV.sc}・階段 ${CV.st ? 'st[fi]' : 'NG'}・分かれ道 ${CV.fk ? 'fork[fi]' : 'NG'}・右の入口 ${CV.r ? '通路の絵' : 'NG'}・左の入口 ${CV.l ? 'そのまま' : 'NG'}・合成 ${CV.cache ? '1回だけ' : 'NG'}・風 ${CV.wind ? 'CVVIEW' : 'NG'}`);
  }
  // 横スクロール(yoko_water.js): 水の洞窟は横スクロールの画面(背景の高さ360・上の札・キャラ)、風の遺跡も横スクロール(yoko_wind.js・緑のエンブレム)。読めなければ一人称にもどる。1〜4階の終わりは階段の手前にボスが立つ
  {
    const { ctx: cY, page: pY } = await newPage(browser, size, { yoko: 1 });
    await pY.evaluate(k => __T.setup(k, 12), k);
    const YKR = await pY.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)); DENC.foe = DENC.trp = 0; S.dg = null; openDungeon(); DG.evs.forEach(e => e.done = 1);
      for (let i = 0; i < 300 && !(YK && YK.Y); i++) await w(20); await w(200);
      const od = document.getElementById('od'), r = { yk: od.classList.contains('yk'), h: $('dsc').clientHeight, nm: $('ykan').textContent, sc: $('yksc').textContent, hero: $('ykh').offsetWidth, /* 段階ごとの拡大(poseTick の scale)をかける前の幅 */
        src: [...document.scripts].some(e => (e.getAttribute('src') || '') == 'yoko_water.js'), classic: getComputedStyle($('dcv')).display == 'none' };
      dstop(); DG.pg = dLen() - 1; DG.sk = null; dgo(); let t = 0; for (; t < 400 && !DG.bs; t++) await w(20); await w(100); r.stair = DG.bs == 1 && YK.sf != 1 && !!document.querySelector('#dob .ykbo') && !/たき火/.test($('dev').innerHTML);
      DG.run = 0; await w(50); openDungeon(); dstop(); DG.fl = 6; for (let i = 0; i < 300 && !(YK && YK.d == 'wind' && YK.Y && od.classList.contains('yk')); i++) await w(20); await w(200);
      r.wind = od.classList.contains('yk') && $('ykan').textContent == 'そよ風の中庭' && $('ykae').textContent == 'WIND RUINS' && /63, 215, 118/.test($('ykem').style.background);
      YKF.wind = 1; await w(200); r.back = !od.classList.contains('yk'); delete YKF.wind; DG.run = 0; return r;
    });
    await cY.close();
    add('ダンジョン: 水の洞窟は横スクロール(yoko_water.js・背景の高さ360・階層名と区画)。風も横スクロール(緑)、読めなければ一人称', YKR.yk && YKR.h == 360 && YKR.nm == 'しずくの洞窟' && YKR.sc == '1-1' && Math.round(YKR.hero) == 56 && YKR.src && YKR.classic && YKR.wind && YKR.back,
      `水 ${YKR.yk ? '横スクロール' : 'NG'}・背景 ${YKR.h}px・${YKR.nm} ${YKR.sc}・キャラ ${YKR.hero}px・読み込み ${YKR.src ? 'OK' : 'NG'}・風 ${YKR.wind ? '横スクロール' : 'NG'}・読めないとき ${YKR.back ? '一人称' : 'NG'}`);
    add('ダンジョン: 横スクロールの1〜4階の終わりは、階段の手前の道にボスが立つ(たき火の絵なし・第1階層)', YKR.stair, YKR.stair ? 'ボスが道に立つ' : 'ボスが出ない');
  }
  // 横スクロールの分かれ道: ボタンが「ひだり・まっすぐ・みぎ」の3つになり、通れない方は押せない。絵は forkL(左が通れない)。まっすぐを選ぶと区画が1つ進む(2-1 → 2-2)
  {
    const { ctx: cF, page: pF } = await newPage(browser, size, { yoko: 1 });
    await pF.evaluate(k => __T.setup(k, 12), k);
    const YF = await pF.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), until = async (f, n = 400) => { for (let i = 0; i < n && !f(); i++) await w(20); };
      window.DAUTO = null; DENC.foe = DENC.trp = 0; S.dgCk = 5; S.dg = null; openDungeon(2); await until(() => YK && YK.Y);
      DG.evs = DG.evs.filter(e => e.k == 'frk'); const F = DG.evs[0]; F.p = ['m', 'r']; dstop(); DG.pg = F.at - 1; DG.sk = null; DG.s0 = DG.s1 = DG.pg; dgo();
      await until(() => !$('ykfk').hidden); const bs = [...document.querySelectorAll('#ykfk button')], r = { n: bs.filter(b => b.offsetWidth > 0).length, t: bs.map(b => b.textContent.trim()).join('/'), dis: bs.map(b => b.disabled ? 1 : 0).join(''),
        main: $('ykbt').offsetWidth == 0, msg: $('ykm').textContent, img: ykFkKey(F), s0: $('yksc').textContent };
      bs[0].click(); await w(400); r.still = !!DCQ && !$('ykfk').hidden; bs[1].click(); await until(() => $('yksc').textContent == '2-2' && !YK.fa, 600);
      r.s1 = $('yksc').textContent; r.back = $('ykbt').offsetWidth > 0; DG.run = 0; return r;
    });
    await cF.close();
    add('ダンジョン: 横スクロールの分かれ道は「ひだり・まっすぐ・みぎ」の3つ(通れない方は押せない・絵は通れる入口で選ぶ・選ぶと区画+1)', YF.n == 3 && YF.dis == '100' && YF.main && YF.still && /分かれ道/.test(YF.msg) && YF.img == 'forkL' && YF.s0 == '2-1' && YF.s1 == '2-2' && YF.back,
      `ボタン ${YF.n}つ(${YF.t})・押せない ${YF.dis}・左を押すと ${YF.still ? 'そのまま' : '進んだ'}・絵 ${YF.img}・区画 ${YF.s0} → ${YF.s1}・メッセージ「${YF.msg}」`);
  }
  // 横スクロールの階ごとの絵: 風の遺跡2階(第7階層)は yoko_wind_2.js を読み、side・pos.steps がその階の値になる(door0 はエリアのまま)
  {
    const { ctx: cK, page: pK } = await newPage(browser, size, { yoko: 1 });
    await pK.evaluate(k => __T.setup(k, 12), k);
    const YK2 = await pK.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), until = async (f, n = 500) => { for (let i = 0; i < n && !f(); i++) await w(20); };
      DENC.foe = DENC.trp = 0; S.dgCk = 10; S.dg = null; openDungeon(7); dstop();
      const D = () => window.YOKOF && YOKOF.wind && YOKOF.wind[2]; await until(() => YK && YK.Y && D() && YK.Y.im.side.src == D().side);
      const r = { side: !!(D() && YK.Y.im.side.src == D().side), st: !!(D() && JSON.stringify(YK.Y.pos.steps) == JSON.stringify(D().pos.steps)), door: YK.Y.im.door0 === YOKO.wind.im.door0 };
      DG.run = 0; return r;
    });
    await cK.close();
    add('ダンジョン: 横スクロールの1〜4階は階ごとの絵(風の遺跡2階=yoko_wind_2.js の side・steps。扉はエリアのまま)', YK2.side && YK2.st && YK2.door, `side ${YK2.side ? 'OK' : 'NG'}・steps ${YK2.st ? 'OK' : 'NG'}・扉 ${YK2.door ? 'OK' : 'NG'}`);
  }
  // 横スクロールの守護者の登場: 水の洞窟5階のいちばん奥で扉(door0)→ 部屋(room)・名前の帯・バトル開始の場面が出て、最後に今の守護者戦(ミズチ)になる
  {
    const { ctx: cG, page: pG } = await newPage(browser, size, { yoko: 1 });
    await pG.evaluate(k => __T.setup(k, 12), k);
    const YG = await pG.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), until = async (f, n = 1500) => { for (let i = 0; i < n && !f(); i++) await w(20); };
      window.DAUTO = (o, k) => k == 'path' ? 'go' : o[0].k; DENC.foe = DENC.trp = 0; S.dgCk = 5; S.dg = null; openDungeon(5); await until(() => YK && YK.Y);
      DG.evs = []; dstop(); DG.pg = dLen() - 1; DG.sk = null; DG.s0 = DG.s1 = DG.pg; dgo(); const r = {};
      await until(() => DG.bs); await w(100); r.door = /最深部/.test($('ykm').textContent);
      await until(() => YK.g && YK.g.st == 'room'); r.room = !!(YK.g && YK.g.st == 'room');
      await until(() => /ykgb in/.test($('ykgb').className)); r.band = $('ykgb').textContent; await until(() => !$('ykgs').hidden); r.bs = $('ykgs').textContent;
      await until(() => !$('ob').hidden && BT && BT.en); r.fight = !!(BT && BT.en && BT.en.ga == 'mizuchi'); await w(400); r.end = !YK.g; DG.run = 0; if (BT) BT.en.hp = 0; return r;
    });
    await cG.close();
    add('ダンジョン: 水の洞窟5階は横スクロールで守護者の部屋と登場(扉→部屋→名前の帯→バトル開始)を見せて、守護者戦になる', YG.door && YG.room && /水の守護者ミズチ/.test(YG.band) && /バトル開始/.test(YG.bs) && YG.fight && YG.end,
      `扉 ${YG.door ? 'OK' : 'NG'}・部屋 ${YG.room ? 'OK' : 'NG'}・帯「${YG.band}」・「${YG.bs}」・守護者戦 ${YG.fight ? 'ミズチ' : 'NG'}・かたづけ ${YG.end ? 'OK' : 'NG'}`);
  }
  // 階層を選んで試す: 第12階層を選ぶと入口から歩き始め、終わったら(ひきかえす)本当の記録は元のまま
  {
    const { ctx: c9, page: p9 } = await newPage(browser, size, { reduce: true });
    await p9.evaluate(k => __T.setup(k, 12), k);
    const FT = await p9.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)), pick = () => JSON.stringify({ ck: S.dgCk || 0, alb: S.alb || [], gems: S.gems || {}, lg: S.lg || {}, coin: S.coin || 0, items: S.items || {}, dg: S.dg || null, st: S.st });
      DENC.foe = DENC.trp = 0; window.DAUTO = (o, kind) => kind == 'back' ? 'yes' : o[0].k; S.coin = 77; save(); const b0 = pick();
      tab = 'ts'; render(); $('tsga').click(); await w(100); document.querySelector('#gaq [data-f="12"]').click(); await w(1500);
      const r = { fl: DG.fl, run: DG.run && !DG.pause && !DG.bs, pg: DG.pg, full: DG.hp == DG.mx && DG.mp == DG.mmx, badge: !!document.getElementById('gatb') };
      $('dbk').click(); for (let i = 0; i < 200 && S.gaT; i++) await w(30);
      return Object.assign(r, { same: pick() == b0, gaT: !!S.gaT, bk: !!localStorage.getItem('walkmon-gabk') });
    });
    await c9.close();
    add('ダンジョン: 階層を選んで試す(第12階層の入口から歩き、終わると記録は元のまま)', FT.fl == 12 && FT.run && FT.pg > 0 && FT.full && FT.badge && FT.same && !FT.gaT && !FT.bk,
      `第${FT.fl}階層・${FT.run ? '歩いている' : '止まっている'}(進み ${(+FT.pg).toFixed(1)})・HP/MP ${FT.full ? '満タン' : 'NG'}・おためし中 ${FT.badge ? 'あり' : 'なし'}・記録 ${FT.same ? '元のまま' : '変わった'}・おためしの印 ${FT.gaT || FT.bk ? '残った' : '消えた'}`);
  }
  // 歩き方: 道の先は同じ絵を 1/K ずつ小さくして3段つなぐ(DVZ の 1.25倍→もどる重ね合わせはない)。分かれ道の止め絵では粒を出さない
  {
    const { ctx: cA, page: pA } = await newPage(browser, size, { reduce: false });
    await pA.evaluate(k => __T.setup(k, 12), k);
    const WK = await pA.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)); DENC.foe = DENC.trp = 0; window.DAUTO = null; S.dgSteps = 1e6; S.dg = null; openDungeon(1); dstop();
      for (let i = 0; i < 300 && !dvImg('water'); i++) await w(20); const G = dvImg('water'), c = document.createElement('canvas'); c.width = 300; c.height = 400; const x = c.getContext('2d'), ws = [], o0 = x.drawImage, f0 = x.fillRect; let px = 0;
      x.drawImage = function (...a) { ws.push(a[a.length - 2]); return o0.apply(this, a); }; x.fillRect = function (...a) { if (a[2] < 20) px++; return f0.apply(this, a); };
      const r = { dvz: typeof DVZ != 'undefined' }; dvDraw(x, G, 300, 400, { fi: 0, cam: 1.3, d: 'water', ox: 0, oy: 0 }); dvDraw(x, G, 300, 400, { fi: 0, cam: 1.4, d: 'water', ox: 0, oy: 0 });
      r.n = ws.length; r.rat = ws.slice(0, 4).map((v, i, a) => i ? +(a[i - 1] / v).toFixed(2) : 1).slice(1); r.px = px;
      px = 0; dvDraw(x, G, 300, 400, { fi: 0, cam: 1.5, d: 'water', ox: 0, oy: 0, ek: 'fork', ed: 0, fp: ['l', 'm', 'r'] }); r.pxF = px; return r;
    });
    await cA.close();
    add('ダンジョン: 歩き方は同じ絵を奥に3段つなぐ(DVZ の重ね合わせなし・分かれ道では粒なし)', !WK.dvz && WK.n == 8 && WK.rat.every(v => v == 2.6) && WK.px > 0 && WK.pxF == 0,
      `DVZ ${WK.dvz ? 'あり' : 'なし'}・1回に描く絵 ${WK.n / 2}枚・段ごとの倍率 ${WK.rat.join('/')}・粒 ${WK.px}個 → 分かれ道 ${WK.pxF}個`);
  }
  // ダンジョンのバトルの背景: 風の第7階層のふつうの戦闘は、その階の通路の絵(f[1])を #ar の背景にする
  {
    const { ctx: cB, page: pB } = await newPage(browser, size, { reduce: true });
    await pB.evaluate(k => __T.setup(k, 12), k);
    const BG = await pB.evaluate(async () => {
      const w = ms => new Promise(r => setTimeout(r, ms)); window.DAUTO = () => 'go'; DFX.off = 1; DENC.foe = DENC.trp = 0; S.dgSteps = 1e6; S.dg = null; openDungeon(); dstop(); DG.fl = 7; dfloor(); DG.evs = [];
      for (let i = 0; i < 300 && !dvImg('wind'); i++) await w(20); devent('foe'); for (let i = 0; i < 200 && !(BT && !$('ob').hidden && !BT.busy); i++) await w(30); await w(500);
      const a = $('ar'), bg = a.style.background; return { bgi: a.dataset.bgi, img: bg.includes(dvImg('wind').f[1].slice(0, 200)), dun: !!(BT && BT.dun) };
    });
    if (size.w == 375) await pB.screenshot({ path: path.join(OUT, `dungeon-battle-bg-${size.w}.png`) });
    await cB.close();
    add('ダンジョン: バトルの背景にその階の通路の絵が入る(風の第7階層)', BG.dun && BG.bgi == 'f1' && BG.img, `バトル ${BG.dun ? 'ダンジョン' : 'NG'}・背景 ${BG.bgi || 'dcave'}・通路の絵 ${BG.img ? 'あり' : 'なし'}`);
  }
  add('ダンジョン(冒険)のエラー', !errors.length, errors.length ? errors.slice(0, 3).join(' / ') : 'エラーなし');
  await ctx.close();
}

// ---------- ダンジョンのバトル: 出現の演出とリザルト ----------
async function fxCheck(browser, size) {
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  await page.evaluate(k => __T.setup(k, 12), k);
  const W = `const w = ms => new Promise(r => setTimeout(r, ms)), until = async (f, n = 400) => { for (let i = 0; i < n && !f(); i++) await w(25); return f(); }, $ = id => document.getElementById(id);`;
  const ev = (src, arg) => page.evaluate(new Function('arg', `return (async () => { ${W} ${src} })()`), arg);
  const px = `[${size.w}px] `;
  // 写真のために演出をゆっくりにする(ピクセル化の途中・影から現れるところ)
  await ev(`DENC.foe = DENC.trp = 0; window.DAUTO = null; if (DAU) dauto(); S.dgSteps = 1e6; S.dg = null; openDungeon(); DG.evs = [{ at: 60, k: 'box', done: 0 }]; await w(1200); dstop();
    Object.assign(DFX, { ex: 4800, mo: 9600, up: 8000, rv: 2400 }); window.__pr = devent('foe'); await until(() => !$('dpxc').hidden); await w(1400); return 0;`);
  await page.screenshot({ path: path.join(OUT, `dungeon-fx-pixel-${size.w}.png`) });
  await ev(`await until(() => !$('ob').hidden, 600); await w(1700); return 0;`);
  await page.screenshot({ path: path.join(OUT, `dungeon-fx-shadow-${size.w}.png`) });
  const A = await ev(`await until(() => BT && !BT.busy, 600); const r = { ob: !$('ob').hidden, n: BT.en.n, log: $('blog') ? $('blog').textContent : '', c0: !$('c0').disabled, dex: $('dex').hidden, px: $('dpxc').hidden, up: $('dup').hidden };
    Object.assign(DFX, { ex: 600, mo: 1200, up: 1000, rv: 300 }); BT.turn = 3; BT.busy = 1; bend(1); await until(() => !$('brs').hidden); await w(400); const b = $('brs'), bt = $('brn');
    r.res = { t: b.innerText, h: bt.getBoundingClientRect().height, hp: !!b.querySelector('.hpb i'), mp: !!b.querySelector('.hpb.m i'), inc: Object.keys(DG.inc).length }; return r;`);
  await page.screenshot({ path: path.join(OUT, `dungeon-fx-result-${size.w}.png`) });
  const A2 = await ev(`await w(2500); const still = !$('brs').hidden; $('brn').click(); await w(300); return { still, od: !$('od').hidden && $('brs').hidden, m: $('odm').textContent };`);
  // タップで飛ばす・オートONは短い・オートONでリザルトが自動で閉じる・逃げたときはリザルトなし
  const B = await ev(`dstop(); Object.assign(DFX, { ex: 4800, mo: 9600, up: 8000, rv: 2400 }); const t0 = performance.now(); window.__pr = devent('foe'); await until(() => !$('dex').hidden); await w(300);
    $('ov').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await until(() => !$('ob').hidden && BT && !BT.busy); const skip = performance.now() - t0; Object.assign(DFX, { ex: 600, mo: 1200, up: 1000, rv: 300 });
    BT.busy = 1; bend(1); await until(() => !$('brs').hidden); $('brn').click(); await w(200); dstop();
    // ふつうの長さ(オートOFF)
    let t1 = performance.now(); window.__pr = devent('foe'); await until(() => !$('ob').hidden && BT && !BT.busy); const man = performance.now() - t1;
    BT.busy = 1; bend(1); await until(() => !$('brs').hidden); $('brn').click(); await w(200); dstop();
    // オートON: 演出が短く、リザルトは自動で閉じる
    dauto(); t1 = performance.now(); window.__pr = devent('foe'); await until(() => !$('ob').hidden && BT && !BT.busy); const auto = performance.now() - t1;
    BT.busy = 1; BT.auto = false; bend(1); await until(() => !$('brs').hidden); const t2 = performance.now(); await until(() => $('brs').hidden, 200); const close = performance.now() - t2, back = !$('od').hidden; dauto(); dstop();
    // 逃げる(リザルトは出さない)
    let seen = false; window.__pr = devent('foe'); await until(() => !$('ob').hidden && BT && !BT.busy && !$('c4').disabled); const iv = setInterval(() => { if (!$('brs').hidden) seen = true; }, 10);
    const oR = Math.random; let n0 = 0; Math.random = () => n0++ ? oR() : 0; $('c4').click(); await until(() => !$('od').hidden); Math.random = oR; await w(200); clearInterval(iv); const ft = $('odm').textContent; dstop(); clearInterval(DG.iv); DG.run = 0; $('ov').hidden = true;
    return { skip: Math.round(skip), man: Math.round(man), auto: Math.round(auto), close: Math.round(close), back, seen, ft };`);
  add(px + 'ダンジョン: 出現の演出(「!」→モザイク→影から現れる・敵のアップなし)のあとバトルになり「○○があらわれた!」', A.ob && A.c0 && A.dex && A.px && A.up && A.log.includes(A.n.replace(/^✨/, '') ) && /あらわれた/.test(A.log) && B.man >= 1600 && B.man < 3500 && B.auto >= 1000 && B.auto < B.man * .7,
    `${A.n}とバトル・コマンド${A.c0 ? '押せる' : '押せない'}、演出 オートOFF ${B.man}ms・オートON ${B.auto}ms`);
  add(px + 'ダンジョン: 画面のタップで演出を飛ばせる', B.skip < 1500, `ゆっくり(約25秒)の演出をタップ → ${B.skip}msでバトル`);
  add(px + 'ダンジョン: 勝ったらリザルトが出る(敵・ターン・獲得・HP/MPゲージ・つぎへ44px以上)', /勝利!/.test(A.res.t) && A.res.t.includes(A.n + 'を倒した') && /3ターン/.test(A.res.t) && /獲得/.test(A.res.t) && A.res.hp && A.res.mp && A.res.h >= 44,
    A.res.t.replace(/\n+/g, ' / ').slice(0, 120) + ` / ボタン${Math.round(A.res.h)}px`);
  add(px + 'ダンジョン: リザルトは「つぎへ」で歩く画面に戻る(オートOFFは待つ)', A2.still && A2.od && /撃退/.test(A2.m), `2.5秒後も${A2.still ? '待つ' : '閉じた'} → つぎへ → ${A2.od ? '歩く画面' : '戻らない'}「${A2.m}」`);
  add(px + 'ダンジョン: オートONでリザルトが自動で閉じる', B.close >= 1200 && B.close < 2500 && B.back, `${B.close}msで閉じて${B.back ? '歩く画面' : '戻らない'}`);
  add(px + 'ダンジョン: 逃げたときはリザルトが出ない', !B.seen && /うまく逃げきった/.test(B.ft), `リザルト${B.seen ? 'が出た' : 'なし'} →「${B.ft}」`);
  add(px + 'ダンジョンの演出・リザルトのエラー', !errors.length, errors.length ? errors.slice(0, 3).join(' / ') : 'エラーなし');
  await ctx.close();
}

// ---------- ショップ: 買う・売るでコインと持ち物が増減する(受付の写真も撮る) ----------
// コロッセオ: 今の段階と1つ上のクラスだけ選べる。招待状が1枚減って8体のトーナメント。1回戦のあと受付に戻り(15%回復)、次へ進むと準決勝。優勝で次のランクが開く
async function colCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true, speed: 4 });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.items = { inv: 2 }; Object.assign(S.st, { atk: 99999, matk: 99999, spd: 9999 }); DAU = false; }, k);
  await page.evaluate(() => setTab('tr')); await sleep(450); await page.evaluate(() => mapGo('col')); await sleep(200); await page.click('#clgo'); await sleep(150);
  const cls = await page.evaluate(() => [1, 2, 3, 4, 5].map(g => !document.querySelector(`.clr[data-g="${g}"]`).disabled));
  add('コロッセオ: 選べるのは今の段階と1つ上のクラスだけ(成熟体なら成熟体・完全体)', cls.join() == 'false,false,true,true,false', '選べる: ' + cls.map((x, i) => x ? i + 1 : '').filter(Boolean).join(','));
  await page.click('.clr[data-g="3"]'); await sleep(150); await page.click('.clr[data-r="0"]'); await sleep(150); await page.click('#clok');
  const r = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), until = async f => { for (let i = 0; i < 400 && !f(); i++) await w(40); return f(); }, r = { b: [] };
    for (let i = 0; i < 3; i++) {
      await until(() => BT && BT.col && !$('ob').hidden && BT.en.hp > 0 && BT.turn == 0 && !BT.busy && r.b.length == i);
      r.b.push({ t: $('bt').textContent, php: BT.php, flee: $('c4').disabled, inv: S.items.inv, br: r.br });
      if (i < 2) { BT.php = Math.round(BT.pmax / 2); BT.mp = 0; }
      bturn({ k: 'sk', s: NATK(S.attr) });
      if (i < 2) { await until(() => $('clnx') && !$('ocl').hidden); r.b[i].desk = { hp: CL.hp, mx: hrtAdd(S.st).hp, txt: $('ocl').textContent, q: !!$('clq'), w: CL.W[i].length }; $('clnx').click(); await until(() => $('ocl').querySelector('.clbr')); r.br = $('ocl').querySelectorAll('.cle').length; }
    }
    await until(() => $('clend')); r.res = $('ocl').textContent; r.col = JSON.parse(JSON.stringify(S.col)); r.gc = S.items.gcoin;
    return r;
  });
  const b = r.b, d = b[0].desk || {};
  add('コロッセオ: 1回戦のあと受付に戻り(HP・MP15%回復)、次へ進むと準決勝になる', b.length == 3 && b[0].inv == 1 && b.every(x => x.flee) && d.q && /次へ進む/.test(d.txt) && d.w == 4 && d.hp == Math.round(d.mx / 2) + Math.round(d.mx * .15) && b[1].php == d.hp && /準決勝/.test(b[1].t) && b[1].br == 8,
    `招待状 ${b[0].inv}・受付「${(d.txt || '').slice(0, 30)}…」HP ${d.hp}/${d.mx}・2戦目のHP ${b[1] && b[1].php}・表の子 ${b[1] && b[1].br}体`);
  add('コロッセオ: 優勝で次のランクが開き、トロフィーとガチャコインがもらえる', r.col.o[3] == 1 && r.col.tr['3-0'] && r.gc == 1 && /優勝/.test(r.res) && /中級が開いた/.test(r.res), `開いたランク ${r.col.o[3]}・トロフィー ${Object.keys(r.col.tr).join(',')}・ガチャコイン ${r.gc}`);
  if (errors.length) add('コロッセオ(エラーなし)', false, errors.slice(0, 2).join(' / '));
  await ctx.close();
}
async function shopCheck(browser) {
  const size = WIDTHS[0];
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.coin = 500; S.items = { herb: 9, apot: 1 }; save(); render(); }, k);
  const R = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), r = {};
    document.querySelector('.pill.cn').click(); await w(200);
    r.front = !$('osh').hidden && /買う/.test($('osh').innerText) && /売る/.test($('osh').innerText) && /やめる/.test($('osh').innerText) && !!$('osh').querySelector('.gyfa');
    return r;
  });
  await page.screenshot({ path: path.join(OUT, `shop-front-${size.w}.png`) });
  const R2 = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), r = {}, q = s => $('osh').querySelector(s);
    // 回復薬を3個買う(80×3)
    $('shbuy').click(); await w(50); r.herbDis = q('.shr[data-k="herb"]').disabled; q('.shr[data-k="pot"]').click(); await w(50); $('shp').click(); await w(30); $('shp').click(); await w(30); $('shok').click(); await w(50);
    r.c1 = S.coin; r.pot = S.items.pot;
    // 導きの石は1日1個(2個目は売り切れ)
    $('shbuy').click(); await w(50); q('.shr[data-k="wstone"]').click(); await w(50); r.wsMax = $('shp').disabled; $('shok').click(); await w(50); r.c2 = S.coin; r.ws = S.items.wstone;
    $('shbuy').click(); await w(50); r.wsSold = q('.shr[data-k="wstone"]').disabled && /売り切れ/.test(q('.shr[data-k="wstone"]').textContent); $('shbk').click(); await w(50);
    // 売る: 古代の回復薬1個(125)・薬草2個(15×2)
    $('shsell').click(); await w(50); $('shsi').click(); await w(50); r.sellKeys = [...$('osh').querySelectorAll('.shi')].map(b => b.dataset.k).join();
    q('.shi[data-k="apot"]').click(); await w(50); $('shok').click(); await w(50); r.c3 = S.coin; r.apot = S.items.apot || 0;
    $('shsell').click(); await w(50); $('shsi').click(); await w(50); q('.shi[data-k="herb"]').click(); await w(50); $('shp').click(); await w(30); $('shok').click(); await w(50); r.c4 = S.coin; r.herb = S.items.herb;
    $('shx').click(); await w(1300); r.closed = $('ov').hidden; return r;
  });
  const ok = R.front && R2.herbDis && R2.c1 == 260 && R2.pot == 3 && R2.wsMax && R2.c2 == 110 && R2.ws == 1 && R2.wsSold && R2.c3 == 235 && R2.apot == 0 && R2.c4 == 265 && R2.herb == 7 && R2.closed && !/seed|slab/.test(R2.sellKeys) && !errors.length;
  add('ショップ: 買う・売るでコインと持ち物が正しく増減する', ok,
    `受付${R.front ? 'あり' : 'なし'}・回復薬3個 🪙500→${R2.c1}(${R2.pot}個)・導きの石 →${R2.c2}(1日1個${R2.wsSold ? '○' : '×'})・古代の回復薬を売る →${R2.c3}・薬草2個を売る →${R2.c4}(${R2.herb}個)・満タンの薬草${R2.herbDis ? 'グレー' : '押せる'}・閉じる${R2.closed ? '○' : '×'}・売れる物 ${R2.sellKeys}` + (errors.length ? ' / ' + errors.slice(0, 2).join(' / ') : ''));
  await ctx.close();
}

// ---------- ガチャ: コイン1枚で1枚・ダブりはコイン・カード帳・寿命でも残る ----------
async function gachaCheck(browser) {
  const size = WIDTHS[0];
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.coin = 0; S.items = { gcoin: 3 }; S.cards = {}; save(); render(); }, k);
  const R = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), r = {}, rnd = Math.random;
    document.querySelector('.foot [data-t="ga"]').click(); await w(200); r.open = !$('oga').hidden;
    r.total = gaCards().length; r.rar = [1, 2, 3, 4, 5].map(x => gaCards().filter(c => c.r == x).length).join();
    // ★4(x=0.9)の1枚目 → 2回目は同じカードでダブり(80コイン)
    // ハンドルを押して(結果が決まる)、120度ずつ3回まわす → 裏面が出る → スワイプの代わりに gaFlip でめくる
    const coin = async () => { const c = $('gcoin'); c.dispatchEvent(new PointerEvent('pointerdown', { clientX: 10, clientY: 10, pointerId: 1, bubbles: true })); c.dispatchEvent(new PointerEvent('pointerup', { clientX: 10, clientY: 10, pointerId: 1, bubbles: true })); await w(450); };
    const press = () => { const b = $('ghit').getBoundingClientRect(); $('ghit').dispatchEvent(new PointerEvent('pointerdown', { clientX: b.left + b.width, clientY: b.top + b.height / 2, pointerId: 1, bubbles: true })); };
    const pull = async () => { await coin(); press(); for (let i = 0; i < 3; i++) { gaTurn(130); await w(30); } await w(800); const bk = !!$('gfc'); gaFlip(); await w(800); const t = $('garv').innerText; $('gaok').click(); await w(50); return { bk, t }; };
    Math.random = () => 0.9; let p = await pull(); r.nw = p.bk && /NEW!/.test(p.t); r.k1 = Object.keys(S.cards);
    p = await pull(); Math.random = rnd; r.dup = /2枚目/.test(p.t); r.coin = S.coin; r.cnt2 = Math.max(...Object.values(S.cards)); r.g = S.items.gcoin;
    await pull(); press(); await w(50); r.dis = !GAP && !$('gcoin') && /ない/.test($('gahint').textContent); r.g0 = S.items.gcoin;
    $('gabook').click(); await w(50); r.cnt = /2\/136|1\/136/.test($('oga').innerText); r.shadow = $('oga').querySelectorAll('.gac.no').length > 0 && /\?\?\?/.test($('oga').innerText);
    return r;
  });
  await page.screenshot({ path: path.join(OUT, `gacha-book-${size.w}.png`) });
  const R2 = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), r = {};
    $('oga').querySelector('.gac').click(); await w(50); r.zoom = !!$('oga').querySelector('.gaz'); $('oga').querySelector('.gaz').click();
    $('gabk').click(); await w(50); $('gax').click(); await w(50); r.closed = $('ov').hidden;
    const n = Object.keys(S.cards).length; newEgg(); r.keep = Object.keys(S.cards || {}).length == n && n > 0; return r;
  });
  const ok = R.open && R.total == 136 && R.rar == '21,21,28,56,10' && R.nw && R.k1.length == 1 && R.dup && R.coin == 0 && R.cnt2 == 2 && R.dis && R.g0 == 0 && R.cnt && R.shadow && R2.zoom && R2.closed && R2.keep && !errors.length;
  add('ガチャ: コイン1枚で1枚、ダブりは2枚目、カード帳・寿命でも残る', ok,
    `${R.total}枚(${R.rar})・NEW${R.nw ? '○' : '×'}・ダブり ${R.cnt2}枚(🪙${R.coin})・0枚でボタン${R.dis ? '回せない' : '×'}・影${R.shadow ? '○' : '×'}・拡大${R2.zoom ? '○' : '×'}・たまご後も${R2.keep ? '残る' : '消えた'}${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ガチャの演出: 回し始めに結果が決まる・★4以上の確定演出・途中で閉じてもずれない ----------
async function gachaFxCheck(browser) {
  const size = WIDTHS[0];
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.coin = 0; S.items = { gcoin: 2 }; S.cards = {}; save(); render(); }, k);
  const R = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), r = {}, rnd = Math.random;
    const coin = async () => { const c = $('gcoin'); c.dispatchEvent(new PointerEvent('pointerdown', { clientX: 10, clientY: 10, pointerId: 1, bubbles: true })); c.dispatchEvent(new PointerEvent('pointerup', { clientX: 10, clientY: 10, pointerId: 1, bubbles: true })); await w(450); };
    const press = () => { const b = $('ghit').getBoundingClientRect(); $('ghit').dispatchEvent(new PointerEvent('pointerdown', { clientX: b.left + b.width, clientY: b.top + b.height / 2, pointerId: 1, bubbles: true })); };
    const q = a => { Math.random = () => a.length ? a.shift() : rnd(); };
    AU.init(); document.querySelector('.foot [data-t="ga"]').click(); await w(200);
    // ★5(確定演出あり): 押した時点でコインが減り、カードが保存される。1回目のガチャで rare の絵に変わる
    press(); gaTurn(130); r.pre = !GAP && /コインを入れて/.test($('gahint').textContent);
    q([.99, .1, .1]); await coin(); press(); r.g1 = S.items.gcoin; r.c1 = Object.keys(S.cards).length; r.m0 = $('gmw').dataset.m;
    gaTurn(130); await w(50); r.m1 = $('gmw').dataset.m; gaTurn(130); await w(50);
    // 途中で閉じても、コインと結果はそのまま
    $('gax').click(); await w(50); r.closed = $('ov').hidden; r.g2 = S.items.gcoin; r.c2 = Object.keys(S.cards).length; r.r5 = gaCards().find(c => S.cards[c.k]).r;
    // ★3 では確定演出は出ない
    document.querySelector('.foot [data-t="ga"]').click(); await w(200); q([.8, .1, .1]); await coin(); press(); gaTurn(130); await w(50); r.m3 = $('gmw').dataset.m; Math.random = rnd;
    return r;
  });
  const ok = R.pre && R.g1 == 1 && R.c1 == 1 && R.m0 == 'normal' && R.m1 == 'rare' && R.closed && R.g2 == 1 && R.c2 == 1 && R.r5 == 5 && R.m3 == 'normal' && !errors.length;
  add('ガチャの演出: コインを入れた時点で結果が決まり、★4以上は確定演出・途中で閉じてもずれない', ok,
    `コイン前はハンドル${R.pre ? '回らない' : '×'}・入れた時点 コイン${R.g1}枚・カード${R.c1}枚・★5で1回目に${R.m0}→${R.m1}・閉じた後 コイン${R.g2}・カード${R.c2}(★${R.r5})・★3は${R.m3}${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ガチャのコイン: 指でドラッグして投入口に入れる(途中で離すと戻る) ----------
async function gachaCoinCheck(browser) {
  const size = WIDTHS[0];
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.items = { gcoin: 1 }; S.cards = {}; save(); render(); gaOpen(); }, k);
  await page.waitForTimeout(300);
  const pos = () => page.evaluate(() => { const c = $('gcoin').getBoundingClientRect(), w = $('gmw').getBoundingClientRect(); return { x: c.left + c.width / 2, y: c.top + c.height / 2, sx: w.left + w.width * GAM.normal.sx / 200, sy: w.top + w.height * GAM.normal.sy / 320 }; });
  let p = await pos(); const r = {};
  // 途中で離すと元に戻り、コインは減らない
  await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x - 40, p.y - 120, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(400);
  r.back = await page.evaluate(() => S.items.gcoin == 1 && !GAP && !!$('gcoin') && $('gcoin').style.visibility != 'hidden');
  p = await pos(); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move((p.x + p.sx) / 2, (p.y + p.sy) / 2, { steps: 8 });
  await page.screenshot({ path: path.join(OUT, `gacha-coin-${size.w}.png`) });
  await page.mouse.move(p.sx, p.sy, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(500);
  Object.assign(r, await page.evaluate(() => ({ g: S.items.gcoin, ok: !!(GAP && GAP.ok), hid: $('gcoin').style.visibility == 'hidden', hint: $('gahint').textContent })));
  const ok = r.back && r.g == 0 && r.ok && r.hid && /ハンドル/.test(r.hint) && !errors.length;
  add('ガチャのコイン: ドラッグで投入口に入れるとハンドルが回せる(途中で離すと戻る)', ok,
    `途中で離す${r.back ? '→戻る' : '×'}・投入口へ → コイン${r.g}枚・入った${r.ok && r.hid ? '○' : '×'}・「${r.hint}」${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ガチャのカード: 番号・★4ホロ(25%)・ホロのダブりは120コイン・カード帳でノーマルの隣にホロ ----------
async function gachaCardCheck(browser) {
  const size = WIDTHS[0];
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.coin = 0; S.items = { gcoin: 2 }; S.cards = {}; save(); render(); }, k);
  const R = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), r = {}, rnd = Math.random, A = gaCards();
    r.no = [A[0].no, A.filter(c => !c.ho).pop().no, A.filter(c => c.r == 5).map(c => c.no)[0], A.filter(c => c.r == 5).pop().no].join();
    const i = A.findIndex(c => c.ho && c.r == 4); r.next = A[i - 1].k + '_h' == A[i].k && A[i].no == A[i - 1].no + 'H';
    AU.init(); document.querySelector('.foot [data-t="ga"]').click(); await w(200);
    const coin = async () => { const c = $('gcoin'); c.dispatchEvent(new PointerEvent('pointerdown', { clientX: 10, clientY: 10, pointerId: 1, bubbles: true })); c.dispatchEvent(new PointerEvent('pointerup', { clientX: 10, clientY: 10, pointerId: 1, bubbles: true })); await w(450); };
    // ★4(.9)・1枚目(.0)・ホロ(.1 < 25%)・確定演出なし(.9) を2回 → 2回目はダブりで120コイン
    const pull = async () => { let q = [.9, 0, .1, .9]; Math.random = () => q.length ? q.shift() : rnd(); await coin(); Math.random = rnd; for (let j = 0; j < 3; j++) { gaTurn(130); await w(30); } await w(800); gaFlip(); await w(800); const f = $('garv').querySelector('.gfc>.gac'), t = $('garv').innerText; $('gaok').click(); await w(50); return { ho: f.classList.contains('ho') && !!f.querySelector('.gcb'), t }; };
    let p = await pull(); r.k = Object.keys(S.cards).join(); r.ho = p.ho; p = await pull(); r.dup = /2枚目/.test(p.t) && S.cards.fire11_h == 2; r.coin = S.coin;
    $('gabook').click(); await w(50); gaBook('fire'); await w(50); r.book = /\/136/.test($('oga').innerText) && $('oga').querySelectorAll('.gabk .gac').length == 18 && $('oga').querySelectorAll('.gabk .gac.ho').length == 4;
    return r;
  });
  await page.screenshot({ path: path.join(OUT, `gacha-cards-${size.w}.png`) });
  const ok = R.no == '001,098,099,108' && R.next && /_h$/.test(R.k) && R.ho && R.dup && R.coin == 0 && R.book && !errors.length;
  add('ガチャのカード: 番号・★4ホロ・ホロのダブりは2枚目・カード帳でノーマルの隣にホロ', ok,
    `番号 ${R.no}・ホロはノーマルの隣${R.next ? '○' : '×'}・引いた ${R.k}(ホロの帯${R.ho ? '○' : '×'})・ダブり2枚目${R.dup ? '○' : '×'}・カード帳 火18枚(ホロ4)${R.book ? '○' : '×'}${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ホロの特別な絵: cardholo.js はガチャを開いたときに1回だけ読み込み、持っているホロに出す ----------
async function gachaHoloCheck(browser) {
  const size = WIDTHS[0];
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.items = {}; S.cards = { ga_mizuchi: 1, fire11_h: 1 }; save(); render(); }, k);
  const r = {};
  r.before = await page.evaluate(() => !window.CARDHOLO && !document.querySelector('script[src="cardholo.js"]'));
  await page.evaluate(() => { gaOpen(); gaBook('guard'); });
  r.tmp = await page.evaluate(() => !!document.querySelector('.gac[data-k="ga_mizuchi"] .gcch'));
  await page.waitForFunction(() => window.CARDHOLO, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
  Object.assign(r, await page.evaluate(() => {
    const bg = k => (document.querySelector(`.gac[data-k="${k}"] .gcbg`) || {}).style || {};
    const own = bg('ga_mizuchi').backgroundImage || '', no = document.querySelector('.gac[data-k="ga_tenkuuga"]');
    const x = { n: Object.keys(window.CARDHOLO || {}).length, own: own.includes(CARDHOLO.mizuchi.slice(0, 80)), shadow: !!(no && no.querySelector('.gcch')), tags: document.querySelectorAll('script[src="cardholo.js"]').length };
    gaBook('fire'); x.f = (bg('fire11_h').backgroundImage || '').includes(CARDHOLO.fire11.slice(0, 80)); gaBook('guard'); x.tags2 = document.querySelectorAll('script[src="cardholo.js"]').length; return x;
  }));
  const ok = r.before && r.tmp && r.n == 38 && r.own && r.f && r.shadow && r.tags == 1 && r.tags2 == 1 && !errors.length;
  add('ホロの特別な絵: ガチャを開いたときに1回だけ読み込み、持っているホロカードに出る', ok,
    `最初は未読込${r.before ? '○' : '×'}・読み込み中は仮の絵${r.tmp ? '○' : '×'}・${r.n}枚・ミズチ${r.own ? '○' : '×'}・No.011H${r.f ? '○' : '×'}・持っていないホロは影${r.shadow ? '○' : '×'}・読み込み${r.tags2}回${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ガチャのカードの裏面: cardback.js の絵。RARE SUMMON は確定演出のカードだけ ----------
async function gachaBackCheck(browser) {
  const size = WIDTHS[0];
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.items = { gcoin: 2 }; S.cards = {}; save(); render(); }, k);
  const R = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), rnd = Math.random, r = {};
    const run = async q => { let a = q.slice(); Math.random = () => a.length ? a.shift() : rnd(); gaInsert(); Math.random = rnd; await w(450); for (let j = 0; j < 3; j++) { gaTurn(130); await w(30); } await w(800);
      const b = $('garv').querySelector('.gbk'), cs = getComputedStyle(b), x = { img: cs.backgroundImage.includes(CARDBACK.slice(0, 60)), rs: b.classList.contains('rs'), txt: getComputedStyle(b, '::after').content, slot: $('gcd').classList.contains('rs'), slotImg: getComputedStyle($('gcd')).backgroundImage.includes(CARDBACK.slice(0, 60)) }; gaFlip(); await w(800); $('gaok').click(); await w(50); return x; };
    gaOpen(); await w(200); r.n = await run([.3, .5]); r.r = await run([.995, .1, .1]); return r;
  });
  const ok = R.n.img && R.n.slotImg && !R.n.rs && !R.n.slot && (R.n.txt == 'none' || R.n.txt == 'normal') && R.r.img && R.r.rs && R.r.slot && /RARE SUMMON/.test(R.r.txt) && !errors.length;
  add('ガチャの裏面: cardback.js の絵、RARE SUMMON は確定演出のカードだけ', ok,
    `ふだん: 絵${R.n.img ? '○' : '×'}・取り出し口${R.n.slotImg ? '○' : '×'}・文字${R.n.rs ? 'あり×' : 'なし'} / 確定演出: 絵${R.r.img ? '○' : '×'}・文字${/RARE SUMMON/.test(R.r.txt) ? 'あり' : 'なし×'}・取り出し口${R.r.slot ? '○' : '×'}${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ガチャのノーマルカードの迫力: 完全体以上(g>=4)のノーマルだけキラッ(.gcsw)、手前の光と粒 ----------
async function gachaPowCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: false });
  const R = await page.evaluate(() => {
    const A = gaCards(), d = document.createElement('div'); d.innerHTML = A.map(c => gaCard(c, 1)).join('') + A.filter(c => !c.ho).slice(0, 3).map(c => gaCard(c, 0)).join(''); document.body.appendChild(d);
    const el = c => d.querySelector(`.gac[data-k="${c.k}"]:not(.no)`), N = A.filter(c => !c.ho), r = {};
    r.hi = N.filter(c => c.g >= 4).every(c => el(c).querySelector('.gcsw')); r.lo = N.filter(c => c.g < 4).every(c => !el(c).querySelector('.gcsw'));
    r.ho = A.filter(c => c.ho).every(c => !el(c).querySelector('.gcsw,.gcfg,.gcp2'));
    r.fx = N.every(c => el(c).querySelector('.gca .gcfg') && el(c).querySelectorAll('.gcp2 i').length == 2 + c.g);
    const no = d.querySelector('.gac.no .gcfg'); r.noHide = !!no && getComputedStyle(no).display == 'none';
    r.n = [N.filter(c => c.g >= 4).length, N.filter(c => c.g < 4).length].join('/'); d.remove(); return r;
  });
  const ok = R.hi && R.lo && R.ho && R.fx && R.noHide && !errors.length;
  add('ガチャのノーマルカード: 完全体以上だけキラッ、手前の光と粒(ホロは変えない)', ok,
    `キラッ g4以上${R.hi ? '○' : '×'}・g3以下なし${R.lo ? '○' : '×'}(${R.n})・手前の光と粒${R.fx ? '○' : '×'}・ホロは変わらない${R.ho ? '○' : '×'}・持っていないと出ない${R.noHide ? '○' : '×'}${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ガチャのダブり: コインにならず枚数が増える(古いセーブの true は1枚) ----------
async function gachaDupCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.coin = 0; S.items = { gcoin: 2 }; S.cards = { fire1: true }; save(); render(); }, k);
  const R = await page.evaluate(async () => {
    const w = ms => new Promise(r => setTimeout(r, ms)), rnd = Math.random, r = {}, k = gaCards().find(c => c.r == 1).k;
    r.old = gaN('fire1'); gaOpen(); await w(200);
    const pull = async () => { let q = [.1, 0, .9]; Math.random = () => q.length ? q.shift() : rnd(); gaInsert(); Math.random = rnd; await w(450); for (let j = 0; j < 3; j++) { gaTurn(130); await w(30); } await w(800); gaFlip(); await w(800); const t = $('garv').innerText; $('gaok').click(); await w(50); return t; };
    r.k = k; r.t1 = await pull(); r.t2 = await pull(); r.n = S.cards[k]; r.coin = S.coin;
    gaBook('fire'); await w(50); r.badge = (document.querySelector(`.gac[data-k="${k}"] .gccn`) || {}).textContent;
    return r;
  });
  const ok = R.old == 1 && R.k == 'fire1' && /2枚目/.test(R.t1) && /3枚目/.test(R.t2) && R.n == 3 && R.coin == 0 && R.badge == '×3' && !errors.length;
  add('ガチャのダブり: コインにならず枚数が増え、カード帳に「×3」', ok,
    `古いセーブ true→${R.old}枚・ダブり「${/2枚目/.test(R.t1) ? '2枚目!' : '×'}」「${/3枚目/.test(R.t2) ? '3枚目!' : '×'}」・${R.n}枚・コイン${R.coin}・カード帳「${R.badge}」${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ショップでカードを売る: 売る→カード(タブ・2枚以上だけ★の高い順)→売るとコインが増え、最後の1枚は残る ----------
async function cardSellCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.coin = 0; S.items = { herb: 1 }; S.cards = { water1: 3, water11_h: 2, water3: 1, fire2: 2 }; save(); render(); }, k);
  const R = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), r = {}, q = s => $('osh').querySelector(s), keys = () => [...$('osh').querySelectorAll('.shcw')].map(b => b.dataset.k).join();
    document.querySelector('.pill.cn').click(); await w(200); $('shsell').click(); await w(50); r.menu = !!$('shsi') && !$('shsc').disabled;
    $('shsc').click(); await w(50); r.tab0 = q('.gatb button.on').dataset.t; r.k0 = keys(); r.dis = q('.gatb button[data-t="wind"]').disabled;
    q('.gatb button[data-t="water"]').click(); await w(50); r.k1 = keys(); r.cap = q('.shcw small').textContent;
    // ★1(10)を2枚: 3枚→1枚。もどるは水のタブへ
    q('.shcw[data-k="card:water1"]').click(); await w(50); r.mini = !!q('.shqc .gac'); $('shp').click(); await w(30); r.max = $('shp').disabled; $('shqb').click(); await w(50); r.backTab = q('.gatb button.on').dataset.t;
    q('.shcw[data-k="card:water1"]').click(); await w(50); $('shp').click(); await w(30); $('shok').click(); await w(50); r.c1 = S.coin; r.n1 = S.cards.water1;
    // ★4ホロ(120)を1枚
    $('shsell').click(); await w(50); $('shsc').click(); await w(50); q('.gatb button[data-t="water"]').click(); await w(50); q('.shcw[data-k="card:water11_h"]').click(); await w(50); $('shok').click(); await w(50); r.c2 = S.coin; r.n2 = S.cards.water11_h;
    $('shsell').click(); await w(50); $('shsc').click(); await w(50); r.left = keys(); return r;
  });
  const ok = R.menu && R.tab0 == 'fire' && R.k0 == 'card:fire2' && R.dis && R.k1 == 'card:water11_h,card:water1' && /120コイン/.test(R.cap) && /×2/.test(R.cap) && R.mini && R.max && R.backTab == 'water' && R.c1 == 20 && R.n1 == 1 && R.c2 == 140 && R.n2 == 1 && R.left == 'card:fire2' && !errors.length;
  add('ショップでカードを売る: 売る→カード→売るとコインが増え、最後の1枚は残る', ok,
    `アイテム/カードの選択${R.menu ? '○' : '×'}・最初のタブ ${R.tab0}・売れないタブはグレー${R.dis ? '○' : '×'}・水 ${R.k1}「${R.cap}」・もどる→${R.backTab}・★1を2枚 🪙${R.c1}(${R.n1}枚残る)・★4ホロ1枚 🪙${R.c2}(${R.n2}枚残る)・残り ${R.left}${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- 交換所: 地図の交換所 → 受付(写真)→ ダブりを渡すとポイントが入り、最後の1枚は渡せない ----------
async function xcGiveCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  await page.evaluate(() => { __T.setup(SPR.wind.find(c => c.g == 3).k, 12); S.exP = 0; S.cards = { water1: 3, water11_h: 2, water3: 1, ga_mizuchi: 2 }; save(); setTab('tr'); }); await sleep(400);
  await page.evaluate(() => mapGo('xc')); await sleep(500);
  await page.screenshot({ path: path.join(OUT, `exchange-${WIDTHS[0].w}.png`) });
  const R = await page.evaluate(async () => {
    const w = ms => new Promise(r => setTimeout(r, ms)), q = s => $('oxc').querySelector(s), keys = () => [...$('oxc').querySelectorAll('.shcw')].map(b => b.dataset.k).join(),
      r = { b: [...$('oxc').querySelectorAll('button')].map(b => b.textContent).join('/'), au: AU.cur(), alt: (q('.gyfa') || {}).alt || '', pt: /交換ポイント 0/.test($('oxc').textContent) };
    $('xcgv').click(); await w(50); q('.gatb button[data-t="water"]').click(); await w(50); r.k1 = keys();
    // ★4ホロ(5点)を1枚 → 1枚残る。★1(1点)を2枚(最大)→ 1枚残る
    q('.shcw[data-k="water11_h"]').click(); await w(50); r.max1 = $('xcp').disabled; $('xcok').click(); r.p1 = S.exP; r.n1 = S.cards.water11_h; await w(1900); r.back = !!$('xcgv');
    $('xcgv').click(); await w(50); q('.gatb button[data-t="water"]').click(); await w(50); q('.shcw[data-k="water1"]').click(); await w(50); $('xcp').click(); $('xcp').click(); r.max2 = $('xcp').disabled; $('xcok').click(); r.p2 = S.exP; r.n2 = S.cards.water1; await w(1900);
    $('xcgv').click(); await w(50); r.left = keys(); r.saved = JSON.parse(localStorage.getItem('walkmon-v1')).exP; xcBye(); await w(1100); r.cl = $('ov').hidden; return r;
  });
  const ok = R.b == 'カードを渡す/交換する/やめる' && R.au == 'para' && /カンテロイド/.test(R.alt) && R.pt && R.k1 == 'water11_h,water1' && R.max1 && R.p1 == 5 && R.n1 == 1 && R.back && R.max2 && R.p2 == 7 && R.n2 == 1 && R.left == 'ga_mizuchi' && R.saved == 7 && R.cl && !errors.length;
  add('交換所: ダブりを渡すとポイントが入り、最後の1枚は渡せない', ok,
    `ボタン「${R.b}」・曲 ${R.au}・水 ${R.k1}・★4ホロ1枚 →${R.p1}点(${R.n1}枚残る)・★1を2枚 →${R.p2}点(${R.n2}枚残る)・残り ${R.left}・保存 ${R.saved}・閉じる${R.cl ? "○" : "×"}${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- 交換所: ポイントで交換すると持ち物に入る(足りない物は暗い・飾りは一度だけ) ----------
async function xcTradeCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  await page.evaluate(() => { __T.setup(SPR.wind.find(c => c.g == 3).k, 12); S.exP = 100; S.items = {}; save(); render(); });
  const R = await page.evaluate(async () => {
    const r = {};
    const w = ms => new Promise(r => setTimeout(r, ms)), q = s => $('oxc').querySelector(s), dis = () => [...$('oxc').querySelectorAll('.shi:disabled')].map(b => b.dataset.k);
    xcOpen(); await w(50); $('xctr').click(); await w(50); r.d0 = dis(); r.n = $('oxc').querySelectorAll('.shi').length;
    q('.shi[data-k="gcoin"]').click(); await w(50); $('xcp').click(); r.mx = $('xcp').disabled; $('xcok').click(); r.gc = S.items.gcoin; r.p1 = S.exP;
    $('xctr').click(); await w(50); q('.shi[data-k="fstk"]').click(); await w(50); $('xcok').click(); r.stk = S.items.fstk; r.p2 = S.exP;
    S.exP = 50; xcList(); await w(50); q('.shi[data-k="gs_mizuchi"]').click(); await w(50); $('xcok').click(); r.own = dcD().own.gs_mizuchi; r.p3 = S.exP; r.shop = dcShop().includes('gs_mizuchi');
    S.exP = 500; xcList(); await w(50); r.d1 = dis(); r.img = DECOART.img('gs_mizuchi').length > 100 && DECOART.img('rfount_w').length > 100; return r;
  });
  const ok = R.n == 19 && R.d0.join() == 'rfount' && R.mx && R.gc == 2 && R.p1 == 20 && R.stk == 1 && R.p2 == 5 && R.own == 1 && R.p3 == 0 && !R.shop && R.d1.join() == 'gs_mizuchi' && R.img && !errors.length;
  add('交換所: ポイントで交換すると持ち物に入る', ok,
    `交換品 ${R.n}個・100点で暗い ${R.d0.length}個・ガチャコイン2枚 →${R.gc}枚 ${R.p1}点・ドラゴンステーキ →${R.stk}個 ${R.p2}点・石像 →${R.own ? '持っている' : 'なし'} ${R.p3}点・ショップに${R.shop ? '出る×' : '出ない'}・持っている飾りは暗い ${R.d1.join()}${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ガチャの10連: コインが10枚減ってカードが10枚増える・ぜんぶめくる ----------
async function gachaTenCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.items = { gcoin: 12 }; S.cards = {}; save(); render(); }, k);
  const R = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), r = {}, sum = () => Object.values(S.cards).reduce((a, b) => a + b, 0);
    gaOpen(); await w(200); $('ga10').click(); r.g = S.items.gcoin; r.sum = sum(); r.saved = JSON.parse(localStorage.getItem('walkmon-v1')).items.gcoin;
    await w(450); for (let j = 0; j < 3; j++) { gaTurn(130); await w(30); } await w(900);
    r.cards = document.querySelectorAll('#garv .ga1w').length; r.new = document.querySelectorAll('#garv .ganew').length; r.uniq = new Set(GAP.ten.map(x => x.c.k)).size;
    $('gaall').click(); await w(10 * 110 + 800); r.flip = document.querySelectorAll('#garv .ga1w[data-f]').length; r.btn = !document.querySelector('#garv .gab2').hidden && $('gaagain10').disabled;
    $('gaok').click(); await w(50); r.back = !!$('gmw') && !$('garv'); return r;
  });
  const ok = R.g == 2 && R.saved == 2 && R.sum == 10 && R.cards == 10 && R.new == R.uniq && R.flip == 10 && R.btn && R.back && !errors.length;
  add('ガチャの10連: コインが10枚減ってカードが10枚増え、ぜんぶめくれる', ok,
    `コイン 12→${R.g}(保存${R.saved})・カード+${R.sum}枚・並んだ裏面${R.cards}枚・NEW ${R.new}枚(種類${R.uniq})・めくった${R.flip}枚・もう一度10連はグレー${R.btn ? '○' : '×'}・もどる${R.back ? '○' : '×'}${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ガチャの10連: コイン10枚未満では押せない ----------
async function gachaTenNgCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.items = { gcoin: 7 }; S.cards = {}; save(); render(); }, k);
  const R = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms));
    gaOpen(); await w(200); const b = $('ga10'), r = { dis: b.disabled, txt: b.textContent }; gaInsert(1); await w(450); r.g = S.items.gcoin; r.gap = !!GAP; r.n = Object.keys(S.cards).length; return r;
  });
  const ok = R.dis && /あと3枚/.test(R.txt) && R.g == 7 && !R.gap && R.n == 0 && !errors.length;
  add('ガチャの10連: コイン10枚未満では押せない(あと○枚)', ok, `7枚: ボタン${R.dis ? 'グレー' : '押せる×'}「${R.txt}」・コイン${R.g}・カード${R.n}枚${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- ガチャの10連: めくったカードをタップすると拡大、左右スワイプで前後へ、外をタップで閉じる ----------
async function gachaTenZoomCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const k = await page.evaluate(() => SPR.wind.find(c => c.g == 3).k);
  await page.evaluate(k => { __T.setup(k, 12); S.items = { gcoin: 10 }; S.cards = {}; save(); render(); }, k);
  await page.evaluate(async () => { const w = ms => new Promise(r => setTimeout(r, ms)); gaOpen(); await w(200); $('ga10').click(); await w(450); for (let j = 0; j < 3; j++) { gaTurn(130); await w(30); } await w(900); [0, 1, 3].forEach(i => gaFlip10(i)); await w(800); });
  const ctr = sel => page.evaluate(s => { const b = document.querySelector(s).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }, sel);
  const tap = async sel => { const [x, y] = await ctr(sel); await page.mouse.click(x, y); await page.waitForTimeout(150); };
  const swipe = async dx => { const [x, y] = await ctr('#gaz10 .gac'); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(150); };
  const zi = () => page.evaluate(() => { const z = document.getElementById('gaz10'); return z ? +z.dataset.i : -1; });
  const r = {};
  await tap('.ga1w[data-i="1"]'); r.z1 = await zi(); r.look = await page.evaluate(() => !!document.querySelector('#gaz10 .gac[data-k]') && document.getElementById('gaz10').classList.contains('gaz'));
  await tap('#gaz10 .gac'); r.stay = await zi();
  await swipe(-80); r.next = await zi(); await swipe(-80); r.end = await zi(); await swipe(80); await swipe(80); r.prev = await zi();
  await page.mouse.click(30, 120); await page.waitForTimeout(150); r.closed = await zi();
  await tap('.ga1w[data-i="5"]'); r.flip5 = await page.evaluate(() => !!document.querySelector('.ga1w[data-i="5"]').dataset.f && !document.getElementById('gaz10'));
  // ぜんぶめくるの途中でも、表になったカードは拡大できる
  await page.evaluate(() => $('gaall').click()); await page.waitForTimeout(1000); r.mid = await page.evaluate(() => document.querySelectorAll('.ga1w.lit').length);
  await tap('.ga1w[data-i="2"]'); r.z2 = await zi();
  const ok = r.z1 == 1 && r.look && r.stay == 1 && r.next == 3 && r.end == 3 && r.prev == 0 && r.closed == -1 && r.flip5 && r.mid < 10 && r.z2 == 2 && !errors.length;
  add('ガチャの10連: めくったカードをタップすると拡大(左右スワイプで前後・外をタップで閉じる)', ok,
    `タップ→拡大 ${r.z1}番・カードをタップしても開いたまま${r.stay == 1 ? '○' : '×'}・左へ→${r.next}番(裏の2番は飛ばす)・端で止まる${r.end == 3 ? '○' : '×'}・右へ2回→${r.prev}番・外をタップで閉じる${r.closed == -1 ? '○' : '×'}・裏のカードはめくる${r.flip5 ? '○' : '×'}・ぜんぶめくる途中(${r.mid}枚)でも拡大${r.z2 == 2 ? '○' : '×'}${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- 属性のマーク: カードの .gcm に attrmark.js の絵(属性のない守護者は字のまま) ----------
async function atMarkCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const R = await page.evaluate(() => {
    const A = gaCards(), d = document.createElement('div'); d.innerHTML = A.map(c => gaCard(c, 1)).join(''); document.body.appendChild(d);
    const img = k => { const e = d.querySelector(`.gac[data-k="${k}"] .gcm img.atm`); return e ? e.getAttribute('src') : ''; }, r = {};
    r.n = A.filter(c => !c.ho).every(c => img(c.k) == ATTRMARK[c.at]);
    const bm = d.querySelector('.gac[data-k="ga_mizuchi"] .gcb img.atm'); r.ga = !!bm && bm.getAttribute('src') == ATTRMARK.water; r.band = !!d.querySelector('.gac[data-k="fire11_h"] .gcb img.atm');
    r.none = (d.querySelector('.gac[data-k="ga_hoshiwatari"] .gcb') || {}).textContent.includes('星') && !d.querySelector('.gac[data-k="ga_hoshiwatari"] .gcb img');
    d.remove(); r.tab = (gaOpen(), gaBook('fire'), document.querySelectorAll('.gatb img.atm').length); gaClose(); return r;
  });
  const ok = R.n && R.ga && R.band && R.none && R.tab == 7 && !errors.length;
  add('属性のマーク: カードの .gcm とホロの帯・カード帳のタブがマークの絵', ok,
    `ノーマル98枚の .gcm${R.n ? '○' : '×'}・守護者ミズチの帯${R.ga ? '○' : '×'}・★4ホロの帯${R.band ? '○' : '×'}・属性なし(ホシワタリ)は字${R.none ? '○' : '×'}・タブのマーク${R.tab}個${errors.length ? '・エラー ' + errors.join(' / ') : ''}`);
  await ctx.close();
}

// ---------- 導きの石: 目印を置くと、ひきかえす・気絶のあと目印から再開 ----------
async function wsCheck(browser) {
  const size = WIDTHS[0];
  const { ctx, page, errors } = await newPage(browser, size, { reduce: true });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  await page.evaluate(k => __T.setup(k, 12), k);
  const R = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), w = ms => new Promise(r => setTimeout(r, ms)), r = {};
    DENC.foe = DENC.trp = 0; window.DAUTO = null;
    const put = async pg => { DG.pg = pg; DG.pause = 0; $('dbk').hidden = false; $('dib').click(); await w(80); const b = document.querySelector('#dit .itr[data-k="wstone"]'); const dis = b.disabled; b.click(); await w(50); $('itc').click(); await w(50); dstop(); return dis; };
    S.items = { wstone: 2 }; S.dg = { fl: 2, hp: null }; openDungeon(); dstop(); clearInterval(DG.iv); await w(100);
    r.dis = await put(10); r.mk = S.wmk && S.wmk.pg; r.n = S.items.wstone;
    // ひきかえす → 目印から(HPはそのまま)
    DG.pg = 30; DG.hp = 7; dend(3); r.back = { pg: S.dg.pg, hp: S.dg.hp, mk: !!S.dg.mk, left: !!S.wmk, sub: $('or').innerText };
    $('ov').hidden = true; openDungeon(); dstop(); clearInterval(DG.iv); r.re = { pg: DG.pg, hp: DG.hp, m: $('odm').textContent };
    // もう一度置いて気絶 → 目印から・HP全回復
    await put(14); DG.pg = 40; DG.hp = 0; dend(0); r.ko = { pg: S.dg.pg, hp: S.dg.hp, left: !!S.wmk };
    $('ov').hidden = true; openDungeon(); dstop(); clearInterval(DG.iv); r.re2 = { pg: DG.pg, full: DG.hp == DG.mx };
    // 目印から1回再開したあとは、ふつうに階層の初めから
    DG.pg = 20; dend(3); r.third = S.dg.pg || 0; DG.run = 0; $('ov').hidden = true; return r;
  });
  const ok = !R.dis && R.mk == 10 && R.n == 1 && R.back.pg == 10 && R.back.hp == 7 && R.back.mk && !R.back.left && /目印から/.test(R.back.sub) && R.re.pg == 10 && /目印から再開/.test(R.re.m)
    && R.ko.pg == 14 && R.ko.hp == null && !R.ko.left && R.re2.pg == 14 && R.re2.full && R.third == 0 && !errors.length;
  add('ダンジョン: 導きの石で目印を置くと、ひきかえす・気絶のあと目印から再開する', ok,
    `目印 ${R.mk}歩(石 2→${R.n})・ひきかえす → ${R.back.pg}歩から HP${R.back.hp}・再開「${R.re.m}」・気絶 → ${R.ko.pg}歩から HP${R.re2.full ? '全回復' : '?'}・目印は${R.ko.left ? '残る' : '消える'}・3回目 ${R.third}歩から` + (errors.length ? ' / ' + errors.slice(0, 2).join(' / ') : ''));
  await ctx.close();
}

// ---------- 宝箱: コインかアイテムのどちらか1つだけ ----------
async function boxCheck(browser) {
  const { ctx, page, errors } = await newPage(browser, WIDTHS[0], { reduce: true });
  const k = await page.evaluate(() => SPR.fire.find(c => c.g == 3).k);
  await page.evaluate(k => __T.setup(k, 12), k);
  const R = await page.evaluate(async () => {
    const $ = id => document.getElementById(id), oR = Math.random, oA = window.DAUTO, r = {};
    DENC.foe = DENC.trp = 0; S.dg = null; openDungeon(); dstop(); clearInterval(DG.iv);
    const one = async (x, gold) => { S.items = {}; S.coin = 0; Math.random = () => x; try { await devent('box', { gold }); } finally { Math.random = oR; }
      return { coin: S.coin, items: Object.values(S.items).reduce((a, n) => a + n, 0), m: $('odm').textContent }; };
    window.DAUTO = () => 'open';
    try { r.c = await one(.3, false); r.g = await one(.4, true); r.i = await one(.7, false); } finally { window.DAUTO = oA; }
    DG.run = 0; $('ov').hidden = true; return r;
  });
  const ok = R.c.coin >= 20 && R.c.coin <= 50 && R.c.items == 0 && R.g.coin >= 40 && R.g.coin <= 100 && R.g.items == 0 && R.i.coin == 0 && R.i.items == 1 && !errors.length;
  add('ダンジョン: 宝箱からはコインかアイテムの片方だけが出る', ok,
    `コイン「${R.c.m}」(🪙${R.c.coin}・アイテム${R.c.items})・豪華 🪙${R.g.coin}・アイテム「${R.i.m}」(🪙${R.i.coin}・${R.i.items}個)` + (errors.length ? ' / ' + errors.slice(0, 2).join(' / ') : ''));
  await ctx.close();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  console.log('ウォークモンスター 自動テスト開始\n');
  syntaxCheck();
  const browser = await chromium.launch();
  const steps = [
    ['読み込み・音', 'sound', () => loadAndSound(browser)],
    ...WIDTHS.map(s => [`キャラ表示 ${s.w}px`, 'home', () => charaCheck(browser, s)]),
    ['一生', 'home', () => lifeCheck(browser)],
    ['お世話', 'home', () => careCheck(browser)],
    ['なつき度', 'home', () => natCheck(browser)],
    ['ひとこと', 'home', () => talkCheck(browser)],
    ['食べたときのセリフ', 'home', () => yumCheck(browser)],
    ['おもちゃ・模様替え', 'home', () => decoCheck(browser)],
    ['日記・アルバム', 'home', () => diaryCheck(browser)],
    ['トレーニングジム', 'home', () => gymCheck(browser)],
    ['ショップ', 'home', () => shopCheck(browser)],
    ['ガチャ', 'home', () => gachaCheck(browser)],
    ['ガチャの演出', 'home', () => gachaFxCheck(browser)],
    ['ガチャのコイン', 'home', () => gachaCoinCheck(browser)],
    ['ガチャのカード', 'home', () => gachaCardCheck(browser)],
    ['ホロの特別な絵', 'home', () => gachaHoloCheck(browser)],
    ['ガチャの裏面', 'home', () => gachaBackCheck(browser)],
    ['メッセージ', 'home', () => msgCheck(browser)],
    ['キャラ表示で段階', 'home', () => chrPickCheck(browser)],
    ['歴代の子', 'home', () => histCheck(browser)],
    ['名前', 'home', () => nameCheck(browser)],
    ['心', 'home', () => heartCheck(browser)],
    ['SP長押し', 'home', () => spHoldCheck(browser)],
    ['進化のカギ', 'home', () => keyCheck(browser)],
    ['進化の候補', 'home', () => evoCandCheck(browser)],
    ['わざのタブ', 'home', () => skSwapCheck(browser)],
    ['ホームの時計', 'home', () => clockCheck(browser)],
    ['ダークモード', 'other', () => darkCheck(browser)],
    ['ガチャのノーマルカード', 'other', () => gachaPowCheck(browser)],
    ['ガチャのダブり', 'other', () => gachaDupCheck(browser)],
    ['カードを売る', 'other', () => cardSellCheck(browser)],
    ['交換所でカードを渡す', 'other', () => xcGiveCheck(browser)],
    ['交換所で交換する', 'other', () => xcTradeCheck(browser)],
    ['ガチャの10連', 'other', () => gachaTenCheck(browser)],
    ['10連は10枚から', 'other', () => gachaTenNgCheck(browser)],
    ['10連の拡大', 'other', () => gachaTenZoomCheck(browser)],
    ['属性のマーク', 'other', () => atMarkCheck(browser)],
    ['おでかけの地図', 'other', () => mapCheck(browser)],
    ['進化の道', 'other', () => routeCheck(browser)],
    ['育てた姿', 'other', () => metCheck(browser)],
    ['空と寝る時間', 'home', () => skyCheck(browser)],
    ...[...WIDTHS, { w: 430, h: 932 }].map(s => [`バトル配置 ${s.w}px`, 'battle', () => battleLayoutCheck(browser, s)]),
    ['敵の見た目', 'battle', () => enemyLookCheck(browser)],
    ['MPの消費', 'battle', () => mpCheck(browser)],
    ['相性', 'battle', () => affCheck(browser)],
    ['技の効果', 'battle', () => skFxCheck(browser)],
    ['やけど', 'battle', () => burnCheck(browser)],
    ['ボスのためる大技', 'battle', () => bossChgCheck(browser)],
    ['守護者の必殺技', 'dungeon', () => guardSpCheck(browser)],
    ['ラスボスの2連戦', 'dungeon', () => kingCheck(browser)],
    ['敵の補助技', 'battle', () => enemySupCheck(browser)],
    ...WIDTHS.map(s => [`🔊の位置 ${s.w}px`, 'sound', () => sndCheck(browser, s)]),
    ...WIDTHS.map(s => [`オートボタンの位置 ${s.w}px`, 'dungeon', () => autoLayoutCheck(browser, s)]),
    ['にげる', 'battle', () => fleeCheck(browser)],
    ['コロッセオ', 'battle', () => colCheck(browser)],
    ['バトル・ダンジョン', 'dungeon', () => battleCheck(browser)],
    ['冒険ダンジョン', 'dungeon', () => dgCheck(browser)],
    ['レアモンスター', 'dungeon', () => rareCheck(browser)],
    ['導きの石', 'dungeon', () => wsCheck(browser)],
    ['宝箱', 'dungeon', () => boxCheck(browser)],
    ...WIDTHS.map(s => [`バトルの演出 ${s.w}px`, 'dungeon', () => fxCheck(browser, s)]),
  ];
  // --only(または ONLY=)グループ名かテスト名の一部(カンマ区切り)で、そのテストだけ動かせる
  const os = optOnly || process.env.ONLY, only = os ? os.split(',') : null;
  console.log(`${FULL ? '全部(重いテストあり)' : 'ふだん用(重いテストなし)'}${only ? '・対象: ' + only.join(',') : ''}\n`);
  // ふだん用は3つずつ同時に動かす(--full は1つずつ)。時間のかかるものから始める
  const list = steps.filter(([n, g]) => !only || only.some(o => o == g || n.includes(o))), C = FULL ? 1 : 3;
  const order = ['冒険ダンジョン', 'バトル・ダンジョン', '敵の見た目', 'バトルの演出'];
  list.sort((a, b) => (order.findIndex(o => a[0].startsWith(o)) + 1 || 99) - (order.findIndex(o => b[0].startsWith(o)) + 1 || 99));
  let qi = 0;
  await Promise.all(Array.from({ length: C }, async () => {
    while (qi < list.length) {
      const [name, , fn] = list[qi++], t1 = Date.now();
      try { await fn(); } catch (e) { add(name, false, 'テストが途中で止まった: ' + e.message.split('\n')[0]); }
      console.log(`   (${name}: ${Math.round((Date.now() - t1) / 1000)}秒)`);
    }
  }));
  oldWordCheck();
  await browser.close();
  const ng = results.filter(r => !r.ok);
  console.log(`\n==== 結果: OK ${results.length - ng.length} / NG ${ng.length}(${Math.round((Date.now() - t0) / 1000)}秒) ====`);
  results.forEach(r => console.log(`${r.ok ? 'OK' : 'NG'}  ${r.name}`));
  if (ng.length) console.log('\nNG の理由:\n' + ng.map(r => `- ${r.name}: ${r.msg}`).join('\n'));
  console.log('\n※音は「鳴らされているか」だけ確認。聞こえ方は確認できません。');
  process.exit(ng.length ? 1 : 0);
})();
