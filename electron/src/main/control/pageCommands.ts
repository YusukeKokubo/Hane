// ページを読む・触る命令と、窓まわりの画面（ui）を読む・触る命令。control.ts の switch から呼ばれる。
// 名前と出力の形は Swift 版（Sources/ControlWire/ControlHelp.swift）に合わせる。
import type { WebContents } from 'electron';
import type { HaneWindow } from '../window.ts';
import type { Page } from '../page.ts';
import { ControlError, framePath, frameLabel, integer, takeFlag, takeOption, takePageOptions, type PageOptions } from './args.ts';
import { frameAt, mainFrame, run, runFollowingFrames, runJson, snapshotLines, type Located, type Point, type Surface } from './frames.ts';
import * as input from './input.ts';
import { parseModifiers, parsePageKey, typedStrokes } from './keys.ts';
import { parseFilter, requestsJson, requestsText, responseHead } from './requests.ts';
import { recordingOf, responseBody, startRecording, stopRecording } from './network.ts';
import fs from 'node:fs';
import * as scripts from './scripts.ts';
import { withCdp } from './cdp.ts';

export interface PageCommandContext {
  w: HaneWindow;
  /** ui コマンドの返事に使う窓の様子の文。 */
  uiText(): string;
}

const names = new Set([
  'snapshot', 'text', 'eval', 'click', 'dblclick', 'fill', 'type', 'press', 'scroll', 'wait',
  'page-click', 'page-hover', 'page-wheel', 'page-key', 'page-type', 'logs', 'requests', 'response', 'cdp',
  'ui-snapshot', 'ui-click', 'ui-fill',
]);

