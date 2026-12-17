// プロファイル。ログインの状態（Chromium のセッション）、ブックマーク、閲覧状態を分ける単位。
// 組とタブとその中身はプロファイルに一つで、窓は何枚でも開け、それぞれがどれか一つの組を映す（shared/tabs.ts）。
// 置き場は <実体の置き場>/profiles/<id>/。一覧と、終えたときに開いていたプロファイルは <実体の置き場>/profiles.json。
import { session as electronSession, type Session } from 'electron';
import { copyFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BookmarkStore, type Bookmark } from '../shared/bookmarks.ts';
import type { Rect } from '../shared/protocol.ts';
import { convertSwift } from '../shared/swiftImport.ts';
import { TabStore, LEGACY_WINDOW, type TabStoreData } from '../shared/tabs.ts';
import { instance, instanceDir } from './instance.ts';
import { readJSON, writeJSON } from './storage.ts';
import { HistoryFile } from './history/index.ts';
import { Pages, type SavedTab } from './pages.ts';
import { Permissions } from './permissions.ts';
import type { HaneWindow } from './window.ts';

export interface ProfileInfo {
  id: string;
  name: string;
  /** 初めて作るときに引き継ぐ Swift 版のプロファイルの置き場。 */
  swiftDir?: string;
}

interface ProfilesFile {
  profiles: ProfileInfo[];
  lastWindows: string[];
}

/** 閲覧状態の控え（session.json）。版 1 は窓が一枚だった頃の形。 */
type SessionFile =
  | { version: 2; store: TabStoreData; tabs: Record<string, SavedTab>; bounds: Record<string, Rect> }
  | { version: 1; window: { store: TabStoreData; tabs: Record<string, SavedTab>; bounds?: Rect } };

const profilesFile = path.join(instanceDir, 'profiles.json');

export class Profile {
  readonly id: string;
  readonly name: string;
  readonly dir: string;
  readonly session: Session;
  readonly bookmarks: BookmarkStore;
  readonly history: HistoryFile;
  readonly permissions: Permissions;
  readonly store: TabStore;
  readonly pages: Pages;
  /** 開いている窓。前の窓が先。 */
  readonly windows: HaneWindow[] = [];
  /** 窓の id ごとの、最後の位置と大きさ。 */
  private readonly bounds: Record<string, Rect>;
  private saveTimer: NodeJS.Timeout | undefined;

  constructor(info: ProfileInfo) {
    this.id = info.id;
    this.name = info.name;
    this.dir = path.join(instanceDir, 'profiles', info.id);
    this.session = electronSession.fromPartition(info.id === 'default' ? 'persist:default' : `persist:profile-${info.id}`);
    this.history = new HistoryFile(this.dir, info.swiftDir);
    this.permissions = new Permissions(this.file('permissions.json'), () => this.windows[0]?.window);
    const saved = readJSON<{ bookmarks: Bookmark[] }>(this.file('bookmarks.json'));
    // Swift 版の置き場があれば、ブックマークと組を読むだけで引き継ぐ。ブックマークは初めて開くときだけ、
    // 組は閲覧状態を一度保存するまで（窓を開かずに終えると、組は閲覧状態と一緒にしか保存されないため）。
    const sessionSaved = existsSync(this.file('session.json'));
    const imported =
      info.swiftDir && (!saved || !sessionSaved)
        ? convertSwift(readJSON(path.join(info.swiftDir, 'bookmarks.json')), readJSON(path.join(info.swiftDir, 'session.json')))
        : undefined;
    this.bookmarks = new BookmarkStore(saved?.bookmarks ?? imported?.bookmarks);
    if (!saved) this.saveBookmarks();

    const file = readJSON<SessionFile>(this.file('session.json'));
    let data: TabStoreData = { groups: [], tabs: [] };
    let tabs: Record<string, SavedTab> = {};
    this.bounds = {};
    if (file?.version === 2) {
      ({ store: data, tabs } = file);
      this.bounds = file.bounds;
    } else if (file?.version === 1) {
      // 版 2 で書き直すと前の版では読めないので、読み替える前の控えを残す（前の版へ戻すとき、これを session.json に戻す）。
      if (!existsSync(this.file('session-v1.json'))) copyFileSync(this.file('session.json'), this.file('session-v1.json'));
      ({ store: data, tabs } = file.window);
      if (file.window.bounds) this.bounds[LEGACY_WINDOW] = file.window.bounds;
    } else if (imported && imported.groups.length > 0) {
      data = { groups: imported.groups, tabs: [], currentGroupId: imported.currentGroupId, selectedByGroup: {} };
    }
    this.store = new TabStore(data, this.bookmarks);
    this.pages = new Pages(this.session, {
      history: this.history.store,
      owner: (id) => this.windowOf(id),
      changed: () => this.scheduleSave(),
      learnFavicon: (id) => this.learnFavicon(id),
      detach: (page) => {
        for (const w of this.windows) w.detach(page);
      },
    });
    this.pages.restore(this.store.allPageIds(), tabs);
  }

