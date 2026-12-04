import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SwipeTracker, parseDirection, swipeLimits, type SwipeStep } from '../src/shared/swipe.ts';

/** 16ms おきに同じ量の wheel を送り、最後の答えと、途中で navigate が何回出たかを返す。 */
function swipe(tracker: SwipeTracker, opts: { dx: number; dy?: number; count: number; start?: number; consumed?: boolean }) {
  let last: SwipeStep = { kind: 'none' };
  let navigations = 0;
  for (let i = 0; i < opts.count; i++) {
    last = tracker.wheel({ dx: opts.dx, dy: opts.dy ?? 0, time: (opts.start ?? 0) + i * 16, consumed: () => opts.consumed ?? false });
    if (last.kind === 'navigate') navigations++;
  }
  return { last, navigations };
}

test('右へ払う（deltaX が負）と、払った量に応じて進み、届いたら一度だけ戻る', () => {
  const tracker = new SwipeTracker();
  const first = tracker.wheel({ dx: -20, dy: 0, time: 0, consumed: () => false });
  assert.deepEqual(first, { kind: 'progress', direction: 'back', ratio: 20 / swipeLimits.distance });
  const { navigations } = swipe(tracker, { dx: -20, count: 40, start: 16 });
  assert.equal(navigations, 1);
});

test('左へ払うと進む', () => {
  const tracker = new SwipeTracker();
  let step: SwipeStep = { kind: 'none' };
  for (let i = 0; step.kind !== 'navigate' && i < 100; i++) step = tracker.wheel({ dx: 20, dy: 0, time: i * 16, consumed: () => false });
  assert.deepEqual(step, { kind: 'navigate', direction: 'forward' });
});

test('縦のスクロールでは移らない。少し横にぶれても、途中で横に払っても', () => {
  const tracker = new SwipeTracker();
  assert.equal(swipe(tracker, { dx: -3, dy: 20, count: 10 }).navigations, 0);
  assert.deepEqual(swipe(tracker, { dx: -40, count: 20, start: 160 }), { last: { kind: 'none' }, navigations: 0 });
});

test('ページが使う横の wheel の一続きでは移らず、その一続きの間は調べ直さない', () => {
  const tracker = new SwipeTracker();
  let asked = 0;
  for (let i = 0; i < 30; i++) {
    const step = tracker.wheel({ dx: -20, dy: 0, time: i * 16, consumed: () => (asked++, true) });
    assert.deepEqual(step, { kind: 'none' });
  }
  assert.equal(asked, 1);
});

test('縦だけの wheel ではページが使うかを調べない', () => {
  const tracker = new SwipeTracker();
  tracker.wheel({ dx: 0, dy: 30, time: 0, consumed: () => assert.fail('調べた') });
});

test('間が空いたら新しい一続きとして払える', () => {
  const tracker = new SwipeTracker();
  assert.equal(swipe(tracker, { dx: -20, count: 40 }).navigations, 1);
  // 移ったあとの慣性の続きでは、もう一度は移らない。
  assert.equal(swipe(tracker, { dx: -20, count: 40, start: 40 * 16 }).navigations, 0);
  // 指を離して間が空けば、もう一度払える。
  assert.equal(swipe(tracker, { dx: -20, count: 40, start: 80 * 16 + swipeLimits.gap + 1 }).navigations, 1);
});

test('払い始めた向きと逆へ戻すと、進みは 0 に戻って移らない', () => {
  const tracker = new SwipeTracker();
  swipe(tracker, { dx: -20, count: 4 });
  const { last, navigations } = swipe(tracker, { dx: 20, count: 10, start: 64 });
  assert.equal(navigations, 0);
  assert.deepEqual(last, { kind: 'progress', direction: 'back', ratio: 0 });
});

test('移った直後のページは、続いている慣性を拾わない', () => {
  const tracker = new SwipeTracker();
  tracker.ignoreCurrent(0);
  assert.equal(swipe(tracker, { dx: -20, count: 40, start: 16 }).navigations, 0);
  assert.equal(swipe(tracker, { dx: -20, count: 40, start: 41 * 16 + swipeLimits.gap + 1 }).navigations, 1);
});

test('ページから来た向きは back と forward だけ通す', () => {
  assert.equal(parseDirection('back'), 'back');
  assert.equal(parseDirection('forward'), 'forward');
  assert.equal(parseDirection('reload'), undefined);
  assert.equal(parseDirection(undefined), undefined);
});
