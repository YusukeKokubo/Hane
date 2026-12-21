// ページが大きさを指定して開いた小窓（ログインや支払い）。タブではないので、hanectl から popup-1 のような名前で
// 指せるよう、開いた順に番号を振って覚えておく。閉じたら忘れる。
import type { BrowserWindow, WebContents } from 'electron';
import { present } from './instance.ts';
import { recordTab } from './activity.ts';

export interface Popup {
  name: string;
  window: BrowserWindow;
  opener: WebContents;
}

const popups: Popup[] = [];
let next = 1;

export function addPopup(window: BrowserWindow, opener: WebContents): void {
  const popup = { name: `popup-${next++}`, window, opener };
  popups.push(popup);
  recordTab('popup-opened', popup.name, window.webContents.getURL(), 'ページの window.open（大きさの指定つき）');
  const url = () => (window.isDestroyed() ? '' : window.webContents.getURL());
  let lastURL = url();
  window.webContents.on('did-navigate', () => (lastURL = url()));
  window.once('closed', () => {
    popups.splice(popups.indexOf(popup), 1);
    recordTab('popup-closed', popup.name, lastURL, '小窓のページか、窓を閉じる操作');
  });
  present(window);
}

export function openPopups(): readonly Popup[] {
  return popups;
}

export function popupOf(wc: WebContents): Popup | undefined {
  return popups.find((p) => !p.window.isDestroyed() && p.window.webContents === wc);
}
