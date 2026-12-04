// ページ内のキー操作（preload）と本体のあいだの受け渡し。Electron に依らないので、preload も本体も読む。

export const keyNavChannel = {
  /** ページが読み込まれたとき、使ってよいかを尋ねる（invoke）。 */
  hello: 'hane:keynav:hello',
  /** 本体へ頼む。 */
  request: 'hane:keynav:request',
  /** 使ってよいかが変わった知らせ（本体からページへ）。 */
  enabled: 'hane:keynav:enabled',
} as const;

export type KeyNavRequest =
  | { command: 'back' | 'forward' | 'reload' | 'nextTab' | 'previousTab' | 'closeTab' | 'reopenClosedTab' | 'focusAddressBar' | 'copyURL' }
  | { command: 'openTab'; url: string };

const simple = new Set(['back', 'forward', 'reload', 'nextTab', 'previousTab', 'closeTab', 'reopenClosedTab', 'focusAddressBar', 'copyURL']);

/** ページから来た値は信用せず、知っている形だけ通す。リンクは http(s) と、file のページからの file だけ。 */
export function parseRequest(raw: unknown, fromProtocol: string): KeyNavRequest | undefined {
  const body = raw as { command?: unknown; url?: unknown } | null;
  if (typeof body?.command !== 'string') return undefined;
  if (simple.has(body.command)) return { command: body.command } as KeyNavRequest;
  if (body.command !== 'openTab' || typeof body.url !== 'string') return undefined;
  try {
    const { protocol } = new URL(body.url);
    if (protocol === 'http:' || protocol === 'https:' || (protocol === 'file:' && fromProtocol === 'file:')) {
      return { command: 'openTab', url: body.url };
    }
  } catch {
    // URL として読めないものは捨てる。
  }
  return undefined;
}
