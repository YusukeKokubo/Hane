import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LoginFieldList } from '../src/shared/loginFields.ts';
import { PasswordFill, type FieldChoice, type FillTarget } from '../src/main/password/fill.ts';
import { loadLoginFields } from '../src/main/password/places.ts';
import { candidates, cleanOpError, parseAccounts, parseCredentials, parseItemList, type Credentials, type LoginItem } from '../src/main/password/logins.ts';
import { fillScript, pageHost, stopPickingScript, type PickedField } from '../src/main/password/script.ts';
import type { LoginSource } from '../src/main/password/source.ts';

const account = { id: 'acc', name: 'my.1password.com' };
const item = (id: string, title: string, hosts: string[]): LoginItem => ({ id, title, username: '', hosts, account: account.id, accountName: account.name });

test('一覧の読み方: スキームなしの URL と www. を正規化する', () => {
  const json = JSON.stringify([
    { id: 'a', title: 'GitHub', additional_information: 'me', urls: [{ href: 'github.com' }, { href: 'https://WWW.Example.com/login' }] },
    { id: 'b', urls: [] },
    { title: 'idなし' },
  ]);
  const items = parseItemList(json, account);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0]!.hosts, ['github.com', 'example.com']);
  assert.equal(items[0]!.username, 'me');
  assert.equal(items[1]!.title, '');
  assert.deepEqual(parseAccounts(JSON.stringify([{ account_uuid: 'u', url: 'x.1password.com' }, {}])), [{ id: 'u', name: 'x.1password.com' }]);
});

test('ホストの合わせ方: そのまま合うものが先、親ドメインも合う、逆向きと一段だけは合わない', () => {
  const items = [
    item('1', 'Google', ['google.com']),
    item('2', 'Accounts', ['accounts.google.com']),
    item('3', 'Com', ['com']),
    item('4', 'Other', ['example.com']),
    item('5', 'Sub', ['mail.google.com']),
  ];
  assert.deepEqual(candidates(items, 'accounts.google.com').map((i) => i.id), ['2', '1']);
  assert.deepEqual(candidates(items, 'www.google.com').map((i) => i.id), ['1']);
  assert.deepEqual(candidates(items, 'evilgoogle.com'), []);
});

test('中身の読み方: 目的ごとの名前、OTP は totp、メモと空と重複は除く', () => {
  const credentials = parseCredentials(
    JSON.stringify({
      fields: [
        { id: 'u', purpose: 'USERNAME', value: 'me' },
        { id: 'p', purpose: 'PASSWORD', value: 'secret' },
        { id: 'p2', purpose: 'PASSWORD', value: 'other' },
        { id: 'n', purpose: 'NOTES', value: 'memo' },
        { id: 'o', type: 'OTP', value: 'otpauth://...', totp: '123456' },
        { id: 'x', label: '会員番号', type: 'STRING', value: '42' },
        { id: 'e', label: '空', value: '' },
      ],
    }),
  );
  assert.deepEqual(
    credentials.fields.map((f) => [f.key, f.value]),
    [['username', 'me'], ['password', 'secret'], ['one-time-code', '123456'], ['label:会員番号', '42']],
  );
});

test('op のエラーの頭を外す', () => {
  assert.equal(cleanOpError('[ERROR] 2026/11/13 10:00:00 account is not signed in\n'), 'account is not signed in');
});

test('入れるスクリプトは値を JSON で埋め込み、ホストが違えば何もしない作り', () => {
  const code = fillScript({ host: 'a.test:8080', username: 'u"', password: 'p', oneTimeCode: '' });
  assert.ok(code.includes('"u\\""'));
  assert.ok(code.includes('location.host !== v.host'));
  assert.equal(pageHost('http://a.test:8080/x'), 'a.test:8080');
  assert.equal(pageHost('about:blank'), undefined);
});

const creds: Credentials = { fields: [{ key: 'username', label: 'ユーザー名', value: 'me' }, { key: 'password', label: 'パスワード', value: 'pw' }] };

interface Teaching {
  /** 欄を選ばせるたびに先頭から渡す。尽きたら Esc で終えたのと同じ null。promise なら、それが決まるまで待つ。 */
  picks?: (PickedField | null | Promise<PickedField | null>)[];
  /** メニューを出すたびに先頭から選ぶ。 */
  choices?: (FieldChoice | undefined)[];
}

