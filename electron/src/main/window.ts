// 窓一枚。窓まわりの画面（ui）を窓いっぱいに敷き、選んでいるタブのページを ui が知らせた枠に重ねる。
// タブの中身は、まっさら・眠っている（履歴だけ）・生きている（Page）の三つ。表示していないタブは起こさない。
import { BaseWindow, WebContentsView, type NavigationEntry, type Session } from 'electron';
import path from 'node:path';
import { resolveAddress } from '../shared/address.ts';
import { uiChannel, type Rect, type TabView, type UiCommand, type UiEvent, type UiState } from '../shared/protocol.ts';
import { TabStore, type TabStoreData } from '../shared/tabs.ts';
import { instance } from './instance.ts';
import { Page } from './page.ts';
import { PasswordFill } from './password/fill.ts';
import { fillWorldId } from './password/script.ts';
import { createOnePasswordCLI } from './password/source.ts';

type Content =
  | { kind: 'blank' }
  | { kind: 'asleep'; entries: NavigationEntry[]; index: number; title: string; url: string; favicon?: string }
  | { kind: 'live'; page: Page };

export interface SavedTab {
  entries: NavigationEntry[];
  index: number;
  title: string;
  url: string;
  favicon?: string;
}

export interface SavedWindow {
  store: TabStoreData;
  /** まっさらなタブは載せない。 */
  tabs: Record<string, SavedTab>;
  bounds?: Rect;
}

export interface WindowHooks {
  save(data: SavedWindow): void;
  focused(window: HaneWindow): void;
  closed(window: HaneWindow): void;
}

const newId = () => crypto.randomUUID();

export class HaneWindow {
  readonly window: BaseWindow;
  readonly ui: WebContentsView;
  readonly store: TabStore;
  private readonly contents = new Map<string, Content>();
  pageRect: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private overlay = false;
  private readonly password = new PasswordFill(createOnePasswordCLI(), () => this.emit());
  private shown: Page | undefined;
  private emitQueued = false;
  private saveTimer: NodeJS.Timeout | undefined;

  private readonly session: Session;
  private readonly hooks: WindowHooks;

