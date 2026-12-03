// 閲覧履歴の読み込みと書き出し。純粋な部分は src/shared/history.ts にあり、ここはファイルとの受け渡しだけ。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HistoryStore, type HistoryEntry } from '../../shared/history.ts';
import { convertSwiftHistory } from '../../shared/historyImport.ts';
import { instance } from '../instance.ts';
import { readJSON, writeJSON } from '../storage.ts';

/** 訪れるたびに数千件を書き直さないよう、変化が落ち着くまで待ってからまとめて書く。 */
const saveDelay = 5000;

/**
 * 初めての起動（history.json がない）なら、Swift 版の履歴を引き継ぐ。
 * 普段使いの実体だけが Swift 版の普段使いのデータを読む。HANE_IMPORT_SWIFT で読む置き場を指せる（確かめ用）。
 * ブックマークの引き継ぎ（index.ts の loadBookmarks）と同じ決まり。
 */
export class HistoryFile {
  readonly store: HistoryStore;
  private readonly file: string;
  private timer: NodeJS.Timeout | undefined;

  constructor(dir: string) {
    this.file = path.join(dir, 'history.json');
    this.store = new HistoryStore(this.load(), () => this.scheduleSave());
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

  private load(): HistoryEntry[] {
    if (fs.existsSync(this.file)) {
      const saved = readJSON<{ entries?: HistoryEntry[] }>(this.file);
      if (saved && Array.isArray(saved.entries)) return saved.entries;
      // 読めないファイルを次の保存で上書きすると中身を失うので、横へ退避してから空で始める。
      fs.renameSync(this.file, path.join(path.dirname(this.file), `history.broken-${Date.now()}.json`));
      return [];
    }
    const from =
      process.env.HANE_IMPORT_SWIFT ??
      (instance === 'default' ? path.join(os.homedir(), 'Library', 'Application Support', 'Hane') : undefined);
    const imported = from ? convertSwiftHistory(readJSON(path.join(from, 'history.json'))) : [];
    writeJSON(this.file, { version: 1, entries: imported });
    return imported;
  }
}
