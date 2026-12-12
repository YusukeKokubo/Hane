// 閲覧履歴。来た道・訪れた時刻・見ていた時間を URL ごとに持ち、アドレスバーの候補選びに使う。
// Electron に依らない純粋なクラスで、時刻は呼ぶ側から渡す（ミリ秒）。
import { isSearch } from './address.ts';

/** 訪問がどこから来たか。訪れた回数を道ごとに分けて数える。 */
export type VisitSource = 'typed' | 'bookmark' | 'external' | 'link' | 'other';

export interface HistoryEntry {
  url: string;
  title: string;
  visitCount: number;
  /** アドレスバーに打って（または補われたまま確定して）訪れた回数。 */
  typedCount: number;
  bookmarkCount: number;
  externalCount: number;
  linkCount: number;
  /** ミリ秒。 */
  lastVisit: number;
  /** 最近訪れた時刻。古いものが先。続けて訪れたもの（visitSpacing 以内）は一度と数える。 */
  visitTimes: number[];
  /** 窓が前に出ていて、このページが選ばれていた時間の合計（秒）。 */
  viewedSeconds: number;
}

/** アドレスバーに出す候補。completion は「打った続きとして補える」もの。text は補った形。 */
export interface Suggestion {
  url: string;
  title: string;
  text: string;
  completion: boolean;
}

/** これを超えたら、最後に訪れたのが古いものから捨てる。 */
export const historyLimit = 5000;
export const visitTimesKept = 20;
/** これより間を置かずに訪れ直したもの（読み込み直しや戻る・進む）は、時刻を増やさない。 */
export const visitSpacing = 30 * 60 * 1000;
/** 見ていた時間の一続きをこれより長くは数えない。窓を前に出したまま席を離れたときに膨らませないため。 */
export const longestViewing = 60 * 60;

const dayMs = 86_400_000;

interface EntryIndex {
  isRoot: boolean;
  isSearch: boolean;
  urlForms: { raw: string; lower: string }[];
  title: string;
  haystack: string;
}

export class HistoryStore {
  readonly entries = new Map<string, HistoryEntry>();
  /** 補完のたびに URL の解析と小文字化を数千件やり直さないための控え。 */
  private readonly indexCache = new WeakMap<HistoryEntry, EntryIndex>();
  /** 今見ているページと、見始めた時刻。 */
  private viewing: { url: string; since: number } | undefined;

  /** onDirty は、書き出しを予約すべき変化（訪問）のときだけ呼ぶ。題名や見ていた時間では呼ばない。 */
  private readonly onDirty: (() => void) | undefined;

  constructor(entries: Iterable<HistoryEntry> = [], onDirty?: () => void) {
    this.onDirty = onDirty;
    for (const entry of entries) this.entries.set(entry.url, entry);
  }

  recordVisit(rawURL: string, source: VisitSource, now = Date.now()): void {
    const url = recordableURL(rawURL);
    if (!url) return;
    const entry = this.entries.get(url) ?? emptyEntry(url, now);
    entry.visitCount += 1;
    if (source === 'typed') entry.typedCount += 1;
    else if (source === 'bookmark') entry.bookmarkCount += 1;
    else if (source === 'external') entry.externalCount += 1;
    else if (source === 'link') entry.linkCount += 1;
    const last = entry.visitTimes[entry.visitTimes.length - 1];
    if (last === undefined || now - last >= visitSpacing) {
      entry.visitTimes.push(now);
      if (entry.visitTimes.length > visitTimesKept) entry.visitTimes.splice(0, entry.visitTimes.length - visitTimesKept);
    }
    entry.lastVisit = now;
    this.entries.set(url, entry);
    if (this.entries.size > historyLimit) this.prune();
    this.onDirty?.();
  }

  /** 題名だけの変化では書き出しを予約しない。未読の数などで題名を書き換え続けるページがあるため。 */
  setTitle(rawURL: string, title: string): void {
    const entry = this.entries.get(normalize(rawURL) ?? rawURL);
    if (entry && title && entry.title !== title) entry.title = title;
  }

  /** 今見ているページが変わった。前のページに見ていた時間を足す。何も見ていなければ undefined。書き出しは予約しない。 */
  view(rawURL: string | undefined, now = Date.now()): void {
    const url = rawURL === undefined ? undefined : (normalize(rawURL) ?? rawURL);
    if (this.viewing && this.viewing.url === url) return;
    this.closeViewing(now);
    this.viewing = url === undefined ? undefined : { url, since: now };
  }

  /** 書き出す前に呼ぶ。見ている途中の時間をここまでで締め、続きをここから数え直す。 */
  flushViewing(now = Date.now()): void {
    const url = this.viewing?.url;
    if (url === undefined) return;
    this.closeViewing(now);
    this.viewing = { url, since: now };
  }

  toFile(): { version: 1; entries: HistoryEntry[] } {
    return { version: 1, entries: [...this.entries.values()].sort((a, b) => b.lastVisit - a.lastVisit) };
  }

  recent(count: number): HistoryEntry[] {
    return [...this.entries.values()].sort((a, b) => b.lastVisit - a.lastVisit).slice(0, count);
  }

