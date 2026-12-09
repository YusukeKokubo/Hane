// プロファイルのタブの中身。まっさら・眠っている（履歴だけ）・生きている（Page）の三つ。表示していないタブは起こさない。
// 組はどの窓にも移りうるので、中身は窓でなくプロファイルが持つ。窓は自分の組の選んでいるページを置くだけ。
// ページの出来事（新しいタブ、右クリック、ダイアログ、ページ内検索）は、そのページを出せる窓（owner）へ回す。
import { dialog, type ContextMenuParams, type NavigationEntry, type Result, type Session, type WebContents } from 'electron';
import type { HistoryStore, VisitSource } from '../shared/history.ts';
import { permissionSite } from '../shared/permissions.ts';
import type { TabView } from '../shared/protocol.ts';
import { nextSleepCheck, pageBytes, shouldSleep } from '../shared/sleep.ts';
import { withCause } from './activity.ts';
import { processIds } from './frames.ts';
import { headless, sleepDelays } from './instance.ts';
import { Page } from './page.ts';

export type Content =
  | { kind: 'blank' }
  | { kind: 'asleep'; entries: NavigationEntry[]; index: number; title: string; url: string; favicon?: string }
  | { kind: 'live'; page: Page };

export interface SavedTab {
  entries: NavigationEntry[];
  index: number;
  title: string;
  url: string;
  favicon?: string;
}

/** ページの出来事を受ける窓。 */
export interface PageOwner {
  readonly window: Electron.BaseWindow;
  newTab(url?: string, options?: { after?: string; select?: boolean; source?: VisitSource }): Page | undefined;
  pageMenu(id: string, page: Page, params: ContextMenuParams): void;
  closeTab(id: string): void;
  pageChanged(): void;
  fullScreenChanged(page: Page): void;
  foundInPage(page: Page, result: Result): void;
}

export interface PagesHooks {
  history: HistoryStore;
  /** そのページを出せる窓。どの窓も映していない組のページなら前の窓。窓がなければ undefined。 */
  owner(id: string): PageOwner | undefined;
  /** 控えを書き出す予約。 */
  changed(): void;
  learnFavicon(id: string): void;
  /** 閉じるページを窓から外させる。 */
  detach(page: Page): void;
}

export class Pages {
  private readonly contents = new Map<string, Content>();
  /** 生きているページが最後に画面から外れた時刻。眠らせるかを決めるのに使う。 */
  private readonly lastShown = new Map<string, number>();
  /** 読み込みを頼んだとき、履歴でどこから来た訪問と数えるか。コミットされたときに使って消す。 */
  private readonly visitSources = new Map<string, VisitSource>();
  private readonly session: Session;
  private readonly hooks: PagesHooks;

  constructor(session: Session, hooks: PagesHooks) {
    this.session = session;
    this.hooks = hooks;
  }

  /** 控えから戻す。控えのないタブはまっさら。 */
  restore(ids: string[], saved: Record<string, SavedTab>): void {
    for (const id of ids) {
      const tab = saved[id];
      this.contents.set(id, tab && tab.entries.length > 0 ? { kind: 'asleep', ...tab } : { kind: 'blank' });
    }
  }

  addBlank(id: string, source?: VisitSource): void {
    this.contents.set(id, { kind: 'blank' });
    if (source) this.visitSources.set(id, source);
  }

  addAsleep(id: string, saved: SavedTab): void {
    this.contents.set(id, { kind: 'asleep', ...saved });
  }

  setSource(id: string, source: VisitSource): void {
    this.visitSources.set(id, source);
  }

  content(id: string): Content | undefined {
    return this.contents.get(id);
  }

  pageOf(id: string): Page | undefined {
    const content = this.contents.get(id);
    return content?.kind === 'live' ? content.page : undefined;
  }

  idOf(page: Page): string | undefined {
    for (const [id, content] of this.contents) if (content.kind === 'live' && content.page === page) return id;
    return undefined;
  }

