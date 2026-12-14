import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ControlError, batchCommands, fillPairs, findTab, hoistTab, isElementSpec, matchRefs, parseLocator, rejectExtra, rejectGluedOptions, splitCommand, tabRef, takeFlag, takeOption, takePageOptions } from '../src/main/control/args.ts';
import { helpFor, nearCommands } from '../src/main/control/help.ts';
import { parsePageKey, typedStrokes } from '../src/main/control/keys.ts';
import { PageLog } from '../src/main/control/log.ts';
import { formatSnapshot, type AxNode, type FrameDump } from '../src/main/control/snapshot.ts';
import { RequestLog, parseFilter, requestsHar, requestsJson, requestsText, responseHead, socketFramesText } from '../src/main/control/requests.ts';
import { diffLines } from '../src/main/control/snapshotDiff.ts';
import {
  compareHeaps, coverageText, cssUsage, heapComparisonText, profileText, scriptUsage, summarizeHeap, summarizeProfile, summarizeTrace, traceText, type TraceEvent,
} from '../src/main/control/perfSummary.ts';
import { guessContentType, matchesPattern } from '../src/main/control/route.ts';
import { cookieDetails, parseStorage, siteCookies } from '../src/main/control/storage.ts';

test('引数: オプションを取り除いて値を返す', () => {
  const args = ['--text', 'あ', 'x', '--gone'];
  assert.equal(takeOption(args, '--text'), 'あ');
  assert.equal(takeFlag(args, '--gone'), true);
  assert.deepEqual(args, ['x']);
  assert.throws(() => takeOption(['--text'], '--text'), ControlError);
});

test('引数: 共通オプションと先頭の --tab', () => {
  const args = ['--limit', '5', '--clear', 'a'];
  assert.deepEqual(takePageOptions(args), { tab: undefined, limit: 5, clear: true });
  assert.deepEqual(args, ['a']);
  assert.deepEqual(hoistTab(['--tab', '2', 'text', '--limit', '1']), ['text', '--tab', '2', '--limit', '1']);
  assert.deepEqual(hoistTab(['text']), ['text']);
});

test('引数: タブは番号でも名札でも指せ、別の組にいれば組の名前を添えて断る', () => {
  const tabs = [
    { id: 'aaaa1111-x', groupId: 'g1' },
    { id: 'bbbb2222-y', groupId: 'g1' },
    { id: 'bbbb3333-z', groupId: 'g1' },
    { id: 'cccc4444-w', groupId: 'g2' },
  ];
  const groupName = (id: string) => (id === 'g1' ? '仕事' : '個人');
  const find = (spec: string, across = false) => findTab(tabs, 'g1', spec, { across, groupName });
  assert.equal(tabRef(tabs[0]!.id), '@aaaa1111');
  assert.equal(find('2').id, 'bbbb2222-y');
  assert.deepEqual(find('@bbbb3333'), { id: 'bbbb3333-z', groupId: 'g1', number: 3 });
  assert.throws(() => find('4'), /4 番目のタブはない/);
  assert.throws(() => find('@cccc'), /閉じられておらず、組「個人」にいる/);
  assert.deepEqual(find('@cccc', true), { id: 'cccc4444-w', groupId: 'g2', number: 1 });
  assert.throws(() => find('@dddd'), /どの組にもない/);
  assert.throws(() => find('@bbbb'), /2 個ある/);
  assert.throws(() => find('x'), /番号か名札/);
});

test('fill: 番号=値 を並べればまとめて入れ、そうでなければ一つの欄の書き方', () => {
  assert.deepEqual(fillPairs(['3=山田 太郎', '5=', '7=a=b']), [
    { number: 3, value: '山田 太郎' },
    { number: 5, value: '' },
    { number: 7, value: 'a=b' },
  ]);
  assert.equal(fillPairs(['3', 'a=b']), undefined);
  assert.throws(() => fillPairs(['3=a', 'b']), /番号=値/);
});

test('help: 一つの命令の説明だけを抜き、打ち間違いには近い名前を返す', () => {
  const full = ['命令:', '  tab                 一行', '  back | forward      戻る・進む', '  click [--double] <番号>', '                      押す。', '                      続き', '  hover <番号>        動かす', '', '見出し', '  wait                待つ', '  wait [--text <字>]  条件'].join('\n');
  assert.equal(helpFor(full, 'click'), '  click [--double] <番号>\n                      押す。\n                      続き');
  assert.equal(helpFor(full, 'forward'), '  back | forward      戻る・進む');
  assert.equal(helpFor(full, 'wait')!.split('\n').length, 2);
  assert.equal(helpFor(full, 'nope'), undefined);
  assert.deepEqual(nearCommands(full, 'clik'), ['click']);
  assert.deepEqual(nearCommands(full, 'zzzzzz'), []);
});

test('snapshot: 同じ名前の要素に行の文を添え、役割と名前で絞っても番号は変わらない', () => {
  const nodes = ax([
    ['root', 'RootWebArea', 'page', { childIds: ['h', 'r1', 'r2', 'ok'] }],
    ['h', 'heading', '一覧', { properties: [prop('level', 1)] }],
    ['r1', 'row', '', { childIds: ['c1', 'd1'] }],
    ['c1', 'StaticText', 'りんご'],
    ['d1', 'button', '削除', { childIds: ['t1'] }],
    ['t1', 'StaticText', '削除'],
    ['r2', 'row', '', { childIds: ['c2', 'd2'] }],
    ['c2', 'StaticText', 'みかん'],
    ['d2', 'button', '削除'],
    ['ok', 'button', '保存'],
  ]);
  const root: FrameDump = { frame: { label: '', frameId: 'F', chain: [], url: 'https://a/' }, nodes, children: new Map() };
  assert.deepEqual(formatSnapshot(root, 100).lines, ['# 一覧', '[1] button "削除" （行: りんご）', '[2] button "削除" （行: みかん）', '[3] button "保存"']);
  const filtered = formatSnapshot(root, 100, { role: 'Button', name: '保' });
  assert.deepEqual(filtered.lines, ['[3] button "保存"']);
  assert.equal(filtered.refs.length, 3);
  assert.equal(filtered.shown, 1);
});

