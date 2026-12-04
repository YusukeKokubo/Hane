// サイトのアイコンを窓まわりの画面に出すときのアドレス。
// 画面はどのプロファイルにも属さないセッションで動くので、アイコンをそのまま引くと、プロファイルの仕切りも広告ブロックも通らない。
// 画面には本体へ取り次がせるアドレスを渡し、本体がそのプロファイルのセッションで取ってくる。

export const faviconScheme = 'hane-favicon';

/** 画面に渡すアドレス。data: はそのまま、取り次げないものは出さない。 */
export function faviconSrc(profileId: string, url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  if (url.startsWith('data:')) return url;
  if (!/^https?:\/\//i.test(url)) return undefined;
  return `${faviconScheme}:${encodeURIComponent(profileId)}/${encodeURIComponent(url)}`;
}

/** faviconSrc の逆。外へ出てよいのは http と https だけ。 */
export function parseFaviconSrc(src: string): { profileId: string; url: string } | undefined {
  const match = /^hane-favicon:([^/]+)\/(.+)$/.exec(src);
  if (!match) return undefined;
  try {
    const url = decodeURIComponent(match[2]!);
    if (!/^https?:\/\//i.test(url)) return undefined;
    return { profileId: decodeURIComponent(match[1]!), url };
  } catch {
    return undefined;
  }
}
