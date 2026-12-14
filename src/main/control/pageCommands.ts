// ページを読む・触る命令と、窓まわりの画面（ui）を読む・触る命令。control.ts の switch から呼ばれる。
// 読むのも押すのも CDP（Chromium のアクセシビリティツリーと Input）で行う。仕様の文面は help.ts。
import type { WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { HaneWindow } from '../window.ts';
import type { Page, PageDialog } from '../page.ts';
import { ControlError, fillPairs, findTab, groupName, integer, isElementSpec, rejectExtra, tabRef, takeFlag, takeOption, takePageOptions, type PageOptions } from './args.ts';
import { withCdp, type Cdp } from './cdp.ts';
import { callOn, chainOffset, countInteractive, frameByLabel, locatePoint, locateRef, previousLines, resolve, runIn, sessionOf, takeSnapshot, targetOf, type Handle, type Located } from './dom.ts';
import { diffLines } from './snapshotDiff.ts';
import { inspect } from './inspect.ts';
import { heapSnapshot, startTrace, stopTrace } from './tracing.ts';
import { addRoute, guessContentType, matchesPattern, removeRoutes, requireRoutePattern, routesText } from './route.ts';
import { cacheScript, cacheText, cookiesCommand, indexedDbScript, indexedDbText, parseStorage, storageArgs, storageScript, storageText } from './storage.ts';
import * as input from './input.ts';
import { parseHeldKey, parseModifiers, parsePageKey, typedStrokes } from './keys.ts';
import { emulate, emulationText, parseEmulation } from './emulate.ts';
import { recordingOf, responseBody, startRecording, stopRecording } from './network.ts';
import { parseFilter, requestsHar, requestsJson, requestsText, responseHead, socketFramesText } from './requests.ts';
import * as scripts from './scripts.ts';
import { openPopups } from '../popups.ts';
import { startedDownloads, waitDownload } from './downloads.ts';
import { idleQuiet, watchNetwork, type NetworkWatch } from './idle.ts';
import { issuesText, readIssues } from './issues.ts';
import { compareText, withLabels } from './shots.ts';
import { addInitScript, clearInitScripts, initScriptsText } from './initScripts.ts';
import { addLogpoint, clearLogpoints, logpointsText } from './logpoints.ts';
import { audit, auditText } from './a11y.ts';
import { startScreenRecording, stopScreenRecording } from './record.ts';
import { instance } from '../instance.ts';
import { loadState, saveState } from './state.ts';
import { startCoverage, startProfiler, stopCoverage, stopProfiler } from './profiling.ts';
import { withOriginalPlaces } from './sourceMap.ts';
import { activity, commandSignal } from '../activity.ts';
import { tabEventText } from '../../shared/activity.ts';
import { suspendKeyNavigation } from '../keynav/index.ts';

export interface PageCommandContext {
  w: HaneWindow;
  /** ui コマンドの返事に使う窓の様子の文。 */
  uiText(): string;
}

export const pageNames = new Set([
  'snapshot', 'text', 'find-text', 'choose', 'inspect', 'eval', 'wait', 'scroll', 'click', 'hover', 'drag', 'fill', 'press', 'type', 'paste', 'wheel', 'screenshot',
  'logs', 'requests', 'response', 'cdp', 'emulate', 'upload', 'dialog', 'trace', 'heap', 'route', 'unroute', 'cookies', 'storage', 'init-script',
  'logpoint', 'a11y', 'record', 'mouse', 'key', 'state', 'profiler', 'coverage', 'check', 'uncheck',
]);
/** ページに通信を起こしうる操作。 */
const actionNames = new Set(['click', 'check', 'uncheck', 'choose', 'drag', 'fill', 'press', 'type', 'paste', 'upload', 'mouse', 'key']);
/** 本物のマウスとキーを送る操作。 */
const inputNames = new Set(['click', 'check', 'uncheck', 'choose', 'hover', 'drag', 'press', 'type', 'paste', 'wheel', 'mouse', 'key']);
/** 返事にスクリプトの場所（URL:行:列）が出る命令。ソースマップで元の場所を書き添える。 */
const placeNames = new Set(['logs', 'inspect', 'profiler', 'trace', 'logpoint']);
/** 読むだけの命令。--tab の名札で、今の組にないタブにも届く（組を切り替えずに済むよう）。 */
const readNames = new Set(['snapshot', 'text', 'find-text', 'eval', 'wait', 'logs', 'requests', 'response']);
const uiNames = new Set(['ui-snapshot', 'ui-click', 'ui-hover', 'ui-fill', 'ui-press', 'ui-type']);

/** 受け持つ命令なら返事（Promise）を、そうでなければ undefined を返す。 */
export function pageCommand(context: PageCommandContext, name: string, rest: string[]): Promise<string> | undefined {
  if (pageNames.has(name)) return pageExecute(context, name, [...rest]);
  if (uiNames.has(name)) return uiExecute(context, name.slice(3), [...rest]);
  return undefined;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const waitTimeoutLimit = 100;
const loadTimeout = 30_000;

/** 命令の相手。タブのページか、窓まわりの画面。 */
interface Surface {
  wc: WebContents;
  /** 返事の頭に付ける一行。 */
  line(): string;
  /** 窓に出ていて、本物の入力が届くか。 */
  shown: boolean;
  /** 出ていないときに添える、出す手立て。 */
  showHint: string;
  page?: Page;
  /** 操作の後の様子。ページは読み込みを待ってタブの行を、画面は窓の様子を返す。 */
  after(): Promise<string>;
}

function dialogText(dialog: PageDialog): string {
  return `ダイアログが出ている: ${dialog.kind} "${dialog.message}"\nページは答えを待って止まっている。\`dialog accept\`（OK）か \`dialog dismiss\`（キャンセル）で答えること。`;
}

/**
 * 命令の途中でページが alert / confirm を出すと、ページが止まって命令は返ってこない。出たらそこで切り上げて知らせる。
 * 置いていかれた命令の続きは、答えが出た後に終わる（返事は捨てる）。
 */
export async function untilDialog(page: Page, body: Promise<string>, line: () => string): Promise<string> {
  const opened = page.nextDialog();
  body.catch(() => {});
  try {
    return await Promise.race([body, opened.promise.then((dialog) => `${line()}\n${dialogText(dialog)}`)]);
  } finally {
    opened.cancel();
  }
}

/** 命令の間に足されたタブ。押した先が別のタブで開いたことを、tabs を打たなくても分かるようにする。 */
function openedTabs(w: HaneWindow, before: ReadonlySet<string>): string {
  const selected = w.store.selectedId();
  return w.store
    .visibleTabs()
    .flatMap((t, i) => (before.has(t.id) ? [] : [`\n（新しいタブが開いた: ${i + 1}. ${tabRef(t.id)}${t.id === selected ? '。選ばれているので、続く命令はこのタブに効く' : '。裏で開いた'}）`]))
    .join('');
}

/** 命令の間に起きたタブと小窓の開閉のうち、openedTabs が出さないもの（閉じた、開いてすぐ閉じた、など）。 */
function tabEvents(w: HaneWindow, mark: number): string {
  const visible = new Set(w.store.visibleTabs().map((t) => tabRef(t.id)));
  return activity
    .since(mark)
    .flatMap((e) => (e.kind !== 'tab' || ((e.action === 'opened' || e.action === 'reopened') && visible.has(e.tab)) ? [] : [`\n（${tabEventText(e)}）`]))
    .join('');
}

async function pageExecute(context: PageCommandContext, name: string, args: string[]): Promise<string> {
  const { w } = context;
  const options = takePageOptions(args);
  if (options.tab?.startsWith('popup-')) return popupExecute(name, args, options);
  const { page, number, id, groupId } = target(w, name, options);
  const before = new Set(w.store.visibleTabs().map((t) => t.id));
  const activityMark = activity.mark();
  const downloadsBefore = w.downloads.nextId();
  const elsewhere = groupId === w.store.currentGroupId ? '' : `  （組「${groupName(w.store.groups, groupId)}」）`;
  const line = () => {
    const wc = page.webContents;
    if (wc.isDestroyed()) return `${tabRef(id)}（タブは閉じた）`;
    return `${w.selectedPage() === page ? '*' : ' '}${number}. ${wc.getTitle() || wc.getURL()}  ${wc.getURL()}  ${tabRef(id)}${elsewhere}`;
  };
  // 押した後に wait --idle を打たれても、押した間に始まった通信を数えられるよう、先に数え始める。
  // ダイアログが出ている間はページが止まっていて、Network.enable の返事も来ない。
  const network = actionNames.has(name) && !page.dialog ? await watchNetwork(page.webContents) : undefined;
  let reply: string;
  try {
    reply = await untilDialog(page, pageRun(w, page, number, line, name, args, options), line);
  } finally {
    network?.release();
  }
  if (placeNames.has(name)) reply = await withOriginalPlaces(reply, page.webContents.session);
  return reply + openedTabs(w, before) + tabEvents(w, activityMark) + (name === 'wait' ? '' : startedDownloads(w.downloads, downloadsBefore));
}

async function pageRun(w: HaneWindow, page: Page, number: number, line: () => string, name: string, args: string[], options: PageOptions): Promise<string> {
  const surface: Surface = {
    wc: page.webContents,
    page,
    shown: w.selectedPage() === page,
    showHint: `先に \`select ${number}\` を行うこと。`,
    line,
    after: () => settled(surface),
  };
  if (name === 'dialog') {
    const how = args[0];
    if (how === undefined) return `${surface.line()}\n${page.dialog ? dialogText(page.dialog) : '（ダイアログは出ていない）'}`;
    if (how !== 'accept' && how !== 'dismiss') throw new ControlError('dialog は accept か dismiss で答えること。何も指さなければ今の様子を返す。');
    if (!page.dialog) throw new ControlError('ダイアログは出ていない。');
    const { kind, message } = page.dialog;
    page.dialog.answer(how === 'accept');
    return `${how === 'accept' ? 'accepted' : 'dismissed'} ${kind} "${message}"\n${await surface.after()}`;
  }
  if (page.dialog) throw new ControlError(`${dialogText(page.dialog)}\n${surface.line()}`);
  if (name === 'wait' && takeFlag(args, '--download')) {
    const timeout = waitTimeout(takeOption(args, '--timeout'), 30);
    if (args[0]) throw new ControlError(`--download はほかの条件と一緒に使えない: ${args[0]}`);
    return `${surface.line()}\n${await waitDownload(w.downloads, timeout)}`;
  }
  switch (name) {
    case 'logs': {
      rejectExtra(name, args);
      const issues = issuesText(await withCdp(page.webContents, readIssues));
      const out = `${surface.line()}\n${page.log.format(options.limit ?? 50)}${issues ? `\n\nDevTools の Issues（今の文書のもの）:\n${issues}` : ''}`;
      if (options.clear) page.log.clear();
      return out;
    }
    case 'requests':
      return requests(page, surface, number, args, options);
    case 'response':
      return response(page, args, options);
    case 'emulate': {
      const change = parseEmulation(args);
      if (change) await emulate(page.webContents, change);
      return `${surface.line()}\n${emulationText(page.webContents)}`;
    }
    case 'trace': {
      const save = takeOption(args, '--save');
      return recordCommand(page, surface, args, 'trace', { start: startTrace, stop: (wc) => stopTrace(wc, save), wait: 1000 });
    }
    case 'profiler': {
      const save = takeOption(args, '--save');
      return recordCommand(page, surface, args, 'profiler', { start: startProfiler, stop: (wc) => stopProfiler(wc, save), wait: 1000 });
    }
    case 'coverage':
      return recordCommand(page, surface, args, 'coverage', { start: startCoverage, stop: (wc) => stopCoverage(wc, options.limit), wait: 0 });
    case 'heap': {
      const compare = takeOption(args, '--compare');
      const file = args[0];
      if (!file) throw new ControlError('保存先がない。例: heap /tmp/a.heapsnapshot、heap /tmp/b.heapsnapshot --compare /tmp/a.heapsnapshot');
      return `${surface.line()}\n${await heapSnapshot(page.webContents, file, compare)}`;
    }
    case 'route': {
      if (args.length === 0) return `${surface.line()}\n${routesText(page.webContents)}`;
      const abort = takeFlag(args, '--abort');
      const status = takeOption(args, '--status');
      const body = takeOption(args, '--body');
      const file = takeOption(args, '--file');
      const contentType = takeOption(args, '--content-type');
      const types = takeOption(args, '--type')?.toLowerCase().split(',').map((t) => t.trim()).filter(Boolean);
      const pattern = requireRoutePattern(args[0]);
      if (args.length > 1) throw new ControlError(`route に余分な引数がある: ${args[1]}`);
      if (abort && (status !== undefined || body !== undefined || file !== undefined)) throw new ControlError('--abort と、答える中身（--status・--body・--file）は一緒に使えない。');
      if (!abort && status === undefined && body === undefined && file === undefined) throw new ControlError('止めるなら --abort、答えるなら --status・--body・--file のどれかを付けること。');
      if (body !== undefined && file !== undefined) throw new ControlError('--body と --file はどちらか一つ。');
      if (file !== undefined && !fs.existsSync(file)) throw new ControlError(`ファイルがない: ${file}`);
      const content = file !== undefined ? fs.readFileSync(file, 'utf8') : (body ?? '');
      await addRoute(page.webContents, {
        pattern,
        ...(types && types.length > 0 ? { types } : {}),
        reply: abort ? undefined : { status: status === undefined ? 200 : integer(status, '--status'), body: content, contentType: contentType ?? guessContentType(content) },
        hits: 0,
      });
      return `${surface.line()}\n${routesText(page.webContents)}\n（決まりはタブを閉じるか unroute まで続き、読み直しても効く）`;
    }
    case 'init-script': {
      if (options.clear) {
        const removed = await clearInitScripts(page.webContents);
        return `${surface.line()}\n${removed} 個外した（今の文書で走った分は残る。reload で消える）`;
      }
      if (args.length > 0) await addInitScript(page.webContents, args.join(' '));
      const note = args.length > 0 ? '\n（次の読み込みから効く。今のページに効かせるなら reload。タブを閉じるか init-script --clear まで続く）' : '';
      return `${surface.line()}\n${initScriptsText(page.webContents)}${note}`;
    }
    case 'logpoint': {
      if (instance === 'default') throw new ControlError('logpoint は開発用の実体（HANE_INSTANCE が default 以外）だけで使える（普段使いの実体は console を記録しない）。');
      if (options.clear) {
        const removed = await clearLogpoints(page.webContents);
        return `${surface.line()}\n${removed} 個外した`;
      }
      if (args.length === 1) throw new ControlError("出す式がない。例: logpoint app.js:42 'user.id, items.length'");
      const added = args.length > 0 ? `${await addLogpoint(page.webContents, args[0]!, args.slice(1).join(' '))}\n` : '';
      return `${surface.line()}\n${added}${logpointsText(page.webContents)}`;
    }
    case 'record': {
      const width = takeOption(args, '--max-width');
      const [how, dir] = args;
      if (how === 'start') {
        if (!dir || args.length > 2) throw new ControlError('保存先のフォルダを一つ指すこと。例: record start /tmp/rec');
        requireShown(surface);
        return `${surface.line()}\n${await startScreenRecording(page.webContents, dir, width === undefined ? 1280 : integer(width, '--max-width'))}`;
      }
      if (how === 'stop') return `${surface.line()}\n${await stopScreenRecording(page.webContents)}`;
      throw new ControlError('使い方: record start <保存先のフォルダ> [--max-width 画素] | record stop');
    }
    case 'state': {
      const [how, file] = args;
      if ((how !== 'save' && how !== 'load') || !file || args.length > 2) throw new ControlError('使い方: state save <保存先> | state load <ファイル>');
      if (how === 'save') return `${surface.line()}\n${await saveState(page.webContents, file)}`;
      page.log.failure = undefined;
      return loadState(page.webContents, file, () => surface.after());
    }
    case 'unroute': {
      const removed = await removeRoutes(page.webContents, args[0]);
      if (args[0] !== undefined && removed === 0) throw new ControlError(`${args[0]} の決まりはない。\n${routesText(page.webContents)}`);
      return `${surface.line()}\n${removed} 個外した\n${routesText(page.webContents)}`;
    }
  }
  return withCdp(page.webContents, (cdp) => common(cdp, surface, name, args, options));
}

/** 小窓はタブと違って控え（logs・requests）もダイアログの横取りも持たないので、ページを読み書きする命令だけを受ける。 */
async function popupExecute(name: string, args: string[], options: PageOptions): Promise<string> {
  const popups = openPopups();
  const popup = popups.find((p) => p.name === options.tab);
  if (!popup) {
    const names = popups.map((p) => p.name).join('、');
    throw new ControlError(`${options.tab} の小窓はない（閉じられた）。${names ? `今ある小窓: ${names}` : '今は小窓がない'}`);
  }
  if (['logs', 'requests', 'response', 'emulate', 'dialog', 'trace', 'heap', 'route', 'unroute', 'init-script', 'logpoint', 'record', 'state', 'profiler', 'coverage'].includes(name)) throw new ControlError(`${name} は小窓には使えない。`);
  const wc = popup.window.webContents;
  const surface: Surface = {
    wc,
    shown: true,
    showHint: '',
    // ログインの小窓は、押すと答えを開いた側へ渡して自分で閉じる。
    line: () => (wc.isDestroyed() ? `${popup.name}（小窓は閉じた）` : `${popup.name}. ${wc.getTitle() || wc.getURL()}  ${wc.getURL()}（小窓）`),
    after: () => (wc.isDestroyed() ? Promise.resolve(surface.line()) : settled(surface)),
  };
  return withCdp(wc, (cdp) => common(cdp, surface, name, args, options));
}

async function uiExecute(context: PageCommandContext, name: string, args: string[]): Promise<string> {
  const options = takePageOptions(args);
  const surface: Surface = {
    wc: context.w.ui.webContents,
    shown: true,
    showHint: '',
    line: () => '窓まわりの画面',
    // 画面は本体からの知らせで描き直すので、少し待ってから様子を返す。
    after: () => sleep(150).then(() => context.uiText()),
  };
  if (name === 'type' && takeFlag(args, '--replace')) {
    surface.wc.focus();
    surface.wc.selectAll();
  }
  return withCdp(surface.wc, (cdp) => common(cdp, surface, name, args, options));
}

/** ページと画面に共通の命令。 */
async function common(cdp: Cdp, surface: Surface, name: string, args: string[], options: PageOptions): Promise<string> {
  const wc = surface.wc;
  if (surface.shown && inputNames.has(name)) await firstFrame(cdp);
  switch (name) {
    case 'snapshot': {
      const within = takeOption(args, '--in');
      const filter = { role: takeOption(args, '--role'), name: takeOption(args, '--name'), within: within === undefined ? undefined : await nodeBySelector(cdp, within) };
      const filtering = filter.role !== undefined || filter.name !== undefined || within !== undefined;
      const diff = takeFlag(args, '--diff');
      const across = takeFlag(args, '--across');
      rejectExtra(name, args);
      if (across && !diff) throw new ControlError('--across は --diff と一緒に使う。');
      if (diff && filtering) throw new ControlError('--diff は --role・--name・--in と一緒には使えない。');
      const previous = diff ? await previousLines(cdp) : undefined;
      // 絞るときは、後ろのほうの要素も探せるよう上限をかけない。
      const result = await takeSnapshot(cdp, options.limit ?? (filtering ? Number.MAX_SAFE_INTEGER : 300), filtering ? filter : undefined);
      if (diff && previous && (previous.samePage || across)) {
        const changes = diffLines(previous.lines, result.lines);
        const added = changes.filter((l) => l.startsWith('+')).length;
        const head = changes.length === 0 ? '（前の snapshot から変わっていない。番号はそのまま使える）' : `（前の snapshot から 足された行 ${added}、消えた行 ${changes.length - added}。番号は振り直した）`;
        return `${surface.line()}\n${head}${changes.length > 0 ? `\n${changes.join('\n')}` : ''}`;
      }
      const lines = result.lines;
      if (diff) lines.unshift(previous ? '（前の snapshot の後にページが移ったので、全部を出す）' : '（前の snapshot がないので、全部を出す）');
      if (filtering && result.skipped > 0) {
        // --limit で打ち切った後ろは、当てはまるかを見ていない。「ない」と言い切ると取り違える。
        const head = result.shown === 0 ? `先頭の ${result.refs.length} 個には当てはまる要素はない。` : '';
        lines.push(`（${head}残りの ${result.skipped} 個は --limit で打ち切って見ていない。--limit を外すと全部から探す）`);
      } else {
        if (filtering && result.shown === 0 && result.refs.length > 0) lines.push(`（当てはまる要素はない。操作できる要素は全部で ${result.refs.length} 個）`);
        if (result.skipped > 0) lines.push(`… ほか ${result.skipped} 個の要素を省略（snapshot --limit <数> で増やせる）`);
      }
      if (result.refs.length === 0) {
        lines.push(
          wc.isLoading()
            ? '（操作できる要素は見つからなかった。まだ読み込み中なので、`wait` で待ってから取り直すこと）'
            : '（操作できる要素は見つからなかった。ページが転送などで移っている最中なら、`wait` で待ってから取り直すこと）',
        );
      }
      return `${surface.line()}\n${lines.join('\n')}`;
    }
    case 'text': {
      const label = takeOption(args, '--frame');
      const grep = takeOption(args, '--grep');
      rejectExtra(name, args);
      const frame = await frameByLabel(cdp, label);
      const limit = options.limit ?? 50_000;
      let body = String(await runIn(cdp, frame, scripts.text, { limit: grep === undefined ? limit : Number.MAX_SAFE_INTEGER }));
      if (grep !== undefined) {
        const word = grep.toLowerCase();
        const hits = body.split('\n').flatMap((l, i) => (l.toLowerCase().includes(word) ? [`${i + 1}: ${l.trim()}`] : []));
        body = hits.length === 0 ? `（"${grep}" を含む行はない）` : hits.join('\n');
        if (body.length > limit) body = body.slice(0, limit) + `\n… （以下省略。当てはまる行は全 ${hits.length} 行）`;
      }
      return `${surface.line()}${label ? `\nframe ${label} — ${frame.url}` : ''}\n\n${body}`;
    }
    case 'choose':
      return choose(cdp, surface, args);
    case 'check':
    case 'uncheck':
      return check(cdp, surface, args, name === 'check');
    case 'a11y': {
      const within = takeOption(args, '--in');
      const tags = takeOption(args, '--tags');
      const frame = await frameByLabel(cdp, takeOption(args, '--frame'));
      if (args.length > 0) throw new ControlError(`a11y に余分な引数がある: ${args.join(' ')}`);
      const report = await audit(cdp, frame, { within, tags: tags?.split(',').map((t) => t.trim()).filter(Boolean) ?? [], perRule: options.limit ?? 5 });
      return `${surface.line()}${frame.label ? `\nframe ${frame.label} — ${frame.url}` : ''}\n${auditText(report)}`;
    }
    case 'mouse': {
      const action = args[0];
      if (action !== 'move' && action !== 'down' && action !== 'up') throw new ControlError('使い方: mouse move <番号|x,y> | mouse down [<番号|x,y>] [--right] | mouse up [<番号|x,y>] [--right]');
      const right = takeFlag(args, '--right');
      if (action === 'move' && !args[1]) throw new ControlError('動かす先がない。例: mouse move 3、mouse move 200,150');
      if (args.length > 2) throw new ControlError(`mouse に余分な引数がある: ${args.slice(2).join(' ')}`);
      requireShown(surface);
      const located = args[1] === undefined ? undefined : await locate(cdp, wc, args[1]);
      await input.mouse(wc, cdp, action, located?.point, right ? 'right' : 'left');
      const where = located ? ` at ${located.target} ${at(located)}` : '';
      return `mouse ${action}${right ? ' right' : ''}${where}\n${input.heldText(wc)}\n${await surface.after()}`;
    }
    case 'key': {
      const [action, spec] = args;
      if ((action !== 'down' && action !== 'up') || !spec || args.length > 2) throw new ControlError('使い方: key down <キー> | key up <キー>（例: key down shift、key down space）');
      requireShown(surface);
      await input.holdKey(wc, cdp, action, parseHeldKey(spec));
      return `key ${action} ${spec}\n${input.heldText(wc)}\n${await surface.after()}`;
    }
    case 'cookies':
      return `${surface.line()}\n${await cookiesCommand(wc, args)}`;
    case 'storage': {
      if (args[0] === 'indexeddb' || args[0] === 'cache') {
        const [kind, name, store] = args;
        if (args.length > (kind === 'indexeddb' ? 3 : 2)) throw new ControlError(`storage ${kind} に余分な引数がある: ${args.slice(kind === 'indexeddb' ? 3 : 2).join(' ')}`);
        const frame = await frameByLabel(cdp, undefined);
        const limit = options.limit ?? 20;
        if (kind === 'indexeddb') return `${surface.line()}\n${indexedDbText(name, store, await runIn(cdp, frame, indexedDbScript, { db: name ?? null, store: store ?? null, limit }))}`;
        return `${surface.line()}\n${cacheText(name, await runIn(cdp, frame, cacheScript, { name: name ?? null, limit }))}`;
      }
      const request = parseStorage(args);
      const result = await runIn(cdp, await frameByLabel(cdp, undefined), storageScript, storageArgs(request));
      return `${surface.line()}\n${storageText(request, result)}`;
    }
    case 'inspect': {
      const css = takeFlag(args, '--css');
      const listeners = takeFlag(args, '--listeners');
      const style = takeOption(args, '--style');
      const body = await inspect(cdp, await targetOf(cdp, args[0]), args[0]!, {
        css,
        listeners,
        styles: style?.split(',').map((s) => s.trim()).filter(Boolean),
        htmlLimit: options.limit ?? 2000,
      });
      return `${surface.line()}\n${body}`;
    }
    case 'find-text': {
      const label = takeOption(args, '--frame');
      const needle = args.join(' ');
      if (!needle) throw new ControlError('探す字がない。例: find-text 見出し、find-text --frame 1 保存');
      const frame = await frameByLabel(cdp, label);
      const found: { x: number; y: number; inView: boolean; element: string }[] = await runIn(cdp, frame, scripts.findText, { needle, limit: options.limit ?? 20 });
      if (found.length === 0) return `${surface.line()}\n（「${needle}」は本文にない）`;
      const offset = await chainOffset(cdp, frame.chain);
      const lines = found.map((f) => {
        const where = `${Math.round(f.x + offset.x)},${Math.round(f.y + offset.y)}`;
        return `${where}  ${f.element}${f.inView ? '' : '（表示範囲の外。scroll してから探し直すこと）'}`;
      });
      return `${surface.line()}\n${lines.join('\n')}`;
    }
    case 'eval': {
      const frame = await frameByLabel(cdp, takeOption(args, '--frame'));
      if (args.length === 0) throw new ControlError('JavaScriptがない。例: eval "document.title"');
      return evaluate(cdp, frame, args.join(' '));
    }
    case 'wait':
      return waitCommand(cdp, surface, args);
    case 'scroll':
      return scroll(cdp, surface, args);
    case 'click':
      return click(cdp, surface, args);
    case 'hover': {
      requireShown(surface);
      const located = await locate(cdp, wc, args[0]);
      await input.hover(cdp, located.point.x, located.point.y);
      return `hovering ${located.target} at ${at(located)}`;
    }
    case 'drag': {
      if (args.length !== 2) throw new ControlError('元と先を並べること。例: drag 3 7、drag 3 400,300');
      requireShown(surface);
      const from = await locate(cdp, wc, args[0]);
      const to = await locate(cdp, wc, args[1]);
      const kind = await input.drag(cdp, from.point, to.point);
      const how = kind === 'html5' ? 'HTML5 のドラッグ＆ドロップとして落とした' : 'ポインタを押したまま動かした（HTML5 のドラッグは始まらなかった）';
      return `dragged ${from.target} at ${at(from)} to ${to.target} at ${at(to)}\n${how}\n${await surface.after()}`;
    }
    case 'fill': {
      const named = await numberByName(cdp, args);
      if (named !== undefined) args.unshift(named);
      const pairs = fillPairs(args);
      if (!pairs && args.length < 2) throw new ControlError('入力する文字列がない。例: fill 3 "hello"、fill 3=山田 5=東京、fill --name 検索 "hello"');
      // 入れ終えた欄を知らせられるよう、先に全部の番号を引いてから入れる。
      const fields = pairs?.map(({ number, value }) => ({ spec: String(number), value })) ?? [{ spec: args[0]!, value: args.slice(1).join(' ') }];
      const targets = await Promise.all(fields.map(({ spec }) => targetOf(cdp, spec)));
      const elements = await Promise.all(targets.map(({ ref, what }) => resolve(cdp, ref, what)));
      for (const [i, { value }] of fields.entries()) {
        const error = await callOn(cdp, elements[i]!, scripts.fill, [value]);
        if (error) throw new ControlError(`${targets[i]!.what}: ${error}${i > 0 ? `（${fields.slice(0, i).map((f) => f.spec).join('、')} は入れ終えた）` : ''}`);
      }
      return pairs ? `filled ${fields.length} fields\n${await surface.after()}` : surface.after();
    }
    case 'upload': {
      const { ref, what } = await targetOf(cdp, args[0]);
      const files = args.slice(1);
      if (files.length === 0) throw new ControlError('ファイルがない。例: upload 3 /path/to/a.png');
      for (const file of files) {
        if (!path.isAbsolute(file)) throw new ControlError(`ファイルは絶対パスで指すこと: ${file}`);
        if (!fs.existsSync(file)) throw new ControlError(`ファイルがない: ${file}`);
      }
      const element = await resolve(cdp, ref, what);
      const field = await callOn(cdp, element, scripts.fileInput, [], false);
      if (!field.objectId) throw new ControlError(`${what} はファイルを選ぶ欄（input type=file）ではない。`);
      await cdp.send('DOM.setFileInputFiles', { files, objectId: field.objectId }, field.session);
      return `uploaded ${files.map((f) => path.basename(f)).join('、')}\n${await surface.after()}`;
    }
    case 'press': {
      const on = takeOption(args, '--on');
      if (args.length === 0) throw new ControlError('キーがない。例: press return、press g g、press --on 3 cmd+a');
      const strokes = args.map((spec) => ({ kind: 'key' as const, key: parsePageKey(spec) }));
      requireShown(surface);
      await input.exclusive(wc, async () => {
        if (on !== undefined) await focus(cdp, wc, on);
        if (surface.page) surface.page.log.failure = undefined;
        await input.sendStrokes(wc, cdp, strokes, { signal: commandSignal() });
      });
      return `sent ${args.join(' ')}\n${await surface.after()}`;
    }
    case 'type': {
      const on = takeOption(args, '--on');
      if (args.length === 0) throw new ControlError("打つ文字列がない。例: type 'hello'、type --on 3 'hello'");
      const text = args.join(' ');
      const strokes = typedStrokes(text);
      const keys = strokes.filter((s) => s.kind === 'key').length;
      if (keys > maxTypedKeys) {
        throw new ControlError(
          `打つキーが多すぎる（${keys} 個。${maxTypedKeys} 個まで）。キーは一つ 35ms ほどかかり、hanectl が答えを待つ 120 秒を超えるおそれがある。長い文字列は paste で貼ること`,
        );
      }
      requireShown(surface);
      const result = await input.exclusive(wc, async () => {
        if (on !== undefined) await focus(cdp, wc, on);
        // ページなら、打つ間はキー操作（keynav）を止め、入力欄からフォーカスが外れたら止める。
        const resume = surface.page ? suspendKeyNavigation(wc) : undefined;
        try {
          const check = surface.page ? await focusWatch(cdp) : undefined;
          return await input.sendStrokes(wc, cdp, strokes, { signal: commandSignal(), check });
        } finally {
          resume?.();
        }
      });
      const total = input.strokeLength(strokes);
      if (result.stopped) throw new ControlError(`${total} 文字のうち ${result.sent} 文字まで送って止めた: ${result.stopped}`);
      return `typed ${total} characters\n${await surface.after()}`;
    }
    case 'paste': {
      const on = takeOption(args, '--on');
      const file = takeOption(args, '--file');
      if (file !== undefined && args.length > 0) throw new ControlError('--file と文字列は一緒に渡せない');
      const text = file !== undefined ? fs.readFileSync(file, 'utf8') : args.join(' ');
      if (text === '') throw new ControlError("貼る文字列がない。例: paste --on 3 'hello'、paste --on 3 --file a.sh、paste --on 3 --stdin < a.sh");
      requireShown(surface);
      const lost = await input.exclusive(wc, async () => {
        if (on !== undefined) await focus(cdp, wc, on);
        return input.paste(wc, cdp, text, parsePageKey('cmd+v'));
      });
      const note = lost.length ? `\n（クリップボードの ${lost.join('、')} は書き戻せなかった）` : '';
      return `pasted ${[...text].length} characters${note}\n${await surface.after()}`;
    }
    case 'wheel': {
      const count = integer(takeOption(args, '--count') ?? '10', '--count');
      const where = takeOption(args, '--at') ?? '100,100';
      const [dx, dy] = args.map(Number);
      if (args.length !== 2 || Number.isNaN(dx) || Number.isNaN(dy)) throw new ControlError('横と縦の量を数で並べること。例: wheel -20 0');
      requireShown(surface);
      const located = await locate(cdp, wc, where);
      await input.wheel(wc, located.point.x, located.point.y, dx!, dy!, count);
      return `wheeled ${dx},${dy} x${count} on ${located.target}\n${surface.line()}`;
    }
    case 'screenshot':
      return screenshot(cdp, surface, args);
    case 'cdp': {
      const label = takeOption(args, '--frame');
      const session = label ? sessionOf(cdp, (await frameByLabel(cdp, label)).chain) : '';
      const method = args[0];
      if (!method) throw new ControlError(`メソッドがない。例: cdp Page.getFrameTree、cdp Runtime.evaluate '{"expression":"1+1"}'`);
      let params = {};
      try {
        if (args[1]) params = JSON.parse(args.slice(1).join(' '));
      } catch {
        throw new ControlError(`引数を JSON として読めない: ${args.slice(1).join(' ')}`);
      }
      return JSON.stringify(await cdp.send(method, params, session), null, 2);
    }
  }
  throw new ControlError(`知らない命令: ${name}`);
}

/** 主フレームで CSS セレクタに当たる最初の要素の backendNodeId。 */
async function nodeBySelector(cdp: Cdp, selector: string): Promise<number> {
  const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
  if (exceptionDetails) throw new ControlError(`セレクタを読めない: ${selector}`);
  if (result.subtype === 'null') throw new ControlError(`${selector} に当たる要素は主フレームにない。`);
  const { node } = await cdp.send('DOM.describeNode', { objectId: result.objectId });
  await cdp.send('Runtime.releaseObject', { objectId: result.objectId }).catch(() => {});
  return node.backendNodeId;
}

// MARK: 相手のタブ

function target(w: HaneWindow, name: string, options: PageOptions): { page: Page; number: number; id: string; groupId: string } {
  const { store } = w;
  const spec = options.tab ?? String(store.visibleTabs().findIndex((t) => t.id === store.selectedId()) + 1);
  if (spec === '0') throw new ControlError('選んでいるタブがない');
  const tab = findTab(store.tabs, store.currentGroupId, spec, { across: readNames.has(name), groupName: (id) => groupName(store.groups, id) });
  const page = w.pageOf(tab.id);
  if (!page) throw new ControlError('このタブにはまだページがない（まっさらか眠っている）。先に `open <URL>` か `select` を行うこと。');
  return { page, ...tab };
}

/** 本物の入力と撮影は、窓に出ているものにしか効かない（裏のタブでは入力は何も起こさず、撮影は返ってこない）。 */
function requireShown(surface: Surface): void {
  if (!surface.shown) throw new ControlError(`画面に出ているタブにしか本物の入力を渡せず、撮れもしない。${surface.showHint}`);
}

const firstFrameTimeout = 2000;

/**
 * ページが描画を始めるまで待つ。開いた直後のページは、最初のフレームを描くまで入力を黙って捨てるため。
 * 最小化した窓などでは描画が来ないので、2 秒で諦めて先へ進む。
 */
async function firstFrame(cdp: Cdp): Promise<void> {
  const frames = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))';
  await Promise.race([cdp.send('Runtime.evaluate', { expression: frames, awaitPromise: true }).catch(() => {}), sleep(firstFrameTimeout)]);
}

