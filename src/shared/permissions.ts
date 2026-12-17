// ページからの権限の頼みにどう答えるかの決まり。Electron は何も決めないと全部を許すので、ここで決める。

export type Decision = 'allow' | 'deny';
/** 持ち主が答えたこと。サイト（origin）ごとに、頼みの鍵から答えへ。 */
export type SavedPermissions = Record<string, Record<string, Decision>>;

/** 聞かずに許すもの。ページの外へ何も漏らさず、持ち主がすぐ気づいて戻せる。 */
const harmless = new Set([
  'fullscreen',
  'pointerLock',
  'keyboardLock',
  'clipboard-sanitized-write',
  'background-sync',
  'sensors',
  'screen-wake-lock',
  'persistent-storage',
  'mediaKeySystem',
]);

/** 持ち主に聞くもの。値は聞くときの言い方。ここにも harmless にもないものは断る。 */
const askable: Record<string, string> = {
  media: 'カメラやマイクを使うこと',
  'display-capture': '画面を共有すること',
  notifications: '通知を出すこと',
  geolocation: '位置情報を使うこと',
  'clipboard-read': 'クリップボードを読むこと',
  midi: 'MIDI 機器を使うこと',
  midiSysex: 'MIDI 機器を使うこと',
  fileSystem: 'ファイルを読み書きすること',
  'window-management': 'ウインドウの配置を管理すること',
  'storage-access': '埋め込み先で cookie を使うこと',
  'top-level-storage-access': '埋め込み先で cookie を使うこと',
  'local-network': 'ローカルネットワーク上の機器に接続すること',
  'local-network-access': 'ローカルネットワーク上の機器に接続すること',
  'loopback-network': 'この Mac で動いているサーバーに接続すること',
  openExternal: 'ほかのアプリを開くこと',
};

/**
 * 答えを覚える鍵。ほかのアプリを開く頼みは、開く先の種類（mailto など）ごとに分ける
 * （一度メールを許したサイトが、どのアプリでも開けるようにはしない）。
 */
export function permissionKey(permission: string, externalURL?: string): string {
  if (permission !== 'openExternal') return permission;
  const scheme = externalURL?.match(/^[a-z][a-z0-9+.-]*(?=:)/i)?.[0].toLowerCase();
  return scheme ? `openExternal:${scheme}` : permission;
}

/** 聞くときの言い方。聞かないものは undefined。 */
export function permissionLabel(key: string): string | undefined {
  const [permission, scheme] = key.split(':');
  const label = askable[permission!];
  return label && scheme ? `${label}（${scheme}）` : label;
}

/**
 * 答えを覚える単位のサイト。http と https だけ。
 * file: や中身のない origin は覚える先がなく、どのページの頼みか持ち主に示せないので、聞くものは断る。
 */
export function permissionSite(url: string | undefined): string | undefined {
  try {
    const parsed = new URL(url ?? '');
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

export function judgePermission(key: string, site: string | undefined, saved: SavedPermissions): Decision | 'ask' {
  const permission = key.split(':')[0]!;
  if (harmless.has(permission)) return 'allow';
  if (!(permission in askable) || !site) return 'deny';
  return saved[site]?.[key] ?? 'ask';
}

/** 答えを覚える（decision を省くと忘れる）。元の控えは変えない。 */
export function rememberPermission(saved: SavedPermissions, site: string, key: string, decision?: Decision): SavedPermissions {
  const { [key]: _old, ...rest } = saved[site] ?? {};
  const forSite = decision ? { ...rest, [key]: decision } : rest;
  const { [site]: _site, ...others } = saved;
  return Object.keys(forSite).length > 0 ? { ...others, [site]: forSite } : others;
}
