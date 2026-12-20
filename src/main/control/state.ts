// state save / load: ログインの状態（そのサイトの cookie と、ページの origin の localStorage）を JSON に書き出し、別の実体に読み込む。
// 普段使いの実体でログインしたサイトを、dev や e2e の実体で確かめるのに使う。
import type { Cookie, WebContents } from 'electron';
import fs from 'node:fs';
import { getDomain } from 'tldts-experimental';
import { ControlError } from './args.ts';
import { instance } from '../instance.ts';

interface SavedState {
  version: 1;
  url: string;
  origin: string;
  /** cookie を集めたドメイン（登録できるドメイン。サブドメインの cookie も含む）。 */
  domain: string;
  cookies: Cookie[];
  localStorage: [string, string][];
}

function pageUrl(wc: WebContents): URL {
  const url = new URL(wc.getURL());
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ControlError(`ログインの状態を持てるページではない: ${wc.getURL()}`);
  return url;
}

export async function saveState(wc: WebContents, file: string): Promise<string> {
  const url = pageUrl(wc);
  // ログインは accounts.example.com のような別のサブドメインの cookie を使うことが多いので、登録できるドメインごと集める。
  const domain = getDomain(url.hostname) ?? url.hostname;
  const cookies = await wc.session.cookies.get({ domain });
  const localStorage = (await wc.mainFrame.executeJavaScript(
    'Array.from({ length: localStorage.length }, (_, i) => [localStorage.key(i), localStorage.getItem(localStorage.key(i))])',
  )) as [string, string][];
  const state: SavedState = { version: 1, url: url.href, origin: url.origin, domain, cookies, localStorage };
  // 鍵になる cookie を含むので、持ち主だけが読めるようにする。
  fs.writeFileSync(file, JSON.stringify(state, null, 1), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return `${file} に書き出した: ${domain} の cookie ${cookies.length} 個、${url.origin} の localStorage ${localStorage.length} 個（ログインの鍵を含むので、使い終えたら消すこと）`;
}

export async function loadState(wc: WebContents, file: string, settle: () => Promise<string>): Promise<string> {
  if (instance === 'default') throw new ControlError('state load は開発用の実体（HANE_INSTANCE が default 以外）だけで使える（普段使いの cookie を書き換えないため）。');
  if (!fs.existsSync(file)) throw new ControlError(`ファイルがない: ${file}`);
  let state: SavedState;
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new ControlError(`JSON として読めない: ${file}`);
  }
  if (state.version !== 1 || !Array.isArray(state.cookies) || !Array.isArray(state.localStorage)) throw new ControlError(`state save で書き出したファイルではない: ${file}`);
  const failed: string[] = [];
  for (const c of state.cookies) {
    try {
      await wc.session.cookies.set(cookieDetails(c));
    } catch (error) {
      failed.push(`${c.name}（${error instanceof Error ? error.message : String(error)}）`);
    }
  }
  // localStorage は origin ごとなので、そのページを開いてから入れる。
  if (pageOrigin(wc) !== state.origin) {
    await wc.loadURL(state.origin).catch(() => {});
    if (pageOrigin(wc) !== state.origin) throw new ControlError(`${state.origin} を開けず、localStorage を入れられなかった（cookie は入れた）。`);
  }
  await wc.mainFrame.executeJavaScript(`for (const [k, v] of ${JSON.stringify(state.localStorage)}) localStorage.setItem(k, v);`);
  await wc.loadURL(state.url).catch(() => {});
  const head = `${file} を読み込んだ: ${state.domain} の cookie ${state.cookies.length - failed.length} 個、${state.origin} の localStorage ${state.localStorage.length} 個。保存したときのページを開いた`;
  return `${head}${failed.length > 0 ? `\n入れられなかった cookie: ${failed.join('、')}` : ''}\n${await settle()}`;
}

function pageOrigin(wc: WebContents): string {
  try {
    return new URL(wc.getURL()).origin;
  } catch {
    return '';
  }
}

/** cookies.get の形から cookies.set の形へ。ドメインを付けると domain cookie になるので、host だけの cookie には付けない。 */
export function cookieDetails(c: Cookie): Electron.CookiesSetDetails {
  const host = (c.domain ?? '').replace(/^\./, '');
  return {
    url: `${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`,
    name: c.name,
    value: c.value,
    domain: c.hostOnly ? undefined : c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    expirationDate: c.session ? undefined : c.expirationDate,
    sameSite: c.sameSite === 'unspecified' ? undefined : c.sameSite,
  };
}
