import { app, BaseWindow } from 'electron';
import type { SleepDelays } from '../shared/sleep.ts';
import { wasteIntervalMs, wasteWindowMs } from '../shared/waste.ts';
import { dataDir, instanceName, socketPath } from '../shared/paths.ts';

export const instance = instanceName();
export const instanceDir = dataDir(instance);
export const controlSocket = socketPath(instance);
export let headless = instance !== 'default' && process.env.HANE_HEADLESS === '1';

/** 眠らせるまでの時間を縮める（通し確認で、待たずに確かめるため）。普段使いの実体では効かない。 */
const sleepMs = instance !== 'default' ? Number(process.env.HANE_SLEEP_DELAY_MS) : NaN;
export const sleepDelays: SleepDelays | undefined = sleepMs > 0 ? { idle: sleepMs, heavy: sleepMs } : undefined;

/** 無駄遣いを測る間隔を縮める（通し確認で、待たずに確かめるため）。ならす幅は間隔の 3 回分。普段使いの実体では効かない。 */
const wasteMs = instance !== 'default' ? Number(process.env.HANE_WASTE_INTERVAL_MS) : NaN;
export const wasteTiming = wasteMs > 0 ? { interval: wasteMs, window: wasteMs * 3 } : { interval: wasteIntervalMs, window: wasteWindowMs };

/** ダウンロードの保存先。通し確認では ~/Downloads を汚さないよう、HANE_DOWNLOADS_DIR で変える。普段使いの実体では効かない。 */
export function downloadsDir(): string {
  const dir = instance !== 'default' ? process.env.HANE_DOWNLOADS_DIR : undefined;
  return dir || app.getPath('downloads');
}

/**
 * 窓を出す。background なら前に出さない（作業中の持ち主の手元を取らない）。見せずに動かすときは、透明でマウスも素通しの窓を、
 * 前に出さずに出す。出さないままだと Chromium がページを隠れたものと扱い、描画が止まり、時計も絞られ、撮れもしない。
 */
export function present(window: BaseWindow, background = false): void {
  if (!headless) return background ? window.showInactive() : window.show();
  window.setOpacity(0);
  window.setIgnoreMouseEvents(true);
  window.showInactive();
}

export function reveal(): boolean {
  if (!headless) return false;
  headless = false;
  app.dock?.show();
  for (const window of BaseWindow.getAllWindows()) {
    window.setOpacity(1);
    window.setIgnoreMouseEvents(false);
    window.show();
  }
  return true;
}

/** app の ready より前に呼ぶ。Chromium の置き場（クッキーなど）もここの下になる。 */
export function useInstanceDataDir(): void {
  app.setPath('userData', instanceDir);
  app.setPath('sessionData', instanceDir);
}
