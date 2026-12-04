// トラックパッドを二本指で横に払って戻る・進むの決まり。preload も本体も読む。
//
// Electron は Chrome の払って戻る（はみ出したスクロールで移る仕組み）を持たず、窓の swipe の出来事も
// 「ページ間をスワイプ」を三本指にした設定でしか届かない。そこでページの中で横向きの wheel を拾って決める。
// wheel には指を置いた・離したの区切りがないので、間が空いたら一続きの終わりとみなす（慣性の分も同じ一続き）。

export const swipeChannel = {
  /** ページが読み込まれたとき、払って移った直後かを尋ねる（invoke）。 */
  hello: 'hane:swipe:hello',
  /** 戻る・進むを頼む。 */
  navigate: 'hane:swipe:navigate',
} as const;

export type SwipeDirection = 'back' | 'forward';

export function parseDirection(raw: unknown): SwipeDirection | undefined {
  return raw === 'back' || raw === 'forward' ? raw : undefined;
}

export const swipeLimits = {
  /** これだけ wheel が来なければ、次は新しい一続き（ミリ秒）。慣性の wheel は 16ms ほどおきに続く。 */
  gap: 150,
  /** 縦か横かを決めるまでに動く量（CSS の画素）。 */
  decide: 12,
  /** 横に払ったとみなすには、横の量が縦の量のこれだけ倍を超える。斜めに読み進めるスクロールで移らないため。 */
  slope: 2,
  /** これだけ横に払ったら移る（CSS の画素）。 */
  distance: 160,
  /** 払って移ったあとこれだけのあいだに読み込まれたページは、続いている慣性を拾わない（ミリ秒）。 */
  afterNavigate: 2000,
} as const;

export interface WheelSample {
  dx: number;
  dy: number;
  /** ミリ秒。 */
  time: number;
  /**
   * ページがその横向きの wheel を使うか（自分でその向きにスクロールできる、または止めた）。
   * 調べるのに手間がかかるので、要るときだけ呼ぶ。
   */
  consumed: () => boolean;
}

export type SwipeStep =
  | { kind: 'none' }
  /** ratio は 0 以上 1 未満。1 に届いたら navigate になる。 */
  | { kind: 'progress'; direction: SwipeDirection; ratio: number }
  | { kind: 'navigate'; direction: SwipeDirection };

type State =
  | { kind: 'deciding'; dx: number; dy: number }
  | { kind: 'horizontal'; direction: SwipeDirection; dx: number }
  /** 縦のスクロール、ページが使った横の wheel、移り終えた払い。一続きが終わるまで何もしない。 */
  | { kind: 'ignored' };

const none: SwipeStep = { kind: 'none' };

export class SwipeTracker {
  private state: State = { kind: 'deciding', dx: 0, dy: 0 };
  private last = -Infinity;

  /** いま続いている一続きを払う操作にしない。 */
  ignoreCurrent(time: number): void {
    this.state = { kind: 'ignored' };
    this.last = time;
  }

  wheel(sample: WheelSample): SwipeStep {
    if (sample.time - this.last > swipeLimits.gap) this.state = { kind: 'deciding', dx: 0, dy: 0 };
    this.last = sample.time;
    const state = this.state;
    if (state.kind === 'ignored') return none;
    // ページが使う横の wheel が一つでも混じれば、その一続きはページのもの（Chrome も、スクロールし始めた一続きでは移らない）。
    if (sample.dx !== 0 && sample.consumed()) {
      this.state = { kind: 'ignored' };
      return none;
    }
    if (state.kind === 'horizontal') {
      state.dx += sample.dx;
      return this.progress(state);
    }
    const dx = state.dx + sample.dx;
    const dy = state.dy + sample.dy;
    if (Math.abs(dx) + Math.abs(dy) < swipeLimits.decide) {
      this.state = { kind: 'deciding', dx, dy };
      return none;
    }
    if (Math.abs(dx) <= Math.abs(dy) * swipeLimits.slope) {
      this.state = { kind: 'ignored' };
      return none;
    }
    // 右へ払う（中身を左へスクロールする、deltaX が負）と戻る。ナチュラルなスクロールの設定は wheel の値に織り込み済み。
    const horizontal: State = { kind: 'horizontal', direction: dx < 0 ? 'back' : 'forward', dx };
    this.state = horizontal;
    return this.progress(horizontal);
  }

  private progress(state: State & { kind: 'horizontal' }): SwipeStep {
    const toward = state.direction === 'back' ? -state.dx : state.dx;
    const ratio = Math.max(0, toward / swipeLimits.distance);
    if (ratio < 1) return { kind: 'progress', direction: state.direction, ratio };
    this.state = { kind: 'ignored' };
    return { kind: 'navigate', direction: state.direction };
  }
}
