import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgePermission, permissionKey, permissionLabel, permissionSite, rememberPermission } from '../src/shared/permissions.ts';

const site = 'https://example.com';

test('漏らすもののない頼みは聞かずに許す', () => {
  assert.equal(judgePermission('fullscreen', site, {}), 'allow');
  assert.equal(judgePermission('clipboard-sanitized-write', undefined, {}), 'allow');
});

test('知らない頼みは断る', () => {
  assert.equal(judgePermission('hid', site, {}), 'deny');
  assert.equal(judgePermission('idle-detection', site, { [site]: { 'idle-detection': 'allow' } }), 'deny');
});

test('聞くものは、答えを覚えていなければ聞き、覚えていればそのとおりにする', () => {
  assert.equal(judgePermission('notifications', site, {}), 'ask');
  assert.equal(judgePermission('notifications', site, { [site]: { notifications: 'allow' } }), 'allow');
  assert.equal(judgePermission('notifications', site, { [site]: { notifications: 'deny' } }), 'deny');
  assert.equal(judgePermission('clipboard-read', site, { [site]: { notifications: 'allow' } }), 'ask');
  assert.equal(judgePermission('notifications', 'https://other.example', { [site]: { notifications: 'allow' } }), 'ask');
  assert.equal(judgePermission('display-capture', site, {}), 'ask');
});

test('覚える先のないページの頼みは、聞くものでも断る', () => {
  assert.equal(permissionSite('file:///tmp/a.html'), undefined);
  assert.equal(permissionSite(''), undefined);
  assert.equal(permissionSite(undefined), undefined);
  assert.equal(judgePermission('notifications', undefined, {}), 'deny');
});

test('サイトは origin で数える', () => {
  assert.equal(permissionSite('https://example.com/a/b?c#d'), site);
  assert.equal(permissionSite('http://127.0.0.1:8765/'), 'http://127.0.0.1:8765');
});

test('ほかのアプリを開く頼みは、開く先の種類ごとに覚える', () => {
  const mail = permissionKey('openExternal', 'mailto:a@example.com');
  assert.equal(mail, 'openExternal:mailto');
  assert.equal(permissionKey('openExternal', 'ZoomMtg://x'), 'openExternal:zoommtg');
  assert.equal(permissionKey('notifications', 'mailto:a@example.com'), 'notifications');
  const saved = rememberPermission({}, site, mail, 'allow');
  assert.equal(judgePermission(mail, site, saved), 'allow');
  assert.equal(judgePermission('openExternal:zoommtg', site, saved), 'ask');
  assert.equal(permissionLabel(mail), 'ほかのアプリを開くこと（mailto）');
});

test('聞かないものには言い方がない', () => {
  assert.equal(permissionLabel('fullscreen'), undefined);
  assert.equal(permissionLabel('hid'), undefined);
  assert.equal(permissionLabel('notifications'), '通知を出すこと');
});

test('覚える・忘れるは元の控えを変えず、空になったサイトは残さない', () => {
  const one = rememberPermission({}, site, 'notifications', 'allow');
  const two = rememberPermission(one, site, 'media', 'deny');
  assert.deepEqual(one, { [site]: { notifications: 'allow' } });
  assert.deepEqual(two, { [site]: { notifications: 'allow', media: 'deny' } });
  assert.deepEqual(rememberPermission(two, site, 'media'), one);
  assert.deepEqual(rememberPermission(one, site, 'notifications'), {});
});
