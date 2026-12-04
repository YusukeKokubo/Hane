// 窓まわりの画面に、本体とやり取りする口だけを渡す。
import { contextBridge, ipcRenderer } from 'electron';
import { uiChannel, type UiCommand, type UiEvent } from '../shared/protocol.ts';

const api = {
  send(command: UiCommand): void {
    ipcRenderer.send(uiChannel.command, command);
  },
  onEvent(listener: (event: UiEvent) => void): void {
    ipcRenderer.on(uiChannel.event, (_e, event: UiEvent) => listener(event));
  },
};

export type HaneApi = typeof api;
contextBridge.exposeInMainWorld('hane', api);
