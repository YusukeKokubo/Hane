// ブックマークの並び。どの組でも並ぶもの（groupId なし）と、組ごとの固定（groupId あり。'' はグループなしの固定）を一列で持つ。
// プロファイルに一つで、窓のタブの並び（TabStore）とは別に保存する。
export interface Bookmark {
  id: string;
  title: string;
  url: string;
  groupId?: string;
  favicon?: string;
}

export class BookmarkStore {
  bookmarks: Bookmark[];

  constructor(bookmarks: Bookmark[] = []) {
    this.bookmarks = bookmarks.map((b) => ({ ...b }));
  }

  get(id: string): Bookmark | undefined {
    return this.bookmarks.find((b) => b.id === id);
  }

  /** groupId を省くと、どの組でも並ぶもの。 */
  in(groupId: string | undefined): Bookmark[] {
    return this.bookmarks.filter((b) => b.groupId === groupId);
  }

  /** 置き場（groupId）の中で before の前に、省くとその置き場の末尾に足す。 */
  add(bookmark: Bookmark, before?: string): void {
    this.insert({ ...bookmark }, before);
  }

  remove(id: string): Bookmark | undefined {
    const index = this.bookmarks.findIndex((b) => b.id === id);
    if (index < 0) return undefined;
    return this.bookmarks.splice(index, 1)[0];
  }

  update(id: string, changes: Partial<Pick<Bookmark, 'title' | 'url' | 'favicon'>>): void {
    const bookmark = this.get(id);
    if (bookmark) Object.assign(bookmark, changes);
  }

  /** 置き場と並びを変える。groupId を undefined にすると、どの組でも並ぶものになる。 */
  move(id: string, groupId: string | undefined, before?: string): void {
    const bookmark = this.remove(id);
    if (!bookmark) return;
    if (groupId === undefined) delete bookmark.groupId;
    else bookmark.groupId = groupId;
    this.insert(bookmark, before);
  }

  /** 解いた組の固定は、グループなし（''）の固定にする（ブックマークは消さない）。 */
  ungroup(groupIds: Set<string>): void {
    for (const b of this.bookmarks) if (b.groupId !== undefined && groupIds.has(b.groupId)) b.groupId = '';
  }

  private insert(bookmark: Bookmark, before?: string): void {
    const anchor = before === undefined ? -1 : this.bookmarks.findIndex((b) => b.id === before && b.groupId === bookmark.groupId);
    if (anchor >= 0) {
      this.bookmarks.splice(anchor, 0, bookmark);
      return;
    }
    const last = this.bookmarks.findLastIndex((b) => b.groupId === bookmark.groupId);
    this.bookmarks.splice(last < 0 ? this.bookmarks.length : last + 1, 0, bookmark);
  }
}