// MARK: 読み込みを待つ

/** 読み込みが終わるのを待ってから、タブの行を返す。 */
async function settled(surface: Surface): Promise<string> {
  const wc = surface.wc;
  // 操作から読み込み開始までに少し間があるので、先に一拍おく。
  await sleep(250);
  const deadline = Date.now() + loadTimeout;
  if (wc.isDestroyed()) return surface.line();
  while (!wc.isDestroyed() && wc.isLoading() && Date.now() < deadline) await sleep(100);
  if (surface.page?.log.failure) throw new ControlError(`読み込みに失敗: ${surface.page.log.failure}\n${surface.line()}`);
  return surface.line() + (!wc.isDestroyed() && wc.isLoading() ? '\n（まだ読み込み中。`wait` で続きを待てる）' : '');
}

// MARK: 位置と操作

async function locate(cdp: Cdp, wc: WebContents, reference: string | undefined): Promise<Located> {
  if (reference === undefined) throw new ControlError('要素の番号か位置がない');
  if (isElementSpec(reference)) {
    const { ref, what } = await targetOf(cdp, reference);
    return locateRef(cdp, ref, what);
  }
  const parts = reference.split(',').map((p) => Number(p.trim()));
  if (parts.length !== 2 || parts.some((n) => Number.isNaN(n))) throw new ControlError(`要素は snapshot の番号か、css=…・text=…・role=…、x,y の位置で指すこと: ${reference}`);
  return locatePoint(cdp, { x: parts[0]!, y: parts[1]! });
}

