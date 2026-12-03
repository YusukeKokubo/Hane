// 入口。実体ごとの置き場を決め、窓を戻し、外部操作の口を開く。
import { app, session as electronSession } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { startControlServer } from './control.ts';
import { KeyNav } from './keynav/index.ts';
import { instanceDir, useInstanceDataDir } from './instance.ts';
import { installMenu } from './menu.ts';
import { readJSON, writeJSON } from './storage.ts';
import { HaneWindow, type SavedWindow } from './window.ts';

useInstanceDataDir();
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}

const sessionFile = path.join(instanceDir, 'session.json');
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
  const w = new HaneWindow(session, data, {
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
});
app.on('window-all-closed', () => {
  // macOS の作法どおり、窓を全部閉じても終えない。
});
app.on('activate', () => {
  if (windows.length === 0) openWindow();
});

void app.whenReady().then(() => {
  keyNav.attach(electronSession.fromPartition('persist:default'));
  const restored = readJSON<{ windows: SavedWindow[] }>(sessionFile)?.windows ?? [];
  if (restored.length === 0) openWindow();
  for (const data of restored.reverse()) openWindow(data);
  installMenu(front, () => openWindow());
  const buildTime = fs.statSync(__filename).mtime.toLocaleString('ja-JP');
  startControlServer({ front, buildTime, keyNav });
});
