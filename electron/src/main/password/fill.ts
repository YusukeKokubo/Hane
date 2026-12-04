// 1Password のログインを、選んでいるページの入力欄に入れる（⌘\）。どの欄に何を入れるかを教わることもできる（⌥⌘\）。
// Electron に依らず、ページは FillTarget 越しに触る。
// 入れるのは押したときだけで、ページを開いたときに勝手には入れない。見えない入力欄に抜き取られないようにするため。
// 候補もページのホストに合うログインだけにする。窓ごとに一つ持つ。
// 入れる欄は、そのサイトで教わった場所が今のページにあればそこ、なければ欄の種類や名前から推して決める。
import { siteFor } from '../../shared/hidden-elements.ts';
import type { PasswordFillView } from '../../shared/protocol.ts';
import { candidates, fits, oneTimeCodeKey, passwordKey, usernameKey, valueOf, type Credentials, type Field, type LoginItem } from './logins.ts';
import type { LoginFieldStore } from './places.ts';
import { fillScript, pageHost, parsePicked, pickScript, placeScript, stopPickingScript } from './script.ts';
import type { LoginSource } from './source.ts';

/** 教わっているあいだ、選んだ欄に何を入れるか。 */
export type FieldChoice = { kind: 'field'; field: Field } | { kind: 'unassign' };

/** 入れる先のページ。 */
export interface FillTarget {
  url(): string;
  /** ページの isolated world でスクリプトを走らせ、答えを返す。 */
  run(code: string): Promise<unknown>;
  /**
   * 欄を選んだときに、入れる項目のメニューを出す。`current` は今その欄に入れることにしている項目、
   * `point` はページの表示範囲の左上からの位置（CSS の画素）。何も選ばずに閉じたら undefined。
   */
  chooseField(fields: Field[], current: string | undefined, point: { x: number; y: number }): Promise<FieldChoice | undefined>;
}

type State =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'failed'; message: string }
  | { kind: 'choosing'; items: LoginItem[] }
  | { kind: 'teaching'; title: string };

export class PasswordFill {
  private state: State = { kind: 'idle' };
  /** 選んでもらっているあいだの、入れる先。選ぶまでにページが移っていたら何もしない。 */
  private pending: { target: FillTarget; url: string; teaching: boolean } | undefined;
  /** 教わっているページ。終えるときに、欄を選ばせているスクリプトを止める。 */
  private teachingTarget: FillTarget | undefined;

  private readonly source: LoginSource;
  private readonly places: LoginFieldStore;
  private readonly onChange: () => void;

