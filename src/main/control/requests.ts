// 通信の記録（CDP の Network の知らせ）を組み立てて、文字か JSON に整える。Electron に依らない純粋な部分。

export interface RequestEntry {
  /** requests と response で指す番号（1 から）。 */
  number: number;
  requestId: string;
  /** 最後に知らせを受けた session（別のプロセスの iframe なら、その session）。中身を取るときに使う。 */
  session: string;
  frameId: string;
  type: string;
  method: string;
  url: string;
  /** 知らせの時刻（秒。単調）。 */
  started: number;
  wallTime?: number;
  ended?: number;
  status?: number;
  statusText?: string;
  mime?: string;
  protocol?: string;
  cached?: boolean;
  /** 運んだバイト数（頭も含む）。 */
  transferred?: number;
  error?: string;
  blocked?: string;
  requestHeaders: Record<string, string>;
  responseHeaders?: Record<string, string>;
  postData?: string;
  /** WebSocket なら、送り受けしたフレーム（古いものから捨てる）。 */
  frames?: SocketFrame[];
  /** 捨てたフレームの数。 */
  droppedFrames?: number;
}

export interface SocketFrame {
  sent: boolean;
  /** 知らせの時刻（秒。単調）。 */
  time: number;
  /** 1 は文字、2 はバイナリ（payload は base64）、8 は閉じる、9・10 は ping・pong。 */
  opcode: number;
  payload: string;
}

const framesPerSocket = 200;
const payloadLimit = 4000;

/** 長く記録したままでも膨らみ続けないよう、古いものから捨てる。 */
const capacity = 2000;

export class RequestLog {
  entries: RequestEntry[] = [];
  /** フレームを出てきた順に並べる（f0 が主フレーム）。 */
  frames: { id: string; url: string }[] = [];
  private next = 1;
  private live = new Map<string, RequestEntry>();
  private sockets = new Map<string, RequestEntry>();

  /** CDP の Network と Page の知らせを一つ受ける。 */
  receive(method: string, params: any, session: string): void {
    switch (method) {
      case 'Network.requestWillBeSent': {
        const key = params.requestId as string;
        const previous = this.live.get(key);
        // 転送は同じ requestId で続けて来る。前の一件は転送の応答で閉じる。
        if (previous && params.redirectResponse) this.respond(previous, params.redirectResponse, params.timestamp);
        this.noteFrame(params.frameId, params.type === 'Document' ? params.request.url : undefined);
        const entry: RequestEntry = {
          number: this.next++,
          requestId: params.requestId,
          session,
          frameId: params.frameId ?? '',
          type: String(params.type ?? 'Other').toLowerCase(),
          method: params.request.method,
          url: params.request.url,
          started: params.timestamp,
          wallTime: params.wallTime,
          requestHeaders: params.request.headers ?? {},
          postData: params.request.postData,
        };
        this.entries.push(entry);
        if (this.entries.length > capacity) this.entries.splice(0, this.entries.length - capacity);
        this.live.set(key, entry);
        return;
      }
      case 'Network.responseReceived': {
        const entry = this.live.get(params.requestId);
        if (!entry) return;
        entry.session = session;
        this.respond(entry, params.response);
        return;
      }
      case 'Network.loadingFinished': {
        const entry = this.take(session, params.requestId);
        if (!entry) return;
        entry.ended = params.timestamp;
        entry.transferred = params.encodedDataLength;
        return;
      }
      case 'Network.loadingFailed': {
        const entry = this.take(session, params.requestId);
        if (!entry) return;
        entry.ended = params.timestamp;
        entry.error = params.canceled ? 'canceled' : params.errorText;
        if (params.blockedReason && params.blockedReason !== 'other') entry.blocked = params.blockedReason;
        return;
      }
      case 'Page.frameNavigated':
        this.noteFrame(params.frame.id, params.frame.url);
        return;
      // WebSocket は requestWillBeSent を出さず、別の知らせで来る。時刻は webSocketCreated だけが持たないので、続く知らせで埋める。
      case 'Network.webSocketCreated': {
        const entry: RequestEntry = {
          number: this.next++,
          requestId: params.requestId,
          session,
          frameId: '',
          type: 'websocket',
          method: 'GET',
          url: params.url,
          started: this.entries.at(-1)?.started ?? 0,
          requestHeaders: {},
          frames: [],
        };
        this.entries.push(entry);
        if (this.entries.length > capacity) this.entries.splice(0, this.entries.length - capacity);
        this.sockets.set(params.requestId, entry);
        return;
      }
      case 'Network.webSocketWillSendHandshakeRequest': {
        const entry = this.sockets.get(params.requestId);
        if (!entry) return;
        entry.started = params.timestamp;
        entry.wallTime = params.wallTime;
        entry.requestHeaders = params.request?.headers ?? {};
        return;
      }
      case 'Network.webSocketHandshakeResponseReceived': {
        const entry = this.sockets.get(params.requestId);
        if (!entry) return;
        entry.status = params.response.status;
        entry.statusText = params.response.statusText;
        entry.responseHeaders = params.response.headers;
        return;
      }
      case 'Network.webSocketFrameSent':
      case 'Network.webSocketFrameReceived': {
        const entry = this.sockets.get(params.requestId);
        if (!entry?.frames) return;
        const { opcode, payloadData } = params.response;
        entry.frames.push({ sent: method === 'Network.webSocketFrameSent', time: params.timestamp, opcode, payload: clip(String(payloadData ?? ''), payloadLimit) });
        if (entry.frames.length > framesPerSocket) {
          entry.frames.shift();
          entry.droppedFrames = (entry.droppedFrames ?? 0) + 1;
        }
        return;
      }
      case 'Network.webSocketFrameError': {
        const entry = this.sockets.get(params.requestId);
        if (entry) entry.error = params.errorMessage;
        return;
      }
      case 'Network.webSocketClosed': {
        const entry = this.sockets.get(params.requestId);
        if (!entry) return;
        entry.ended = params.timestamp;
        this.sockets.delete(params.requestId);
        return;
      }
    }
  }

