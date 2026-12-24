import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeElectronUpdate } from '../src/shared/electronUpdate.ts';

const base = { current: '45.6.1', installed: '45.6.1', latest: '45.8.2', ready: null, failed: null };

test('最新・新しい版あり・失敗・確認できない、を言い分ける', () => {
  assert.equal(describeElectronUpdate({ ...base, latest: '45.6.1' }), '最新バージョンです。');
  assert.match(describeElectronUpdate(base), /45\.8\.2 があります/);
  assert.match(describeElectronUpdate({ ...base, failed: '45.8.2' }), /45\.8\.2 への自動更新に失敗/);
  assert.match(describeElectronUpdate({ ...base, failed: '45.8.1' }), /45\.8\.2 があります/);
  assert.match(describeElectronUpdate({ ...base, latest: null }), /確認できませんでした/);
});

test('用意できた版があれば、もっと新しい版が出ていても終了を促す。入れ替わったあとの残りは見ない', () => {
  assert.match(describeElectronUpdate({ ...base, latest: '45.8.3', ready: '45.8.2' }), /45\.8\.2 の準備ができています。Hane を終了/);
  assert.match(describeElectronUpdate({ ...base, latest: null, ready: '45.8.2' }), /Hane を終了/);
  assert.equal(describeElectronUpdate({ ...base, current: '45.8.2', installed: '45.8.2', ready: '45.8.2' }), '最新バージョンです。');
});

test('動いている間に入れ替わっていたら、開き直すよう促す', () => {
  assert.match(describeElectronUpdate({ ...base, installed: '45.8.2' }), /45\.8\.2 に更新済みです。Hane を開き直す/);
  assert.match(describeElectronUpdate({ ...base, installed: null }), /45\.8\.2 があります/);
});
