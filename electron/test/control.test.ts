import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ControlError, frameLabel, framePath, hoistTab, takeFlag, takeOption, takePageOptions } from '../src/main/control/args.ts';
import { parsePageKey, typedStrokes } from '../src/main/control/keys.ts';
import { PageLog } from '../src/main/control/log.ts';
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

test('フレームの指し方は 1 始まりで、順番は 0 始まりにする', () => {
  assert.deepEqual(framePath('1.2'), [0, 1]);
  assert.equal(frameLabel([0, 1]), 'frame 1.2');
  assert.throws(() => framePath('0'), ControlError);
  assert.throws(() => framePath('a'), ControlError);
});

test('キー: 文字、大文字、記号、修飾、名前つき', () => {
  assert.deepEqual(parsePageKey('j'), { keyCode: 'j', modifiers: [], text: 'j' });
  assert.deepEqual(parsePageKey('G'), { keyCode: 'g', modifiers: ['shift'], text: 'G' });
  assert.deepEqual(parsePageKey('@'), { keyCode: '2', modifiers: ['shift'], text: '@' });
  assert.deepEqual(parsePageKey('cmd+z'), { keyCode: 'z', modifiers: ['meta'], text: undefined });
  assert.deepEqual(parsePageKey('shift+return'), { keyCode: 'Enter', modifiers: ['shift'], text: '\r' });
  assert.deepEqual(parsePageKey('cmd++'), { keyCode: '=', modifiers: ['meta', 'shift'], text: undefined });
  assert.throws(() => parsePageKey('nokey'), ControlError);
  assert.throws(() => parsePageKey('foo+a'), ControlError);
});

test('page-type: 打てる字はキー、日本語は続けてまとめる', () => {
  const strokes = typedStrokes('a あい\n');
  assert.deepEqual(
    strokes.map((s) => (s.kind === 'key' ? s.key.keyCode : s.text)),
    ['a', 'Space', 'あい', 'Enter'],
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
