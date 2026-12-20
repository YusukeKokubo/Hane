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
  userAgent?: string;
  geo?: { latitude: number; longitude: number };
  headers?: Record<string, string>;
  reducedMotion?: boolean;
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
  const ua = takeOption(args, '--ua');
  if (ua !== undefined) change.userAgent = ua;
  const geo = takeOption(args, '--geo');
  if (geo !== undefined) {
    const [latitude, longitude] = geo.split(',').map(Number);
    if (latitude === undefined || longitude === undefined || Number.isNaN(latitude) || Number.isNaN(longitude)) throw new ControlError(`--geo は 緯度,経度 で指すこと: ${geo}`);
    change.geo = { latitude, longitude };
  }
  const headers = takeOption(args, '--headers');
  if (headers !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(headers);
    } catch {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.values(parsed).some((v) => typeof v !== 'string')) {
      throw new ControlError(`--headers は {"名前":"値"} の JSON で指すこと: ${headers}`);
    }
    change.headers = parsed as Record<string, string>;
  }
  if (takeFlag(args, '--reduced-motion')) change.reducedMotion = true;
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
    state.userAgent && `User-Agent "${state.userAgent}"`,
    state.geo && `位置 ${state.geo.latitude},${state.geo.longitude}`,
    state.headers && `足す頭 ${Object.keys(state.headers).join('、')}`,
    state.reducedMotion && '動きを減らす',
  ].filter(Boolean);
  return `真似ている: ${parts.join('、')}（emulate --reset で戻す）`;
}

export async function emulate(wc: WebContents, change: Emulation | 'reset'): Promise<void> {
  if (change === 'reset') {
    states.delete(wc);
    const cdp = await Cdp.open(wc, holder);
    // 外せば Chromium が真似を全部解くが、通信の記録が付けたままにしていることがあるので、名指しでも解く。
    await Promise.all([
      cdp.send('Emulation.setEmulatedMedia', { features: [] }),
      cdp.send('Emulation.setUserAgentOverride', { userAgent: wc.getUserAgent() }),
      cdp.send('Emulation.clearGeolocationOverride'),
      cdp.send('Network.setExtraHTTPHeaders', { headers: {} }),
      cdp.send('Emulation.clearDeviceMetricsOverride'),
      cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }),
      cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }),
      cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
    ]).catch(() => {});
    cdp.release(holder);
    return;
  }
  const state = { ...states.get(wc), ...change };
  const cdp = await Cdp.open(wc, holder);
  states.set(wc, state);
  const features = [
    ...(state.scheme ? [{ name: 'prefers-color-scheme', value: state.scheme }] : []),
    ...(state.reducedMotion ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : []),
  ];
  if (features.length > 0) await cdp.send('Emulation.setEmulatedMedia', { features });
  if (state.userAgent) await cdp.send('Emulation.setUserAgentOverride', { userAgent: state.userAgent });
  if (state.geo) await cdp.send('Emulation.setGeolocationOverride', { ...state.geo, accuracy: 50 });
  if (state.headers) {
    await cdp.send('Network.enable');
    await cdp.send('Network.setExtraHTTPHeaders', { headers: state.headers });
  }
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
