// タブの並びと組、窓ごとの選択。Electron に依らない純粋な状態で、プロファイルに一つ持つ。
//
// ページは三つの置き場に分かれる。普通のタブ（tabs）、組の固定のブックマークから開いたページ（pinnedPages）、
// どの組でも並ぶブックマークから開いたページ（窓ごとの sharedPages）。ブックマークのページは閉じてもブックマークが残る。
// どの組でも並ぶもののページを窓ごとに分けるのは、一枚のページは一枚の窓にしか載せられないため。
// 普通のタブは全部の組を通した一列に並べ、バーには窓が映している組のものだけを出す。組に入っていないタブ（グループなし）は
// UNGROUPED の置き場に入る。groups には入らないが、組と同じく映したり固定を持ったりできる。
// 窓はどれか一つの組を映し、一つの組を映すのは一枚の窓だけ。選択は窓ごと・組ごとに覚え、
// その窓のその組で見えているページ（組の普通のタブか、その組で並ぶブックマークのページ）だけを指す。
import { BookmarkStore, type Bookmark } from './bookmarks.ts';

/** 組に入っていないタブの置き場。ブックマークの groupId がこれなら、グループなしの固定。 */
export const UNGROUPED = '';

export interface Group {
  id: string;
  name: string;
  /** 名前をバーに並べて一押しで移れるようにするか。並べない組は切り替えの一覧から選ぶ。 */
  showsInBar: boolean;
}

export interface TabEntry {
  id: string;
  groupId: string;
}

export interface WindowData {
  id: string;
  groupId: string;
  selectedByGroup: Record<string, string>;
  /** どの組でも並ぶブックマークの id から、この窓でそこから開いたページの id。 */
  sharedPages: Record<string, string>;
}

export interface TabStoreData {
  groups: Group[];
  tabs: TabEntry[];
  /** 組の固定のブックマークの id から、そこから開いたページの id。 */
  pinnedPages?: Record<string, string>;
  windows?: WindowData[];
  /** 窓が一枚だった頃の形。読むときに windows へ移す。 */
  currentGroupId?: string;
  selectedByGroup?: Record<string, string>;
  bookmarkPages?: Record<string, string>;
}

/** 窓が一枚だった頃の控えを読み替えたときの、その窓の id。 */
export const LEGACY_WINDOW = 'main';

const NEW_GROUP_NAME = '新しいグループ';

interface WindowState {
  groupId: string;
  selectedByGroup: Map<string, string>;
  sharedPages: Map<string, string>;
}

export class TabStore {
  groups: Group[];
  tabs: TabEntry[];
  readonly bookmarks: BookmarkStore;
  private pinnedPages: Map<string, string>;
  private windows = new Map<string, WindowState>();

  constructor(data: TabStoreData, bookmarks = new BookmarkStore()) {
    this.bookmarks = bookmarks;
    data = fromSingleWindow(withoutStandInGroup(data, bookmarks), bookmarks);
    this.groups = data.groups.map((g) => ({ ...g, showsInBar: g.showsInBar ?? false }));
    this.tabs = data.tabs.filter((t) => this.hasGroup(t.groupId)).map((t) => ({ ...t }));
    this.pinnedPages = new Map(Object.entries(data.pinnedPages ?? {}).filter(([b]) => bookmarks.get(b)?.groupId !== undefined));
    for (const w of data.windows ?? []) {
      // 二枚の窓が同じ組を映す形で控えてあれば、後の窓は空いている組へ移す。
      const groupId = this.hasGroup(w.groupId) && this.shownBy(w.groupId) === undefined ? w.groupId : this.freeGroup();
      const sharedPages = new Map(Object.entries(w.sharedPages).filter(([b]) => bookmarks.get(b) && bookmarks.get(b)!.groupId === undefined));
      this.windows.set(w.id, { groupId, selectedByGroup: new Map(Object.entries(w.selectedByGroup)), sharedPages });
    }
    this.repairSelection();
  }

  static empty(bookmarks?: BookmarkStore): TabStore {
    return new TabStore({ groups: [], tabs: [] }, bookmarks);
  }

  toJSON(): TabStoreData {
    return {
      groups: this.groups,
      tabs: this.tabs,
      pinnedPages: Object.fromEntries(this.pinnedPages),
      windows: [...this.windows].map(([id, w]) => ({
        id,
        groupId: w.groupId,
        selectedByGroup: Object.fromEntries(w.selectedByGroup),
        sharedPages: Object.fromEntries(w.sharedPages),
      })),
    };
  }

