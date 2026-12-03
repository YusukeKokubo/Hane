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
