// 開発用の実体だけで読み込む。ページの未処理の例外のスタックを本体へ送り、hanectl logs に添える。
// console-message の知らせには、例外の一行目と場所しか入っていないため。
import { contextBridge, ipcRenderer } from 'electron';
import { exceptionChannel } from '../main/control/log.ts';

contextBridge.executeInMainWorld({
  func: (report: (stack: string) => void) => {
    // 別の iframe で作られた Error は instanceof Error にならないので、stack の有無で見る。
    const send = (error: unknown) => {
      const stack = (error as { stack?: unknown } | null)?.stack;
      if (typeof stack === 'string') report(stack);
    };
    addEventListener('error', (event) => send(event.error));
    addEventListener('unhandledrejection', (event) => send(event.reason));
  },
  args: [(stack: string) => ipcRenderer.send(exceptionChannel, String(stack))],
});
