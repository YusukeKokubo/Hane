// まっさらなタブに並べるページ。閲覧履歴から、今の時間にいつも開くもの、よく行くもの、読みかけを選ぶ。
// 新しいタブを出したときに一度だけ数える。
import { isSearch } from './address.ts';
import { scoreOf, type HistoryEntry } from './history.ts';

export type DayKind = 'weekday' | 'holiday';

export interface Habit {
  entry: HistoryEntry;
  dayKind: DayKind;
  /** いつも開く時刻（0時からの分）。 */
  minute: number;
  /** 最近4週間のうち、この時間に開いた日数。 */
  days: number;
}

/** 入れ子の一段。開いたページなら entry を持ち、ページの間をつなぐだけの道筋なら持たない。 */
export interface FrequentNode {
  id: string;
  label: string;
  entry?: HistoryEntry;
  children: FrequentNode[];
  /** この下でいちばん重いページの重み。兄弟の並び順に使う。 */
  score: number;
}

export interface FrequentSite {
  site: string;
  root: FrequentNode;
}

export interface NewTabData {
  habits: Habit[];
  frequent: FrequentSite[];
  unfinished: HistoryEntry[];
}

export const habitWindowMinutes = 45;
export const habitLookbackDays = 28;
export const habitMinimumDays = 3;
/** いつものの重みが半分になる日数。 */
export const habitHalfLifeDays = 7;
export const unfinishedViewLimit = 120;
export const unfinishedLookbackDays = 7;
export const frequentSiteLimit = 4;
export const frequentPagesPerSite = 8;

const dayMs = 86_400_000;

/**
 * offsetSeconds は UTC からの時差。数千件の時刻を Date で分けると重いので、時差を足して割るだけにする
 * （夏時間の切り替わりで1時間ずれることがあるが、「何時ごろ」を見るには足りる）。
 */
export function makeNewTab(
  entries: Iterable<HistoryEntry>,
  now: number,
  offsetSeconds: number,
  isBookmarked: (url: string) => boolean = () => false,
): NewTabData {
  const list = [...entries];
  const clock = new LocalClock(offsetSeconds, now);
  const habits = findHabits(list, clock);
  const shown = new Set(habits.map((h) => h.entry.url));
  return { habits, frequent: findFrequent(list, now, shown), unfinished: findUnfinished(list, now, isBookmarked) };
}

export class LocalClock {
  readonly today: number;
  readonly minute: number;
  private readonly offset: number;

  constructor(offset: number, now: number) {
    this.offset = offset;
    const seconds = Math.floor(now / 1000) + offset;
    this.today = Math.floor(seconds / 86_400);
    this.minute = Math.floor((seconds - this.today * 86_400) / 60);
  }

  split(time: number): { day: number; minute: number } {
    const seconds = Math.floor(time / 1000) + this.offset;
    const day = Math.floor(seconds / 86_400);
    return { day, minute: Math.floor((seconds - day * 86_400) / 60) };
  }

  /** 1970年1月1日は木曜日。祝日は数えない。 */
  dayKind(day: number): DayKind {
    const weekday = (((day + 4) % 7) + 7) % 7; // 0 が日曜
    return weekday === 0 || weekday === 6 ? 'holiday' : 'weekday';
  }

  /** 一日の中の二つの時刻の近さ（分）。日をまたいで近いもの（23:50 と 0:10）も近いと見る。 */
  static distance(a: number, b: number): number {
    const raw = Math.abs(a - b);
    return Math.min(raw, 24 * 60 - raw);
  }
}

/**
 * サイトごとにまとめて数える。チャットやメールのように開くたびにアドレスが変わるサイトがあるため。
 * 開いた日ごとに、新しいほど重く数えて並べる。三週間前に毎日開いていたものより、この数日開いているものを先に出したいため。
 */
