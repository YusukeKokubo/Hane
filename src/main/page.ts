// WebContentsView を一つ持つページ。変化はまとめて onChange で知らせる。
import { WebContentsView, type ContextMenuParams, type NavigationEntry, type Session, type WebContents } from 'electron';
import { PageLog, watchPage } from './control/log.ts';
import { instance } from './instance.ts';
import { addPopup } from './popups.ts';

export interface PageInfo {
  url: string;
  title: string;
  favicon?: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface PageHooks {
  onChange(): void;
  /** ページが新しい窓を開こうとした。タブで開くかどうかは窓が決める。 */
  onOpen(url: string, disposition: string): void;
  onContextMenu(params: ContextMenuParams): void;
  /** ページが alert / confirm を出した。箱を出すかどうかは窓が決める。signal は、ほかの口から答えが出たときに箱を閉じるため。 */
  onDialog(dialog: PageDialog, signal: AbortSignal): void;
  /** ページが全画面に入った・出た。窓の全画面は Electron がするが、ページを窓いっぱいに広げるのは窓の役目。 */
  onFullScreen(): void;
  /** ページが window.close() で自分を閉じる。呼ばれている間はまだ読めて、戻ると破棄される。 */
  onClose(): void;
}

/** ページが出して答えを待っている alert / confirm。答えるまでページは止まっている。 */
export interface PageDialog {
  kind: string;
  message: string;
  answer(ok: boolean): void;
}

export class Page {
  readonly view: WebContentsView;
  /** view.webContents は破棄されると undefined になるので、破棄された後も isDestroyed で確かめられるよう持っておく。 */
  readonly webContents: WebContents;
  private closing = false;
  private favicon: string | undefined;
  /** hanectl logs 用の記録。console は開発用の実体だけで溜める。 */
  readonly log = new PageLog();
  dialog: PageDialog | undefined;
  /** ページが requestFullscreen で全画面に入っているか。 */
  fullScreen = false;
  private dialogWaiters = new Set<(dialog: PageDialog) => void>();

  constructor(session: Session, hooks: PageHooks) {
    this.view = new WebContentsView({
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const wc = (this.webContents = this.view.webContents);
    watchPage(wc, this.log, instance !== 'default');
    const changed = () => hooks.onChange();
    wc.on('did-start-loading', changed);
    wc.on('did-stop-loading', changed);
    wc.on('did-navigate', () => {
      this.favicon = undefined;
      changed();
    });
    wc.on('did-navigate-in-page', changed);
    wc.on('page-title-updated', changed);
    wc.on('page-favicon-updated', (_e, icons) => {
      this.favicon = icons[0];
      changed();
    });
    wc.on('enter-html-full-screen', () => {
      this.fullScreen = true;
      hooks.onFullScreen();
    });
    wc.on('leave-html-full-screen', () => {
      this.fullScreen = false;
      hooks.onFullScreen();
    });
    // Chrome と同じく、全画面の間の Esc はページへ渡さず全画面を解く。窓を見せずに動かす実体では確かめられず、Electron に任せて足りるかは分からないので自分で受ける。
    wc.on('before-input-event', (event, input) => {
      if (!this.fullScreen || input.type !== 'keyDown' || input.key !== 'Escape') return;
      event.preventDefault();
      void wc.executeJavaScript('document.exitFullscreen()').catch(() => {});
    });
    wc.on('context-menu', (_e, params) => hooks.onContextMenu(params));
    // Electron は alert / confirm を内側の '-run-dialog' で受けて箱を出す。そのままだと hanectl からは見えも答えもできず、
    // 命令が返ってこなくなるので、こちらで受けて控える。表に出ていない口なので、Electron を上げて変わったら e2e が落ちる。
    const internal = wc as unknown as NodeJS.EventEmitter;
    internal.removeAllListeners('-run-dialog');
    internal.on('-run-dialog', (info: { dialogType: string; messageText: string }, callback: (ok: boolean, text: string) => void) => {
      const abort = new AbortController();
      const dialog: PageDialog = {
        kind: info.dialogType,
        message: info.messageText,
        answer: (ok) => {
          if (this.dialog !== dialog) return;
          this.dialog = undefined;
          abort.abort();
          callback(ok, '');
        },
      };
      this.dialog = dialog;
      hooks.onDialog(dialog, abort.signal);
      for (const waiter of this.dialogWaiters) waiter(dialog);
    });
    // 型にはないが、window.close() のときも、こちらから wc.close() を呼んだときも、破棄の前に届く。
    internal.on('close', () => {
      if (this.closing) return;
      this.closing = true;
      hooks.onClose();
    });
    // ページが移るなどして Chromium の側で取り消された。答える先はもうない。
    internal.on('-cancel-dialogs', () => {
      this.dialog = undefined;
    });
    wc.setWindowOpenHandler(({ url, disposition }) => {
      // 大きさを指定して開かれた窓（ログインや支払いの小窓）は、開いたページと window.opener でつながっている
      // 必要があるので、Electron に小窓として開かせる。それ以外はタブで開く。
      if (disposition === 'new-window') {
        // 出すのは addPopup に任せる（窓を見せずに動かしているときは見せずに出す）。
        return { action: 'allow', overrideBrowserWindowOptions: { show: false, autoHideMenuBar: true, webPreferences: { session, sandbox: true } } };
      }
      hooks.onOpen(url, disposition);
      return { action: 'deny' };
    });
    wc.on('did-create-window', (window) => addPopup(window, wc));
  }

  info(): PageInfo {
    const wc = this.webContents;
    return {
      url: wc.getURL(),
      title: wc.getTitle(),
      favicon: this.favicon,
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
    };
  }

  /** 次にダイアログが出たら決まる約束。待つのをやめるときは cancel。 */
  nextDialog(): { promise: Promise<PageDialog>; cancel(): void } {
    let waiter!: (dialog: PageDialog) => void;
    const promise = new Promise<PageDialog>((resolve) => (waiter = resolve));
    this.dialogWaiters.add(waiter);
    return { promise, cancel: () => this.dialogWaiters.delete(waiter) };
  }

  load(url: string): Promise<void> {
    return this.webContents.loadURL(url).catch(() => {});
  }

  /** 眠らせる前に取っておいた履歴を戻す。スクロール位置や入力も pageState に入っている。 */
  restore(entries: NavigationEntry[], index: number): Promise<void> {
    // Electron は戻した履歴を、webContents が持つ User-Agent の上書きで読ませる。その上書きにはクライアントヒントの中身がないので、
    // navigator.userAgentData.brands も Sec-CH-UA も空になり（そのタブで先へ移っても続く）、Google のログインが「安全でないブラウザ」と断る。
    // 上書きを空にすると、新しいタブと同じ User-Agent と brands で読む。
    this.webContents.setUserAgent('');
    return this.webContents.navigationHistory.restore({ entries, index }).catch(() => {});
  }

  history(): { entries: NavigationEntry[]; index: number } {
    const nav = this.webContents.navigationHistory;
    return { entries: nav.getAllEntries(), index: nav.getActiveIndex() };
  }

  destroy(): void {
    if (this.closing) return;
    this.closing = true;
    if (!this.webContents.isDestroyed()) this.webContents.close();
  }
}
