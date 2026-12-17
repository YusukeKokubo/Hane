// 窓一枚。窓まわりの画面（ui）を窓いっぱいに敷き、選んでいるタブのページを ui が知らせた枠に重ねる。
// 窓はプロファイルの組のどれか一つを映す。タブの並びと中身はプロファイルが持ち（shared/tabs.ts、pages.ts）、窓はそれを読んで出す。
import {
  BaseWindow,
  Menu,
  app,
  clipboard,
  dialog,
  nativeTheme,
  shell,
  type ContextMenuParams,
  WebContentsView,
  type MenuItemConstructorOptions,
  type Result,
  type WebContents,
} from 'electron';
import path from 'node:path';
import { isSearch, resolveAddress, searchURL } from '../shared/address.ts';
import type { Bookmark } from '../shared/bookmarks.ts';
import type { HistoryStore, VisitSource } from '../shared/history.ts';
import { faviconSrc } from '../shared/favicon.ts';
import { makeNewTab } from '../shared/historyNewTab.ts';
import { uiChannel, type BookmarkView, type Rect, type UiCommand, type UiEvent, type UiState } from '../shared/protocol.ts';
import { UNGROUPED, type WindowTabs } from '../shared/tabs.ts';
import { processIds } from './frames.ts';
import { instance, instanceDir, present } from './instance.ts';
import type { Downloads } from './downloads.ts';
import { wasteViews } from './waste.ts';
import { permissionSite } from '../shared/permissions.ts';
import type { Page } from './page.ts';
import type { PageOwner, Pages, SavedTab } from './pages.ts';
import { recordTab, withCause } from './activity.ts';
import { tabRef } from './control/args.ts';
import type { Profile } from './profiles.ts';
import { PasswordFill, type FieldChoice, type FillTarget } from './password/fill.ts';
import { ShareRequests, type ShareableTab } from './share.ts';
import type { Field } from './password/logins.ts';
import { loginFields } from './password/places.ts';
import { fillWorldId } from './password/script.ts';

/** ⌘E で選んだ字を読む world。1Password の world とは分ける。 */
const findWorldId = 1002;
import { createOnePasswordCLI } from './password/source.ts';

export interface WindowHooks {
  createProfile(name: string): void;
  history: HistoryStore;
  focused(window: HaneWindow): void;
  closed(window: HaneWindow): void;
  /** タブ切り替えや窓の出入りを機に、全窓の休眠対象を見直す。 */
  sleepIdle(): void;
  /** そのプロファイルのページを出している窓を前に出して、そのページを選ぶ。 */
  showPage(profileId: string, tabId: string): void;
  /** 窓を前に出す。 */
  reveal(window: HaneWindow): void;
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

export class HaneWindow implements PageOwner {
  readonly id: string;
  readonly window: BaseWindow;
  readonly ui: WebContentsView;
  readonly store: WindowTabs;
  private readonly pages: Pages;
  /** タブバーからページ内検索の帯までの高さ。ui が測って知らせる。0 はまだ知らせが来ていない。 */
  private chromeHeight = 0;
  /** 画面がページより手前に出ているか（一覧やポップオーバーを出している間）。 */
  overlay = false;
  readonly share = new ShareRequests(() => this.emit());
  private readonly password = new PasswordFill(createOnePasswordCLI(), loginFields(path.join(instanceDir, 'login-fields.json')), () => this.emit());
  private shown: Page | undefined;
  private emitQueued = false;
  private readonly closedTabs: ClosedTab[] = [];
  /** ページ内検索。字は窓に一つで、タブを替えたら替えた先のページで探し直す。 */
  private readonly find = { open: false, text: '', active: 0, matches: 0 };

  private readonly hooks: WindowHooks;

  readonly profile: Profile;
  readonly downloads: Downloads;

