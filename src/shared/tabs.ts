// タブの並びと組、選択。Electron に依らない純粋な状態で、窓ごとに一つ持つ。
//
// ページは二つの置き場に分かれる。普通のタブ（tabs）と、ブックマークからその場で開いたページ（bookmarkPages）。
// 後者はブックマークに結びつき、閉じてもブックマークは残る。開いていないブックマークはページを持たない。
// 普通のタブは全部の組を通した一列に並べ、バーには今の組のものだけを出す。組に入っていないタブ（グループなし）は
// UNGROUPED の置き場に入る。groups には入らないが、組と同じく出したり固定を持ったりできる。
// ブックマークは、どの組でも並ぶものと、その組を出しているときだけ並ぶ組の固定がある（BookmarkStore）。
// 選択は組ごとに覚え、今の組で見えているページ（その組の普通のタブか、その組で並ぶブックマークのページ）だけを指す。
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

export interface TabStoreData {
  groups: Group[];
  tabs: TabEntry[];
  currentGroupId: string;
  selectedByGroup: Record<string, string>;
  /** ブックマークの id から、そこから開いたページの id。 */
  bookmarkPages?: Record<string, string>;
}

export class TabStore {
  groups: Group[];
  tabs: TabEntry[];
  currentGroupId: string;
  readonly bookmarks: BookmarkStore;
  private selectedByGroup: Map<string, string>;
  private bookmarkPages: Map<string, string>;

  constructor(data: TabStoreData, bookmarks = new BookmarkStore()) {
    this.bookmarks = bookmarks;
    data = withoutStandInGroup(data, bookmarks);
    this.groups = data.groups.map((g) => ({ ...g, showsInBar: g.showsInBar ?? false }));
    this.tabs = data.tabs.filter((t) => this.hasGroup(t.groupId)).map((t) => ({ ...t }));
    this.currentGroupId = this.hasGroup(data.currentGroupId) ? data.currentGroupId : UNGROUPED;
    this.bookmarkPages = new Map(Object.entries(data.bookmarkPages ?? {}).filter(([b]) => bookmarks.get(b)));
    this.selectedByGroup = new Map(Object.entries(data.selectedByGroup));
    this.repairSelection();
  }

  static empty(bookmarks?: BookmarkStore): TabStore {
    return new TabStore({ groups: [], tabs: [], currentGroupId: UNGROUPED, selectedByGroup: {} }, bookmarks);
  }

  toJSON(): TabStoreData {
    return {
      groups: this.groups,
      tabs: this.tabs,
      currentGroupId: this.currentGroupId,
      selectedByGroup: Object.fromEntries(this.selectedByGroup),
      bookmarkPages: Object.fromEntries(this.bookmarkPages),
    };
  }

  // MARK: 読む

  /** 今の組でバーに並べる普通のタブ。 */
  visibleTabs(): TabEntry[] {
    return this.tabs.filter((t) => t.groupId === this.currentGroupId);
  }

  /** 今の組でバーに並べるブックマーク。どの組でも並ぶものと、今の組の固定。 */
  visibleBookmarks(): { shared: Bookmark[]; pinned: Bookmark[] } {
    return { shared: this.bookmarks.in(undefined), pinned: this.bookmarks.in(this.currentGroupId) };
  }

  selectedId(): string | undefined {
    return this.selectedByGroup.get(this.currentGroupId);
  }

  get currentGroup(): Group | undefined {
    return this.groups.find((g) => g.id === this.currentGroupId);
  }

  /** その置き場の普通のタブ。 */
  tabsIn(groupId: string): TabEntry[] {
    return this.tabs.filter((t) => t.groupId === groupId);
  }

  groupOf(tabId: string): string | undefined {
    return this.tabs.find((t) => t.id === tabId)?.groupId;
  }

  pageOfBookmark(bookmarkId: string): string | undefined {
    return this.bookmarkPages.get(bookmarkId);
  }

  bookmarkOfPage(pageId: string): Bookmark | undefined {
    for (const [bookmarkId, id] of this.bookmarkPages) if (id === pageId) return this.bookmarks.get(bookmarkId);
    return undefined;
  }

  /** ページを持っているもの全部の id（普通のタブとブックマークのページ）。 */
  allPageIds(): string[] {
    return [...this.tabs.map((t) => t.id), ...this.bookmarkPages.values()];
  }

  // MARK: 普通のタブ

  /** 今の組にタブを足す。after を渡すとその右に、省くと組の末尾に置く。 */
  add(id: string, options: { after?: string; select?: boolean } = {}): void {
    const entry = { id, groupId: this.currentGroupId };
    const anchor = options.after === undefined ? -1 : this.tabs.findIndex((t) => t.id === options.after);
    if (anchor >= 0) {
      this.tabs.splice(anchor + 1, 0, entry);
    } else {
      const last = this.tabs.findLastIndex((t) => t.groupId === this.currentGroupId);
      this.tabs.splice(last + 1, 0, entry);
    }
    if (options.select ?? true) this.selectedByGroup.set(this.currentGroupId, id);
  }

