// ページ一枚ぶんの記録。console 出力、未処理の例外、読み込み失敗を溜める（Swift 版の PageLog）。
import type { WebContents } from 'electron';

export interface LogEntry {
  date: Date;
  level: string;
  message: string;
  /** 未処理の例外の呼び出し元（"at …" の行）。 */
  stack?: string[];
  /** スタックが console の知らせより先に届いたとき、その知らせと突き合わせるための例外の一行目。 */
  awaiting?: string;
}

const capacity = 200;
const maxMessageLength = 2000;
const maxFrames = 12;
/** console の知らせとスタックを、同じ例外のものとみなす間隔。 */
const pairWindow = 2000;

export class PageLog {
  entries: LogEntry[] = [];
  /** 直前の読み込みの失敗。次の読み込みが始まるまで残り、命令の返事に添える。 */
  failure: string | undefined;

  append(level: string, message: string, date = new Date()): void {
    if (this.entries.length >= capacity) this.entries.splice(0, this.entries.length - capacity + 1);
    this.entries.push({ date, level, message: message.slice(0, maxMessageLength) });
  }

  /**
   * 未処理の例外。console の "Uncaught …"（場所つき）と、preload が送るスタックは、別の口から順不同で届くので、
   * 近くに届いた同じ例外の対を一つの記録にまとめる。
   */
  exception(part: { message: string } | { stack: string }, date = new Date()): void {
    const recent = this.entries.filter((e) => e.level === 'exception' && date.getTime() - e.date.getTime() < pairWindow);
    if ('stack' in part) {
      const [first = '', ...rest] = part.stack.split('\n');
      const head = first.trim();
      const frames = rest.map((l) => l.trim()).filter((l) => l.startsWith('at ')).slice(0, maxFrames);
      const pair = recent.find((e) => !e.stack && !e.awaiting && e.message.includes(head));
      if (pair) {
        pair.stack = frames;
        return;
      }
      this.append('exception', `Uncaught ${head}`, date);
      Object.assign(this.entries.at(-1)!, { stack: frames, awaiting: head });
      return;
    }
    const pair = recent.find((e) => e.awaiting !== undefined && part.message.includes(e.awaiting));
    if (pair) {
      pair.message = part.message.slice(0, maxMessageLength);
      pair.awaiting = undefined;
      return;
    }
    this.append('exception', part.message, date);
  }

  clear(): void {
    this.entries = [];
  }

  /** 古いものから時系列で、最後の limit 件。 */
  format(limit: number): string {
    const shown = limit === 0 ? [] : this.entries.slice(-limit);
    if (shown.length === 0) return '（記録なし）';
    return shown.map((e) => `${clock(e.date)} [${e.level}] ${e.message}${(e.stack ?? []).map((f) => `\n    ${f}`).join('')}`).join('\n');
  }
}

function clock(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

/** 開発用の実体の preload（src/preload/errors.ts）が、未処理の例外のスタックを送る口。 */
export const exceptionChannel = 'hane:page-exception';

/**
 * ページの出来事を記録へ流す。console 出力は開発用の実体だけ（普段使いでは溜めない）。
 * 未処理の例外は Chromium が console に "Uncaught …" として出すので、同じ口で拾える。そのスタックは preload から届く。
 */
export function watchPage(wc: WebContents, log: PageLog, collectConsole: boolean): void {
  if (collectConsole) {
    wc.on('console-message', (event) => {
      const { level, message, lineNumber, sourceId } = event;
      // 開発中の Electron が毎回出す警告で、ページの出来事ではない。
      if (message.startsWith('Electron Security Warning')) return;
      const uncaught = level === 'error' && message.startsWith('Uncaught');
      const where = uncaught && sourceId ? ` (${sourceId}:${lineNumber})` : '';
      if (uncaught) log.exception({ message: message + where });
      else log.append(level === 'warning' ? 'warn' : level, message);
    });
    wc.ipc.on(exceptionChannel, (_event, stack: unknown) => {
      if (typeof stack === 'string') log.exception({ stack: stack.slice(0, 8000) });
    });
  }
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) log.failure = undefined;
  });
  wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    // -3 は読み込みの取り消し（別の移動に切り替わったとき）で、失敗ではない。
    if (code === -3) return;
    const text = `読み込み失敗 ${description} (${code}) ${url}`;
    log.append('loadfail', text);
    if (isMainFrame) log.failure = `${description} (${code}) ${url}`;
  });
}