function at(located: Located): string {
  return `${Math.round(located.point.x)},${Math.round(located.point.y)}`;
}

/** 1 文字ずつ打つキーの上限。1 個 35ms ほどなので、hanectl が待つ 120 秒に余裕を持って収まる数。 */
const maxTypedKeys = 2000;

/** トップのページで、フォーカスのある要素の種類。iframe の中にあれば frame（中までは見えない）。 */
const focusKindScript = `(() => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body || el === document.documentElement) return 'none';
  const tag = el.localName;
  if (tag === 'iframe' || tag === 'frame') return 'frame';
  if (el.isContentEditable || tag === 'textarea' || tag === 'select') return 'editable';
  if (tag === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'hidden'].includes(el.type)) return 'editable';
  return 'other';
})()`;

async function focusKind(cdp: Cdp): Promise<string> {
  const { result } = (await cdp.send('Runtime.evaluate', { expression: focusKindScript, returnByValue: true })) as { result: { value?: string } };
  return result.value ?? 'none';
}

/**
 * 入力欄（か iframe）にフォーカスがある状態で打ち始めたら、キーごとにそれが続いているかを確かめる関数を返す。
 * 外れたら、残りの文字がページのキー操作として効かないよう止める。初めから入力欄の外なら確かめない（ページ全体でキーを受けるもの）。
 */