  /** ページを選ぶ。ほかの組の普通のタブなら、その組へ切り替える。ブックマークのページは openBookmark で選ぶ。 */
  select(id: string): void {
    const groupId = this.groupOf(id);
    if (groupId !== undefined) {
      this.currentGroupId = groupId;
      this.selectedByGroup.set(groupId, id);
    } else if (this.isVisible(id, this.currentGroupId)) {
      this.selectedByGroup.set(this.currentGroupId, id);
    }
  }

  /** ページを閉じる。普通のタブなら並びから外し、ブックマークのページならブックマークとの結びつきを解く。 */
  close(id: string): void {
    const index = this.tabs.findIndex((t) => t.id === id);
    if (index >= 0) {
      const { groupId } = this.tabs[index]!;
      const siblings = this.tabs.filter((t) => t.groupId === groupId);
      const position = siblings.findIndex((t) => t.id === id);
      this.tabs.splice(index, 1);
      if (this.selectedByGroup.get(groupId) === id) {
        const next = siblings[position + 1] ?? siblings[position - 1];
        if (next) this.selectedByGroup.set(groupId, next.id);
        else this.selectedByGroup.delete(groupId);
      }
    }
    for (const [bookmarkId, pageId] of this.bookmarkPages) if (pageId === id) this.bookmarkPages.delete(bookmarkId);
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

  /** バーに見える順のページ。開いているブックマーク（どの組でも並ぶもの、組の固定）、普通のタブの順。 */
  barPages(): string[] {
    const { shared, pinned } = this.visibleBookmarks();
    const open = [...shared, ...pinned].flatMap((b) => this.bookmarkPages.get(b.id) ?? []);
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

  /** 閉じたタブを戻す。組の中の index 番目へ置いて選ぶ。組が消えていれば今の組の末尾へ。 */
  restoreTab(id: string, groupId: string, index: number): void {
    const group = this.hasGroup(groupId) ? groupId : this.currentGroupId;
    this.currentGroupId = group;
    const siblings = this.tabs.filter((t) => t.groupId === group);
    const target = siblings[index];
    const last = siblings.at(-1);
    const at = target ? this.tabs.indexOf(target) : last ? this.tabs.indexOf(last) + 1 : this.tabs.length;
    this.tabs.splice(at, 0, { id, groupId: group });
    this.selectedByGroup.set(group, id);
  }

  // MARK: ブックマーク

  /**
   * ブックマークを開く。ページがあればそこへ切り替え、なければ newPageId で結びつける（読み込むのは呼ぶ側）。
   * ほかの組の固定なら、その組を出してから開く。
   */
  openBookmark(bookmarkId: string, newPageId: string): { pageId: string; created: boolean } | undefined {
    const bookmark = this.bookmarks.get(bookmarkId);
    if (!bookmark) return undefined;
    if (bookmark.groupId !== undefined && this.hasGroup(bookmark.groupId)) this.currentGroupId = bookmark.groupId;
    const existing = this.bookmarkPages.get(bookmarkId);
    const pageId = existing ?? newPageId;
    this.bookmarkPages.set(bookmarkId, pageId);
    this.selectedByGroup.set(this.currentGroupId, pageId);
    return { pageId, created: existing === undefined };
  }

  /** 普通のタブをブックマークにして、ページごとブックマークの側へ移す。組の固定にできるのは今の組だけ。 */
  pin(tabId: string, bookmark: Bookmark, before?: string): boolean {
    if (bookmark.groupId !== undefined && bookmark.groupId !== this.currentGroupId) return false;
    const index = this.tabs.findIndex((t) => t.id === tabId && t.groupId === this.currentGroupId);
    if (index < 0) return false;
    this.tabs.splice(index, 1);
    this.bookmarks.add(bookmark, before);
    this.bookmarkPages.set(bookmark.id, tabId);
    this.repairSelection();
    return true;
  }

  /**
   * ブックマークを消す。開いていたページは普通のタブとして残し、組の固定ならその組へ、
   * どの組でも並ぶものなら今の組へ入れて、before のタブの前（省くと末尾）に置く。残したページの id を返す。
   */
  removeBookmark(bookmarkId: string, before?: string): string | undefined {
    const bookmark = this.bookmarks.remove(bookmarkId);
    if (!bookmark) return undefined;
    const pageId = this.bookmarkPages.get(bookmarkId);
    this.bookmarkPages.delete(bookmarkId);
    if (pageId !== undefined) {
      const groupId = bookmark.groupId !== undefined && this.hasGroup(bookmark.groupId) ? bookmark.groupId : this.currentGroupId;
      const anchor = before === undefined ? -1 : this.tabs.findIndex((t) => t.id === before && t.groupId === groupId);
      const last = this.tabs.findLastIndex((t) => t.groupId === groupId);
      this.tabs.splice(anchor >= 0 ? anchor : last < 0 ? this.tabs.length : last + 1, 0, { id: pageId, groupId });
    }
    this.repairSelection();
    return pageId;
  }

  /** ブックマークの置き場と並びを変える（groupId を省くとどの組でも並ぶもの）。 */
  moveBookmark(bookmarkId: string, groupId: string | undefined, before?: string): void {
    if (groupId !== undefined && !this.hasGroup(groupId)) return;
    this.bookmarks.move(bookmarkId, groupId, before);
    this.repairSelection();
  }

  // MARK: 組

  /** 組を作って出す。moving に普通のタブを渡せば、そのタブを連れて移る。 */
  addGroup(id: string, name: string, moving?: string): void {
    this.groups.push({ id, name, showsInBar: false });
    if (moving !== undefined && this.groupOf(moving) !== undefined) this.moveToGroup(moving, id, true);
    else this.switchGroup(id);
  }

  renameGroup(id: string, name: string): void {
    const group = this.groups.find((g) => g.id === id);
    if (group) group.name = name;
  }

  /** 組を出す（UNGROUPED はグループなし）。選択はその組で前に選んでいたもの。 */
  switchGroup(id: string): void {
    if (this.hasGroup(id)) this.currentGroupId = id;
  }

  /**
   * 普通のタブをほかの置き場の末尾へ移す。following なら移った先を出してそのタブを選ぶ。
   * ついて行かずに今の組で選んでいたタブを移したなら、閉じたときと同じく隣を選ぶ。
   */
  moveToGroup(tabId: string, groupId: string, following = false): void {
    const entry = this.tabs.find((t) => t.id === tabId);
    if (!entry || entry.groupId === groupId || !this.hasGroup(groupId)) return;
    const source = entry.groupId;
    const siblings = this.tabsIn(source);
    const position = siblings.indexOf(entry);
    this.tabs = [...this.tabs.filter((t) => t !== entry), { id: tabId, groupId }];
    if (following) {
      this.currentGroupId = groupId;
      this.selectedByGroup.set(groupId, tabId);
    } else if (this.selectedByGroup.get(source) === tabId) {
      const next = siblings[position + 1] ?? siblings[position - 1];
      if (next) this.selectedByGroup.set(source, next.id);
      else this.selectedByGroup.delete(source);
    }
    this.repairSelection();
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

  /** 組を解く。中のタブは閉じずにグループなしの後ろへ移し、組の固定もグループなしの固定にする。出していた組ならグループなしを出す。 */
  removeGroup(id: string): void {
    if (!this.groups.some((g) => g.id === id)) return;
    const moved = this.tabsIn(id);
    this.tabs = [...this.tabs.filter((t) => t.groupId !== id), ...moved.map((t) => ({ id: t.id, groupId: UNGROUPED }))];
    this.groups = this.groups.filter((g) => g.id !== id);
    this.bookmarks.ungroup(new Set([id]));
    const selected = this.selectedByGroup.get(id);
    this.selectedByGroup.delete(id);
    if (this.currentGroupId === id) {
      this.currentGroupId = UNGROUPED;
      if (selected !== undefined) this.selectedByGroup.set(UNGROUPED, selected);
    }
    this.repairSelection();
  }

  // MARK: 内側

  private hasGroup(id: string): boolean {
    return id === UNGROUPED || this.groups.some((g) => g.id === id);
  }

  /** ページがその組で見えているか。その組の普通のタブか、その組で並ぶブックマークのページ。 */
  private isVisible(pageId: string, groupId: string): boolean {
    if (this.tabs.some((t) => t.id === pageId && t.groupId === groupId)) return true;
    const bookmark = this.bookmarkOfPage(pageId);
    return bookmark !== undefined && (bookmark.groupId === undefined || bookmark.groupId === groupId);
  }

  /** 見えなくなったページを指している選択を、その組の最後の普通のタブへ付け替える。 */
  private repairSelection(): void {
    for (const [groupId, pageId] of [...this.selectedByGroup]) {
      if (this.hasGroup(groupId) && this.isVisible(pageId, groupId)) continue;
      const last = this.tabs.findLast((t) => t.groupId === groupId);
      if (last && this.hasGroup(groupId)) this.selectedByGroup.set(groupId, last.id);
      else this.selectedByGroup.delete(groupId);
    }
  }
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
    currentGroupId: key(data.currentGroupId),
    selectedByGroup: Object.fromEntries(Object.entries(data.selectedByGroup).map(([g, p]) => [key(g), p])),
  };
}
