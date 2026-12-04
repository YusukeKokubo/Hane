// 閲覧履歴の読み込みと書き出し。純粋な部分は src/shared/history.ts にあり、ここはファイルとの受け渡しだけ。
import fs from 'node:fs';
import path from 'node:path';
import { HistoryStore, type HistoryEntry } from '../../shared/history.ts';
import { convertSwiftHistory } from '../../shared/historyImport.ts';
import { readJSON, writeJSON } from '../storage.ts';

/** 訪れるたびに数千件を書き直さないよう、変化が落ち着くまで待ってからまとめて書く。 */
const saveDelay = 5000;

/**
 * 初めて開くプロファイル（history.json がない）なら、Swift 版の履歴を読むだけで引き継ぐ。
 * どこから読むかはブックマークと同じく profiles.ts が決める。
 */
export class HistoryFile {
  readonly store: HistoryStore;
  private readonly file: string;
  private timer: NodeJS.Timeout | undefined;

  /** swiftDir は初めてのとき（history.json がない）に引き継ぐ Swift 版のプロファイルの置き場。 */
  constructor(dir: string, swiftDir?: string) {
    this.file = path.join(dir, 'history.json');
    this.store = new HistoryStore(this.load(swiftDir), () => this.scheduleSave());
  }

  /** 終えるときなど、待たずに書く。 */
  saveNow(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.store.flushViewing();
    writeJSON(this.file, this.store.toFile());
  }

  private scheduleSave(): void {
    if (this.timer) return;
    // 書くのを待つだけのタイマーで、終えるのを引き止めない。
    this.timer = setTimeout(() => this.saveNow(), saveDelay);
    this.timer.unref();
  }

  private load(swiftDir: string | undefined): HistoryEntry[] {
    if (fs.existsSync(this.file)) {
      const saved = readJSON<{ entries?: HistoryEntry[] }>(this.file);
      if (saved && Array.isArray(saved.entries)) return saved.entries;
      // 読めないファイルを次の保存で上書きすると中身を失うので、横へ退避してから空で始める。
      fs.renameSync(this.file, path.join(path.dirname(this.file), `history.broken-${Date.now()}.json`));
      return [];
    }
    const imported = swiftDir ? convertSwiftHistory(readJSON(path.join(swiftDir, 'history.json'))) : [];
    writeJSON(this.file, { version: 1, entries: imported });
    return imported;
  }
}