  // MARK: 窓

  windowIds(): string[] {
    return [...this.windows.keys()];
  }

  /**
   * 窓を開き、その窓の窓口を返す。groupId を指してほかの窓が映していなければその組を、
   * そうでなければ映されていない組の一つ目を、どれも映されていれば新しい組を作って映す。開いている窓なら、その窓口を返すだけ。
   */
  openWindow(id: string, groupId?: string): WindowTabs {
    if (!this.windows.has(id)) {
      const wanted = groupId !== undefined && this.hasGroup(groupId) && this.shownBy(groupId) === undefined ? groupId : this.freeGroup();
      this.windows.set(id, { groupId: wanted, selectedByGroup: new Map(), sharedPages: new Map() });
      this.repairSelection();
    }
    return new WindowTabs(this, id);
  }

  /** 窓を閉じる。どの組でも並ぶブックマークから開いていたページは結びつきを解き、その id を返す（閉じるのは呼ぶ側）。 */
  closeWindow(id: string): string[] {
    const w = this.windows.get(id);
    if (!w) return [];
    this.windows.delete(id);
    return [...w.sharedPages.values()];
  }

  /** 窓の並びを ids の順にする（控えの順で戻すので、前の窓を先にしておく）。ids にない窓は後ろに残す。 */
  orderWindows(ids: string[]): void {
    const order = [...ids.filter((id) => this.windows.has(id)), ...[...this.windows.keys()].filter((id) => !ids.includes(id))];
    this.windows = new Map(order.map((id) => [id, this.windows.get(id)!]));
  }

  view(id: string): WindowTabs {
    if (!this.windows.has(id)) throw new Error(`窓 ${id} は開いていない`);
    return new WindowTabs(this, id);
  }

  /** その組を映している窓。 */
  shownBy(groupId: string): string | undefined {
    for (const [id, w] of this.windows) if (w.groupId === groupId) return id;
    return undefined;
  }

  /** そのページを出せる窓。普通のタブと組の固定のページは組を映している窓、どの組でも並ぶもののページは開いた窓。 */
  windowOfPage(pageId: string): string | undefined {
    const groupId = this.groupOf(pageId) ?? this.bookmarkOfPage(pageId)?.groupId;
    if (groupId !== undefined) return this.shownBy(groupId);
    for (const [id, w] of this.windows) if ([...w.sharedPages.values()].includes(pageId)) return id;
    return undefined;
  }

  // MARK: 読む

  /** その置き場の普通のタブ。 */
  tabsIn(groupId: string): TabEntry[] {
    return this.tabs.filter((t) => t.groupId === groupId);
  }

  groupOf(tabId: string): string | undefined {
    return this.tabs.find((t) => t.id === tabId)?.groupId;
  }

  bookmarkOfPage(pageId: string): Bookmark | undefined {
    for (const [bookmarkId, id] of this.bookmarkPageEntries()) if (id === pageId) return this.bookmarks.get(bookmarkId);
    return undefined;
  }

  /** ページを持っているもの全部の id（普通のタブとブックマークのページ）。 */
  allPageIds(): string[] {
    return [...this.tabs.map((t) => t.id), ...this.bookmarkPageEntries().map(([, id]) => id)];
  }

  // MARK: 窓をまたぐ操作

  /** ページを閉じる。普通のタブなら並びから外し、ブックマークのページならブックマークとの結びつきを解く。 */
  close(id: string): void {
    const index = this.tabs.findIndex((t) => t.id === id);
    if (index >= 0) {
      const { groupId } = this.tabs[index]!;
      const siblings = this.tabsIn(groupId);
      const position = siblings.findIndex((t) => t.id === id);
      this.tabs.splice(index, 1);
      for (const w of this.windows.values()) {
        if (w.selectedByGroup.get(groupId) !== id) continue;
        const next = siblings[position + 1] ?? siblings[position - 1];
        if (next) w.selectedByGroup.set(groupId, next.id);
        else w.selectedByGroup.delete(groupId);
      }
    }
    for (const [bookmarkId, pageId] of this.pinnedPages) if (pageId === id) this.pinnedPages.delete(bookmarkId);
    for (const w of this.windows.values()) for (const [bookmarkId, pageId] of w.sharedPages) if (pageId === id) w.sharedPages.delete(bookmarkId);
    this.repairSelection();
  }

