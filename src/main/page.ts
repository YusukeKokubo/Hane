// WebContentsView を一つ持つページ。変化はまとめて onChange で知らせる。
import { WebContentsView, type ContextMenuParams, type NavigationEntry, type Session } from 'electron';
import { PageLog, watchPage } from './control/log.ts';
import { instance } from './instance.ts';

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
}

export class Page {
  readonly view: WebContentsView;
  private favicon: string | undefined;
  /** hanectl logs 用の記録。console は開発用の実体だけで溜める。 */
  readonly log = new PageLog();

  constructor(session: Session, hooks: PageHooks) {
    this.view = new WebContentsView({
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const wc = this.view.webContents;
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
    wc.on('context-menu', (_e, params) => hooks.onContextMenu(params));
    wc.setWindowOpenHandler(({ url, disposition }) => {
      // 大きさを指定して開かれた窓（ログインや支払いの小窓）は、開いたページと window.opener でつながっている
      // 必要があるので、Electron に小窓として開かせる。それ以外はタブで開く。
      if (disposition === 'new-window') {
        return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { session, sandbox: true } } };
      }
      hooks.onOpen(url, disposition);
      return { action: 'deny' };
    });
  }

  get webContents() {
    return this.view.webContents;
  }

  info(): PageInfo {
    const wc = this.view.webContents;
    return {
      url: wc.getURL(),
      title: wc.getTitle(),
      favicon: this.favicon,
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
    };
  }

  load(url: string): Promise<void> {
    return this.view.webContents.loadURL(url).catch(() => {});
  }

  /** 眠らせる前に取っておいた履歴を戻す。スクロール位置や入力も pageState に入っている。 */
  restore(entries: NavigationEntry[], index: number): Promise<void> {
    return this.view.webContents.navigationHistory.restore({ entries, index }).catch(() => {});
  }

  history(): { entries: NavigationEntry[]; index: number } {
    const nav = this.view.webContents.navigationHistory;
    return { entries: nav.getAllEntries(), index: nav.getActiveIndex() };
  }

  destroy(): void {
    const wc = this.view.webContents;
    if (!wc.isDestroyed()) wc.close();
  }
}
