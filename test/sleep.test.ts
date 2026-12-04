import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heavyPageBytes, heavySleepDelay, shouldSleep, sleepDelay } from '../src/shared/sleep.ts';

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