  /**
   * 打ちかけの文字列に合う候補を、重い順に limit 件まで返す。
   * 先に、打った続きとして補えるもの（打って訪れたページと、サイトの入口だけ。リンクで一度通っただけの
   * 深いページまで補うと思わぬ所へ飛ぶため）。次に、語が全部アドレスか題名に含まれるもの。
   * 先頭の補える候補が、Swift 版がアドレスバーに補う一つと同じ。
   */
  suggest(typed: string, now = Date.now(), limit = 6): Suggestion[] {
    const needle = typed.toLowerCase();
    if (!needle.trim()) return [];
    const completions: { s: Suggestion; score: number }[] = [];
    const contains: { s: Suggestion; score: number }[] = [];
    const terms = needle.split(/\s+/).filter(Boolean);
    for (const entry of this.entries.values()) {
      const idx = this.indexOf(entry);
      const form =
        entry.typedCount > 0 || idx.isRoot
          ? idx.urlForms.find((f) => f.lower.length > needle.length && f.lower.startsWith(needle))?.raw
          : undefined;
      if (form !== undefined) {
        completions.push({
          s: { url: entry.url, title: entry.title, text: typed + form.slice(typed.length), completion: true },
          score: scoreOf(entry, now),
        });
        continue;
      }
      if (idx.isSearch) continue;
      if (terms.every((t) => idx.haystack.includes(t))) {
        contains.push({ s: { url: entry.url, title: entry.title, text: entry.url, completion: false }, score: scoreOf(entry, now) });
      }
    }
    // 同じ重みなら短い形を先にする（補う一つを選ぶ決まりと同じ）。
    completions.sort((a, b) => b.score - a.score || a.s.text.length - b.s.text.length);
    contains.sort((a, b) => b.score - a.score);
    // 送り返しの元と先（nytimes.com と www.nytimes.com）は補った形が同じになるので、重いほうだけ残す。
    const seen = new Set<string>();
    const unique = completions.filter((x) => !seen.has(x.s.text) && seen.add(x.s.text));
    return [...unique, ...contains].slice(0, limit).map((x) => x.s);
  }

  private indexOf(entry: HistoryEntry): EntryIndex {
    let cached = this.indexCache.get(entry);
    if (!cached) {
      let isRoot = false;
      let urlForms: { raw: string; lower: string }[] = [];
      try {
        const parsed = new URL(entry.url);
        isRoot = isSiteRoot(parsed);
        urlForms = formsFromURL(parsed).map((raw) => ({ raw, lower: raw.toLowerCase() }));
      } catch {
        // URL として読めないものは補完の対象外。
      }
      cached = {
        isRoot,
        isSearch: isSearch(entry.url),
        urlForms,
        title: entry.title,
        haystack: `${entry.url} ${entry.title}`.toLowerCase(),
      };
      this.indexCache.set(entry, cached);
    } else if (cached.title !== entry.title) {
      cached.title = entry.title;
      cached.haystack = `${entry.url} ${entry.title}`.toLowerCase();
    }
    return cached;
  }

  private closeViewing(now: number): void {
    const viewing = this.viewing;
    if (!viewing) return;
    this.viewing = undefined;
    const seconds = Math.min(Math.max(0, (now - viewing.since) / 1000), longestViewing);
    const entry = this.entries.get(viewing.url);
    if (seconds > 0 && entry) entry.viewedSeconds += seconds;
  }

  /** 上限を少し下回るまで、最後に訪れたのが古いものから捨てる。1件ごとに並べ替えないよう余裕を持って減らす。 */
  private prune(): void {
    const keep = [...this.entries.values()].sort((a, b) => b.lastVisit - a.lastVisit).slice(0, Math.floor((historyLimit * 9) / 10));
    this.entries.clear();
    for (const entry of keep) this.entries.set(entry.url, entry);
  }
}

/** 打って訪れた回数を重く見て、しばらく訪れていないものは軽くする。 */
export function scoreOf(entry: HistoryEntry, now: number): number {
  const days = Math.max(0, (now - entry.lastVisit) / dayMs);
  return (entry.typedCount * 5 + entry.visitCount) / (1 + days / 30);
}

function emptyEntry(url: string, now: number): HistoryEntry {
  return {
    url, title: '', visitCount: 0, typedCount: 0, bookmarkCount: 0, externalCount: 0, linkCount: 0,
    lastVisit: now, visitTimes: [], viewedSeconds: 0,
  };
}

function normalize(url: string): string | undefined {
  try {
    return new URL(url).href;
  } catch {
    return undefined;
  }
}

/** 補う意味のないアドレス（about: など）は記録しない。 */
function recordableURL(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol === 'file:') return url.href;
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.host ? url.href : undefined;
}

function isSiteRoot(url: URL): boolean {
  return (url.pathname === '' || url.pathname === '/') && !url.search && !url.hash;
}

/**
 * 打ちかけの文字列と突き合わせる書き方。https:// や www. を省いて打つことが多いので省いた形も並べ、
 * サイトの入口は末尾の「/」も省く。短い形から試し、打ったものに近い形で補う。
 */
export function forms(rawURL: string): string[] {
  return formsFromURL(new URL(rawURL));
}

function formsFromURL(url: URL): string[] {
  let full = url.href;
  if (isSiteRoot(url) && full.endsWith('/')) full = full.slice(0, -1);
  const result = [full];
  const prefix = `${url.protocol}//`;
  if (full.toLowerCase().startsWith(prefix)) {
    const bare = full.slice(prefix.length);
    result.push(bare);
    if (bare.toLowerCase().startsWith('www.')) result.push(bare.slice(4));
  }
  return result.reverse();
}