  constructor(session: Session, saved: SavedWindow | undefined, hooks: WindowHooks) {
    this.session = session;
    this.hooks = hooks;
    this.store = saved ? new TabStore(saved.store) : TabStore.empty(newId);
    for (const entry of this.store.tabs) {
      const tab = saved?.tabs[entry.id];
      this.contents.set(entry.id, tab && tab.entries.length > 0 ? { kind: 'asleep', ...tab } : { kind: 'blank' });
    }
    if (this.store.tabs.length === 0) {
      const id = newId();
      this.contents.set(id, { kind: 'blank' });
      this.store.add(id);
    }

    this.window = new BaseWindow({
      ...(saved?.bounds ?? { width: 1280, height: 860 }),
      minWidth: 480,
      minHeight: 320,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 12, y: 12 },
      backgroundColor: '#ffffff',
      show: false,
    });
    this.ui = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'preload-ui.cjs'),
        sandbox: true,
        contextIsolation: true,
      },
    });
    this.ui.setBackgroundColor('#00000000');
    this.window.contentView.addChildView(this.ui);
    this.layoutUi();
    this.window.on('resize', () => this.layoutUi());
    this.window.on('focus', () => hooks.focused(this));
    this.window.on('close', () => this.saveNow());
    this.window.on('closed', () => {
      for (const content of this.contents.values()) if (content.kind === 'live') content.page.destroy();
      if (!this.ui.webContents.isDestroyed()) this.ui.webContents.close();
      hooks.closed(this);
    });
    this.ui.webContents.ipc.on(uiChannel.command, (_e, command: UiCommand) => this.command(command));
    this.ui.webContents.once('did-finish-load', () => {
      this.emit();
      this.window.show();
      this.showSelected();
    });
    void this.ui.webContents.loadFile(path.join(__dirname, 'ui.html'));
  }

  // MARK: 操作

  command(command: UiCommand): void {
    switch (command.type) {
      case 'navigate': {
        const url = resolveAddress(command.text);
        if (url) this.open(url);
        break;
      }
      case 'newTab':
        this.newTab();
        break;
      case 'select':
        this.select(command.id);
        break;
      case 'close':
        this.closeTab(command.id);
        break;
      case 'move':
        this.store.move(command.id, command.index);
        this.changed();
        break;
      case 'back':
        this.selectedPage()?.webContents.navigationHistory.goBack();
        break;
      case 'forward':
        this.selectedPage()?.webContents.navigationHistory.goForward();
        break;
      case 'reload':
        this.selectedPage()?.webContents.reload();
        break;
      case 'stop':
        this.selectedPage()?.webContents.stop();
        break;
      case 'switchGroup':
        this.store.switchGroup(command.id);
        this.afterSelection();
        break;
      case 'addGroup':
        this.store.addGroup(newId(), command.name);
        this.afterSelection();
        break;
      case 'renameGroup':
        this.store.renameGroup(command.id, command.name);
        this.changed();
        break;
      case 'removeGroup':
        for (const id of this.store.removeGroup(command.id)) this.dropContent(id);
        this.afterSelection();
        break;
      case 'pageRect':
        this.pageRect = command.rect;
        this.shown?.view.setBounds(command.rect);
        break;
      case 'overlay':
        this.overlay = command.on;
        this.stackViews();
        break;
      case 'passwordFill':
        this.fillPassword();
        break;
      case 'passwordChoose':
        void this.password.choose(command.id);
        break;
      case 'passwordDismiss':
        this.password.dismiss();
        break;
    }
  }

  /** 選んでいるタブで開く。タブがなければ足す。 */
  open(url: string): Page {
    const id = this.store.selectedId();
    if (id === undefined) return this.newTab(url)!;
    const page = this.livePage(id);
    void page.load(url);
    this.showSelected();
    page.webContents.focus();
    return page;
  }

  /** 今の組にタブを足して選ぶ。url を省くとまっさらなタブ。 */
  newTab(url?: string, options: { after?: string; select?: boolean } = {}): Page | undefined {
    const id = newId();
    this.contents.set(id, { kind: 'blank' });
    this.store.add(id, options);
    let page: Page | undefined;
    if (url) {
      page = this.livePage(id);
      void page.load(url);
    }
    this.afterSelection();
    if (!url && (options.select ?? true)) this.focusAddress();
    return page;
  }

  select(id: string): void {
    this.store.select(id);
    this.afterSelection();
  }

  selectRelative(offset: number): void {
    this.store.selectRelative(offset);
    this.afterSelection();
  }

  closeTab(id = this.store.selectedId()): void {
    if (id === undefined) return;
    this.store.close(id);
    this.dropContent(id);
    this.afterSelection();
  }

  selectedPage(): Page | undefined {
    const id = this.store.selectedId();
    const content = id === undefined ? undefined : this.contents.get(id);
    return content?.kind === 'live' ? content.page : undefined;
  }

  pageOf(id: string): Page | undefined {
    const content = this.contents.get(id);
    return content?.kind === 'live' ? content.page : undefined;
  }

  /** ⌘\。値は isolated world から入れ、ページの main world には何も残さない。 */
  fillPassword(): void {
    const wc = this.selectedPage()?.webContents;
    void this.password.start(
      wc && {
        url: () => wc.getURL(),
        run: (code) => wc.executeJavaScriptInIsolatedWorld(fillWorldId, [{ code }]),
      },
    );
  }

  focusAddress(): void {
    this.ui.webContents.focus();
    this.send({ type: 'focusAddress' });
  }

  state(): UiState {
    const selected = this.selectedPage()?.info();
    return {
      instance,
      groups: this.store.groups,
      currentGroupId: this.store.currentGroupId,
      tabs: this.store.tabs.map((t) => this.tabView(t.id, t.groupId)),
      selectedId: this.store.selectedId(),
      canGoBack: selected?.canGoBack ?? false,
      canGoForward: selected?.canGoForward ?? false,
      passwordFill: this.password.view(),
    };
  }

  saveNow(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const tabs: Record<string, SavedTab> = {};
    for (const [id, content] of this.contents) {
      if (content.kind === 'asleep') {
        const { kind: _, ...saved } = content;
        tabs[id] = saved;
      } else if (content.kind === 'live') {
        const info = content.page.info();
        const history = content.page.history();
        if (history.entries.length > 0) tabs[id] = { ...history, title: info.title, url: info.url, favicon: info.favicon };
      }
    }
    const bounds = this.window.isDestroyed() ? undefined : this.window.getNormalBounds();
    this.hooks.save({ store: this.store.toJSON(), tabs, bounds });
  }

  // MARK: 中身

  private tabView(id: string, groupId: string): TabView {
    const content = this.contents.get(id) ?? { kind: 'blank' };
    switch (content.kind) {
      case 'blank':
        return { id, groupId, kind: 'blank', title: '新しいタブ', url: '', loading: false };
      case 'asleep':
        return { id, groupId, kind: 'asleep', title: content.title, url: content.url, favicon: content.favicon, loading: false };
      case 'live': {
        const info = content.page.info();
        return { id, groupId, kind: 'live', title: info.title || info.url, url: info.url, favicon: info.favicon, loading: info.loading };
      }
    }
  }

  /** タブのページを生きている形にして返す。眠っていたら履歴ごと起こす。 */
  private livePage(id: string): Page {
    const content = this.contents.get(id);
    if (content?.kind === 'live') return content.page;
    const page = new Page(this.session, {
      onChange: () => this.changed(),
      onOpen: (url, disposition) => this.newTab(url, { after: id, select: disposition !== 'background-tab' }),
    });
    this.contents.set(id, { kind: 'live', page });
    if (content?.kind === 'asleep') void page.restore(content.entries, content.index);
    return page;
  }

  private dropContent(id: string): void {
    const content = this.contents.get(id);
    this.contents.delete(id);
    if (content?.kind !== 'live') return;
    if (this.shown === content.page) {
      this.window.contentView.removeChildView(content.page.view);
      this.shown = undefined;
    }
    content.page.destroy();
  }

  private afterSelection(): void {
    this.showSelected();
    this.changed();
  }

  /** 選んでいるタブのページだけを窓に置く。まっさらなタブは ui が中身を描く。 */
  private showSelected(): void {
    const id = this.store.selectedId();
    const content = id === undefined ? undefined : this.contents.get(id);
    const page = id !== undefined && content && content.kind !== 'blank' ? this.livePage(id) : undefined;
    if (page === this.shown) return;
    if (this.shown) this.window.contentView.removeChildView(this.shown.view);
    this.shown = page;
    if (page) {
      page.view.setBounds(this.pageRect);
      this.window.contentView.addChildView(page.view);
      this.stackViews();
      page.webContents.focus();
    } else {
      this.focusAddress();
    }
  }

  /** 後から足した子が手前に来る。重なるものを出している間だけ ui を手前に置く。 */
  private stackViews(): void {
    if (this.overlay) this.window.contentView.addChildView(this.ui);
    else if (this.shown) this.window.contentView.addChildView(this.shown.view);
  }

  private layoutUi(): void {
    const [width, height] = this.window.getContentSize();
    this.ui.setBounds({ x: 0, y: 0, width: width!, height: height! });
  }

  private changed(): void {
    this.emit();
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 1000);
  }

  private emit(): void {
    if (this.emitQueued) return;
    this.emitQueued = true;
    setImmediate(() => {
      this.emitQueued = false;
      if (!this.ui.webContents.isDestroyed()) this.send({ type: 'state', state: this.state() });
    });
  }

  private send(event: UiEvent): void {
    this.ui.webContents.send(uiChannel.event, event);
  }
}
