// wait --idle のための通信の見張り。CDP の Network で、終わっていない通信を数える。
// click の直後に wait --idle を打っても、click の間に始まった通信を数えられるよう、ページを触る命令の初めから見張り、
// 命令が終わった後も通信が 500ms 途切れるまで（長くても 30 秒）続ける。常駐はしない。
import type { WebContents } from 'electron';
import { Cdp } from './cdp.ts';

const holder = 'idle';
/** 通信が落ち着いたとみなす、終わっていない通信がない時間。 */
export const idleQuiet = 500;
/** 使う者がいなくなってから、見張りを続ける長さの上限。 */
const lingerLimit = 30_000;
/**
 * 数えない通信。EventSource と WebSocket は終わらないのが普通。文書（フレームの読み込み）は isLoading で見ていて、
 * ダウンロードに変わったものは終わりの知らせが来ない。
 */
const uncounted = new Set(['EventSource', 'WebSocket', 'Document']);

class Tracker {
  readonly inflight = new Set<string>();
  changed = Date.now();
  users = 0;
  private off: (() => void)[] = [];
  private quietTimer: ReturnType<typeof setTimeout> | undefined;
  private limitTimer: ReturnType<typeof setTimeout> | undefined;
  private owned = false;
  ended = false;

  readonly wc: WebContents;
  readonly cdp: Cdp;

  constructor(wc: WebContents, cdp: Cdp) {
    this.wc = wc;
    this.cdp = cdp;
  }

  async start(): Promise<void> {
    // 記録や真似が Network を付けているなら、それに相乗りし、終わっても切らない。
    this.owned = !this.cdp.isHeld('requests') && !this.cdp.isHeld('emulate');
    const enable = (session: string) => (this.owned ? this.cdp.send('Network.enable', {}, session).catch(() => {}) : Promise.resolve());
    const end = (params: any, session: string) => {
      if (!this.inflight.delete(`${session} ${params.requestId}`)) return;
      this.changed = Date.now();
      this.schedule();
    };
    this.off = [
      this.cdp.on('Network.requestWillBeSent', (params, session) => {
        if (uncounted.has(params.type)) return;
        this.inflight.add(`${session} ${params.requestId}`);
        this.changed = Date.now();
        clearTimeout(this.quietTimer);
      }),
      this.cdp.on('Network.loadingFinished', end),
      this.cdp.on('Network.loadingFailed', end),
      this.cdp.on('Target.attachedToTarget', (params) => void enable(params.sessionId)),
    ];
    await Promise.all(this.cdp.sessions().map(enable));
  }

  quietFor(): number {
    return this.inflight.size > 0 ? 0 : Date.now() - this.changed;
  }

  /** 使う者がいなくなったら、通信が途切れたところで終える。 */
  schedule(): void {
    if (this.users > 0 || this.ended) return;
    this.limitTimer ??= setTimeout(() => void this.end(), lingerLimit);
    clearTimeout(this.quietTimer);
    if (this.inflight.size === 0) this.quietTimer = setTimeout(() => void this.end(), Math.max(0, idleQuiet - this.quietFor()));
  }

  async end(): Promise<void> {
    if (this.ended || this.users > 0) return;
    this.ended = true;
    clearTimeout(this.quietTimer);
    clearTimeout(this.limitTimer);
    trackers.delete(this.wc);
    this.off.forEach((f) => f());
    if (this.owned && !this.cdp.isHeld('requests') && !this.cdp.isHeld('emulate') && !this.wc.isDestroyed()) {
      await Promise.all(this.cdp.sessions().map((s) => this.cdp.send('Network.disable', {}, s).catch(() => {})));
    }
    this.cdp.release(holder);
  }
}

const trackers = new Map<WebContents, Promise<Tracker>>();

export interface NetworkWatch {
  /** 終わっていない通信の数。 */
  pending(): number;
  /** 終わっていない通信がなくなってからの時間（ms）。あれば 0。 */
  quietFor(): number;
  release(): void;
}

/** 通信を数え始める（もう数えていれば、それに加わる）。release の後も、通信が落ち着くまで数え続ける。 */
export async function watchNetwork(wc: WebContents): Promise<NetworkWatch> {
  let pending = trackers.get(wc);
  if (!pending) {
    pending = (async () => {
      const tracker = new Tracker(wc, await Cdp.open(wc, holder));
      await tracker.start();
      return tracker;
    })();
    trackers.set(wc, pending);
    pending.catch(() => trackers.delete(wc));
  }
  const tracker = await pending;
  // 待つ間に終えたものには加わらず、新しく数え始める。
  if (tracker.ended) return watchNetwork(wc);
  tracker.users++;
  let released = false;
  return {
    pending: () => tracker.inflight.size,
    quietFor: () => tracker.quietFor(),
    release: () => {
      if (released) return;
      released = true;
      tracker.users--;
      tracker.schedule();
    },
  };
}
