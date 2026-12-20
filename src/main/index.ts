// 入口。実体ごとの置き場を決め、プロファイルを読み、終えたときに開いていた窓を戻し、外部操作の口を開く。
import { app, powerMonitor, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAddress } from '../shared/address.ts';
import { faviconScheme, parseFaviconSrc } from '../shared/favicon.ts';
import { enableAdBlock } from './adblock/index.ts';
import { startControlServer } from './control.ts';
import { Downloads } from './downloads.ts';
import { headless, instance, instanceDir, useInstanceDataDir } from './instance.ts';
import { KeyNav } from './keynav/index.ts';
import { installMenu } from './menu.ts';
import { Profile, loadProfiles, saveProfiles, type ProfileInfo } from './profiles.ts';
import { makeDefaultBrowser, openSettings } from './settings.ts';
import { Swipe } from './swipe.ts';
import { watchWaste } from './waste.ts';
import { HaneWindow } from './window.ts';

useInstanceDataDir();
// 窓がほかの窓の下に丸ごと隠れると、Chromium はページを隠れたものと扱う。そのとき新しく出したタブのページは、
// 一枚目の絵を出すまで押す・打つ事象を捨てるので、覆われた窓では hanectl の入力も撮影も効かなくなる。
// 起こしたいときだけ起こす口（setBackgroundThrottling、capturePage）では、起こした直後の押す事象も捨てられたので、
// 隠れたかどうかを見るのをやめさせる。代わりに、覆われた窓の選んでいるタブは描き続ける（窓は最小化すれば止まる）。
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'MacWebContentsOcclusion');
// User-Agent は Electron のもの（アプリの名前と Electron の版が入る）のままにする。Chrome と同じ形に書き換えると、
// クライアントヒントに Google Chrome の銘がないのと食い違い、Google のログインが「安全でないブラウザ」と断った（2026-12、Electron 45）。
// 外の道具（chrome-devtools MCP や Playwright）を開発用の実体へつなぐ口。手元のどのプロセスからもつなげるので、普段使いでは開けない。
const debugPort = process.env.HANE_CDP_PORT;
if (debugPort && instance !== 'default') app.commandLine.appendSwitch('remote-debugging-port', debugPort);
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}

/** 前に出た順。先頭が今の窓。 */
const windows: HaneWindow[] = [];
/** 未開のプロファイルは起動時にセッションや履歴を読まず、最初に開くときだけ実体化する。 */
interface ProfileSlot {
  info: ProfileInfo;
  instance?: Profile;
}
const profiles: ProfileSlot[] = [];
let quitting = false;
const keyNav = new KeyNav(path.join(instanceDir, 'settings.json'), () => windows);
const swipe = new Swipe(() => windows);
const downloads = new Downloads(() => {
  for (const w of windows) w.refresh();
});
/** 起動を終える前に届いたリンク（既定のブラウザとして開かれたとき）。 */
const pendingURLs: string[] = [];

function front(): HaneWindow | undefined {
  return windows[0];
}

/** 次に眠らせるかを見直す予約。生きたまま画面から外れているページがある間だけ、一本だけ持つ。 */
let sleepTimer: NodeJS.Timeout | undefined;

function sleepAllIdlePages(): void {
  clearTimeout(sleepTimer);
  sleepTimer = undefined;
  const activePids = new Set(windows.flatMap((w) => w.shownProcessIds()));
  let metrics: Map<number, number> | undefined;
  const memoryOf = (pid: number) => (metrics ??= new Map(app.getAppMetrics().map((m) => [m.pid, m.memory.workingSetSize * 1024]))).get(pid);
  let next: number | undefined;
  for (const w of windows) {
    const wait = w.sleepIdlePages(activePids, memoryOf);
    if (wait !== undefined) next = Math.min(next ?? Infinity, wait);
  }
  // Hane を裏に回したまま別のアプリで過ごしていると、選択も窓の前後も変わらず、眠らせる機会が来ない。
  // 常駐させず、次の期限に一度だけ鳴らす。
  if (next !== undefined) sleepTimer = setTimeout(sleepAllIdlePages, next).unref();
}

function saveProfileList(): void {
  // 終えるときに開いていた窓は、次に起動したとき戻す。
  const open = profiles.filter((p) => p.instance?.window).map((p) => p.info.id);
  saveProfiles(
    profiles.map((p) => p.info),
    open.length > 0 || !quitting ? open : [],
  );
}