  /** 組の中で、タブを toIndex 番目（組の中での位置）へ動かす。 */
  move(id: string, toIndex: number): void {
    const entry = this.tabs.find((t) => t.id === id);
    if (!entry) return;
    const others = this.tabs.filter((t) => t !== entry);
    const siblings = others.filter((t) => t.groupId === entry.groupId);
    const target = siblings[Math.max(0, toIndex)];
    const last = siblings.at(-1);
    const at = target ? others.indexOf(target) : last ? others.indexOf(last) + 1 : others.length;
    others.splice(at, 0, entry);
    this.tabs = others;
  }

  /**
   * ブックマークを消す。開いていたページは普通のタブとして残す。組の固定ならその組へ、どの組でも並ぶものなら
   * 開いていた窓が映している組へ入れる。from の窓のページは before のタブの前（省くと末尾）に置き、その id を返す。
   */
  removeBookmark(bookmarkId: string, from?: string, before?: string): string | undefined {
    const bookmark = this.bookmarks.remove(bookmarkId);
    if (!bookmark) return undefined;
    let kept: string | undefined;
    const pinned = this.pinnedPages.get(bookmarkId);
    this.pinnedPages.delete(bookmarkId);
    if (pinned !== undefined) {
      const groupId = this.hasGroup(bookmark.groupId!) ? bookmark.groupId! : this.windows.get(from ?? '')?.groupId ?? UNGROUPED;
      this.insertTab(pinned, groupId, before);
      kept = pinned;
    }
    for (const [windowId, w] of this.windows) {
      const pageId = w.sharedPages.get(bookmarkId);
      if (pageId === undefined) continue;
      w.sharedPages.delete(bookmarkId);
      this.insertTab(pageId, w.groupId, windowId === from ? before : undefined);
      if (windowId === from) kept = pageId;
    }
    this.repairSelection();
    return kept;
  }

  /**
   * ブックマークの置き場と並びを変える（groupId を省くとどの組でも並ぶもの）。開いているページはブックマークについていく。
   * 組の固定からどの組でも並ぶものに変えたら、ページはその組を映している窓（なければ from の窓）のものになる。
   * 逆に組の固定にしたら、from の窓のページを固定のページにし、ほかの窓のページは普通のタブにして残す。
   */
  moveBookmark(bookmarkId: string, groupId: string | undefined, from?: string, before?: string): void {
    const bookmark = this.bookmarks.get(bookmarkId);
    if (!bookmark || (groupId !== undefined && !this.hasGroup(groupId))) return;
    const wasPinned = bookmark.groupId;
    this.bookmarks.move(bookmarkId, groupId, before);
    if (wasPinned !== undefined && groupId === undefined) {
      const pageId = this.pinnedPages.get(bookmarkId);
      this.pinnedPages.delete(bookmarkId);
      const owner = this.windows.get(this.shownBy(wasPinned) ?? from ?? '');
      if (pageId !== undefined && owner) owner.sharedPages.set(bookmarkId, pageId);
    } else if (wasPinned === undefined && groupId !== undefined) {
      for (const [windowId, w] of this.windows) {
        const pageId = w.sharedPages.get(bookmarkId);
        if (pageId === undefined) continue;
        w.sharedPages.delete(bookmarkId);
        if (windowId === from) this.pinnedPages.set(bookmarkId, pageId);
        else this.insertTab(pageId, w.groupId);
      }
    }
    this.repairSelection();
  }

  /** 組を作るだけで、どの窓にも映さない。 */
  addGroup(id: string, name: string): void {
    this.groups.push({ id, name, showsInBar: false });
  }

  renameGroup(id: string, name: string): void {
    const group = this.groups.find((g) => g.id === id);
    if (group) group.name = name;
  }

  /** 組の並びを変える。before の組の前へ、省くと末尾へ。バーに並べた名前もこの順に出る。 */
  moveGroup(id: string, before?: string): void {
    const group = this.groups.find((g) => g.id === id);
    if (!group || id === before) return;
    const others = this.groups.filter((g) => g !== group);
    const at = before === undefined ? -1 : others.findIndex((g) => g.id === before);
    others.splice(at < 0 ? others.length : at, 0, group);
    this.groups = others;
  }

  setShowsInBar(id: string, shows: boolean): void {
    const group = this.groups.find((g) => g.id === id);
    if (group) group.showsInBar = shows;
  }