  file(name: string): string {
    return path.join(this.dir, name);
  }

  /** ページの面倒を見る窓。どの窓にも映っていない組のページなら前の窓。 */
  windowOf(pageId: string): HaneWindow | undefined {
    return this.windows.find((w) => w.id === this.store.windowOfPage(pageId)) ?? this.windows[0];
  }

  boundsOf(windowId: string): Rect | undefined {
    return this.bounds[windowId];
  }

  /** 待っている間に変化が続いても先へ延ばさない。延ばすと、変わり続けるページがあるあいだ一度も書かれない。 */
  scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.saveNow(), 1000);
  }

  saveNow(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    for (const w of this.windows) if (!w.window.isDestroyed()) this.bounds[w.id] = w.window.getNormalBounds();
    this.store.orderWindows(this.windows.map((w) => w.id));
    const open = new Set(this.store.windowIds());
    for (const id of Object.keys(this.bounds)) if (!open.has(id)) delete this.bounds[id];
    const file: SessionFile = { version: 2, store: this.store.toJSON(), tabs: this.pages.savedAll(), bounds: this.bounds };
    writeJSON(this.file('session.json'), file);
  }

  saveBookmarks(): void {
    writeJSON(this.file('bookmarks.json'), { version: 1, bookmarks: this.bookmarks.bookmarks });
  }

  /** 組を映している窓の中身と画面を、組やタブの変化に合わせ直す。一つの窓の操作がほかの窓の組を動かすことがあるため。 */
  syncWindows(): void {
    // 先に全部の窓が出さなくなったページを外してから置く。ページは一度に一枚の窓にしか載せられない。
    for (const w of this.windows) w.releaseStale();
    for (const w of this.windows) w.sync();
  }

  /** ブックマークのページが、ブックマークと同じオリジンでアイコンを示したら覚える（開いていないときにも出すため）。 */
  private learnFavicon(pageId: string): void {
    const bookmark = this.store.bookmarkOfPage(pageId);
    const info = this.pages.pageOf(pageId)?.info();
    if (!bookmark || !info?.favicon || info.favicon === bookmark.favicon) return;
    try {
      if (new URL(info.url).origin !== new URL(bookmark.url).origin) return;
    } catch {
      return;
    }
    this.bookmarks.update(bookmark.id, { favicon: info.favicon });
    this.saveBookmarks();
  }
}

/** Swift 版の置き場。普段使いの実体だけが読む。HANE_IMPORT_SWIFT で確かめ用の置き場を指せる。 */
function swiftRoot(): string | undefined {
  return process.env.HANE_IMPORT_SWIFT ?? (instance === 'default' ? path.join(os.homedir(), 'Library', 'Application Support', 'Hane') : undefined);
}

/** プロファイルの一覧を読む。初めてなら既定のものと、Swift 版にあったプロファイルを作る。 */
export function loadProfiles(): { profiles: ProfileInfo[]; lastWindows: string[] } {
  const root = swiftRoot();
  const swift = root
    ? readJSON<{ profiles?: { name: string; dataStore: string }[]; lastWindows?: string[] }>(path.join(root, 'profiles.json'))
    : undefined;
  const swiftDirs = new Map<string, string>(root ? [['default', root]] : []);
  for (const p of swift?.profiles ?? []) swiftDirs.set(p.dataStore.toLowerCase(), path.join(root!, 'profiles', p.name));
  // 引き継ぎ元はプロファイルの一覧に書かず、読むたびに Swift 版の一覧から付け直す（窓を保存するまで組を引き継ぐため）。
  const saved = readJSON<ProfilesFile>(profilesFile);
  if (saved && saved.profiles.length > 0) {
    return { ...saved, profiles: saved.profiles.map((p) => ({ ...p, swiftDir: swiftDirs.get(p.id) })) };
  }
  const profiles: ProfileInfo[] = [{ id: 'default', name: 'default', swiftDir: root }];
  let lastWindows = ['default'];
  for (const p of swift?.profiles ?? []) {
    const id = p.dataStore.toLowerCase();
    profiles.push({ id, name: p.name, swiftDir: swiftDirs.get(id) });
  }
  const opened = (swift?.lastWindows ?? []).map((name) => profiles.find((p) => p.name === name)?.id).filter((id) => id !== undefined);
  if (opened.length > 0) lastWindows = opened;
  return { profiles, lastWindows };
}

export function saveProfiles(profiles: ProfileInfo[], lastWindows: string[]): void {
  writeJSON(profilesFile, { profiles: profiles.map(({ id, name }) => ({ id, name })), lastWindows });
}
