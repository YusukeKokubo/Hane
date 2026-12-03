import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convertSwift } from '../src/shared/swiftImport.ts';

test('Swift 版のブックマークと組を写す。消えた組の固定はどの組でも並ぶものにする', () => {
  const imported = convertSwift(
    {
      version: 1,
      bookmarks: [
        { id: 'A', title: 'a', url: 'https://a.example/' },
        { id: 'B', title: 'b', url: 'https://b.example/', group: { id: 'G1' } },
        { id: 'C', title: 'c', url: 'https://c.example/', group: { id: 'GONE' } },
      ],
    },
    { groups: [{ id: 'G1', name: 'Dev', showsInBar: false }], currentGroup: 'G1' },
  );
  assert.deepEqual(imported.groups, [{ id: 'g1', name: 'Dev' }]);
  assert.deepEqual(
    imported.bookmarks.map((b) => [b.id, b.groupId]),
    [['a', undefined], ['b', 'g1'], ['c', undefined]],
  );
  assert.equal(imported.currentGroupId, 'g1');
});

test('組のない（既定の）プロファイルでも読める', () => {
  const imported = convertSwift({ bookmarks: [{ id: 'A', title: 'a', url: 'https://a.example/' }] }, undefined);
  assert.equal(imported.groups.length, 0);
  assert.equal(imported.bookmarks.length, 1);
});
