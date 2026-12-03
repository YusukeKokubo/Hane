// ページの中でスクリプトを走らせ、iframe の中へ下りる（Swift 版の PageScripting の下回り）。
// Chromium では WebFrameMain がフレームごと（別のオリジンの iframe も）に executeJavaScript を持つので、
// Swift 版のような窓の控えは要らない。
import type { WebContents, WebFrameMain } from 'electron';
import { ControlError, frameLabel } from './args.ts';
import * as scripts from './scripts.ts';

/** 命令の相手。ページか、窓まわりの画面。 */
export interface Surface {
  wc: WebContents;
  /** 返事の頭に付ける一行。 */
  line(): string;
}

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** 子フレームを下りた先。offset は中身の左上の位置（主フレームの表示範囲の左上から、CSS の画素）。 */
export interface Located {
  frame: WebFrameMain;
  offset: Point;
  /** たどった各段の、外側のフレームの表示範囲と、その中での子フレームの中身の左上。押す位置が切れていないかを見るため。 */
  levels: { viewport: Size; origin: Point }[];
}

export function mainFrame(wc: WebContents): Located {
  return { frame: wc.mainFrame, offset: { x: 0, y: 0 }, levels: [] };
}

/** 関数本体を、引数を const で束ねて走らせ、return した値を返す。await も書ける。 */
export async function run(frame: WebFrameMain, body: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const names = Object.keys(args);
  const bind = names.length ? `const {${names.join(',')}} = ${JSON.stringify(args)};\n` : '';
  try {
    return await frame.executeJavaScript(`(async function () {\n${bind}${body}\n}).call(window)`);
  } catch (error) {
    if (frame.isDestroyed()) throw new ControlError('フレームがなくなった（ページが変わった）。snapshot を取り直すこと。');
    throw error;
  }
}

/** 返事が JSON の文字列のスクリプト用。 */
export async function runJson(frame: WebFrameMain, body: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const text = await run(frame, body, args);
  try {
    return typeof text === 'string' ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

/**
 * 子フレームの順番の並び（見えているものの順。every なら見えていないものも含めた順）をたどる。
 * 子フレームの対応は、DOM の iframe の並びと WebFrameMain の frames の並びが同じものとして引く。
 */
export async function frameAt(path: number[], from: Located, options: { reveal?: boolean; every?: boolean } = {}): Promise<Located> {
  let current = from;
  for (const index of path) {
    const info = (await run(current.frame, scripts.frame, {
      index,
      reveal: options.reveal ?? false,
      every: options.every ?? false,
    })) as { error?: string; allIndex: number; left: number; top: number; width: number; height: number };
    if (info.error) throw new ControlError(info.error);
    const child = current.frame.frames[info.allIndex];
    if (!child) throw new ControlError('フレームを引けなかった（読み込み中か、ページが変わった）。snapshot を取り直すこと。');
    const origin = { x: info.left, y: info.top };
    current = {
      frame: child,
      offset: { x: current.offset.x + origin.x, y: current.offset.y + origin.y },
      levels: [...current.levels, { viewport: { width: info.width, height: info.height }, origin }],
    };
  }
  return current;
}

/** スクリプトを主フレームで走らせ、子フレームへ下りるよう返ってきたら（descend）そのフレームで走らせ直す。 */
export async function runFollowingFrames(
  wc: WebContents,
  body: string,
  args: Record<string, unknown>,
  options: { reveal?: boolean } = {},
): Promise<{ reply: Record<string, any>; located: Located; path: number[] }> {
  let located = mainFrame(wc);
  let path: number[] = [];
  // 入れ子が深すぎるものや、下りた先でまた同じ所を指すおかしなページで回り続けないよう区切る。
  for (let i = 0; i < 16; i++) {
    const reply = await runJson(located.frame, body, args);
    const descend = reply.descend as number[] | undefined;
    if (!descend) return { reply, located, path };
    located = await frameAt(descend, located, options);
    path = [...path, ...descend];
  }
  throw new ControlError('フレームの入れ子が深すぎる。');
}

// MARK: snapshot

interface SnapshotReply {
  lines: string[];
  count: number;
  skipped: number;
  frames: string[];
}

/** 操作できる要素の一覧。iframe の中も、そのフレームの行の下に字下げして続ける。番号はページ全体の通し。 */
export async function snapshotLines(wc: WebContents, limit: number, loading: boolean): Promise<string> {
  const listing = { lines: [] as string[], next: 1, skipped: 0, ranges: [] as { from: number; to: number; path: number[] }[] };
  await collect(listing, mainFrame(wc), [], limit);
  if (listing.ranges.length > 0) {
    await run(wc.mainFrame, scripts.setFrameRefs, { ranges: listing.ranges });
  }
  if (listing.skipped > 0) listing.lines.push(`… ほか ${listing.skipped} 個の要素を省略（snapshot --limit <数> で増やせる）`);
  if (listing.next === 1) {
    listing.lines.push(
      loading
        ? '（操作できる要素は見つからなかった。まだ読み込み中なので、`wait` で待ってから取り直すこと）'
        : '（操作できる要素は見つからなかった。ページが転送などで移っている最中なら、`wait` で待ってから取り直すこと）',
    );
  }
  return listing.lines.join('\n');
}

async function collect(
  listing: { lines: string[]; next: number; skipped: number; ranges: { from: number; to: number; path: number[] }[] },
  at: Located,
  path: number[],
  limit: number,
): Promise<void> {
  const reply = (await run(at.frame, scripts.snapshot, { start: listing.next, limit: Math.max(0, limit - listing.next + 1) })) as SnapshotReply;
  const indent = '  '.repeat(path.length);
  listing.lines.push(...reply.lines.map((l) => indent + l));
  if (path.length > 0 && reply.count > 0) listing.ranges.push({ from: listing.next, to: listing.next + reply.count - 1, path });
  listing.next += reply.count;
  listing.skipped += reply.skipped;

  for (const [index, label] of reply.frames.entries()) {
    const childPath = [...path, index];
    const header = `${indent}${frameLabel(childPath)}: ${label}`;
    try {
      const child = await frameAt([index], at);
      listing.lines.push(`${header} — ${child.frame.url}`);
      await collect(listing, child, childPath, limit);
    } catch (error) {
      listing.lines.push(`${header}（中を読めなかった: ${error instanceof Error ? error.message : String(error)}）`);
    }
  }
}