  idOfContents(wc: WebContents): string | undefined {
    for (const [id, content] of this.contents) if (content.kind === 'live' && content.page.webContents === wc) return id;
    return undefined;
  }

  view(id: string, groupId: string): TabView {
    const content = this.contents.get(id) ?? { kind: 'blank' };
    switch (content.kind) {
      case 'blank':
        return { id, groupId, kind: 'blank', title: '新しいタブ', url: '', loading: false };
      case 'asleep':
        return { id, groupId, kind: 'asleep', title: content.title, url: content.url, favicon: content.favicon, loading: false };
      case 'live': {
        const info = content.page.info();
        return { id, groupId, kind: 'live', title: info.title || info.url, url: info.url, favicon: info.favicon, loading: info.loading };
      }
    }
  }

  /** タブのページを生きている形にして返す。眠っていたら履歴ごと起こす。 */
  live(id: string): Page {
    const content = this.contents.get(id);
    if (content?.kind === 'live') return content.page;
    const hooks = this.hooks;
    const page = new Page(this.session, {
      onChange: () => {
        const info = page.info();
        hooks.history.setTitle(info.url, info.title);
        hooks.learnFavicon(id);
        // 読み込みの始まり・終わりや題名の変化は控えの中身をほとんど変えないので、書き出しは移動のときだけ予約する。
        hooks.owner(id)?.pageChanged();
      },
      onOpen: (url, disposition) =>
        withCause(`ページのリンクか window.open（${disposition}）`, () => hooks.owner(id)?.newTab(url, { after: id, select: disposition !== 'background-tab', source: 'link' })),
      onContextMenu: (params) => hooks.owner(id)?.pageMenu(id, page, params),
      onFullScreen: () => hooks.owner(id)?.fullScreenChanged(page),
      onClose: () => withCause('ページの window.close()', () => hooks.owner(id)?.closeTab(id)),
      onDialog: (asked, signal) => {
        // 窓を見せていない間は押す人がいないので、箱を出さずに hanectl の答えを待つ。
        if (headless) return;
        const confirm = asked.kind === 'confirm';
        const options = {
          message: asked.message,
          detail: permissionSite(page.webContents.getURL()) ?? undefined,
          buttons: confirm ? ['OK', 'キャンセル'] : ['OK'],
          defaultId: 0,
          cancelId: confirm ? 1 : 0,
          signal,
        };
        const owner = hooks.owner(id)?.window;
        void (owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options)).then((result) => asked.answer(result.response === 0));
      },
    });
    this.contents.set(id, { kind: 'live', page });
    // 眠りから起こす復元の移動は、訪問として数えない。
    let skipVisit = content?.kind === 'asleep';
    // 打った先がよそへ送り返された（twitter.com → x.com）とき、打ったほうでも補えるように、移り始めのアドレスを控える。
    let startedURL: string | undefined;
    page.webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) startedURL = details.url;
    });
    page.webContents.on('did-navigate-in-page', () => hooks.changed());
    page.webContents.on('did-navigate', (_e, url) => {
      hooks.changed();
      if (skipVisit) {
        skipVisit = false;
        return;
      }
      const source = this.visitSources.get(id) ?? 'other';
      // 打ったときだけ。リンクの送り返し（短縮 URL など）まで残すと、履歴が通り道で埋まる。
      if (source === 'typed' && startedURL && startedURL !== url) hooks.history.recordVisit(startedURL, source);
      hooks.history.recordVisit(url, source);
      this.visitSources.delete(id);
    });
    page.webContents.on('found-in-page', (_e, result) => hooks.owner(id)?.foundInPage(page, result));
    // 開けなかったとき、次のリンクの移動を打ったものと数えないように。
    page.webContents.on('did-fail-load', () => this.visitSources.delete(id));
    // 裏で開いたページも、見ないまま置かれていれば眠らせる対象にする。
    this.lastShown.set(id, Date.now());
    if (content?.kind === 'asleep') void page.restore(content.entries, content.index);
    return page;
  }

  /** ページの控え。まっさらなタブや、行き先のないページはなし。 */
  saved(id: string): SavedTab | undefined {
    const content = this.contents.get(id);
    if (content?.kind === 'asleep') {
      const { kind: _, ...saved } = content;
      return saved;
    }
    if (content?.kind !== 'live') return undefined;
    const info = content.page.info();
    const history = content.page.history();
    return history.entries.length > 0 ? { ...history, title: info.title, url: info.url, favicon: info.favicon } : undefined;
  }

  savedAll(): Record<string, SavedTab> {
    const tabs: Record<string, SavedTab> = {};
    for (const id of this.contents.keys()) {
      const saved = this.saved(id);
      if (saved) tabs[id] = saved;
    }
    return tabs;
  }

  /** 窓に出した（shown）・外した（hidden）。外れてからの時間で眠らせるので、出している間は数えない。 */
  markShown(id: string): void {
    this.lastShown.delete(id);
  }

  markHidden(id: string): void {
    if (this.contents.get(id)?.kind === 'live') this.lastShown.set(id, Date.now());
  }

  /** タブを閉じる。生きていれば窓から外して壊す。 */
  drop(id: string): void {
    this.lastShown.delete(id);
    this.visitSources.delete(id);
    const content = this.contents.get(id);
    this.contents.delete(id);
    if (content?.kind !== 'live') return;
    this.hooks.detach(content.page);
    content.page.destroy();
  }

  /** 生きているページを全部眠らせる。プロファイルの窓が全部閉じたとき、出す先のないページにプロセスを持たせ続けないため。 */
  sleepAll(): void {
    for (const [id, content] of this.contents) {
      if (content.kind !== 'live') continue;
      const saved = this.saved(id);
      if (saved) this.contents.set(id, { kind: 'asleep', ...saved });
      else this.contents.set(id, { kind: 'blank' });
      this.lastShown.delete(id);
      content.page.destroy();
    }
  }

  /** 生きているページと、それを描いているプロセス。 */
  livePages(): { id: string; page: Page; title: string; pids: number[] }[] {
    return [...this.contents].flatMap(([id, content]) => {
      if (content.kind !== 'live' || content.page.webContents.isDestroyed()) return [];
      const wc = content.page.webContents;
      return [{ id, page: content.page, title: wc.getTitle() || wc.getURL(), pids: processIds(wc) }];
    });
  }

  /**
   * しばらく画面に出していないページを眠らせ、履歴だけ残してプロセスを返す。いつ眠らせるかは shared/sleep.ts。
   * 読み込み中のもの、音を出しているもの、カメラや画面を使っているものは眠らせない。
   * 残したページを次に見直すまでの時間を返す（残したものがなければ undefined）。
   */
  sleepIdle(shown: ReadonlySet<Page>, activePids: ReadonlySet<number>, memoryOf: (pid: number) => number | undefined): number | undefined {
    const now = Date.now();
    let next: number | undefined;
    for (const [id, content] of this.contents) {
      if (content.kind !== 'live' || shown.has(content.page)) continue;
      const hidden = this.lastShown.get(id);
      if (hidden === undefined) continue;
      const wc = content.page.webContents;
      // いずれかの窓で見えているページと共にしているプロセスは、眠らせてもメモリが返らないので数えない。
      const memory = () =>
        pageBytes(
          processIds(wc)
            .filter((pid) => !activePids.has(pid))
            .map(memoryOf)
            .filter((bytes) => bytes !== undefined),
        );
      const saved = shouldSleep(now - hidden, memory, sleepDelays) && !wc.isLoading() && !wc.isCurrentlyAudible() && !wc.isBeingCaptured() ? this.saved(id) : undefined;
      if (!saved) {
        next = Math.min(next ?? Infinity, nextSleepCheck(now - hidden, sleepDelays));
        continue;
      }
      this.contents.set(id, { kind: 'asleep', ...saved });
      this.lastShown.delete(id);
      content.page.destroy();
      // ブックマークから移っていた印などは生きているページから出しているので、眠らせたら画面も描き直す。
      this.hooks.owner(id)?.pageChanged();
    }
    return next;
  }
}