  constructor(source: LoginSource, places: LoginFieldStore, onChange: () => void) {
    this.source = source;
    this.places = places;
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

  /** `teaching` なら、入れずに入れる場所を教わる。教わっている最中に押されたら、教わるのを終えるだけ。 */
  async start(target: FillTarget | undefined, teaching = false): Promise<void> {
    if (this.state.kind === 'teaching') return this.stopTeaching();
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
      if (items.length === 1) return await this.proceed(items[0]!, target, url, teaching);
      this.pending = { target, url, teaching };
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
    await this.proceed(item, pending.target, pending.url, pending.teaching);
  }

  dismiss(): void {
    if (this.state.kind === 'working' || this.state.kind === 'idle' || this.state.kind === 'teaching') return;
    this.pending = undefined;
    this.set({ kind: 'idle' });
  }

  /** 教わるのを終える。`target` を渡したら、そのページで教わっているときだけ。 */
  stopTeaching(target?: FillTarget): void {
    const teaching = this.teachingTarget;
    if (this.state.kind !== 'teaching' || !teaching || (target && target !== teaching)) return;
    this.teachingTarget = undefined;
    this.set({ kind: 'idle' });
    teaching.run(stopPickingScript).catch(() => undefined);
  }

  /** そのページのサイトで教わった場所の数。 */
  placeCount(url: string): number {
    const site = siteFor(url);
    return site ? this.places.list.on(site).length : 0;
  }

  /** そのページのサイトで教わった場所をすべて忘れ、忘れた数を返す。 */
  forgetPlaces(url: string): number {
    const site = siteFor(url);
    const removed = site ? this.places.list.removeAll(site) : 0;
    if (removed > 0) this.places.save();
    return removed;
  }

  private async proceed(item: LoginItem, target: FillTarget, url: string, teaching: boolean): Promise<void> {
    try {
      const credentials = await this.source.credentials(item);
      if (target.url() !== url) return this.set({ kind: 'idle' });
      if (teaching) return await this.teach(credentials, item.title, target, url);
      const password = valueOf(credentials, passwordKey);
      const guess = fillScript({
        host: pageHost(url)!,
        username: valueOf(credentials, usernameKey),
        password,
        oneTimeCode: valueOf(credentials, oneTimeCodeKey),
      });
      const filled = (await this.fillPlaces(credentials, target, url)) ?? (await target.run(guess));
      if (Array.isArray(filled) && filled.length > 0) this.set({ kind: 'idle' });
      // 選んだログインが思っていたものと違うことがある（ホストが合う別のログインが一件だけあった、など）。
      else if (password === '') this.set({ kind: 'failed', message: noPassword(item.title) });
      else this.set({ kind: 'failed', message: 'このページにログインの入力欄が見つかりません。入れる場所を教えてください（⌥⌘\\）。' });
    } catch (error) {
      this.set({ kind: 'failed', message: messageOf(error) });
    }
  }

  /**
   * そのサイトで教わった場所のうち、今のページにあるものへ入れる。何段にも分かれるログインでも、その段に出ている欄にだけ入る。
   * 一つも入らなければ undefined で、欄の種類から推す方へ回す。
   */
  private async fillPlaces(credentials: Credentials, target: FillTarget, url: string): Promise<string[] | undefined> {
    const site = siteFor(url);
    if (!site) return undefined;
    const pairs = this.places.list.on(site).flatMap((p) => {
      const value = valueOf(credentials, p.field);
      return value === '' ? [] : [{ selector: p.selector, value, field: p.field }];
    });
    if (pairs.length === 0) return undefined;
    const placed = await target.run(placeScript(pageHost(url)!, pairs));
    return Array.isArray(placed) && placed.length > 0 ? (placed as string[]) : undefined;
  }

  /**
   * 欄を一つずつ選んでもらい、そこに入れる項目を尋ねて覚える。選ぶたびにその場で入れて見せる。
   * Esc か、もう一度押すか、ページが移ると終わる。
   */
  private async teach(credentials: Credentials, title: string, target: FillTarget, url: string): Promise<void> {
    const site = siteFor(url);
    if (!site) return this.set({ kind: 'failed', message: 'このページでは入れる場所を教われません。' });
    const host = pageHost(url)!;
    this.teachingTarget = target;
    this.set({ kind: 'teaching', title });
    const stillTeaching = () => this.state.kind === 'teaching' && this.teachingTarget === target && target.url() === url;
    while (stillTeaching()) {
      const assigned = this.places.list
        .on(site)
        .map((p) => ({ selector: p.selector, label: credentials.fields.find((f) => f.key === p.field)?.label ?? p.field }));
      const picked = parsePicked(await target.run(pickScript(host, title, assigned)).catch(() => undefined));
      if (!picked || !stillTeaching()) break;
      const current = this.places.list.field(picked.selector, site);
      const fitting = credentials.fields.filter((f) => fits(f.key, picked.password));
      if (fitting.length === 0 && current === undefined) {
        // 選べるものが一つもないメニューは出さない。パスワード欄でしか起きない。
        this.teachingTarget = undefined;
        return this.set({ kind: 'failed', message: noPassword(title) });
      }
      const choice = await target.chooseField(fitting, current, { x: picked.x, y: picked.y });
      if (choice?.kind === 'field') {
        if (this.places.list.set(choice.field.key, picked.selector, site)) this.places.save();
        await target.run(placeScript(host, [{ selector: picked.selector, value: choice.field.value, field: choice.field.key }])).catch(() => undefined);
      } else if (choice?.kind === 'unassign') {
        if (this.places.list.set(undefined, picked.selector, site)) this.places.save();
      }
    }
    if (this.state.kind === 'teaching' && this.teachingTarget === target) {
      this.teachingTarget = undefined;
      this.set({ kind: 'idle' });
    }
  }

  private set(state: State): void {
    this.state = state;
    this.onChange();
  }
}

const noPassword = (title: string) => `1Password の「${title}」にはパスワードが登録されていません。`;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