  find(number: number): RequestEntry | undefined {
    return this.entries.find((e) => e.number === number);
  }

  // iframe の文書は、頼みが親の session に、応答と終わりが iframe の session に来る。requestId はまたいで同じ。
  private take(session: string, requestId: string): RequestEntry | undefined {
    const entry = this.live.get(requestId);
    this.live.delete(requestId);
    if (entry) entry.session = session;
    return entry;
  }

  private respond(entry: RequestEntry, response: any, ended?: number): void {
    entry.status = response.status;
    entry.statusText = response.statusText;
    entry.mime = response.mimeType;
    entry.protocol = response.protocol;
    entry.cached = response.fromDiskCache || response.fromPrefetchCache || response.fromServiceWorker || undefined;
    entry.responseHeaders = response.headers;
    if (ended !== undefined) {
      entry.ended = ended;
      this.live.forEach((value, key) => value === entry && this.live.delete(key));
    }
  }

  private noteFrame(id: string | undefined, url: string | undefined): void {
    if (!id) return;
    const frame = this.frames.find((f) => f.id === id);
    if (frame) {
      if (url) frame.url = url;
    } else {
      this.frames.push({ id, url: url ?? '' });
    }
  }
}

export interface RequestFilter {
  /** 小文字にした部分一致。 */
  url?: string;
  types?: Set<string>;
  /** 失敗・止められた・400 以上だけ。 */
  failed?: boolean;
}

export function parseFilter(url: string | undefined, types: string | undefined, failed = false): RequestFilter {
  return {
    url: url?.toLowerCase(),
    types: types ? new Set(types.toLowerCase().split(',')) : undefined,
    failed,
  };
}

function isFailure(entry: RequestEntry): boolean {
  return entry.error !== undefined || (entry.status ?? 0) >= 400;
}

