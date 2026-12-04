// 画面から外れたページを眠らせるかの決まり。決めるのは選択が変わったときだけで、タイマーは使わない。

/** 画面から外れてこれだけ経ったページは眠らせる（ミリ秒）。 */
export const sleepDelay = 30 * 60 * 1000;

/**
 * プロセスがこれより大きいページは、heavySleepDelay で早めに眠らせる（working set のバイト数。共有分込みで、footprint より 70MB ほど大きく出る）。
 * 普段使いの合計の八割はページの renderer で、その六割以上がサイト自身の JS ヒープだった。生かしたまま軽くする手はないので、大きいものから返す。
 */
export const heavyPageBytes = 500 * 1024 * 1024;
export const heavySleepDelay = 5 * 60 * 1000;

/** memory は大きさを測れないとき（ほかの見えているページとプロセスを共にしていて、眠らせても返らないときを含む）に undefined を返す。測るのは要るときだけ。 */
export function shouldSleep(hiddenFor: number, memory: () => number | undefined): boolean {
  if (hiddenFor >= sleepDelay) return true;
  if (hiddenFor < heavySleepDelay) return false;
  return (memory() ?? 0) >= heavyPageBytes;
}
