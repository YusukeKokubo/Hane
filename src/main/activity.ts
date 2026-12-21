// 本体全体で一つの、hanectl の命令とタブの開閉の記録（src/shared/activity.ts）。
// 開閉のきっかけは、呼び出しの外側で withCause に包んで渡す（AsyncLocalStorage）。いちばん外側のきっかけを使う。
// hanectl の命令には、接続が切れたら立つ AbortSignal も持たせる。打ち込みのような長い命令は、合間にこれを見て止まる。
import { AsyncLocalStorage } from 'node:async_hooks';
import { ActivityLog, type TabAction } from '../shared/activity.ts';

export const activity = new ActivityLog();

interface Context {
  cause: string;
  signal?: AbortSignal;
}

const storage = new AsyncLocalStorage<Context>();

/** fn の中で起きたタブの開閉を、cause がきっかけだったと記録する。外側ですでに決まっていれば、そちらを使う。 */
export function withCause<T>(cause: string, fn: () => T): T {
  if (storage.getStore()) return fn();
  return storage.run({ cause }, fn);
}

/** hanectl の命令を走らせる。signal は接続が切れたら立つ。 */
export function withCommand<T>(cause: string, signal: AbortSignal, fn: () => T): T {
  return storage.run({ cause, signal }, fn);
}

/** 走っている hanectl の命令の、接続が切れたら立つ印。命令の外では undefined。 */
export function commandSignal(): AbortSignal | undefined {
  return storage.getStore()?.signal;
}

/** fallback は、withCause の外で起きたときのきっかけ。 */
export function recordTab(action: TabAction, tab: string, url: string, fallback = 'きっかけ不明'): void {
  activity.tab(action, tab, url, storage.getStore()?.cause ?? fallback);
}
