// 本体で捕まえていない例外。Electron は既定で箱を出し、閉じるまで本体が止まる（ページも hanectl も答えない）。
// ブラウザごと止めるより、記録して知らせ、使い続けられるようにする。通し確認は、この記録が残っていたら落ちる。
import { Notification } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { headless, instanceDir } from './instance.ts';

export const mainErrorLog = path.join(instanceDir, 'main-errors.log');

export function reportUncaughtErrors(): void {
  // 見回りのタイマーから同じ例外が数秒おきに出るので、同じものは一度だけ書いて知らせる。
  const seen = new Set<string>();
  process.on('uncaughtException', (error) => {
    const text = error instanceof Error ? (error.stack ?? String(error)) : String(error);
    if (seen.has(text)) return;
    seen.add(text);
    try {
      fs.appendFileSync(mainErrorLog, `${new Date().toISOString()} ${text}\n\n`);
    } catch {}
    console.error(text);
    if (headless || !Notification.isSupported()) return;
    try {
      new Notification({ title: 'Hane の本体で例外が出た', body: `${String(error)}（${mainErrorLog}）` }).show();
    } catch {}
  });
}
