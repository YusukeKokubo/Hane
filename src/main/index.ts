// 入口。実体ごとの置き場を決め、プロファイルを読み、終えたときに開いていた窓を戻し、外部操作の口を開く。
import { app, powerMonitor, session, webContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAddress } from '../shared/address.ts';
import { faviconScheme, parseFaviconSrc } from '../shared/favicon.ts';
import type { Rect } from '../shared/protocol.ts';
import { enableAdBlock } from './adblock/index.ts';
import { startControlServer } from './control.ts';
import { Downloads } from './downloads.ts';
import { reportUncaughtErrors } from './errors.ts';
import { headless, instance, instanceDir, useInstanceDataDir } from './instance.ts';
import { KeyNav } from './keynav/index.ts';
import { installMenu } from './menu.ts';
import { Profile, loadProfiles, saveProfiles, type ProfileInfo } from './profiles.ts';
import { makeDefaultBrowser, openSettings } from './settings.ts';
import { watchWaste } from './waste.ts';
import { HaneWindow } from './window.ts';

useInstanceDataDir();
reportUncaughtErrors();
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
  const shown = new Set(windows.flatMap((w) => w.shownPage() ?? []));
  const activePids = new Set(windows.flatMap((w) => w.shownProcessIds()));
  let metrics: Map<number, number> | undefined;
  const memoryOf = (pid: number) => (metrics ??= new Map(app.getAppMetrics().map((m) => [m.pid, m.memory.workingSetSize * 1024]))).get(pid);
  let next: number | undefined;
  for (const p of openProfiles()) {
    const wait = p.pages.sleepIdle(shown, activePids, memoryOf);
    if (wait !== undefined) next = Math.min(next ?? Infinity, wait);
  }
  // Hane を裏に回したまま別のアプリで過ごしていると、選択も窓の前後も変わらず、眠らせる機会が来ない。
  // 常駐させず、次の期限に一度だけ鳴らす。
  if (next !== undefined) sleepTimer = setTimeout(sleepAllIdlePages, next).unref();
}

function openProfiles(): Profile[] {
  return profiles.flatMap((p) => p.instance ?? []);
}

function saveProfileList(): void {
  // 終えるときに窓を開いていたプロファイルは、次に起動したとき窓を戻す。
  const open = profiles.filter((p) => p.instance?.windows.length).map((p) => p.info.id);
  saveProfiles(
    profiles.map((p) => p.info),
    open.length > 0 || !quitting ? open : [],
  );
}

function prepareSession(profile: Profile): void {
  profile.permissions.attach(profile.session);
  // 何を映すかは、許したあとに窓の画面で毎回選ばせる（main/share.ts）。
  profile.session.setDisplayMediaRequestHandler((request, callback) => {
    const wc = request.frame && webContents.fromFrame(request.frame);
    const id = wc && profile.pages.idOfContents(wc);
    const window = id ? profile.windowOf(id) : profile.windows[0];
    if (window) window.share.ask(request, callback, window.shareableTabs());
    else callback(null);
  });
  enableAdBlock(profile.session);
  keyNav.attach(profile.session);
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

/**
 * プロファイルの窓を開く。開いていれば前の窓を前に出す。開いていなければ、前に開いていた窓を全部戻す。
 * bounds を指せば、いちばん前に来る窓をそこに置く。
 */
function openProfile(slot: ProfileSlot, bounds?: Rect): HaneWindow {
  const profile = ensureProfile(slot);
  const open = profile.windows[0];
  if (open) {
    reveal(open);
    return open;
  }
  // 控えは前の窓が先なので、後ろから開いて前の窓を最後に（いちばん前に）する。
  const remembered = profile.store.windowIds().reverse();
  if (remembered.length === 0) return openWindow(profile, undefined, { bounds });
  return remembered.map((id, i) => openWindow(profile, id, i === remembered.length - 1 ? { bounds } : {})).at(-1)!;
}

/**
 * プロファイルを切り替える（⌃1〜9）。前の窓を、同じ位置に開いたそのプロファイルの窓で差し替え、前のプロファイルの窓は閉じる。
 * 窓は一つのプロファイルのページしか載せないので、窓のプロファイルを変える代わりに差し替えて、変わったように見せる。
 * 閉じた窓がそのプロファイルの最後の窓なら、組と選択は覚えておかれ、切り替えて戻ると元のまま開く。
 * 切り替える先がもう窓を開いていれば、差し替えずにその窓を前に出す。
 */
function switchProfile(slot: ProfileSlot): void {
  const from = front();
  if (!from || from.profile.id === slot.info.id || slot.instance?.windows.length) {
    openProfile(slot);
    return;
  }
  const w = openProfile(slot, from.window.getBounds());
  // 新しい窓が出てから閉じる。先に閉じると、画面が描けるまでの間に窓が消えて見える。
  w.window.once('show', () => {
    if (!from.window.isDestroyed()) from.window.close();
  });
}

/**
 * 窓を一枚開く。id を省くと新しい窓で、groupId か空いている組を映す。
 * background なら前に出さず、前の窓の順でも後ろに置く（hanectl の前の窓を変えない）。
 */
function openWindow(
  profile: Profile,
  id: string = crypto.randomUUID(),
  options: { groupId?: string; background?: boolean; bounds?: Rect } = {},
): HaneWindow {
  const w = new HaneWindow({ profile, downloads }, id, options, {
    createProfile,
    history: profile.history.store,
    focused(window) {
      for (const list of [windows, profile.windows]) {
        list.splice(list.indexOf(window), 1);
        list.unshift(window);
      }
    },
    closed(window) {
      windows.splice(windows.indexOf(window), 1);
      profile.windows.splice(profile.windows.indexOf(window), 1);
      if (quitting) return;
      // プロファイルの最後の窓は、映していた組と選択を覚えておき、次に開くときに戻す。
      if (profile.windows.length > 0) {
        for (const page of profile.store.closeWindow(window.id)) profile.pages.drop(page);
        profile.syncWindows();
      }
      profile.saveNow();
      if (profile.windows.length === 0) profile.pages.sleepAll();
      saveProfileList();
      rebuildMenu();
    },
    sleepIdle: sleepAllIdlePages,
    showPage(profileId, tabId) {
      const target = openProfiles().find((p) => p.id === profileId);
      if (!target) return;
      const holder = target.windows.find((w) => w.id === target.store.windowOfPage(tabId)) ?? target.windows[0];
      if (!holder) return;
      reveal(holder);
      holder.select(tabId);
    },
    reveal,
  });
  if (options.background) {
    profile.windows.push(w);
    windows.push(w);
  } else {
    profile.windows.unshift(w);
    windows.unshift(w);
  }
  saveProfileList();
  return w;
}

/** 前の窓のプロファイルで、新しい窓を開く（⌘N）。 */
function newWindow(): void {
  const front = windows[0];
  const w = openWindow(front?.profile ?? ensureProfile(profiles[0]!));
  reveal(w);
  rebuildMenu();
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
    profiles: () => profiles.map((p) => ({ name: p.info.name, open: !!p.instance?.windows.length, activate: () => switchProfile(p) })),
    newWindow,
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
  for (const p of openProfiles()) p.saveNow();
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
    () => ({ profiles: openProfiles(), windows }),
    () => {
      for (const w of windows) w.refresh();
    },
  );

  startControlServer({
    front,
    buildTime,
    keyNav,
    openWindow: (profile, groupId) => {
      const w = openWindow(profile, undefined, { groupId, background: true });
      rebuildMenu();
      return w;
    },
  });
});
