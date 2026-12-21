// 窓一枚。窓まわりの画面（ui）を窓いっぱいに敷き、選んでいるタブのページを ui が知らせた枠に重ねる。
// タブの中身は、まっさら・眠っている（履歴だけ）・生きている（Page）の三つ。表示していないタブは起こさない。
import {
  BaseWindow,
  Menu,
  app,
  clipboard,
  dialog,
  nativeTheme,
  type ContextMenuParams,
  WebContentsView,
  type MenuItemConstructorOptions,
  type NavigationEntry,
  type Session,
  type WebContents,
} from 'electron';
import path from 'node:path';
import { isSearch, resolveAddress, searchURL } from '../shared/address.ts';
import type { Bookmark } from '../shared/bookmarks.ts';
import type { HistoryStore, VisitSource } from '../shared/history.ts';
import { faviconSrc } from '../shared/favicon.ts';
import { makeNewTab } from '../shared/historyNewTab.ts';
import { uiChannel, type BookmarkView, type Rect, type TabView, type UiCommand, type UiEvent, type UiState } from '../shared/protocol.ts';
import { nextSleepCheck, pageBytes, shouldSleep } from '../shared/sleep.ts';
import { TabStore, UNGROUPED, type TabStoreData } from '../shared/tabs.ts';
import { headless, instance, instanceDir, present, sleepDelays } from './instance.ts';
import type { Downloads } from './downloads.ts';
import { wasteViews } from './waste.ts';
import { permissionSite } from '../shared/permissions.ts';
import { Page } from './page.ts';
import { recordTab, withCause } from './activity.ts';
import { tabRef } from './control/args.ts';
import type { Profile } from './profiles.ts';
import { PasswordFill, type FieldChoice, type FillTarget } from './password/fill.ts';
import type { Field } from './password/logins.ts';
import { loginFields } from './password/places.ts';
import { fillWorldId } from './password/script.ts';

/** ⌘E で選んだ字を読む world。1Password の world とは分ける。 */
const findWorldId = 1002;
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
  createProfile(name: string): void;
  history: HistoryStore;
  focused(window: HaneWindow): void;
  closed(window: HaneWindow): void;
  /** タブ切り替えや窓の出入りを機に、全窓の休眠対象を見直す。 */
  sleepIdle(): void;
  /** 窓（プロファイルの id）を前に出して、そのページを選ぶ。 */
  showPage(windowId: string, tabId: string): void;
}

const newId = () => crypto.randomUUID();

/** 閉じたタブを開き直せる数。控えに履歴が入るので、際限なく溜めない。 */
const closedTabLimit = 20;

interface ClosedTab {
  saved: SavedTab;
  groupId?: string;
  index: number;
  bookmarkId?: string;
}

export class HaneWindow {
  readonly window: BaseWindow;
  readonly ui: WebContentsView;
  readonly store: TabStore;
  private readonly contents = new Map<string, Content>();
  /** タブバーからページ内検索の帯までの高さ。ui が測って知らせる。0 はまだ知らせが来ていない。 */
  private chromeHeight = 0;
  /** 画面がページより手前に出ているか（一覧やポップオーバーを出している間）。 */
  overlay = false;
  private readonly password = new PasswordFill(createOnePasswordCLI(), loginFields(path.join(instanceDir, 'login-fields.json')), () => this.emit());
  private shown: Page | undefined;
  private emitQueued = false;
  private readonly closedTabs: ClosedTab[] = [];
  /** 生きているページが最後に画面から外れた時刻。眠らせるかを決めるのに使う。 */
  private readonly lastShown = new Map<string, number>();
  private saveTimer: NodeJS.Timeout | undefined;
  /** 読み込みを頼んだとき、履歴でどこから来た訪問と数えるか。コミットされたときに使って消す。 */
  private readonly visitSources = new Map<string, VisitSource>();
  /** ページ内検索。字は窓に一つで、タブを替えたら替えた先のページで探し直す。 */
  private readonly find = { open: false, text: '', active: 0, matches: 0 };

  private readonly session: Session;
  private readonly hooks: WindowHooks;

  readonly profile: Profile;
  readonly downloads: Downloads;