  /**
   * 組を解く。中のタブは閉じずにグループなしの後ろへ移し、組の固定もグループなしの固定にする。
   * 映していた窓は、グループなしが空いていればそれを、そうでなければ空いている組を映す。
   */
  removeGroup(id: string): void {
    if (!this.groups.some((g) => g.id === id)) return;
    const moved = this.tabsIn(id);
    this.tabs = [...this.tabs.filter((t) => t.groupId !== id), ...moved.map((t) => ({ id: t.id, groupId: UNGROUPED }))];
    this.groups = this.groups.filter((g) => g.id !== id);
    this.bookmarks.ungroup(new Set([id]));
    for (const w of this.windows.values()) {
      const selected = w.selectedByGroup.get(id);
      w.selectedByGroup.delete(id);
      if (w.groupId !== id) continue;
      w.groupId = this.shownBy(UNGROUPED) === undefined ? UNGROUPED : this.freeGroup();
      if (selected !== undefined && w.groupId === UNGROUPED) w.selectedByGroup.set(UNGROUPED, selected);
    }
    this.repairSelection();
  }

  // MARK: WindowTabs から使う

  /** @internal */
  windowState(id: string): WindowState {
    return this.windows.get(id)!;
  }

  /** @internal */
  pinnedPageOf(bookmarkId: string): string | undefined {
    return this.pinnedPages.get(bookmarkId);
  }

  /** @internal */
  setPinnedPage(bookmarkId: string, pageId: string): void {
    this.pinnedPages.set(bookmarkId, pageId);
  }

  /** @internal */
  hasGroup(id: string): boolean {
    return id === UNGROUPED || this.groups.some((g) => g.id === id);
  }

  /** @internal ページがその窓のその組で見えているか。その組の普通のタブか、その組で並ぶブックマークのページ。 */
  isVisible(pageId: string, groupId: string, w: WindowState): boolean {
    if (this.tabs.some((t) => t.id === pageId && t.groupId === groupId)) return true;
    for (const [bookmarkId, id] of this.pinnedPages) if (id === pageId) return this.bookmarks.get(bookmarkId)?.groupId === groupId;
    return [...w.sharedPages.values()].includes(pageId);
  }

  /** @internal 見えなくなったページを指している選択を、その組の最後の普通のタブへ付け替える。 */
  repairSelection(): void {
    for (const w of this.windows.values()) {
      for (const [groupId, pageId] of [...w.selectedByGroup]) {
        if (this.hasGroup(groupId) && this.isVisible(pageId, groupId, w)) continue;
        const last = this.tabs.findLast((t) => t.groupId === groupId);
        if (last && this.hasGroup(groupId)) w.selectedByGroup.set(groupId, last.id);
        else w.selectedByGroup.delete(groupId);
      }
      if (!w.selectedByGroup.has(w.groupId)) {
        const last = this.tabs.findLast((t) => t.groupId === w.groupId);
        if (last) w.selectedByGroup.set(w.groupId, last.id);
      }
    }
  }

  /** @internal 映されていない組。グループなし、組の並び順の順に探し、どれも映されていれば新しい組を作る。 */
  freeGroup(): string {
    const free = [UNGROUPED, ...this.groups.map((g) => g.id)].find((id) => this.shownBy(id) === undefined);
    if (free !== undefined) return free;
    const id = crypto.randomUUID();
    this.groups.push({ id, name: NEW_GROUP_NAME, showsInBar: false });
    return id;
  }

  /** @internal 置き場の中で before の前に、省くと末尾に普通のタブを置く。 */
  insertTab(id: string, groupId: string, before?: string): void {
    const anchor = before === undefined ? -1 : this.tabs.findIndex((t) => t.id === before && t.groupId === groupId);
    const last = this.tabs.findLastIndex((t) => t.groupId === groupId);
    this.tabs.splice(anchor >= 0 ? anchor : last < 0 ? this.tabs.length : last + 1, 0, { id, groupId });
  }

  private bookmarkPageEntries(): [string, string][] {
    return [...this.pinnedPages, ...[...this.windows.values()].flatMap((w) => [...w.sharedPages])];
  }
}

/**
 * 窓一枚から見たタブの並び。窓が映している組と、窓ごとの選択を通して TabStore を読み書きする。
 * ほかの窓が映している組へは切り替えない（呼ぶ側が先に shownBy で見て、その窓を前に出す）。
 */
export class WindowTabs {
  readonly store: TabStore;
  readonly windowId: string;

