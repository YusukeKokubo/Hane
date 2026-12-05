import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CpuHistory, wastefulPages } from '../src/shared/waste.ts';

const sample = (at: number, entries: [number, number][]) => ({ at, seconds: new Map(entries) });

test('ならす幅いっぱいの CPU 時間から割合を出す', () => {
  const history = new CpuHistory(30_000);
  history.push(sample(0, [[1, 10]]));
  history.push(sample(15_000, [[1, 10.3]]));
  history.push(sample(30_000, [[1, 10.9]]));
  // 30 秒で 0.9 秒使えば 3%。
  assert.equal(Math.round(history.rates().get(1)! * 10) / 10, 3);
});

test('幅より古い数は落とし、一瞬の山はならされて消えていく', () => {
  const history = new CpuHistory(10_000);
  history.push(sample(0, [[1, 0]]));
  history.push(sample(5_000, [[1, 5]]));
  for (let at = 10_000; at <= 30_000; at += 5_000) history.push(sample(at, [[1, 5]]));
  assert.equal(history.rates().get(1), 0);
});

test('数が一つしかないうちと、途中で生まれたプロセスは出さない', () => {
  const history = new CpuHistory(30_000);
  history.push(sample(0, [[1, 1]]));
  assert.equal(history.rates().size, 0);
  history.push(sample(5_000, [[1, 1], [2, 3]]));
  assert.deepEqual([...history.rates().keys()], [1]);
});

test('見ていないページのうち、食っているものだけを多い順に出す', () => {
  const rates = new Map([
    [10, 1],
    [20, 12],
    [30, 5],
  ]);
  const pages = [
    { key: 'idle', pids: [10], front: false },
    { key: 'meet', pids: [20], front: false },
    { key: 'news', pids: [30], front: false },
  ];
  assert.deepEqual(wastefulPages(pages, rates), [
    { key: 'meet', percent: 12 },
    { key: 'news', percent: 5 },
  ]);
});

test('前にあるページは食っていても出さず、それと共にするプロセスの分も数えない', () => {
  const rates = new Map([
    [10, 40],
    [20, 4],
  ]);
  const pages = [
    { key: 'front', pids: [10], front: true },
    // 同じサイトの裏のタブは、前のページの働きと見分けられない。別のサイトの iframe の分だけ数える。
    { key: 'sibling', pids: [10, 20], front: false },
  ];
  assert.deepEqual(wastefulPages(pages, rates), [{ key: 'sibling', percent: 4 }]);
});
