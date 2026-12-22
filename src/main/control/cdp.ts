// ページへの Chrome DevTools Protocol（webContents.debugger）。
// 常駐させないよう、使う者（命令の間、通信の記録、見え方の真似）がいる間だけ付けて、いなくなったら外す。
// 別のサイトの iframe は別のプロセス（別のターゲット）なので、付けたらすぐ自動で session を張り、frames に控える。
import type { WebContents } from 'electron';
import { ControlError } from './args.ts';
import { requireAlive } from '../frames.ts';

type Listener = (params: any, sessionId: string) => void;

/** session の空文字は、ページそのもの（主フレームのターゲット）。 */
export type SessionId = string;

const autoAttach = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true };

export class Cdp {
  readonly wc: WebContents;
  /** 別のプロセスの iframe のフレーム id（= ターゲットの id）から、その session へ。入れ子も含む。 */
  readonly targets = new Map<string, SessionId>();
  private holders = new Set<string>();
  private listeners = new Map<string, Set<Listener>>();
  /** 付けた直後にそろうのを待つ間だけの控え。そろった後は undefined。 */
  private pending: Promise<unknown>[] | undefined = [];
  private ready: Promise<void> = Promise.resolve();
  private disposed = false;
  private onDestroyed = () => this.dispose();

  private onMessage = (_event: unknown, method: string, params: any, sessionId: string) => {
    if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe') {
      this.targets.set(params.targetInfo.targetId, params.sessionId);
      // 入れ子の別サイトの iframe も拾う。知らせは返事より先に届くので、返事を待てばそろう。
      const nested = this.send('Target.setAutoAttach', autoAttach, params.sessionId).catch(() => {});
      if (this.pending) this.pending.push(nested);
    }
    if (method === 'Target.detachedFromTarget') {
      for (const [frame, session] of this.targets) if (session === params.sessionId) this.targets.delete(frame);
    }
    for (const listener of this.listeners.get(method) ?? []) listener(params, sessionId);
  };
  private onDetach = () => {
    // DevTools を開いたときなど、こちらの知らない所で外れた。
    this.holders.clear();
    this.dispose();
  };

  private constructor(wc: WebContents) {
    this.wc = wc;
  }

  send<T = any>(method: string, params: object = {}, sessionId?: SessionId): Promise<T> {
    return this.wc.debugger.sendCommand(method, params, sessionId || undefined) as Promise<T>;
  }

  on(method: string, listener: Listener): () => void {
    let set = this.listeners.get(method);
    if (!set) this.listeners.set(method, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  }

  /** ページと、今つながっている別のプロセスの iframe のすべての session。 */
  sessions(): SessionId[] {
    return ['', ...this.targets.values()];
  }

  isHeld(holder: string): boolean {
    return this.holders.has(holder);
  }

  hold(holder: string): void {
    this.holders.add(holder);
  }

  release(holder: string): void {
    this.holders.delete(holder);
    if (this.holders.size === 0) this.dispose();
  }

  private async settle(): Promise<void> {
    while (this.pending!.length > 0) await Promise.all(this.pending!.splice(0));
    this.pending = undefined;
  }

  private dispose(): void {
    // 外から外されたあと、走っていた命令の release でもう一度来る。そのときには別の Cdp が付いているかもしれない。
    if (this.disposed) return;
    this.disposed = true;
    sessions.delete(this.wc);
    this.listeners.clear();
    this.targets.clear();
    if (this.wc.isDestroyed()) return;
    this.wc.off('destroyed', this.onDestroyed);
    this.wc.debugger.off('message', this.onMessage);
    this.wc.debugger.off('detach', this.onDetach);
    if (this.wc.debugger.isAttached()) this.wc.debugger.detach();
  }

  /** 付けて holder に持たせる。持たせるのを待ちの前にするので、ほかの命令の release で外れない。 */
  static async open(wc: WebContents, holder: string): Promise<Cdp> {
    requireAlive(wc);
    const existing = sessions.get(wc);
    if (existing) {
      existing.hold(holder);
      await existing.ready;
      return existing;
    }
    try {
      wc.debugger.attach('1.3');
    } catch (error) {
      throw new ControlError(`DevTools Protocol を付けられなかった: ${error instanceof Error ? error.message : String(error)}`);
    }
    const cdp = new Cdp(wc);
    sessions.set(wc, cdp);
    cdp.hold(holder);
    wc.debugger.on('message', cdp.onMessage);
    wc.debugger.on('detach', cdp.onDetach);
    wc.once('destroyed', cdp.onDestroyed);
    cdp.pending!.push(cdp.send('Target.setAutoAttach', autoAttach));
    cdp.ready = cdp.settle();
    try {
      await cdp.ready;
    } catch (error) {
      cdp.dispose();
      throw error;
    }
    return cdp;
  }
}

const sessions = new Map<WebContents, Cdp>();

let nextUse = 0;

/** 命令の間だけ付ける。ほかに持つ者（記録や真似）がいれば、終えても外さない。 */
export async function withCdp<T>(wc: WebContents, body: (cdp: Cdp) => Promise<T>): Promise<T> {
  const holder = `use ${nextUse++}`;
  const cdp = await Cdp.open(wc, holder);
  // 命令の途中でプロセスが落ちると、送った分の返事はもう来ない。
  let onGone!: () => void;
  const gone = new Promise<never>((_, reject) => {
    onGone = () => {
      try {
        requireAlive(wc);
      } catch (error) {
        reject(error);
      }
    };
  });
  wc.on('render-process-gone', onGone);
  try {
    return await Promise.race([body(cdp), gone]);
  } finally {
    wc.off('render-process-gone', onGone);
    cdp.release(holder);
  }
}
