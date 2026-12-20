import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffImages, type Bitmap } from '../src/shared/imageDiff.ts';

function solid(width: number, height: number, value: number): Bitmap {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([value, value, value, 255], i);
  return { data, width, height };
}

test('画像の比較: 同じなら違いはなく、小さな色の差は数えない', () => {
  const a = solid(4, 3, 100);
  const b = solid(4, 3, 120);
  const result = diffImages(a, b);
  assert.equal(result.differing, 0);
  assert.equal(result.total, 12);
  assert.equal(result.box, undefined);
});

test('画像の比較: 違う画素を数えて箱で囲み、赤く塗る', () => {
  const a = solid(4, 3, 255);
  const b = solid(4, 3, 255);
  for (const [x, y] of [[1, 0], [2, 2]]) b.data.set([0, 0, 0, 255], (y! * 4 + x!) * 4);
  const result = diffImages(a, b);
  assert.equal(result.differing, 2);
  assert.deepEqual(result.box, { x: 1, y: 0, width: 2, height: 3 });
  assert.deepEqual([...result.image.data.slice(4, 8)], [0, 0, 255, 255]);
  assert.deepEqual([...result.image.data.slice(0, 4)], [255, 255, 255, 255]);
});

test('画像の比較: 大きさが違えば、重ならない所を違いとして数える', () => {
  assert.equal(diffImages(solid(2, 2, 0), solid(3, 2, 0)).differing, 2);
  const smaller = diffImages(solid(3, 2, 0), solid(2, 2, 0));
  assert.equal(smaller.differing, 2);
  assert.equal(smaller.total, 6);
});
