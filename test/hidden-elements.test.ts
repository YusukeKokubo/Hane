import assert from 'node:assert/strict';
import { test } from 'node:test';
import { engineKey } from '../src/main/adblock/cache.ts';
import { HiddenElementList, hidingCSS, parseHiddenElements, siteFor } from '../src/shared/hidden-elements.ts';

test('siteFor は www を外し、file はクエリと断片を落とす', () => {
  assert.equal(siteFor('https://www.Example.com/a?b#c'), 'example.com');
  assert.equal(siteFor('http://news.example.co.jp/'), 'news.example.co.jp');
  assert.equal(siteFor('file:///tmp/ads.html?x=1#y'), 'file:///tmp/ads.html');
  assert.equal(siteFor('about:blank'), undefined);
  assert.equal(siteFor('not a url'), undefined);
});

test('同じセレクタは二度足さず、added は秒までの ISO 8601', () => {
  const list = new HiddenElementList();
  assert.equal(list.add('.ad', 'a.com', new Date('2026-01-02T03:04:05.678Z')), true);
  assert.equal(list.add('.ad', 'a.com'), false);
  assert.equal(list.add('.ad', 'b.com'), true);
  assert.deepEqual(list.elements[0], { site: 'a.com', selector: '.ad', added: '2026-01-02T03:04:05Z' });
  assert.deepEqual(list.selectors('a.com'), ['.ad']);
  assert.deepEqual(list.sites(), ['a.com', 'b.com']);
  assert.equal(list.removeAll('a.com'), 1);
  assert.deepEqual(list.sites(), ['b.com']);
});

test('Swift 版の形を読み、壊れた行は捨てる', () => {
  const swift = [{ site: 'a.com', selector: '#x > div', added: '2026-01-01T00:00:00Z' }, { site: 1 }, null];
  assert.deepEqual(parseHiddenElements(swift)?.length, 1);
  assert.equal(parseHiddenElements({}), undefined);
});

test('hidingCSS は一つずつ別の規則にし、規則を抜け出すものは当てない', () => {
  assert.equal(hidingCSS(['.a', '#b > i']), '.a { display: none !important; }\n#b > i { display: none !important; }');
  assert.equal(hidingCSS(['.a} body{display:none', '', '.ok']), '.ok { display: none !important; }');
});

test('engineKey は中身と組み方の版で変わる', () => {
  const lists = [{ name: 'a.txt', text: '||ads.example^' }];
  assert.equal(engineKey(lists, 1), engineKey([...lists], 1));
  assert.notEqual(engineKey(lists, 1), engineKey(lists, 2));
  assert.notEqual(engineKey(lists, 1), engineKey([{ name: 'a.txt', text: '||ads.example2^' }], 1));
});
