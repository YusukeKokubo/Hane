import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAddress, isSearch } from '../src/shared/address.ts';

test('スキームつきの URL はそのまま開く', () => {
  assert.equal(resolveAddress('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(resolveAddress('file:///tmp/x.html'), 'file:///tmp/x.html');
});

test('スキームを省いたドメインとローカルを補う', () => {
  assert.equal(resolveAddress('example.com/path'), 'https://example.com/path');
  assert.equal(resolveAddress('localhost:3000'), 'http://localhost:3000/');
  assert.equal(resolveAddress('192.168.0.1'), 'http://192.168.0.1/');
});

test('ドメインに見えないものは検索に回す', () => {
  for (const text of ['3.14', 'hello world', 'swift concurrency', 'foo']) {
    const url = resolveAddress(text)!;
    assert.ok(isSearch(url), `${text} -> ${url}`);
  }
  assert.equal(resolveAddress('  '), null);
});