  constructor(store: TabStore, windowId: string) {
    this.store = store;
    this.windowId = windowId;
  }

  private get state(): WindowState {
    return this.store.windowState(this.windowId);
  }

  get groups(): Group[] {
    return this.store.groups;
  }

  get tabs(): TabEntry[] {
    return this.store.tabs;
  }

  get bookmarks(): BookmarkStore {
    return this.store.bookmarks;
  }

  get currentGroupId(): string {
    return this.state.groupId;
  }

  get currentGroup(): Group | undefined {
    return this.store.groups.find((g) => g.id === this.currentGroupId);
  }

  /** ほかの窓が映している組なら、その窓の id。 */
  shownElsewhere(groupId: string): string | undefined {
    const by = this.store.shownBy(groupId);
    return by === this.windowId ? undefined : by;
  }

  // MARK: 読む

  /** 今の組でバーに並べる普通のタブ。 */
  visibleTabs(): TabEntry[] {
    return this.store.tabsIn(this.currentGroupId);
  }

  /** 今の組でバーに並べるブックマーク。どの組でも並ぶものと、今の組の固定。 */
  visibleBookmarks(): { shared: Bookmark[]; pinned: Bookmark[] } {
    return { shared: this.bookmarks.in(undefined), pinned: this.bookmarks.in(this.currentGroupId) };
  }

  selectedId(): string | undefined {
    return this.state.selectedByGroup.get(this.currentGroupId);
  }

  tabsIn(groupId: string): TabEntry[] {
    return this.store.tabsIn(groupId);
  }

  groupOf(tabId: string): string | undefined {
    return this.store.groupOf(tabId);
  }

  /** この窓でそのブックマークから開いているページ。 */
  pageOfBookmark(bookmarkId: string): string | undefined {
    const bookmark = this.bookmarks.get(bookmarkId);
    if (!bookmark) return undefined;
    return bookmark.groupId === undefined ? this.state.sharedPages.get(bookmarkId) : this.store.pinnedPageOf(bookmarkId);
  }

  bookmarkOfPage(pageId: string): Bookmark | undefined {
    return this.store.bookmarkOfPage(pageId);
  }

  // MARK: 普通のタブ

  /** 今の組にタブを足す。after を渡すとその右に、省くと組の末尾に置く。 */
  add(id: string, options: { after?: string; select?: boolean } = {}): void {
    const tabs = this.store.tabs;
    const anchor = options.after === undefined ? -1 : tabs.findIndex((t) => t.id === options.after);
    if (anchor >= 0) tabs.splice(anchor + 1, 0, { id, groupId: this.currentGroupId });
    else this.store.insertTab(id, this.currentGroupId);
    if (options.select ?? true) this.state.selectedByGroup.set(this.currentGroupId, id);
  }

  /** ページを選ぶ。ほかの組の普通のタブなら、その組へ切り替える（ほかの窓が映している組なら何もしない）。 */
  select(id: string): void {
    const groupId = this.groupOf(id);
    if (groupId !== undefined) {
      if (this.shownElsewhere(groupId) !== undefined) return;
      this.state.groupId = groupId;
      this.state.selectedByGroup.set(groupId, id);
    } else if (this.store.isVisible(id, this.currentGroupId, this.state)) {
      this.state.selectedByGroup.set(this.currentGroupId, id);
    }
  }

  close(id: string): void {
    this.store.close(id);
  }

  move(id: string, toIndex: number): void {
    this.store.move(id, toIndex);
  }

  /** バーに見える順のページ。開いているブックマーク（どの組でも並ぶもの、組の固定）、普通のタブの順。 */
  barPages(): string[] {
    const { shared, pinned } = this.visibleBookmarks();
    const open = [...shared, ...pinned].flatMap((b) => this.pageOfBookmark(b.id) ?? []);
    return [...open, ...this.visibleTabs().map((t) => t.id)];
  }

  /** バーに見える順で、選んでいるページから offset だけ先のページを選ぶ（端で回り込む）。 */
  selectRelative(offset: number): void {
    const pages = this.barPages();
    if (pages.length === 0) return;
    const current = pages.indexOf(this.selectedId() ?? '');
    const start = current < 0 ? (offset > 0 ? -1 : 0) : current;
    this.select(pages[(((start + offset) % pages.length) + pages.length) % pages.length]!);
  }

