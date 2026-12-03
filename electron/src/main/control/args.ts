// 命令の引数の読み方。Electron に依らない純粋な部分。

export class ControlError extends Error {}

/** `--name 値` を取り除いて値を返す。なければ undefined。 */
export function takeOption(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined) throw new ControlError(`${name} に値がない`);
  args.splice(i, 2);
  return value;
}

export function takeFlag(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}

export function integer(text: string | undefined, what: string): number {
  if (text === undefined) throw new ControlError(`${what}がない`);
  if (!/^\d+$/.test(text)) throw new ControlError(`${what}は数で指すこと: ${text}`);
  return Number(text);
}

/** `--frame 1.2` を、子フレームの順番（0 から）の並びにする。 */
export function framePath(text: string): number[] {
  const numbers = text.split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : 0));
  if (numbers.some((n) => n <= 0)) {
    throw new ControlError(`--frame は snapshot に出るフレームの番号（1 や 1.2）で指すこと: ${text}`);
  }
  return numbers.map((n) => n - 1);
}

/** snapshot に出るフレームの名前（frame 1、frame 1.2 など）。 */
export function frameLabel(path: number[]): string {
  return 'frame ' + path.map((n) => n + 1).join('.');
}

export interface PageOptions {
  tab?: number;
  limit?: number;
  clear: boolean;
}

/** 全命令に共通の `--tab`、`--limit`、`--clear` を取り除く。 */
export function takePageOptions(args: string[]): PageOptions {
  const tab = takeOption(args, '--tab');
  const limit = takeOption(args, '--limit');
  return {
    tab: tab === undefined ? undefined : integer(tab, 'タブ番号'),
    limit: limit === undefined ? undefined : integer(limit, '--limit'),
    clear: takeFlag(args, '--clear'),
  };
}

/** 先頭の `--tab N <命令>` を `<命令> --tab N` に直す（hanectl [--tab <番号>] <命令> の書式）。 */
export function hoistTab(args: string[]): string[] {
  if (args[0] !== '--tab' || args.length < 3) return args;
  return [args[2]!, '--tab', args[1]!, ...args.slice(3)];
}
