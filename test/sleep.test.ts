import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heavyPageBytes, heavySleepDelay, nextSleepCheck, pageBytes, shouldSleep, sleepDelay } from '../src/shared/sleep.ts';

const minute = 60 * 1000;
const big = () => heavyPageBytes;
const small = () => heavyPageBytes - 1;

test('30 分外れていれば大きさによらず眠らせる', () => {
  assert.equal(shouldSleep(sleepDelay, small), true);
  assert.equal(shouldSleep(sleepDelay, () => undefined), true);
  assert.equal(shouldSleep(sleepDelay - 1, small), false);
});

test('大きいページは 5 分外れていれば眠らせる', () => {
  assert.equal(shouldSleep(heavySleepDelay, big), true);
  assert.equal(shouldSleep(heavySleepDelay - 1, big), false);
  assert.equal(shouldSleep(10 * minute, small), false);
  assert.equal(shouldSleep(10 * minute, () => undefined), false);
});

test('外れてすぐのページは大きさを測らない', () => {
  let measured = false;
  shouldSleep(heavySleepDelay - 1, () => ((measured = true), heavyPageBytes));
  assert.equal(measured, false);
});

test('別のプロセスの iframe は、共有分を引いて足す', () => {
  const mb = 1024 * 1024;
  assert.equal(pageBytes([]), undefined);
  assert.equal(pageBytes([150 * mb]), 150 * mb);
  assert.equal(pageBytes([150 * mb, 300 * mb, 270 * mb]), (150 + 230 + 200) * mb);
  // 小さな iframe をいくつも持つだけの軽いページは、大きいページに数えない。
  assert.ok(pageBytes(Array.from({ length: 7 }, () => 85 * mb))! < heavyPageBytes);
  assert.equal(pageBytes([100 * mb, 30 * mb]), 100 * mb);
});

test('次に見直すのは、早い期限、遅い期限、見送ったものは少し先', () => {
  assert.equal(nextSleepCheck(0), heavySleepDelay);
  assert.equal(nextSleepCheck(heavySleepDelay - 1), 1);
  assert.equal(nextSleepCheck(heavySleepDelay), sleepDelay - heavySleepDelay);
  assert.equal(nextSleepCheck(sleepDelay - 1), 1);
  assert.equal(nextSleepCheck(sleepDelay), heavySleepDelay);
  assert.equal(nextSleepCheck(10 * sleepDelay), heavySleepDelay);
});