// AX ノードを短く書く。子は childIds でつなぐ。並びはわざとツリーの順にしない（getFullAXTree もそう）。
function ax(spec: [string, string, string, Partial<AxNode>?][]): AxNode[] {
  const nodes: AxNode[] = spec.map(([id, role, name, extra], i) => ({ nodeId: id, role: { value: role }, name: { value: name }, backendDOMNodeId: 100 + i, childIds: [], ...extra }));
  for (const node of nodes) for (const id of node.childIds ?? []) nodes.find((n) => n.nodeId === id)!.parentId = node.nodeId;
  return nodes.reverse();
}

const prop = (name: string, value: unknown) => ({ name, value: { value } });

test('snapshot: ツリーの順に番号を振り、値や状態を添え、閉じた select の選択肢は行にまとめる', () => {
  const nodes = ax([
    ['root', 'RootWebArea', 'page', { childIds: ['h', 'a', 'c', 'sel', 'pw', 'cells', 'off'] }],
    ['h', 'heading', '見出し', { properties: [prop('level', 1)] }],
    ['a', 'link', 'リンク', { properties: [prop('url', 'https://a/x')] }],
    ['c', 'checkbox', '同意', { properties: [prop('checked', 'true')] }],
    ['sel', 'combobox', '色', { value: { value: '青' }, childIds: ['pop'] }],
    ['pop', 'MenuListPopup', '', { childIds: ['o1', 'o2'] }],
    ['o1', 'option', '赤'],
    ['o2', 'option', '青'],
    ['pw', 'textbox', '合言葉', { value: { value: '•••' } }],
    ['cells', 'generic', '', { childIds: ['g1', 'g2', 'g3'] }],
    ['g1', 'gridcell', ''],
    ['g2', 'gridcell', ''],
    ['g3', 'gridcell', ''],
    ['off', 'button', '無効', { properties: [prop('disabled', true)] }],
  ]);
  const root: FrameDump = { frame: { label: '', frameId: 'F', chain: [], url: 'https://a/' }, nodes, children: new Map() };
  const { lines, refs } = formatSnapshot(root, 100);
  assert.deepEqual(lines, [
    '# 見出し',
    '[1] link "リンク" -> https://a/x',
    '[2] checkbox "同意" (checked)',
    '[3] combobox "色" value="青" options=[赤 | 青]',
    '[4] textbox "合言葉" value="•••"',
    '[5-7] gridcell ""（名前なしが 3 個）',
    '[8] button "無効" (disabled)',
  ]);
  assert.equal(refs.length, 8);
  assert.equal(refs[2]!.backendNodeId, 104);
});

test('snapshot: 手前の層を先に出し、iframe の中は字下げして通し番号で続け、上限で省く', () => {
  const inner = ax([
    ['r2', 'RootWebArea', 'inner', { childIds: ['ib'] }],
    ['ib', 'button', '中'],
  ]);
  const nodes = ax([
    ['root', 'RootWebArea', 'page', { childIds: ['b1', 'fr', 'dlg', 'b3'] }],
    ['b1', 'button', '上'],
    ['fr', 'Iframe', '広告'],
    ['dlg', 'dialog', '確認', { childIds: ['ok'] }],
    ['ok', 'button', 'はい'],
    ['b3', 'button', '下'],
  ]);
  const child: FrameDump = { frame: { label: '1', frameId: 'T1', chain: ['T1'], url: 'https://b/' }, nodes: inner, children: new Map() };
  const root: FrameDump = { frame: { label: '', frameId: 'F', chain: [], url: 'https://a/' }, nodes, children: new Map([['fr', child]]) };
  const full = formatSnapshot(root, 100);
  assert.deepEqual(full.lines, [
    '（手前の層: dialog "確認"）',
    '[1] button "はい"',
    '（ここからページ）',
    '[2] button "上"',
    'frame 1 "広告" — https://b/',
    '  [3] button "中"',
    '[4] button "下"',
  ]);
  assert.deepEqual(full.refs[2]!.chain, ['T1']);
  assert.deepEqual(full.frames.map((f) => f.label), ['1']);
  const cut = formatSnapshot(root, 2);
  assert.equal(cut.refs.length, 2);
  assert.equal(cut.skipped, 2);
});

test('snapshot --in: 要素の中だけを、中の見出しと iframe も含めて出し、番号は変えない', () => {
  const inner = ax([
    ['r2', 'RootWebArea', 'inner', { childIds: ['ib'] }],
    ['ib', 'button', '中'],
  ]);
  const nodes = ax([
    ['root', 'RootWebArea', 'page', { childIds: ['top', 'form', 'fr2'] }],
    ['top', 'button', '外'],
    ['form', 'form', '', { childIds: ['h', 'name', 'fr'] }],
    ['h', 'heading', '登録', { properties: [prop('level', 2)] }],
    ['name', 'textbox', '名前'],
    ['fr', 'Iframe', '中の枠'],
    ['fr2', 'Iframe', '外の枠'],
  ]);
  const child = (label: string): FrameDump => ({ frame: { label, frameId: `T${label}`, chain: [`T${label}`], url: 'https://b/' }, nodes: inner, children: new Map() });
  const root: FrameDump = { frame: { label: '', frameId: 'F', chain: [], url: 'https://a/' }, nodes, children: new Map([['fr', child('1')], ['fr2', child('2')]]) };
  const form = nodes.find((n) => n.nodeId === 'form')!.backendDOMNodeId!;
  const scoped = formatSnapshot(root, 100, { within: form });
  assert.deepEqual(scoped.lines, ['## 登録', '[2] textbox "名前"', 'frame 1 "中の枠" — https://b/', '  [3] button "中"']);
  assert.equal(scoped.refs.length, 4);
  assert.deepEqual(formatSnapshot(root, 100, { within: form, role: 'button' }).lines, ['frame 1 "中の枠" — https://b/', '  [3] button "中"']);
});