function select(log: RequestLog, filter: RequestFilter, limit: number): { shown: RequestEntry[]; omitted: number } {
  const all = log.entries.filter(
    (e) =>
      (filter.types?.has(e.type) ?? true) &&
      (filter.url === undefined || e.url.toLowerCase().includes(filter.url)) &&
      (!filter.failed || isFailure(e)),
  );
  // 新しいほうを残す。ページを触った後の通信を見たいことが多い。
  const shown = all.slice(Math.max(0, all.length - limit));
  return { shown, omitted: all.length - shown.length };
}

/** 状態の欄。応答がまだなら …、止められたなら ERR の名前。 */
function outcome(entry: RequestEntry): string {
  if (entry.error) return entry.error.replace(/^net::/, '');
  if (entry.status !== undefined) return String(entry.status);
  return '…';
}

export function requestsText(log: RequestLog, filter: RequestFilter, limit: number): string {
  const { shown, omitted } = select(log, filter, limit);
  if (log.entries.length === 0) return '（記録なし）';
  if (shown.length === 0) return '（条件に合う記録なし）';
  const base = log.entries[0]!.started;
  const frameName = (id: string) => {
    const index = log.frames.findIndex((f) => f.id === id);
    return index <= 0 ? '' : ` [f${index}]`;
  };
  const lines: string[] = [];
  if (omitted > 0) lines.push(`… 古い ${omitted} 件を省略（requests --limit <数> で増やせる）`);
  for (const e of shown) {
    const duration = e.ended === undefined ? '…' : `${Math.round((e.ended - e.started) * 1000)}ms`;
    const size = e.cached ? 'cache' : e.transferred === undefined ? '-' : bytes(e.transferred);
    const method = e.method === 'GET' ? '' : `${e.method} `;
    lines.push(
      `${pad(`#${e.number}`, 5)} ${pad(`+${Math.round((e.started - base) * 1000)}ms`, 9, true)} ${pad(duration, 7, true)} ${pad(size, 8, true)}  ${pad(outcome(e), 22)} ${pad(e.type, 10)} ${method}${clip(e.url, 300)}${frameName(e.frameId)}${e.blocked ? `（${e.blocked}）` : ''}`,
    );
  }
  const frames = log.frames.slice(1).map((f, i) => `  f${i + 1} ${clip(f.url, 200)}`);
  if (frames.length > 0) lines.push('', 'フレーム:', ...frames);
  return lines.join('\n');
}

export function requestsJson(log: RequestLog, tab: number, filter: RequestFilter, limit: number): string {
  const { shown, omitted } = select(log, filter, limit);
  const base = log.entries[0]?.started ?? 0;
  const tenth = (n: number) => Math.round(n * 10) / 10;
  return JSON.stringify(
    {
      tab,
      omitted,
      frames: log.frames.map((f, i) => ({ frame: `f${i}`, url: f.url })),
      requests: shown.map((e) => ({
        number: e.number,
        frame: `f${Math.max(0, log.frames.findIndex((f) => f.id === e.frameId))}`,
        type: e.type,
        method: e.method,
        url: e.url,
        start: tenth((e.started - base) * 1000),
        duration: e.ended === undefined ? null : tenth((e.ended - e.started) * 1000),
        status: e.status ?? null,
        mime: e.mime ?? null,
        protocol: e.protocol ?? null,
        cached: e.cached ?? false,
        transferred: e.transferred ?? null,
        error: e.error ?? null,
        blocked: e.blocked ?? null,
      })),
    },
    null,
    2,
  );
}

