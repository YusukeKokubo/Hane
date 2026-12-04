import { test } from 'node:test';
import assert from 'node:assert/strict';
import { faviconSrc, parseFaviconSrc } from '../src/shared/favicon.ts';

test('http と https のアイコンは取り次ぎのアドレスにし、元へ戻せる', () => {
  const url = 'https://example.com/a/favicon.ico?v=1&x=あ#f';
  const src = faviconSrc('profile-1', url)!;
  assert.match(src, /^hane-favicon:profile-1\//);
  assert.deepEqual(parseFaviconSrc(src), { profileId: 'profile-1', url });
});

test('data: はそのまま、ほかは出さない', () => {
  assert.equal(faviconSrc('p', 'data:image/png;base64,AA'), 'data:image/png;base64,AA');
  assert.equal(faviconSrc('p', 'file:///etc/passwd'), undefined);
  assert.equal(faviconSrc('p', undefined), undefined);
});

test('http と https のほかへは取り次がない', () => {
  assert.equal(parseFaviconSrc(`hane-favicon:p/${encodeURIComponent('file:///etc/passwd')}`), undefined);
  assert.equal(parseFaviconSrc('hane-favicon:p/%E0%A4%A'), undefined);
  assert.equal(parseFaviconSrc('https://example.com/'), undefined);
});
