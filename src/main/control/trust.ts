// HTTP 認証（Basic など）に答えるユーザー名とパスワード、証明書の誤りを見逃すホストを、hanectl から決める。
// どちらも覚えるのはプロセスが動いている間だけで、ファイルには書かない。決めていなければ Electron の既定どおり
// （認証は取り消し、証明書の誤りは読み込みの失敗）になる。
import { app, session, webContents } from 'electron';
import { ControlError } from './args.ts';

interface Credential {
  host: string;
  port?: number;
  username: string;
  password: string;
}

interface Seen {
  date: Date;
  text: string;
}

const credentials: Credential[] = [];
/** 証明書の誤りを見逃すホスト。'*' はすべて。 */
const ignoredCertHosts = new Set<string>();
const authSeen: Seen[] = [];
const certSeen: Seen[] = [];
const keep = 10;

function remember(list: Seen[], text: string): void {
  list.push({ date: new Date(), text });
  if (list.length > keep) list.shift();
}

/** `https://host:port/…`、`host:port`、`host` を、ホストと番号に分ける。 */
export function parseSite(spec: string): { host: string; port?: number } {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(spec) ? spec : `http://${spec}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ControlError(`サイトは host、host:port、URL のどれかで指すこと: ${spec}`);
  }
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  // URL は既定の番号（http の 80 など）を落とすので、書いてあったときだけ番号で絞る。
  const explicit = /^[a-z][a-z0-9+.-]*:\/\/[^/]*:(\d+)/i.exec(withScheme)?.[1];
  return { host, port: explicit === undefined ? undefined : Number(explicit) };
}

function siteText(c: { host: string; port?: number }): string {
  return c.port === undefined ? c.host : `${c.host}:${c.port}`;
}

/** 起動時に一度だけ。決めていないときは何もしない（既定どおり）。 */
export function watchTrust(allowCertIgnore: boolean): void {
  app.on('login', (event, _wc, details, authInfo, callback) => {
    const where = `${authInfo.isProxy ? 'プロキシ ' : ''}${authInfo.host}:${authInfo.port}（${authInfo.scheme}${authInfo.realm ? ` realm="${authInfo.realm}"` : ''}）`;
    // 番号まで書いたものを、ホストだけのものより先に使う。
    const found =
      credentials.find((c) => c.host === authInfo.host && c.port === authInfo.port) ??
      credentials.find((c) => c.host === authInfo.host && c.port === undefined);
    if (!found) {
      remember(authSeen, `${where} に求められたが、答えを決めていないので取り消した  ${details.url}`);
      return;
    }
    event.preventDefault();
    // 一度答えて断られたら、もう一度同じものを送ると終わらないので取り消す。
    if (!details.firstAuthAttempt) {
      remember(authSeen, `${where} に ${found.username} で答えたが断られた  ${details.url}`);
      callback();
      return;
    }
    remember(authSeen, `${where} に ${found.username} で答えた  ${details.url}`);
    callback(found.username, found.password);
  });
  if (!allowCertIgnore) return;
  app.on('certificate-error', (event, _wc, url, error, _certificate, callback) => {
    const host = new URL(url).hostname;
    const ignore = ignoredCertHosts.has('*') || ignoredCertHosts.has(host);
    remember(certSeen, `${error}${ignore ? '（見逃した）' : ''}  ${url}`);
    if (!ignore) return;
    event.preventDefault();
    callback(true);
  });
}

/** 前に覚えた答えが使われ続けないよう、すべてのセッションの認証の控えを消す。 */
async function clearAuthCaches(): Promise<void> {
  const sessions = new Set([session.defaultSession, ...webContents.getAllWebContents().map((wc) => wc.session)]);
  await Promise.all([...sessions].map((s) => s.clearAuthCache()));
}

function seenText(list: Seen[]): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return list.map((s) => `  ${two(s.date.getHours())}:${two(s.date.getMinutes())}:${two(s.date.getSeconds())} ${s.text}`).join('\n');
}

export async function credentialsCommand(args: string[]): Promise<string> {
  if (args[0] === '--clear') {
    if (args.length > 1) throw new ControlError(`credentials --clear に余分な引数がある: ${args.slice(1).join(' ')}`);
    credentials.length = 0;
    await clearAuthCaches();
  } else if (args.length > 0) {
    if (args.length !== 3) throw new ControlError('使い方: credentials <サイト> <ユーザー名> <パスワード>（サイトは host、host:port、URL）。パスワードは --stdin でも渡せる');
    const site = parseSite(args[0]!);
    const existing = credentials.findIndex((c) => c.host === site.host && c.port === site.port);
    if (existing >= 0) credentials.splice(existing, 1);
    credentials.push({ ...site, username: args[1]!, password: args[2]! });
    await clearAuthCaches();
  }
  const lines = [
    credentials.length === 0
      ? '（答えを決めていない。認証を求められたら取り消す）'
      : credentials.map((c) => `${siteText(c)}  ${c.username}  ${'*'.repeat(Math.min(c.password.length, 8))}`).join('\n'),
  ];
  if (authSeen.length > 0) lines.push('最近の認証の求め:', seenText(authSeen));
  if (args.length > 0) lines.push('（覚えるのは Hane を終えるまで。今のページに効かせるなら reload）');
  return lines.join('\n');
}

export function certErrorsCommand(args: string[], allowed: boolean): string {
  if (!allowed) throw new ControlError('cert-errors は開発用の実体（HANE_INSTANCE が default 以外）だけで使える。');
  const [how, ...hosts] = args;
  if (how === 'ignore') {
    for (const host of hosts.length > 0 ? hosts : ['*']) ignoredCertHosts.add(host === '*' ? host : parseSite(host).host);
  } else if (how === 'check') {
    if (hosts.length > 0) throw new ControlError(`cert-errors check に余分な引数がある: ${hosts.join(' ')}`);
    ignoredCertHosts.clear();
  } else if (how !== undefined) {
    throw new ControlError('使い方: cert-errors [ignore [<ホスト>…] | check]');
  }
  const lines = [
    ignoredCertHosts.size === 0
      ? '証明書の誤りは見逃さない（読み込みは失敗する）'
      : `証明書の誤りを見逃すホスト: ${[...ignoredCertHosts].map((h) => (h === '*' ? 'すべて' : h)).join('、')}`,
  ];
  if (certSeen.length > 0) lines.push('最近の証明書の誤り:', seenText(certSeen));
  if (how === 'check') lines.push('（一度見逃したホストは、Chromium が Hane を終えるまで覚えていて、もう聞いてこない）');
  if (how === 'ignore') lines.push('（読み込みに失敗したページは reload で読み直すこと）');
  return lines.join('\n');
}