async function focusWatch(cdp: Cdp): Promise<(() => Promise<string | undefined>) | undefined> {
  const start = await focusKind(cdp);
  if (start !== 'editable' && start !== 'frame') return undefined;
  return async () => {
    const now = await focusKind(cdp);
    return now === 'editable' || now === 'frame' ? undefined : '入力欄からフォーカスが外れた';
  };
}

/**
 * `--name <名前>`（と `--role <役割>`）で指したら、snapshot を取り直してその要素の番号を返す。
 * 入力で要素が増えると番号がずれるので、覚えた番号より名前で指すほうが取り違えない。名前は丸ごと一致を先に見る。
 */
async function numberByName(cdp: Cdp, args: string[]): Promise<string | undefined> {
  const name = takeOption(args, '--name');
  const role = takeOption(args, '--role');
  if (name === undefined) {
    if (role !== undefined) throw new ControlError('--role は --name と併せて使う');
    return undefined;
  }
  const { refs } = await takeSnapshot(cdp, Number.MAX_SAFE_INTEGER);
  const matching = (exact: boolean) =>
    refs.flatMap((r, i) => ((role === undefined || r.role === role) && (exact ? r.name === name : r.name.includes(name)) ? [i + 1] : []));
  const found = matching(true).length > 0 ? matching(true) : matching(false);
  const what = `名前が「${name}」${role ? `で役割が ${role} ` : ''}の要素`;
  if (found.length === 1) return String(found[0]);
  if (found.length === 0) throw new ControlError(`${what}はない。snapshot で確かめること。`);
  const list = found.slice(0, 10).map((n) => `[${n}] ${refs[n - 1]!.role} "${refs[n - 1]!.name}"`).join('、');
  throw new ControlError(`${what}が ${found.length} 個ある: ${list}。--role で絞るか、snapshot を取り直して番号で指すこと（番号は今振り直した）。`);
}