test('キー: 文字、大文字、記号、修飾、名前つき', () => {
  assert.deepEqual(parsePageKey('j'), { key: 'j', code: 'KeyJ', windowsVirtualKeyCode: 74, modifiers: [], text: 'j' });
  assert.deepEqual(parsePageKey('G'), { key: 'G', code: 'KeyG', windowsVirtualKeyCode: 71, modifiers: ['shift'], text: 'G' });
  assert.deepEqual(parsePageKey('@'), { key: '@', code: 'Digit2', windowsVirtualKeyCode: 50, modifiers: ['shift'], text: '@' });
  assert.deepEqual(parsePageKey('shift+return'), { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: ['shift'], text: '\r' });
  assert.deepEqual(parsePageKey('up'), { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38, modifiers: [] });
  // cmd 付きは字を入れず、編集のショートカットなら命令を添える。
  assert.deepEqual(parsePageKey('cmd+a'), { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: ['meta'], commands: ['selectAll'] });
  assert.deepEqual(parsePageKey('cmd+shift+z').commands, ['redo']);
  assert.deepEqual(parsePageKey('cmd+left').commands, ['moveToLeftEndOfLine']);
  assert.deepEqual(parsePageKey('cmd+shift+right').commands, ['moveToRightEndOfLineAndModifySelection']);
  assert.deepEqual(parsePageKey('opt+left').commands, ['moveWordLeft']);
  assert.deepEqual(parsePageKey('opt+delete').commands, ['deleteWordBackward']);
  assert.equal(parsePageKey('ctrl+left').commands, undefined);
  assert.equal(parsePageKey('left').commands, undefined);
  assert.deepEqual(parsePageKey('cmd++'), { key: '+', code: 'Equal', windowsVirtualKeyCode: 187, modifiers: ['meta', 'shift'] });
  assert.throws(() => parsePageKey('nokey'), ControlError);
  assert.throws(() => parsePageKey('foo+a'), ControlError);
});

test('type: 打てる字はキー、日本語は続けてまとめる', () => {
  const strokes = typedStrokes('a あい\n');
  assert.deepEqual(
    strokes.map((s) => (s.kind === 'key' ? s.key.key : s.text)),
    ['a', ' ', 'あい', 'Enter'],
  );
});

test('ログ: 上限を越えたら古いものから捨て、時系列で最後の N 件を出す', () => {
  const log = new PageLog();
  assert.equal(log.format(10), '（記録なし）');
  for (let i = 0; i < 205; i++) log.append('info', `m${i}`);
  assert.equal(log.entries.length, 200);
  assert.equal(log.entries[0]!.message, 'm5');
  const lines = log.format(2).split('\n');
  assert.match(lines[0]!, /^\d\d:\d\d:\d\d \[info\] m203$/);
  assert.match(lines[1]!, /m204$/);
  log.clear();
  assert.equal(log.entries.length, 0);
});

test('記録: 例外の console の知らせとスタックは、どちらが先に届いても一つにまとめる', () => {
  const at = new Date(2026, 0, 1, 12, 0, 0);
  const stack = 'Error: ぼん\n    at boom (http://x/a.js:3:9)\n    at HTMLButtonElement.onclick (http://x/:1:1)';
  const log = new PageLog();
  log.exception({ message: 'Uncaught Error: ぼん (http://x/a.js:3)' }, at);
  log.exception({ stack }, at);
  // スタックが先に届く順。
  log.exception({ stack: 'TypeError: x is not a function\n    at f (http://x/b.js:1:1)' }, at);
  log.exception({ message: 'Uncaught (in promise) TypeError: x is not a function' }, at);
  // 対のない知らせはそのまま残る。
  log.exception({ message: 'Uncaught 文字列' }, at);
  assert.deepEqual(
    log.entries.map((e) => [e.message, e.stack]),
    [
      ['Uncaught Error: ぼん (http://x/a.js:3)', ['at boom (http://x/a.js:3:9)', 'at HTMLButtonElement.onclick (http://x/:1:1)']],
      ['Uncaught (in promise) TypeError: x is not a function', ['at f (http://x/b.js:1:1)']],
      ['Uncaught 文字列', undefined],
    ],
  );
  assert.match(log.format(10), /\[exception\] Uncaught Error: ぼん \(http:\/\/x\/a.js:3\)\n    at boom/);
  // 離れて届いたものは別の例外とみなす。
  log.exception({ stack }, new Date(at.getTime() + 5000));
  assert.equal(log.entries.length, 4);
});

test('要素の書き方: css=・text=・role= を読み、名前で要素を探す', () => {
  assert.deepEqual(parseLocator('css=#a .b'), { kind: 'css', selector: '#a .b' });
  assert.deepEqual(parseLocator('text=保存'), { kind: 'text', text: '保存', exact: false });
  assert.deepEqual(parseLocator('text="保存"'), { kind: 'text', text: '保存', exact: true });
  assert.deepEqual(parseLocator('role=button'), { kind: 'role', role: 'button', exact: false });
  assert.deepEqual(parseLocator('role=button[name="保存 する"]'), { kind: 'role', role: 'button', name: '保存 する', exact: true });
  assert.deepEqual(parseLocator('role=textbox[name=メール]'), { kind: 'role', role: 'textbox', name: 'メール', exact: false });
  assert.equal(parseLocator('3'), undefined);
  assert.throws(() => parseLocator('text='), ControlError);
  assert.throws(() => parseLocator('role=button[名前]'), ControlError);
  assert.ok(isElementSpec('12') && isElementSpec('css=a') && !isElementSpec('10,20') && !isElementSpec('#a'));

  const refs = [
    { role: 'button', name: '保存' },
    { role: 'button', name: '保存して閉じる' },
    { role: 'link', name: 'Save' },
    { role: 'textbox', name: ' メール  アドレス ' },
    { role: 'DisclosureTriangle', name: '詳細' },
  ];
  assert.deepEqual(matchRefs(refs, { kind: 'text', text: '保存', exact: false }), [0]);
  assert.deepEqual(matchRefs(refs, { kind: 'text', text: '閉じる', exact: false }), [1]);
  assert.deepEqual(matchRefs(refs, { kind: 'text', text: '閉じる', exact: true }), []);
  assert.deepEqual(matchRefs(refs, { kind: 'text', text: 'save', exact: false }), [2]);
  assert.deepEqual(matchRefs(refs, { kind: 'text', text: 'メール アドレス', exact: true }), [3]);
  assert.deepEqual(matchRefs(refs, { kind: 'role', role: 'button', exact: false }), [0, 1]);
  assert.deepEqual(matchRefs(refs, { kind: 'role', role: 'link', name: '保存', exact: false }), []);
  assert.deepEqual(matchRefs(refs, { kind: 'role', role: 'summary', name: '詳細', exact: false }), [4]);
});

