import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convertSwift } from '../src/shared/swiftImport.ts';

test('Swift 版のブックマークと組を写す。グループなしの固定と消えた組の固定はグループなしの固定にする', () => {
  const imported = convertSwift(
    {
      version: 1,
      bookmarks: [
        { id: 'A', title: 'a', url: 'https://a.example/' },
        { id: 'B', title: 'b', url: 'https://b.example/', group: { id: 'G1' } },
        { id: 'C', title: 'c', url: 'https://c.example/', group: { id: 'GONE' } },
        { id: 'D', title: 'd', url: 'https://d.example/', group: {} },
      ],
    },
    { groups: [{ id: 'G1', name: 'Dev', showsInBar: true }], currentGroup: 'G1' },
  );
  assert.deepEqual(imported.groups, [{ id: 'g1', name: 'Dev', showsInBar: true }]);
  assert.deepEqual(
    imported.bookmarks.map((b) => [b.id, b.groupId]),
    [['a', undefined], ['b', 'g1'], ['c', ''], ['d', '']],
  );
  assert.equal(imported.currentGroupId, 'g1');
});

test('組のない（既定の）プロファイルでも読める', () => {
  const imported = convertSwift({ bookmarks: [{ id: 'A', title: 'a', url: 'https://a.example/' }] }, undefined);
  assert.equal(imported.groups.length, 0);
  assert.equal(imported.bookmarks.length, 1);
  assert.equal(imported.currentGroupId, '');
});
