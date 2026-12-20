// ダウンロード。アプリ全体で一つ持ち、どのプロファイルのものも ~/Downloads へ尋ねずに保存する（同じ名前があれば番号を付ける）。
import { app, shell, type DownloadItem, type Session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { DownloadView } from '../shared/protocol.ts';
import { downloadsDir } from './instance.ts';

/** 一覧に残す数。古いものから落とす（ファイルは消さない）。 */
const keep = 20;

export class Downloads {
  private readonly entries: { view: DownloadView; item: DownloadItem; started: number }[] = [];
  private readonly onChange: () => void;
  private readonly sessions = new WeakSet<Session>();
  private next = 0;

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  attach(session: Session): void {
    if (this.sessions.has(session)) return;
    this.sessions.add(session);
    session.on('will-download', (_e, item) => this.start(item));
  }

  views(): DownloadView[] {
    return this.entries.map((e) => ({ ...e.view }));
  }

  /** 次に始まるダウンロードの番号。命令の前後で比べて、始まったものを知る。 */
  nextId(): number {
    return this.next;
  }

  /** 始まった時刻つきの一覧（新しい順）。 */
  timedViews(): (DownloadView & { started: number })[] {
    return this.entries.map((e) => ({ ...e.view, started: e.started }));
  }

  open(id: string): void {
    const entry = this.find(id);
    if (entry?.view.state === 'completed') void shell.openPath(entry.view.path);
  }

  reveal(id: string): void {
    const entry = this.find(id);
    if (entry) shell.showItemInFolder(entry.view.path);
  }

  cancel(id: string): void {
    this.find(id)?.item.cancel();
  }

  /** 終わったものを一覧から外す。 */
  clear(): void {
    for (let i = this.entries.length - 1; i >= 0; i--) if (this.entries[i]!.view.state !== 'progressing') this.entries.splice(i, 1);
    this.onChange();
  }

  private find(id: string) {
    return this.entries.find((e) => e.view.id === id);
  }

  private start(item: DownloadItem): void {
    const file = uniquePath(downloadsDir(), item.getFilename());
    item.setSavePath(file);
    const view: DownloadView = { id: String(this.next++), filename: path.basename(file), path: file, received: 0, total: item.getTotalBytes(), state: 'progressing' };
    this.entries.unshift({ view, item, started: Date.now() });
    if (this.entries.length > keep) this.entries.length = keep;
    item.on('updated', (_e, state) => {
      view.received = item.getReceivedBytes();
      view.total = item.getTotalBytes();
      if (state === 'interrupted') view.state = 'interrupted';
      this.onChange();
    });
    item.once('done', (_e, state) => {
      view.received = item.getReceivedBytes();
      view.state = state;
      // Dock のアイコンを跳ねさせて、終わったことを知らせる（Finder の「ダウンロード」フォルダも跳ねる）。
      if (state === 'completed') app.dock?.downloadFinished(file);
      this.onChange();
    });
    this.onChange();
  }
}

function uniquePath(dir: string, name: string): string {
  const { name: base, ext } = path.parse(name || 'download');
  let candidate = path.join(dir, `${base}${ext}`);
  for (let n = 1; fs.existsSync(candidate); n++) candidate = path.join(dir, `${base} (${n})${ext}`);
  return candidate;
}