test('batch: 行を引数に分け、空行と # の行と頭の hanectl を飛ばす', () => {
  assert.deepEqual(splitCommand(`fill 3 'a b' "c \\"d\\"" e\\ f ''`), ['fill', '3', 'a b', 'c "d"', 'e f', '']);
  assert.deepEqual(splitCommand(`click 'role=button[name="保存"]'`), ['click', 'role=button[name="保存"]']);
  assert.throws(() => splitCommand(`eval 'a`), ControlError);
  assert.deepEqual(batchCommands(['open example.com', '\n# 押す\nbin/hanectl click 3\n\nhanectl wait --idle\n']), [
    ['open', 'example.com'],
    ['click', '3'],
    ['wait', '--idle'],
  ]);
});

function recorded(): RequestLog {
  const log = new RequestLog();
  const sent = (id: string, url: string, type: string, t: number, frameId = 'main', extra: object = {}) =>
    log.receive('Network.requestWillBeSent', { requestId: id, frameId, type, timestamp: t, request: { method: 'GET', url, headers: { accept: '*/*' } }, ...extra }, '');
  sent('1', 'https://a/', 'Document', 1.0);
  log.receive('Network.responseReceived', { requestId: '1', response: { status: 200, mimeType: 'text/html', headers: { 'content-type': 'text/html' } } }, '');
  log.receive('Network.loadingFinished', { requestId: '1', timestamp: 1.012, encodedDataLength: 2048 }, '');
  sent('2', 'https://ads/x.js', 'Script', 1.02);
  log.receive('Network.loadingFailed', { requestId: '2', timestamp: 1.021, errorText: 'net::ERR_BLOCKED_BY_CLIENT' }, '');
  // 転送されたものは、同じ requestId で次の頼みが来る。
  sent('3', 'http://a/old.png', 'Image', 1.03);
  sent('3', 'https://a/new.png', 'Image', 1.04, 'main', { redirectResponse: { status: 301, headers: {} } });
  log.receive('Network.responseReceived', { requestId: '3', response: { status: 200, fromDiskCache: true, headers: {} } }, '');
  log.receive('Network.loadingFinished', { requestId: '3', timestamp: 1.05, encodedDataLength: 0 }, '');
  log.receive('Network.requestWillBeSent', { requestId: '9', frameId: 'child', type: 'Document', timestamp: 1.06, request: { method: 'POST', url: 'https://b/', headers: {}, postData: 'q=1' } }, 's1');
  return log;
}

