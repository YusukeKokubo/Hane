// 1Password のログインを、選んでいるページの入力欄に入れる（⌘\）。Electron に依らず、ページは FillTarget 越しに触る。
// 入れるのは押したときだけで、ページを開いたときに勝手には入れない。見えない入力欄に抜き取られないようにするため。
// 候補もページのホストに合うログインだけにする。窓ごとに一つ持つ。
import type { PasswordFillView } from '../../shared/protocol.ts';
import { candidates, oneTimeCodeKey, passwordKey, usernameKey, valueOf, type LoginItem } from './logins.ts';
import { fillScript, pageHost } from './script.ts';
import type { LoginSource } from './source.ts';

/** 入れる先のページ。 */
export interface FillTarget {
  url(): string;
  /** ページの isolated world でスクリプトを走らせ、答えを返す。 */
  run(code: string): Promise<unknown>;
}

type State = { kind: 'idle' } | { kind: 'working' } | { kind: 'failed'; message: string } | { kind: 'choosing'; items: LoginItem[] };

export class PasswordFill {
  private state: State = { kind: 'idle' };
  /** 選んでもらっているあいだの、入れる先。選ぶまでにページが移っていたら何もしない。 */
  private pending: { target: FillTarget; url: string } | undefined;

  private readonly source: LoginSource;
  private readonly onChange: () => void;

  constructor(source: LoginSource, onChange: () => void) {
    this.source = source;
    this.onChange = onChange;
  }

  view(): PasswordFillView {
    const s = this.state;
    if (s.kind === 'choosing') {
      return {
        kind: 'choosing',
        items: s.items.map((i) => ({ id: i.id, title: i.title, detail: [i.username, i.accountName].filter((x) => x !== '').join(' — ') })),
      };
    }
    return s;
  }

  async start(target: FillTarget | undefined): Promise<void> {
    if (this.state.kind === 'working') return;
    this.pending = undefined;
    const url = target?.url() ?? '';
    const host = pageHost(url);
    if (!target || !host) return this.set({ kind: 'failed', message: 'このページにはログインを入れられません。' });
    this.set({ kind: 'working' });
    try {
      const items = candidates(await this.source.logins(), new URL(url).hostname);
      if (target.url() !== url) return this.set({ kind: 'idle' });
      if (items.length === 0) return this.set({ kind: 'failed', message: `${new URL(url).hostname} のログインは 1Password に見つかりません。` });
      if (items.length === 1) return await this.proceed(items[0]!, target, url);
      this.pending = { target, url };
      this.set({ kind: 'choosing', items });
    } catch (error) {
      this.set({ kind: 'failed', message: messageOf(error) });
    }
  }

  async choose(id: string): Promise<void> {
    const s = this.state;
    const pending = this.pending;
    if (s.kind !== 'choosing' || !pending) return;
    const item = s.items.find((i) => i.id === id);
    if (!item) return;
    this.pending = undefined;
    this.set({ kind: 'working' });
    await this.proceed(item, pending.target, pending.url);
  }

  dismiss(): void {
    if (this.state.kind === 'working' || this.state.kind === 'idle') return;
    this.pending = undefined;
    this.set({ kind: 'idle' });
  }

  private async proceed(item: LoginItem, target: FillTarget, url: string): Promise<void> {
    try {
      const credentials = await this.source.credentials(item);
      if (target.url() !== url) return this.set({ kind: 'idle' });
      const password = valueOf(credentials, passwordKey);
      const filled = await target.run(
        fillScript({
          host: pageHost(url)!,
          username: valueOf(credentials, usernameKey),
          password,
          oneTimeCode: valueOf(credentials, oneTimeCodeKey),
        }),
      );
      if (Array.isArray(filled) && filled.length > 0) this.set({ kind: 'idle' });
      // 選んだログインが思っていたものと違うことがある（ホストが合う別のログインが一件だけあった、など）。
      else if (password === '') this.set({ kind: 'failed', message: `1Password の「${item.title}」にはパスワードが登録されていません。` });
      else this.set({ kind: 'failed', message: 'このページにログインの入力欄が見つかりません。' });
    } catch (error) {
      this.set({ kind: 'failed', message: messageOf(error) });
    }
  }

  private set(state: State): void {
    this.state = state;
    this.onChange();
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
