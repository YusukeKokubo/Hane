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

/**
 * 指定と値が一つの引数に入って届いたもの（`--tab @x`）を断る。zsh は引用なしの変数を分けないので、
 * T="--tab @x" を $T で渡すとこうなる。黙って落とすと、持ち主の選んでいるタブを読んだり押したりする。
 */
export function rejectGluedOptions(args: string[]): void {
  const glued = args.find((a) => /^--[a-z][a-z-]*\s/.test(a));
  if (glued) throw new ControlError(`知らない指定: "${glued}"（指定と値は別々の引数で渡すこと。シェルの変数に入れると一つの引数にまとまることがある）`);
}

/** 指定を取り除いた後に残った引数を断る。知らない指定を黙って無視すると、思った相手と違うものを読む。 */
export function rejectExtra(name: string, args: string[]): void {
  if (args.length > 0) throw new ControlError(`${name} の知らない引数: ${args.join(' ')}（help ${name} で使い方を確かめること）`);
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

export const UNGROUPED_NAME = 'グループなし';

/** 組の名前。組に入っていないタブの置き場は「グループなし」。 */
export function groupName(groups: { id: string; name: string }[], id: string): string {
  return groups.find((g) => g.id === id)?.name ?? UNGROUPED_NAME;
}

export interface TabSpot {
  id: string;
  groupId: string;
}

export interface FoundTab extends TabSpot {
  /** その組の中の何番目か（1 から）。 */
  number: number;
}

/**
 * 番号（今の組の n 番目）か名札（@…）でタブを引く。番号は今の組の中だけを指す。
 * 名札は across なら別の組のタブも指せる。そうでなければ、別の組にいることを組の名前つきで断る
 * （「今の組にない」だけだと、持ち主が組を切り替えただけなのに閉じられたと読み違える）。
 */
export function findTab(tabs: TabSpot[], currentGroupId: string, spec: string, options: { across: boolean; groupName(id: string): string }): FoundTab {
  const inGroup = (groupId: string) => tabs.filter((t) => t.groupId === groupId);
  if (/^\d+$/.test(spec)) {
    const tab = inGroup(currentGroupId)[Number(spec) - 1];
    if (!tab) throw new ControlError(`${spec} 番目のタブはない`);
    return { ...tab, number: Number(spec) };
  }
  if (!/^@.+/.test(spec)) throw new ControlError(`タブは番号か名札（@…）で指すこと: ${spec}`);
  const found = tabs.filter((t) => t.id.startsWith(spec.slice(1)));
  if (found.length === 0) throw new ControlError(`${spec} のタブはどの組にもない（閉じられた）。tabs で確かめること。`);
  if (found.length > 1) throw new ControlError(`${spec} に当てはまるタブが ${found.length} 個ある。tabs に出る名札をそのまま使うこと。`);
  const tab = found[0]!;
  if (tab.groupId !== currentGroupId && !options.across) {
    const name = options.groupName(tab.groupId);
    throw new ControlError(
      `${spec} のタブは閉じられておらず、組「${name}」にいる（今の組は「${options.groupName(currentGroupId)}」。持ち主が切り替えたのかもしれない）。` +
        `読むだけの命令（snapshot・text・find-text・eval・wait・logs・requests）は --tab でそのまま届く。触るには \`group ${name}\` で切り替える必要がある。`,
    );
  }
  return { ...tab, number: inGroup(tab.groupId).indexOf(tab) + 1 };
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

// MARK: 番号の代わりに要素を指す書き方

export type Locator =
  | { kind: 'css'; selector: string }
  | { kind: 'text'; text: string; exact: boolean }
  | { kind: 'role'; role: string; name?: string; exact: boolean };

function unquote(s: string): { value: string; quoted: boolean } {
  return /^(["']).*\1$/s.test(s) ? { value: s.slice(1, -1), quoted: true } : { value: s, quoted: false };
}

/** `css=…`、`text=…`、`role=button[name="保存"]`。どれでもなければ undefined。 */
export function parseLocator(spec: string): Locator | undefined {
  const match = /^(css|text|role)=(.*)$/s.exec(spec);
  if (!match) return undefined;
  const body = match[2]!.trim();
  if (!body) throw new ControlError(`${match[1]}= の後ろが空: ${spec}`);
  if (match[1] === 'css') return { kind: 'css', selector: body };
  if (match[1] === 'text') {
    const { value, quoted } = unquote(body);
    return { kind: 'text', text: value, exact: quoted };
  }
  const role = /^([A-Za-z]+)\s*(?:\[\s*name\s*=\s*(.*?)\s*\])?$/s.exec(body);
  if (!role) throw new ControlError(`role= は role=button か role=button[name="保存"] の形で書くこと: ${spec}`);
  if (role[2] === undefined) return { kind: 'role', role: role[1]!, exact: false };
  const { value, quoted } = unquote(role[2]);
  return { kind: 'role', role: role[1]!, name: value, exact: quoted };
}

/** 要素の番号か、parseLocator で読める書き方か。 */
export function isElementSpec(spec: string): boolean {
  return /^\d+$/.test(spec) || parseLocator(spec) !== undefined;
}

/**
 * text= と role= に当てはまる要素の位置。名前は大文字と小文字、空白の違いを無視して、同じものを先に、
 * なければ部分一致で探す。引用符でくくった名前は同じものだけ。
 */
export function matchRefs(refs: readonly { role: string; name: string }[], locator: Exclude<Locator, { kind: 'css' }>): number[] {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const roleNames: Record<string, string> = { disclosuretriangle: 'summary' };
  const roleOf = (r: string) => roleNames[norm(r)] ?? norm(r);
  const candidates = refs.flatMap((ref, i) => (locator.kind === 'text' || roleOf(ref.role) === norm(locator.role) ? [i] : []));
  const wanted = locator.kind === 'text' ? locator.text : locator.name;
  if (wanted === undefined) return candidates;
  const key = norm(wanted);
  const same = candidates.filter((i) => norm(refs[i]!.name) === key);
  if (same.length > 0 || locator.exact) return same;
  return candidates.filter((i) => norm(refs[i]!.name).includes(key));
}

// MARK: batch

/** 一行の命令を、シェルと同じように空白で区切る。'…' はそのまま、"…" は \ で次の字を逃がす。 */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) throw new ControlError(`' が閉じていない: ${line}`);
      current += line.slice(i + 1, end);
      started = true;
      i = end;
    } else if (c === '"') {
      started = true;
      for (i++; i < line.length && line[i] !== '"'; i++) {
        if (line[i] === '\\' && i + 1 < line.length) i++;
        current += line[i];
      }
      if (i >= line.length) throw new ControlError(`" が閉じていない: ${line}`);
    } else if (c === '\\' && i + 1 < line.length) {
      current += line[++i];
      started = true;
    } else if (/\s/.test(c)) {
      if (started) out.push(current);
      current = '';
      started = false;
    } else {
      current += c;
      started = true;
    }
  }
  if (started) out.push(current);
  return out;
}

/** batch の引数から命令の並びを作る。引数一つが一行の命令。改行を含む引数（--stdin）は行ごとに分ける。空行と # の行は飛ばす。 */
export function batchCommands(args: string[]): string[][] {
  return args
    .flatMap((arg) => arg.split('\n'))
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => splitCommand(line.replace(/^(?:\S*\/)?hanectl\s+/, '')));
}