export function requestsHar(log: RequestLog, filter: RequestFilter): { log: { entries: object[] } & Record<string, unknown> } {
  const { shown } = select(log, filter, Number.MAX_SAFE_INTEGER);
  const headers = (h: Record<string, string> | undefined) => Object.entries(h ?? {}).map(([name, value]) => ({ name, value }));
  const base = log.entries[0];
  return {
    log: {
      version: '1.2',
      creator: { name: 'Hane', version: '1' },
      pages: [],
      entries: shown.map((e) => {
        const wall = e.wallTime ?? (base?.wallTime !== undefined ? base.wallTime + (e.started - base.started) : e.started);
        const time = e.ended === undefined ? -1 : Math.round((e.ended - e.started) * 1000 * 10) / 10;
        let queryString: { name: string; value: string }[] = [];
        try {
          queryString = [...new URL(e.url).searchParams].map(([name, value]) => ({ name, value }));
        } catch {}
        const contentType = Object.entries(e.requestHeaders).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
        const location = Object.entries(e.responseHeaders ?? {}).find(([k]) => k.toLowerCase() === 'location')?.[1] ?? '';
        return {
          startedDateTime: new Date(wall * 1000).toISOString(),
          time,
          request: {
            method: e.method,
            url: e.url,
            httpVersion: e.protocol ?? '',
            headers: headers(e.requestHeaders),
            queryString,
            cookies: [],
            headersSize: -1,
            bodySize: e.postData === undefined ? 0 : Buffer.byteLength(e.postData),
            ...(e.postData === undefined ? {} : { postData: { mimeType: contentType, text: e.postData } }),
          },
          response: {
            status: e.status ?? 0,
            statusText: e.statusText ?? '',
            httpVersion: e.protocol ?? '',
            headers: headers(e.responseHeaders),
            cookies: [],
            content: { size: -1, mimeType: e.mime ?? 'x-unknown' },
            redirectURL: location,
            headersSize: -1,
            bodySize: e.transferred ?? -1,
            ...(e.error ? { _error: e.error } : {}),
          },
          cache: {},
          timings: { send: 0, wait: Math.max(time, 0), receive: 0 },
          _resourceType: e.type,
        };
      }),
    },
  };
}

/** WebSocket の送り受け。新しいほう limit 件。 */
export function socketFramesText(entry: RequestEntry, limit: number): string {
  const frames = entry.frames ?? [];
  if (frames.length === 0) return 'フレーム: （まだ送り受けしていない）';
  const shown = frames.slice(Math.max(0, frames.length - limit));
  const dropped = (entry.droppedFrames ?? 0) + frames.length - shown.length;
  const kinds: Record<number, string> = { 2: 'バイナリ(base64)', 8: '閉じる', 9: 'ping', 10: 'pong' };
  const lines = [`フレーム: ${frames.length + (entry.droppedFrames ?? 0)} 個${dropped > 0 ? `（古い ${dropped} 個は省略。--limit で増やせる）` : ''}`];
  for (const f of shown) {
    const at = `+${Math.round((f.time - entry.started) * 1000)}ms`;
    lines.push(`  ${pad(at, 9, true)} ${f.sent ? '→ 送った' : '← 受けた'}${kinds[f.opcode] ? ` ${kinds[f.opcode]}` : ''}  ${clip(f.payload, 500)}`);
  }
  return lines.join('\n');
}

/** response の頭の部分（頼みと応答の頭）。 */
export function responseHead(entry: RequestEntry): string {
  const headers = (h: Record<string, string> | undefined) => Object.entries(h ?? {}).map(([k, v]) => `  ${k}: ${v}`);
  return [
    `#${entry.number} ${entry.method} ${entry.url}`,
    `状態: ${outcome(entry)}${entry.statusText ? ` ${entry.statusText}` : ''}${entry.blocked ? `（${entry.blocked}）` : ''}  ${entry.mime ?? ''}  ${entry.protocol ?? ''}`,
    '頼みの頭:',
    ...headers(entry.requestHeaders),
    ...(entry.postData ? ['送った中身:', clip(entry.postData, 2000)] : []),
    '応答の頭:',
    ...(entry.responseHeaders ? headers(entry.responseHeaders) : ['  （応答なし）']),
  ].join('\n');
}

function bytes(value: number): string {
  if (value < 1024) return `${Math.trunc(value)}B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)}KB`;
  return `${(value / 1024 / 1024).toFixed(1)}MB`;
}

function pad(text: string, width: number, right = false): string {
  if (text.length >= width) return text;
  const space = ' '.repeat(width - text.length);
  return right ? space + text : text + space;
}

export function clip(text: string, length: number): string {
  return text.length > length ? text.slice(0, length - 1) + '…' : text;
}
