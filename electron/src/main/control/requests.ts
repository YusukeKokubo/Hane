// フレームごとの通信の記録を、文字か JSON に整える（Swift 版の PageRequests）。純粋な部分。
// 記録そのものは、ページが自分で持っている Resource Timing を命令のときだけ読む。

export interface RequestEntry {
  type: string;
  url: string;
  /** フレームの時刻の起点からのミリ秒。 */
  start: number;
  duration: number;
  transfer: number;
  encoded: number;
  decoded: number;
  protocol: string;
}

export interface MissingResource {
  type: string;
  url: string;
  hint: string;
}

export interface FrameRequests {
  /** main、frame 1、frame 1.h1 など。 */
  name: string;
  /** iframe の名札（iframe#ad など）。主フレームは空。 */
  element: string;
  url: string;
  /** このフレームの時刻の起点（performance.timeOrigin。1970 年からのミリ秒）。 */
  origin: number;
  entries: RequestEntry[];
  missing: MissingResource[];
  bufferFull: boolean;
  error?: string;
}

export interface RequestFilter {
  /** 小文字にした部分一致。 */
  url?: string;
  types?: Set<string>;
}

/** Resource Timing の既定の上限。あふれた後の読み込みは記録されない。 */
export const resourceTimingCapacity = 250;

export function parseFilter(url: string | undefined, types: string | undefined): RequestFilter {
  return {
    url: url?.toLowerCase(),
    types: types ? new Set(types.toLowerCase().split(',')) : undefined,
  };
}

function matches(filter: RequestFilter, type: string, url: string): boolean {
  return (filter.types?.has(type.toLowerCase()) ?? true) && (filter.url === undefined || url.toLowerCase().includes(filter.url));
}

/** 絞り込んだ記録を、フレームをまたいで始まった順に並べ、上限までを選ぶ。 */
function select(frames: FrameRequests[], filter: RequestFilter, limit: number) {
  const base = frames[0]?.origin ?? 0;
  const all: { frame: number; entry: RequestEntry; at: number }[] = [];
  frames.forEach((frame, index) => {
    for (const entry of frame.entries) {
      if (matches(filter, entry.type, entry.url)) all.push({ frame: index, entry, at: frame.origin + entry.start - base });
    }
  });
  all.sort((a, b) => a.at - b.at);
  const shown = all.slice(0, Math.max(0, limit));
  const rows: { entry: RequestEntry; at: number }[][] = frames.map(() => []);
  for (const item of shown) rows[item.frame]!.push({ entry: item.entry, at: item.at });
  return { rows, omitted: all.length - shown.length };
}

export function requestsText(frames: FrameRequests[], filter: RequestFilter, limit: number): string {
  const { rows, omitted } = select(frames, filter, limit);
  const lines: string[] = [];
  frames.forEach((frame, index) => {
    lines.push(frame.name + (frame.element ? ` (${frame.element})` : '') + (frame.url ? ` — ${frame.url}` : ''));
    if (frame.error) {
      lines.push(`  （中を読めなかった: ${frame.error}）`);
      return;
    }
    if (frame.bufferFull) {
      lines.push(`  （資源の記録が上限の ${resourceTimingCapacity} 件に達している。これより後の読み込みは記録されず、not loaded に誤って出ることもある）`);
    }
    const row = rows[index]!;
    if (row.length === 0) {
      const matched = frame.entries.some((e) => matches(filter, e.type, e.url));
      lines.push(matched ? '  （上限で省いた）' : '  （記録なし）');
    }
    for (const { entry, at } of row) {
      lines.push(
        `  ${pad(`+${Math.round(at)}ms`, 9, true)} ${pad(`${Math.round(entry.duration)}ms`, 7, true)} ${pad(byteCount(entry), 7, true)}  ${pad(entry.type, 13)} ${clip(entry.url, 300)}`,
      );
    }
  });
  if (omitted > 0) lines.push(`… ほか ${omitted} 件を省略（requests --limit <数> で増やせる）`);

  const missing = frames.flatMap((f) => f.missing.filter((m) => matches(filter, m.type, m.url)).map((m) => ({ name: f.name, item: m })));
  lines.push('');
  if (missing.length === 0) {
    lines.push('not loaded: なし');
  } else {
    lines.push('not loaded（要素が指しているのに読み込んだ記録がないもの。広告ブロックで止められたか、つながらなかったか、まだ読み込み中）:');
    const width = Math.max(...missing.map((m) => m.name.length));
    for (const { name, item } of missing) {
      lines.push(`  ${pad(name, width)}  ${pad(item.type, 6)} ${clip(item.url, 300)}${item.hint ? ` — ${item.hint}` : ''}`);
    }
  }
  return lines.join('\n');
}

export function requestsJson(frames: FrameRequests[], tab: number, filter: RequestFilter, limit: number): string {
  const { rows, omitted } = select(frames, filter, limit);
  const tenth = (n: number) => Math.round(n * 10) / 10;
  return JSON.stringify(
    {
      tab,
      omitted,
      frames: frames.map((frame, index) => {
        const object: Record<string, unknown> = { frame: frame.name, url: frame.url };
        if (frame.element) object.element = frame.element;
        if (frame.error) return { ...object, error: frame.error };
        object.bufferFull = frame.bufferFull;
        object.requests = rows[index]!.map(({ entry, at }) => ({
          type: entry.type,
          url: entry.url,
          start: tenth(at),
          duration: tenth(entry.duration),
          transferSize: Math.trunc(entry.transfer),
          encodedBodySize: Math.trunc(entry.encoded),
          decodedBodySize: Math.trunc(entry.decoded),
          protocol: entry.protocol,
        }));
        object.notLoaded = frame.missing.filter((m) => matches(filter, m.type, m.url));
        return object;
      }),
    },
    null,
    2,
  );
}

/** 運んだ大きさ。0 でも本体の大きさが分かればキャッシュから読んだもの。どちらも 0 なら分からない。 */
function byteCount(entry: RequestEntry): string {
  if (entry.transfer > 0) return bytes(entry.transfer);
  if (entry.encoded > 0) return 'cache';
  return '-';
}

function bytes(value: number): string {
  if (value < 1024) return `${Math.trunc(value)}B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)}KB`;
  return `${(value / 1024 / 1024).toFixed(1)}MB`;
}

function pad(text: string, width: number, right = false): string {
  if (text.length >= width) return text;
  const space = ' '.repeat(width - text.length);
  return right ? space + text : text + space;
}

function clip(text: string, length: number): string {
  return text.length > length ? text.slice(0, length - 1) + '…' : text;
}
