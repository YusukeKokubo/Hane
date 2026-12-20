// logpoint: スクリプトの行に、ページを止めずに式の値を console へ出す印を付ける（DevTools のログポイント）。
// 印の条件式の中で console.log を呼ぶ。console.log は undefined を返すので、条件は成り立たず止まらない。
// 付けている間は Debugger を有効にしたまま CDP を付けておく。
import type { WebContents } from 'electron';
import { ControlError } from './args.ts';
import { Cdp, type SessionId } from './cdp.ts';

const holder = 'logpoint';
const maxScripts = 1000;

interface Logpoint {
  spec: string;
  expression: string;
  /** session ごとの breakpointId と、今の文書で当たったスクリプトの位置の数。 */
  ids: { session: SessionId; id: string }[];
  resolved: number;
}

interface Logpoints {
  cdp: Cdp;
  points: Logpoint[];
  /** 読み込まれたスクリプトの URL。当たらなかったときに候補を出すため。 */
  scripts: Set<string>;
  off: (() => void)[];
}

const states = new WeakMap<WebContents, Logpoints>();

/** DevTools を開くなどして CDP が外れていれば、印も消えている。 */
function live(wc: WebContents): Logpoints | undefined {
  const state = states.get(wc);
  if (state && !state.cdp.isHeld(holder)) {
    states.delete(wc);
    return undefined;
  }
  return state;
}

/** `<URL の部分>:<行>[:<列>]`。行と列は 1 から数える。 */
export function parseLogpointSpec(spec: string): { url: string; line: number; column?: number } {
  const match = /^(.+?):(\d+)(?::(\d+))?$/.exec(spec);
  if (!match || Number(match[2]) < 1 || (match[3] !== undefined && Number(match[3]) < 1)) {
    throw new ControlError(`場所は <URL の部分>:<行>[:<列>] で指すこと（1 から数える）: ${spec}。例: app.js:42、bundle.min.js:1:3051`);
  }
  return { url: match[1]!, line: Number(match[2]), column: match[3] === undefined ? undefined : Number(match[3]) };
}

/**
 * console.log の引数にするので、, で区切ると並べて出せる。式が例外を投げると、V8 は条件が成り立たないものとして
 * 黙って進むので、try で受けて誤りを出す。
 */
export function logpointCondition(spec: string, expression: string): string {
  const label = JSON.stringify(`[logpoint ${spec}]`);
  return `(() => { try { console.log(${label}, ${expression}); } catch (error) { console.log(${label}, '式が例外を投げた:', String(error)); } })()`;
}

async function enable(cdp: Cdp, session: SessionId): Promise<void> {
  await cdp.send('Debugger.enable', {}, session);
}

async function open(wc: WebContents): Promise<Logpoints> {
  const existing = live(wc);
  if (existing) return existing;
  const cdp = await Cdp.open(wc, holder);
  const scripts = new Set<string>();
  const off = [
    cdp.on('Debugger.scriptParsed', ({ url }) => {
      if (url && scripts.size < maxScripts) scripts.add(url);
    }),
    // ページの debugger 文や、ほかの理由で止まっても、すぐに動かす（印は止めないので、ここへは来ない）。
    cdp.on('Debugger.paused', (_params, session) => void cdp.send('Debugger.resume', {}, session).catch(() => {})),
    cdp.on('Debugger.breakpointResolved', ({ breakpointId }) => {
      const point = states.get(wc)?.points.find((p) => p.ids.some((i) => i.id === breakpointId));
      if (point) point.resolved++;
    }),
  ];
  try {
    for (const session of cdp.sessions()) await enable(cdp, session);
  } catch (error) {
    for (const f of off) f();
    cdp.release(holder);
    throw error;
  }
  const state = { cdp, points: [], scripts, off };
  states.set(wc, state);
  return state;
}

export async function addLogpoint(wc: WebContents, spec: string, expression: string): Promise<string> {
  try {
    // 文法を確かめるだけで、走らせない。
    new Function(`return [${expression}]`);
  } catch (error) {
    throw new ControlError(`式を読めない: ${error instanceof Error ? error.message : String(error)}`);
  }
  const { url, line, column } = parseLogpointSpec(spec);
  const state = await open(wc);
  const point: Logpoint = { spec, expression, ids: [], resolved: 0 };
  const urlRegex = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const session of state.cdp.sessions()) {
    const { breakpointId, locations } = await state.cdp.send(
      'Debugger.setBreakpointByUrl',
      { urlRegex, lineNumber: line - 1, columnNumber: column === undefined ? undefined : column - 1, condition: logpointCondition(spec, expression) },
      session,
    );
    point.ids.push({ session, id: breakpointId });
    point.resolved += locations.length;
  }
  state.points.push(point);
  if (point.resolved > 0) return `${spec} に付けた（${point.resolved} か所）。通るたびに logs に [logpoint ${spec}] として出る`;
  const word = url.toLowerCase();
  const candidates = [...state.scripts].filter((s) => s.toLowerCase().includes(word.split('/').at(-1)!)).slice(0, 10);
  return [
    `${spec} に付けたが、今読み込まれているスクリプトには当たる行がない（読み込まれたら効く。読み直しても残る）。`,
    candidates.length > 0 ? `名前の似たスクリプト:\n${candidates.map((s) => `  ${s}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

export async function clearLogpoints(wc: WebContents): Promise<number> {
  const state = live(wc);
  if (!state) return 0;
  states.delete(wc);
  for (const f of state.off) f();
  for (const session of state.cdp.sessions()) await state.cdp.send('Debugger.disable', {}, session).catch(() => {});
  state.cdp.release(holder);
  return state.points.length;
}

export function logpointsText(wc: WebContents): string {
  const points = live(wc)?.points ?? [];
  if (points.length === 0) return '（付けていない）';
  return points.map((p, i) => `${i + 1}. ${p.spec}  ${p.expression}${p.resolved === 0 ? '  （当たるスクリプトはまだない）' : ''}`).join('\n');
}
