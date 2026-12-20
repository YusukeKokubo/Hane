// requests の記録。頼まれた間だけ CDP の Network を付け、別のサイトの iframe の通信も同じ記録に入れる。
// 記録の間は、ブラウザ自身の知らせ（CSP の違反や広告ブロックで止めた通信など。Log の知らせ）も logs へ流す。
import type { WebContents } from 'electron';
import { Cdp } from './cdp.ts';
import { RequestLog } from './requests.ts';

const holder = 'requests';
const events = [
  'Network.requestWillBeSent', 'Network.responseReceived', 'Network.loadingFinished', 'Network.loadingFailed', 'Page.frameNavigated',
  'Network.webSocketCreated', 'Network.webSocketWillSendHandshakeRequest', 'Network.webSocketHandshakeResponseReceived',
  'Network.webSocketFrameSent', 'Network.webSocketFrameReceived', 'Network.webSocketFrameError', 'Network.webSocketClosed',
];

interface Recording {
  log: RequestLog;
  cdp?: Cdp;
  stop?: () => Promise<void>;
}

const recordings = new WeakMap<WebContents, Recording>();

// 中身はレンダラが応答ごとに抱えるので、記録を長く付けたままでも膨らみすぎないよう上限を決める。
const networkBuffer = { maxTotalBufferSize: 20 * 1024 * 1024, maxResourceBufferSize: 5 * 1024 * 1024 };

async function enable(cdp: Cdp, session: string): Promise<void> {
  await Promise.all([
    cdp.send('Network.enable', networkBuffer, session),
    cdp.send('Page.enable', {}, session),
    cdp.send('Log.enable', {}, session),
  ].map((p) => p.catch(() => {})));
}

/** 記録を空にして始める。もう記録中なら、付けたまま空にする。 */
export async function startRecording(wc: WebContents, browserLog: (level: string, text: string) => void): Promise<RequestLog> {
  await stopRecording(wc);
  const log = new RequestLog();
  const cdp = await Cdp.open(wc, holder);
  // Log.enable はそれまでの知らせを出し直すので、始めた時より前のものは捨てる。
  const since = Date.now();
  const off = [
    ...events.map((method) => cdp.on(method, (params, session) => log.receive(method, params, session))),
    cdp.on('Log.entryAdded', ({ entry }) => {
      // console の出力は console-message の口で拾っているので、ここではブラウザ自身の知らせだけ。
      if (entry.source === 'javascript' || entry.source === 'console-api') return;
      if (entry.timestamp < since) return;
      browserLog('browser', `[${entry.source}] ${entry.text}${entry.url ? ` ${entry.url}` : ''}`);
    }),
    cdp.on('Target.attachedToTarget', (params) => void enable(cdp, params.sessionId)),
  ];
  await Promise.all(cdp.sessions().map((session) => enable(cdp, session)));
  // 最初の通信が iframe からでも、主フレームを f0 にする。
  const { frameTree } = await cdp.send('Page.getFrameTree');
  log.receive('Page.frameNavigated', { frame: frameTree.frame }, '');
  recordings.set(wc, {
    log,
    cdp,
    stop: async () => {
      off.forEach((f) => f());
      if (!cdp.isHeld(holder)) return;
      // 回線を真似ている間に Network を切ると、真似も解けてしまう。
      const methods = cdp.isHeld('emulate') ? ['Log.disable'] : ['Network.disable', 'Log.disable'];
      await Promise.all(cdp.sessions().map((s) => Promise.all(methods.map((m) => cdp.send(m, {}, s).catch(() => {})))));
      cdp.release(holder);
    },
  });
  return log;
}

/** 記録を止める。記録したものは残し、requests で読める（中身は取れなくなる）。 */
export async function stopRecording(wc: WebContents): Promise<void> {
  const recording = recordings.get(wc);
  if (!recording?.stop) return;
  const stop = recording.stop;
  recording.stop = undefined;
  recording.cdp = undefined;
  await stop();
}

export function recordingOf(wc: WebContents): { log: RequestLog; active: boolean } | undefined {
  const recording = recordings.get(wc);
  if (!recording) return undefined;
  return { log: recording.log, active: recording.cdp?.isHeld(holder) ?? false };
}

/** 記録中の通信の中身。止めた後や、ページが捨てた後は取れない。 */
export async function responseBody(wc: WebContents, session: string, requestId: string): Promise<{ body: string; base64Encoded: boolean }> {
  const cdp = recordings.get(wc)?.cdp;
  if (!cdp?.isHeld(holder)) throw new Error('記録を止めているので中身は取れない。requests --start（か --reload）で記録し直すこと。');
  return cdp.send('Network.getResponseBody', { requestId }, session);
}
