// emulate: ページの見え方や回線を真似る。真似ている間だけ CDP を付けたままにし、--reset で外すと全部元に戻る。
import type { WebContents } from 'electron';
import { ControlError, integer, takeFlag, takeOption } from './args.ts';
import { Cdp } from './cdp.ts';

const holder = 'emulate';

export interface Emulation {
  scheme?: 'dark' | 'light';
  size?: { width: number; height: number };
  mobile?: boolean;
  /** 画面の画素の倍率。0 は窓のまま。 */
  scale?: number;
  /** --device で選んだ端末の名前。 */
  device?: string;
  network?: Network;
  cpu?: number;
  userAgent?: string;
  geo?: { latitude: number; longitude: number };
  headers?: Record<string, string>;
  reducedMotion?: boolean;
  /** IANA のタイムゾーン（Asia/Tokyo など）。 */
  timezone?: string;
  /** BCP 47 の言語タグ（en-US など）。 */
  locale?: string;
}

const states = new WeakMap<WebContents, Emulation>();

type Network = 'offline' | keyof typeof networks;

/** 回線の真似。slow は前からある 400ms・400kbps、ほかは DevTools と同じ値（遅れは ms、速さはバイト毎秒）。 */
const networks = {
  slow: { latency: 400, download: 50_000, upload: 50_000, label: '遅い回線（400ms、400kbps）' },
  'slow-3g': { latency: 2000, download: 50_000, upload: 50_000, label: 'Slow 3G（2000ms、400kbps）' },
  'fast-3g': { latency: 562.5, download: 180_000, upload: 84_375, label: 'Fast 3G（563ms、1.44Mbps）' },
  'slow-4g': { latency: 562.5, download: 180_000, upload: 84_375, label: 'Slow 4G（563ms、1.44Mbps）' },
  'fast-4g': { latency: 165, download: 1_012_500, upload: 168_750, label: 'Fast 4G（165ms、8.1Mbps）' },
};

/** 端末の真似。大きさは CSS の画素。User-Agent の Chrome の版は Electron の Chromium に合わせる。 */
const devices: Record<string, { width: number; height: number; scale: number; userAgent: () => string }> = {
  iphone: {
    width: 393, height: 852, scale: 3,
    userAgent: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  },
  android: {
    width: 412, height: 915, scale: 2.625,
    userAgent: () => `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Mobile Safari/537.36`,
  },
  ipad: {
    width: 820, height: 1180, scale: 2,
    userAgent: () => 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  },
};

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
  const device = takeOption(args, '--device');
  if (device !== undefined) {
    const d = devices[device];
    if (!d) throw new ControlError(`--device は ${Object.keys(devices).join('・')} のどれか: ${device}`);
    Object.assign(change, { device, size: change.size ?? { width: d.width, height: d.height }, scale: d.scale, mobile: true });
    change.userAgent = d.userAgent();
  }
  if (takeFlag(args, '--mobile')) change.mobile = true;
  if (takeFlag(args, '--offline')) change.network = 'offline';
  if (takeFlag(args, '--slow')) change.network = 'slow';
  const net = takeOption(args, '--net');
  if (net !== undefined) {
    if (net !== 'offline' && !(net in networks && net !== 'slow')) throw new ControlError(`--net は slow-3g・fast-3g・slow-4g・fast-4g・offline のどれか: ${net}`);
    change.network = net as Network;
  }
  const cpu = takeOption(args, '--cpu');
  if (cpu !== undefined) change.cpu = integer(cpu, '--cpu');
  const ua = takeOption(args, '--ua');
  // --device と一緒に指したら、こちらを使う。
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
  const timezone = takeOption(args, '--timezone');
  if (timezone !== undefined) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone });
    } catch {
      throw new ControlError(`--timezone は Asia/Tokyo のような IANA の名前で指すこと: ${timezone}`);
    }
    change.timezone = timezone;
  }
  const locale = takeOption(args, '--locale');
  if (locale !== undefined) {
    try {
      new Intl.Locale(locale);
    } catch {
      throw new ControlError(`--locale は en-US のような言語タグで指すこと: ${locale}`);
    }
    change.locale = locale;
  }
  if (args[0]) throw new ControlError(`emulate に余分な引数がある: ${args[0]}`);
  return Object.keys(change).length > 0 ? change : undefined;
}

export function emulationText(wc: WebContents): string {
  const state = states.get(wc);
  if (!state) return '真似ていない';
  const parts = [
    state.scheme && `外観 ${state.scheme}`,
    state.device && `端末 ${state.device}`,
    (state.size || state.mobile) && `大きさ ${state.size?.width ?? 390}x${state.size?.height ?? 844}${state.scale ? `（${state.scale} 倍）` : ''}${state.mobile ? '（モバイル、タッチ）' : ''}`,
    state.network === 'offline' && '回線なし',
    state.network && state.network !== 'offline' && networks[state.network].label,
    state.cpu && `CPU 1/${state.cpu}`,
    state.userAgent && `User-Agent "${state.userAgent}"`,
    state.geo && `位置 ${state.geo.latitude},${state.geo.longitude}`,
    state.headers && `足す頭 ${Object.keys(state.headers).join('、')}`,
    state.reducedMotion && '動きを減らす',
    state.timezone && `タイムゾーン ${state.timezone}`,
    state.locale && `言語 ${state.locale}`,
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
      cdp.send('Emulation.setTimezoneOverride', { timezoneId: '' }),
      cdp.send('Emulation.setLocaleOverride', {}),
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
  // acceptLanguage は navigator.language と Accept-Language に効く（setLocaleOverride は Intl だけ）。
  if (state.userAgent || state.locale) {
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: state.userAgent ?? wc.getUserAgent(), ...(state.locale ? { acceptLanguage: state.locale } : {}) });
  }
  if (state.geo) await cdp.send('Emulation.setGeolocationOverride', { ...state.geo, accuracy: 50 });
  if (state.headers) {
    await cdp.send('Network.enable');
    await cdp.send('Network.setExtraHTTPHeaders', { headers: state.headers });
  }
  if (state.size || state.mobile) {
    const width = state.size?.width ?? 390;
    const height = state.size?.height ?? 844;
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: state.scale ?? 0, mobile: state.mobile ?? false });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: state.mobile ?? false });
  }
  if (state.network) {
    const n = state.network === 'offline' ? undefined : networks[state.network];
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: state.network === 'offline',
      latency: n?.latency ?? 0,
      downloadThroughput: n?.download ?? -1,
      uploadThroughput: n?.upload ?? -1,
    });
  }
  if (state.cpu) await cdp.send('Emulation.setCPUThrottlingRate', { rate: state.cpu });
  // どちらも、真似ている最中に別の値を重ねると断られるので、一度解いてから付け直す。
  if (change.timezone) {
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: '' });
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: state.timezone });
  }
  if (change.locale) {
    await cdp.send('Emulation.setLocaleOverride', {});
    await cdp.send('Emulation.setLocaleOverride', { locale: state.locale });
  }
}
