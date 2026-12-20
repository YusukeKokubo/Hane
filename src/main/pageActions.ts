// 今のページを印刷・保存・コピーする、サイトのデータを消す。メニューからは保存先や確認を聞き、hanectl からは聞かずに行う。
import { app, clipboard, dialog, type BaseWindow, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { readPageScript } from '../shared/markdown.ts';
import { withCdp } from './control/cdp.ts';

// 本文を読む world。ページが Array や getComputedStyle を書き換えていても影響を受けない。
const readWorldId = 1003;

export function printPage(wc: WebContents): void {
  wc.print({ printBackground: true });
}

export async function writePDF(wc: WebContents, file: string): Promise<void> {
  fs.writeFileSync(file, await wc.printToPDF({ printBackground: true }));
}

/** 本文を Markdown で返す。頭に題名とアドレスが付く。 */
export async function readMarkdown(wc: WebContents): Promise<string> {
  return String((await wc.executeJavaScriptInIsolatedWorld(readWorldId, [{ code: readPageScript }])) ?? '');
}

/** ページを下まで全部、端末の画素で撮った PNG。 */
export function fullPagePNG(wc: WebContents): Promise<Buffer> {
  return withCdp(wc, async (cdp) => {
    const { cssContentSize } = await cdp.send('Page.getLayoutMetrics');
    const clip = { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 };
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true });
    return Buffer.from(data, 'base64');
  });
}

/**
 * このページに送られる cookie（親のドメインの分も）と、この origin の保存データを消して読み直す。
 * 同じサイトのほかのサブドメインだけの cookie は残る。
 */
export async function clearSiteData(wc: WebContents): Promise<{ origin: string; cookies: number }> {
  const url = wc.getURL();
  const { origin, protocol } = new URL(url);
  if (protocol !== 'http:' && protocol !== 'https:') throw new Error('Web のページではない');
  const ses = wc.session;
  const cookies = await ses.cookies.get({ url });
  await Promise.all(cookies.map((c) => ses.cookies.remove(`${c.secure ? 'https' : 'http'}://${(c.domain ?? '').replace(/^\./, '')}${c.path ?? '/'}`, c.name)));
  await ses.clearStorageData({ origin, storages: ['localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'filesystem', 'shadercache'] });
  // sessionStorage はタブに付いていて、読み直しても残る。
  await wc.executeJavaScriptInIsolatedWorld(readWorldId, [{ code: 'sessionStorage.clear()' }]).catch(() => {});
  wc.reload();
  return { origin, cookies: cookies.length };
}

/** ファイル名に使えない字を除いた題名。空なら host。 */
function fileTitle(wc: WebContents): string {
  const title = wc.getTitle().replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (title) return title;
  try {
    return new URL(wc.getURL()).host || 'page';
  } catch {
    return 'page';
  }
}

async function askSavePath(parent: BaseWindow, wc: WebContents, ext: string, kind: string): Promise<string | undefined> {
  const { canceled, filePath } = await dialog.showSaveDialog(parent, {
    defaultPath: path.join(app.getPath('downloads'), `${fileTitle(wc)}.${ext}`),
    filters: [{ name: kind, extensions: [ext] }],
  });
  return canceled ? undefined : filePath;
}

async function report(parent: BaseWindow, message: string, error: unknown): Promise<void> {
  await dialog.showMessageBox(parent, { type: 'warning', message, detail: error instanceof Error ? error.message : String(error) });
}

export async function savePDFAs(parent: BaseWindow, wc: WebContents): Promise<void> {
  const file = await askSavePath(parent, wc, 'pdf', 'PDF');
  if (file) await writePDF(wc, file).catch((e) => report(parent, 'PDF に書き出せなかった', e));
}

export async function saveFullImageAs(parent: BaseWindow, wc: WebContents): Promise<void> {
  const file = await askSavePath(parent, wc, 'png', 'PNG 画像');
  if (!file) return;
  try {
    fs.writeFileSync(file, await fullPagePNG(wc));
  } catch (e) {
    await report(parent, 'ページを画像にできなかった', e);
  }
}

export async function copyMarkdown(parent: BaseWindow, wc: WebContents): Promise<void> {
  try {
    clipboard.writeText(await readMarkdown(wc));
  } catch (e) {
    await report(parent, '本文を読めなかった', e);
  }
}

export async function confirmClearSiteData(parent: BaseWindow, wc: WebContents): Promise<void> {
  let host: string;
  try {
    host = new URL(wc.getURL()).host;
  } catch {
    return;
  }
  if (!host) return;
  const { response } = await dialog.showMessageBox(parent, {
    type: 'warning',
    message: `${host} の cookie と保存データを消しますか？`,
    detail: 'このサイトからはログアウトし、ページを読み直します。権限の答えと履歴は残ります。',
    buttons: ['キャンセル', '消す'],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) await clearSiteData(wc).catch((e) => report(parent, 'データを消せなかった', e));
}
