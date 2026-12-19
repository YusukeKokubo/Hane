import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amazonTld, keepaGraphUrl, keepaPageUrl, keepaProduct } from '../src/shared/keepa.ts';

test('商品ページのアドレスから tld と ASIN を取る', () => {
  assert.deepEqual(keepaProduct('https://www.amazon.co.jp/dp/4087925870'), { tld: 'co.jp', asin: '4087925870' });
  assert.deepEqual(keepaProduct('https://www.amazon.co.jp/%E9%AC%BC%E6%BB%85/dp/B0BDJ8QY2S/ref=sr_1_1?k=x'), {
    tld: 'co.jp',
    asin: 'B0BDJ8QY2S',
  });
  assert.deepEqual(keepaProduct('https://www.amazon.com/gp/product/b07fz8s74r?th=1'), { tld: 'com', asin: 'B07FZ8S74R' });
  assert.deepEqual(keepaProduct('https://amazon.co.uk/gp/aw/d/B07FZ8S74R'), { tld: 'co.uk', asin: 'B07FZ8S74R' });
  assert.deepEqual(keepaProduct('https://smile.amazon.de/dp/B07FZ8S74R#reviews'), { tld: 'de', asin: 'B07FZ8S74R' });
});

test('商品ページでないもの、Keepa が扱わない国、よそのホストでは取らない', () => {
  assert.equal(keepaProduct('https://www.amazon.co.jp/s?k=keepa'), undefined);
  assert.equal(keepaProduct('https://www.amazon.co.jp/dp/123'), undefined);
  assert.equal(keepaProduct('https://www.amazon.sg/dp/B07FZ8S74R'), undefined);
  assert.equal(keepaProduct('https://amazon.example.com/dp/B07FZ8S74R'), undefined);
  assert.equal(keepaProduct('https://notamazon.co.jp/dp/B07FZ8S74R'), undefined);
  assert.equal(keepaProduct('not a url'), undefined);
  assert.equal(amazonTld('www.amazon.com.au'), 'com.au');
  assert.equal(amazonTld('example.com'), undefined);
});

test('グラフの大きさは Keepa が受ける範囲に収める', () => {
  const p = { tld: 'co.jp', asin: '4087925870' };
  const url = new URL(keepaGraphUrl(p, 1400.4, 100));
  assert.equal(url.host, 'graph.keepa.com');
  assert.equal(url.searchParams.get('width'), '1000');
  assert.equal(url.searchParams.get('height'), '150');
  assert.equal(url.searchParams.get('domain'), 'co.jp');
  assert.equal(keepaPageUrl(p), 'https://keepa.com/#!product/5-4087925870');
});
