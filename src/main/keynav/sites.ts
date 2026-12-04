// 使わないサイトの一覧の扱い。Electron に依らない純粋な部分。

/** ホスト名で、そのサブドメインも含む。`host` が空なのは file:// のページなどで、一覧には当たらない。 */
export function matchSite(host: string, sites: readonly string[]): string | undefined {
  const lower = host.toLowerCase();
  if (!lower) return undefined;
  return sites.find((site) => lower === site || lower.endsWith(`.${site}`));
}

/** 打ったものや貼ったものから、一覧に入れるホスト名を取り出す。URL でもホスト名だけでもよい。 */
export function siteFrom(input: string): string | undefined {
  let text = input.trim().toLowerCase();
  if (text.includes('://')) {
    try {
      text = new URL(text).hostname;
    } catch {
      return undefined;
    }
  } else {
    const slash = text.indexOf('/');
    if (slash >= 0) text = text.slice(0, slash);
  }
  text = text.replace(/^\*\./, '').replace(/^\./, '');
  if (!text || /[\s:]/.test(text)) return undefined;
  return text;
}
