import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TabStore } from '../src/shared/tabs.ts';

function store() {
  let n = 0;
  const s = TabStore.empty(() => `g${n++}`);
  return s;
}
const ids = (s: TabStore) => s.visibleTabs().map((t) => t.id);

test('足したタブは今の組の末尾に並び、選ばれる', () => {
  const s = store();
  s.add('a');
  s.add('b');
  s.add('c', { after: 'a' });
  assert.deepEqual(ids(s), ['a', 'c', 'b']);
  assert.equal(s.selectedId(), 'c');
});

test('選んでいたタブを閉じると右隣、端なら左隣を選ぶ', () => {
  const s = store();
  ['a', 'b', 'c'].forEach((id) => s.add(id));
  s.select('b');
  s.close('b');
  assert.equal(s.selectedId(), 'c');
  s.close('c');
  assert.equal(s.selectedId(), 'a');
  s.close('a');
  assert.equal(s.selectedId(), undefined);
});

test('組を切り替えるとバーにはその組のタブだけが並び、組ごとの選択を覚えている', () => {
  const s = store();
  s.add('a');
  s.add('b');
  s.select('a');
  s.addGroup('dev', 'Dev');
  assert.deepEqual(ids(s), []);
  s.add('x');
  s.switchGroup('g0');
  assert.deepEqual(ids(s), ['a', 'b']);
  assert.equal(s.selectedId(), 'a');
  s.select('x');
  assert.equal(s.currentGroupId, 'dev');
});

test('組の中でタブを動かす', () => {
  const s = store();
  ['a', 'b', 'c'].forEach((id) => s.add(id));
  s.move('a', 2);
  assert.deepEqual(ids(s), ['b', 'c', 'a']);
  s.move('a', 0);
  assert.deepEqual(ids(s), ['a', 'b', 'c']);
});

test('書き出して読み戻しても同じ並びと選択になる', () => {
  const s = store();
  ['a', 'b'].forEach((id) => s.add(id));
  s.addGroup('dev', 'Dev');
  s.add('x');
  const back = new TabStore(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(back.toJSON(), s.toJSON());
});

test('組を消すと中のタブを返し、ほかの組へ移る。最後の組は消さない', () => {
  const s = store();
  s.add('a');
  s.addGroup('dev', 'Dev');
  s.add('x');
  assert.deepEqual(s.removeGroup('dev'), ['x']);
  assert.equal(s.currentGroupId, 'g0');
  assert.deepEqual(s.removeGroup('g0'), []);
});

test('次・前のタブへ回り込んで移る', () => {
  const s = store();
  ['a', 'b', 'c'].forEach((id) => s.add(id));
  s.selectRelative(1);
  assert.equal(s.selectedId(), 'a');
  s.selectRelative(-1);
  assert.equal(s.selectedId(), 'c');
});

import { BookmarkStore } from '../src/shared/bookmarks.ts';

function withBookmarks() {
  let n = 0;
  const bookmarks = new BookmarkStore([
    { id: 'shared', title: 's', url: 'https://s.example/' },
  ]);
  const s = TabStore.empty(() => `g${n++}`, 'general', bookmarks);
  s.addGroup('dev', 'Dev');
  bookmarks.add({ id: 'pin', title: 'p', url: 'https://p.example/', groupId: 'dev' });
  s.switchGroup('g0');
  return s;
}

test('ブックマークを開くとページを結びつけて選び、二度目は同じページへ戻る', () => {
  const s = withBookmarks();
  s.add('a');
  assert.deepEqual(s.openBookmark('shared', 'p1'), { pageId: 'p1', created: true });
  assert.equal(s.selectedId(), 'p1');
  s.select('a');
  assert.deepEqual(s.openBookmark('shared', 'p2'), { pageId: 'p1', created: false });
  assert.equal(s.selectedId(), 'p1');
});

test('ほかの組の固定を開くと、その組へ切り替わる', () => {
  const s = withBookmarks();
  s.openBookmark('pin', 'p1');
  assert.equal(s.currentGroupId, 'dev');
  assert.equal(s.selectedId(), 'p1');
});

test('ブックマークのページを閉じてもブックマークは残り、選択は普通のタブへ移る', () => {
  const s = withBookmarks();
  s.add('a');
  s.openBookmark('shared', 'p1');
  s.close('p1');
  assert.equal(s.pageOfBookmark('shared'), undefined);
  assert.ok(s.bookmarks.get('shared'));
  assert.equal(s.selectedId(), 'a');
});

test('タブを固定するとページごとブックマークへ移り、消すと普通のタブへ戻る', () => {
  const s = withBookmarks();
  s.add('a');
  s.add('b');
  assert.ok(s.pin('a', { id: 'new', title: 'A', url: 'https://a.example/' }));
  assert.deepEqual(s.visibleTabs().map((t) => t.id), ['b']);
  assert.equal(s.pageOfBookmark('new'), 'a');
  s.select('a');
  assert.equal(s.selectedId(), 'a');
  assert.equal(s.removeBookmark('new', 'b'), 'a');
  assert.deepEqual(s.visibleTabs().map((t) => t.id), ['a', 'b']);
  assert.equal(s.selectedId(), 'a');
});

test('ほかの組の固定にはできない', () => {
  const s = withBookmarks();
  s.add('a');
  assert.equal(s.pin('a', { id: 'x', title: 'x', url: 'https://x.example/', groupId: 'dev' }), false);
});

test('選んでいる組の固定をほかの組へ動かすと、選択は普通のタブへ移る', () => {
  const s = withBookmarks();
  s.switchGroup('dev');
  s.add('d');
  s.openBookmark('pin', 'p1');
  s.moveBookmark('pin', 'g0');
  assert.equal(s.selectedId(), 'd');
});

test('組を消すと、その組の固定はどの組でも並ぶものになる', () => {
  const s = withBookmarks();
  s.removeGroup('dev');
  assert.deepEqual(s.visibleBookmarks().shared.map((b) => b.id), ['shared', 'pin']);
});

test('前後への移動とバーの番号は、開いているブックマークも含めて見える順で数える', () => {
  const s = withBookmarks();
  s.add('a');
  s.add('b');
  assert.equal(s.activateBarItem(1, 'p1'), 'p1');
  assert.equal(s.selectedId(), 'p1');
  s.selectRelative(1);
  assert.equal(s.selectedId(), 'a');
  s.selectRelative(-1);
  assert.equal(s.selectedId(), 'p1');
  s.activateBarItem(3, 'unused');
  assert.equal(s.selectedId(), 'b');
  s.activateBarItem(9, 'unused');
  assert.equal(s.selectedId(), 'b');
});

test('閉じたタブは元の組の元の位置へ戻り、選ばれる', () => {
  const s = withBookmarks();
  s.add('a');
  s.add('b');
  s.switchGroup('dev');
  s.restoreTab('x', 'g0', 1);
  assert.equal(s.currentGroupId, 'g0');
  assert.deepEqual(s.visibleTabs().map((t) => t.id), ['a', 'x', 'b']);
  assert.equal(s.selectedId(), 'x');
  s.restoreTab('y', 'gone', 9);
  assert.deepEqual(s.visibleTabs().map((t) => t.id), ['a', 'x', 'b', 'y']);
});