  /**
   * バーの左から n 番目（1 始まり）の項目を使う。ブックマークは開き、タブは選ぶ。9 は常に最後の普通のタブ。
   * 番号を見た目の並びと合わせるため、ブックマークも開いているかによらずタブと同じに数える。
   * ブックマークを開いて新しいページを結びつけたら、その id を返す。
   */
  activateBarItem(n: number, newPageId: string): string | undefined {
    const tabs = this.visibleTabs();
    if (n === 9) {
      const last = tabs.at(-1);
      if (last) this.select(last.id);
      return undefined;
    }
    const { shared, pinned } = this.visibleBookmarks();
    const bookmark = [...shared, ...pinned][n - 1];
    if (bookmark) {
      const opened = this.openBookmark(bookmark.id, newPageId);
      return opened?.created ? opened.pageId : undefined;
    }
    const tab = tabs[n - 1 - shared.length - pinned.length];
    if (tab) this.select(tab.id);
    return undefined;
  }

  /** 閉じたタブを戻す。組の中の index 番目へ置いて選ぶ。組が消えているか、ほかの窓が映していれば今の組の末尾へ。 */
  restoreTab(id: string, groupId: string, index: number): void {
    const group = this.store.hasGroup(groupId) && this.shownElsewhere(groupId) === undefined ? groupId : this.currentGroupId;
    this.state.groupId = group;
    const tabs = this.store.tabs;
    const siblings = this.store.tabsIn(group);
    const target = siblings[group === groupId ? index : siblings.length];
    const last = siblings.at(-1);
    const at = target ? tabs.indexOf(target) : last ? tabs.indexOf(last) + 1 : tabs.length;
    tabs.splice(at, 0, { id, groupId: group });
    this.state.selectedByGroup.set(group, id);
  }

  // MARK: ブックマーク

  /**
   * ブックマークを開く。ページがあればそこへ切り替え、なければ newPageId で結びつける（読み込むのは呼ぶ側）。
   * ほかの組の固定なら、その組を映してから開く。ほかの窓が映している組の固定なら何もしない。
   */
  openBookmark(bookmarkId: string, newPageId: string): { pageId: string; created: boolean } | undefined {
    const bookmark = this.bookmarks.get(bookmarkId);
    if (!bookmark) return undefined;
    const pinned = bookmark.groupId !== undefined && this.store.hasGroup(bookmark.groupId);
    if (pinned) {
      if (this.shownElsewhere(bookmark.groupId!) !== undefined) return undefined;
      this.state.groupId = bookmark.groupId!;
    }
    const existing = this.pageOfBookmark(bookmarkId);
    const pageId = existing ?? newPageId;
    if (bookmark.groupId === undefined) this.state.sharedPages.set(bookmarkId, pageId);
    else this.store.setPinnedPage(bookmarkId, pageId);
    this.state.selectedByGroup.set(this.currentGroupId, pageId);
    return { pageId, created: existing === undefined };
  }

  /** 普通のタブをブックマークにして、ページごとブックマークの側へ移す。組の固定にできるのは今の組だけ。 */
  pin(tabId: string, bookmark: Bookmark, before?: string): boolean {
    if (bookmark.groupId !== undefined && bookmark.groupId !== this.currentGroupId) return false;
    const tabs = this.store.tabs;
    const index = tabs.findIndex((t) => t.id === tabId && t.groupId === this.currentGroupId);
    if (index < 0) return false;
    tabs.splice(index, 1);
    this.bookmarks.add(bookmark, before);
    if (bookmark.groupId === undefined) this.state.sharedPages.set(bookmark.id, tabId);
    else this.store.setPinnedPage(bookmark.id, tabId);
    this.store.repairSelection();
    return true;
  }

  /** ブックマークを消す。開いていたページは普通のタブとして残す（TabStore.removeBookmark）。この窓のページの id を返す。 */
  removeBookmark(bookmarkId: string, before?: string): string | undefined {
    return this.store.removeBookmark(bookmarkId, this.windowId, before);
  }

  moveBookmark(bookmarkId: string, groupId: string | undefined, before?: string): void {
    this.store.moveBookmark(bookmarkId, groupId, this.windowId, before);
  }

  // MARK: 組

  /** 組を作って映す。moving に普通のタブを渡せば、そのタブを連れて移る。 */
  addGroup(id: string, name: string, moving?: string): void {
    this.store.addGroup(id, name);
    if (moving !== undefined && this.groupOf(moving) !== undefined) this.moveToGroup(moving, id, true);
    else this.switchGroup(id);
  }

