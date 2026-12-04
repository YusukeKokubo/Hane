import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SettingsFile, defaultSettings, parseSettings } from '../src/main/keynav/settings.ts';
import { matchSite, siteFrom } from '../src/main/keynav/sites.ts';

test('サイトの一致はホストそのものとサブドメイン', () => {
  const sites = ['example.com'];
  assert.equal(matchSite('example.com', sites), 'example.com');
  assert.equal(matchSite('WWW.Example.com', sites), 'example.com');
  assert.equal(matchSite('notexample.com', sites), undefined);
  assert.equal(matchSite('', sites), undefined);
});

test('入力からホスト名を取り出す', () => {
  assert.equal(siteFrom('https://Mail.Google.com/mail/u/0'), 'mail.google.com');
  assert.equal(siteFrom('  *.example.com/path '), 'example.com');
  assert.equal(siteFrom('.example.com'), 'example.com');
  assert.equal(siteFrom('a b'), undefined);
  assert.equal(siteFrom('host:8080'), undefined);
  assert.equal(siteFrom(''), undefined);
});

test('設定の読み込みは壊れた値を既定で埋める', () => {
  assert.deepEqual(parseSettings(undefined), defaultSettings());
  assert.deepEqual(parseSettings({ keyNavigation: { disabledSites: 3 } }), defaultSettings());
  assert.deepEqual(parseSettings({ keyNavigation: { disabledSites: ['A.com', 'a.com', 5, 'x y'] } }), {
    keyNavigation: { enabled: true, disabledSites: ['a.com'] },
  });
  assert.deepEqual(parseSettings({ keyNavigation: { enabled: false } }).keyNavigation, { ...defaultSettings().keyNavigation, enabled: false });
});

test('設定は書いて読み直せて、変わらない操作は書かない', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hane-settings-'));
  const file = path.join(dir, 'settings.json');
  const settings = new SettingsFile(file);
  assert.equal(settings.setKeyNavigationSite('mail.google.com', true), false);
  assert.equal(fs.existsSync(file), false);
  assert.equal(settings.setKeyNavigationSite('example.com', true), true);
  assert.deepEqual(new SettingsFile(file).keyNavigation.disabledSites, ['mail.google.com', 'calendar.google.com', 'example.com']);
  assert.equal(settings.setKeyNavigationSite('example.com', false), true);
  assert.deepEqual(new SettingsFile(file).keyNavigation.disabledSites, ['mail.google.com', 'calendar.google.com']);
  assert.equal(settings.setKeyNavigationEnabled(true), false);
  assert.equal(settings.setKeyNavigationEnabled(false), true);
  assert.equal(new SettingsFile(file).keyNavigation.enabled, false);
});