async function focus(cdp: Cdp, wc: WebContents, reference: string): Promise<void> {
  const { ref, what } = await targetOf(cdp, reference);
  const { session } = await resolve(cdp, ref, what);
  await cdp.send('DOM.focus', { backendNodeId: ref.backendNodeId }, session);
}

async function click(cdp: Cdp, surface: Surface, args: string[]): Promise<string> {
  const wc = surface.wc;
  const options: input.ClickOptions = {
    right: takeFlag(args, '--right'),
    double: takeFlag(args, '--double'),
    modifiers: parseModifiers((takeOption(args, '--with') ?? '').split('+').filter(Boolean)),
  };
  const reference = (await numberByName(cdp, args)) ?? args[0];
  if (reference === undefined) throw new ControlError('要素の番号か位置がない。例: click 3、click 120,80、click --name 次へ');
  const verb = options.right ? 'right-clicked' : options.double ? 'double-clicked' : 'clicked';
  if (surface.page) surface.page.log.failure = undefined;

  if (!isElementSpec(reference)) {
    requireShown(surface);
    const located = await locate(cdp, wc, reference);
    // 別のプロセスの iframe の中を押した事象は、このページの window を通らないので見張らない。
    const hit = located.hit && !(await callOn(cdp, located.hit, scripts.isFrame)) ? located.hit : undefined;
    const watch = hit && (await callOn(cdp, hit, scripts.watch, [], false));
    await input.click(cdp, located.point.x, located.point.y, options);
    const state = await surface.after();
    return clickReply(cdp, `${verb} ${located.target} at ${at(located)}`, state, hit && watch ? { element: hit, watch } : undefined, true);
  }

  const { ref, what } = await targetOf(cdp, reference);
  const element = await resolve(cdp, ref, what);
  // 押した後に何かが変わったかを見る。本物の入力でも、覆われていて別の要素が受けることがある。
  const watch = await callOn(cdp, element, scripts.watch, [], false);
  let head: string;
  if (surface.shown) {
    // マウスを載せたときだけ出る要素（visibility で隠し :hover で出す）は、載せて描き直されるまで押せない。
    // 先にポインタを載せてから測り直すので、手前の要素が受けるかもその後の様子で分かる。
    const first = await locateRef(cdp, ref, what);
    await input.hover(cdp, first.point.x, first.point.y, 50);
    const located = await locateRef(cdp, ref, what);
    await input.click(cdp, located.point.x, located.point.y, options);
    head = `${verb} ${located.target} at ${at(located)}`;
  } else {
    if (options.right || options.modifiers.length > 0) requireShown(surface);
    await callOn(cdp, element, scripts.syntheticClick, [options.double]);
    head = `${verb} ${ref.role} "${ref.name}"（裏のタブなので、ページの中で作った click を送った。isTrusted は false）`;
  }
  return clickReply(cdp, head, await surface.after(), { element, watch }, surface.shown);
}