function setup(items: LoginItem[], filled: string[] = ['username', 'password'], credentials = creds, teaching: Teaching = {}) {
  const states: string[] = [];
  const source: LoginSource = { logins: async () => items, credentials: async () => credentials };
  const scripts: string[] = [];
  const menus: { fields: string[]; current: string | undefined }[] = [];
  const list = new LoginFieldList();
  let saved = 0;
  let url = 'https://example.com/login';
  const target: FillTarget = {
    url: () => url,
    run: async (code) => {
      if (code.includes('haneStopPicking = stop')) return (await teaching.picks?.shift()) ?? null;
      scripts.push(code);
      return code === stopPickingScript ? undefined : filled;
    },
    chooseField: async (fields, current) => {
      menus.push({ fields: fields.map((f) => f.key), current });
      return teaching.choices?.shift();
    },
  };
  const fill = new PasswordFill(source, { list, save: () => saved++ }, () => states.push(fill.view().kind));
  return { fill, target, states, scripts, menus, list, saves: () => saved, move: (to: string) => (url = to) };
}

test('一件だけ合えば、そのまま入れて idle に戻る', async () => {
  const t = setup([item('1', 'Ex', ['example.com'])]);
  await t.fill.start(t.target);
  assert.deepEqual(t.states, ['working', 'idle']);
  assert.equal(t.scripts.length, 1);
  assert.ok(t.scripts[0]!.includes('"pw"'));
});

test('複数なら一覧を出し、選ぶと入れる', async () => {
  const t = setup([item('1', 'B', ['example.com']), item('2', 'A', ['example.com'])]);
  await t.fill.start(t.target);
  const view = t.fill.view();
  assert.equal(view.kind, 'choosing');
  assert.deepEqual(view.kind === 'choosing' && view.items.map((i) => i.id), ['2', '1']);
  assert.equal(t.scripts.length, 0);
  await t.fill.choose('1');
  assert.equal(t.fill.view().kind, 'idle');
  assert.equal(t.scripts.length, 1);
});

test('一覧を閉じたら何も入れない', async () => {
  const t = setup([item('1', 'B', ['example.com']), item('2', 'A', ['example.com'])]);
  await t.fill.start(t.target);
  t.fill.dismiss();
  await t.fill.choose('1');
  assert.equal(t.fill.view().kind, 'idle');
  assert.equal(t.scripts.length, 0);
});

test('合うログインがなければ理由を出す', async () => {
  const t = setup([item('1', 'Other', ['other.test'])]);
  await t.fill.start(t.target);
  const view = t.fill.view();
  assert.equal(view.kind, 'failed');
  assert.ok(view.kind === 'failed' && view.message.includes('example.com'));
});

test('選ぶまでにページが移っていたら入れない', async () => {
  const t = setup([item('1', 'B', ['example.com']), item('2', 'A', ['example.com'])]);
  await t.fill.start(t.target);
  t.move('https://example.com/other');
  await t.fill.choose('1');
  assert.equal(t.fill.view().kind, 'idle');
  assert.equal(t.scripts.length, 0);
});

test('欄が見つからなければ失敗、パスワードが空ならそう伝える', async () => {
  const a = setup([item('1', 'Ex', ['example.com'])], []);
  await a.fill.start(a.target);
  const v = a.fill.view();
  assert.ok(v.kind === 'failed' && v.message.includes('入力欄'));
  const b = setup([item('1', 'Ex', ['example.com'])], [], { fields: [] });
  await b.fill.start(b.target);
  const w = b.fill.view();
  assert.ok(w.kind === 'failed' && w.message.includes('パスワードが登録されていません'));
});

test('ページがなければ入れられない', async () => {
  const t = setup([]);
  await t.fill.start(undefined);
  assert.equal(t.fill.view().kind, 'failed');
});

const picked = (selector: string, password = false): PickedField => ({ selector, x: 10, y: 20, password });

