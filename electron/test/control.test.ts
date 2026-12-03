import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ControlError, frameLabel, framePath, hoistTab, takeFlag, takeOption, takePageOptions } from '../src/main/control/args.ts';
import { parsePageKey, typedStrokes } from '../src/main/control/keys.ts';
import { PageLog } from '../src/main/control/log.ts';
import { parseFilter, requestsJson, requestsText, type FrameRequests } from '../src/main/control/requests.ts';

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

const frames: FrameRequests[] = [
  {
    name: 'main', element: '', url: 'https://a/', origin: 1000, bufferFull: false,
    entries: [
      { type: 'navigation', url: 'https://a/', start: 0, duration: 12.4, transfer: 2048, encoded: 0, decoded: 0, protocol: 'h2' },
      { type: 'img', url: 'https://a/x.png', start: 30, duration: 5, transfer: 0, encoded: 10, decoded: 10, protocol: '' },
    ],
    missing: [{ type: 'script', url: 'https://ads/x.js', hint: '' }],
  },
  {
    name: 'frame 1', element: 'iframe#ad', url: 'https://b/', origin: 1010, bufferFull: false,
    entries: [{ type: 'script', url: 'https://b/y.js', start: 5, duration: 1, transfer: 0, encoded: 0, decoded: 0, protocol: '' }],
    missing: [],
  },
];

test('requests: フレームをまたいで始まった順に選び、not loaded を末尾に出す', () => {
  const text = requestsText(frames, parseFilter(undefined, undefined), 10);
  assert.match(text, /main — https:\/\/a\//);
  assert.match(text, /\+0ms +12ms +2\.0KB +navigation/);
  assert.match(text, / cache +img /);
  assert.match(text, /frame 1 \(iframe#ad\) — https:\/\/b\//);
  assert.match(text, /\+15ms +1ms +- +script/);
  assert.match(text, /not loaded.*:\n {2}main {2}script https:\/\/ads\/x\.js/);
});

test('requests: 絞り込みと上限', () => {
  const only = requestsText(frames, parseFilter('y.js', 'script'), 10);
  assert.match(only, /y\.js/);
  assert.doesNotMatch(only, /x\.png/);
  assert.match(only, /not loaded: なし/);
  assert.match(requestsText(frames, parseFilter(undefined, undefined), 1), /ほか 2 件を省略/);
  const json = JSON.parse(requestsJson(frames, 3, parseFilter(undefined, 'img'), 10));
  assert.equal(json.tab, 3);
  assert.equal(json.frames[0].requests[0].url, 'https://a/x.png');
  assert.equal(json.frames[0].notLoaded.length, 0);
});
