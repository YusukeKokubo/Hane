// 設定の窓に、本体とやり取りする口だけを渡す。
import { contextBridge, ipcRenderer } from 'electron';
import { settingsChannel, type SettingsCommand, type SettingsReply, type SettingsView } from '../shared/settings.ts';

const api = {
  get: (): Promise<SettingsView> => ipcRenderer.invoke(settingsChannel.get),
  set: (command: SettingsCommand): Promise<SettingsReply> => ipcRenderer.invoke(settingsChannel.set, command),
};

export type HaneSettingsApi = typeof api;
contextBridge.exposeInMainWorld('haneSettings', api);
