import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActivityLog, activityLine, maskArgs } from '../src/shared/activity.ts';

test('打った文字列、クリップボードに書いた文字列、認証の答えは長さだけ残す', () => {
  assert.deepEqual(maskArgs(['type', '--on', '3', 'echo', 'secret']), ['type', '--on', '3', '<11 文字>']);
  assert.deepEqual(maskArgs(['ui-type', '--replace', 'あいう']), ['ui-type', '--replace', '<3 文字>']);
  assert.deepEqual(maskArgs(['paste', '--on', '2', '--file', '/tmp/a.sh']), ['paste', '--on', '2', '--file', '/tmp/a.sh']);
  assert.deepEqual(maskArgs(['paste', 'line1\nline2']), ['paste', '<11 文字>']);
  assert.deepEqual(maskArgs(['fill', '3', 'hello']), ['fill', '3', '<5 文字>']);
  assert.deepEqual(maskArgs(['fill', '3=山田', '5=東京都']), ['fill', '3=<2 文字>', '5=<3 文字>']);
  assert.deepEqual(maskArgs(['credentials', 'example.com', 'me', 'pw']), ['credentials', 'example.com', '<伏せた>', '<伏せた>']);
  assert.deepEqual(maskArgs(['clipboard', 'write', 'abc']), ['clipboard', 'write', '<3 文字>']);
  assert.deepEqual(maskArgs(['batch', '--stdin', 'type 3 secret']), ['batch', '--stdin']);
});

test('クリップボードと認証の答えは、返事も残さない', () => {
  const log = new ActivityLog();
  const read = log.begin(['clipboard'], undefined, 0);
  log.end(read, true, 'パスワード', 10);
  assert.match(activityLine(read), /hanectl clipboard  0.01秒  → <5 文字の返事>$/);
});

test('ほかの引数は長いものを切り詰め、改行を見える形にする', () => {
  assert.deepEqual(maskArgs(['click', '3']), ['click', '3']);
  const [, code] = maskArgs(['eval', `a\n${'x'.repeat(100)}`]);
  assert.match(code!, /^a⏎x+…（102 文字）$/);
});

test('命令は終えるまで実行中、終えたらかかった時間と結果を出す', () => {
  const log = new ActivityLog();
  const entry = log.begin(['type', '--on', '1', 'abc'], '@aaaaaaaa https://example.com/', 1_000);
  assert.match(activityLine(log.recent(10)[0]!, 3_500), /hanectl type --on 1 <3 文字>  \[@aaaaaaaa https:\/\/example.com\/\]  実行中（2.50秒）$/);
  log.end(entry, false, '3 文字のうち 1 文字まで送って止めた: 入力欄からフォーカスが外れた\n二行目', 1_500);
  assert.match(activityLine(entry), /0.50秒  失敗: 3 文字のうち 1 文字まで送って止めた: 入力欄からフォーカスが外れた$/);
});

test('タブの開閉はきっかけと一緒に残り、since で命令の間に起きたものだけを引ける', () => {
  const log = new ActivityLog();
  log.tab('opened', '@11111111', 'https://a.example/', 'hanectl new');
  const mark = log.mark();
  log.tab('reopened', '@22222222', 'https://b.example/', 'keynav のキー（reopenClosedTab）');
  log.tab('closed', '@22222222', 'https://b.example/', 'keynav のキー（closeTab）');
  assert.deepEqual(
    log.since(mark).map((e) => activityLine(e).replace(/^\S+  /, '')),
    [
      '閉じたタブを開き直した @22222222 https://b.example/（きっかけ: keynav のキー（reopenClosedTab））',
      'タブを閉じた @22222222 https://b.example/（きっかけ: keynav のキー（closeTab））',
    ],
  );
  assert.equal(log.recent(10, '@22222222').length, 2);
  assert.equal(log.recent(1).length, 1);
});

test('activity 自身は出さず、古いものから捨てる', () => {
  const log = new ActivityLog();
  log.begin(['activity'], undefined);
  for (let i = 0; i < 400; i++) log.begin(['click', String(i)], undefined);
  const recent = log.recent(1000);
  assert.equal(recent.length, 300);
  assert.ok(recent.every((e) => e.kind === 'command' && e.args[0] === 'click'));
  assert.equal((recent.at(-1) as { args: string[] }).args[1], '399');
});
