import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HistoryStore, visitSpacing, longestViewing } from '../src/shared/history.ts';
import { convertSwiftHistory } from '../src/shared/historyImport.ts';
import { makeNewTab } from '../src/shared/historyNewTab.ts';

const t0 = Date.UTC(2026, 0, 7, 3, 0); // 水曜 12:00（JST）
const hour = 3_600_000;
const day = 24 * hour;

test('訪問を道ごとに数え、続けた訪問は時刻を増やさない', () => {
  const h = new HistoryStore();
  h.recordVisit('https://a.example/x', 'typed', t0);
  h.recordVisit('https://a.example/x', 'link', t0 + 1000);
  h.recordVisit('https://a.example/x', 'other', t0 + visitSpacing + 1000);
  const e = h.entries.get('https://a.example/x')!;
  assert.deepEqual([e.visitCount, e.typedCount, e.linkCount], [3, 1, 1]);
  assert.equal(e.visitTimes.length, 2);
});

test('about: や空のホストは記録しない', () => {
  const h = new HistoryStore();
  h.recordVisit('about:blank', 'other');
  h.recordVisit('not a url', 'other');
  assert.equal(h.entries.size, 0);
});

test('見ていた時間は切り替えで足し、長すぎる一続きは頭打ちにする', () => {
  const h = new HistoryStore();
  h.recordVisit('https://a.example/', 'other', t0);
  h.recordVisit('https://b.example/', 'other', t0);
  h.view('https://a.example/', t0);
  h.view('https://b.example/', t0 + 30_000);
  h.view(undefined, t0 + 30_000 + 10 * hour);
  assert.equal(h.entries.get('https://a.example/')!.viewedSeconds, 30);
  assert.equal(h.entries.get('https://b.example/')!.viewedSeconds, longestViewing);
});

test('書き出しの予約は訪問のときだけ。題名と見ていた時間では呼ばない', () => {
  let dirty = 0;
  const h = new HistoryStore([], () => dirty++);
  h.recordVisit('https://a.example/', 'other', t0);
  h.setTitle('https://a.example/', '題名');
  h.view('https://a.example/', t0);
  h.view(undefined, t0 + 5000);
  assert.equal(dirty, 1);
  assert.equal(h.entries.get('https://a.example/')!.title, '題名');
});

test('補う候補は、打って訪れたページかサイトの入口だけ。https:// や www. を省いて打てる', () => {
  const h = new HistoryStore();
  h.recordVisit('https://www.github.com/', 'link', t0);
  h.recordVisit('https://deep.example/a/b', 'link', t0);
  h.recordVisit('https://typed.example/a/b', 'typed', t0);
  assert.equal(h.suggest('git', t0)[0]?.text, 'github.com');
  assert.equal(h.suggest('git', t0)[0]?.completion, true);
  assert.equal(h.suggest('deep.ex', t0).find((s) => s.completion), undefined);
  assert.equal(h.suggest('typed.example/a', t0)[0]?.text, 'typed.example/a/b');
});

test('補う候補は重い方（打った回数が重い）を先に、含むだけの候補はその後ろに並べる', () => {
  const h = new HistoryStore();
  h.recordVisit('https://news.example/', 'link', t0);
  h.recordVisit('https://notes.example/', 'typed', t0);
  h.recordVisit('https://other.example/page', 'link', t0);
  h.setTitle('https://other.example/page', 'no news here');
  const list = h.suggest('n', t0);
  assert.deepEqual(list.map((s) => s.url), ['https://notes.example/', 'https://news.example/', 'https://other.example/page']);
  assert.deepEqual(list.map((s) => s.completion), [true, true, false]);
});

test('補った形が同じ候補は、重いほうだけ一つ出す', () => {
  const h = new HistoryStore();
  h.recordVisit('https://nytimes.example/', 'typed', t0);
  h.recordVisit('https://www.nytimes.example/', 'typed', t0);
  h.recordVisit('https://www.nytimes.example/', 'link', t0);
  const list = h.suggest('nyt', t0).filter((s) => s.completion);
  assert.deepEqual(list.map((s) => s.url), ['https://www.nytimes.example/']);
});

test('古いものは軽くなる', () => {
  const h = new HistoryStore();
  h.recordVisit('https://old.example/', 'typed', t0 - 90 * day);
  h.recordVisit('https://new.example/', 'typed', t0);
  assert.equal(h.suggest('.', t0 + 0)[0]?.url, 'https://new.example/');
});

