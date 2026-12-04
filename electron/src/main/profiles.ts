// プロファイル。ログインの状態（Chromium のセッション）、ブックマーク、閲覧状態を分ける単位で、プロファイル一つに窓は一枚。
// 置き場は <実体の置き場>/profiles/<id>/。一覧と、終えたときに開いていた窓は <実体の置き場>/profiles.json。
import { session as electronSession, type Session } from 'electron';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BookmarkStore, type Bookmark } from '../shared/bookmarks.ts';
import { convertSwift } from '../shared/swiftImport.ts';
import { TabStore } from '../shared/tabs.ts';
import { instance, instanceDir } from './instance.ts';
import { readJSON, writeJSON } from './storage.ts';
import { HistoryFile } from './history/index.ts';
import { Permissions } from './permissions.ts';
import type { HaneWindow, SavedWindow } from './window.ts';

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

const profilesFile = path.join(instanceDir, 'profiles.json');

export class Profile {
  readonly id: string;
  readonly name: string;
  readonly dir: string;
  readonly session: Session;
  readonly bookmarks: BookmarkStore;
  readonly history: HistoryFile;
  readonly permissions: Permissions;
  window: HaneWindow | undefined;
  /** 窓を一度も保存していないとき、Swift 版から引き継いだ組。 */
  private readonly importedWindow: SavedWindow | undefined;

  constructor(info: ProfileInfo) {
    this.id = info.id;
    this.name = info.name;
    this.dir = path.join(instanceDir, 'profiles', info.id);
    this.session = electronSession.fromPartition(info.id === 'default' ? 'persist:default' : `persist:profile-${info.id}`);
    this.history = new HistoryFile(this.dir, info.swiftDir);
    this.permissions = new Permissions(this.file('permissions.json'), () => this.window?.window);
    const saved = readJSON<{ bookmarks: Bookmark[] }>(this.file('bookmarks.json'));
    // Swift 版の置き場があれば、ブックマークと組を読むだけで引き継ぐ。ブックマークは初めて開くときだけ、
    // 組は窓を一度保存するまで（窓を開かずに終えると、組は窓と一緒にしか保存されないため）。
    const windowSaved = existsSync(this.file('session.json'));
    const imported =
      info.swiftDir && (!saved || !windowSaved)
        ? convertSwift(readJSON(path.join(info.swiftDir, 'bookmarks.json')), readJSON(path.join(info.swiftDir, 'session.json')))
        : undefined;
    this.bookmarks = new BookmarkStore(saved?.bookmarks ?? imported?.bookmarks);
    if (imported && !windowSaved && imported.groups.length > 0) {
      const store = new TabStore({ groups: imported.groups, tabs: [], currentGroupId: imported.currentGroupId, selectedByGroup: {} });
      this.importedWindow = { store: store.toJSON(), tabs: {} };
    }
    if (!saved) this.saveBookmarks();
  }

  file(name: string): string {
    return path.join(this.dir, name);
  }

  savedWindow(): SavedWindow | undefined {
    return readJSON<{ window: SavedWindow }>(this.file('session.json'))?.window ?? this.importedWindow;
  }

  saveWindow(data: SavedWindow): void {
    writeJSON(this.file('session.json'), { version: 1, window: data });
  }

  saveBookmarks(): void {
    writeJSON(this.file('bookmarks.json'), { version: 1, bookmarks: this.bookmarks.bookmarks });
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
