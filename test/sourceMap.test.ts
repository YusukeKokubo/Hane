import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { annotatePlaces, originalPlace, parseSourceMap, sourceMappingUrl } from '../src/main/control/sourceMap.ts';

const fixture = path.join(import.meta.dirname, '..', 'e2e', 'fixtures', 'mapped');

test('sourceMap: esbuild が書いたマップで、圧縮したスクリプトの位置から元の位置を引く', () => {
  const map = parseSourceMap(JSON.parse(fs.readFileSync(path.join(fixture, 'app.js.map'), 'utf8')))!;
  const script = fs.readFileSync(path.join(fixture, 'app.js'), 'utf8');
  assert.equal(sourceMappingUrl(script), 'app.js.map');
  // throw new Error(...) は元の 4 行目。
  const column = script.indexOf('throw') + 1;
  assert.deepEqual(originalPlace(map, 1, column), { source: 'src/app.ts', line: 4, column: 3 });
  assert.equal(originalPlace(map, 9, 1), undefined);
});

test('sourceMap: sourceRoot と webpack:// を外し、引けた場所だけに書き添える', () => {
  // AAAA = [0,0,0,0]、IAAI = 列 +4・元の列 +4。;AACA は 2 行目の頭が元の 2 行目（元の列は前の 4 から差分 0）。
  const map = parseSourceMap({ version: 3, sourceRoot: 'webpack://app/', sources: ['./src/a.ts'], mappings: 'AAAA,IAAI;AACA' })!;
  assert.deepEqual(map.sources, ['src/a.ts']);
  assert.deepEqual(originalPlace(map, 1, 6), { source: 'src/a.ts', line: 1, column: 5 });
  assert.deepEqual(originalPlace(map, 2, 1), { source: 'src/a.ts', line: 2, column: 5 });
  const text = 'at f (http://a/app.js:1:6)\nat g (http://a/other.js:1:1)\n(http://a/app.js:3)';
  assert.equal(annotatePlaces(text, new Map([['http://a/app.js', map]])), 'at f (http://a/app.js:1:6 → src/a.ts:1:5)\nat g (http://a/other.js:1:1)\n(http://a/app.js:3)');
  assert.equal(parseSourceMap({ version: 3, sections: [] }), undefined);
});
