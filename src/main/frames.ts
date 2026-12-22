import type { WebContents, WebFrameMain } from 'electron';
import { ControlError } from './control/args.ts';

/**
 * ページの中のフレーム（メインフレームと iframe）のうち、描いているプロセスが生きているもの。
 * プロセスが落ちたフレームは、読み直すまで破棄されたまま木に残り、osProcessId などを読むだけで例外になる。
 */
export function liveFrames(wc: WebContents): WebFrameMain[] {
  const main = wc.mainFrame;
  return main.isDestroyed() ? [] : main.framesInSubtree.filter((frame) => !frame.isDestroyed());
}

/** 落ちたページは、スクリプトや DevTools Protocol の命令を送っても返事が来ないので、先に断る。 */
export function requireAlive(wc: WebContents): void {
  if (wc.isCrashed()) throw new ControlError('ページのプロセスが落ちている。`reload` で読み直すと戻る。');
}

/** ページを描いているプロセス。別のサイトの iframe は別のプロセスになる。落ちたページなら空。 */
export function processIds(wc: WebContents): number[] {
  return [...new Set([wc.getOSProcessId(), ...liveFrames(wc).map((frame) => frame.osProcessId)])].filter((pid) => pid !== 0);
}
