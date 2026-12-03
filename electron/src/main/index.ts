// 入口。実体ごとの置き場を決め、プロファイルを読み、終えたときに開いていた窓を戻し、外部操作の口を開く。
import { app, powerMonitor } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAddress } from '../shared/address.ts';
import { enableAdBlock } from './adblock/index.ts';
import { startControlServer } from './control.ts';
import { Downloads } from './downloads.ts';
import { instanceDir, useInstanceDataDir } from './instance.ts';
import { KeyNav } from './keynav/index.ts';
import { installMenu } from './menu.ts';
import { Profile, loadProfiles, saveProfiles, type ProfileInfo } from './profiles.ts';
import { HaneWindow } from './window.ts';

useInstanceDataDir();
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}

/** 前に出た順。先頭が今の窓。 */
const windows: HaneWindow[] = [];
const profiles: Profile[] = [];
let quitting = false;
const keyNav = new KeyNav(path.join(instanceDir, 'settings.json'), () => windows);
const downloads = new Downloads(() => {
  for (const w of windows) w.refresh();
});
/** 起動を終える前に届いたリンク（既定のブラウザとして開かれたとき）。 */
const pendingURLs: string[] = [];

function front(): HaneWindow | undefined {
  return windows[0];
}

function saveProfileList(): void {
  // 終えるときに開いていた窓は、次に起動したとき戻す。
  const open = profiles.filter((p) => p.window).map((p) => p.id);
  saveProfiles(profiles, open.length > 0 || !quitting ? open : []);
}

/** ページのセッションへ、広告ブロック・キー操作・ダウンロードを当てる。ページを読ませる前に呼ぶ。 */
function prepareSession(profile: Profile): void {
  enableAdBlock(profile.session);
  keyNav.attach(profile.session);
  downloads.attach(profile.session);
  profile.session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'preload-passkey.cjs') });
}

/** プロファイルの窓を開く。開いていれば前に出す。 */
function openProfile(profile: Profile): HaneWindow {
  if (profile.window) {
    profile.window.window.focus();
    return profile.window;
  }
  const w = new HaneWindow({ profile, downloads }, profile.savedWindow(), {
    save: (data) => profile.saveWindow(data),
    createProfile,
    history: profile.history.store,
    focused(window) {
      windows.splice(windows.indexOf(window), 1);
      windows.unshift(window);
    },
    closed(window) {
      windows.splice(windows.indexOf(window), 1);
      profile.window = undefined;
      if (!quitting) saveProfileList();
    },
  });
  profile.window = w;
  windows.unshift(w);
  saveProfileList();
  return w;
}

function createProfile(name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  const existing = profiles.find((p) => p.name === trimmed);
  if (existing) {
    openProfile(existing);
    return;
  }
  const profile = new Profile({ id: crypto.randomUUID(), name: trimmed });
  prepareSession(profile);
  profiles.push(profile);
  openProfile(profile);
  rebuildMenu();
}

function rebuildMenu(): void {
  installMenu({
    front,
    windows: () => [...windows],
    profiles: () => profiles.map((p) => ({ name: p.name, open: !!p.window, activate: () => openProfile(p) })),
    newProfile: () => front()?.askProfileName(),
    makeDefaultBrowser: () => {
      app.setAsDefaultProtocolClient('http');
      app.setAsDefaultProtocolClient('https');
    },
  });
}

/** 外から来たリンクを、今の窓の新しいタブで開く。窓がなければ最後に使ったプロファイルの窓を開く。 */
function openExternal(url: string): void {
  const resolved = resolveAddress(url);
  if (!resolved) return;
  const w = front() ?? openProfile(profiles[0]!);
  w.newTab(resolved);
  w.window.focus();
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  if (app.isReady()) openExternal(url);
  else pendingURLs.push(url);
});
app.on('second-instance', () => front()?.window.focus());
app.on('before-quit', () => {
  quitting = true;
  saveProfileList();
  for (const w of windows) w.saveNow();
  for (const p of profiles) p.history.saveNow();
});
app.on('window-all-closed', () => {
  // macOS の作法どおり、窓を全部閉じても終えない。
});
app.on('activate', () => {
  if (windows.length === 0) openProfile(profiles[0]!);
});

void app.whenReady().then(() => {
  const { profiles: infos, lastWindows } = loadProfiles();
  // 引き継ぎは初めて開くときに一度だけなので、どのプロファイルも先に作っておく。
  for (const info of infos as ProfileInfo[]) {
    const profile = new Profile(info);
    prepareSession(profile);
    profiles.push(profile);
  }
  const reopen = lastWindows.map((id) => profiles.find((p) => p.id === id)).filter((p) => p !== undefined);
  for (const profile of (reopen.length > 0 ? reopen : [profiles[0]!]).reverse()) openProfile(profile);
  rebuildMenu();
  for (const url of pendingURLs.splice(0)) openExternal(url);
  const built = JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8')) as { time: string };
  const buildTime = new Date(built.time).toLocaleString('ja-JP');
  // 席を離れている間は見ていた時間を数えない。知らせを受けて切り替えるだけで、タイマーは使わない。
  const away = () => {
    for (const p of profiles) p.history.store.view(undefined);
  };
  const back = () => front()?.refreshViewing();
  powerMonitor.on('lock-screen', away);
  powerMonitor.on('suspend', away);
  powerMonitor.on('unlock-screen', back);
  powerMonitor.on('resume', back);
  startControlServer({ front, buildTime, keyNav });
});