  /**
   * id の窓を開く。前に開いていた窓なら映していた組を、そうでなければ groupId か空いている組を映す（TabStore.openWindow）。
   * background なら前に出さずに出す。
   */
  constructor(context: { profile: Profile; downloads: Downloads }, id: string, options: { groupId?: string; background?: boolean; bounds?: Rect }, hooks: WindowHooks) {
    this.id = id;
    this.profile = context.profile;
    this.pages = context.profile.pages;
    this.downloads = context.downloads;
    this.hooks = hooks;
    this.store = context.profile.store.openWindow(id, options.groupId);
    if (this.store.selectedId() === undefined) {
      const tab = newId();
      this.pages.addBlank(tab);
      this.store.add(tab);
    }

    this.window = new BaseWindow({
      ...(options.bounds ?? context.profile.boundsOf(id) ?? { width: 1280, height: 860 }),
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
    // Magic Mouse を二本指で払うと届く（マウスの「ページ間をスワイプ」が「2本指でスワイプ」のとき）。
    // 横向きの wheel では移らない。ページには Magic Mouse の一本指の横スクロールとトラックパッドの二本指が同じ wheel で届き、
    // 一本指で移らないようにするには見分けがつかないため。左へ払うと戻る（Chrome と同じ向き）。
    this.window.on('swipe', (_e, direction) => {
      const type = direction === 'left' ? 'back' : direction === 'right' ? 'forward' : undefined;
      const history = this.selectedPage()?.webContents.navigationHistory;
      if (!type || !history || !(type === 'back' ? history.canGoBack() : history.canGoForward())) return;
      this.send({ type: 'swiped', direction: type });
      this.command({ type });
    });
    this.window.on('focus', () => {
      hooks.focused(this);
      this.viewingChanged();
      hooks.sleepIdle();
    });
    this.window.on('blur', () => {
      hooks.history.view(undefined);
      hooks.sleepIdle();
    });
    this.window.on('close', () => {
      // ページはプロファイルのもので、窓を閉じても残る。窓と一緒に壊れないよう外してから閉じる。
      if (this.shown) this.detach(this.shown);
      this.profile.saveNow();
    });
    this.window.on('closed', () => {
      if (!this.ui.webContents.isDestroyed()) this.ui.webContents.close();
      hooks.closed(this);
    });
    this.ui.webContents.ipc.on(uiChannel.command, (_e, command: UiCommand) => this.command(command));
    this.ui.webContents.once('did-finish-load', () => {
      this.emit();
      present(this.window, options.background);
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
          this.pages.addBlank(id, 'bookmark');
          this.store.add(id, { select: false });
          this.command({ type: 'move', id, before: command.before });
          void this.pages.live(id).load(url);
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
      case 'switchGroup': {
        const other = this.elsewhere(command.id);
        if (other) {
          this.hooks.reveal(other);
          break;
        }
        this.store.switchGroup(command.id);
        this.afterGroupChange();
        break;
      }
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
      case 'shareChoose':
        this.share.choose(command.id, command.source, command.audio);
        break;
      case 'openScreenCaptureSettings':
        void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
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
    const groupId = this.store.bookmarks.get(bookmarkId)?.groupId;
    const other = groupId === undefined ? undefined : this.elsewhere(groupId);
    if (other) {
      this.hooks.reveal(other);
      other.openBookmark(bookmarkId);
      return;
    }
    const opened = this.store.openBookmark(bookmarkId, newId());
    if (!opened) return;
    if (opened.created) {
      this.pages.addBlank(opened.pageId, 'bookmark');
      void this.pages.live(opened.pageId).load(this.store.bookmarks.get(bookmarkId)!.url);
    }
    this.afterSelection();
  }

  /** その組をほかの窓が映していれば、その窓。 */
  private elsewhere(groupId: string): HaneWindow | undefined {
    const id = this.store.shownElsewhere(groupId);
    return id === undefined ? undefined : this.profile.windows.find((w) => w.id === id);
  }

  /** 普通のタブをブックマークにする。pinned なら今の組の固定。 */
  pinTab(tabId: string, pinned: boolean, before?: string): void {
    const view = this.pages.view(tabId, this.store.currentGroupId);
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

  /** 選んでいるタブ（id を指せばそのタブ）で開く。タブがなければ足す。打って開くものは検索結果を除いて「打った」と数える。 */
  open(url: string, source: VisitSource = isSearch(url) ? 'other' : 'typed', id = this.store.selectedId()): Page {
    if (id === undefined) return this.newTab(url, { source })!;
    this.pages.setSource(id, source);
    const page = this.pages.live(id);
    void page.load(url);
    if (id === this.store.selectedId()) {
      this.showSelected();
      page.webContents.focus();
    }
    return page;
  }

  /** 今の組にタブを足して選ぶ。url を省くとまっさらなタブ。 */
  newTab(url?: string, options: { after?: string; select?: boolean; source?: VisitSource } = {}): Page | undefined {
    const id = newId();
    this.pages.addBlank(id, options.source);
    this.store.add(id, options);
    let page: Page | undefined;
    if (url) {
      page = this.pages.live(id);
      void page.load(url);
    }
    recordTab('opened', tabRef(id), url ?? '');
    this.afterSelection();
    if (!url && (options.select ?? true)) this.focusAddress();
    return page;
  }

  /** ページを選ぶ。ほかの窓が映している組のタブなら、その窓を前に出してそこで選ぶ。 */
  select(id: string): void {
    const groupId = this.store.groupOf(id);
    const other = groupId === undefined ? undefined : this.elsewhere(groupId);
    if (other) {
      this.hooks.reveal(other);
      other.select(id);
      return;
    }
    this.store.select(id);
    this.afterSelection();
  }

  activateBarItem(n: number): void {
    const created = this.store.activateBarItem(n, newId());
    if (created !== undefined) {
      this.pages.addBlank(created, 'bookmark');
      void this.pages.live(created).load(this.store.bookmarkOfPage(created)!.url);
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
    this.pages.drop(id);
    this.afterSelection();
  }

  /** タブの URL。眠っているタブは覚えている URL、まっさらなタブは空。 */
  private urlOf(id: string): string {
    const content = this.pages.content(id);
    if (content?.kind === 'live') return content.page.webContents.getURL();
    return content?.kind === 'asleep' ? content.url : '';
  }

  selectedPage(): Page | undefined {
    const id = this.store.selectedId();
    return id === undefined ? undefined : this.pages.pageOf(id);
  }

  pageOf(id: string): Page | undefined {
    return this.pages.pageOf(id);
  }

  /** この窓に出せるページなら、そのタブの id。ページはプロファイルのものなので、ほかの窓のページには答えない。 */
  tabIdOf(wc: WebContents): string | undefined {
    const id = this.pages.idOfContents(wc);
    return id !== undefined && this.profile.store.windowOfPage(id) === this.id ? id : undefined;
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
      tabs: this.store.tabs.map((t) => shown(this.pages.view(t.id, t.groupId))),
      bookmarks: { shared: shared.map((b) => shown(this.bookmarkView(b))), pinned: pinned.map((b) => shown(this.bookmarkView(b))) },
      selectedId: this.store.selectedId(),
      selected: selectedId === undefined ? undefined : shown(this.pages.view(selectedId, this.store.groupOf(selectedId) ?? this.store.currentGroupId)),
      canGoBack: selected?.canGoBack ?? false,
      canGoForward: selected?.canGoForward ?? false,
      passwordFill: this.password.view(),
      find: { ...this.find },
      share: this.share.view(),
    };
  }

  /** 画面共有で選べるタブ。同じプロファイルのほかの窓のタブも出す。眠っているタブは描いていないので出さない。 */
  shareableTabs(): ShareableTab[] {
    return this.pages.livePages().map(({ id, page, title }) => ({
      id,
      title,
      favicon: faviconSrc(this.profile.id, page.info().favicon),
      webContents: page.webContents,
    }));
  }

  /** 閉じたタブを開き直す（⌘⇧T）。ブックマークのページだったなら、ブックマークへ結び直す。 */
  reopenClosedTab(): void {
    const closed = this.closedTabs.pop();
    if (!closed) return;
    const id = newId();
    this.pages.addAsleep(id, closed.saved);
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
    this.profile.saveNow();
  }

  // MARK: 中身

  private bookmarkView(bookmark: Bookmark): BookmarkView {
    const pageId = this.store.pageOfBookmark(bookmark.id);
    const info = pageId === undefined ? undefined : this.pages.pageOf(pageId)?.info();
    const away = info && !sameDestination(info.url, bookmark.url) ? info.title || info.url : undefined;
    return { ...bookmark, favicon: bookmark.favicon ?? info?.favicon, pageId, away, loading: info?.loading ?? false };
  }

  private bookmarksChanged(): void {
    this.profile.saveBookmarks();
    this.afterSelection();
  }

  private tabMenu(id: string): void {
    const tab = this.pages.view(id, this.store.currentGroupId);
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
  pageMenu(id: string, page: Page, params: ContextMenuParams): void {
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

  /** ページの中身が変わった（題名、読み込み、眠った）。 */
  pageChanged(): void {
    this.viewingChanged();
    this.emit();
  }

  /** 全画面に入った・出たページが出ていれば、置き直す。 */
  fullScreenChanged(page: Page): void {
    if (page === this.shown) this.layout();
  }

  foundInPage(page: Page, result: Result): void {
    if (page !== this.shown || !this.find.open) return;
    this.find.matches = result.matches;
    this.find.active = result.activeMatchOrdinal;
    this.emit();
  }

  /** 閉じるページの控えを取っておく。 */
  private remember(id: string): void {
    const saved = this.pages.saved(id);
    if (!saved) return;
    const groupId = this.store.groupOf(id);
    const index = groupId === undefined ? 0 : this.store.tabs.filter((t) => t.groupId === groupId).findIndex((t) => t.id === id);
    this.closedTabs.push({ saved, groupId, index, bookmarkId: this.store.bookmarkOfPage(id)?.id });
    if (this.closedTabs.length > closedTabLimit) this.closedTabs.shift();
  }

  /** 今この窓に出しているページ。 */
  shownPage(): Page | undefined {
    return this.shown;
  }

  /** 今この窓に出しているページのプロセス（別のサイトの iframe のものも）。眠らせても返らないプロセスを数えないために使う。 */
  shownProcessIds(): number[] {
    return this.shown ? processIds(this.shown.webContents) : [];
  }

  /** ページを窓から外す（閉じる、窓を閉じる、ほかの窓に出す）。 */
  detach(page: Page): void {
    if (this.shown !== page) return;
    // 全画面のページから離れたら全画面も解く。残すと、窓だけが全画面のまま、ページは裏で全画面のつもりでいる。
    if (page.fullScreen && !page.webContents.isDestroyed()) void page.webContents.executeJavaScript('document.exitFullscreen()').catch(() => {});
    if (this.find.open && !page.webContents.isDestroyed()) page.webContents.stopFindInPage('clearSelection');
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(page.view);
    this.shown = undefined;
    const id = this.pages.idOf(page);
    if (id !== undefined) this.pages.markHidden(id);
    if (!this.window.isDestroyed()) this.layout();
  }

  /** 出しているページがもう選んでいるページでなければ外す。ほかの窓がそのページを置く前に、全部の窓で先に済ませる。 */
  releaseStale(): void {
    const id = this.store.selectedId();
    if (this.shown && (id === undefined || this.pages.pageOf(id) !== this.shown)) this.detach(this.shown);
  }

  /** 組やタブの変化に合わせて、選んでいるページを置き直し、画面へ写しを送る。 */
  sync(): void {
    if (this.window.isDestroyed()) return;
    this.showSelected();
    this.emit();
  }

  /** 組を出し替えたあと。一枚もタブがない組なら、空のタブを開く。 */
  private afterGroupChange(): void {
    if (this.store.selectedId() === undefined) this.newTab();
    else this.afterSelection();
  }

  private afterSelection(): void {
    this.changed();
    this.hooks.sleepIdle();
  }

  /** 選んでいるタブのページだけを窓に置く。まっさらなタブは ui が中身を描く。 */
  private showSelected(): void {
    const id = this.store.selectedId();
    const content = id === undefined ? undefined : this.pages.content(id);
    const page = id !== undefined && content && content.kind !== 'blank' ? this.pages.live(id) : undefined;
    if (page === this.shown) return;
    if (this.shown) this.detach(this.shown);
    this.shown = page;
    // 出している間は外れてからの時間を数えない。
    if (id !== undefined && page) this.pages.markShown(id);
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

  /** 組やタブが変わった。一つの窓の操作がほかの窓の組を動かすこともあるので、プロファイルの窓を全部合わせ直す。 */
  private changed(): void {
    this.profile.syncWindows();
    this.viewingChanged();
    this.profile.scheduleSave();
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