const checkedState = String.raw`function () {
  if ((this.type === 'checkbox' || this.type === 'radio') && 'checked' in this) return this.checked;
  const aria = this.getAttribute('aria-checked') ?? this.getAttribute('aria-pressed');
  return aria === null ? null : aria === 'true';
}`;

/** 今の状態を見て、違うときだけ押す。押した後に状態が変わったかを確かめる。 */
async function check(cdp: Cdp, surface: Surface, args: string[], wanted: boolean): Promise<string> {
  const spec = args[0];
  if (spec === undefined || args.length > 1) throw new ControlError(`使い方: ${wanted ? 'check' : 'uncheck'} <番号>`);
  const { ref, what } = await targetOf(cdp, spec);
  const element = await resolve(cdp, ref, what);
  const before = (await callOn(cdp, element, checkedState)) as boolean | null;
  if (before === null) throw new ControlError(`${what} はチェックの状態を持たない（checkbox・radio か、aria-checked・aria-pressed を持つ要素ではない）。`);
  const word = (on: boolean) => (on ? 'checked' : 'unchecked');
  if (before === wanted) return `${ref.role} "${ref.name}" はもう ${word(wanted)}（押していない）\n${surface.line()}`;
  const clicked = await click(cdp, surface, [spec]);
  const after = (await callOn(cdp, element, checkedState).catch(() => null)) as boolean | null;
  if (after !== wanted) throw new ControlError(`${clicked}\n押したが ${word(wanted)} にならなかった（今は ${after === null ? '読めない' : word(after)}）。`);
  return `${word(wanted)} ${ref.role} "${ref.name}"\n${clicked}`;
}

const choiceRoles = new Set(['option', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'treeitem']);

// select 要素を開くと OS の一覧が出て、CDP の入力が届かなくなる。
async function choose(cdp: Cdp, surface: Surface, args: string[]): Promise<string> {
  if (args.length < 2) throw new ControlError('一覧の番号と、選ぶ項目の名前を並べること。例: choose 3 "CNAME"');
  const spec = args[0]!;
  const wanted = args.slice(1).join(' ');
  const { ref, what } = await targetOf(cdp, spec);
  const element = await resolve(cdp, ref, what);
  if ((await callOn(cdp, element, 'function () { return this.localName; }')) === 'select') {
    const error = await callOn(cdp, element, scripts.fill, [wanted]);
    if (error) throw new ControlError(`${what}: ${error}`);
    return `chose "${wanted}"\n${await surface.after()}`;
  }
  const opened = await click(cdp, surface, [spec]);
  const { refs } = await takeSnapshot(cdp, Number.MAX_SAFE_INTEGER);
  const choices = refs.map((ref, i) => ({ ref, number: i + 1 })).filter(({ ref }) => choiceRoles.has(ref.role));
  const key = wanted.toLowerCase();
  const exact = choices.filter(({ ref }) => ref.name.toLowerCase() === key);
  const partial = choices.filter(({ ref }) => ref.name.toLowerCase().includes(key));
  const found = exact.length > 0 ? exact : partial;
  const list = (cs: typeof choices) => cs.slice(0, 30).map(({ ref, number }) => `[${number}] ${ref.role} "${ref.name}"`).join('\n');
  if (found.length !== 1) {
    const why = found.length === 0 ? `"${wanted}" という項目はない` : `"${wanted}" に当てはまる項目が ${found.length} 個ある`;
    throw new ControlError(`${opened}\n${why}。番号を振り直したので、次の番号で click できる:\n${list(found.length === 0 ? choices : found) || '（項目は一つも見つからなかった）'}`);
  }
  const chosen = await click(cdp, surface, [String(found[0]!.number)]);
  return `${chosen}\n（番号を振り直した。続けて触るなら snapshot を取り直すこと）`;
}

/** 押した後の様子に、押す事象が届いたか、手前の層が出たか、何も変わらなかったかを添える。 */
async function clickReply(cdp: Cdp, head: string, state: string, watched: { element: Handle; watch: Handle } | undefined, real: boolean): Promise<string> {
  if (!watched) return `${head}\n${state}`;
  // 移った後などで読めなければ、何かが変わったとみなす。
  const effect = (await callOn(cdp, watched.watch, scripts.effect).catch(() => undefined)) as
    | { pressed: boolean; hidden: boolean; changed: boolean; layers: string[] }
    | undefined;
  // 時計や既読の表示などで DOM がいつも変わるページもあるので、変わったかどうかに関わらず知らせる。
  if (real && effect && !effect.pressed) {
    const why = effect.hidden
      ? 'Hane の窓が最小化されているなどで画面に出ておらず（ページの visibilityState が hidden）、Chromium が捨てたと見られる。窓を画面に出してから押し直すこと'
      : 'ページが capture で止めたか、押した位置に別のものがある';
    return `${head}\n${state}\n（押す事象（pointerdown・mousedown）がページに届かなかった。${why}）`;
  }
  if (effect && effect.layers.length > 0) return `${head}\n${state}\n（手前の層が出た: ${effect.layers.join('、')}。中身は snapshot の頭に出る）`;
  if (effect?.changed === false) {
    const reasons = ((await callOn(cdp, watched.element, scripts.unclickable).catch(() => [])) as string[]).join('、');
    return `${head}\n${state}\n（押した後、DOM もフォーカスも変わらなかった${reasons ? `。押した要素は ${reasons}` : ''}）`;
  }
  return `${head}\n${state}`;
}

async function scroll(cdp: Cdp, surface: Surface, args: string[]): Promise<string> {
  const within = takeOption(args, '--in');
  const where = args[0] ?? 'down';
  const amount = args[1] === undefined ? 0 : integer(args[1], '画素数');
  if (isElementSpec(where)) {
    if (within !== undefined) throw new ControlError('要素を画面の中へ出すときは --in を使わない。');
    const { ref, what } = await targetOf(cdp, where);
    const located = await locateRef(cdp, ref, what);
    return `${surface.line()}\nscrolled to ${where}（${at(located)}）`;
  }
  if (!['down', 'up', 'left', 'right', 'top', 'bottom', 'pagedown', 'pageup'].includes(where)) {
    throw new ControlError('scroll は down、up、left、right、top、bottom、pagedown、pageup か要素の番号で指すこと。例: scroll down 400、scroll down --in 5');
  }
  let position: string | null;
  if (within === undefined) {
    position = await runIn(cdp, await frameByLabel(cdp, undefined), `return (${scripts.scroll}).call(this, where, amount);`, { where, amount });
  } else {
    const { ref, what } = await targetOf(cdp, within);
    position = await callOn(cdp, await resolve(cdp, ref, what), scripts.scroll, [where, amount]);
    if (position === null) throw new ControlError(`${what} とその祖先に、${where === 'left' || where === 'right' ? '横' : '縦'}にスクロールできる要素はない。`);
  }
  return `${surface.line()}\nscroll: ${position}（今の位置 / 一番端の位置）`;
}

