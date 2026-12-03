// タブの並びと組、選択。Electron に依らない純粋な状態で、窓ごとに一つ持つ。
// タブは全部の組を通した一列に並べ、バーには今の組のものだけを出す。組ごとに最後に選んだタブを覚える。
export interface Group {
  id: string;
  name: string;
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
}

export class TabStore {
  groups: Group[];
  tabs: TabEntry[];
  currentGroupId: string;
  private selectedByGroup: Map<string, string>;

  constructor(data: TabStoreData) {
    this.groups = data.groups.map((g) => ({ ...g }));
    this.tabs = data.tabs.filter((t) => data.groups.some((g) => g.id === t.groupId)).map((t) => ({ ...t }));
    this.currentGroupId = data.groups.some((g) => g.id === data.currentGroupId) ? data.currentGroupId : data.groups[0]!.id;
    this.selectedByGroup = new Map(
      Object.entries(data.selectedByGroup).filter(([g, t]) => this.tabs.some((x) => x.id === t && x.groupId === g)),
    );
  }

  static empty(newId: () => string, groupName = 'general'): TabStore {
    const id = newId();
    return new TabStore({ groups: [{ id, name: groupName }], tabs: [], currentGroupId: id, selectedByGroup: {} });
  }

  toJSON(): TabStoreData {
    return {
      groups: this.groups,
      tabs: this.tabs,
      currentGroupId: this.currentGroupId,
      selectedByGroup: Object.fromEntries(this.selectedByGroup),
    };
  }

  /** 今の組でバーに並べるタブ。 */
  visibleTabs(): TabEntry[] {
    return this.tabs.filter((t) => t.groupId === this.currentGroupId);
  }

  selectedId(): string | undefined {
    return this.selectedByGroup.get(this.currentGroupId);
  }

  groupOf(tabId: string): string | undefined {
    return this.tabs.find((t) => t.id === tabId)?.groupId;
  }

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

  /** タブを選ぶ。ほかの組のタブなら、その組へ切り替える。 */
  select(id: string): void {
    const groupId = this.groupOf(id);
    if (groupId === undefined) return;
    this.currentGroupId = groupId;
    this.selectedByGroup.set(groupId, id);
  }

  /** タブを閉じる。選んでいたタブなら、同じ組の右隣、なければ左隣を選ぶ。 */
  close(id: string): void {
    const index = this.tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    const { groupId } = this.tabs[index]!;
    const siblings = this.tabs.filter((t) => t.groupId === groupId);
    const position = siblings.findIndex((t) => t.id === id);
    this.tabs.splice(index, 1);
    if (this.selectedByGroup.get(groupId) !== id) return;
    const next = siblings[position + 1] ?? siblings[position - 1];
    if (next) this.selectedByGroup.set(groupId, next.id);
    else this.selectedByGroup.delete(groupId);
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

  /** 組の中で、選んでいるタブから offset だけ先のタブを選ぶ（端で回り込む）。 */
  selectRelative(offset: number): void {
    const visible = this.visibleTabs();
    if (visible.length === 0) return;
    const current = visible.findIndex((t) => t.id === this.selectedId());
    const next = visible[(((current + offset) % visible.length) + visible.length) % visible.length]!;
    this.select(next.id);
  }

  addGroup(id: string, name: string): void {
    this.groups.push({ id, name });
    this.currentGroupId = id;
  }

  renameGroup(id: string, name: string): void {
    const group = this.groups.find((g) => g.id === id);
    if (group) group.name = name;
  }

  switchGroup(id: string): void {
    if (this.groups.some((g) => g.id === id)) this.currentGroupId = id;
  }

  /** 組を消す。中のタブの id を返す（ページを閉じるのは呼ぶ側）。最後の一つは消さない。 */
  removeGroup(id: string): string[] {
    if (this.groups.length <= 1) return [];
    const closed = this.tabs.filter((t) => t.groupId === id).map((t) => t.id);
    this.tabs = this.tabs.filter((t) => t.groupId !== id);
    this.groups = this.groups.filter((g) => g.id !== id);
    this.selectedByGroup.delete(id);
    if (this.currentGroupId === id) this.currentGroupId = this.groups[0]!.id;
    return closed;
  }
}
