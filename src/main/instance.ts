import { app, type BaseWindow } from 'electron';
import type { SleepDelays } from '../shared/sleep.ts';
import { dataDir, instanceName, socketPath } from '../shared/paths.ts';

export const instance = instanceName();
export const instanceDir = dataDir(instance);
export const controlSocket = socketPath(instance);
/** 窓を見せずに動かす（hanectl で裏で確かめるため）。普段使いの実体では効かない。 */
export const headless = instance !== 'default' && process.env.HANE_HEADLESS === '1';

/** 眠らせるまでの時間を縮める（通し確認で、待たずに確かめるため）。普段使いの実体では効かない。 */
const sleepMs = instance !== 'default' ? Number(process.env.HANE_SLEEP_DELAY_MS) : NaN;
export const sleepDelays: SleepDelays | undefined = sleepMs > 0 ? { idle: sleepMs, heavy: sleepMs } : undefined;

/**
 * 窓を出す。見せずに動かすときは、透明でマウスも素通しの窓を、前に出さずに出す。
 * 出さないままだと Chromium がページを隠れたものと扱い、描画が止まり、時計も絞られ、撮れもしない。
 */
export function present(window: BaseWindow): void {
  if (!headless) return window.show();
  window.setOpacity(0);
  window.setIgnoreMouseEvents(true);
  window.showInactive();
}

/** app の ready より前に呼ぶ。Chromium の置き場（クッキーなど）もここの下になる。 */
export function useInstanceDataDir(): void {
  app.setPath('userData', instanceDir);
  app.setPath('sessionData', instanceDir);
}