async function screenshot(cdp: Cdp, surface: Surface, args: string[]): Promise<string> {
  const full = takeFlag(args, '--full');
  const hidpi = takeFlag(args, '--hidpi');
  const on = takeOption(args, '--on');
  const annotate = takeFlag(args, '--annotate');
  const baseline = takeOption(args, '--compare');
  const qualityText = takeOption(args, '--quality');
  const file = args[0];
  if (!file) throw new ControlError('保存先がない。例: screenshot /tmp/a.png、screenshot --full /tmp/a.png、screenshot --on 3 /tmp/a.png');
  if (args.length > 1) throw new ControlError(`screenshot に余分な引数がある: ${args[1]}`);
  if (annotate && (full || on !== undefined)) throw new ControlError('--annotate は見えている所を撮るときだけ使える（--full・--on とは一緒に使えない）。');
  if (baseline !== undefined && path.resolve(baseline) === path.resolve(file)) throw new ControlError('--compare の画像と保存先は別のファイルにすること。');
  const format = imageFormat(file);
  if (format !== 'png' && baseline !== undefined) throw new ControlError('--compare は PNG で撮るときだけ使える（保存先を .png にすること）。');
  if (format === 'png' && qualityText !== undefined) throw new ControlError('--quality は JPEG と WebP（保存先が .jpg・.webp）のときだけ使える。');
  const quality = qualityText === undefined ? 80 : integer(qualityText, '--quality');
  if (quality < 1 || quality > 100) throw new ControlError(`--quality は 1 から 100: ${qualityText}`);
  requireShown(surface);
  const shoot = () => capture(cdp, { full, hidpi, on, format, quality });
  let shot: Shot;
  let extra = '';
  if (annotate) {
    const labeled = await withLabels(cdp, shoot);
    shot = labeled.result;
    extra += `\n見えている要素 ${labeled.count} 個に snapshot の番号を描いた${labeled.note}`;
  } else {
    shot = await shoot();
  }
  fs.writeFileSync(file, shot.png);
  if (baseline !== undefined) extra += `\n${compareText(baseline, shot.png, file)}`;
  const { ratio } = shot;
  const kind = format === 'png' ? '' : `、${format.toUpperCase()} 品質 ${quality}、${(shot.png.length / 1024).toFixed(0)}KB`;
  const unit = hidpi && ratio !== 1 ? `端末の画素。CSS の画素の ${ratio} 倍なので、位置を click x,y に渡すときは ${ratio} で割る` : on !== undefined || full ? 'CSS の画素' : 'CSS の画素。画像の中の位置をそのまま click x,y に渡せる';
  return `${file}（${shot.width}x${shot.height}${kind}、${unit}）${extra}`;
}

type ImageFormat = 'png' | 'jpeg' | 'webp';

/** 保存先の拡張子で形式を決める。知らない拡張子は PNG。 */
function imageFormat(file: string): ImageFormat {
  const ext = path.extname(file).toLowerCase();
  return ext === '.jpg' || ext === '.jpeg' ? 'jpeg' : ext === '.webp' ? 'webp' : 'png';
}

interface Shot {
  /** 撮った画像（形式は format のもの。名前は PNG のころのまま）。 */
  png: Buffer;
  ratio: number;
  width: number;
  height: number;
}

export async function capture(
  cdp: Cdp,
  { full = false, hidpi = false, on, format = 'png', quality }: { full?: boolean; hidpi?: boolean; on?: string; format?: ImageFormat; quality?: number },
): Promise<Shot> {
  const { result } = await cdp.send('Runtime.evaluate', { expression: 'devicePixelRatio', returnByValue: true });
  const ratio = Number(result.value) || 1;
  // 既定は CSS の画素で撮り、画像の中の位置をそのまま click x,y に渡せるようにする。
  const scale = hidpi ? 1 : 1 / ratio;
  const metrics = await cdp.send('Page.getLayoutMetrics');
  const v = metrics.cssVisualViewport;
  let clip = { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight };
  if (on !== undefined) {
    const { ref, what } = await targetOf(cdp, on);
    const { box } = await locateRef(cdp, ref, what);
    if (box.width < 1 || box.height < 1) throw new ControlError(`${what} の要素は大きさがなく、撮れない。`);
    const now = (await cdp.send('Page.getLayoutMetrics')).cssVisualViewport;
    clip = { x: box.x + now.pageX, y: box.y + now.pageY, width: box.width, height: box.height };
  } else if (full) {
    clip = { x: 0, y: 0, width: metrics.cssContentSize.width, height: metrics.cssContentSize.height };
  }
  const { data } = await cdp.send('Page.captureScreenshot', {
    format,
    ...(format === 'png' ? {} : { quality: quality ?? 80 }),
    clip: { ...clip, scale },
    captureBeyondViewport: full,
  });
  const png = Buffer.from(data, 'base64');
  // PNG なら IHDR から実際に撮れた大きさを読む。ほかの形式は撮った範囲から求める。
  const pixels = hidpi ? ratio : 1;
  const [width, height] = format === 'png' ? [png.readUInt32BE(16), png.readUInt32BE(20)] : [Math.round(clip.width * pixels), Math.round(clip.height * pixels)];
  return { png, ratio, width, height };
}

// MARK: eval と wait

