// 通し確認。窓を見せない使い捨ての実体を hanectl で動かし、単体テストの届かない本体のつなぎを見る。
// 普段使いの実体にも dev にも触れず、ネットワークにも出ない。回し方: npm run e2e
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { once } from 'node:events';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { dataDir } from '../src/shared/paths.ts';

const root = path.resolve(import.meta.dirname, '..');
const instance = process.env.HANE_E2E_INSTANCE || 'e2e';
assert.notEqual(instance, 'default', '普段使いの実体では回さない');
// 無駄遣いは 0.3 秒おきに測って 0.9 秒でならす（待たずに確かめるため）。
// ダウンロードは ~/Downloads を汚さないよう、使い捨ての場所へ。
const downloadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hane-e2e-downloads-'));
const env: NodeJS.ProcessEnv = { ...process.env, HANE_INSTANCE: instance, HANE_HEADLESS: '1', HANE_WASTE_INTERVAL_MS: '300', HANE_DOWNLOADS_DIR: downloadsDir };

/** hanectl を一つ走らせて返事を返す。失敗は返事の文面ごと投げる。 */
function hane(...args: string[]): string {
  try {
    return execFileSync(process.execPath, [path.join(root, 'dist', 'hanectl.cjs'), ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    throw new Error(`hanectl ${args.join(' ')} が失敗: ${stderr || stdout || String(error)}`);
  }
}

function fails(...args: string[]): string {
  try {
    hane(...args);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`hanectl ${args.join(' ')} は失敗するはずだった`);
}

const evaluate = (code: string, ...flags: string[]): unknown => JSON.parse(hane('eval', ...flags, code));
/** snapshot の中から、その名前の要素の番号を引く。 */
function numberOf(snapshot: string, name: string): string {
  const line = snapshot.split('\n').find((l) => l.includes(`"${name}"`));
  const number = line?.match(/\[(\d+)\]/)?.[1];
  assert.ok(number, `snapshot に「${name}」がない:\n${snapshot}`);
  return number;
}

let site = '';
let secureSite = '';
let server: Worker;

before(async () => {
  // hanectl を同期で待つ間も返事ができるよう、ページを配るサーバーは別のスレッドに立てる。
  server = new Worker(new URL('./server.ts', import.meta.url));
  const [{ port, securePort }] = (await once(server, 'message')) as [{ port: number; securePort: number }];
  site = `http://127.0.0.1:${port}`;
  secureSite = `https://127.0.0.1:${securePort}`;
  // 前の回の実体と控えを片付けて、まっさらから始める。
  hane('quit');
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(dataDir(instance), { recursive: true, force: true });
});

after(() => {
  try {
    hane('quit');
  } catch {}
  fs.rmSync(downloadsDir, { recursive: true, force: true });
  void server.terminate();
});

test('起動して、窓を見せずに動いている', () => {
  const ui = hane('ui');
  assert.match(ui, new RegExp(`実体: ${instance}`));
  assert.match(ui, /窓を見せずに動かしている/);
});

test('ページを開き、読んで、入れて、押せる', () => {
  assert.match(hane('open', `${site}/form.html`), /フォーム/);
  const snapshot = hane('snapshot');
  hane('fill', numberOf(snapshot, '検索語'), 'はね');
  hane('click', numberOf(snapshot, '送信'));
  assert.equal(evaluate('document.getElementById("out").textContent'), 'sent:はね');
  assert.match(hane('text'), /フォームの試し/);
});

test('本物のキーがページに届く', () => {
  hane('click', numberOf(hane('snapshot'), 'あとで出す'));
  hane('wait', '--selector', '#late');
  hane('press', 'a');
  assert.match(String(evaluate('document.getElementById("keys").textContent')), /\[a\|true\]/);
});

test('同じサイトの iframe の中も読んで押せる', () => {
  const snapshot = hane('snapshot');
  hane('click', numberOf(snapshot, '中のボタン'));
  assert.match(hane('text', '--frame', '1'), /inner-clicked:/);
  clickFoundText('1');
});

/** iframe の中の字を find-text で探し、返った位置（ページの左上から）を押すと、その字のボタンに届く。 */
function clickFoundText(frame: string): void {
  hane('eval', '--frame', frame, 'document.getElementById("fo").textContent = ""; return 1');
  const found = hane('find-text', '--frame', frame, '中のボタン');
  const at = found.match(/^(\d+,\d+)  button/m)?.[1] ?? assert.fail(found);
  hane('click', at);
  assert.match(hane('text', '--frame', frame), /inner-clicked:/);
}

test('別のサイトの iframe の中も読んで押せる', () => {
  hane('open', `${site}/cross.html`);
  hane('wait', '--js', 'true', '--frame', '1');
  const snapshot = hane('snapshot');
  hane('click', numberOf(snapshot, '中のボタン'));
  assert.match(hane('text', '--frame', '1'), /inner-clicked:/);
  clickFoundText('1');
});

test('console と例外が logs に残る', () => {
  hane('open', `${site}/form.html`);
  hane('click', numberOf(hane('snapshot'), 'エラー'));
  hane('wait', '--js', 'true');
  const logs = hane('logs');
  assert.match(logs, /起動した/);
  assert.match(logs, /えらー/);
  // 例外には、preload から届いたスタックが添えられる。
  assert.match(logs, /\[exception\] Uncaught Error: ぼん[^\n]*\n {4}at /);
});

test('リンクで移り、戻って、進める', () => {
  hane('open', `${site}/links.html`);
  hane('click', numberOf(hane('snapshot'), '次へ'));
  hane('wait', '--text', '二枚目のページ');
  assert.match(hane('back'), /リンク/);
  assert.match(hane('forward'), /二枚目/);
});

test('Magic Mouse を二本指で払うと戻り・進み、その側の端に矢印が出る', () => {
  hane('open', `${site}/links.html`);
  hane('click', numberOf(hane('snapshot'), '次へ'));
  hane('wait', '--text', '二枚目のページ');
  const arrow = () => hane('ui-eval', 'document.querySelector(".swipe-arrow")?.className ?? null');
  assert.match(hane('swipe', 'left'), /リンク/);
  assert.match(arrow(), /back/);
  assert.match(hane('swipe', 'right'), /二枚目/);
  assert.match(arrow(), /forward/);
});

test('別のタブで開くリンクはタブを足す', () => {
  hane('open', `${site}/links.html`);
  const before = hane('tabs').split('\n').length;
  const reply = hane('click', numberOf(hane('snapshot'), '別のタブで'));
  const opened = reply.match(/新しいタブが開いた: \d+\. (@\w+)。選ばれている/)?.[1];
  assert.ok(opened, reply);
  hane('wait', '--text', '二枚目のページ');
  // 名札は並びの番号と違って、ほかのタブを選んでも同じタブを指す。
  hane('select', '1');
  assert.match(hane('eval', '--tab', opened, 'document.title'), /二枚目/);
  hane('select', opened);
  const tabs = hane('tabs').split('\n');
  assert.equal(tabs.length, before + 1);
  assert.match(tabs.find((l) => l.startsWith('*')) ?? '', /二枚目/);
});

test('読み込めない先を開くと失敗する', () => {
  assert.match(fails('new', 'http://127.0.0.1:1/'), /読み込みに失敗/);
  hane('close');
});

test('confirm が出たら命令はすぐ返り、答えるまでほかの命令は断る', () => {
  hane('open', `${site}/tools.html`);
  const reply = hane('click', numberOf(hane('snapshot'), '確かめ'));
  assert.match(reply, /ダイアログが出ている: confirm "ほんと\?"/);
  assert.match(fails('snapshot'), /ダイアログが出ている/);
  assert.match(hane('dialog', 'accept'), /accepted confirm/);
  assert.equal(evaluate('document.getElementById("out").textContent'), 'yes');
  assert.match(hane('dialog'), /ダイアログは出ていない/);
});

test('同じ名前の要素は行の文で見分けられ、名前で絞れる', () => {
  const snapshot = hane('snapshot');
  assert.match(snapshot, /button "削除" （行: りんご）/);
  const mikan = snapshot.split('\n').find((l) => l.includes('（行: みかん）'))!.match(/\[(\d+)\]/)![1]!;
  const filtered = hane('snapshot', '--role', 'button', '--name', '削除').split('\n');
  assert.equal(filtered.length, 3);
  assert.match(filtered[2]!, new RegExp(`^\\[${mikan}\\]`));
  hane('click', mikan);
  assert.equal(evaluate('document.getElementById("out").textContent'), 'del:みかん');
  // --limit で打ち切った後ろに当てはまる要素があっても、「ない」と言い切らない。
  assert.match(hane('snapshot', '--role', 'button', '--name', '確かめ', '--limit', '1'), /先頭の 1 個には当てはまる要素はない。残りの \d+ 個は --limit で打ち切って見ていない/);
});

test('ファイルを選ぶ欄にファイルを入れられる', () => {
  const file = path.join(dataDir(instance), 'e2e-upload.txt');
  fs.writeFileSync(file, 'x');
  hane('upload', numberOf(hane('snapshot'), '添付'), file);
  assert.equal(evaluate('document.getElementById("out").textContent'), 'file:e2e-upload.txt');
  assert.match(fails('upload', numberOf(hane('snapshot'), '確かめ'), file), /ファイルを選ぶ欄/);
});

test('長い JavaScript は標準入力から渡せ、知らない命令には近い名前だけを返す', () => {
  const out = execFileSync(process.execPath, [path.join(root, 'dist', 'hanectl.cjs'), 'eval', '--stdin'], { env, encoding: 'utf8', input: 'const a = "it\'s";\nreturn a + 1\n' });
  assert.equal(JSON.parse(out), "it's1");
  const unknown = fails('clik', '3');
  assert.match(unknown, /近い命令: .*click/);
  assert.ok(unknown.split('\n').length < 6, unknown);
  assert.match(hane('help', 'click'), /^  click /);
  assert.doesNotMatch(hane('help', 'click'), /hover/);
});

test('snapshot に出ない字を find-text で探して押し、Mac の編集のキーで行の頭へ動ける', () => {
  hane('open', `${site}/editor.html`);
  // 装飾の要素をまたぐ字も探せる。
  const found = hane('find-text', '番号付き');
  const at = found.match(/^(\d+,\d+)  .*contenteditable/m)?.[1] ?? assert.fail(found);
  // 字を持つ要素そのものが編集できる欄でも、そうと分かる。
  assert.match(hane('find-text', '見出し3'), /^\d+,\d+  h4#h\[contenteditable\] "見出し3"$/m);
  hane('click', at);
  hane('press', 'cmd+left');
  hane('type', '# ');
  assert.equal(evaluate('document.getElementById("e").textContent'), '# 見出し番号付きの行');
  hane('press', 'opt+backspace');
  assert.equal(evaluate('document.getElementById("e").textContent'), '見出し番号付きの行');
  // ほかの編集のキーも、本物のキーと同じ命令として Chromium に届く（Electron を上げて名前が通らなくなったら気づける）。
  const keys: [string, string][] = [
    ['cmd+right', '見出し番号付きの行|'], ['cmd+up', '|見出し番号付きの行'], ['cmd+down', '見出し番号付きの行|'],
    ['opt+right', '見出し番号付き|の行'], ['opt+up', '|見出し番号付きの行'], ['opt+down', '見出し番号付きの行|'],
    ['cmd+shift+left', '[見出し番号]付きの行'], ['cmd+shift+right', '見出し番号[付きの行]'],
    ['cmd+shift+up', '[見出し番号]付きの行'], ['cmd+shift+down', '見出し番号[付きの行]'],
    ['opt+shift+left', '見出し[番号]付きの行'], ['opt+shift+right', '見出し番号[付き]の行'],
    ['opt+forwarddelete', '見出し番号|の行'], ['cmd+backspace', '|付きの行'],
  ];
  for (const [key, expected] of keys) {
    // 「番号」の後ろ（装飾の要素の終わり）に字の位置を置いて押し、字と字の位置（| か選んだ所の [ ]）を読む。
    const caret = `const e = document.getElementById("e"); e.innerHTML = "見出し<b>番号</b>付きの行"; e.focus();
      getSelection().collapse(e.querySelector("b").firstChild, 2); return 1`;
    hane('eval', caret);
    hane('press', key);
    const actual = evaluate(`const e = document.getElementById("e"), s = getSelection(), r = s.getRangeAt(0);
      const at = (node, offset) => { const pre = document.createRange(); pre.setStart(e, 0); pre.setEnd(node, offset); return pre.toString().length; };
      const text = e.textContent, a = at(r.startContainer, r.startOffset), b = at(r.endContainer, r.endOffset);
      return a === b ? text.slice(0, a) + '|' + text.slice(a) : text.slice(0, a) + '[' + text.slice(a, b) + ']' + text.slice(b)`);
    assert.equal(actual, expected, key);
  }
  // シェルの変数で一つにまとまった指定や知らない指定は、黙って選んでいるタブを読まずに断る。
  assert.match(fails('text', '--tab @00000000'), /知らない指定: "--tab @00000000"/);
  assert.match(fails('snapshot', '--nmae', '見出し'), /snapshot の知らない引数: --nmae 見出し/);
});

test('マウスを載せたときだけ出るボタンも押せる', () => {
  hane('open', `${site}/hover.html`);
  hane('hover', '30,15');
  const add = numberOf(hane('snapshot'), '足す');
  // ポインタを外へ逃がすとボタンはまた隠れる。押す前に載せ直さなければ、行が受けてしまう。
  hane('hover', '400,300');
  assert.match(hane('click', add), /clicked button "＋"/);
  assert.equal(evaluate('document.getElementById("out").textContent'), 'added');
});

test('開くと番号が振り直される一覧でも、名前で項目を選べる', () => {
  hane('open', `${site}/choose.html`);
  const type = numberOf(hane('snapshot'), '種類');
  assert.match(hane('choose', type, 'CNAME'), /clicked li "CNAME"/);
  assert.equal(evaluate('document.getElementById("out").textContent'), 'chose:CNAME');
  assert.match(fails('choose', numberOf(hane('snapshot'), '種類'), 'ax'), /"ax" という項目はない。番号を振り直したので[^]*option "HTTPS"/);
});

test('本文を語で絞って読める', () => {
  const text = hane('text', '--grep', 'cname');
  assert.match(text, /\d+: chose:CNAME/);
  assert.doesNotMatch(text, /レコードの種類/);
  assert.match(hane('text', '--grep', 'ない語'), /"ない語" を含む行はない/);
});

test('画面は CSS の画素で撮り、--hidpi で端末の画素で撮る', () => {
  const file = path.join(dataDir(instance), 'e2e-page.png');
  const [width, height, ratio] = evaluate('[innerWidth, innerHeight, devicePixelRatio]') as number[];
  assert.match(hane('screenshot', file), new RegExp(`（${width}x${height}、CSS の画素`));
  assert.match(hane('screenshot', '--hidpi', file), new RegExp(`（${width! * ratio!}x${height! * ratio!}、`));
  const [fullWidth, fullHeight] = evaluate('[document.documentElement.scrollWidth, document.documentElement.scrollHeight]') as number[];
  assert.match(hane('screenshot', '--full', '--hidpi', file), new RegExp(`（${fullWidth! * ratio!}x${fullHeight! * ratio!}、`));
});

test('ページが全画面に入ると帯を隠して窓いっぱいに広げ、出ると元に戻す', () => {
  hane('open', `${site}/fullscreen.html`);
  const [, before] = evaluate('[innerWidth, innerHeight]') as number[];
  hane('click', numberOf(hane('snapshot'), '全画面にする'));
  hane('wait', '--js', 'document.fullscreenElement !== null && innerHeight === screen.height');
  const file = path.join(dataDir(instance), 'e2e-fullscreen.png');
  // 窓の大きさとページの大きさが同じなら、帯はページの下に隠れている。
  const [width, height] = evaluate('[innerWidth, innerHeight]') as number[];
  assert.match(hane('window-screenshot', file), new RegExp(`（${width}x${height}、CSS の画素`));
  evaluate('document.exitFullscreen().then(() => 1)');
  hane('wait', '--js', `document.fullscreenElement === null && innerHeight === ${before}`);
});

test('中の枠がいつまでも読み込み中でも、wait は条件を確かめる', () => {
  hane('eval', 'location.href = "/hang.html"; 1');
  assert.match(hane('wait', '--text', '本文は出ている', '--timeout', '5'), /条件が成り立った/);
  assert.match(fails('wait', '--text', 'ない文', '--timeout', '0.5'), /ページの様子: 操作できる要素 \d+ 個.*中の枠（iframe）を待っている/);
});

test('ページが開いた小窓を tabs に出し、--tab で触れる', async () => {
  hane('open', `${site}/popup.html`);
  hane('click', numberOf(hane('snapshot'), '小窓で開く'));
  let popup: string | undefined;
  for (let n = 0; n < 30 && !popup; n++) {
    await new Promise((r) => setTimeout(r, 100));
    popup = hane('tabs').match(/(popup-\d+)\. 小窓の中/)?.[1];
  }
  assert.ok(popup, hane('tabs'));
  // 小窓は押されると開いた側へ答えを渡して自分で閉じる（ログインの小窓と同じ）。
  assert.match(hane('click', '--tab', popup, numberOf(hane('snapshot', '--tab', popup), '同意する')), /小窓は閉じた/);
  assert.equal(evaluate('document.getElementById("out").textContent'), 'message:ok');
  assert.doesNotMatch(hane('tabs'), /popup-/);
});

test('タブを足し、選び、閉じて、開き直せる', () => {
  hane('new', `${site}/second.html`);
  const count = hane('tabs').split('\n').length;
  hane('select', '1');
  assert.match(hane('tabs').split('\n')[0]!, /^\*/);
  hane('close', String(count));
  assert.equal(hane('tabs').split('\n').length, count - 1);
  hane('menu', '閉じたタブを再度開く');
  hane('wait', '--text', '二枚目のページ');
  assert.equal(hane('tabs').split('\n').length, count);
});

test('組を作ると空の組へ移り、戻すと元のタブが並ぶ', () => {
  const before = hane('tabs');
  hane('group-new', '調べもの');
  assert.match(hane('groups'), /\[調べもの\]/);
  assert.notEqual(hane('tabs'), before);
  hane('group', 'グループなし');
  assert.equal(hane('tabs'), before);
});

test('ページからの権限の頼みは、決めておかなければ断る', () => {
  hane('open', `${site}/second.html`);
  const ask = 'return (async () => ({ notify: await Notification.requestPermission(), clip: await navigator.clipboard.readText().then(() => "read", () => "denied"), screen: await navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => "shared", (e) => e.name) }))()';
  assert.deepEqual(evaluate(ask), { notify: 'denied', clip: 'denied', screen: 'NotAllowedError' });
  hane('permission', site, 'notifications', 'allow');
  assert.deepEqual(evaluate(ask), { notify: 'granted', clip: 'denied', screen: 'NotAllowedError' });
  hane('permission', site, 'notifications', 'forget');
  assert.match(hane('permissions'), /覚えている答えはない/);
  assert.match(fails('permission', site, 'fullscreen', 'allow'), /聞かずに決まる/);
});

// 見た目のルール（##.ad-slot など）はここでは見ない。エンジンが、登録できるドメインのないホスト
// （127.0.0.1 や localhost）にはサイトを問わないルールを当てないため。
test('広告ブロックが通信を止める', () => {
  hane('open', `${site}/ads.html`);
  hane('wait', '--js', 'window.adBlocked === true');
  assert.equal(evaluate('window.adLoaded === true'), false);
  assert.match(hane('adblock'), /フィルタリスト: 有効/);
});

test('通信を記録して読める', () => {
  const requests = hane('requests', '--reload');
  assert.match(requests, /200\s+document\s+.*ads\.html/);
  assert.match(requests, /ERR_BLOCKED_BY_CLIENT.*flyad\.js/);
  hane('requests', '--stop');
});

test('本文を Markdown で読み、PDF に書き出せる', () => {
  hane('open', `${site}/article.html`);
  const markdown = hane('read');
  assert.match(markdown, /^# 記事の試し\n\n<http:\/\/127\.0\.0\.1:\d+\/article\.html>/);
  assert.match(markdown, /# 本文の見出し/);
  assert.match(markdown, /これは\*\*本文\*\*で、\[次のページ\]\(http:\/\/127\.0\.0\.1:\d+\/second\.html\)へ/);
  assert.match(markdown, /- 一つ目\n- 二つ目/);
  assert.doesNotMatch(markdown, /ホーム|フッター|隠れた/);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hane-e2e-')), 'a.pdf');
  hane('pdf', file);
  const pdf = fs.readFileSync(file).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-'));
  // A4 は 595x842 ポイント。
  assert.match(pdf, /\/MediaBox \[0 0 59[45]\.?\d* 84[12]\.?\d*\]/);
});

test('サイトの cookie と保存データを消して読み直す', () => {
  hane('open', `${site}/article.html`);
  evaluate('document.cookie = "who=hane; path=/"; localStorage.setItem("keep", "yes"); sessionStorage.setItem("tab", "yes"); true');
  assert.match(hane('clear-site-data'), /cookie 1 個/);
  assert.deepEqual(evaluate('[document.cookie, localStorage.getItem("keep"), sessionStorage.getItem("tab")]'), ['', null, null]);
});

test('開いたページが履歴に残り、アドレスバーの候補に出る', () => {
  assert.match(hane('history', '20'), /form\.html/);
  assert.match(hane('suggest', '127.0.0.1'), /127\.0\.0\.1/);
});

test('打った先がよそへ送り返されても、打ったほうのアドレスで補える', () => {
  const moved = `${site.replace('127.0.0.1', 'localhost')}/moved`;
  assert.match(hane('open', moved), /form\.html/);
  assert.match(hane('suggest', 'localhost'), new RegExp(`^\\* ${moved.replace('http://', '')}`, 'm'));
});

test('窓まわりの画面を読んで、タブを押して選べる', () => {
  hane('select', '1');
  const second = hane('tabs').split('\n')[1]!;
  const title = second.replace(/^[* ]*\d+\.\s+/, '').split('  ')[0]!;
  hane('ui-click', numberOf(hane('ui-snapshot'), title));
  assert.match(hane('tabs').split('\n')[1]!, /^\*/);
});

test('窓を撮れる', () => {
  const file = path.join(dataDir(instance), 'e2e-window.png');
  // ui-click の x,y と同じ CSS の画素で撮れていること（窓の幅はページの幅と同じ）。
  const [width] = evaluate('[innerWidth]') as number[];
  assert.match(hane('window-screenshot', file), new RegExp(`（${width}x\\d+、CSS の画素`));
  assert.ok(fs.statSync(file).size > 1000);
});

test('裏で CPU を食い続けるページを帯と stats に出し、一覧から選ぶとそのタブへ移る', async () => {
  hane('new', `${site}/busy.html`);
  hane('new', `${site}/second.html`);
  const button = () => hane('ui-eval', 'document.querySelector(".waste button")?.textContent ?? null');
  let shown = 'null';
  for (let n = 0; n < 50 && !shown.includes('⚡'); n++) {
    await new Promise((r) => setTimeout(r, 100));
    shown = button();
  }
  assert.match(shown, /⚡︎\d/);
  assert.match(hane('stats'), /見ていないのに CPU を食っているページ[^\n]*\n\s+\d+%\s+回り続ける\s+バックグラウンドのタブ/);
  hane('ui-click', numberOf(hane('ui-snapshot'), 'バックグラウンドで CPU を使っているページ'));
  hane('ui-click', numberOf(hane('ui-snapshot'), '回り続ける'));
  assert.match(hane('tab'), /^\*.*回り続ける/);
  hane('close');
});

test('ページや iframe のプロセスが落ちても、無駄遣いの計測と stats は動き続け、読み直すと戻る', async () => {
  hane('new', `${site}/cross.html`);
  hane('wait', '--js', 'true', '--frame', '1');
  const pids = () => {
    const processes = hane('stats').split(/\n(?= {2}\S)/);
    const pidOf = (pattern: RegExp) => Number(processes.find((p) => pattern.test(p))?.match(/ pid (\d+)/)?.[1]);
    return { page: pidOf(/\n\s+\*\d+\. /), iframe: pidOf(/\n\s+iframe http:\/\/localhost/) };
  };
  const { page, iframe } = pids();
  assert.ok(page > 0 && iframe > 0 && page !== iframe, `page ${page} iframe ${iframe}`);
  // 計測（0.3 秒おき）が何度か回るのを待つ。例外が出ると、エラーのダイアログで本体が止まる。
  process.kill(iframe, 'SIGKILL');
  await new Promise((r) => setTimeout(r, 1000));
  assert.ok(Number.isNaN(pids().iframe));
  process.kill(page, 'SIGKILL');
  await new Promise((r) => setTimeout(r, 1000));
  assert.ok(Number.isNaN(pids().page));
  // 落ちたページへの命令は、返事を待ち続けずに断る。
  assert.match(hane('tab'), /落ちている/);
  for (const args of [['text'], ['snapshot'], ['eval', '1'], ['click', '1'], ['read'], ['state', 'save', path.join(downloadsDir, 'state.json')]]) {
    assert.match(fails(...args), /プロセスが落ちている/);
  }
  hane('reload');
  assert.ok(pids().page > 0);
  hane('close');
});

test('ページが window.close() で自分を閉じると、タブも閉じて、開き直せる', async () => {
  hane('new', `${site}/second.html`);
  hane('new', `${site}/close.html`);
  assert.match(hane('click', numberOf(hane('snapshot'), '閉じる')), /タブは閉じた/);
  // 閉じたページを計測や保存（1 秒後）が読んでいないかも見る。
  await new Promise((r) => setTimeout(r, 1500));
  assert.doesNotMatch(hane('tabs'), /close\.html/);
  assert.match(hane('tab'), /second\.html/);
  hane('menu', '閉じたタブを再度開く');
  assert.match(hane('tab'), /close\.html/);
  hane('close');
  hane('close');
});

test('押した後の変化を snapshot --diff で読み、要素の中身と当たっている CSS を inspect で読める', () => {
  hane('open', `${site}/devtools.html`);
  const snapshot = hane('snapshot');
  assert.match(hane('snapshot', '--diff'), /変わっていない/);
  hane('click', numberOf(snapshot, '足す'));
  const diff = hane('snapshot', '--diff');
  assert.match(diff, /足された行 1、消えた行 0/);
  assert.match(diff, /^\+ \[\d+\] button "足された"$/m);
  const info = hane('inspect', numberOf(hane('snapshot'), '読む'), '--css');
  assert.match(info, /<button>/);
  assert.match(info, /属性: id="go" class="big" style="margin: 2px"/);
  assert.match(info, /状態: 箱 \d+,\d+ \d+x\d+、表示範囲の中/);
  assert.match(info, /^  color: rgb\(255, 0, 0\)$/m);
  assert.match(info, /style 属性\n    margin: 2px;\n  #go\.big  （http:\/\/127\.0\.0\.1:\d+\/devtools\.html:\d+）\n    font-size: 20px;\n  \.big  /);
});

test('通信を差し替え・止め、記録を HAR で書き出し、cookie と storage を読み書きできる', () => {
  hane('open', `${site}/devtools.html`);
  hane('route', '/data.json', '--body', '{"v":1}');
  hane('open', `${site}/cross.html`);
  hane('wait', '--js', 'true', '--frame', '1');
  assert.equal(evaluate('return (async () => (await fetch("/data.json")).status + ":" + await (await fetch("/data.json")).text())()', '--frame', '1'), '200:{"v":1}');
  hane('open', `${site}/devtools.html`);
  const go = numberOf(hane('snapshot'), '読む');
  hane('requests', '--start');
  hane('click', go);
  hane('wait', '--text', '200:{"v":1}');
  hane('route', '/data.json', '--abort');
  hane('click', go);
  hane('wait', '--text', 'failed');
  assert.match(hane('route'), /\/data\.json  止める  当たった 1 回/);
  hane('unroute');
  assert.match(hane('route'), /決まりはない/);
  const har = path.join(dataDir(instance), 'e2e.har');
  assert.match(hane('requests', '--har', har, '--url', 'data.json'), /2 件を HAR で書き出した/);
  const entries = JSON.parse(fs.readFileSync(har, 'utf8')).log.entries;
  assert.deepEqual(entries.map((e: any) => e.response.status), [200, 0]);
  hane('requests', '--stop');

  hane('cookies', 'set', 'who', 'hane', '--http-only');
  assert.match(hane('cookies'), /^who=hane  127\.0\.0\.1\/  HttpOnly/m);
  assert.equal(evaluate('document.cookie'), '');
  hane('cookies', 'delete', 'who');
  assert.match(hane('cookies'), /cookie はない/);
  hane('storage', 'local', 'set', 'k', 'v 1');
  assert.equal(evaluate('localStorage.getItem("k")'), 'v 1');
  assert.match(hane('storage', 'local'), /^k = v 1$/m);
  assert.match(hane('storage', 'local', 'clear'), /1 個消した/);
});

test('User-Agent、動きを減らす設定、位置、足す頭、タイムゾーン、言語を真似て、元に戻せる', () => {
  hane('permission', site, 'geolocation', 'allow');
  const zone = 'return [Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.language]';
  const [timezone, language] = evaluate(zone) as string[];
  hane('emulate', '--ua', 'HaneTest/1', '--reduced-motion', '--geo', '35.0,137.1', '--headers', '{"x-hane":"1"}', '--timezone', 'America/New_York', '--locale', 'fr-FR');
  assert.deepEqual(evaluate(zone), ['America/New_York', 'fr-FR']);
  assert.equal(evaluate('return fetch("/headers").then((r) => r.json()).then((h) => h["accept-language"])'), 'fr-FR');
  // 真似ている最中に別の値へ替えられる。
  hane('emulate', '--timezone', 'Europe/London', '--locale', 'de-DE');
  assert.deepEqual(evaluate(zone), ['Europe/London', 'de-DE']);
  const read = `return (async () => [
    navigator.userAgent,
    matchMedia("(prefers-reduced-motion: reduce)").matches,
    await new Promise((ok) => navigator.geolocation.getCurrentPosition((p) => ok([p.coords.latitude, p.coords.longitude]), () => ok(null), { timeout: 3000 })),
    (await fetch("/headers").then((r) => r.json()))["x-hane"] ?? null,
  ])()`;
  assert.deepEqual(evaluate(read), ['HaneTest/1', true, [35, 137.1], '1']);
  hane('emulate', '--reset');
  const [ua, reduced, , header] = evaluate(read) as unknown[];
  assert.deepEqual([ua === 'HaneTest/1', reduced, header], [false, false, null]);
  assert.deepEqual(evaluate(zone), [timezone, language]);
  hane('permission', site, 'geolocation', 'forget');
});

test('ページのスクリプトより先に走る JS を登録し、外せる', () => {
  hane('open', `${site}/smoke.html`);
  assert.match(fails('init-script', 'syntax error('), /JavaScript を読めない/);
  assert.match(hane('init-script', 'window.__early = document.body === null; Date.now = () => 0'), /^1\. window\.__early/m);
  hane('reload');
  // 本文が読まれる前に走っている。
  assert.deepEqual(evaluate('return [window.__early, Date.now()]'), [true, 0]);
  // 同じサイトの iframe にも効く。
  const sameSite = `return new Promise((ok) => { const f = document.createElement('iframe'); f.src = '/smoke.html'; f.onload = () => ok(f.contentWindow.__early); document.body.append(f); })`;
  assert.equal(evaluate(sameSite), true);
  // 別のサイトの iframe には効かない。
  hane('open', `${site}/cross.html`);
  hane('wait', '--js', 'true', '--frame', '1');
  assert.equal(evaluate('return window.__early ?? null', '--frame', '1'), null);
  assert.equal(evaluate('return window.__early'), true);
  assert.match(hane('init-script', '--clear'), /1 個外した/);
  hane('reload');
  assert.equal(evaluate('return window.__early ?? null'), null);
});

test('読み直しながらパフォーマンスを記録して要約し、JS ヒープを書き出せる', () => {
  hane('open', `${site}/devtools.html`);
  const file = path.join(dataDir(instance), 'e2e-trace.json');
  const trace = hane('trace', '--reload', '--save', file);
  assert.match(trace, /読み込み: FCP \d/);
  assert.match(trace, /LCP の要素: BUTTON id='go'[^\n]*\n  内訳: 最初の 1 バイトまで [\d.]+ms、描画まで [\d.]+ms/);
  assert.match(trace, /50ms を超えるタスク: [1-9]/);
  assert.match(trace, /devtools\.html/);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).traceEvents.length > 100);
  hane('trace', 'start');
  evaluate('(() => { const until = performance.now() + 80; while (performance.now() < until) {} return 1; })()');
  assert.match(hane('trace', 'stop'), /50ms を超えるタスク: [1-9]/);
  assert.match(fails('trace', 'stop'), /記録していない/);
  const heap = path.join(dataDir(instance), 'e2e.heapsnapshot');
  assert.match(hane('heap', heap), /オブジェクト \d+ 個、自分の大きさの合計/);
});

test('範囲を絞った snapshot、まとめた入力、ダウンロードと移動と通信を待つ wait、Issues、番号つきの撮影と比較', () => {
  hane('open', `${site}/agent.html`);
  const scoped = hane('snapshot', '--in', '#signup');
  assert.match(scoped, /## 登録/);
  assert.doesNotMatch(scoped, /外のボタン/);
  hane('fill', `${numberOf(scoped, '名前')}=山田 太郎`, `${numberOf(scoped, '住所')}=東京`);
  assert.deepEqual(evaluate('[document.getElementById("name").value, document.getElementById("address").value]'), ['山田 太郎', '東京']);

  const snapshot = hane('snapshot');
  assert.match(hane('click', numberOf(snapshot, 'ファイルを落とす')), /ダウンロードが始まった: hane-e2e\.txt/);
  const saved = path.join(downloadsDir, 'hane-e2e.txt');
  assert.match(hane('wait', '--download'), new RegExp(`完了 .*${saved.replace(/[.\\]/g, '\\$&')}`));
  assert.equal(fs.readFileSync(saved, 'utf8'), 'downloaded by hane e2e\n');
  assert.match(hane('downloads'), /hane-e2e\.txt/);

  // 押してから 800ms かかる通信も、押した間に数え始めているので取りこぼさない。
  hane('click', numberOf(snapshot, '遅い通信'));
  assert.match(hane('wait', '--idle'), /通信: 500ms 途切れている/);
  assert.equal(evaluate('document.getElementById("got").textContent'), 'slow');

  const logs = hane('logs');
  assert.match(logs, /DevTools の Issues/);
  assert.match(logs, /\[ContentSecurityPolicy\] blockedURL=http:\/\/localhost:1\/blocked\.png/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hane-e2e-'));
  assert.match(hane('screenshot', '--annotate', path.join(dir, 'a.png')), /見えている要素 \d+ 個に snapshot の番号を描いた/);
  hane('screenshot', path.join(dir, 'plain.png'));
  assert.match(hane('screenshot', '--compare', path.join(dir, 'plain.png'), path.join(dir, 'same.png')), /違う画素はない/);
  assert.match(hane('screenshot', '--compare', path.join(dir, 'a.png'), path.join(dir, 'b.png')), /違う画素 \d+ 個/);
  assert.ok(fs.existsSync(path.join(dir, 'b.diff.png')));

  hane('click', numberOf(snapshot, 'あとで移る'));
  assert.match(hane('wait', '--url', '*#done'), /条件が成り立った/);
  assert.match(hane('reload', '--hard'), /エージェント/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('番号の代わりに css=・text=・role= で要素を指し、batch で命令を並べ、クリップボードを読み書きできる', () => {
  hane('open', `${site}/agent.html`);
  hane('fill', 'role=textbox[name=名前]', '佐藤');
  hane('fill', 'css=#address', '大阪');
  assert.deepEqual(evaluate('[document.getElementById("name").value, document.getElementById("address").value]'), ['佐藤', '大阪']);
  assert.match(hane('inspect', 'css=#later'), /^\[css=#later\] button "あとで移る"/m);
  // 部分一致で一つに決まれば押す。
  hane('click', 'text=外の');
  // 二つ以上当たれば、番号を振って並べるので、その番号で続けられる。
  const many = fails('click', 'role=button');
  assert.match(many, /当てはまる要素が 4 個ある/);
  assert.match(hane('inspect', many.match(/\[(\d+)\] button "登録する"/)![1]!), /<button>/);
  assert.match(fails('click', 'text=ないもの'), /当てはまる操作できる要素はない/);
  assert.match(fails('click', 'css=button'), /見えている要素が 4 個ある/);

  const out = hane('batch', 'fill css=#name 鈴木', `eval 'document.getElementById("name").value'`);
  assert.match(out, /^\$ fill css=#name 鈴木\n/);
  assert.match(out, /\n"鈴木"$/);
  const failed = fails('batch', 'click text=ないもの', 'eval 1');
  assert.match(failed, /失敗: .*当てはまる操作できる要素はない/);
  assert.match(failed, /残りの 1 個は走らせていない/);

  // クリップボードは持ち主のものと共有なので、文字を控えて戻す。
  const before = execFileSync('pbpaste', { encoding: 'utf8' });
  try {
    hane('fill', 'css=#name', 'コピーする字');
    hane('press', '--on', 'css=#name', 'cmd+a', 'cmd+c');
    assert.equal(hane('clipboard'), 'コピーする字');
    hane('clipboard', 'write', '貼る字');
    hane('press', '--on', 'css=#address', 'cmd+a', 'cmd+v');
    assert.equal(evaluate('document.getElementById("address").value'), '貼る字');
  } finally {
    execFileSync('pbcopy', { input: before });
  }
});

test('logpoint は止めずに式の値を logs に出し、読み直しても残る。a11y は違反を、heap --compare は増えたものを出す', () => {
  hane('open', `${site}/llm.html`);
  assert.match(hane('logpoint', 'llm.js:3', 'n, total'), /llm\.js:3 に付けた（1 か所）/);
  assert.match(hane('logpoint', 'llm.js:4', 'nope.x'), /付けた/);
  hane('click', 'text=足す');
  let logs = hane('logs', '--limit', '5');
  assert.match(logs, /\[logpoint llm\.js:3\] 2 0/);
  assert.match(logs, /\[logpoint llm\.js:4\] 式が例外を投げた: ReferenceError/);
  hane('reload');
  hane('click', 'text=足す');
  logs = hane('logs', '--limit', '5');
  assert.equal(logs.match(/\[logpoint llm\.js:3\] 2 0/g)?.length, 2, logs);
  assert.match(hane('logpoint', 'nothing.js:1', 'x'), /当たる行がない/);
  assert.match(hane('logpoint', '--clear'), /3 個外した/);
  assert.match(hane('logpoint'), /付けていない/);

  const a11y = hane('a11y');
  assert.match(a11y, /\[critical\] button-name: .*（1 個）/);
  assert.match(a11y, /#nameless {2}<button id="nameless"><\/button>/);
  assert.match(a11y, /\[critical\] image-alt/);
  assert.match(hane('a11y', '--in', '#pad'), /違反はない/);
  // axe はページの window に残らない。
  assert.equal(evaluate('typeof window.axe'), 'undefined');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hane-e2e-heap-'));
  try {
    hane('heap', path.join(dir, 'a.heapsnapshot'));
    hane('eval', 'class Kept {}; window.kept = Array.from({ length: 3000 }, () => new Kept()); 1');
    const compared = hane('heap', path.join(dir, 'b.heapsnapshot'), '--compare', path.join(dir, 'a.heapsnapshot'));
    assert.match(compared, /0 → 3000 個 {2}Kept/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mouse と key は押す・離すを別々に送り、押したままの修飾キーをマウスに添える。record は画面の変わり目を絵に書く', () => {
  hane('open', `${site}/llm.html`);
  assert.match(hane('key', 'down', 'shift'), /押したまま: shift/);
  assert.match(hane('mouse', 'down', 'css=#pad'), /押したまま: マウスの左ボタン、shift/);
  hane('mouse', 'move', '60,200');
  assert.match(hane('mouse', 'up'), /押したまま: shift\n/);
  assert.match(hane('key', 'up', 'shift'), /押したままのものはない/);
  hane('key', 'down', 'a');
  hane('key', 'up', 'a');
  assert.equal(evaluate('document.getElementById("events").textContent'), 'keydown:Shift down:0:shift move:1 up:0 keyup:Shift keydown:a keyup:a');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hane-e2e-record-'));
  try {
    hane('record', 'start', dir);
    assert.match(fails('record', 'start', dir), /もう記録している/);
    hane('click', 'text=足す');
    hane('click', 'text=足す');
    const stopped = hane('record', 'stop');
    const frames = fs.readdirSync(dir).filter((f) => /^frame-\d+\.jpg$/.test(f));
    assert.ok(frames.length >= 2, stopped);
    assert.match(stopped, new RegExp(`${frames.length} 枚`));
    // ffmpeg がないときの断りにも「一覧の画像」と出るので、保存先を書いた行かどうかをコロンまで見て分ける。
    if (/一覧の画像: /.test(stopped)) assert.ok(fs.existsSync(path.join(dir, 'sheet.jpg')) && fs.existsSync(path.join(dir, 'record.mp4')));
    else assert.match(stopped, /ffmpeg が見つからない/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('credentials で HTTP の認証に答え、cert-errors で自己署名の証明書を見逃す', () => {
  hane('open', `${site}/basic`);
  assert.match(hane('tab'), /認証が要る/);
  const port = new URL(site).port;
  // 番号まで書いたほうを、ホストだけのものより先に使う。
  hane('credentials', '127.0.0.1', 'hane', 'wrong');
  hane('credentials', `127.0.0.1:${port}`, 'hane', 'secret');
  assert.match(hane('reload'), /認証できた/);
  hane('credentials', '--clear');
  hane('credentials', '127.0.0.1', 'hane', 'wrong');
  assert.match(hane('reload'), /認証が要る/);
  assert.match(hane('credentials'), /hane で答えたが断られた/);
  hane('credentials', '--clear');

  assert.match(fails('open', `${secureSite}/smoke.html`), /ERR_CERT_AUTHORITY_INVALID/);
  assert.match(hane('cert-errors'), /ERR_CERT_AUTHORITY_INVALID {2}https:\/\/127\.0\.0\.1/);
  hane('cert-errors', 'ignore', '127.0.0.1');
  assert.match(hane('open', `${secureSite}/smoke.html`), /Smoke/);
  hane('cert-errors', 'check');
});

test('trace に操作の INP、inspect にイベントリスナー、profiler と coverage、check、要素の中のスクロール、IndexedDB と Cache Storage、WebSocket、state', () => {
  hane('open', `${site}/inspect.html`);
  hane('wait', '--js', 'document.getElementById("out") && indexedDB.databases().then((d) => d.length > 0)');

  hane('trace', 'start');
  hane('click', 'css=#slow');
  const traced = hane('trace', 'stop');
  assert.match(traced, /操作: \d+ 回。INP \d+/);
  assert.match(traced, /click button#slow {2}\d+(\.\d)?ms（入力の待ち .*処理 (1[2-9]\d|[2-9]\d\d)(\.\d)?ms/);

  const listeners = hane('inspect', 'css=#slow', '--listeners');
  assert.match(listeners, /この要素\n {4}click {2}http:\/\/127\.0\.0\.1:\d+\/inspect\.html:\d+:\d+/);
  assert.match(listeners, /document\n {4}keydown \(capture\)/);

  hane('profiler', 'start');
  hane('click', 'css=#slow');
  const profiled = hane('profiler', 'stop');
  // busy は JIT で呼んだ側に埋め込まれることがあるので、どちらで出てもよい。
  assert.match(profiled, /(busy|\(無名\)) {2}http:\/\/127\.0\.0\.1:\d+\/inspect\.html:\d+:\d+/);
  const coverage = hane('coverage', '--reload');
  assert.match(coverage, /JS: 全 .* のうち使っていない/);
  assert.match(coverage, /CSS .*inspect\.html/);
  hane('wait', '--js', 'indexedDB.databases().then((d) => d.length > 0)');

  assert.match(hane('check', 'role=checkbox[name=同意]'), /checked checkbox "同意"/);
  assert.match(hane('check', 'role=checkbox[name=同意]'), /もう checked（押していない）/);
  assert.match(hane('check', 'role=switch[name=通知]'), /checked switch "通知"/);
  assert.match(hane('uncheck', 'role=switch[name=通知]'), /unchecked switch "通知"/);
  assert.match(fails('check', 'css=#slow'), /チェックの状態を持たない/);

  assert.match(hane('scroll', 'down', '30', '--in', 'text=中のボタン'), /scroll: div#list: 30 \/ \d+/);
  assert.match(hane('scroll', 'right', '50', '--in', 'css=#wide'), /scroll: div#wide: 横 50 \/ \d+/);
  assert.match(hane('wait', '--ms', '50'), /50ms 待った/);

  assert.match(hane('storage', 'indexeddb'), /e2e-db（version 1）/);
  assert.match(hane('storage', 'indexeddb', 'e2e-db'), /items {2}1 件 {2}keyPath "id"/);
  assert.match(hane('storage', 'indexeddb', 'e2e-db', 'items'), /1 = \{"id":1,"name":"りんご"\}/);
  assert.match(fails('storage', 'indexeddb', 'nothing'), /nothing というデータベースはない/);
  assert.match(hane('storage', 'cache'), /e2e-cache {2}1 件/);
  assert.match(hane('storage', 'cache', 'e2e-cache'), /GET http:\/\/127\.0\.0\.1:\d+\/cached\.txt {2}200 {2}text\/plain/);

  // 開いた後の WebSocket だけが記録に入るので、記録しながら読み直す。
  hane('requests', '--reload');
  hane('wait', '--js', 'socket.readyState === 1');
  hane('click', 'css=#send');
  hane('wait', '--text', 'echo:hello');
  const socket = hane('requests', '--type', 'websocket').match(/#(\d+) .*101\s+websocket\s+ws:\/\/127\.0\.0\.1:\d+\/socket/);
  assert.ok(socket, hane('requests'));
  const frames = hane('response', socket[1]!);
  assert.match(frames, /→ 送った {2}hello/);
  assert.match(frames, /← 受けた {2}echo:hello/);
  hane('requests', '--stop');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hane-e2e-state-'));
  try {
    const file = path.join(dir, 'state.json');
    hane('cookies', 'set', 'sid', 'abc', '--http-only');
    hane('storage', 'local', 'set', 'token', 'xyz');
    assert.match(hane('state', 'save', file), /cookie 1 個、http:\/\/127\.0\.0\.1:\d+ の localStorage 1 個/);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    hane('cookies', 'clear');
    hane('storage', 'local', 'clear');
    // 別の origin のページから読み込んでも、保存した origin の localStorage に入る。
    hane('open', `http://localhost:${new URL(site).port}/smoke.html`);
    assert.match(hane('state', 'load', file), /inspect\.html/);
    assert.match(hane('cookies'), /sid=abc .*HttpOnly/);
    assert.equal(hane('storage', 'local', 'get', 'token').split('\n').at(-1), 'xyz');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ソースマップで元の場所を添え、trace に文書の取得・ずれ・ホストごと、emulate の端末と回線、JPEG の screenshot、route --type、snapshot --diff --across', () => {
  const port = new URL(site).port;
  hane('open', `${site}/mapped.html`);
  assert.match(hane('inspect', 'css=#boom', '--listeners'), /click {2}http:\/\/127\.0\.0\.1:\d+\/mapped\/app\.js:1:\d+ → src\/app\.ts:7:\d+/);
  // マップを data: URL で埋め込んだスクリプト（Vite の開発サーバーが配る形）。
  assert.match(hane('inspect', 'css=#quiet', '--listeners'), /click {2}http:\/\/127\.0\.0\.1:\d+\/mapped\/inline\.js:1:\d+ → src\/inline\.ts:3:\d+/);
  hane('logs', '--clear');
  hane('click', 'css=#boom');
  assert.match(hane('logs'), /at n \(http:[^)]*\/mapped\/app\.js:1:\d+ → src\/app\.ts:4:\d+\)/);

  const trace = hane('trace', '--reload');
  assert.match(trace, /文書の取得: 200 [^\n]*mapped\.html\n  内訳: [^\n]*サーバーの応答待ち [\d.]+ms/);
  assert.match(trace, /レイアウトのずれ[^\n]*\n  \+[\d.]+ms  [\d.]+  ずれた要素: \S/);
  assert.match(trace, new RegExp(`127\\.0\\.0\\.1:${port}（このページ）`));
  assert.match(trace, new RegExp(`1 件 .* localhost:${port}`));

  assert.match(hane('emulate', '--device', 'iphone', '--net', 'fast-4g'), /端末 iphone、大きさ 393x852（3 倍）（モバイル、タッチ）.*Fast 4G/);
  assert.deepEqual(evaluate('[screen.width, devicePixelRatio, navigator.userAgent.includes("iPhone")]'), [393, 3, true]);
  assert.match(fails('emulate', '--net', '5g'), /--net は/);
  hane('emulate', '--reset');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hane-e2e-shot-'));
  try {
    const jpeg = path.join(dir, 'a.jpg');
    assert.match(hane('screenshot', '--quality', '50', jpeg), /JPEG 品質 50/);
    assert.deepEqual([...fs.readFileSync(jpeg).subarray(0, 2)], [0xff, 0xd8]);
    assert.match(fails('screenshot', '--compare', path.join(dir, 'x.png'), path.join(dir, 'b.jpg')), /PNG で撮るときだけ/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  hane('route', '*', '--type', 'image', '--abort');
  hane('reload');
  assert.equal(evaluate('document.querySelector("img").naturalWidth'), 0);
  // 画像だけを止め、スクリプトは走る。
  hane('wait', '--selector', '#late-banner');
  assert.match(hane('route'), /\*（image） {2}止める {2}当たった [1-9]/);
  hane('unroute');

  hane('snapshot');
  hane('open', `${site}/second.html`);
  const diff = hane('snapshot', '--diff', '--across');
  assert.match(diff, /前の snapshot から 足された行 \d+、消えた行 [1-9]/);
  assert.match(diff, /^-.*投げる/m);
});

test('type は途中でフォーカスが外れたら止め、打つ間はキー操作を効かせない。paste は一度に貼り、activity に命令とタブの開閉が残る', () => {
  // 閉じたタブを一つ作っておく。キー操作が効けば、打った X で開き直され、x で閉じる。
  hane('new', `${site}/second.html`);
  hane('close');
  const tabsBefore = hane('tabs');
  hane('open', `${site}/typing.html?blur=3`);
  const box = numberOf(hane('snapshot'), '本文');
  const stopped = fails('type', '--on', box, 'abcXxdef');
  assert.match(stopped, /8 文字のうち 3 文字まで送って止めた: 入力欄からフォーカスが外れた/);
  assert.equal(evaluate('document.getElementById("box").value'), 'abc');
  // 入力欄の外で打っても、タブは開きも閉じもしない。
  hane('type', 'Xx');
  const refs = (tabs: string) => tabs.match(/@\w+/g);
  assert.deepEqual(refs(hane('tabs')), refs(tabsBefore));
  assert.match(fails('type', 'a'.repeat(2001)), /打つキーが多すぎる（2001 個。2000 個まで）.*paste/);

  // hanectl が答えを待たずに終わったら、打ち込みはそこで止まる。
  hane('open', `${site}/typing.html`);
  const box2 = numberOf(hane('snapshot'), '本文');
  assert.throws(() => execFileSync(process.execPath, [path.join(root, 'dist', 'hanectl.cjs'), 'type', '--on', box2, 'x'.repeat(1000)], { env, stdio: 'ignore', timeout: 1500 }));
  const typed = Number(evaluate('document.getElementById("box").value.length'));
  assert.ok(typed > 0 && typed < 1000, `${typed} 文字入った`);
  const later = Number(evaluate('new Promise((r) => setTimeout(() => r(document.getElementById("box").value.length), 500))'));
  assert.equal(later, typed, '時間切れの後も打ち続けている');

  // paste は本物の paste イベントで一度に貼り、クリップボードを元に戻す（持ち主のものと共有なので、文字を控えて戻す）。
  const before = hane('clipboard');
  try {
    hane('clipboard', 'write', 'もとの字');
    hane('eval', 'document.getElementById("box").value = ""');
    const file = path.join(os.tmpdir(), `hane-e2e-paste-${process.pid}.txt`);
    fs.writeFileSync(file, 'line1\nline2\nあいう\n');
    assert.match(hane('paste', '--on', box2, '--file', file), /^pasted 16 characters/);
    fs.rmSync(file);
    assert.equal(evaluate('document.getElementById("box").value'), 'line1\nline2\nあいう\n');
    assert.equal(evaluate('document.getElementById("pasted").textContent'), 'paste:true:16\n');
    assert.equal(hane('clipboard'), 'もとの字');
  } finally {
    hane('clipboard', 'write', before);
  }

  // キー操作で開き直したタブは、きっかけつきで activity に残る。打った文字列は長さだけ。
  hane('eval', 'document.activeElement.blur()');
  hane('press', 'X');
  const log = hane('activity', '--limit', '100');
  assert.match(log, /hanectl type --on \d+ <8 文字>  \[@\w+ [^\]]*typing\.html\?blur=3\]  [\d.]+秒  失敗: 8 文字のうち 3 文字まで/);
  assert.match(log, /hanectl type --on \d+ <1000 文字> .* 失敗: 1000 文字のうち \d+ 文字まで送って止めた: hanectl が答えを待たずに終わった/);
  assert.match(log, /タブを閉じた @\w+ [^\n]*second\.html（きっかけ: hanectl close）/);
  assert.match(log, /閉じたタブを開き直した @\w+ [^\n]*second\.html（きっかけ: keynav のキー（reopenClosedTab））/);
  assert.match(log, /hanectl paste --on \d+ --file \S+hane-e2e-paste-\d+\.txt .* → pasted 16 characters/);
  assert.match(log, /hanectl clipboard  \[[^\]]*\]  [\d.]+秒  → <4 文字の返事>/);
  assert.doesNotMatch(log, /abcXxdef|もとの字|hanectl activity/);
  hane('close');
});

test('持ち主の見ているタブを取らずに裏のタブで働き、取り違えそうな命令は止める', () => {
  const refOf = (line: string) => line.match(/(@\w+)\s*$/m)?.[1] ?? assert.fail(line);
  const mine = refOf(hane('open', `${site}/form.html`));
  // 裏で足したタブを、選ばずに名札で動かす。
  const other = refOf(hane('new', '--background', `${site}/second.html`));
  hane('open', '--tab', other, `${site}/links.html`);
  assert.match(hane('eval', '--tab', other, 'document.title'), /リンク/);
  assert.match(hane('tab'), new RegExp(mine));
  // URL でない引数は検索に回さない。
  assert.match(fails('open', `--tab ${other} ${site}/second.html`), /知らない指定/);
  assert.match(fails('open', 'はね ねこ'), /--search/);
  // ページが別のタブを開いて選んだ（持ち主が切り替えたのと同じ）後の、--tab のない命令は止める。送り直せば今のタブに効く。
  hane('eval', 'setTimeout(() => window.open("/second.html"), 200); return 1');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  assert.match(fails('text'), /選んでいるタブが前の命令の後に変わった/);
  assert.match(hane('text'), /二枚目/);
  hane('close');
  hane('select', mine);
  // 番号の要素が snapshot の後に書き換わっていたら押さない。名前でなら押せる。
  const send = numberOf(hane('snapshot'), '送信');
  hane('eval', 'document.getElementById("go").textContent = "決定"; return 1');
  assert.match(fails('click', send), /snapshot のとき button "送信" だったが、今は button "決定"/);
  hane('fill', '--name', '検索語', 'はね');
  assert.match(hane('click', '--name', '決定', '--role', 'button'), /決定/);
  assert.equal(evaluate('document.getElementById("out").textContent'), 'sent:はね');
  // 別の組にいるタブは、閉じられたとは言わずに組を添える。読むだけなら届く。
  hane('group-new', '試しの組');
  assert.match(hane('text', '--tab', mine), /フォームの試し/);
  assert.match(fails('click', '--tab', mine, send), /閉じられておらず、組「グループなし」にいる/);
  hane('group', 'グループなし');
  hane('close', other);
});

test('エージェントの窓: 組を映す窓を前に出さずに開き、名札で指した命令はその窓に届き、起こし直しても戻る', async () => {
  const refOf = (line: string) => line.match(/(@\w+)\s*$/m)?.[1] ?? assert.fail(line);
  const owner = refOf(hane('open', `${site}/second.html`));
  const opened = hane('window-new', '作業');
  assert.match(opened, /組: .*\[作業\]/);
  assert.match(opened, /--tab のない命令.*持ち主の窓に効く/);
  const mine = refOf(opened.split('\n').find((l) => l.startsWith('*'))!);
  hane('open', '--tab', mine, `${site}/form.html`);
  // 名札で指せば、そのタブを映している窓のタブが並ぶ。付けなければ前の窓のもの。
  assert.match(hane('tabs', '--tab', mine), new RegExp(`^\\*1\\. .*${mine}$`, 'm'));
  assert.doesNotMatch(hane('tabs'), new RegExp(mine));
  // 前の窓（持ち主の窓）は選んでいるタブも組も変わらない。
  assert.match(hane('tab'), new RegExp(owner));
  // 作業の窓のタブは窓に出ているので、本物の入力が効く。
  const snapshot = hane('snapshot', '--tab', mine);
  hane('fill', '--tab', mine, numberOf(snapshot, '検索語'), 'はね');
  hane('click', '--tab', mine, numberOf(snapshot, '送信'));
  assert.equal(JSON.parse(hane('eval', '--tab', mine, 'document.getElementById("out").textContent')), 'sent:はね');
  hane('new', '--tab', mine, '--background', `${site}/second.html`);
  assert.match(hane('windows'), /組「作業」\s+タブ 2 枚/);
  // もう映している組なら、その窓を返す。持ち主の窓はその組へ切り替わらない。
  assert.match(hane('window-new', '作業'), /もう窓 win-\w+ が映している/);
  hane('group', '作業');
  assert.match(hane('tab'), new RegExp(owner));
  // 起こし直すと、二枚とも戻り、前の窓も前のまま。
  hane('quit');
  await new Promise((r) => setTimeout(r, 1500));
  assert.match(hane('windows'), /^\*win-\w+\s+組「グループなし」[\s\S]*組「作業」\s+タブ 2 枚/);
  assert.match(hane('text', '--tab', mine), /フォームの試し/);
  // 片付けると窓は消え、タブは組に残る。
  const agent = hane('windows').match(/(win-\w+)\s+組「作業」/)![1]!;
  assert.doesNotMatch(hane('window-close', agent), /作業/);
  assert.match(hane('text', '--tab', mine), /フォームの試し/);
  assert.match(fails('click', '--tab', mine, '1'), /組「作業」にいる/);
});

test('画面共有は窓の画面で選ばせ、タブを選ぶとそのタブの映像と音声が届く', async () => {
  hane('open', `${site}/tools.html`);
  hane('new', `${site}/second.html`);
  hane('permission', site, 'display-capture', 'allow');
  const request = () =>
    evaluate('window.shared = navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }).then((s) => { const kinds = s.getTracks().map((t) => t.kind).sort().join(","); s.getTracks().forEach((t) => t.stop()); return kinds; }, (e) => e.name); true');
  const optionOf = (name: string) => {
    const snapshot = hane('ui-snapshot');
    const line = snapshot.split('\n').find((l) => l.includes('option') && l.includes(`"${name}"`));
    const number = line?.match(/\[(\d+)\]/)?.[1];
    assert.ok(number, `選び窓に「${name}」がない:\n${snapshot}`);
    return number;
  };
  const waitPicker = async () => {
    for (let n = 0; n < 50 && hane('ui-eval', 'document.querySelectorAll(".share-source").length') === '0'; n++) await new Promise((r) => setTimeout(r, 100));
  };

  request();
  await waitPicker();
  hane('ui-click', optionOf('道具'));
  hane('ui-click', numberOf(hane('ui-snapshot'), '共有'));
  assert.equal(evaluate('return window.shared'), 'audio,video');

  request();
  await waitPicker();
  hane('ui-click', numberOf(hane('ui-snapshot'), 'キャンセル'));
  // Chrome の取りやめは NotAllowedError だが、Electron は断る答えをどう渡しても AbortError にする。
  assert.equal(evaluate('return window.shared'), 'AbortError');
  hane('permission', site, 'display-capture', 'forget');
});

test('restart は前のプロセスが消えるのを待って起こし直し、start は動いていれば何もしない', () => {
  const pid = (text: string) => text.match(/^pid (\d+)/m)?.[1];
  const before = pid(hane('ui'));
  const after = pid(hane('restart'));
  assert.ok(before && after && before !== after, `${before} → ${after}`);
  assert.match(hane('start'), new RegExp(`もう動いている（pid ${after}）`));
});

test('起こした直後に開いたページへ打っても、最初のフレームを待つので文字が落ちない', async () => {
  hane('quit');
  await new Promise((r) => setTimeout(r, 500));
  hane('new', `${site}/typing.html`);
  hane('type', '--on', 'css=#box', 'abcdefgh');
  assert.equal(evaluate('document.getElementById("box").value'), 'abcdefgh');
  hane('close');
});

test('終えて起こし直すと、タブは眠ったまま戻り、選ぶと起きる', async () => {
  hane('open', `${site}/second.html`);
  hane('new', `${site}/form.html`);
  const before = hane('tabs').split('\n').map((l) => l.replace('（眠り）', '').replace(' (眠り)', ''));
  hane('quit');
  await new Promise((r) => setTimeout(r, 1500));
  const after = hane('tabs').split('\n');
  assert.equal(after.length, before.length);
  assert.match(after.at(-1)!, /^\*.*フォーム/);
  assert.match(after.find((l) => l.includes('second.html') && !l.startsWith('*')) ?? after.join('\n'), /眠り/);
  const sleeping = after.findIndex((l) => l.includes('眠り')) + 1;
  hane('select', String(sleeping));
  hane('wait');
  assert.doesNotMatch(hane('tab'), /眠り/);
  // 戻した履歴で読んでも、新しいタブと同じ User-Agent とクライアントヒントを出す（空だと Google のログインに断られる）
  const ua = evaluate('({ ua: navigator.userAgent, brands: navigator.userAgentData.brands.map((b) => b.brand) })') as { ua: string; brands: string[] };
  assert.match(ua.ua, /Electron\//);
  assert.ok(ua.brands.includes('Chromium'), JSON.stringify(ua));
});

test('タブのアイコンは、画面が直に引かず、プロファイルのセッションで取り次いで出る', async () => {
  hane('open', `${site}/icon.html`);
  const read = '(() => { const i = [...document.querySelectorAll("img.favicon")].find((i) => i.src.includes("icon.svg")); return i ? [i.src, i.complete && i.naturalWidth] : null; })()';
  let seen: [string, number | false] | null = null;
  for (let n = 0; n < 30 && !(seen && seen[1]); n++) {
    await new Promise((r) => setTimeout(r, 100));
    seen = JSON.parse(hane('ui-eval', read)) as typeof seen;
  }
  assert.ok(seen, 'アイコンが画面に出ていない');
  assert.match(seen[0], /^hane-favicon:/);
  assert.ok(seen[1], 'アイコンを読めていない');
});

test('プロファイルを切り替えると、前の窓がそのプロファイルの窓に差し替わり、戻すと元のタブが出る', async () => {
  const until = async (check: () => boolean) => {
    for (let n = 0; n < 50 && !check(); n++) await new Promise((r) => setTimeout(r, 100));
  };
  hane('open', `${site}/second.html`);
  const before = hane('ui');
  const tab = before.match(/^\*.*(@\w+)$/m)?.[1] ?? assert.fail(before);
  // 作ったプロファイルの窓は新しく開くので、閉じて既定の窓だけにしておく。
  hane('ui-eval', 'window.hane.send({ type: "createProfile", name: "仕事" })');
  await until(() => /プロファイル: 仕事/.test(hane('ui')));
  hane('window-close', hane('windows').match(/^\*(win-\w+)/m)![1]!);
  assert.match(hane('ui'), /プロファイル: default/);

  hane('menu', '仕事');
  await until(() => /プロファイル: 仕事/.test(hane('ui')));
  assert.match(hane('ui'), /プロファイル: 仕事/);
  assert.doesNotMatch(hane('tabs'), new RegExp(tab));
  // 既定のプロファイルの窓が閉じていなければ、戻すときにその窓を前に出すだけになる（窓を見せないと前に出ない）。
  hane('menu', 'default');
  await until(() => /プロファイル: default/.test(hane('ui')));
  const after = hane('ui');
  assert.match(after, /プロファイル: default/);
  assert.match(after, new RegExp(`^\\*.*${tab}$`, 'm'));
  assert.doesNotMatch(after, /ほかに/);
});

// 眠らせるまでの時間を縮めた実体で起こし直すので、いちばん後ろに置く（裏のタブがすぐ眠り、ほかの確かめの邪魔になる）。
test('画面から外れたページは、何も操作しなくても期限が来れば眠る', async () => {
  hane('quit');
  await new Promise((r) => setTimeout(r, 1500));
  env.HANE_SLEEP_DELAY_MS = '1500';
  hane('open', `${site}/second.html`);
  hane('new', `${site}/form.html`);
  assert.doesNotMatch(hane('tabs').split('\n').find((l) => l.includes('second.html'))!, /眠り/);
  await new Promise((r) => setTimeout(r, 3000));
  const tabs = hane('tabs').split('\n');
  assert.match(tabs.find((l) => l.includes('second.html'))!, /眠り/);
  assert.doesNotMatch(tabs.find((l) => l.startsWith('*'))!, /眠り/);
});

// 本体は捕まえていない例外で止まらず記録だけ残すので、通しの最後にその記録がないことを確かめる。
test('通しの間、本体で捕まえていない例外が出ていない', () => {
  const log = path.join(dataDir(instance), 'main-errors.log');
  assert.ok(!fs.existsSync(log), fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
});
