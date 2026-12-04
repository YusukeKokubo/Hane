import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ControlError, hoistTab, tabIndex, tabRef, takeFlag, takeOption, takePageOptions } from '../src/main/control/args.ts';
import { helpFor, nearCommands } from '../src/main/control/help.ts';
import { parsePageKey, typedStrokes } from '../src/main/control/keys.ts';
import { PageLog } from '../src/main/control/log.ts';
import { formatSnapshot, type AxNode, type FrameDump } from '../src/main/control/snapshot.ts';
import { RequestLog, parseFilter, requestsJson, requestsText, responseHead } from '../src/main/control/requests.ts';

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

test('引数: タブは番号でも名札でも指せ、当てはまらなければ断る', () => {
  const ids = ['aaaa1111-x', 'bbbb2222-y', 'bbbb3333-z'];
  assert.equal(tabRef(ids[0]!), '@aaaa1111');
  assert.equal(tabIndex(ids, '2'), 1);
  assert.equal(tabIndex(ids, '@bbbb3333'), 2);
  assert.throws(() => tabIndex(ids, '4'), /4 番目のタブはない/);
  assert.throws(() => tabIndex(ids, '@cccc'), /今の組にない/);
  assert.throws(() => tabIndex(ids, '@bbbb'), /2 個ある/);
  assert.throws(() => tabIndex(ids, 'x'), /番号か名札/);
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

test('キー: 文字、大文字、記号、修飾、名前つき', () => {
  assert.deepEqual(parsePageKey('j'), { key: 'j', code: 'KeyJ', windowsVirtualKeyCode: 74, modifiers: [], text: 'j' });
  assert.deepEqual(parsePageKey('G'), { key: 'G', code: 'KeyG', windowsVirtualKeyCode: 71, modifiers: ['shift'], text: 'G' });
  assert.deepEqual(parsePageKey('@'), { key: '@', code: 'Digit2', windowsVirtualKeyCode: 50, modifiers: ['shift'], text: '@' });
  assert.deepEqual(parsePageKey('shift+return'), { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: ['shift'], text: '\r' });
  assert.deepEqual(parsePageKey('up'), { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38, modifiers: [] });
  // cmd 付きは字を入れず、編集のショートカットなら命令を添える。
  assert.deepEqual(parsePageKey('cmd+a'), { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: ['meta'], commands: ['selectAll'] });
  assert.deepEqual(parsePageKey('cmd+shift+z').commands, ['redo']);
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
