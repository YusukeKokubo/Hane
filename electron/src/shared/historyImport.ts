// Swift 版の history.json を、この版の形へ写す。読むだけで、Swift 版のファイルは変えない。
import type { HistoryEntry } from './history.ts';

/** Swift の JSONEncoder は Date を 2001-01-01 からの秒で書く。 */
const referenceDateMs = Date.UTC(2001, 0, 1);
const toMs = (seconds: number) => referenceDateMs + seconds * 1000;

interface SwiftEntry {
  url?: unknown;
  title?: unknown;
  visitCount?: unknown;
  typedCount?: unknown;
  bookmarkCount?: unknown;
  externalCount?: unknown;
  linkCount?: unknown;
  lastVisit?: unknown;
  visitTimes?: unknown;
  viewedSeconds?: unknown;
}

const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

export function convertSwiftHistory(json: unknown): HistoryEntry[] {
  const list = (json as { entries?: SwiftEntry[] } | undefined)?.entries;
  if (!Array.isArray(list)) return [];
  const result: HistoryEntry[] = [];
  for (const e of list) {
    if (typeof e.url !== 'string' || typeof e.lastVisit !== 'number') continue;
    let url: string;
    try {
      url = new URL(e.url).href;
    } catch {
      continue;
    }
    result.push({
      url,
      title: typeof e.title === 'string' ? e.title : '',
      visitCount: num(e.visitCount),
      typedCount: num(e.typedCount),
      bookmarkCount: num(e.bookmarkCount),
      externalCount: num(e.externalCount),
      linkCount: num(e.linkCount),
      lastVisit: toMs(e.lastVisit),
      visitTimes: Array.isArray(e.visitTimes) ? e.visitTimes.filter((t): t is number => typeof t === 'number').map(toMs) : [],
      viewedSeconds: num(e.viewedSeconds),
    });
  }
  return result;
}