function findHabits(entries: HistoryEntry[], clock: LocalClock): Habit[] {
  const kind = clock.dayKind(clock.today);
  const since = clock.today - habitLookbackDays;
  const weightOf = (day: number) => 0.5 ** ((clock.today - day) / habitHalfLifeDays);
  const weighed = (days: Set<number>) => [...days].reduce((sum, d) => sum + weightOf(d), 0);
  const bySite = new Map<string, { days: Set<number>; minutes: number[]; best: HistoryEntry; bestWeight: number }>();
  for (const entry of entries) {
    if (isSearch(entry.url)) continue;
    const days = new Set<number>();
    const minutes: number[] = [];
    for (const time of entry.visitTimes) {
      const { day, minute } = clock.split(time);
      if (day < since || clock.dayKind(day) !== kind || LocalClock.distance(minute, clock.minute) > habitWindowMinutes) continue;
      days.add(day);
      minutes.push(minute);
    }
    if (days.size === 0) continue;
    const site = hostOf(entry.url);
    const weight = weighed(days);
    const current = bySite.get(site);
    if (current) {
      for (const d of days) current.days.add(d);
      current.minutes.push(...minutes);
      if (weight > current.bestWeight) {
        current.best = entry;
        current.bestWeight = weight;
      }
    } else {
      bySite.set(site, { days, minutes, best: entry, bestWeight: weight });
    }
  }
  return [...bySite.values()]
    .filter((s) => s.days.size >= habitMinimumDays)
    .map((s) => ({ habit: { entry: s.best, dayKind: kind, minute: median(s.minutes), days: s.days.size } satisfies Habit, weight: weighed(s.days) }))
    .sort((a, b) => b.weight - a.weight || a.habit.minute - b.habit.minute)
    .slice(0, 8)
    .map((s) => s.habit);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.hostname || u.protocol.slice(0, -1);
  } catch {
    return url;
  }
}

/**
 * アドレスバーで補う候補と同じ重みで、サイトごとにページを選び、URL の道筋で入れ子にする。
 * 同じサイトの別々のページ（Notion の各ページなど）を一つにまとめると、どれを開けばよいか分からなくなるため。
 * いつものに出したページは重ねて出さない。
 */
function findFrequent(entries: HistoryEntry[], now: number, excluding: Set<string>): FrequentSite[] {
  const bySite = new Map<string, { entry: HistoryEntry; score: number }[]>();
  for (const entry of entries) {
    if (isSearch(entry.url) || excluding.has(entry.url)) continue;
    const site = hostOf(entry.url);
    const pages = bySite.get(site) ?? [];
    pages.push({ entry, score: scoreOf(entry, now) });
    bySite.set(site, pages);
  }
  return [...bySite.entries()]
    .map(([site, pages]) => ({ site, pages, total: pages.reduce((sum, p) => sum + p.score, 0) }))
    .sort((a, b) => b.total - a.total)
    .slice(0, frequentSiteLimit)
    .map(({ site, pages }) => {
      const root: FrequentNode = { id: '', label: site, children: [], score: 0 };
      for (const page of [...pages].sort((a, b) => b.score - a.score).slice(0, frequentPagesPerSite)) {
        insert(root, segmentsOf(page.entry.url), page.entry, page.score);
      }
      root.children = root.children.map(tidied).sort((a, b) => b.score - a.score);
      return { site, root };
    });
}

/** 道筋の区切り。クエリは別のページとして最後の区切りに足す。フラグメントは同じページと見る。 */
export function segmentsOf(rawURL: string): string[] {
  const url = new URL(rawURL);
  const segments = url.pathname.split('/').filter(Boolean);
  if (url.search.length > 1) segments.push(`?${url.search.slice(1)}`);
  return segments;
}

function insert(node: FrequentNode, segments: string[], entry: HistoryEntry, score: number): void {
  node.score = Math.max(node.score, score);
  const [first, ...rest] = segments;
  if (first === undefined) {
    node.entry ??= entry;
    return;
  }
  const childId = `${node.id}/${first}`;
  let child = node.children.find((c) => c.id === childId);
  if (!child) {
    child = { id: childId, label: decode(first), children: [], score: 0 };
    node.children.push(child);
  }
  insert(child, rest, entry, score);
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** 開いていない道筋が一つのページにつながるだけなら、間を詰める。重いものから並べる。 */
function tidied(input: FrequentNode): FrequentNode {
  let node = input;
  while (node.entry === undefined && node.children.length === 1) {
    const only = node.children[0]!;
    node = { ...only, label: only.entry === undefined ? `${node.label}/${only.label}` : only.label };
  }
  return { ...node, children: node.children.map(tidied).sort((a, b) => b.score - a.score) };
}

/** リンクから開いて、少しだけ見て離れたページ。何度も開いたページは読みかけと見ない。 */
function findUnfinished(entries: HistoryEntry[], now: number, isBookmarked: (url: string) => boolean): HistoryEntry[] {
  const since = now - unfinishedLookbackDays * dayMs;
  return entries
    .filter(
      (e) =>
        e.linkCount > 0 && e.visitCount <= 2 && e.lastVisit >= since && e.viewedSeconds > 0 && e.viewedSeconds < unfinishedViewLimit &&
        e.title !== '' && !isSearch(e.url) && !isBookmarked(e.url),
    )
    .sort((a, b) => b.lastVisit - a.lastVisit)
    .slice(0, 5);
}
