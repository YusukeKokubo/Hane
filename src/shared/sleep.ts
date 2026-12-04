// 画面から外れたページを眠らせるかの決まり。決めるのは選択や窓の前後が変わったときと、次の期限に一度だけ鳴るタイマー。

/** 画面から外れてこれだけ経ったページは眠らせる（ミリ秒）。 */
export const sleepDelay = 30 * 60 * 1000;

/**
 * プロセスがこれより大きいページは、heavySleepDelay で早めに眠らせる（working set のバイト数。共有分込みで、footprint より 70MB ほど大きく出る）。
 * 普段使いの合計の八割はページの renderer で、その六割以上がサイト自身の JS ヒープだった。生かしたまま軽くする手はないので、大きいものから返す。
 */
export const heavyPageBytes = 500 * 1024 * 1024;
export const heavySleepDelay = 5 * 60 * 1000;

/** プロセス一つの working set に入っている共有分の目安。 */
const sharedBytes = 70 * 1024 * 1024;

export interface SleepDelays {
  idle: number;
  heavy: number;
}
const defaultDelays: SleepDelays = { idle: sleepDelay, heavy: heavySleepDelay };

/**
 * ページが抱えるプロセス（本体と、別のサイトの iframe）の大きさを一つにまとめる。
 * working set はプロセスごとに共有分が乗るので、そのまま足すと小さな iframe をいくつか持つだけの軽いページが大きく見える。二つ目からは共有分を引く。
 */
export function pageBytes(processes: readonly number[]): number | undefined {
  if (processes.length === 0) return undefined;
  return processes.reduce((sum, bytes, i) => sum + (i === 0 ? bytes : Math.max(0, bytes - sharedBytes)), 0);
}

/** memory は大きさを測れないとき（ほかの見えているページとプロセスを共にしていて、眠らせても返らないときを含む）に undefined を返す。測るのは要るときだけ。 */
export function shouldSleep(hiddenFor: number, memory: () => number | undefined, delays: SleepDelays = defaultDelays): boolean {
  if (hiddenFor >= delays.idle) return true;
  if (hiddenFor < delays.heavy) return false;
  return (memory() ?? 0) >= heavyPageBytes;
}

/**
 * 眠らせなかったページを次に見直すまでの時間。常に正の値を返す（過ぎた期限を返すとタイマーが回り続ける）。
 * 大きさは早い方の期限で一度だけ見る。期限を過ぎても残っているのは音や読み込みで見送ったものなので、少し先でまた見る。
 */
export function nextSleepCheck(hiddenFor: number, delays: SleepDelays = defaultDelays): number {
  if (hiddenFor < delays.heavy) return delays.heavy - hiddenFor;
  if (hiddenFor < delays.idle) return delays.idle - hiddenFor;
  return delays.heavy;
}