/** 受け持つ命令なら返事（Promise）を、そうでなければ undefined を返す。 */
export function pageCommand(context: PageCommandContext, name: string, rest: string[]): Promise<string> | undefined {
  if (!names.has(name)) return undefined;
  return execute(context, name, [...rest]);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const waitTimeoutLimit = 100;
const loadTimeout = 30_000;

async function execute(context: PageCommandContext, name: string, args: string[]): Promise<string> {
  const { w } = context;
  const options = takePageOptions(args);
  if (name.startsWith('ui-')) return uiCommand(context, name, args, options);

  // type は、番号と文字なら fill と同じ。それ以外は窓まわりの入力欄へ打つ（Swift 版の type）。
  if (name === 'type' && !(args.length >= 2 && /^\d+$/.test(args[0]!))) return typeIntoUi(context, args);

  const { page, number } = target(w, options);
  const surface = surfaceOf(w, page, number);
  switch (name) {
    case 'snapshot':
      return `${surface.line()}\n${await snapshotLines(page.webContents, options.limit ?? 300, page.webContents.isLoading())}`;
    case 'text': {
      const path = takeOption(args, '--frame');
      const at = await frameAt(path ? framePath(path) : [], mainFrame(page.webContents));
      const body = (await run(at.frame, scripts.text, { limit: options.limit ?? 50_000 })) as string;
      return `${surface.line()}${path ? `\n${frameLabel(framePath(path))} — ${at.frame.url}` : ''}\n\n${body}`;
    }
    case 'eval': {
      const path = takeOption(args, '--frame');
      if (args.length === 0) throw new ControlError('JavaScriptがない。例: eval "document.title"');
      const at = await frameAt(path ? framePath(path) : [], mainFrame(page.webContents));
      return evaluate(at, args.join(' '));
    }
    case 'click':
    case 'dblclick':
      return act(page, surface, name, integer(args[0], '要素の番号'), '');
    case 'fill':
    case 'type':
      if (args.length < 2) throw new ControlError('入力する文字列がない。例: fill 3 "hello"');
      return act(page, surface, 'fill', integer(args[0], '要素の番号'), args.slice(1).join(' '));
    case 'press': {
      if (args.length === 0) throw new ControlError('キー名がない');
      return act(page, surface, 'press', args[1] === undefined ? 0 : integer(args[1], '要素の番号'), args[0]!);
    }
    case 'scroll':
      return scroll(page, surface, args);
    case 'wait':
      return waitCommand(page, surface, args);
    case 'page-click': {
      const right = takeFlag(args, '--right');
      const modifiers = parseModifiers((takeOption(args, '--with') ?? '').split('+').filter(Boolean));
      return pageClick(w, page, number, surface, args[0], { right, modifiers });
    }
    case 'page-hover': {
      requireShown(w, page, number);
      const { point, description } = await locate(page.webContents, args[0]);
      await input.hover(page.webContents, point.x, point.y);
      return `hovering ${description} at ${Math.round(point.x)},${Math.round(point.y)}`;
    }
    case 'page-wheel': {
      const count = integer(takeOption(args, '--count') ?? '10', '--count');
      const at = takeOption(args, '--at') ?? '100,100';
      const [dx, dy] = args.map(Number);
      if (args.length !== 2 || Number.isNaN(dx) || Number.isNaN(dy)) throw new ControlError('横と縦の量を数で並べること。例: page-wheel -20 0');
      requireShown(w, page, number);
      const { point, description } = await locate(page.webContents, at);
      await input.wheel(page.webContents, point.x, point.y, dx!, dy!, count);
      return `wheeled ${dx},${dy} x${count} on ${description}\n${surface.line()}`;
    }
    case 'page-key': {
      if (args.length === 0) throw new ControlError('キーがない。例: page-key j、page-key g g、page-key shift+g');
      const strokes = args.map((spec) => ({ kind: 'key' as const, key: parsePageKey(spec) }));
      requireShown(w, page, number);
      await input.sendStrokes(page.webContents, strokes);
      return `sent ${args.join(' ')}\n${surface.line()}`;
    }
    case 'page-type': {
      if (args.length === 0) throw new ControlError("打つ文字列がない。例: page-type '/heading'");
      const text = args.join(' ');
      requireShown(w, page, number);
      await input.sendStrokes(page.webContents, typedStrokes(text));
      return `typed ${[...text].length} characters\n${surface.line()}`;
    }
    case 'cdp': {
      const method = args[0];
      if (!method) throw new ControlError('メソッドがない。例: cdp Page.getFrameTree、cdp Runtime.evaluate \'{"expression":"1+1"}\'');
      const params = args[1] ? JSON.parse(args.slice(1).join(' ')) : {};
      return withCdp(page.webContents, async (cdp) => JSON.stringify(await cdp.send(method, params), null, 2));
    }
    case 'logs': {
      const out = `${surface.line()}\n${page.log.format(options.limit ?? 50)}`;
      if (options.clear) page.log.clear();
      return out;
    }
    case 'requests':
      return requests(page, surface, number, args, options);
    case 'response':
      return response(page, args, options);
  }
  throw new ControlError(`知らない命令: ${name}`);
}

// MARK: 相手のタブ

function target(w: HaneWindow, options: PageOptions): { page: Page; number: number } {
  const tabs = w.store.visibleTabs();
  const index = options.tab === undefined ? tabs.findIndex((t) => t.id === w.store.selectedId()) : options.tab - 1;
  const tab = tabs[index];
  if (!tab) throw new ControlError(options.tab === undefined ? '選んでいるタブがない' : `${options.tab} 番目のタブはない`);
  const page = w.pageOf(tab.id);
  if (!page) throw new ControlError('このタブにはまだページがない（まっさらか眠っている）。先に `open <URL>` か `select` を行うこと。');
  return { page, number: index + 1 };
}

function surfaceOf(w: HaneWindow, page: Page, number: number): Surface {
  return {
    wc: page.webContents,
    line() {
      const wc = page.webContents;
      const selected = w.selectedPage() === page ? '*' : ' ';
      return `${selected}${number}. ${wc.getTitle() || wc.getURL()}  ${wc.getURL()}`;
    },
  };
}

/** 本物の入力は、窓に出ているタブにしか渡せない（隠れた Web ビューは入力を受けない）。 */
function requireShown(w: HaneWindow, page: Page, number: number): void {
  if (w.selectedPage() !== page) throw new ControlError(`画面に出ているタブにしか入力を渡せない。先に \`select ${number}\` を行うこと。`);
}

// MARK: 読み込みを待つ

/** 読み込みが終わるのを待ってから、タブの行を返す。 */
async function settled(page: Page, surface: Surface): Promise<string> {
  const wc = page.webContents;
  // 操作から読み込み開始までに少し間があるので、先に一拍おく。
  await sleep(250);
  const deadline = Date.now() + loadTimeout;
  while (wc.isLoading() && Date.now() < deadline) await sleep(100);
  if (page.log.failure) throw new ControlError(`読み込みに失敗: ${page.log.failure}\n${surface.line()}`);
  return surface.line() + (wc.isLoading() ? '\n（まだ読み込み中。`wait` で続きを待てる）' : '');
}

// MARK: 操作

async function act(page: Page, surface: Surface, action: string, ref: number, text: string): Promise<string> {
  // 以前の読み込み失敗が残っていると、この操作の結果と取り違える。
  page.log.failure = undefined;
  const { reply, located } = await runFollowingFrames(page.webContents, scripts.act, { ref, action, text });
  if (typeof reply.error === 'string') throw new ControlError(reply.error);
  const state = await settled(page, surface);
  if (action !== 'click') return state;
  // 読めなかったとき（フレームが消えたなど）は、何かが変わったとみなす。
  const effect = (await run(located.frame, scripts.clickEffect).catch(() => undefined)) as { changed: boolean; layers: string[] } | undefined;
  if (effect && effect.layers.length > 0) {
    return `${state}\n（手前の層が出た: ${effect.layers.join('、')}。中身は snapshot の頭に出る）`;
  }
  if (effect?.changed === false) {
    return `${state}\n（click の後、ページの DOM もフォーカスも変わらなかった。効いていなければ page-click ${ref} を試すこと）`;
  }
  return state;
}

async function scroll(page: Page, surface: Surface, args: string[]): Promise<string> {
  const where = args[0] ?? 'down';
  const amount = args[1] === undefined ? 0 : integer(args[1], '画素数');
  if (/^\d+$/.test(where)) {
    // 番号の要素を画面の真ん中へ。
    const { reply } = await runFollowingFrames(page.webContents, scripts.locate, { ref: Number(where), x: 0, y: 0 }, { reveal: true });
    if (typeof reply.error === 'string') throw new ControlError(reply.error);
    return `${surface.line()}\nscrolled to ${where}`;
  }
  if (!['down', 'up', 'top', 'bottom', 'pagedown', 'pageup'].includes(where)) {
    throw new ControlError('scroll は down、up、top、bottom、pagedown、pageup か要素の番号で指すこと。例: scroll down 400');
  }
  const position = await run(page.webContents.mainFrame, scripts.scroll, { where, amount });
  return `${surface.line()}\nscroll: ${position}（今の位置 / 一番下の位置）`;
}

// MARK: 位置を測って本物の入力

async function locate(wc: WebContents, reference: string | undefined): Promise<{ point: Point; description: string }> {
  if (reference === undefined) throw new ControlError('要素の番号か位置がない');
  let ref = 0;
  let x = 0;
  let y = 0;
  if (/^\d+$/.test(reference)) {
    ref = Number(reference);
  } else {
    const parts = reference.split(',').map((p) => Number(p.trim()));
    if (parts.length !== 2 || parts.some((n) => Number.isNaN(n))) throw new ControlError(`要素の番号か、x,y の位置で指すこと: ${reference}`);
    [x, y] = parts as [number, number];
  }
  // 子フレームの要素なら、外側のフレームで iframe を表示範囲へ出してから、中で要素を測る。
  const { reply, path } = await runFollowingFrames(wc, scripts.locate, { ref, x, y }, { reveal: true });
  if (typeof reply.error === 'string') throw new ControlError(reply.error);
  const point = { x: reply.x as number, y: reply.y as number };
  const description = reply.target as string;
  if (path.length === 0) return { point, description };

  // 中で要素をスクロールすると外側も動くことがあるので、測り終えてから iframe の位置を測り直す。
  const located = await frameAt(path, mainFrame(wc));
  const inner = { ...point };
  for (const level of [...located.levels].reverse()) {
    inner.x += level.origin.x;
    inner.y += level.origin.y;
    if (inner.x < 0 || inner.y < 0 || inner.x >= level.viewport.width || inner.y >= level.viewport.height) {
      throw new ControlError(`番号 ${reference} の要素は ${frameLabel(path)} の中にあるが、外側のフレームの表示範囲から外れていて押せない。`);
    }
  }
  return { point: inner, description: `${description} in ${frameLabel(path)}` };
}

async function pageClick(
  w: HaneWindow,
  page: Page,
  number: number,
  surface: Surface,
  reference: string | undefined,
  options: { right: boolean; modifiers: ReturnType<typeof parseModifiers> },
): Promise<string> {
  requireShown(w, page, number);
  const { point, description } = await locate(page.webContents, reference);
  page.log.failure = undefined;
  await input.click(page.webContents, point.x, point.y, options);
  const state = await settled(page, surface);
  return `${options.right ? 'right-clicked' : 'clicked'} ${description} at ${Math.round(point.x)},${Math.round(point.y)}\n${state}`;
}

// MARK: eval

/** 式ならその値を、文の並びなら return した値を、JSON にして返す。 */
async function evaluate(at: Located, code: string): Promise<string> {
  const finish = 'return JSON.stringify(__value === undefined ? null : __value);';
  const asExpression = `const __value = await (${code}\n); ${finish}`;
  const asStatements = `const __value = await (async () => {${code}\n})(); ${finish}`;
  // 式として読めるかは、走らせずに本体の側で文法だけ確かめる（ページの CSP に邪魔されず、二重にも走らない）。
  return (await run(at.frame, parsesAsFunctionBody(asExpression) ? asExpression : asStatements)) as string;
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

// MARK: wait

async function waitCommand(page: Page, surface: Surface, args: string[]): Promise<string> {
  const text = takeOption(args, '--text');
  const selector = takeOption(args, '--selector');
  const js = takeOption(args, '--js');
  const gone = takeFlag(args, '--gone');
  const timeoutText = takeOption(args, '--timeout');
  const timeout = timeoutText === undefined ? 10 : Number(timeoutText);
  if (!(timeout >= 0.1 && timeout <= waitTimeoutLimit)) throw new ControlError(`--timeout は 0.1〜${waitTimeoutLimit} 秒の数で指定すること: ${timeoutText}`);
  const framePathText = takeOption(args, '--frame');
  const path = framePathText ? framePath(framePathText) : undefined;
  if (args[0]) throw new ControlError(`wait に余分な引数がある: ${args[0]}`);
  if (text === undefined && selector === undefined && js === undefined) {
    if (gone || path) throw new ControlError('--gone と --frame には、--text、--selector、--js のどれかが要る。');
    return settled(page, surface);
  }

  const wc = page.webContents;
  const started = Date.now();
  const deadline = started + timeout * 1000;
  let last = '（まだ確かめられていない）';
  // 常駐の見張りを足さないよう、尋ねるのはこの命令の間だけ。読み込み中は終わるまで待ち、移った先で確かめ続ける。
  for (;;) {
    if (!wc.isLoading()) {
      if (page.log.failure) throw new ControlError(`読み込みに失敗: ${page.log.failure}\n${surface.line()}`);
      const report = await Promise.race([
        checkWait(wc, { text, selector, js, gone }, path),
        sleep(Math.max(100, deadline - Date.now())).then(() => undefined),
      ]);
      if (report) {
        last = report.detail;
        if (report.met && !wc.isLoading()) {
          const elapsed = ((Date.now() - started) / 1000).toFixed(1);
          return `${surface.line()}\nwait: 条件が成り立った（${elapsed} 秒後）\n${last}`;
        }
      }
    }
    if (Date.now() >= deadline) {
      throw new ControlError(
        `条件が成り立たないまま ${timeout} 秒たった。\n最後に見えた状態: ${last}${wc.isLoading() ? '\n（まだ読み込み中）' : ''}\n${surface.line()}`,
      );
    }
    await sleep(100);
  }
}

async function checkWait(
  wc: WebContents,
  conditions: { text?: string; selector?: string; js?: string; gone: boolean },
  path: number[] | undefined,
): Promise<{ met: boolean; detail: string }> {
  const results: { present: boolean; label: string }[] = [];
  try {
    const at = await frameAt(path ?? [], mainFrame(wc));
    if (conditions.text !== undefined || conditions.selector !== undefined) {
      const value = (await run(at.frame, scripts.waitCondition, { text: conditions.text ?? null, selector: conditions.selector ?? null })) as {
        text?: boolean;
        selector?: number;
      };
      if (conditions.text !== undefined) results.push({ present: !!value.text, label: `text "${conditions.text}": ${value.text ? 'ある' : 'ない'}` });
      if (conditions.selector !== undefined) {
        results.push({ present: (value.selector ?? 0) > 0, label: `selector ${conditions.selector}: 見えている要素 ${value.selector ?? 0} 個` });
      }
    }
    if (conditions.js !== undefined) {
      const json = await evaluate(at, conditions.js);
      results.push({ present: !['null', 'false', '0', '""'].includes(json), label: `js: ${json}` });
    }
  } catch (error) {
    return { met: false, detail: `（尋ねられなかった: ${error instanceof Error ? error.message : String(error)}）` };
  }
  const met = conditions.gone ? results.every((r) => !r.present) : results.every((r) => r.present);
  return { met, detail: (conditions.gone ? '消えるのを待っている: ' : '') + results.map((r) => r.label).join('; ') };
}

// MARK: requests

async function requests(page: Page, surface: Surface, number: number, args: string[], options: PageOptions): Promise<string> {
  const wc = page.webContents;
  const json = takeFlag(args, '--json');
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
    await settled(page, surface);
    await quiet(wc);
  }
  if (stop) await stopRecording(wc);
  const recording = recordingOf(wc);
  if (!recording) throw new ControlError('まだ記録していない。requests --reload（読み直して記録）か requests --start（今から記録）を使うこと。');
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

// MARK: 窓まわりの画面（ui）

function uiSurface(context: PageCommandContext): Surface {
  return { wc: context.w.ui.webContents, line: () => '窓まわりの画面' };
}

async function uiCommand(context: PageCommandContext, name: string, args: string[], options: PageOptions): Promise<string> {
  const surface = uiSurface(context);
  const wc = surface.wc;
  switch (name) {
    case 'ui-snapshot':
      return `${surface.line()}\n${await snapshotLines(wc, options.limit ?? 300, false)}`;
    case 'ui-click': {
      // タブは mousedown で選ぶので、click() ではなく本物のマウスで押す。
      const { point } = await locate(wc, args[0]);
      await input.click(wc, point.x, point.y, { right: false, modifiers: [] });
      // 画面は本体からの知らせで描き直すので、少し待ってから様子を返す。
      await sleep(150);
      return context.uiText();
    }
    case 'ui-fill': {
      if (args.length < 2) throw new ControlError('入力する文字列がない。例: ui-fill 3 "hello"');
      const reply = await runJson(wc.mainFrame, scripts.act, { ref: integer(args[0], '部品の番号'), action: 'fill', text: args.slice(1).join(' ') });
      if (typeof reply.error === 'string') throw new ControlError(reply.error);
      await sleep(150);
      return context.uiText();
    }
  }
  throw new ControlError(`知らない命令: ${name}`);
}

/** フォーカスのある入力欄（アドレスバーなど）へ、本物のキーで打つ。 */
async function typeIntoUi(context: PageCommandContext, args: string[]): Promise<string> {
  const replace = takeFlag(args, '--replace');
  if (args.length === 0) throw new ControlError('打つ文字列がない。例: type --replace example.com、type 3 hello（番号つきは fill と同じ）');
  const wc = context.w.ui.webContents;
  if (replace) {
    wc.focus();
    wc.selectAll();
  }
  await input.sendStrokes(wc, typedStrokes(args.join(' ')));
  return context.uiText();
}
