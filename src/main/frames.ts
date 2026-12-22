import type { WebContents, WebFrameMain } from 'electron';

/**
 * ページの中のフレーム（メインフレームと iframe）のうち、描いているプロセスが生きているもの。
 * プロセスが落ちたフレームは、読み直すまで破棄されたまま木に残り、osProcessId などを読むだけで例外になる。
 */
export function liveFrames(wc: WebContents): WebFrameMain[] {
  const main = wc.mainFrame;
  return main.isDestroyed() ? [] : main.framesInSubtree.filter((frame) => !frame.isDestroyed());
}

/** ページを描いているプロセス。別のサイトの iframe は別のプロセスになる。落ちたページなら空。 */
export function processIds(wc: WebContents): number[] {
  return [...new Set([wc.getOSProcessId(), ...liveFrames(wc).map((frame) => frame.osProcessId)])].filter((pid) => pid !== 0);
}