/** 式ならその値を、文の並びなら return した値を、JSON にして返す。 */
async function evaluate(cdp: Cdp, frame: Awaited<ReturnType<typeof frameByLabel>>, code: string): Promise<string> {
  const finish = 'return JSON.stringify(__value === undefined ? null : __value);';
  const asExpression = `const __value = await (${code}\n); ${finish}`;
  const asStatements = `const __value = await (async () => {${code}\n})(); ${finish}`;
  // 式として読めるかは、走らせずに本体の側で文法だけ確かめる（二重に走らせない）。
  return (await runIn(cdp, frame, parsesAsFunctionBody(asExpression) ? asExpression : asStatements)) as string;
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (body: string) => unknown;

function parsesAsFunctionBody(body: string): boolean {
  try {
    new AsyncFunction(body);
    return true;
  } catch {
    return false;
  }
}

function waitTimeout(text: string | undefined, fallback: number): number {
  const timeout = text === undefined ? fallback : Number(text);
  if (!(timeout >= 0.1 && timeout <= waitTimeoutLimit)) throw new ControlError(`--timeout は 0.1〜${waitTimeoutLimit} 秒の数で指定すること: ${text}`);
  return timeout;
}

async function waitCommand(cdp: Cdp, surface: Surface, args: string[]): Promise<string> {
  const text = takeOption(args, '--text');
  const selector = takeOption(args, '--selector');
  const js = takeOption(args, '--js');
  const url = takeOption(args, '--url');
  const idle = takeFlag(args, '--idle');
  const gone = takeFlag(args, '--gone');
  const timeout = waitTimeout(takeOption(args, '--timeout'), 10);
  const label = takeOption(args, '--frame');
  const ms = takeOption(args, '--ms');
  if (args[0]) throw new ControlError(`wait に余分な引数がある: ${args[0]}`);
  if (ms !== undefined) {
    const time = Number(ms);
    if (!(time >= 0 && time <= waitTimeoutLimit * 1000)) throw new ControlError(`--ms は 0〜${waitTimeoutLimit * 1000} の数で指定すること: ${ms}`);
    if (text !== undefined || selector !== undefined || js !== undefined || url !== undefined || idle || gone || label) throw new ControlError('--ms はほかの条件と一緒に使えない。');
    await sleep(time);
    return `${surface.line()}\nwait: ${time}ms 待った`;
  }
  const inPage = text !== undefined || selector !== undefined || js !== undefined;
  if (label && !inPage) throw new ControlError('--frame には、--text、--selector、--js のどれかが要る。');
  if (gone && idle) throw new ControlError('--gone と --idle は一緒に使えない。');
  if (!inPage && url === undefined && !idle) {
    if (gone) throw new ControlError('--gone には、--text、--selector、--js、--url のどれかが要る。');
    return surface.after();
  }
  const network = idle ? await watchNetwork(cdp.wc) : undefined;
  try {
    return await waitLoop(cdp, surface, { text, selector, js, url, gone }, label, timeout, network);
  } finally {
    network?.release();
  }
}

async function waitLoop(cdp: Cdp, surface: Surface, conditions: WaitConditions, label: string | undefined, timeout: number, network: NetworkWatch | undefined): Promise<string> {
  const wc = surface.wc;
  const page = surface.page;
  const started = Date.now();
  const deadline = started + timeout * 1000;
  let last = '（まだ確かめられていない）';
  // 常駐の見張りを足さないよう、尋ねるのはこの命令の間だけ。読み込み中は終わるまで待ち、移った先で確かめ続ける。
  // 中の枠（広告や通話の iframe）はいつまでも読み込み中のことがあり、主フレームの load もそれを待つので、
  // 読み込みの終わりは待たない（--idle だけは待つ）。移る先の最初の応答を待っている間だけは、移る前の文書で成り立ったのを取り違えないよう、成り立ったとしない。
  for (;;) {
    if (!wc.isLoading() && page?.log.failure) throw new ControlError(`読み込みに失敗: ${page.log.failure}\n${surface.line()}`);
    const report = await Promise.race([
      checkWait(cdp, conditions, label),
      sleep(Math.max(100, deadline - Date.now())).then(() => undefined),
    ]);
    if (report) {
      const quiet = network && !wc.isLoading() && network.quietFor() >= idleQuiet;
      const idleDetail = !network ? '' : quiet ? `通信: ${idleQuiet}ms 途切れている` : wc.isLoading() ? '通信: 読み込み中' : `通信: 終わっていないもの ${network.pending()} 件`;
      last = [report.detail, idleDetail].filter(Boolean).join('; ');
      if (report.met && (!network || quiet) && !wc.isWaitingForResponse()) {
        const elapsed = ((Date.now() - started) / 1000).toFixed(1);
        return `${surface.line()}\nwait: 条件が成り立った（${elapsed} 秒後）\n${last}`;
      }
    }
    if (Date.now() >= deadline) {
      throw new ControlError(`条件が成り立たないまま ${timeout} 秒たった。\n最後に見えた状態: ${last}\n${await pageSummary(cdp, wc)}\n${surface.line()}`);
    }
    await sleep(100);
  }
}

/** 時間切れのときに、まだ描いている途中なのか、探し方が違うのかを見分ける手がかり。 */
async function pageSummary(cdp: Cdp, wc: WebContents): Promise<string> {
  if (wc.isWaitingForResponse()) return 'ページの様子: 移る先の応答を待っている';
  try {
    const count = await countInteractive(cdp);
    const page = (await runIn(cdp, await frameByLabel(cdp, undefined), 'return [document.body ? document.body.innerText.length : 0, document.readyState];')) as [number, string];
    const loading =
      page[1] === 'loading' ? '文書を読み込み中' : page[1] === 'interactive' ? '文書は読み終え、画像や中の枠（iframe）を待っている' : wc.isLoading() ? '読み込み中' : '読み込みは終わっている';
    return `ページの様子: 操作できる要素 ${count} 個（iframe の中も）、主フレームの本文 ${page[0]} 字、${loading}`;
  } catch {
    return `ページの様子: ${wc.isLoading() ? '読み込み中' : '読み込みは終わっている'}（中は読めなかった）`;
  }
}

interface WaitConditions {
  text?: string;
  selector?: string;
  js?: string;
  url?: string;
  gone: boolean;
}

async function checkWait(cdp: Cdp, conditions: WaitConditions, label: string | undefined): Promise<{ met: boolean; detail: string }> {
  const results: { present: boolean; label: string }[] = [];
  if (conditions.url !== undefined) {
    const now = cdp.wc.getURL();
    results.push({ present: matchesPattern(conditions.url, now), label: `url ${conditions.url}: 今は ${now}` });
  }
  if (conditions.text === undefined && conditions.selector === undefined && conditions.js === undefined) {
    return { met: conditions.gone ? results.every((r) => !r.present) : results.every((r) => r.present), detail: results.map((r) => r.label).join('; ') };
  }
  try {
    // ページが移るとフレームも変わるので、毎回引き直す。
    const frame = await frameByLabel(cdp, label);
    if (conditions.text !== undefined || conditions.selector !== undefined) {
      const value = (await runIn(cdp, frame, scripts.waitCondition, { text: conditions.text ?? null, selector: conditions.selector ?? null })) as {
        text?: boolean;
        selector?: number;
      };
      if (conditions.text !== undefined) results.push({ present: !!value.text, label: `text "${conditions.text}": ${value.text ? 'ある' : 'ない'}` });
      if (conditions.selector !== undefined) {
        results.push({ present: (value.selector ?? 0) > 0, label: `selector ${conditions.selector}: 見えている要素 ${value.selector ?? 0} 個` });
      }
    }
    if (conditions.js !== undefined) {
      const json = await evaluate(cdp, frame, conditions.js);
      results.push({ present: !['null', 'false', '0', '""'].includes(json), label: `js: ${json}` });
    }
  } catch (error) {
    return { met: false, detail: `（尋ねられなかった: ${error instanceof Error ? error.message : String(error)}）` };
  }
  const met = conditions.gone ? results.every((r) => !r.present) : results.every((r) => r.present);
  return { met, detail: (conditions.gone ? '消えるのを待っている: ' : '') + results.map((r) => r.label).join('; ') };
}


interface Recorder {
  start(wc: WebContents): Promise<void>;
  stop(wc: WebContents): Promise<string>;
  /** --reload で、読み終えてから止めるまで待つ ms。 */
  wait: number;
}

/** trace・profiler・coverage の start・stop・--reload。 */
async function recordCommand(page: Page, surface: Surface, args: string[], name: string, recorder: Recorder): Promise<string> {
  const wc = page.webContents;
  const reload = takeFlag(args, '--reload');
  const how = args[0];
  if (reload) {
    if (how !== undefined) throw new ControlError('--reload は start・stop と一緒に使わない。');
    await recorder.start(wc);
    page.log.failure = undefined;
    wc.reload();
    try {
      await settled(surface);
      await sleep(recorder.wait);
    } catch (error) {
      await recorder.stop(wc).catch(() => {});
      throw error;
    }
    return `${surface.line()}\n${await recorder.stop(wc)}`;
  }
  if (how === 'start') {
    await recorder.start(wc);
    return `${surface.line()}\n記録を始めた。ページを触ってから ${name} stop で止める`;
  }
  if (how === 'stop') return `${surface.line()}\n${await recorder.stop(wc)}`;
  throw new ControlError(`${name} start、${name} stop、${name} --reload のどれか。`);
}

// MARK: requests

async function requests(page: Page, surface: Surface, number: number, args: string[], options: PageOptions): Promise<string> {
  const wc = page.webContents;
  const json = takeFlag(args, '--json');
  const har = takeOption(args, '--har');
  const filter = parseFilter(takeOption(args, '--url'), takeOption(args, '--type'), takeFlag(args, '--failed'));
  const start = takeFlag(args, '--start');
  const reload = takeFlag(args, '--reload');
  const stop = takeFlag(args, '--stop');
  if (args[0]) throw new ControlError(`requests に余分な引数がある: ${args[0]}`);
  const sink = (level: string, text: string) => page.log.append(level, text);
  if (start) {
    await startRecording(wc, sink);
    return `${surface.line()}\n記録を始めた。ページを触ってから requests で読む（requests --stop で止める）`;
  }
  if (reload) {
    await startRecording(wc, sink);
    page.log.failure = undefined;
    wc.reload();
    await settled(surface);
    await quiet(wc);
  }
  if (stop) await stopRecording(wc);
  const recording = recordingOf(wc);
  if (!recording) throw new ControlError('まだ記録していない。requests --reload（読み直して記録）か requests --start（今から記録）を使うこと。');
  if (har !== undefined) {
    const data = requestsHar(recording.log, filter);
    fs.writeFileSync(har, JSON.stringify(data, null, 1));
    const count = data.log.entries.length;
    return `${surface.line()}\n${har} に ${count} 件を HAR で書き出した（応答の中身は入れていない。response <番号> --save で取る）`;
  }
  const limit = options.limit ?? 200;
  if (json) return requestsJson(recording.log, number, filter, limit);
  const state = recording.active ? '記録中（requests --stop で止める。response <番号> で中身）' : '記録は止めてある';
  return `${surface.line()}\n${state}\n${requestsText(recording.log, filter, limit)}`;
}

/** 通信が 500ms 途切れるまで待つ（最大 10 秒）。読み込みの後に遅れて出る通信も拾うため。 */
async function quiet(wc: WebContents): Promise<void> {
  const log = recordingOf(wc)?.log;
  if (!log) return;
  const deadline = Date.now() + 10_000;
  let count = -1;
  while (Date.now() < deadline) {
    const pending = log.entries.filter((e) => e.ended === undefined).length;
    if (log.entries.length === count && pending === 0) return;
    count = log.entries.length;
    await sleep(500);
  }
}

async function response(page: Page, args: string[], options: PageOptions): Promise<string> {
  const save = takeOption(args, '--save');
  const recording = recordingOf(page.webContents);
  const entry = recording?.log.find(integer(args[0]?.replace(/^#/, ''), '通信の番号'));
  if (!entry) throw new ControlError(`#${args[0]} の通信は記録にない。requests で番号を確かめること。`);
  const head = responseHead(entry);
  if (entry.type === 'websocket') return `${head}\n${socketFramesText(entry, options.limit ?? 50)}`;
  let body: { body: string; base64Encoded: boolean };
  try {
    body = await responseBody(page.webContents, entry.session, entry.requestId);
  } catch (error) {
    return `${head}\n中身: （取れなかった: ${error instanceof Error ? error.message : String(error)}）`;
  }
  const bytes = Buffer.from(body.body, body.base64Encoded ? 'base64' : 'utf8');
  if (save) {
    fs.writeFileSync(save, bytes);
    return `${head}\n中身: ${bytes.length} バイトを ${save} に書いた`;
  }
  if (body.base64Encoded) return `${head}\n中身: バイナリ ${bytes.length} バイト（--save <保存先> で書き出せる）`;
  const limit = options.limit ?? 20_000;
  const text = body.body.length > limit ? `${body.body.slice(0, limit)}\n… （以下省略。全 ${body.body.length} 文字。--limit で増やせる）` : body.body;
  return `${head}\n中身:\n${text}`;
}
