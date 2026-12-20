// init-script: ページのスクリプトより先に走らせる JS。登録している間だけ CDP を付けたままにする。
import type { WebContents } from 'electron';
import { ControlError } from './args.ts';
import { Cdp } from './cdp.ts';

const holder = 'init-script';

interface InitScripts {
  cdp: Cdp;
  /** CDP の identifier と中身。 */
  scripts: { id: string; source: string }[];
}

const states = new WeakMap<WebContents, InitScripts>();

/** DevTools を開くなどして CDP が外れていれば、登録も消えている。 */
function live(wc: WebContents): InitScripts | undefined {
  const state = states.get(wc);
  if (state && !state.cdp.isHeld(holder)) {
    states.delete(wc);
    return undefined;
  }
  return state;
}

/** 次の読み込みから、主フレームと同じプロセスの iframe で先に走らせる。文法の誤りがあれば登録せずに断る。 */
export async function addInitScript(wc: WebContents, source: string): Promise<void> {
  try {
    // 文法を確かめるだけで、走らせない。
    new Function(source);
  } catch (error) {
    throw new ControlError(`JavaScript を読めない: ${error instanceof Error ? error.message : String(error)}`);
  }
  let state = live(wc);
  const cdp = state?.cdp ?? (await Cdp.open(wc, holder));
  try {
    // Page を有効にしないと、登録しても走らない。
    await cdp.send('Page.enable');
    const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
    if (!state) states.set(wc, (state = { cdp, scripts: [] }));
    state.scripts.push({ id: identifier, source });
  } finally {
    if (!state) cdp.release(holder);
  }
}

export async function clearInitScripts(wc: WebContents): Promise<number> {
  const state = live(wc);
  if (!state) return 0;
  states.delete(wc);
  await Promise.all(state.scripts.map((s) => state.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: s.id }).catch(() => {})));
  state.cdp.release(holder);
  return state.scripts.length;
}

export function initScriptsText(wc: WebContents): string {
  const scripts = live(wc)?.scripts ?? [];
  if (scripts.length === 0) return '（登録していない）';
  return scripts.map((s, i) => `${i + 1}. ${s.source.length > 120 ? `${s.source.slice(0, 120)}…` : s.source}`.replace(/\s*\n\s*/g, ' ')).join('\n');
}
