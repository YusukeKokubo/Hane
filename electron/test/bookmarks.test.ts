import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BookmarkStore } from '../src/shared/bookmarks.ts';

const b = (id: string, groupId?: string) => ({ id, title: id, url: `https://${id}.example/`, ...(groupId ? { groupId } : {}) });
const ids = (s: BookmarkStore, g?: string) => s.in(g).map((x) => x.id);

test('置き場ごとに末尾か、指した前に足す', () => {
  const s = new BookmarkStore();
  s.add(b('a'));
  s.add(b('x', 'dev'));
  s.add(b('c'));
  s.add(b('b'), 'c');
  assert.deepEqual(ids(s), ['a', 'b', 'c']);
  assert.deepEqual(ids(s, 'dev'), ['x']);
});

test('組の固定とどの組でも並ぶものの間で動かす', () => {
  const s = new BookmarkStore([b('a'), b('b'), b('x', 'dev')]);
  s.move('a', 'dev', 'x');
  assert.deepEqual(ids(s, 'dev'), ['a', 'x']);
  s.move('x', undefined);
  assert.deepEqual(ids(s), ['b', 'x']);
  assert.equal(s.get('x')!.groupId, undefined);
});

test('消えた組の固定は、どの組でも並ぶものに戻す', () => {
  const s = new BookmarkStore([b('a'), b('x', 'dev'), b('y', 'ops')]);
  s.ungroup(new Set(['dev']));
  assert.deepEqual(ids(s), ['a', 'x']);
  assert.deepEqual(ids(s, 'ops'), ['y']);
});
