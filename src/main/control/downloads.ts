// downloads と wait --download。ページが落としたファイルの保存先を、命令の返事で知らせる。
import type { Downloads } from '../downloads.ts';
import type { DownloadView } from '../../shared/protocol.ts';
import { ControlError } from './args.ts';

function size(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)}KB` : `${bytes}B`;
}

const stateNames: Record<DownloadView['state'], string> = { progressing: '受け取り中', completed: '完了', cancelled: '取り消し', interrupted: '中断' };

function line(view: DownloadView): string {
  const amount = view.state === 'completed' || view.total <= 0 ? size(view.received) : `${size(view.received)} / ${size(view.total)}`;
  return `${view.id}. ${stateNames[view.state]}  ${amount}  ${view.path}`;
}

export function downloadsText(downloads: Downloads): string {
  return downloads.views().map(line).join('\n') || '（ダウンロードはない）';
}

/** 命令の間に始まったダウンロード。押した先がファイルだったことを、downloads を打たなくても分かるようにする。 */
export function startedDownloads(downloads: Downloads, before: number): string {
  return downloads
    .views()
    .filter((v) => Number(v.id) >= before)
    .reverse()
    .map((v) => `\n（ダウンロードが始まった: ${v.filename}。wait --download で終わるのを待って保存先を受け取れる）`)
    .join('');
}

/** wait --download が最後に返したダウンロードの番号。次はそれより後に始まったものを待つ。 */
let seen = -1;
/** これより前に始まったものは、今の操作で落としたものではないとみなす。 */
const recent = 60_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** まだ返していないダウンロードのうち、いちばん古いものが終わるのを待つ。始まっていなければ、始まるのも待つ。 */
export async function waitDownload(downloads: Downloads, timeout: number): Promise<string> {
  const called = Date.now();
  const deadline = called + timeout * 1000;
  for (;;) {
    const next = downloads
      .timedViews()
      .filter((v) => Number(v.id) > seen && v.started >= called - recent)
      .at(-1);
    if (next && next.state !== 'progressing') {
      seen = Number(next.id);
      if (next.state !== 'completed') throw new ControlError(`ダウンロードが${stateNames[next.state]}で終わった: ${line(next)}`);
      return `wait: ダウンロードが終わった（${((Date.now() - called) / 1000).toFixed(1)} 秒後）\n${line(next)}`;
    }
    if (Date.now() >= deadline) {
      const why = next ? `まだ受け取り中: ${line(next)}` : 'ダウンロードが始まらなかった';
      throw new ControlError(`${timeout} 秒たった。${why}\n${downloadsText(downloads)}`);
    }
    await sleep(100);
  }
}
