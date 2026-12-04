import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleEmoji } from '../src/shared/titleEmoji.ts';

test('頭の絵文字に空白が続くときだけ、絵文字と残りの題名に分ける', () => {
  assert.deepEqual(titleEmoji('🌅 Dev朝会ボード | Notion'), { emoji: '🌅', rest: 'Dev朝会ボード | Notion' });
  assert.deepEqual(titleEmoji('⛰️ リーナーコネクト'), { emoji: '⛰️', rest: 'リーナーコネクト' });
  assert.equal(titleEmoji('🌅Dev'), undefined);
  assert.equal(titleEmoji('🌅 '), undefined);
  assert.equal(titleEmoji('1 番目'), undefined);
  assert.equal(titleEmoji('© 2026'), undefined);
  assert.equal(titleEmoji(''), undefined);
});
