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

export interface PageOptions {
  /** タブの番号か、@ で始まる名札。 */
  tab?: string;
  limit?: number;
  clear: boolean;
}

/** 全命令に共通の `--tab`、`--limit`、`--clear` を取り除く。 */
export function takePageOptions(args: string[]): PageOptions {
  const tab = takeOption(args, '--tab');
  const limit = takeOption(args, '--limit');
  return {
    tab,
    limit: limit === undefined ? undefined : integer(limit, '--limit'),
    clear: takeFlag(args, '--clear'),
  };
}

/** タブの名札。並びが変わっても同じタブを指せるよう、id の頭を見せる。 */
export function tabRef(id: string): string {
  return `@${id.slice(0, 8)}`;
}

/** 番号（今の組の n 番目）か名札（@…）から、今の組の並びの中の位置を引く。 */
export function tabIndex(ids: string[], spec: string): number {
  if (/^\d+$/.test(spec)) {
    const index = Number(spec) - 1;
    if (!ids[index]) throw new ControlError(`${spec} 番目のタブはない`);
    return index;
  }
  if (!/^@.+/.test(spec)) throw new ControlError(`タブは番号か名札（@…）で指すこと: ${spec}`);
  const found = ids.flatMap((id, i) => (id.startsWith(spec.slice(1)) ? [i] : []));
  if (found.length === 0) throw new ControlError(`${spec} のタブは今の組にない（閉じられたか、別の組にいる）。tabs で確かめること。`);
  if (found.length > 1) throw new ControlError(`${spec} に当てはまるタブが ${found.length} 個ある。tabs に出る名札をそのまま使うこと。`);
  return found[0]!;
}

/** 先頭の `--tab N <命令>` を `<命令> --tab N` に直す（hanectl [--tab <番号>] <命令> の書式）。 */
export function hoistTab(args: string[]): string[] {
  if (args[0] !== '--tab' || args.length < 3) return args;
  return [args[2]!, '--tab', args[1]!, ...args.slice(3)];
}

/** `fill 3=山田 5=東京` の並び。最初の引数が `番号=` で始まらなければ undefined（一つの欄に入れる書き方）。 */
export function fillPairs(args: string[]): { number: number; value: string }[] | undefined {
  if (!/^\d+=/.test(args[0] ?? '')) return undefined;
  return args.map((arg) => {
    const match = /^(\d+)=(.*)$/s.exec(arg);
    if (!match) throw new ControlError(`番号=値 の形で並べること（値に空白を含むなら '5=山田 太郎' のように引用する）: ${arg}`);
    return { number: Number(match[1]), value: match[2]! };
  });
}
