// ページが大きさを指定して開いた小窓（ログインや支払い）。タブではないので、hanectl から popup-1 のような名前で
// 指せるよう、開いた順に番号を振って覚えておく。閉じたら忘れる。
import type { BrowserWindow, WebContents } from 'electron';
import { present } from './instance.ts';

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
  window.once('closed', () => popups.splice(popups.indexOf(popup), 1));
  present(window);
}

export function openPopups(): readonly Popup[] {
  return popups;
}

export function popupOf(wc: WebContents): Popup | undefined {
  return popups.find((p) => !p.window.isDestroyed() && p.window.webContents === wc);
}
