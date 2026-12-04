// emulate: ページの見え方や回線を真似る。真似ている間だけ CDP を付けたままにし、--reset で外すと全部元に戻る。
import type { WebContents } from 'electron';
import { ControlError, integer, takeFlag, takeOption } from './args.ts';
import { Cdp } from './cdp.ts';

const holder = 'emulate';

export interface Emulation {
  scheme?: 'dark' | 'light';
  size?: { width: number; height: number };
  mobile?: boolean;
  network?: 'offline' | 'slow';
  cpu?: number;
}

const states = new WeakMap<WebContents, Emulation>();

/** 引数を読む。何も指していなければ undefined（今の様子を見るだけ）。 */
export function parseEmulation(args: string[]): Emulation | 'reset' | undefined {
  if (takeFlag(args, '--reset')) return 'reset';
  const change: Emulation = {};
  if (takeFlag(args, '--dark')) change.scheme = 'dark';
  if (takeFlag(args, '--light')) change.scheme = 'light';
  const size = takeOption(args, '--size');
  if (size !== undefined) {
    const match = /^(\d+)x(\d+)$/.exec(size);
    if (!match) throw new ControlError(`--size は 幅x高さ で指すこと: ${size}`);
    change.size = { width: Number(match[1]), height: Number(match[2]) };
  }
  if (takeFlag(args, '--mobile')) change.mobile = true;
  if (takeFlag(args, '--offline')) change.network = 'offline';
  if (takeFlag(args, '--slow')) change.network = 'slow';
  const cpu = takeOption(args, '--cpu');
  if (cpu !== undefined) change.cpu = integer(cpu, '--cpu');
  if (args[0]) throw new ControlError(`emulate に余分な引数がある: ${args[0]}`);
  return Object.keys(change).length > 0 ? change : undefined;
}

export function emulationText(wc: WebContents): string {
  const state = states.get(wc);
  if (!state) return '真似ていない';
  const parts = [
    state.scheme && `外観 ${state.scheme}`,
    (state.size || state.mobile) && `大きさ ${state.size?.width ?? 390}x${state.size?.height ?? 844}${state.mobile ? '（モバイル、タッチ）' : ''}`,
    state.network === 'offline' && '回線なし',
    state.network === 'slow' && '遅い回線（400ms、400kbps）',
    state.cpu && `CPU 1/${state.cpu}`,
  ].filter(Boolean);
  return `真似ている: ${parts.join('、')}（emulate --reset で戻す）`;
}

export async function emulate(wc: WebContents, change: Emulation | 'reset'): Promise<void> {
  if (change === 'reset') {
    states.delete(wc);
    const cdp = await Cdp.open(wc);
    // 外せば Chromium が真似を全部解くが、通信の記録が付けたままにしていることがあるので、名指しでも解く。
    await Promise.all([
      cdp.send('Emulation.setEmulatedMedia', { features: [] }),
      cdp.send('Emulation.clearDeviceMetricsOverride'),
      cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }),
      cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }),
      cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
    ]).catch(() => {});
    cdp.release(holder);
    return;
  }
  const state = { ...states.get(wc), ...change };
  const cdp = await Cdp.open(wc);
  cdp.hold(holder);
  states.set(wc, state);
  if (state.scheme) await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: state.scheme }] });
  if (state.size || state.mobile) {
    const width = state.size?.width ?? 390;
    const height = state.size?.height ?? 844;
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: state.mobile ?? false });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: state.mobile ?? false });
  }
  if (state.network) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: state.network === 'offline',
      latency: state.network === 'slow' ? 400 : 0,
      downloadThroughput: state.network === 'slow' ? 50_000 : -1,
      uploadThroughput: state.network === 'slow' ? 50_000 : -1,
    });
  }
  if (state.cpu) await cdp.send('Emulation.setCPUThrottlingRate', { rate: state.cpu });
}