test('題名が後から変わっても候補に反映される', () => {
  const h = new HistoryStore();
  h.recordVisit('https://example.com/item', 'link', t0);
  assert.equal(h.suggest('設計メモ', t0).length, 0);
  h.setTitle('https://example.com/item', '設計メモ');
  assert.equal(h.suggest('設計メモ', t0)[0]?.url, 'https://example.com/item');
});

test('Swift 版の履歴を写す。日付は 2001 年からの秒をミリ秒にする', () => {
  const [e] = convertSwiftHistory({
    version: 2,
    entries: [
      { url: 'https:\/\/a.example\/x', title: 'a', visitCount: 2, typedCount: 1, lastVisit: 0, visitTimes: [0, 60], viewedSeconds: 5 },
      { url: 'broken' },
    ],
  });
  assert.equal(e?.url, 'https://a.example/x');
  assert.equal(e?.lastVisit, Date.UTC(2001, 0, 1));
  assert.deepEqual(e?.visitTimes, [Date.UTC(2001, 0, 1), Date.UTC(2001, 0, 1) + 60_000]);
  assert.equal(e?.linkCount, 0);
});

test('新しいタブ: 今の時間にいつも開くものは、サイトごとに三日以上の平日だけ数える', () => {
  const h = new HistoryStore();
  const offset = 9 * 3600;
  // 水曜 12:00 JST の now に対し、過去の平日 12:10 ごろに開いたもの。
  for (const back of [7, 2, 1]) h.recordVisit('https://habit.example/inbox', 'typed', t0 - back * day + 10 * 60_000);
  // 休日（土曜）に開いたものは数えない。
  for (const back of [3, 4]) h.recordVisit('https://weekend.example/', 'typed', t0 - back * day);
  const data = makeNewTab(h.entries.values(), t0, offset);
  assert.deepEqual(data.habits.map((x) => [x.entry.url, x.dayKind, x.days]), [['https://habit.example/inbox', 'weekday', 3]]);
  assert.ok(!data.frequent.some((s) => s.site === 'habit.example'), 'いつものに出したページは重ねない');
});

test('新しいタブ: いつものは、この数日よく開くものを先に出し、サイトの中でも最近のページを選ぶ', () => {
  const h = new HistoryStore();
  const offset = 9 * 3600;
  // 二〜三週間前は毎日開いていたが、近ごろは開いていないもの。
  for (const back of [23, 22, 21, 20, 19, 16, 15, 14]) h.recordVisit('https://old.example/', 'typed', t0 - back * day);
  // 近ごろ三日だけ開いているもの。時刻は old より遅い。
  for (const back of [6, 2, 1]) h.recordVisit('https://fresh.example/', 'typed', t0 - back * day + 20 * 60_000);
  // 同じサイトで、前に開いていたページと、近ごろ開いているページ。
  for (const back of [23, 22, 21, 20]) h.recordVisit('https://notes.example/old-board', 'typed', t0 - back * day);
  for (const back of [6, 2, 1]) h.recordVisit('https://notes.example/new-board', 'typed', t0 - back * day);
  const data = makeNewTab(h.entries.values(), t0, offset);
  assert.deepEqual(data.habits.map((x) => [x.entry.url, x.days]), [
    ['https://notes.example/new-board', 7],
    ['https://fresh.example/', 3],
    ['https://old.example/', 8],
  ]);
});

test('新しいタブ: よく行くは道筋で入れ子にし、読みかけは短く見たリンク先だけ', () => {
  const h = new HistoryStore();
  h.recordVisit('https://wiki.example/docs/a', 'typed', t0);
  h.recordVisit('https://wiki.example/docs/b', 'link', t0);
  h.recordVisit('https://read.example/post', 'link', t0 - hour);
  h.setTitle('https://read.example/post', '読みかけ記事');
  h.view('https://read.example/post', t0 - hour);
  h.view(undefined, t0 - hour + 20_000);
  const data = makeNewTab(h.entries.values(), t0, 0, (u) => u === 'https://bookmarked.example/');
  const wiki = data.frequent.find((s) => s.site === 'wiki.example')!;
  assert.equal(wiki.root.children.length, 1);
  assert.equal(wiki.root.children[0]!.label, 'docs');
  assert.deepEqual(wiki.root.children[0]!.children.map((c) => c.label).sort(), ['a', 'b']);
  assert.deepEqual(data.unfinished.map((e) => e.url), ['https://read.example/post']);
});
