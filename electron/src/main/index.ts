// 入口。実体ごとの置き場を決め、窓を戻し、外部操作の口を開く。
import { app, powerMonitor, session as electronSession } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enableAdBlock } from './adblock/index.ts';
import { BookmarkStore, type Bookmark } from '../shared/bookmarks.ts';
import { convertSwift } from '../shared/swiftImport.ts';
import { TabStore } from '../shared/tabs.ts';
import { startControlServer } from './control.ts';
import { instance, instanceDir, useInstanceDataDir } from './instance.ts';
import { KeyNav } from './keynav/index.ts';
import { HistoryFile } from './history/index.ts';
import { installMenu } from './menu.ts';
import { readJSON, writeJSON } from './storage.ts';
import { HaneWindow, type SavedWindow } from './window.ts';

useInstanceDataDir();
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}

const sessionFile = path.join(instanceDir, 'session.json');
const bookmarksFile = path.join(instanceDir, 'bookmarks.json');
let bookmarks: BookmarkStore;
let history: HistoryFile;
/** 初めて起動したとき、Swift 版から引き継いだ組。最初の窓に入れる。 */
let importedGroups: SavedWindow | undefined;

/**
 * 初めての起動（bookmarks.json がない）なら、Swift 版のブックマークと組を引き継ぐ。
 * 普段使いの実体だけが Swift 版の普段使いのデータを読む。HANE_IMPORT_SWIFT で読む置き場を指せる（確かめ用）。
 */
function loadBookmarks(): void {
  const saved = readJSON<{ bookmarks: Bookmark[] }>(bookmarksFile);
  if (saved) {
    bookmarks = new BookmarkStore(saved.bookmarks);
    return;
  }
  const from =
    process.env.HANE_IMPORT_SWIFT ??
    (instance === 'default' ? path.join(os.homedir(), 'Library', 'Application Support', 'Hane') : undefined);
  const imported = from
    ? convertSwift(readJSON(path.join(from, 'bookmarks.json')), readJSON(path.join(from, 'session.json')))
    : undefined;
  bookmarks = new BookmarkStore(imported?.bookmarks);
  if (imported && imported.groups.length > 0) {
    const store = new TabStore({
      groups: imported.groups,
      tabs: [],
      currentGroupId: imported.currentGroupId ?? imported.groups[0]!.id,
      selectedByGroup: {},
    });
    importedGroups = { store: store.toJSON(), tabs: {} };
  }
  saveBookmarks();
}

function saveBookmarks(): void {
  writeJSON(bookmarksFile, { version: 1, bookmarks: bookmarks.bookmarks });
}
const windows: HaneWindow[] = [];
const saved = new Map<HaneWindow, SavedWindow>();
let quitting = false;
const keyNav = new KeyNav(path.join(instanceDir, 'settings.json'), () => windows);

function writeSession(): void {
  writeJSON(sessionFile, { version: 1, windows: [...saved.values()] });
}

function front(): HaneWindow | undefined {
  return windows[0];
}

function openWindow(data?: SavedWindow): HaneWindow {
  const session = electronSession.fromPartition('persist:default');
  const w = new HaneWindow(session, bookmarks, data, {
    saveBookmarks,
    history: history.store,
    save(windowData) {
      saved.set(w, windowData);
      writeSession();
    },
    focused(window) {
      windows.splice(windows.indexOf(window), 1);
      windows.unshift(window);
    },
    closed(window) {
      windows.splice(windows.indexOf(window), 1);
      // 終えるときに閉じた窓は次に戻すので残す。手で閉じた窓は戻さない。
      if (!quitting) {
        saved.delete(window);
        writeSession();
      }
    },
  });
  windows.unshift(w);
  return w;
}

app.on('second-instance', () => front()?.window.focus());
app.on('before-quit', () => {
  quitting = true;
  for (const w of windows) w.saveNow();
  history.saveNow();
});
app.on('window-all-closed', () => {
  // macOS の作法どおり、窓を全部閉じても終えない。
});
app.on('activate', () => {
  if (windows.length === 0) openWindow();
});

void app.whenReady().then(() => {
  // ページを読ませる前にブロックを効かせる（窓を作るとタブのページが読み込みを始める）。
  enableAdBlock(electronSession.fromPartition('persist:default'));
  loadBookmarks();
  history = new HistoryFile(instanceDir);
  keyNav.attach(electronSession.fromPartition('persist:default'));
  const restored = readJSON<{ windows: SavedWindow[] }>(sessionFile)?.windows ?? [];
  if (restored.length === 0) openWindow(importedGroups);
  for (const data of restored.reverse()) openWindow(data);
  installMenu(front, () => openWindow());
  const buildTime = fs.statSync(__filename).mtime.toLocaleString('ja-JP');
  // 席を離れている間は見ていた時間を数えない。知らせを受けて切り替えるだけで、タイマーは使わない。
  const away = () => history.store.view(undefined);
  const back = () => front()?.refreshViewing();
  powerMonitor.on('lock-screen', away);
  powerMonitor.on('suspend', away);
  powerMonitor.on('unlock-screen', back);
  powerMonitor.on('resume', back);
  startControlServer({ front, buildTime, keyNav, history: history.store });
});
