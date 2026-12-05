// 見ていないページが CPU を食い続けていないか（無駄遣い）の決まり。本体が一定の間隔でプロセスごとの CPU 時間を取り、ここで決める。
// 隠れた窓でもページを止めない（index.ts）ので、見えないところで回り続けるページに気づけるようにする。

/** 何ミリ秒ならして見るか。一瞬の読み込みや描き直しを数えないため。 */
export const wasteWindowMs = 30_000;
/** 測る間隔。一回 1ms ほどで、何もしていない間の全体の CPU は 0.4〜0.5% が 0.6% ほどに、起床は毎秒 1.9 回が 2.3 回ほどになった。 */
export const wasteIntervalMs = 5_000;
/** ならしてこれ以上食っていれば無駄遣いとして出す（プロセス一つの CPU の %。一コアで 100）。 */
export const wastePercent = 3;

/** ある時点の、プロセスごとの起動からの CPU 時間（秒）。 */
export interface CpuSample {
  at: number;
  seconds: ReadonlyMap<number, number>;
}

/** 取った数を、ならす幅の分だけ溜める。 */
export class CpuHistory {
  private readonly samples: CpuSample[] = [];
  private readonly windowMs: number;

  constructor(windowMs = wasteWindowMs) {
    this.windowMs = windowMs;
  }

  push(sample: CpuSample): void {
    this.samples.push(sample);
    // 幅より古いもののうち、いちばん新しい一つだけ残す（それと今の数で、幅いっぱいをならせる）。
    while (this.samples.length > 2 && this.samples[1]!.at <= sample.at - this.windowMs) this.samples.shift();
  }

  /** プロセスごとの CPU の割合（%）。数が二つ溜まるまでと、溜まった間に生まれたプロセスは出さない。 */
  rates(): Map<number, number> {
    const rates = new Map<number, number>();
    const from = this.samples[0];
    const to = this.samples.at(-1);
    if (!from || !to || to.at <= from.at) return rates;
    for (const [pid, seconds] of to.seconds) {
      const before = from.seconds.get(pid);
      if (before !== undefined) rates.set(pid, (Math.max(0, seconds - before) * 1000 * 100) / (to.at - from.at));
    }
    return rates;
  }
}

export interface PageLoad<K> {
  key: K;
  /** ページを描いているプロセス（別のサイトの iframe のものも）。 */
  pids: readonly number[];
  /** 前にある窓に出ているページ。持ち主が見ているものとして数えない。 */
  front: boolean;
}

export interface Waste<K> {
  key: K;
  percent: number;
}

/**
 * 見ていないページのうち、ならして wastePercent 以上食っているもの。多い順。
 * 前にあるページとプロセスを共にしていれば、その分はそちらの働きと見分けられないので数えない。
 * 同じサイトのタブ同士がプロセスを共にしていれば、どれにも同じ数が付く。
 */
export function wastefulPages<K>(pages: readonly PageLoad<K>[], rates: ReadonlyMap<number, number>, threshold = wastePercent): Waste<K>[] {
  const frontPids = new Set(pages.filter((p) => p.front).flatMap((p) => p.pids));
  return pages
    .filter((p) => !p.front)
    .map((p) => ({ key: p.key, percent: p.pids.filter((pid) => !frontPids.has(pid)).reduce((sum, pid) => sum + (rates.get(pid) ?? 0), 0) }))
    .filter((w) => w.percent >= threshold)
    .sort((a, b) => b.percent - a.percent);
}
