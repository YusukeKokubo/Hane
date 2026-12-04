// キーでの操作の本体側。使ってよいサイトかを答え、ページから来た頼みを、送ってきたページのタブのある窓へ渡す。
import { clipboard, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type Session, type WebContents } from 'electron';
import path from 'node:path';
import type { HaneWindow } from '../window.ts';
import { keyNavChannel, parseRequest } from './protocol.ts';
import { SettingsFile } from './settings.ts';
import { matchSite, siteFrom } from './sites.ts';

export class KeyNav {
  private readonly settings: SettingsFile;
  private readonly windows: () => readonly HaneWindow[];
  /** 一度尋ねてきたページ。使わないサイトの一覧が変わったら、ここへだけ知らせる。 */
  private readonly asked = new Set<WebContents>();

  constructor(settingsFile: string, windows: () => readonly HaneWindow[]) {
    this.windows = windows;
    this.settings = new SettingsFile(settingsFile);
  }

  /** ページのセッションへ preload を入れ、頼みの口を開く。 */
  private listening = false;

  /** プロファイルのセッションごとに呼ぶ。頼みの口はアプリ全体で一つなので、一度だけ開く。 */
  attach(session: Session): void {
    session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'preload-keynav.cjs') });
    if (this.listening) return;
    this.listening = true;
    ipcMain.handle(keyNavChannel.hello, (e) => {
      if (!this.isMainFrame(e)) return false;
      if (!this.asked.has(e.sender)) {
        this.asked.add(e.sender);
        e.sender.once('destroyed', () => this.asked.delete(e.sender));
      }
      return this.allows(e.senderFrame!.url);
    });
    ipcMain.on(keyNavChannel.request, (e, raw) => this.receive(e, raw));
  }

  disabledSites(): readonly string[] {
    return this.settings.keyNavigation.disabledSites;
  }

  enabled(): boolean {
    return this.settings.keyNavigation.enabled;
  }

  setEnabled(enabled: boolean): void {
    if (this.settings.setKeyNavigationEnabled(enabled)) this.push();
  }

  /** そのページのサイトが使わない一覧に当たっていれば、当たった一覧の行を返す。 */
  disabledSiteFor(url: string): string | undefined {
    return matchSite(hostOf(url), this.disabledSites());
  }

  /**
   * メニューの「このサイトではキー操作を使わない」。当たっている行（親ドメインの行のこともある）があれば外し、
   * なければページのホストを足す。
   */
  toggleSite(url: string): void {
    const matched = this.disabledSiteFor(url);
    if (matched) this.setDisabled(matched, false);
    else if (hostOf(url)) this.setDisabled(hostOf(url), true);
  }

  /** `input` は URL でもホスト名でもよい。変わったら、開いているページへその場で伝える。 */
  setDisabled(input: string, disabled: boolean): string {
    const site = siteFrom(input);
    if (!site) throw new Error(`ホスト名として読めない: ${input}`);
    if (this.settings.setKeyNavigationSite(site, disabled)) this.push();
    return site;
  }

  private allows(url: string): boolean {
    return this.enabled() && this.disabledSiteFor(url) === undefined;
  }

  private push(): void {
    for (const wc of this.asked) {
      if (wc.isDestroyed()) continue;
      wc.send(keyNavChannel.enabled, this.allows(wc.getURL()));
    }
  }

  /** トップのページの口からだけ受ける。iframe は preload が動かないが、来ても信用しない。 */
  private isMainFrame(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return e.senderFrame !== null && e.senderFrame === e.sender.mainFrame;
  }

  private receive(e: IpcMainEvent, raw: unknown): void {
    if (!this.isMainFrame(e) || !this.allows(e.senderFrame!.url)) return;
    const request = parseRequest(raw, new URL(e.senderFrame!.url).protocol);
    if (!request) return;
    for (const w of this.windows()) {
      const id = w.tabIdOf(e.sender);
      if (id === undefined) continue;
      switch (request.command) {
        case 'back':
        case 'forward':
        case 'reload':
          // 頼めるのは選ばれているタブだけ（裏のページのキーは届かないはずだが念のため）。
          if (w.store.selectedId() === id) w.command({ type: request.command });
          break;
        case 'nextTab':
          w.selectRelative(1);
          break;
        case 'previousTab':
          w.selectRelative(-1);
          break;
        case 'closeTab':
          w.closeTab(id);
          break;
        case 'focusAddressBar':
          w.focusAddress();
          break;
        case 'copyURL':
          clipboard.writeText(e.sender.getURL());
          break;
        case 'openTab':
          w.newTab(request.url, { after: id, select: false });
          break;
        case 'reopenClosedTab':
          w.reopenClosedTab();
          break;
      }
      return;
    }
  }
}

/** URL として読めないもの（と file:// など）は空で、一覧に当たらない。 */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}