function prepareSession(profile: Profile): void {
  profile.permissions.attach(profile.session);
  enableAdBlock(profile.session);
  keyNav.attach(profile.session);
  swipe.attach(profile.session);
  downloads.attach(profile.session);
  profile.session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'preload-passkey.cjs') });
  profile.session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'preload-keepa.cjs') });
  // 例外のスタックを logs に添える。console を溜めるのと同じく、開発用の実体だけ。
  if (instance !== 'default') profile.session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'preload-errors.cjs') });
}

function ensureProfile(slot: ProfileSlot): Profile {
  if (!slot.instance) {
    const profile = new Profile(slot.info);
    prepareSession(profile);
    slot.instance = profile;
  }
  return slot.instance;
}

/** プロファイルの窓を開く。開いていれば前に出す。 */
function openProfile(slot: ProfileSlot): HaneWindow {
  const profile = ensureProfile(slot);
  if (profile.window) {
    reveal(profile.window);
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
    sleepIdle: sleepAllIdlePages,
    showPage(windowId, tabId) {
      const target = windows.find((w) => w.profile.id === windowId);
      if (!target) return;
      reveal(target);
      target.select(tabId);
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
  const existing = profiles.find((p) => p.info.name === trimmed);
  if (existing) {
    openProfile(existing);
    return;
  }
  const slot: ProfileSlot = { info: { id: crypto.randomUUID(), name: trimmed } };
  profiles.push(slot);
  openProfile(slot);
  rebuildMenu();
}

function rebuildMenu(): void {
  installMenu({
    front,
    windows: () => [...windows],
    profiles: () => profiles.map((p) => ({ name: p.info.name, open: !!p.instance?.window, activate: () => openProfile(p) })),
    newProfile: () => front()?.askProfileName(),
    makeDefaultBrowser,
    openSettings: () => openSettings(keyNav),
    keyNav,
  });
}

/** 外から来たリンクを、今の窓の新しいタブで開く。窓がなければ最後に使ったプロファイルの窓を開く。 */
function openExternal(url: string): void {
  const resolved = resolveAddress(url);
  if (!resolved) return;
  const w = front() ?? openProfile(profiles[0]!);
  w.newTab(resolved);
  reveal(w);
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  if (app.isReady()) openExternal(url);
  else pendingURLs.push(url);
});
app.on('second-instance', () => {
  const w = front();
  if (w) reveal(w);
});

/** 前に出す。focus は出していない窓も出すので、窓を出さずに動かしているときは何もしない。 */
function reveal(w: HaneWindow): void {
  if (!headless) w.window.focus();
}
app.on('before-quit', () => {
  quitting = true;
  saveProfileList();
  for (const w of windows) w.saveNow();
  for (const p of profiles) p.instance?.history.saveNow();
});
app.on('window-all-closed', () => {
  // macOS の作法どおり、窓を全部閉じても終えない。
});
app.on('activate', () => {
  if (windows.length === 0) openProfile(profiles[0]!);
});

void app.whenReady().then(() => {
  if (headless) app.dock?.hide();
  const { profiles: infos, lastWindows } = loadProfiles();
  for (const info of infos) profiles.push({ info });
  // 窓まわりの画面が出すアイコンを、その窓のプロファイルのセッションで取ってくる（仕切りと広告ブロックを通す）。
  session.defaultSession.protocol.handle(faviconScheme, (request) => {
    const target = parseFaviconSrc(request.url);
    const profile = target && profiles.find((p) => p.info.id === target.profileId)?.instance;
    return profile ? profile.session.fetch(target.url) : new Response(null, { status: 404 });
  });
  const reopen = lastWindows.map((id) => profiles.find((p) => p.info.id === id)).filter((p) => p !== undefined);
  for (const slot of (reopen.length > 0 ? reopen : [profiles[0]!]).reverse()) openProfile(slot);
  rebuildMenu();
  for (const url of pendingURLs.splice(0)) openExternal(url);
  const built = JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8')) as { time: string };
  const buildTime = new Date(built.time).toLocaleString('ja-JP');
  // 席を離れている間は見ていた時間を数えない。知らせを受けて切り替えるだけで、タイマーは使わない。
  const away = () => {
    for (const p of profiles) p.instance?.history.store.view(undefined);
  };
  const back = () => {
    front()?.refreshViewing();
    sleepAllIdlePages();
  };
  powerMonitor.on('lock-screen', away);
  powerMonitor.on('suspend', away);
  powerMonitor.on('unlock-screen', back);
  powerMonitor.on('resume', back);
  watchWaste(
    () => windows,
    () => {
      for (const w of windows) w.refresh();
    },
  );
  startControlServer({ front, buildTime, keyNav });
});