test('requests: 知らせから記録を組み、始まった順に状態と大きさを出す', () => {
  const text = requestsText(recorded(), parseFilter(undefined, undefined), 10);
  assert.match(text, /#1 +\+0ms +12ms +2\.0KB +200 +document +https:\/\/a\//);
  assert.match(text, /#2 .*ERR_BLOCKED_BY_CLIENT +script/);
  assert.match(text, /#3 .* 301 +image +http:\/\/a\/old\.png/);
  assert.match(text, /#4 .* cache +200 +image +https:\/\/a\/new\.png/);
  assert.match(text, /#5 .*… +- +… +document +POST https:\/\/b\/ \[f1\]/);
  assert.match(text, /フレーム:\n {2}f1 https:\/\/b\//);
});

test('requests: 絞り込みと上限（新しいほうを残す）', () => {
  const log = recorded();
  const only = requestsText(log, parseFilter('new', 'image'), 10);
  assert.match(only, /new\.png/);
  assert.doesNotMatch(only, /old\.png/);
  assert.match(requestsText(log, parseFilter(undefined, undefined, true), 10), /^#2 .*x\.js$/m);
  const limited = requestsText(log, parseFilter(undefined, undefined), 1);
  assert.match(limited, /古い 4 件を省略/);
  assert.match(limited, /#5/);
  const json = JSON.parse(requestsJson(log, 3, parseFilter(undefined, 'document'), 10));
  assert.equal(json.tab, 3);
  assert.deepEqual(json.requests.map((r: { frame: string }) => r.frame), ['f0', 'f1']);
  assert.match(responseHead(log.find(5)!), /POST https:\/\/b\/[\s\S]*送った中身:\nq=1[\s\S]*（応答なし）/);
});

test('requests: iframe の文書は、親の session の頼みを子の session の終わりで閉じる', () => {
  const log = new RequestLog();
  log.receive('Network.requestWillBeSent', { requestId: 'L1', frameId: 'child', type: 'Document', timestamp: 1, request: { method: 'GET', url: 'https://b/', headers: {} } }, '');
  log.receive('Network.responseReceived', { requestId: 'L1', response: { status: 200, headers: {} } }, 's1');
  log.receive('Network.loadingFinished', { requestId: 'L1', timestamp: 1.5, encodedDataLength: 10 }, 's1');
  assert.equal(log.find(1)!.session, 's1');
  assert.match(requestsText(log, parseFilter(undefined, undefined), 10), /#1 +\+0ms +500ms +10B +200 /);
});

test('snapshot --diff: 番号がずれても、足された行と消えた行だけを出す', () => {
  const before = ['# 見出し', '[1] button "開く"', '[2] link "次へ" -> /next', '[3-5] gridcell ""（名前なしが 3 個）'];
  const after = ['# 見出し', '[1] button "閉じる"', '[2] dialog "設定"', '[3] link "次へ" -> /next', '[4-7] gridcell ""（名前なしが 4 個）'];
  assert.deepEqual(diffLines(before, after), ['+ [1] button "閉じる"', '+ [2] dialog "設定"', '- button "開く"']);
  assert.deepEqual(diffLines(before, before), []);
  assert.deepEqual(diffLines(['frame 1', '  [1] button "a"'], ['frame 1', '  [1] button "b"']), ['+ [1] button "b"', '- button "a"']);
});

test('trace の要約: ページのメインスレッドだけを数え、自分の時間を種類に分け、長いタスクの中身を出す', () => {
  const page = 10;
  const other = 20;
  const events: TraceEvent[] = [
    { name: 'thread_name', ph: 'M', ts: 0, pid: page, tid: 1, args: { name: 'CrRendererMain' } },
    { name: 'thread_name', ph: 'M', ts: 0, pid: other, tid: 1, args: { name: 'CrRendererMain' } },
    { name: 'navigationStart', ph: 'R', ts: 1000, pid: page, tid: 1, args: { frame: 'F', data: { isLoadingMainFrame: true, documentLoaderURL: 'http://a/' } } },
    { name: 'RunTask', ph: 'X', ts: 2000, dur: 80_000, pid: page, tid: 1 },
    { name: 'EventDispatch', ph: 'X', ts: 2000, dur: 60_000, pid: page, tid: 1 },
    { name: 'FunctionCall', ph: 'X', ts: 3000, dur: 50_000, pid: page, tid: 1, args: { data: { functionName: 'heavy', url: 'http://a/app.js', lineNumber: 3 } } },
    { name: 'Layout', ph: 'X', ts: 62_000, dur: 10_000, pid: page, tid: 1 },
    { name: 'RunTask', ph: 'X', ts: 2000, dur: 500_000, pid: other, tid: 1 },
    { name: 'firstContentfulPaint', ph: 'R', ts: 101_000, pid: page, tid: 1, args: { frame: 'F' } },
    { name: 'largestContentfulPaint::Candidate', ph: 'R', ts: 151_000, pid: page, tid: 1, args: { frame: 'F', data: { size: 900 } } },
    { name: 'LayoutShift', ph: 'I', ts: 160_000, pid: page, tid: 1, args: { data: { weighted_score_delta: 0.05, had_recent_input: false } } },
  ];
  const s = summarizeTrace(events, new Set([page]));
  assert.equal(s.longTaskCount, 1);
  assert.equal(s.longTasks[0]!.duration, 80);
  assert.equal(s.longTasks[0]!.top, 'FunctionCall heavy http://a/app.js:3');
  assert.deepEqual(Object.fromEntries(s.busy), { スクリプト: 60, その他: 10, レイアウト: 10 });
  assert.deepEqual(s.scripts, [['http://a/app.js', 50]]);
  assert.equal(s.fcp, 100);
  assert.deepEqual(s.lcp, { time: 150, size: 900 });
  assert.equal(s.cls, 0.05);
  assert.match(traceText(s), /50ms を超えるタスク: 1 個\n  \+1ms  80ms  いちばん長い中身: FunctionCall heavy/);
});

test('heap の要約: オブジェクトは作った関数の名前で、ほかは型でまとめ、外れた DOM を数える', () => {
  const snapshot = {
    snapshot: { meta: { node_fields: ['type', 'name', 'id', 'self_size'], node_types: [['hidden', 'array', 'string', 'object', 'native']] } },
    strings: ['Foo', 'abc', 'Detached HTMLDivElement', 'Foo'],
    nodes: [3, 0, 1, 100, 3, 3, 2, 50, 2, 1, 3, 30, 4, 2, 4, 400],
  };
  const s = summarizeHeap(snapshot);
  assert.equal(s.nodes, 4);
  assert.equal(s.total, 580);
  assert.equal(s.detached, 1);
  assert.deepEqual(s.top, [['Detached', 1, 400], ['Foo', 2, 150], ['(string)', 1, 30]]);
});

test('heap の比較: まとまりごとに数と大きさの差を出し、増えたものだけを大きさの差の順に並べる', () => {
  const meta = { node_fields: ['type', 'name', 'id', 'self_size'], node_types: [['hidden', 'array', 'string', 'object', 'native']] };
  const before = { snapshot: { meta }, strings: ['Foo', 'Bar'], nodes: [3, 0, 1, 100, 3, 1, 3, 500] };
  const after = {
    snapshot: { meta },
    strings: ['Foo', 'Bar', 'Detached HTMLDivElement'],
    nodes: [3, 0, 1, 100, 3, 0, 5, 100, 3, 0, 7, 100, 3, 1, 3, 200, 4, 2, 9, 50],
  };
  const c = compareHeaps(before, after);
  assert.deepEqual(c.before, { nodes: 2, total: 600, detached: 0 });
  assert.deepEqual(c.after, { nodes: 5, total: 550, detached: 1 });
  assert.deepEqual(c.grown.map((g) => [g.name, g.countBefore, g.count, g.size - g.sizeBefore]), [['Foo', 1, 3, 200], ['Detached', 0, 1, 50]]);
  assert.match(heapComparisonText(c), /\+0\.2KB        1 → 3 個  Foo/);
  assert.match(heapComparisonText(c), /Detached）: 0 → 1 個/);
});

test('route: * を含めば glob、なければ部分一致', () => {
  assert.equal(matchesPattern('/api/', 'http://a/API/user'), true);
  assert.equal(matchesPattern('*.png', 'http://a/x.png'), true);
  assert.equal(matchesPattern('*.png', 'http://a/x.png?v=1'), false);
  assert.equal(matchesPattern('http://a/*/x', 'http://a/b/c/x'), true);
  assert.equal(guessContentType(' {"a":1}'), 'application/json');
});

test('requests --har: HAR 1.2 の形で、問い合わせの文字列と転送先も入る', () => {
  const log = new RequestLog();
  log.receive('Network.requestWillBeSent', { requestId: '1', frameId: 'F', type: 'Document', timestamp: 10, wallTime: 1_700_000_000, request: { method: 'GET', url: 'http://a/?q=1', headers: { accept: '*/*' } } }, '');
  log.receive('Network.requestWillBeSent', { requestId: '1', frameId: 'F', type: 'Document', timestamp: 10.1, request: { method: 'GET', url: 'http://a/next', headers: {} }, redirectResponse: { status: 302, statusText: 'Found', headers: { Location: '/next' }, mimeType: 'text/html' } }, '');
  const har = requestsHar(log, parseFilter(undefined, undefined)) as any;
  assert.equal(har.log.version, '1.2');
  assert.equal(har.log.entries.length, 2);
  assert.deepEqual(har.log.entries[0].request.queryString, [{ name: 'q', value: '1' }]);
  assert.equal(har.log.entries[0].response.status, 302);
  assert.equal(har.log.entries[0].response.redirectURL, '/next');
  assert.equal(har.log.entries[0].startedDateTime, new Date(1_700_000_000_000).toISOString());
  assert.equal(har.log.entries[1].startedDateTime, new Date(1_700_000_000_100).toISOString());
});

test('storage: 引数を読み、足りなければ断る', () => {
  assert.deepEqual(parseStorage(['local']), { kind: 'local', op: 'list', key: undefined, value: '' });
  assert.deepEqual(parseStorage(['session', 'set', 'k', 'a', 'b']), { kind: 'session', op: 'set', key: 'k', value: 'a b' });
  assert.throws(() => parseStorage(['cookie']), ControlError);
  assert.throws(() => parseStorage(['local', 'get']), ControlError);
});

test('trace の要約: 記録のためのプロファイラの立ち上げは、スクリプトの時間にもタスクの長さにも数えない', () => {
  const events: TraceEvent[] = [
    { name: 'thread_name', ph: 'M', ts: 0, pid: 1, tid: 1, args: { name: 'CrRendererMain' } },
    { name: 'RunTask', ph: 'X', ts: 1000, dur: 60_000, pid: 1, tid: 1 },
    { name: 'FunctionCall', ph: 'X', ts: 1000, dur: 55_000, pid: 1, tid: 1, args: { data: { url: 'file:///preload.cjs' } } },
    { name: 'CpuProfiler::StartProfiling', ph: 'X', ts: 1000, dur: 53_000, pid: 1, tid: 1 },
  ];
  const s = summarizeTrace(events, new Set([1]));
  assert.equal(s.longTaskCount, 0);
  assert.deepEqual(s.scripts, [['file:///preload.cjs', 2]]);
  assert.equal(Object.fromEntries(s.busy)['記録そのもの'], 53);
});

test('trace の要約: LCP の要素と内訳、FCP より前に描画を止めた通信を出す', () => {
  const nav = 1_000_000;
  const data = (d: object) => ({ frame: 'F', data: d });
  const events: TraceEvent[] = [
    { name: 'navigationStart', ph: 'R', ts: nav, pid: 1, tid: 1, args: { frame: 'F', data: { isLoadingMainFrame: true, documentLoaderURL: 'http://a/', navigationId: 'N' } } },
    // 文書の応答の頭は 20ms に届き始めた（requestTime は秒）。
    { name: 'ResourceReceiveResponse', ph: 'I', ts: nav + 25_000, pid: 1, tid: 1, args: { data: { requestId: 'N', timing: { requestTime: (nav + 10_000) / 1e6, receiveHeadersStart: 10, receiveHeadersEnd: 12 } } } },
    { name: 'ResourceSendRequest', ph: 'I', ts: nav + 30_000, pid: 1, tid: 1, args: { data: { frame: 'F', requestId: 'css', url: 'http://a/a.css', renderBlocking: 'blocking' } } },
    { name: 'ResourceFinish', ph: 'I', ts: nav + 80_000, pid: 1, tid: 1, args: { data: { requestId: 'css' } } },
    { name: 'ResourceSendRequest', ph: 'I', ts: nav + 30_000, pid: 1, tid: 1, args: { data: { frame: 'F', requestId: 'img', url: 'http://a/b.png' } } },
    { name: 'ResourceFinish', ph: 'I', ts: nav + 90_000, pid: 1, tid: 1, args: { data: { requestId: 'img' } } },
    { name: 'ResourceSendRequest', ph: 'I', ts: nav + 120_000, pid: 1, tid: 1, args: { data: { frame: 'F', requestId: 'late', url: 'http://a/late.css', renderBlocking: 'blocking' } } },
    { name: 'ResourceFinish', ph: 'I', ts: nav + 150_000, pid: 1, tid: 1, args: { data: { requestId: 'late' } } },
    { name: 'firstContentfulPaint', ph: 'R', ts: nav + 100_000, pid: 1, tid: 1, args: { frame: 'F' } },
    { name: 'LargestImagePaint::Candidate', ph: 'R', ts: nav + 200_000, pid: 1, tid: 1, args: data({ DOMNodeId: 4, imageUrl: 'http://a/b.png' }) },
    { name: 'largestContentfulPaint::Candidate', ph: 'R', ts: nav + 200_000, pid: 1, tid: 1, args: data({ nodeId: 4, nodeName: 'IMG', type: 'image', size: 900, imageLoadStart: 30, imageLoadEnd: 90 }) },
  ];
  const s = summarizeTrace(events, new Set([1]));
  assert.deepEqual(s.lcp, { time: 200, size: 900, node: 'IMG', url: 'http://a/b.png', phases: { ttfb: 20, loadDelay: 10, loadTime: 60, renderDelay: 110 } });
  assert.deepEqual(s.blocking, [{ url: 'http://a/a.css', start: 30, end: 80 }]);
  const text = traceText(s);
  assert.match(text, /LCP の要素: IMG http:\/\/a\/b\.png\n  内訳: 最初の 1 バイトまで 20ms、画像を読み始めるまで 10ms、画像の読み込み 60ms、描画まで 110ms/);
  assert.match(text, /描画を止めた通信: 1 個[^\n]*\n  30〜80ms  http:\/\/a\/a\.css/);
});

test('trace: 文書の取得の内訳、レイアウトのずれ、ホストごとの通信とスクリプトの時間', () => {
  const nav = 1_000_000;
  const req = (name: string, ts: number, data: object) => ({ name, ph: 'I', ts, pid: 1, tid: 1, args: { data } }) as TraceEvent;
  const events: TraceEvent[] = [
    { name: 'thread_name', ph: 'M', ts: 0, pid: 1, tid: 1, args: { name: 'CrRendererMain' } },
    { name: 'navigationStart', ph: 'R', ts: nav, pid: 1, tid: 1, args: { frame: 'F', data: { isLoadingMainFrame: true, documentLoaderURL: 'https://a.example/', navigationId: 'N' } } },
    // http://a.example/ から https://a.example/ へ 1 回リダイレクトした。
    req('ResourceSendRequest', nav, { requestId: 'N', url: 'http://a.example/' }),
    req('ResourceSendRequest', nav + 15_000, { requestId: 'N', url: 'https://a.example/' }),
    req('ResourceReceiveResponse', nav + 60_000, {
      requestId: 'N', statusCode: 200, protocol: 'h2', headers: [{ name: 'Content-Encoding', value: 'br' }],
      timing: { requestTime: 1, dnsStart: 1, dnsEnd: 5, connectStart: 5, connectEnd: 30, sslStart: 12, sslEnd: 30, sendStart: 31, sendEnd: 32, receiveHeadersStart: 52.5, receiveHeadersEnd: 53 },
    }),
    req('ResourceReceivedData', nav + 61_000, { requestId: 'N', encodedDataLength: 3000 }),
    req('ResourceFinish', nav + 62_000, { requestId: 'N', encodedDataLength: 3300, decodedBodyLength: 12_000 }),
    req('ResourceSendRequest', nav + 70_000, { requestId: 'ad', url: 'https://ads.example/x.js' }),
    req('ResourceFinish', nav + 90_000, { requestId: 'ad', encodedDataLength: 50_000 }),
    { name: 'FunctionCall', ph: 'X', ts: nav + 100_000, dur: 30_000, pid: 1, tid: 1, args: { data: { url: 'https://ads.example/x.js' } } },
    { name: 'LayoutShift', ph: 'I', ts: nav + 300_000, pid: 1, tid: 1, args: { data: { weighted_score_delta: 0.12, impacted_nodes: [{ node_id: 8 }] } } },
    { name: 'LayoutShift', ph: 'I', ts: nav + 400_000, pid: 1, tid: 1, args: { data: { weighted_score_delta: 0.3, had_recent_input: true, impacted_nodes: [{ node_id: 9 }] } } },
  ];
  const s = summarizeTrace(events, new Set([1]));
  assert.deepEqual(s.document, {
    url: 'https://a.example/', status: 200, protocol: 'h2', redirects: 1, redirectTime: 15, transferred: 3300, size: 12_000, encoding: 'br',
    dns: 4, connect: 7, tls: 18, wait: 20.5,
  });
  assert.deepEqual(s.shifts, [{ start: 300, score: 0.12, nodeIds: [8] }]);
  assert.deepEqual(s.hosts, [
    { host: 'ads.example', requests: 1, bytes: 50_000, script: 30 },
    { host: 'a.example', requests: 1, bytes: 3300, script: 0 },
  ]);
  const text = traceText(s, new Map([[8, 'div#banner']]));
  assert.match(text, /文書の取得: 200 h2、転送 3\.2KB（伸ばして 11\.7KB）、圧縮 br  https:\/\/a\.example\/\n  内訳: リダイレクト 1 回 15ms、DNS 4ms、接続 7ms、TLS 18ms、サーバーの応答待ち 20\.5ms/);
  assert.match(text, /\+300ms  0\.12  ずれた要素: div#banner/);
  assert.match(text, /1 件 +48\.8KB +30ms  ads\.example\n +1 件 +3\.2KB +0ms  a\.example（このページ）/);
});

test('trace: 同じ interactionId の事象を一つの操作にまとめ、INP と内訳を出す', () => {
  const timing = (type: string, interactionId: number, data: object, ts = 10_000) =>
    ({ name: 'EventTiming', ph: 'b', ts, pid: 1, tid: 1, args: { data: { type, interactionId, frame: 'F', nodeId: 7, ...data } } }) as TraceEvent;
  const events: TraceEvent[] = [
    { name: 'thread_name', ph: 'M', ts: 0, pid: 1, tid: 1, args: { name: 'CrRendererMain' } },
    { name: 'RunTask', ph: 'X', ts: 1000, dur: 10, pid: 1, tid: 1 },
    timing('pointerover', 0, { timeStamp: 90, processingStart: 91, processingEnd: 92, duration: 16 }),
    timing('pointerdown', 5, { timeStamp: 100, processingStart: 102, processingEnd: 103, duration: 184 }),
    timing('click', 5, { timeStamp: 101, processingStart: 104, processingEnd: 254, duration: 184 }),
    { name: 'EventTiming', ph: 'e', ts: 20_000, pid: 1, tid: 1 },
    timing('keydown', 9, { timeStamp: 500, processingStart: 500, processingEnd: 502, duration: 32 }, 40_000),
  ];
  const s = summarizeTrace(events, new Set([1]));
  assert.equal(s.interactions!.length, 2);
  assert.deepEqual(s.interactions![0], { type: 'click', nodeId: 7, start: 9, duration: 184, inputDelay: 2, processing: 152, presentation: 31 });
  const text = traceText(s, new Map([[7, 'button#go']]));
  assert.match(text, /操作: 2 回。INP 184ms/);
  assert.match(text, /click button#go {2}184ms（入力の待ち 2ms、処理 152ms、描画まで 31ms）/);
});

test('profiler: 標本から関数ごとの自分の時間と、呼んだ先も含む時間を数える', () => {
  const frame = (functionName: string, url = 'http://a/app.js', lineNumber = 0) => ({ functionName, url, lineNumber, columnNumber: 4, scriptId: '1' });
  const s = summarizeProfile({
    nodes: [
      { id: 1, callFrame: frame('(root)', ''), children: [2, 4] },
      { id: 2, callFrame: frame('outer', 'http://a/app.js', 9), children: [3] },
      { id: 3, callFrame: frame('inner', 'http://a/lib.js', 1) },
      { id: 4, callFrame: frame('(idle)', '') },
    ],
    startTime: 0,
    endTime: 10_000,
    samples: [3, 3, 2, 4, 3],
    timeDeltas: [0, 1000, 1000, 1000, 5000],
  });
  assert.equal(s.busy, 3);
  assert.deepEqual(s.functions.map((f) => [f.name, f.where, f.self, f.total]), [
    ['inner', 'http://a/lib.js:2:5', 2, 2],
    ['outer', 'http://a/app.js:10:5', 1, 3],
  ]);
  assert.deepEqual(s.urls, [['http://a/lib.js', 2], ['http://a/app.js', 1]]);
  assert.match(profileText(s), /JS を走らせていた時間 3ms/);
});

test('coverage: 入れ子の範囲は内側が勝ち、CSS はルールの範囲を数え、使っていない量の多い順に並べる', () => {
  // 全体 100 字のうち、呼ばれなかった関数（20〜60）の中で呼ばれた部分（30〜40）がある。
  const js = scriptUsage({ url: 'http://a/app.js', functions: [
    { ranges: [{ startOffset: 0, endOffset: 100, count: 1 }] },
    { ranges: [{ startOffset: 20, endOffset: 60, count: 0 }] },
    { ranges: [{ startOffset: 30, endOffset: 40, count: 1 }] },
  ] });
  assert.deepEqual(js, { used: 70, total: 100 });
  const css = cssUsage(
    [{ styleSheetId: 's', startOffset: 0, endOffset: 30, used: true }, { styleSheetId: 's', startOffset: 30, endOffset: 200, used: false }],
    new Map([['s', { url: 'http://a/app.css', length: 200 }]]),
  );
  assert.deepEqual(css, [{ kind: 'CSS', url: 'http://a/app.css', used: 30, total: 200 }]);
  const text = coverageText([{ kind: 'JS', url: 'http://a/app.js', ...js }, ...css]);
  assert.match(text, /JS: 全 0.1KB のうち使っていない 0.0KB（30%）/);
  const order = text.split('\n').filter((l) => l.includes('http://'));
  assert.match(order[0]!, /CSS .*85%.*app.css/);
});

test('requests: WebSocket の送り受けを記録し、response でフレームを読める', () => {
  const log = new RequestLog();
  log.receive('Network.webSocketCreated', { requestId: 'w', url: 'ws://a/socket' }, '');
  log.receive('Network.webSocketWillSendHandshakeRequest', { requestId: 'w', timestamp: 1, wallTime: 1000, request: { headers: { Upgrade: 'websocket' } } }, '');
  log.receive('Network.webSocketHandshakeResponseReceived', { requestId: 'w', timestamp: 1.01, response: { status: 101, statusText: 'Switching Protocols', headers: {} } }, '');
  log.receive('Network.webSocketFrameSent', { requestId: 'w', timestamp: 1.1, response: { opcode: 1, mask: true, payloadData: 'hello' } }, '');
  log.receive('Network.webSocketFrameReceived', { requestId: 'w', timestamp: 1.2, response: { opcode: 1, mask: false, payloadData: 'echo:hello' } }, '');
  const entry = log.find(1)!;
  assert.equal(entry.type, 'websocket');
  assert.match(requestsText(log, parseFilter(undefined, undefined), 10), /101\s+websocket\s+ws:\/\/a\/socket/);
  const frames = socketFramesText(entry, 50);
  assert.match(frames, /\+100ms → 送った {2}hello/);
  assert.match(frames, /\+200ms ← 受けた {2}echo:hello/);
  assert.match(socketFramesText(entry, 1), /古い 1 個は省略/);
});

test('state: 保存した cookie を、host だけのものとサブドメインにも送るものに分けて書き戻す', () => {
  const base = { value: 'v', path: '/', secure: true, httpOnly: true, session: false, expirationDate: 2_000_000_000, sameSite: 'lax' as const };
  const shared = cookieDetails({ ...base, name: 'sid', domain: '.example.com', hostOnly: false });
  assert.equal(shared.url, 'https://example.com/');
  assert.equal(shared.domain, '.example.com');
  assert.equal(shared.expirationDate, 2_000_000_000);
  const host = cookieDetails({ ...base, name: 'csrf', domain: 'accounts.example.com', hostOnly: true, secure: false, session: true, sameSite: 'unspecified' });
  assert.equal(host.url, 'http://accounts.example.com/');
  assert.equal(host.domain, undefined);
  assert.equal(host.expirationDate, undefined);
  assert.equal(host.sameSite, undefined);
});

test('state: サイトの cookie は、サブドメインだけに送るものも集め、よそのサイトのものは集めない', () => {
  const cookie = (name: string, domain: string) => ({ name, domain, value: '', hostOnly: !domain.startsWith('.'), path: '/', secure: true, httpOnly: false, session: true, sameSite: 'lax' as const });
  const all = [cookie('a', '.example.com'), cookie('b', 'accounts.example.com'), cookie('c', 'example.com'), cookie('d', 'notexample.com'), cookie('e', '.other.jp')];
  assert.deepEqual(siteCookies(all, 'example.com').map((c) => c.name), ['a', 'b', 'c']);
});

test('一つの引数にまとまった指定と、残った引数を断る', () => {
  assert.throws(() => rejectGluedOptions(['--tab @43228ef0']), /知らない指定: "--tab @43228ef0"/);
  rejectGluedOptions(['--tab', '@43228ef0', 'a --tab b', '-- コメント']);
  assert.throws(() => rejectExtra('text', ['--frmae', '1']), /text の知らない引数: --frmae 1/);
  rejectExtra('text', []);
});
