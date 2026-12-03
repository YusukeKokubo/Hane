import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TabStore, UNGROUPED } from '../src/shared/tabs.ts';

const store = () => TabStore.empty();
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
  s.switchGroup(UNGROUPED);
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

test('組を解くと中のタブはグループなしの後ろへ移り、選んでいたタブのままグループなしを出す', () => {
  const s = store();
  s.add('a');
  s.addGroup('dev', 'Dev');
  s.add('x');
  s.add('y');
  s.select('x');
  s.removeGroup('dev');
  assert.equal(s.currentGroupId, UNGROUPED);
  assert.deepEqual(ids(s), ['a', 'x', 'y']);
  assert.equal(s.selectedId(), 'x');
  assert.equal(s.groups.length, 0);
});

test('タブを連れて組を作ると、その組を出してタブを選び、元の組では最後のタブを選ぶ', () => {
  const s = store();
  ['a', 'b', 'c'].forEach((id) => s.add(id));
  s.select('b');
  s.addGroup('dev', 'Dev', 'b');
  assert.equal(s.currentGroupId, 'dev');
  assert.deepEqual(ids(s), ['b']);
  assert.equal(s.selectedId(), 'b');
  s.switchGroup(UNGROUPED);
  assert.deepEqual(ids(s), ['a', 'c']);
  assert.equal(s.selectedId(), 'c');
});

test('ついて行かずにタブをほかの組へ移すと、今の組では隣を選ぶ', () => {
  const s = store();
  s.addGroup('dev', 'Dev');
  s.switchGroup(UNGROUPED);
  ['a', 'b', 'c'].forEach((id) => s.add(id));
  s.select('b');
  s.moveToGroup('b', 'dev');
  assert.equal(s.currentGroupId, UNGROUPED);
  assert.deepEqual(ids(s), ['a', 'c']);
  assert.equal(s.selectedId(), 'c');
  assert.deepEqual(s.tabsIn('dev').map((t) => t.id), ['b']);
});

test('組を並べ替え、バーに出すかを切り替える', () => {
  const s = store();
  s.addGroup('a', 'A');
  s.addGroup('b', 'B');
  s.addGroup('c', 'C');
  s.moveGroup('c', 'a');
  assert.deepEqual(s.groups.map((g) => g.id), ['c', 'a', 'b']);
  s.moveGroup('c');
  assert.deepEqual(s.groups.map((g) => g.id), ['a', 'b', 'c']);
  assert.equal(s.groups[0]!.showsInBar, false);
  s.setShowsInBar('a', true);
  assert.equal(s.groups[0]!.showsInBar, true);
});

test('組がなかった頃の「general」一つだけの保存は、グループなしへ戻す', () => {
  const bookmarks = new BookmarkStore([{ id: 'pin', title: 'p', url: 'https://p.example/', groupId: 'gen' }]);
  const s = new TabStore(
    { groups: [{ id: 'gen', name: 'general' }] as never, tabs: [{ id: 'a', groupId: 'gen' }], currentGroupId: 'gen', selectedByGroup: { gen: 'a' } },
    bookmarks,
  );
  assert.equal(s.groups.length, 0);
  assert.equal(s.currentGroupId, UNGROUPED);
  assert.deepEqual(ids(s), ['a']);
  assert.equal(s.selectedId(), 'a');
  assert.equal(bookmarks.get('pin')!.groupId, UNGROUPED);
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
  const bookmarks = new BookmarkStore([
    { id: 'shared', title: 's', url: 'https://s.example/' },
  ]);
  const s = TabStore.empty(bookmarks);
  s.addGroup('dev', 'Dev');
  bookmarks.add({ id: 'pin', title: 'p', url: 'https://p.example/', groupId: 'dev' });
  s.switchGroup(UNGROUPED);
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
  s.moveBookmark('pin', UNGROUPED);
  assert.equal(s.selectedId(), 'd');
});

test('組を解くと、その組の固定はグループなしの固定になる', () => {
  const s = withBookmarks();
  s.removeGroup('dev');
  assert.deepEqual(s.visibleBookmarks(), { shared: [s.bookmarks.get('shared')], pinned: [s.bookmarks.get('pin')] });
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
  s.restoreTab('x', UNGROUPED, 1);
  assert.equal(s.currentGroupId, UNGROUPED);
  assert.deepEqual(s.visibleTabs().map((t) => t.id), ['a', 'x', 'b']);
  assert.equal(s.selectedId(), 'x');
  s.restoreTab('y', 'gone', 9);
  assert.deepEqual(s.visibleTabs().map((t) => t.id), ['a', 'x', 'b', 'y']);
});