  renameGroup(id: string, name: string): void {
    this.store.renameGroup(id, name);
  }

  /** 組を映す（UNGROUPED はグループなし）。選択はこの窓でその組を前に選んでいたもの。ほかの窓が映している組なら何もしない。 */
  switchGroup(id: string): void {
    if (!this.store.hasGroup(id) || this.shownElsewhere(id) !== undefined) return;
    this.state.groupId = id;
    this.store.repairSelection();
  }

  /**
   * 普通のタブをほかの置き場の末尾へ移す。following なら移った先を映してそのタブを選ぶ（ほかの窓が映している組なら、ついて行かない）。
   * ついて行かずに今の組で選んでいたタブを移したなら、閉じたときと同じく隣を選ぶ。
   */
  moveToGroup(tabId: string, groupId: string, following = false): void {
    const tabs = this.store.tabs;
    const entry = tabs.find((t) => t.id === tabId);
    if (!entry || entry.groupId === groupId || !this.store.hasGroup(groupId)) return;
    const source = entry.groupId;
    const siblings = this.store.tabsIn(source);
    const position = siblings.indexOf(entry);
    this.store.tabs = [...tabs.filter((t) => t !== entry), { id: tabId, groupId }];
    if (following && this.shownElsewhere(groupId) === undefined) {
      this.state.groupId = groupId;
      this.state.selectedByGroup.set(groupId, tabId);
    } else if (this.state.selectedByGroup.get(source) === tabId) {
      const next = siblings[position + 1] ?? siblings[position - 1];
      if (next) this.state.selectedByGroup.set(source, next.id);
      else this.state.selectedByGroup.delete(source);
    }
    this.store.repairSelection();
  }

  moveGroup(id: string, before?: string): void {
    this.store.moveGroup(id, before);
  }

  setShowsInBar(id: string, shows: boolean): void {
    this.store.setShowsInBar(id, shows);
  }

  removeGroup(id: string): void {
    this.store.removeGroup(id);
  }
}

/** 窓が一枚だった頃の控え（currentGroupId と、ブックマークのページを一つの表で持つ形）を、その窓一枚の形に移す。 */
function fromSingleWindow(data: TabStoreData, bookmarks: BookmarkStore): TabStoreData {
  if (data.windows || data.currentGroupId === undefined) return data;
  const pinnedPages: Record<string, string> = {};
  const sharedPages: Record<string, string> = {};
  for (const [bookmarkId, pageId] of Object.entries(data.bookmarkPages ?? {})) {
    const bookmark = bookmarks.get(bookmarkId);
    if (!bookmark) continue;
    if (bookmark.groupId === undefined) sharedPages[bookmarkId] = pageId;
    else pinnedPages[bookmarkId] = pageId;
  }
  return {
    groups: data.groups,
    tabs: data.tabs,
    pinnedPages,
    windows: [{ id: LEGACY_WINDOW, groupId: data.currentGroupId, selectedByGroup: data.selectedByGroup ?? {}, sharedPages }],
  };
}

/**
 * 組がなかった頃の版は、組に入っていないタブの代わりに「general」という組を一つ作っていた。
 * その形で保存されたもの（組が一つだけで、バーに出すかの印がない）は、グループなしへ戻す。
 */
function withoutStandInGroup(data: TabStoreData, bookmarks: BookmarkStore): TabStoreData {
  const only: { id: string; name: string; showsInBar?: boolean } | undefined = data.groups[0];
  if (!only || data.groups.length > 1 || only.showsInBar !== undefined || only.name !== 'general') return data;
  const key = (id: string) => (id === only.id ? UNGROUPED : id);
  for (const b of bookmarks.bookmarks) if (b.groupId === only.id) b.groupId = UNGROUPED;
  return {
    ...data,
    groups: [],
    tabs: data.tabs.map((t) => ({ ...t, groupId: key(t.groupId) })),
    currentGroupId: data.currentGroupId === undefined ? undefined : key(data.currentGroupId),
    selectedByGroup: Object.fromEntries(Object.entries(data.selectedByGroup ?? {}).map(([g, p]) => [key(g), p])),
    windows: data.windows?.map((w) => ({ ...w, groupId: key(w.groupId), selectedByGroup: Object.fromEntries(Object.entries(w.selectedByGroup).map(([g, p]) => [key(g), p])) })),
  };
}
