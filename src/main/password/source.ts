// ログインの出どころ。普段は 1Password の CLI（op）を押したときだけ起こして尋ね、テストでは差し替える。
// 解錠は 1Password 本体の「CLI と連携」に任せる（初めてと、しばらく使わなかった後に Touch ID を求められる）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { cleanOpError, parseAccounts, parseCredentials, parseItemList, type Credentials, type LoginItem } from './logins.ts';

export interface LoginSource {
  /** 中身（パスワード）を含まない一覧。 */
  logins(): Promise<LoginItem[]>;
  credentials(item: LoginItem): Promise<Credentials>;
}

const missing = '1Password CLI（op）が見つかりません。brew install 1password-cli でインストールし、1Password の設定の「開発者」で CLI との連携をオンにしてください。';
const notConnected = '1Password に接続できません。1Password の設定の「開発者」で「1Password CLI と連携」をオンにしてください。';

/** op の置き場。アプリは Finder や Raycast から起きると PATH に Homebrew が入らないので、決め打ちで探す。 */
const candidatePaths = ['/opt/homebrew/bin/op', '/usr/local/bin/op'];

/** 作り物の op で確かめるため、HANE_OP で置き場を差し替えられる。 */
function opPath(): string | undefined {
  const override = process.env.HANE_OP;
  if (override) return override;
  return candidatePaths.find((p) => fs.existsSync(p));
}

export function createOnePasswordCLI(): LoginSource {
  return {
    /** 1Password にアカウントがいくつもあると、op はどれか決めないと答えないので、全部に尋ねて合わせる。 */
    async logins() {
      const accounts = parseAccounts(await run(['account', 'list', '--format', 'json']));
      if (accounts.length === 0) throw new Error(notConnected);
      const results = await Promise.allSettled(
        accounts.map(async (account) =>
          parseItemList(await run(['item', 'list', '--categories', 'Login', '--format', 'json', '--account', account.id]), account),
        ),
      );
      // 鍵がかかっているなどで答えないアカウントがあっても、ほかのものが答えればそれで出す。
      const items = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
      const first = results[0];
      if (items.length === 0 && first?.status === 'rejected') throw first.reason;
      return items;
    },
    async credentials(item) {
      const args = ['item', 'get', item.id, '--reveal', '--format', 'json'];
      if (item.account) args.push('--account', item.account);
      return parseCredentials(await run(args));
    },
  };
}

function run(args: string[]): Promise<string> {
  const path = opPath();
  if (!path) return Promise.reject(new Error(missing));
  return new Promise((resolve, reject) => {
    // 一覧は一つのアカウントで数百 KB あるので、終わりを待たずに読み続ける。
    const child = spawn(path, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => err.push(c));
    child.on('error', (e) => reject(e.message.includes('ENOENT') ? new Error(missing) : e));
    child.on('close', (code) => {
      if (code === 0) return resolve(Buffer.concat(out).toString('utf8'));
      const message = cleanOpError(Buffer.concat(err).toString('utf8'));
      reject(new Error(message.includes('No accounts configured') ? notConnected : message === '' ? '1Password CLI が失敗しました。' : `1Password CLI: ${message}`));
    });
  });
}
