// 設定の窓（⌘,）。アプリ全体で一枚。
import { headless, present } from './instance.ts';
import { BrowserWindow, app, ipcMain, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { settingsChannel, type SettingsCommand, type SettingsReply, type SettingsView } from '../shared/settings.ts';
import type { KeyNav } from './keynav/index.ts';

let settingsWindow: BrowserWindow | undefined;
let listening = false;

export function makeDefaultBrowser(): void {
  app.setAsDefaultProtocolClient('http');
  app.setAsDefaultProtocolClient('https');
}

export function openSettings(keyNav: KeyNav): BrowserWindow {
  listen(keyNav);
  if (settingsWindow) {
    present(settingsWindow);
    if (!headless) settingsWindow.focus();
    return settingsWindow;
  }
  const w = new BrowserWindow({
    width: 520,
    height: 560,
    title: '設定',
    resizable: true,
    minimizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload-settings.cjs'), sandbox: true },
  });
  settingsWindow = w;
  w.once('ready-to-show', () => present(w));
  w.on('closed', () => {
    if (settingsWindow === w) settingsWindow = undefined;
  });
  void w.loadFile(path.join(__dirname, 'settings.html'));
  return w;
}

/** 開いていれば、その窓の WebContents。hanectl の確かめ用。 */
export function settingsContents(): Electron.WebContents | undefined {
  return settingsWindow?.webContents;
}

function view(keyNav: KeyNav): SettingsView {
  return {
    isDefaultBrowser: app.isDefaultProtocolClient('https'),
    keyNavigation: { enabled: keyNav.enabled(), disabledSites: [...keyNav.disabledSites()] },
  };
}

function listen(keyNav: KeyNav): void {
  if (listening) return;
  listening = true;
  const fromSettings = (e: IpcMainInvokeEvent) => settingsWindow !== undefined && e.sender === settingsWindow.webContents;
  ipcMain.handle(settingsChannel.get, (e) => (fromSettings(e) ? view(keyNav) : undefined));
  ipcMain.handle(settingsChannel.set, (e, command: SettingsCommand): SettingsReply | undefined => {
    if (!fromSettings(e)) return undefined;
    try {
      switch (command.type) {
        case 'makeDefaultBrowser':
          makeDefaultBrowser();
          break;
        case 'keyNavEnabled':
          keyNav.setEnabled(command.enabled === true);
          break;
        case 'keyNavSite':
          keyNav.setDisabled(String(command.site), command.disabled === true);
          break;
      }
      return { view: view(keyNav) };
    } catch (error) {
      return { view: view(keyNav), error: error instanceof Error ? error.message : String(error) };
    }
  });
}
