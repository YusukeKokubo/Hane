// 命令の返事に出てくる「スクリプトの URL:行:列」に、ソースマップで引いた元のファイルと行を書き添える。
// 圧縮したスクリプトの場所だけでは、どこを直せばよいか読めないため。
// スクリプトとソースマップは命令のたびにページのセッションで取り直し、命令の外には残さない。
import type { Session } from 'electron';

/** 生成された行一つぶんの対応。[生成側の列, ソース, 元の行, 元の列]（どれも 0 から数える）。 */
type Segment = [number, number, number, number];

export interface SourceMap {
  sources: string[];
  /** 生成側の行ごとの対応。列の小さい順。 */
  lines: Segment[][];
}

export interface OriginalPlace {
  source: string;
  /** 1 から数える。 */
  line: number;
  column: number;
}

const base64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const digit = new Map([...base64].map((c, i) => [c, i]));

/** Base64 VLQ の並び（一つのセグメント）を数に戻す。 */
function decodeVlq(text: string): number[] {
  const out: number[] = [];
  let value = 0;
  let shift = 0;
  for (const c of text) {
    const d = digit.get(c);
    if (d === undefined) return [];
    value += (d & 31) << shift;
    if (d & 32) shift += 5;
    else {
      out.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = 0;
      shift = 0;
    }
  }
  return out;
}

/** ソースマップ（第 3 版）の JSON を読む。sections を使う索引の形は読まない（undefined）。 */
export function parseSourceMap(json: unknown): SourceMap | undefined {
  const map = json as { version?: unknown; sources?: unknown; sourceRoot?: unknown; mappings?: unknown };
  if (!map || map.version !== 3 || !Array.isArray(map.sources) || typeof map.mappings !== 'string') return undefined;
  const root = typeof map.sourceRoot === 'string' && map.sourceRoot ? map.sourceRoot.replace(/\/?$/, '/') : '';
  const sources = map.sources.map((s) => sourceName(root + String(s ?? '')));
  const lines: Segment[][] = [];
  let source = 0;
  let line = 0;
  let column = 0;
  for (const text of map.mappings.split(';')) {
    const segments: Segment[] = [];
    let generated = 0;
    for (const part of text.split(',')) {
      if (!part) continue;
      const v = decodeVlq(part);
      if (v.length === 0) continue;
      generated += v[0]!;
      if (v.length < 4) continue;
      source += v[1]!;
      line += v[2]!;
      column += v[3]!;
      segments.push([generated, source, line, column]);
    }
    segments.sort((a, b) => a[0] - b[0]);
    lines.push(segments);
  }
  return { sources, lines };
}

/** webpack:// や ../../ を外して、リポジトリの中のパスに近い形にする。 */
function sourceName(source: string): string {
  return source
    .replace(/^webpack:\/\/[^/]*\//, '')
    .replace(/^(\.\.?\/)+/, '')
    .replace(/^\/@fs\//, '/');
}

/** 生成側の位置（1 から数える）に当たる元の位置。その列より前で最も近い対応を使う。 */
export function originalPlace(map: SourceMap, line: number, column: number): OriginalPlace | undefined {
  const segments = map.lines[line - 1];
  if (!segments) return undefined;
  let found: Segment | undefined;
  for (const s of segments) {
    if (s[0] > column - 1) break;
    found = s;
  }
  // 列が対応の前にあるとき（行の頭の字下げなど）は、その行の最初の対応を使う。
  found ??= segments[0];
  if (!found) return undefined;
  const source = map.sources[found[1]];
  return source === undefined ? undefined : { source, line: found[2] + 1, column: found[3] + 1 };
}

/** スクリプトの最後の `//# sourceMappingURL=…`。 */
export function sourceMappingUrl(script: string): string | undefined {
  const tail = script.slice(-4096);
  const matches = [...tail.matchAll(/\/\/[#@]\s*sourceMappingURL=(\S+)\s*$/gm)];
  return matches.at(-1)?.[1];
}

/** 返事の中の http(s) のスクリプトの場所。行と列の両方があるものだけ（列がないと圧縮したスクリプトでは当てにならない）。 */
const placePattern = /(https?:\/\/[^\s()'"<>]+?):(\d+):(\d+)/g;

/** 返事の中のスクリプトの場所を、出てくる順に。 */
export function scriptPlaces(text: string): { url: string; line: number; column: number }[] {
  return [...text.matchAll(placePattern)].map((m) => ({ url: m[1]!, line: Number(m[2]), column: Number(m[3]) }));
}

/** maps は URL ごとの読めたソースマップ。引けた場所の後ろに「 → 元のファイル:行:列」を足す。 */
export function annotatePlaces(text: string, maps: ReadonlyMap<string, SourceMap>): string {
  return text.replace(placePattern, (whole, url: string, line: string, column: string) => {
    const map = maps.get(url);
    const place = map && originalPlace(map, Number(line), Number(column));
    return place ? `${whole} → ${place.source}:${place.line}:${place.column}` : whole;
  });
}

const maxScripts = 20;
const maxBytes = 50 * 1024 * 1024;
const fetchTimeout = 5000;

/** 返事の中のスクリプトの場所に元の場所を書き添える。マップが見つからない・読めないスクリプトはそのまま。 */
export async function withOriginalPlaces(text: string, session: Session): Promise<string> {
  const urls = [...new Set(scriptPlaces(text).map((p) => p.url))].slice(0, maxScripts);
  if (urls.length === 0) return text;
  const maps = new Map<string, SourceMap>();
  await Promise.all(
    urls.map(async (url) => {
      const map = await loadMap(session, url).catch(() => undefined);
      if (map) maps.set(url, map);
    }),
  );
  return annotatePlaces(text, maps);
}

async function loadMap(session: Session, url: string): Promise<SourceMap | undefined> {
  const script = await session.fetch(url, { signal: AbortSignal.timeout(fetchTimeout) });
  if (!script.ok) return undefined;
  const header = script.headers.get('sourcemap') ?? script.headers.get('x-sourcemap');
  const body = header ? '' : await script.text();
  const ref = header ?? sourceMappingUrl(body);
  if (!ref) return undefined;
  if (ref.startsWith('data:')) {
    const comma = ref.indexOf(',');
    const payload = ref.slice(comma + 1);
    const json = /;base64$/.test(ref.slice(0, comma)) ? Buffer.from(payload, 'base64').toString('utf8') : decodeURIComponent(payload);
    return parseSourceMap(JSON.parse(json));
  }
  const mapUrl = new URL(ref, url);
  if (!/^https?:$/.test(mapUrl.protocol)) return undefined;
  const response = await session.fetch(mapUrl.href, { signal: AbortSignal.timeout(fetchTimeout) });
  if (!response.ok || Number(response.headers.get('content-length') ?? 0) > maxBytes) return undefined;
  return parseSourceMap(JSON.parse(await response.text()));
}
