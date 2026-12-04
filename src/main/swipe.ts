// トラックパッドを横に払って戻る・進むの本体側。払ったかはページの preload（src/preload/swipe.ts）が決め、ここは移るだけ。
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type Session, type WebContents } from 'electron';
import path from 'node:path';
import { parseDirection, swipeChannel, swipeLimits } from '../shared/swipe.ts';
import type { HaneWindow } from './window.ts';

export class Swipe {
  private readonly windows: () => readonly HaneWindow[];
  /** 払って移った時刻。移った先のページが、続いている慣性を拾わないために尋ねる。 */
  private readonly navigatedAt = new WeakMap<WebContents, number>();
  private listening = false;

  constructor(windows: () => readonly HaneWindow[]) {
    this.windows = windows;
  }

  /** プロファイルのセッションごとに呼ぶ。頼みの口はアプリ全体で一つなので、一度だけ開く。 */
  attach(session: Session): void {
    session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'preload-swipe.cjs') });
    if (this.listening) return;
    this.listening = true;
    ipcMain.handle(swipeChannel.hello, (e) => {
      const at = this.navigatedAt.get(e.sender);
      return isMainFrame(e) && at !== undefined && Date.now() - at < swipeLimits.afterNavigate;
    });
    ipcMain.on(swipeChannel.navigate, (e, raw) => this.navigate(e, raw));
  }

  private navigate(e: IpcMainEvent, raw: unknown): void {
    const direction = parseDirection(raw);
    if (!direction || !isMainFrame(e)) return;
    for (const w of this.windows()) {
      const id = w.tabIdOf(e.sender);
      if (id === undefined) continue;
      // 払えるのは見えているページだけ。裏のページに wheel は届かないはずだが念のため。
      if (w.store.selectedId() !== id) return;
      this.navigatedAt.set(e.sender, Date.now());
      w.command({ type: direction });
      return;
    }
  }
}

function isMainFrame(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return e.senderFrame !== null && e.senderFrame === e.sender.mainFrame;
}
