// hanectl の命令とタブの開閉の記録（hanectl activity）。外から操作している側が、今何をしているか・何が起きたかを説明できるようにする。
// メモリにだけ持ち、古いものから捨てる。打った文字列やパスワードは長さだけを残す。

export type TabAction = 'opened' | 'closed' | 'reopened' | 'popup-opened' | 'popup-closed' | 'key-ignored';

export type ActivityEntry =
  | {
      kind: 'command';
      seq: number;
      at: number;
      /** 伏せたあとの引数。 */
      args: string[];
      /** 命令を受けたときに選ばれていたタブ（名札と URL）。 */
      tab?: string;
      endedAt?: number;
      ok?: boolean;
      /** 返事の一行目か、失敗の文。 */
      result?: string;
    }
  | {
      kind: 'tab';
      seq: number;
      at: number;
      action: TabAction;
      /** タブの名札（@…）か小窓の名前（popup-1）。 */
      tab: string;
      url: string;
      /** 何がきっかけか（hanectl の命令、keynav のキー、ページ、メニューなど）。 */
      cause: string;
    };

const capacity = 300;
const maxArgLength = 80;

export class ActivityLog {
  private entries: ActivityEntry[] = [];
  private next = 1;

  /** 命令を始めた。終えたら end に渡す。 */
  begin(args: readonly string[], tab: string | undefined, at = Date.now()): ActivityEntry & { kind: 'command' } {
    const entry = { kind: 'command' as const, seq: this.next++, at, args: maskArgs(args), tab };
    this.push(entry);
    return entry;
  }

  end(entry: ActivityEntry & { kind: 'command' }, ok: boolean, text: string, at = Date.now()): void {
    entry.endedAt = at;
    entry.ok = ok;
    // クリップボード（持ち主のもの）と認証の答えは、返事にも中身が出るので残さない。
    const secret = ok && (entry.args[0] === 'clipboard' || entry.args[0] === 'credentials');
    entry.result = secret ? `<${[...text].length} 文字の返事>` : firstLine(text);
  }

  tab(action: TabAction, tab: string, url: string, cause: string, at = Date.now()): void {
    this.push({ kind: 'tab', seq: this.next++, at, action, tab, url, cause });
  }

  /** 次に記録する番号。since に渡すと、それ以降の記録だけを引ける。 */
  mark(): number {
    return this.next;
  }

  since(seq: number): ActivityEntry[] {
    return this.entries.filter((e) => e.seq >= seq);
  }

  /** 新しいものを後ろにして、最後の limit 件。tab を指せば、そのタブに関わるものだけ。記録を読む命令（activity）自身は出さない。 */
  recent(limit: number, tab?: string): ActivityEntry[] {
    const matching = this.entries.filter((e) =>
      e.kind === 'tab' ? tab === undefined || e.tab === tab : e.args[0] !== 'activity' && (tab === undefined || e.tab === tab || e.tab?.startsWith(`${tab} `) || e.args.includes(tab)),
    );
    return matching.slice(-limit);
  }

  private push(entry: ActivityEntry): void {
    if (this.entries.length >= capacity) this.entries.splice(0, this.entries.length - capacity + 1);
    this.entries.push(entry);
  }
}

const tabActionText: Record<TabAction, string> = {
  opened: 'タブを開いた',
  closed: 'タブを閉じた',
  reopened: '閉じたタブを開き直した',
  'popup-opened': '小窓が開いた',
  'popup-closed': '小窓が閉じた',
  'key-ignored': 'キー操作を無視した',
};

export function tabEventText(entry: ActivityEntry & { kind: 'tab' }): string {
  return `${tabActionText[entry.action]} ${entry.tab}${entry.url ? ` ${entry.url}` : ''}（きっかけ: ${entry.cause}）`;
}

/** 一件を一行に。now は実行中の命令の経過に使う。 */
export function activityLine(entry: ActivityEntry, now = Date.now()): string {
  const time = clock(entry.at);
  if (entry.kind === 'tab') return `${time}  ${tabEventText(entry)}`;
  const command = `hanectl ${entry.args.map(quote).join(' ')}`;
  const where = entry.tab ? `  [${entry.tab}]` : '';
  if (entry.endedAt === undefined) return `${time}  ${command}${where}  実行中（${seconds(now - entry.at)}）`;
  const outcome = entry.ok ? (entry.result ? `→ ${entry.result}` : '→ 成功') : `失敗: ${entry.result ?? ''}`;
  return `${time}  ${command}${where}  ${seconds(entry.endedAt - entry.at)}  ${outcome}`;
}

function clock(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 0)}秒`;
}

function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim() !== '') ?? '';
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
}

function quote(arg: string): string {
  return /^<[^<>]*>$/.test(arg) || !(/[\s'"]/.test(arg) || arg === '') ? arg : JSON.stringify(arg);
}

/** 値を取るオプション。伏せる命令でも、これらの値は残す。 */
const optionsWithValue = new Set(['--on', '--file', '--tab', '--frame']);

/**
 * 記録に残す形に引数を伏せる。打った文字列（type・paste・fill）、クリップボードに書いた文字列、認証の答えは長さだけにする。
 * ほかの引数も長いものは切り詰め、改行は ⏎ にする。
 */
export function maskArgs(args: readonly string[]): string[] {
  const [name = '', ...rest] = args;
  const hidden = (text: string) => `<${[...text].length} 文字>`;
  let masked: string[];
  switch (name) {
    case 'type':
    case 'ui-type':
    case 'paste': {
      const kept: string[] = [];
      const text: string[] = [];
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (optionsWithValue.has(arg) && i + 1 < rest.length) kept.push(arg, rest[++i]!);
        else if (arg.startsWith('--')) kept.push(arg);
        else text.push(arg);
      }
      masked = text.length ? [...kept, hidden(text.join(' '))] : kept;
      break;
    }
    case 'fill':
    case 'ui-fill': {
      const pairs = rest.length > 0 && rest.every((a) => /^[^=\s]+=/.test(a));
      masked = pairs ? rest.map((a) => `${a.slice(0, a.indexOf('='))}=${hidden(a.slice(a.indexOf('=') + 1))}`) : rest.length > 1 ? [rest[0]!, hidden(rest.slice(1).join(' '))] : rest;
      break;
    }
    case 'credentials':
      masked = rest.length > 1 ? [rest[0]!, ...rest.slice(1).map(() => '<伏せた>')] : rest;
      break;
    case 'batch':
      // 中の命令は一つずつ別に記録する。ここでは中身を出さない（打つ文字列を含みうるため）。
      masked = rest.filter((a) => a.startsWith('--'));
      break;
    case 'clipboard':
      masked = rest[0] === 'write' && rest.length > 1 ? ['write', hidden(rest.slice(1).join(' '))] : rest;
      break;
    default:
      masked = rest;
  }
  return [name, ...masked.map(shorten)];
}

function shorten(arg: string): string {
  const flat = arg.replace(/\r?\n/g, '⏎');
  return flat.length > maxArgLength ? `${flat.slice(0, maxArgLength)}…（${[...arg].length} 文字）` : flat;
}