  constructor(context: { profile: Profile; downloads: Downloads }, saved: SavedWindow | undefined, hooks: WindowHooks) {
    this.profile = context.profile;
    this.downloads = context.downloads;
    this.session = context.profile.session;
    this.hooks = hooks;
    const bookmarks = context.profile.bookmarks;
    this.store = saved ? new TabStore(saved.store, bookmarks) : TabStore.empty(bookmarks);
    for (const id of this.store.allPageIds()) {
      const tab = saved?.tabs[id];
      this.contents.set(id, tab && tab.entries.length > 0 ? { kind: 'asleep', ...tab } : { kind: 'blank' });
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
      // 画面が描けるまでの地。画面の地（ui.css の --toolbar）と同じ色にして、開いた瞬間に白く光らないようにする。
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f1f' : '#ffffff',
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
    this.layout();
    this.window.on('resize', () => this.layout());
    this.window.on('focus', () => {
      hooks.focused(this);
      this.viewingChanged();
      hooks.sleepIdle();
    });
    this.window.on('blur', () => {
      hooks.history.view(undefined);
      hooks.sleepIdle();
    });
    this.window.on('close', () => this.saveNow());
    this.window.on('closed', () => {
      for (const content of this.contents.values()) if (content.kind === 'live') content.page.destroy();
      if (!this.ui.webContents.isDestroyed()) this.ui.webContents.close();
      hooks.closed(this);
    });
    this.ui.webContents.ipc.on(uiChannel.command, (_e, command: UiCommand) => this.command(command));
    this.ui.webContents.once('did-finish-load', () => {
      this.emit();
      present(this.window);
      this.showSelected();
    });
    void this.ui.webContents.loadFile(path.join(__dirname, 'ui.html'));
  }

  // MARK: 操作

  command(command: UiCommand): void {
    withCause('窓の画面の操作', () => this.handleCommand(command));
  }

  private handleCommand(command: UiCommand): void {
    switch (command.type) {
      case 'navigate': {
        const url = resolveAddress(command.text);
        if (url) this.open(url);
        break;
      }
      case 'openURL':
        this.open(command.url, 'other');
        break;
      case 'openAll': {
        const [first, ...rest] = command.urls;
        const from = this.store.selectedId();
        // 隣へ順に差し込むので、後ろから開く。
        for (const url of rest.reverse()) this.newTab(url, { after: from, select: false });
        if (first) this.open(first, 'other');
        break;
      }
      case 'suggest':
        this.send({ type: 'suggestions', seq: command.seq, items: this.hooks.history.suggest(command.text) });
        break;
      case 'newTabSuggestions': {
        const now = Date.now();
        const marks = new Set(this.store.bookmarks.bookmarks.map((b) => b.url));
        const data = makeNewTab(this.hooks.history.entries.values(), now, -new Date(now).getTimezoneOffset() * 60, (u) => marks.has(u));
        this.send({ type: 'newTabSuggestions', data });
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
      case 'move': {
        const others = this.store.visibleTabs().filter((t) => t.id !== command.id);
        const index = command.before === undefined ? others.length : others.findIndex((t) => t.id === command.before);
        this.store.move(command.id, index < 0 ? others.length : index);
        this.changed();
        break;
      }
      case 'openBookmark':
        this.openBookmark(command.id);
        break;
      case 'pinTab':
        this.pinTab(command.id, command.pinned, command.before);
        break;
      case 'unpinBookmark': {
        // 開いていないブックマークをタブの並びへ運んだときも、そのアドレスのタブを裏で開いて残す。
        const url = this.store.bookmarks.get(command.id)?.url;
        if (this.store.removeBookmark(command.id, command.before) === undefined && url) {
          const id = newId();
          this.contents.set(id, { kind: 'blank' });
          this.visitSources.set(id, 'bookmark');
          this.store.add(id, { select: false });
          this.command({ type: 'move', id, before: command.before });
          void this.livePage(id).load(url);
        }
        this.bookmarksChanged();
        break;
      }
      case 'moveBookmark':
        this.store.moveBookmark(command.id, command.pinned ? this.store.currentGroupId : undefined, command.before);
        this.bookmarksChanged();
        break;
      case 'editBookmark': {
        const url = resolveAddress(command.url);
        if (url) this.store.bookmarks.update(command.id, { title: command.title.trim() || url, url });
        this.bookmarksChanged();
        break;
      }
      case 'downloadOpen':
        this.downloads.open(command.id);
        break;
      case 'downloadReveal':
        this.downloads.reveal(command.id);
        break;
      case 'downloadCancel':
        this.downloads.cancel(command.id);
        break;
      case 'downloadsClear':
        this.downloads.clear();
        break;
      case 'showWaste':
        this.hooks.showPage(command.windowId, command.tabId);
        break;
      case 'createProfile':
        this.hooks.createProfile(command.name);
        break;
      case 'tabMenu':
        this.tabMenu(command.id);
        break;
      case 'bookmarkMenu':
        this.bookmarkMenu(command.id);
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
        this.afterGroupChange();
        break;
      case 'createGroup': {
        const name = command.name.trim();
        if (!name) break;
        this.store.addGroup(newId(), name, command.moving);
        this.afterGroupChange();
        break;
      }
      case 'renameGroup': {
        const name = command.name.trim();
        if (name) this.store.renameGroup(command.id, name);
        this.changed();
        break;
      }
      case 'removeGroup':
        this.store.removeGroup(command.id);
        this.profile.saveBookmarks();
        this.afterGroupChange();
        break;
      case 'moveGroup':
        this.store.moveGroup(command.id, command.before);
        this.changed();
        break;
      case 'setShowsInBar':
        this.store.setShowsInBar(command.id, command.shows);
        this.changed();
        break;
      case 'groupMenu':
        this.groupMenu(command.id);
        break;
      case 'chromeHeight':
        this.chromeHeight = command.height;
        this.layout();
        break;
      case 'overlay':
        this.overlay = command.on;
        this.layout();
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
      case 'find':
        this.find.text = command.text;
        this.runFind(true, true);
        break;
      case 'findNext':
        this.findNext(command.forward);
        break;
      case 'findClose':
        this.closeFind();
        break;
    }
  }

  /** ブックマークを開く。ページがあればそこへ切り替え、なければその場で読み込む。 */
  openBookmark(bookmarkId: string): void {
    const opened = this.store.openBookmark(bookmarkId, newId());
    if (!opened) return;
    if (opened.created) {
      this.contents.set(opened.pageId, { kind: 'blank' });
      this.visitSources.set(opened.pageId, 'bookmark');
      void this.livePage(opened.pageId).load(this.store.bookmarks.get(bookmarkId)!.url);
    }
    this.afterSelection();
  }

  /** 普通のタブをブックマークにする。pinned なら今の組の固定。 */
  pinTab(tabId: string, pinned: boolean, before?: string): void {
    const view = this.tabView(tabId, this.store.currentGroupId);
    if (!view.url) return;
    const bookmark: Bookmark = { id: newId(), title: view.title || view.url, url: view.url, favicon: view.favicon };
    if (pinned) bookmark.groupId = this.store.currentGroupId;
    if (this.store.pin(tabId, bookmark, before)) this.bookmarksChanged();
  }

  /** 選んでいるタブを固定する（⌘D と ⇧⌘D）。 */
  pinSelected(pinned: boolean): void {
    const id = this.store.selectedId();
    if (id !== undefined && this.store.groupOf(id) !== undefined) this.pinTab(id, pinned);
  }

  /** 選んでいるタブで開く。タブがなければ足す。打って開くものは検索結果を除いて「打った」と数える。 */
  open(url: string, source: VisitSource = isSearch(url) ? 'other' : 'typed'): Page {
    const id = this.store.selectedId();
    if (id === undefined) return this.newTab(url, { source })!;
    this.visitSources.set(id, source);
    const page = this.livePage(id);
    void page.load(url);
    this.showSelected();
    page.webContents.focus();
    return page;
  }

  /** 今の組にタブを足して選ぶ。url を省くとまっさらなタブ。 */
  newTab(url?: string, options: { after?: string; select?: boolean; source?: VisitSource } = {}): Page | undefined {
    const id = newId();
    this.contents.set(id, { kind: 'blank' });
    if (options.source) this.visitSources.set(id, options.source);
    this.store.add(id, options);
    let page: Page | undefined;
    if (url) {
      page = this.livePage(id);
      void page.load(url);
    }
    recordTab('opened', tabRef(id), url ?? '');
    this.afterSelection();
    if (!url && (options.select ?? true)) this.focusAddress();
    return page;
  }

  select(id: string): void {
    this.store.select(id);
    this.afterSelection();
  }

  activateBarItem(n: number): void {
    const created = this.store.activateBarItem(n, newId());
    if (created !== undefined) {
      this.contents.set(created, { kind: 'blank' });
      this.visitSources.set(created, 'bookmark');
      void this.livePage(created).load(this.store.bookmarkOfPage(created)!.url);
      recordTab('opened', tabRef(created), this.store.bookmarkOfPage(created)!.url);
    }
    this.afterSelection();
  }

  selectRelative(offset: number): void {
    this.store.selectRelative(offset);
    this.afterSelection();
  }

  closeTab(id = this.store.selectedId()): void {
    if (id === undefined) return;
    recordTab('closed', tabRef(id), this.urlOf(id));
    this.remember(id);
    this.store.close(id);
    this.dropContent(id);
    this.afterSelection();
  }

  /** タブの URL。眠っているタブは覚えている URL、まっさらなタブは空。 */
  private urlOf(id: string): string {
    const content = this.contents.get(id);
    if (content?.kind === 'live') return content.page.webContents.getURL();
    return content?.kind === 'asleep' ? content.url : '';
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

  private pageIdOf(page: Page): string | undefined {
    for (const [id, content] of this.contents) if (content.kind === 'live' && content.page === page) return id;
    return undefined;
  }

  tabIdOf(wc: WebContents): string | undefined {
    for (const [id, content] of this.contents) if (content.kind === 'live' && content.page.webContents === wc) return id;
    return undefined;
  }

  /** ⌘\。値は isolated world から入れ、ページの main world には何も残さない。 */
  fillPassword(): void {
    void this.password.start(this.fillTarget());
  }

  /** ⌥⌘\。欄を選んでもらい、そこに入れる項目を覚える。ページが移ったら終える。 */
  teachPassword(): void {
    const target = this.fillTarget();
    target?.webContents.once('did-navigate', () => this.password.stopTeaching(target));
    void this.password.start(target, true);
  }

  passwordPlaceCount(): number {
    const url = this.selectedPage()?.webContents.getURL();
    return url ? this.password.placeCount(url) : 0;
  }

  forgetPasswordPlaces(): void {
    const url = this.selectedPage()?.webContents.getURL();
    if (url) this.password.forgetPlaces(url);
  }

  /** 今のページのサイトについて覚えた権限の答えを忘れる。次に頼まれたときにまた聞く。 */
  forgetPermissions(): void {
    const site = permissionSite(this.selectedPage()?.webContents.getURL());
    if (site) this.profile.permissions.set(site);
  }

  private fillTarget(): (FillTarget & { webContents: WebContents }) | undefined {
    const wc = this.selectedPage()?.webContents;
    if (!wc) return undefined;
    return {
      webContents: wc,
      url: () => wc.getURL(),
      run: (code) => wc.executeJavaScriptInIsolatedWorld(fillWorldId, [{ code }]),
      chooseField: (fields, current, point) => this.chooseField(wc, fields, current, point),
    };
  }

  /** 欄の左下に、入れる項目のメニューを出す。位置はページの CSS の画素なので、拡大率を掛けて窓の中の位置にする。 */
  private chooseField(wc: WebContents, fields: Field[], current: string | undefined, point: { x: number; y: number }): Promise<FieldChoice | undefined> {
    return new Promise((resolve) => {
      const items: MenuItemConstructorOptions[] = fields.map((field) => ({
        label: field.label,
        type: 'checkbox',
        checked: field.key === current,
        click: () => resolve({ kind: 'field', field }),
      }));
      if (current !== undefined) items.push({ type: 'separator' }, { label: 'この欄には入力しない', click: () => resolve({ kind: 'unassign' }) });
      const zoom = wc.getZoomFactor();
      Menu.buildFromTemplate(items).popup({
        window: this.window,
        x: Math.round(point.x * zoom),
        y: Math.round(point.y * zoom + this.pageRect.y),
        // 選んだときは click が先に届く。閉じただけのときに答えるため、一拍おいて undefined を返す（先に答えていれば効かない）。
        callback: () => setTimeout(() => resolve(undefined), 0),
      });
    });
  }

  /** ⌘F。検索の帯を出して欄へ入る。 */
  showFind(): void {
    this.find.open = true;
    this.ui.webContents.focus();
    this.send({ type: 'focusFind' });
    this.emit();
  }

  /** ⌘G と ⇧⌘G。探す字がまだなければ、帯を出して打たせる。 */
  findNext(forward: boolean): void {
    if (!this.find.text) return this.showFind();
    const first = !this.find.open;
    this.find.open = true;
    this.runFind(forward, first);
  }

  /** ⌘E。ページで選んでいる字を探す字にする。ページの main world の getSelection は差し替えられうるので、隔てた world で読む。 */
  async findSelection(): Promise<void> {
    const wc = this.selectedPage()?.webContents;
    if (!wc) return;
    const text = String((await wc.executeJavaScriptInIsolatedWorld(findWorldId, [{ code: 'String(getSelection())' }])) ?? '').trim();
    if (!text) return;
    this.find.text = text;
    this.find.open = true;
    this.send({ type: 'findText', text });
    this.runFind(true, true);
  }

  private closeFind(): void {
    this.find.open = false;
    this.find.active = this.find.matches = 0;
    const page = this.selectedPage();
    // 見つけた所を選んだまま残し、そのままコピーなどができるようにする。
    page?.webContents.stopFindInPage('keepSelection');
    page?.webContents.focus();
    this.emit();
  }

  /** 選んでいるページで探す。newSession でなければ、前に見つけた所から次へ移る。 */
  private runFind(forward: boolean, newSession: boolean): void {
    const wc = this.selectedPage()?.webContents;
    if (!wc || !this.find.text) {
      wc?.stopFindInPage('clearSelection');
      this.find.active = this.find.matches = 0;
      this.emit();
      return;
    }
    // Electron の findNext は名前と逆で、true が「新しく探し始める」。
    wc.findInPage(this.find.text, { forward, findNext: newSession });
  }

  focusAddress(): void {
    this.ui.webContents.focus();
    this.send({ type: 'focusAddress' });
  }

  state(): UiState {
    const selected = this.selectedPage()?.info();
    const selectedId = this.store.selectedId();
    const { shared, pinned } = this.store.visibleBookmarks();
    // アイコンは画面に直に引かせず、このプロファイルのセッションで取り次ぐ（shared/favicon.ts）。
    const shown = <T extends { favicon?: string }>(view: T): T => ({ ...view, favicon: faviconSrc(this.profile.id, view.favicon) });
    return {
      instance,
      profile: this.profile.name,
      downloads: this.downloads.views(),
      waste: wasteViews(),
      groups: this.store.groups,
      currentGroupId: this.store.currentGroupId,
      tabs: this.store.tabs.map((t) => shown(this.tabView(t.id, t.groupId))),
      bookmarks: { shared: shared.map((b) => shown(this.bookmarkView(b))), pinned: pinned.map((b) => shown(this.bookmarkView(b))) },
      selectedId: this.store.selectedId(),
      selected: selectedId === undefined ? undefined : shown(this.tabView(selectedId, this.store.groupOf(selectedId) ?? this.store.currentGroupId)),
      canGoBack: selected?.canGoBack ?? false,
      canGoForward: selected?.canGoForward ?? false,
      passwordFill: this.password.view(),
      find: { ...this.find },
    };
  }

  /** 閉じたタブを開き直す（⌘⇧T）。ブックマークのページだったなら、ブックマークへ結び直す。 */
  reopenClosedTab(): void {
    const closed = this.closedTabs.pop();
    if (!closed) return;
    const id = newId();
    this.contents.set(id, { kind: 'asleep', ...closed.saved });
    const attached =
      closed.bookmarkId !== undefined &&
      this.store.pageOfBookmark(closed.bookmarkId) === undefined &&
      this.store.openBookmark(closed.bookmarkId, id) !== undefined;
    if (!attached) this.store.restoreTab(id, closed.groupId ?? this.store.currentGroupId, closed.index);
    recordTab('reopened', tabRef(id), closed.saved.url);
    this.afterSelection();
  }

  /** 本体のほかの所（ダウンロードなど）が変わったので、画面へ写しを送り直す。 */
  refresh(): void {
    this.emit();
  }

  /** 新しいプロファイルの名前を画面に尋ねさせる。 */
  askProfileName(): void {
    this.ui.webContents.focus();
    this.send({ type: 'askProfileName' });
  }

  saveNow(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const tabs: Record<string, SavedTab> = {};
    for (const id of this.contents.keys()) {
      const saved = this.savedTab(id);
      if (saved) tabs[id] = saved;
    }
    const bounds = this.window.isDestroyed() ? undefined : this.window.getNormalBounds();
    this.hooks.save({ store: this.store.toJSON(), tabs, bounds });
  }

  // MARK: 中身

  private bookmarkView(bookmark: Bookmark): BookmarkView {
    const pageId = this.store.pageOfBookmark(bookmark.id);
    const content = pageId === undefined ? undefined : this.contents.get(pageId);
    const info = content?.kind === 'live' ? content.page.info() : undefined;
    const away = info && !sameDestination(info.url, bookmark.url) ? info.title || info.url : undefined;
    return { ...bookmark, favicon: bookmark.favicon ?? info?.favicon, pageId, away, loading: info?.loading ?? false };
  }

  /** ブックマークのページが、ブックマークと同じオリジンでアイコンを示したら覚える（開いていないときにも出すため）。 */
  private learnFavicon(pageId: string): void {
    const bookmark = this.store.bookmarkOfPage(pageId);
    const info = this.pageOf(pageId)?.info();
    if (!bookmark || !info?.favicon || info.favicon === bookmark.favicon) return;
    try {
      if (new URL(info.url).origin !== new URL(bookmark.url).origin) return;
    } catch {
      return;
    }
    this.store.bookmarks.update(bookmark.id, { favicon: info.favicon });
    this.profile.saveBookmarks();
  }

  private bookmarksChanged(): void {
    this.profile.saveBookmarks();
    this.afterSelection();
  }

  private tabMenu(id: string): void {
    const tab = this.tabView(id, this.store.currentGroupId);
    const canPin = tab.url !== '';
    const others = this.store.groups.filter((g) => g.id !== this.store.currentGroupId);
    this.popup([
      // 組を作っていなければ固定の置き場を分ける意味がないので、一つだけ出す。
      ...(this.store.groups.length === 0
        ? [{ label: 'タブを固定', enabled: canPin, click: () => this.pinTab(id, false) }]
        : [
            { label: 'このグループに固定', enabled: canPin, click: () => this.pinTab(id, true) },
            { label: 'すべてのグループに固定', enabled: canPin, click: () => this.pinTab(id, false) },
          ]),
      {
        label: 'グループへ移動',
        submenu: [
          ...(this.store.currentGroupId !== UNGROUPED
            ? ([
                { label: 'グループから外す', click: () => this.moveToGroup(id, UNGROUPED) },
                { type: 'separator' },
              ] satisfies MenuItemConstructorOptions[])
            : []),
          ...others.map((g) => ({ label: g.name, click: () => this.moveToGroup(id, g.id) })),
          ...(others.length > 0 ? ([{ type: 'separator' }] satisfies MenuItemConstructorOptions[]) : []),
          {
            label: '新しいグループへ移動…',
            click: () => this.send({ type: 'askGroupName', naming: { kind: 'create', moving: id, tabTitle: tab.title } }),
          },
        ],
      },
      { type: 'separator' },
      { label: 'タブを閉じる', click: () => this.closeTab(id) },
    ]);
  }

  /** バーに並べた組の名前の右クリック。 */
  private groupMenu(id: string): void {
    const group = this.store.groups.find((g) => g.id === id);
    if (!group) return;
    this.popup([
      { label: group.showsInBar ? 'バーに表示しない' : 'バーに表示', click: () => this.command({ type: 'setShowsInBar', id, shows: !group.showsInBar }) },
      { label: '名前を変更…', click: () => this.send({ type: 'askGroupName', naming: { kind: 'rename', id, name: group.name } }) },
      { type: 'separator' },
      { label: 'グループを解除（タブは「グループなし」へ移動）', click: () => this.command({ type: 'removeGroup', id }) },
    ]);
  }

  private bookmarkMenu(id: string): void {
    const bookmark = this.store.bookmarks.get(id);
    if (!bookmark) return;
    const pageId = this.store.pageOfBookmark(id);
    const page = pageId === undefined ? undefined : this.pageOf(pageId);
    const away = this.bookmarkView(bookmark).away !== undefined;
    let host = bookmark.title;
    try {
      host = new URL(bookmark.url).host || host;
    } catch {}
    this.popup([
      { label: '名前を編集…', click: () => this.send({ type: 'editBookmark', id }) },
      // バーはアイコンだけで戻すボタンを置かないので、戻す手はここに出す。
      { label: `${host} に戻す`, enabled: away, click: () => void page?.load(bookmark.url) },
      {
        label: 'URL を現在のページに変更',
        enabled: away,
        click: () => {
          const url = page?.info().url;
          if (url) this.store.bookmarks.update(id, { url });
          this.bookmarksChanged();
        },
      },
      { type: 'separator' },
      { label: 'ページを閉じる', enabled: pageId !== undefined, click: () => pageId !== undefined && this.closeTab(pageId) },
      { type: 'separator' },
      ...(bookmark.groupId !== undefined
        ? [{ label: 'すべてのグループに固定', click: () => this.command({ type: 'moveBookmark', id, pinned: false }) }]
        : this.store.groups.length > 0
          ? [{ label: 'このグループだけに固定', click: () => this.command({ type: 'moveBookmark', id, pinned: true }) }]
          : []),
      // 開いているページは消さずに普通のタブへ戻るので、そのときは固定を外すと言う。
      {
        label: pageId === undefined ? '削除' : '固定を外す',
        click: () => {
          this.store.removeBookmark(id);
          this.bookmarksChanged();
        },
      },
    ]);
  }

  /** 普通のタブをほかの組へ移す。今の組から消えるので、選んでいたなら選び直す。 */
  private moveToGroup(tabId: string, groupId: string): void {
    this.store.moveToGroup(tabId, groupId);
    this.afterGroupChange();
  }

  /** ページの右クリックのメニュー。⌥右クリックは広告ブロックの要素選びがページの中で受けるので、ここへは来ない。 */
  private pageMenu(id: string, page: Page, params: ContextMenuParams): void {
    const wc = page.webContents;
    const items: MenuItemConstructorOptions[] = [];
    const section = (more: MenuItemConstructorOptions[]) => {
      if (more.length === 0) return;
      if (items.length > 0) items.push({ type: 'separator' });
      items.push(...more);
    };
    section(
      params.dictionarySuggestions.map((word) => ({ label: word, click: () => wc.replaceMisspelling(word) })),
    );
    if (params.linkURL) {
      section([
        { label: 'リンクを新しいタブで開く', click: () => this.newTab(params.linkURL, { after: id, select: false, source: 'link' }) },
        { label: 'リンクのアドレスをコピー', click: () => clipboard.writeText(params.linkURL) },
      ]);
    }
    if (params.mediaType === 'image' && params.srcURL) {
      section([
        { label: '画像を新しいタブで開く', click: () => this.newTab(params.srcURL, { after: id, select: false }) },
        { label: '画像をコピー', click: () => wc.copyImageAt(params.x, params.y) },
        { label: '画像のアドレスをコピー', click: () => clipboard.writeText(params.srcURL) },
      ]);
    }
    if (params.isEditable) {
      section([{ role: 'undo', label: '取り消す' }, { role: 'redo', label: 'やり直す' }]);
      section([
        { role: 'cut', label: 'カット' },
        { role: 'copy', label: 'コピー' },
        { role: 'paste', label: 'ペースト' },
        { role: 'selectAll', label: 'すべてを選択' },
      ]);
    } else if (params.selectionText.trim()) {
      const text = params.selectionText.trim();
      const short = text.length > 20 ? `${text.slice(0, 20)}…` : text;
      section([
        { role: 'copy', label: 'コピー' },
        { label: `「${short}」を検索`, click: () => this.newTab(searchURL(text), { after: id }) },
      ]);
    }
    if (!params.linkURL && !params.isEditable && !params.selectionText.trim() && params.mediaType === 'none') {
      section([
        { label: '戻る', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
        { label: '進む', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
        { label: '再読み込み', click: () => wc.reload() },
      ]);
    }
    section([{ label: '要素を調べる', click: () => wc.inspectElement(params.x, params.y) }]);
    this.popup(items);
  }

  private popup(template: MenuItemConstructorOptions[]): void {
    // 項目で開け閉めしたタブを、右クリックメニューがきっかけだったと記録する。
    const caused = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
      items.map((item) => ({
        ...item,
        click: item.click && ((...args) => withCause('右クリックメニュー', () => item.click!(...args))),
        submenu: Array.isArray(item.submenu) ? caused(item.submenu) : item.submenu,
      }));
    Menu.buildFromTemplate(caused(template)).popup({ window: this.window });
  }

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
      onChange: () => {
        const info = page.info();
        this.hooks.history.setTitle(info.url, info.title);
        this.learnFavicon(id);
        // 読み込みの始まり・終わりや題名の変化は控えの中身をほとんど変えないので、書き出しは移動のときだけ予約する。
        this.viewingChanged();
        this.emit();
      },
      onOpen: (url, disposition) =>
        withCause(`ページのリンクか window.open（${disposition}）`, () => this.newTab(url, { after: id, select: disposition !== 'background-tab', source: 'link' })),
      onContextMenu: (params) => this.pageMenu(id, page, params),
      onFullScreen: () => {
        if (page === this.shown) this.layout();
      },
      onDialog: (asked, signal) => {
        // 窓を見せていない間は押す人がいないので、箱を出さずに hanectl の答えを待つ。
        if (headless) return;
        const confirm = asked.kind === 'confirm';
        void dialog
          .showMessageBox(this.window, {
            message: asked.message,
            detail: permissionSite(page.webContents.getURL()) ?? undefined,
            buttons: confirm ? ['OK', 'キャンセル'] : ['OK'],
            defaultId: 0,
            cancelId: confirm ? 1 : 0,
            signal,
          })
          .then((result) => asked.answer(result.response === 0));
      },
    });
    this.contents.set(id, { kind: 'live', page });
    // 眠りから起こす復元の移動は、訪問として数えない。
    let skipVisit = content?.kind === 'asleep';
    // 打った先がよそへ送り返された（twitter.com → x.com）とき、打ったほうでも補えるように、移り始めのアドレスを控える。
    let startedURL: string | undefined;
    page.webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) startedURL = details.url;
    });
    page.webContents.on('did-navigate-in-page', () => this.scheduleSave());
    page.webContents.on('did-navigate', (_e, url) => {
      this.scheduleSave();
      if (skipVisit) {
        skipVisit = false;
        return;
      }
      const source = this.visitSources.get(id) ?? 'other';
      // 打ったときだけ。リンクの送り返し（短縮 URL など）まで残すと、履歴が通り道で埋まる。
      if (source === 'typed' && startedURL && startedURL !== url) this.hooks.history.recordVisit(startedURL, source);
      this.hooks.history.recordVisit(url, source);
      this.visitSources.delete(id);
    });
    page.webContents.on('found-in-page', (_e, result) => {
      if (page !== this.shown || !this.find.open) return;
      this.find.matches = result.matches;
      this.find.active = result.activeMatchOrdinal;
      this.emit();
    });
    // 開けなかったとき、次のリンクの移動を打ったものと数えないように。
    page.webContents.on('did-fail-load', () => this.visitSources.delete(id));
    // 裏で開いたページも、見ないまま置かれていれば眠らせる対象にする。
    this.lastShown.set(id, Date.now());
    if (content?.kind === 'asleep') void page.restore(content.entries, content.index);
    return page;
  }

  /** ページの控え。まっさらなタブや、行き先のないページはなし。 */
  private savedTab(id: string): SavedTab | undefined {
    const content = this.contents.get(id);
    if (content?.kind === 'asleep') {
      const { kind: _, ...saved } = content;
      return saved;
    }
    if (content?.kind !== 'live') return undefined;
    const info = content.page.info();
    const history = content.page.history();
    return history.entries.length > 0 ? { ...history, title: info.title, url: info.url, favicon: info.favicon } : undefined;
  }

  /** 閉じるページの控えを取っておく。 */
  private remember(id: string): void {
    const saved = this.savedTab(id);
    if (!saved) return;
    const groupId = this.store.groupOf(id);
    const index = groupId === undefined ? 0 : this.store.tabs.filter((t) => t.groupId === groupId).findIndex((t) => t.id === id);
    this.closedTabs.push({ saved, groupId, index, bookmarkId: this.store.bookmarkOfPage(id)?.id });
    if (this.closedTabs.length > closedTabLimit) this.closedTabs.shift();
  }

  /** 生きているページと、それを描いているプロセス。無駄遣いを測るために使う（main/waste.ts）。 */
  livePages(): { id: string; title: string; pids: number[]; shown: boolean }[] {
    return [...this.contents].flatMap(([id, content]) => {
      if (content.kind !== 'live' || content.page.webContents.isDestroyed()) return [];
      const wc = content.page.webContents;
      return [{ id, title: wc.getTitle() || wc.getURL(), pids: processIds(wc), shown: content.page === this.shown }];
    });
  }

  /** 今この窓に出しているページのプロセス（別のサイトの iframe のものも）。眠らせても返らないプロセスを数えないために使う。 */
  shownProcessIds(): number[] {
    return this.shown ? processIds(this.shown.webContents) : [];
  }

  /**
   * しばらく画面に出していないページを眠らせ、履歴だけ残してプロセスを返す。いつ眠らせるかは shared/sleep.ts。
   * 読み込み中のもの、音を出しているもの、カメラや画面を使っているものは眠らせない。
   * 残したページを次に見直すまでの時間を返す（残したものがなければ undefined）。
   */
  sleepIdlePages(activePids: ReadonlySet<number>, memoryOf: (pid: number) => number | undefined): number | undefined {
    const now = Date.now();
    let next: number | undefined;
    for (const [id, content] of this.contents) {
      if (content.kind !== 'live' || content.page === this.shown) continue;
      const shown = this.lastShown.get(id);
      if (shown === undefined) continue;
      const wc = content.page.webContents;
      // いずれかの窓で見えているページと共にしているプロセスは、眠らせてもメモリが返らないので数えない。
      const memory = () =>
        pageBytes(
          processIds(wc)
            .filter((pid) => !activePids.has(pid))
            .map(memoryOf)
            .filter((bytes) => bytes !== undefined),
        );
      const saved = shouldSleep(now - shown, memory, sleepDelays) && !wc.isLoading() && !wc.isCurrentlyAudible() && !wc.isBeingCaptured() ? this.savedTab(id) : undefined;
      if (!saved) {
        next = Math.min(next ?? Infinity, nextSleepCheck(now - shown, sleepDelays));
        continue;
      }
      this.contents.set(id, { kind: 'asleep', ...saved });
      this.lastShown.delete(id);
      content.page.destroy();
      // ブックマークから移っていた印などは生きているページから出しているので、眠らせたら画面も描き直す。
      this.emit();
    }
    return next;
  }

  private dropContent(id: string): void {
    this.lastShown.delete(id);
    this.visitSources.delete(id);
    const content = this.contents.get(id);
    this.contents.delete(id);
    if (content?.kind !== 'live') return;
    if (this.shown === content.page) {
      this.window.contentView.removeChildView(content.page.view);
      this.shown = undefined;
      this.layout();
    }
    content.page.destroy();
  }

  /** 組を出し替えたあと。一枚もタブがない組なら、空のタブを開く。 */
  private afterGroupChange(): void {
    if (this.store.selectedId() === undefined) this.newTab();
    else this.afterSelection();
  }

  private afterSelection(): void {
    this.showSelected();
    this.hooks.sleepIdle();
    this.changed();
  }

  /** 選んでいるタブのページだけを窓に置く。まっさらなタブは ui が中身を描く。 */
  private showSelected(): void {
    const id = this.store.selectedId();
    const content = id === undefined ? undefined : this.contents.get(id);
    const page = id !== undefined && content && content.kind !== 'blank' ? this.livePage(id) : undefined;
    if (page === this.shown) return;
    if (this.shown) {
      // 全画面のページから離れたら全画面も解く。残すと、窓だけが全画面のまま、ページは裏で全画面のつもりでいる。
      if (this.shown.fullScreen) void this.shown.webContents.executeJavaScript('document.exitFullscreen()').catch(() => {});
      if (this.find.open) this.shown.webContents.stopFindInPage('clearSelection');
      this.window.contentView.removeChildView(this.shown.view);
      const shownId = this.pageIdOf(this.shown);
      if (shownId !== undefined) this.lastShown.set(shownId, Date.now());
    }
    this.shown = page;
    // 出している間は外れてからの時間を数えない。
    if (id !== undefined && page) this.lastShown.delete(id);
    this.layout();
    if (this.find.open) this.runFind(true, true);
    if (page) {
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

  /** ページを置く枠。帯の高さがまだ分からない間は大きさを持たせず、ページで画面を覆わない。全画面のページは窓いっぱい。 */
  get pageRect(): Rect {
    const [width, height] = this.window.getContentSize() as [number, number];
    if (this.shown?.fullScreen) return { x: 0, y: 0, width, height };
    if (this.chromeHeight === 0) return { x: 0, y: 0, width: 0, height: 0 };
    return { x: 0, y: this.chromeHeight, width, height: Math.max(0, height - this.chromeHeight) };
  }

  /**
   * ページを出している間は、画面を上の帯の高さまで縮める。透けた画面を窓いっぱいに敷いておくと、
   * GPU がその大きさの絵を窓ごとに抱え続ける（窓一枚で 15〜26MB ほど）。ページに重なるものを出す間と、
   * まっさらなタブ（画面が中身を描く）の間だけ窓いっぱいにする。ページが全画面の間は帯を出さない。
   */
  private layout(): void {
    const [width, height] = this.window.getContentSize() as [number, number];
    const full = this.overlay || !this.shown || this.chromeHeight === 0;
    this.ui.setBounds({ x: 0, y: 0, width, height: full ? height : this.shown?.fullScreen ? 0 : this.chromeHeight });
    this.shown?.view.setBounds(this.pageRect);
  }

  /** 窓が前にいるあいだ、選んでいるページを「見ているページ」として履歴へ伝える。変わったときにだけ呼ばれる。 */
  private viewingChanged(): void {
    if (this.window.isDestroyed() || !this.window.isFocused()) return;
    this.hooks.history.view(this.selectedPage()?.info().url || undefined);
  }

  /** 外から（画面のロック解除など）見ているページを数え直させる。 */
  refreshViewing(): void {
    this.viewingChanged();
  }

  private changed(): void {
    this.viewingChanged();
    this.emit();
    this.scheduleSave();
  }

  /** 待っている間に変化が続いても先へ延ばさない。延ばすと、変わり続けるページがあるあいだ一度も書かれない。 */
  private scheduleSave(): void {
    if (this.saveTimer) return;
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

/** フラグメントと末尾の / を除いて同じ行き先か。 */
function sameDestination(a: string, b: string): boolean {
  const normalize = (url: string) => url.replace(/#.*$/, '').replace(/\/$/, '');
  return normalize(a) === normalize(b);
}

/** ページを描いているプロセス。別のサイトの iframe は別のプロセスになる。 */
function processIds(wc: WebContents): number[] {
  return [...new Set([wc.getOSProcessId(), ...wc.mainFrame.framesInSubtree.map((frame) => frame.osProcessId)])];
}
