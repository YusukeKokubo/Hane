import { app } from 'electron';
import { dataDir, instanceName, socketPath } from '../shared/paths.ts';

export const instance = instanceName();
export const instanceDir = dataDir(instance);
export const controlSocket = socketPath(instance);

/** app の ready より前に呼ぶ。Chromium の置き場（クッキーなど）もここの下になる。 */
export function useInstanceDataDir(): void {
  app.setPath('userData', instanceDir);
  app.setPath('sessionData', instanceDir);
}