test('教わる: 選んだ欄に合う項目だけを出し、選んだらその場で入れて覚える。Esc で終わる', async () => {
  const t = setup([item('1', 'Ex', ['example.com'])], ['username'], creds, {
    picks: [picked('input[name="user"]'), picked('#pw', true)],
    choices: [{ kind: 'field', field: creds.fields[0]! }, undefined],
  });
  await t.fill.start(t.target, true);
  assert.deepEqual(t.states, ['working', 'teaching', 'idle']);
  assert.deepEqual(t.menus, [
    { fields: ['username'], current: undefined },
    { fields: ['password'], current: undefined },
  ]);
  assert.deepEqual(
    t.list.places.map((p) => [p.site, p.selector, p.field]),
    [['example.com', 'input[name="user"]', 'username']],
  );
  assert.equal(t.saves(), 1);
  assert.equal(t.scripts.length, 1);
  assert.ok(t.scripts[0]!.includes('"me"') && !t.scripts[0]!.includes('"pw"'));
});

test('教わった欄を選び直して「入れない」にすると忘れる', async () => {
  const t = setup([item('1', 'Ex', ['example.com'])], ['username'], creds, {
    picks: [picked('#user')],
    choices: [{ kind: 'unassign' }],
  });
  t.list.set('username', '#user', 'example.com');
  await t.fill.start(t.target, true);
  assert.deepEqual(t.menus, [{ fields: ['username'], current: 'username' }]);
  assert.equal(t.list.places.length, 0);
});

test('パスワード欄に入れられる項目がなければ、メニューを出さずに理由を出す', async () => {
  const t = setup([item('1', 'Ex', ['example.com'])], [], { fields: [creds.fields[0]!] }, { picks: [picked('#pw', true)] });
  await t.fill.start(t.target, true);
  const v = t.fill.view();
  assert.ok(v.kind === 'failed' && v.message.includes('パスワードが登録されていません'));
  assert.equal(t.menus.length, 0);
});

test('教わっている最中にもう一度押すと、選ばせているのを止めて終わる', async () => {
  let release!: (value: null) => void;
  const t = setup([item('1', 'Ex', ['example.com'])], [], creds, { picks: [new Promise((resolve) => (release = resolve))] });
  const teaching = t.fill.start(t.target, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(t.fill.view().kind, 'teaching');
  await t.fill.start(t.target);
  assert.equal(t.fill.view().kind, 'idle');
  assert.ok(t.scripts.includes(stopPickingScript));
  release(null);
  await teaching;
  assert.deepEqual(t.states, ['working', 'teaching', 'idle']);
});

test('教わった場所があれば先にそこへ入れ、入らなければ欄の種類から推す', async () => {
  const a = setup([item('1', 'Ex', ['example.com'])]);
  a.list.set('password', '#pw', 'example.com');
  await a.fill.start(a.target);
  assert.equal(a.scripts.length, 1);
  assert.ok(a.scripts[0]!.includes('"#pw"'));
  assert.equal(a.fill.view().kind, 'idle');

  const b = setup([item('1', 'Ex', ['example.com'])], []);
  b.list.set('password', '#pw', 'example.com');
  await b.fill.start(b.target);
  assert.equal(b.scripts.length, 2);
  assert.ok(b.scripts[1]!.includes('location.host !== v.host'));
});

test('そのサイトで教わった場所を数えて忘れる', () => {
  const t = setup([]);
  t.list.set('username', '#u', 'example.com');
  t.list.set('password', '#p', 'example.com');
  t.list.set('password', '#p', 'other.test');
  assert.equal(t.fill.placeCount('https://www.example.com/a'), 2);
  assert.equal(t.fill.forgetPlaces('https://example.com/b'), 2);
  assert.equal(t.fill.placeCount('https://example.com/'), 0);
  assert.equal(t.list.places.length, 1);
  assert.equal(t.saves(), 1);
});

test('教わった場所の読み込み: なければ Swift 版を引き継ぎ、壊れていれば退避して空で始める', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hane-login-fields-'));
  const swift = path.join(dir, 'swift.json');
  fs.writeFileSync(swift, JSON.stringify([{ site: 'a.test', selector: '#u', field: 'username', added: '2026-01-01T00:00:00Z' }, { bad: 1 }]));
  const file = path.join(dir, 'login-fields.json');
  assert.equal(loadLoginFields(file, swift).places.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 1);
  fs.writeFileSync(file, '{');
  assert.equal(loadLoginFields(file, swift).places.length, 0);
  assert.ok(fs.readdirSync(dir).some((n) => n.startsWith('login-fields.json.broken-')));
});
