export interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  cat?: string;
  args?: any;
}

const kinds: Record<string, string> = {
  FunctionCall: 'スクリプト', EvaluateScript: 'スクリプト', 'v8.compile': 'スクリプト', 'v8.compileModule': 'スクリプト',
  'v8.evaluateModule': 'スクリプト', 'v8.run': 'スクリプト', TimerFire: 'スクリプト', FireAnimationFrame: 'スクリプト',
  EventDispatch: 'スクリプト', RunMicrotasks: 'スクリプト', FireIdleCallback: 'スクリプト', 'V8.Execute': 'スクリプト',
  BlinkScheduler_PerformMicrotaskCheckpoint: 'スクリプト', 'V8.HandleInterrupts': 'スクリプト',
  'CpuProfiler::StartProfiling': '記録そのもの',
  MinorGC: 'GC', MajorGC: 'GC', 'V8.GC_SCAVENGER': 'GC', 'V8.GC_MARK_COMPACTOR': 'GC', BlinkGC: 'GC', 'BlinkGC.AtomicPhase': 'GC',
  UpdateLayoutTree: 'スタイル', RecalculateStyles: 'スタイル', ParseAuthorStyleSheet: 'スタイル',
  Layout: 'レイアウト',
  Paint: '描画', PrePaint: '描画', Layerize: '描画', UpdateLayer: '描画', CompositeLayers: '描画', Commit: '描画', RasterTask: '描画',
  ParseHTML: 'HTML の読み取り',
};
function kindOf(name: string): string {
  if (name.startsWith('V8.GC') || name.startsWith('BlinkGC')) return 'GC';
  return kinds[name] ?? 'その他';
}

const scriptNames = new Set(['FunctionCall', 'EvaluateScript', 'v8.compile', 'v8.compileModule', 'v8.evaluateModule']);
const taskNames = new Set(['RunTask', 'ThreadControllerImpl::RunTask']);
const longTask = 50_000;

export interface TraceSummary {
  duration: number;
  busy: [string, number][];
  longTasks: { start: number; duration: number; top: string }[];
  longTaskCount: number;
  scripts: [string, number][];
  fcp?: number;
  lcp?: Lcp;
  cls?: number;
  /** 描画を止めた通信（CSS や head の同期スクリプト）。FCP より前に終わったもの。時刻は読み込みの始まりから。 */
  blocking?: { url: string; start: number; end: number }[];
  /** 押す・打つなどの操作（EventTiming の interactionId ごと）。長い順。 */
  interactions?: Interaction[];
  /** 入力の直後でないレイアウトのずれ。大きい順に 5 つ。 */
  shifts?: Shift[];
  /** 主フレームの文書（HTML）の取得。 */
  document?: DocumentRequest;
  /** 通信とスクリプトの時間をホストごとにまとめたもの。転送量の多い順。 */
  hosts?: HostUsage[];
}

export interface Shift {
  /** 読み込みの始まりから（読み込みがなければ記録の始まりから）。 */
  start: number;
  score: number;
  /** ずれた要素の backendNodeId。 */
  nodeIds: number[];
}

export interface DocumentRequest {
  url: string;
  status?: number;
  protocol?: string;
  redirects: number;
  /** リダイレクトにかかった時間（ms）。 */
  redirectTime: number;
  /** 転送した大きさと、伸ばした後の大きさ（バイト）。 */
  transferred?: number;
  size?: number;
  /** content-encoding。なければ圧縮なし。 */
  encoding?: string;
  /** 各段の時間（ms）。使わなかった段（接続の使い回しなど）はない。 */
  dns?: number;
  connect?: number;
  tls?: number;
  /** 頼みを送り終えてから、応答の頭が届き始めるまで。 */
  wait?: number;
}

export interface HostUsage {
  host: string;
  requests: number;
  /** 転送した大きさ（バイト）。 */
  bytes: number;
  /** そのホストのスクリプトがメインスレッドで働いた時間（ms）。 */
  script: number;
}

/** 操作から次の描画までの時間と、その内訳（ms）。INP はこのうち最も長いもの（操作が 50 回未満のとき）。 */
export interface Interaction {
  type: string;
  /** 事象を受けた要素の backendNodeId。0 は不明。 */
  nodeId: number;
  /** 記録の始まりから。 */
  start: number;
  duration: number;
  inputDelay: number;
  processing: number;
  presentation: number;
}

export interface Lcp {
  time: number;
  size?: number;
  /** 要素のタグと id・class（BUTTON id='go' class='big' など）。 */
  node?: string;
  /** 画像なら、その URL。 */
  url?: string;
  /** DevTools の LCP の内訳と同じ分け方（ms）。画像でなければ、読み込みの二つはない。 */
  phases?: { ttfb: number; loadDelay?: number; loadTime?: number; renderDelay: number };
}

export function summarizeTrace(events: TraceEvent[], pids?: Set<number>): TraceSummary {
  const started = events.find((e) => e.name === 'TracingStartedInBrowser');
  const pages = pids ?? new Set<number>((started?.args?.data?.frames ?? []).map((f: any) => f.processId).filter((p: unknown) => typeof p === 'number'));
  const mains = new Set(
    events.filter((e) => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain' && (pages.size === 0 || pages.has(e.pid))).map((e) => `${e.pid}:${e.tid}`),
  );
  const timed = events.filter((e) => e.ts > 0 && e.ph !== 'M');
  const first = Math.min(...timed.map((e) => e.ts));
  const last = Math.max(...timed.map((e) => e.ts + (e.dur ?? 0)));
  const ms = (us: number) => Math.round(us / 100) / 10;

  const busy = new Map<string, number>();
  const scripts = new Map<string, number>();
  interface Task {
    start: number;
    duration: number;
    script?: { label: string; dur: number };
    other?: { label: string; dur: number };
  }
  const tasks: Task[] = [];
  const threads = new Map<string, TraceEvent[]>();
  for (const e of events) {
    if (e.ph !== 'X' || e.dur === undefined || !mains.has(`${e.pid}:${e.tid}`)) continue;
    const key = `${e.pid}:${e.tid}`;
    const list = threads.get(key) ?? [];
    list.push(e);
    threads.set(key, list);
  }
  // 記録のための CPU プロファイラの立ち上げは、新しいプロセスで最初に走る JS の中に入る。
  // それをスクリプトの時間やタスクの長さに数えると、たまたま最初に走った preload が重く見えるので、外側の時間から引く。
  for (const list of threads.values()) {
    list.sort((a, b) => a.ts - b.ts || b.dur! - a.dur!);
    interface Frame {
      event: TraceEvent;
      self: number;
      /** 記録の手間を引いた長さ。 */
      net: number;
      /** いちばん外側のタスクなら、その中身の控え。 */
      task?: Task;
    }
    const stack: Frame[] = [];
    const finish = () => {
      const done = stack.pop()!;
      const kind = kindOf(done.event.name);
      busy.set(kind, (busy.get(kind) ?? 0) + done.self);
      const outer = stack.find((f) => f.task)?.task;
      if (scriptNames.has(done.event.name)) {
        if (!stack.some((f) => scriptNames.has(f.event.name))) {
          const url = done.event.args?.data?.url || '(URL なし)';
          scripts.set(url, (scripts.get(url) ?? 0) + done.net);
        }
        if (outer && done.net > (outer.script?.dur ?? 0)) outer.script = { label: scriptLabel(done.event), dur: done.net };
      } else if (outer && !taskNames.has(done.event.name) && kind !== '記録そのもの' && done.net > (outer.other?.dur ?? 0)) {
        outer.other = { label: done.event.name, dur: done.net };
      }
      if (done.task && done.net > longTask) {
        done.task.duration = done.net;
        tasks.push(done.task);
      }
    };
    for (const e of list) {
      while (stack.length > 0 && stack.at(-1)!.event.ts + stack.at(-1)!.event.dur! <= e.ts) finish();
      const parent = stack.at(-1);
      if (parent) parent.self -= Math.min(e.dur!, parent.self);
      if (kindOf(e.name) === '記録そのもの') for (const f of stack) f.net -= Math.min(e.dur!, f.net);
      const frame: Frame = { event: e, self: e.dur!, net: e.dur! };
      if (taskNames.has(e.name) && !stack.some((f) => f.task)) frame.task = { start: e.ts, duration: e.dur! };
      stack.push(frame);
    }
    while (stack.length > 0) finish();
  }

  const summary: TraceSummary = {
    duration: timed.length > 0 ? ms(last - first) : 0,
    busy: [...busy].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, ms(v)]),
    longTasks: tasks
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 10)
      .map((t) => ({ start: ms(t.start - first), duration: ms(t.duration), top: t.script?.label ?? t.other?.label ?? '（中身の内訳なし）' })),
    longTaskCount: tasks.length,
    scripts: [...scripts].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => [k, ms(v)]),
  };

  const interactions = interactionsOf(events, pages, first);
  if (interactions.length > 0) summary.interactions = interactions;

  const navigation = events.filter((e) => e.name === 'navigationStart' && e.args?.data?.isLoadingMainFrame && e.args?.data?.documentLoaderURL).at(-1);
  if (navigation) {
    const frame = navigation.args.frame;
    const after = (e: TraceEvent) => e.ts >= navigation.ts && (!frame || e.args?.frame === frame);
    const fcp = events.find((e) => e.name === 'firstContentfulPaint' && after(e));
    if (fcp) summary.fcp = ms(fcp.ts - navigation.ts);
    const lcp = events.filter((e) => e.name === 'largestContentfulPaint::Candidate' && after(e)).at(-1);
    if (lcp) summary.lcp = lcpOf(events, navigation, lcp, ms);
    const end = fcp?.ts ?? Infinity;
    const finished = new Map(events.filter((e) => e.name === 'ResourceFinish').map((e) => [e.args?.data?.requestId, e.ts]));
    summary.blocking = events
      .filter((e) => e.name === 'ResourceSendRequest' && e.ts >= navigation.ts && (!frame || e.args?.data?.frame === frame) && blockingKinds.has(e.args?.data?.renderBlocking))
      .flatMap((e) => {
        const done = finished.get(e.args.data.requestId);
        return done !== undefined && done <= end ? [{ url: String(e.args.data.url), start: ms(e.ts - navigation.ts), end: ms(done - navigation.ts) }] : [];
      })
      .sort((a, b) => b.end - a.end);
    const shifts = events.filter((e) => e.name === 'LayoutShift' && e.ts >= navigation.ts && !e.args?.data?.had_recent_input && (pages.size === 0 || pages.has(e.pid)));
    summary.cls = Math.round(shifts.reduce((sum, e) => sum + (e.args?.data?.weighted_score_delta ?? e.args?.data?.score ?? 0), 0) * 1000) / 1000;
    const doc = documentOf(events, navigation);
    if (doc) summary.document = doc;
  }
  const origin = navigation?.ts ?? first;
  const shifts = events
    .filter((e) => e.name === 'LayoutShift' && !e.args?.data?.had_recent_input && e.ts >= origin && (pages.size === 0 || pages.has(e.pid)))
    .map((e) => ({
      start: ms(e.ts - origin),
      score: Math.round((e.args.data.weighted_score_delta ?? e.args.data.score ?? 0) * 10000) / 10000,
      nodeIds: (e.args.data.impacted_nodes ?? []).map((n: any) => Number(n.node_id)).filter(Boolean),
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  if (shifts.length > 0) summary.shifts = shifts;
  const hosts = hostsOf(events, scripts);
  if (hosts.length > 0) summary.hosts = hosts;
  return summary;
}

function hostOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return /^(https?|wss?):$/.test(u.protocol) ? u.host : undefined;
  } catch {
    return undefined;
  }
}

/** 通信の数と転送量、スクリプトの時間（URL ごとの時間をまとめる）をホストごとに。 */
function hostsOf(events: TraceEvent[], scripts: ReadonlyMap<string, number>): HostUsage[] {
  const requests = new Map<string, string>();
  const bytes = new Map<string, number>();
  const finished = new Map<string, number>();
  for (const e of events) {
    const data = e.args?.data;
    if (!data?.requestId) continue;
    if (e.name === 'ResourceSendRequest' && data.url) requests.set(data.requestId, data.url);
    else if (e.name === 'ResourceReceivedData') bytes.set(data.requestId, (bytes.get(data.requestId) ?? 0) + (data.encodedDataLength ?? 0));
    else if (e.name === 'ResourceFinish' && data.encodedDataLength > 0) finished.set(data.requestId, data.encodedDataLength);
  }
  const hosts = new Map<string, HostUsage>();
  const usage = (host: string) => {
    const h = hosts.get(host) ?? { host, requests: 0, bytes: 0, script: 0 };
    hosts.set(host, h);
    return h;
  };
  for (const [id, url] of requests) {
    const host = hostOf(url);
    if (!host) continue;
    const h = usage(host);
    h.requests++;
    // ResourceFinish の転送量が応答の頭の分しかないことがある（HTTP/1.0 など）ので、受け取った分の合計と大きいほう。
    h.bytes += Math.max(finished.get(id) ?? 0, bytes.get(id) ?? 0);
  }
  for (const [url, time] of scripts) {
    const host = hostOf(url);
    if (host) usage(host).script += time;
  }
  return [...hosts.values()]
    .map((h) => ({ ...h, script: Math.round(h.script / 100) / 10 }))
    .sort((a, b) => b.bytes - a.bytes || b.script - a.script)
    .slice(0, 8);
}

/** 主フレームの文書の取得の内訳。requestId は navigationId と同じ。リダイレクトは同じ requestId の ResourceSendRequest が続く。 */
function documentOf(events: TraceEvent[], navigation: TraceEvent): DocumentRequest | undefined {
  const id = navigation.args?.data?.navigationId;
  if (!id) return undefined;
  const mine = events.filter((e) => e.args?.data?.requestId === id);
  const sends = mine.filter((e) => e.name === 'ResourceSendRequest');
  const response = mine.find((e) => e.name === 'ResourceReceiveResponse')?.args.data;
  const last = sends.at(-1);
  if (!last || !response) return undefined;
  const round = (n: number) => Math.round(n * 10) / 10;
  const span = (start: number, end: number) => (start >= 0 && end >= start ? round(end - start) : undefined);
  const t = response.timing ?? {};
  const header = (name: string) => (response.headers as { name: string; value: string }[] | undefined)?.find((h) => h.name.toLowerCase() === name)?.value;
  const finish = mine.find((e) => e.name === 'ResourceFinish')?.args.data;
  const received = mine.filter((e) => e.name === 'ResourceReceivedData').reduce((sum, e) => sum + (e.args.data.encodedDataLength ?? 0), 0);
  const doc: DocumentRequest = {
    url: String(last.args.data.url),
    status: response.statusCode,
    protocol: response.protocol,
    redirects: sends.length - 1,
    redirectTime: sends.length > 1 ? Math.round((last.ts - sends[0]!.ts) / 100) / 10 : 0,
    transferred: Math.max(finish?.encodedDataLength ?? 0, received) || undefined,
    size: finish?.decodedBodyLength,
    encoding: header('content-encoding'),
    dns: span(t.dnsStart, t.dnsEnd),
    connect: span(t.connectStart, t.sslStart >= 0 ? t.sslStart : t.connectEnd),
    tls: span(t.sslStart, t.sslEnd),
    wait: span(t.sendEnd, t.receiveHeadersStart ?? t.receiveHeadersEnd),
  };
  return doc;
}

// EventTiming の時刻は文書の時刻（ms）。始まりの印（ph: b）だけが中身を持つ。
// 一つの操作（pointerdown・pointerup・click など）は同じ interactionId を持ち、duration は 8ms 刻みに丸められている。
function interactionsOf(events: TraceEvent[], pages: Set<number>, first: number): Interaction[] {
  const groups = new Map<string, TraceEvent[]>();
  for (const e of events) {
    const data = e.args?.data;
    if (e.name !== 'EventTiming' || e.ph !== 'b' || !data?.interactionId || (pages.size > 0 && !pages.has(e.pid))) continue;
    const key = `${e.pid}:${data.frame}:${data.interactionId}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const round = (n: number) => Math.round(n * 10) / 10;
  return [...groups.values()]
    .map((list) => {
      const data = list.map((e) => e.args.data);
      const longest = data.reduce((a, b) => (b.duration > a.duration ? b : a));
      const begin = Math.min(...data.map((d) => d.timeStamp));
      const processingStart = Math.min(...data.map((d) => d.processingStart));
      const processingEnd = Math.max(...data.map((d) => d.processingEnd));
      const end = Math.max(...data.map((d) => d.timeStamp + d.duration));
      // 操作の名前は、押すなら click か pointerup、打つなら keydown を先に使う。
      const named = data.find((d) => ['click', 'keydown'].includes(d.type)) ?? data.find((d) => d.type === 'pointerup') ?? longest;
      return {
        type: String(named.type),
        nodeId: Number(data.find((d) => d.nodeId)?.nodeId ?? 0),
        start: Math.round((Math.min(...list.map((e) => e.ts)) - first) / 100) / 10,
        duration: round(longest.duration),
        inputDelay: round(Math.max(0, processingStart - begin)),
        processing: round(Math.max(0, processingEnd - processingStart)),
        presentation: round(Math.max(0, end - processingEnd)),
      };
    })
    .sort((a, b) => b.duration - a.duration);
}

const blockingKinds = new Set(['blocking', 'in_body_parser_blocking']);

function lcpOf(events: TraceEvent[], navigation: TraceEvent, candidate: TraceEvent, ms: (us: number) => number): Lcp {
  const data = candidate.args?.data ?? {};
  const lcp: Lcp = { time: ms(candidate.ts - navigation.ts), size: data.size };
  if (data.nodeName) lcp.node = data.nodeName;
  const image = events.find((e) => e.name === 'LargestImagePaint::Candidate' && e.ts === candidate.ts && e.args?.data?.DOMNodeId === data.nodeId);
  if (image?.args?.data?.imageUrl) lcp.url = image.args.data.imageUrl;
  // 文書の応答の頭が届き始めた時刻。requestTime は秒で、ts と同じ時計。
  const navigationId = navigation.args?.data?.navigationId;
  const response = events.find((e) => e.name === 'ResourceReceiveResponse' && navigationId && e.args?.data?.requestId === navigationId);
  const timing = response?.args?.data?.timing;
  if (!timing) return lcp;
  const ttfb = Math.max(0, timing.requestTime * 1_000_000 + (timing.receiveHeadersStart ?? timing.receiveHeadersEnd) * 1000 - navigation.ts);
  const round = (n: number) => Math.round(n * 10) / 10;
  // imageLoadStart・imageLoadEnd は読み込みの始まりからの ms。
  if (data.type === 'image' && typeof data.imageLoadStart === 'number' && typeof data.imageLoadEnd === 'number') {
    lcp.phases = {
      ttfb: ms(ttfb),
      loadDelay: round(Math.max(0, data.imageLoadStart - ttfb / 1000)),
      loadTime: round(data.imageLoadEnd - data.imageLoadStart),
      renderDelay: round(Math.max(0, lcp.time - data.imageLoadEnd)),
    };
  } else {
    lcp.phases = { ttfb: ms(ttfb), renderDelay: round(Math.max(0, lcp.time - ttfb / 1000)) };
  }
  return lcp;
}

function scriptLabel(e: TraceEvent): string {
  const data = e.args?.data ?? {};
  const where = data.url ? ` ${data.url}${data.lineNumber !== undefined ? `:${data.lineNumber}` : ''}` : '';
  return `${e.name}${data.functionName ? ` ${data.functionName}` : ''}${where}`;
}

/** nodes は backendNodeId から要素の書き表し（button#go など）。引けなかったものは無い。 */
export function traceText(s: TraceSummary, nodes: ReadonlyMap<number, string> = new Map()): string {
  const lines = [`記録した長さ ${s.duration}ms`];
  if (s.fcp !== undefined || s.lcp || s.cls !== undefined) {
    const parts = [
      s.fcp !== undefined && `FCP ${s.fcp}ms`,
      s.lcp && `LCP ${s.lcp.time}ms${s.lcp.size ? `（${s.lcp.size} 画素²）` : ''}`,
      s.cls !== undefined && `CLS ${s.cls}`,
    ].filter(Boolean);
    lines.push(`読み込み: ${parts.join('、')}（読み込みの始まりから）`);
  }
  if (s.lcp && (s.lcp.node || s.lcp.phases)) {
    const what = [s.lcp.node, s.lcp.url && clipUrl(s.lcp.url)].filter(Boolean).join(' ');
    const p = s.lcp.phases;
    const phases = p && [
      `最初の 1 バイトまで ${p.ttfb}ms`,
      p.loadDelay !== undefined && `画像を読み始めるまで ${p.loadDelay}ms`,
      p.loadTime !== undefined && `画像の読み込み ${p.loadTime}ms`,
      `描画まで ${p.renderDelay}ms`,
    ].filter(Boolean).join('、');
    lines.push(`LCP の要素: ${what || '（不明）'}${phases ? `\n  内訳: ${phases}` : ''}`);
  }
  if (s.document) {
    const d = s.document;
    const parts = [
      d.redirects > 0 && `リダイレクト ${d.redirects} 回 ${d.redirectTime}ms`,
      d.dns !== undefined && `DNS ${d.dns}ms`,
      d.connect !== undefined && `接続 ${d.connect}ms`,
      d.tls !== undefined && `TLS ${d.tls}ms`,
      d.wait !== undefined && `サーバーの応答待ち ${d.wait}ms`,
    ].filter(Boolean);
    const size = d.transferred !== undefined ? `、転送 ${bytesText(d.transferred)}${d.size ? `（伸ばして ${bytesText(d.size)}）` : ''}、${d.encoding ? `圧縮 ${d.encoding}` : '圧縮なし'}` : '';
    lines.push(`文書の取得: ${d.status ?? '?'} ${d.protocol ?? ''}${size}  ${clipUrl(d.url)}${parts.length > 0 ? `\n  内訳: ${parts.join('、')}` : ''}`);
  }
  if (s.shifts) {
    lines.push('レイアウトのずれ（大きい順。入力の直後のものは数えない）:');
    for (const shift of s.shifts) {
      const moved = shift.nodeIds.map((id) => nodes.get(id)).filter(Boolean);
      lines.push(`  +${shift.start}ms  ${shift.score}  ずれた要素: ${moved.length > 0 ? moved.join(', ') : '（引けなかった）'}`);
    }
  }
  if (s.blocking && s.blocking.length > 0) {
    lines.push(`FCP より前に描画を止めた通信: ${s.blocking.length} 個（遅く終わった順。読み込みの始まりからの時刻）`);
    for (const b of s.blocking.slice(0, 8)) lines.push(`  ${b.start}〜${b.end}ms  ${clipUrl(b.url)}`);
  }
  if (s.interactions) {
    const [worst] = s.interactions;
    lines.push(`操作: ${s.interactions.length} 回。INP ${worst!.duration}ms（操作から次の描画までの最長。${worst!.duration <= 200 ? '200ms 以下で良い' : worst!.duration <= 500 ? '200ms を超え、改善が要る' : '500ms を超え、悪い'}）`);
    for (const i of s.interactions.slice(0, 5)) {
      const node = nodes.get(i.nodeId);
      lines.push(`  +${i.start}ms  ${i.type}${node ? ` ${node}` : ''}  ${i.duration}ms（入力の待ち ${i.inputDelay}ms、処理 ${i.processing}ms、描画まで ${i.presentation}ms）`);
    }
  }
  const total = s.busy.reduce((sum, [, v]) => sum + v, 0);
  lines.push(`ページのメインスレッドが働いた時間: ${Math.round(total * 10) / 10}ms（その他は、タスクの枠や IPC の受け取りなど種類に分けていないもの）`);
  for (const [kind, time] of s.busy) lines.push(`  ${kind.padEnd(12)} ${time}ms`);
  if (s.longTaskCount === 0) lines.push('50ms を超えるタスク: なし');
  else {
    lines.push(`50ms を超えるタスク: ${s.longTaskCount} 個${s.longTaskCount > s.longTasks.length ? `（長い ${s.longTasks.length} 個）` : ''}`);
    for (const t of s.longTasks) lines.push(`  +${t.start}ms  ${t.duration}ms  いちばん長い中身: ${clipUrl(t.top)}`);
  }
  if (s.scripts.length > 0) {
    lines.push('スクリプトの時間（URL ごと）:');
    for (const [url, time] of s.scripts) lines.push(`  ${String(time).padStart(8)}ms  ${clipUrl(url)}`);
  }
  if (s.hosts) {
    const own = s.document && hostOf(s.document.url);
    lines.push('ホストごと（転送量の多い順。通信の数、転送量、スクリプトの時間）:');
    for (const h of s.hosts) lines.push(`  ${String(h.requests).padStart(4)} 件  ${bytesText(h.bytes).padStart(9)}  ${String(h.script).padStart(7)}ms  ${h.host}${h.host === own ? '（このページ）' : ''}`);
  }
  return lines.join('\n');
}

export interface HeapSummary {
  nodes: number;
  total: number;
  top: [string, number, number][];
  detached: number;
}

/** スナップショットの nodes を一つずつ読む。group は、作った関数の名前（オブジェクト）か型でまとめた名前。 */
function eachHeapNode(snapshot: any, visit: (group: string, size: number, detached: boolean) => void): number {
  const meta = snapshot.snapshot.meta;
  const fields: string[] = meta.node_fields;
  const types: string[] = meta.node_types[0];
  const nodes: number[] = snapshot.nodes;
  const strings: string[] = snapshot.strings;
  const width = fields.length;
  const typeAt = fields.indexOf('type');
  const nameAt = fields.indexOf('name');
  const sizeAt = fields.indexOf('self_size');
  for (let i = 0; i < nodes.length; i += width) {
    const type = types[nodes[i + typeAt]!]!;
    const name = strings[nodes[i + nameAt]!] ?? '';
    const detached = name.startsWith('Detached ');
    const group = type === 'object' || type === 'native' ? (detached ? 'Detached' : name.slice(0, 80)) || `(${type})` : `(${type})`;
    visit(group, nodes[i + sizeAt]!, detached);
  }
  return nodes.length / width;
}

export function summarizeHeap(snapshot: any, limit = 15): HeapSummary {
  const { nodes, total, detached, groups } = groupTotals(snapshot);
  return {
    nodes,
    total,
    top: [...groups].sort((a, b) => b[1][1] - a[1][1]).slice(0, limit).map(([k, [n, size]]) => [k, n, size]),
    detached,
  };
}

/** 一つのまとまりの、前と後の数と大きさ。 */
export interface HeapGroupChange {
  name: string;
  count: number;
  size: number;
  countBefore: number;
  sizeBefore: number;
}

export interface HeapComparison {
  before: { nodes: number; total: number; detached: number };
  after: { nodes: number; total: number; detached: number };
  /** 大きさが増えた順。 */
  grown: HeapGroupChange[];
}

function groupTotals(snapshot: any): { nodes: number; total: number; detached: number; groups: Map<string, [number, number]> } {
  const groups = new Map<string, [number, number]>();
  let total = 0;
  let detached = 0;
  const nodes = eachHeapNode(snapshot, (key, size, isDetached) => {
    total += size;
    if (isDetached) detached++;
    const group = groups.get(key) ?? [0, 0];
    group[0]++;
    group[1] += size;
    groups.set(key, group);
  });
  return { nodes, total, detached, groups };
}

/**
 * 二つのスナップショットを、要約と同じまとまりごとの数と大きさで比べる。オブジェクトの id では突き合わせないので、
 * 読み直してプロセスが替わった後に撮ったものとも比べられる。
 */
export function compareHeaps(before: any, after: any, limit = 15): HeapComparison {
  const b = groupTotals(before);
  const a = groupTotals(after);
  const grown: HeapGroupChange[] = [];
  for (const [name, [count, size]] of a.groups) {
    const [countBefore, sizeBefore] = b.groups.get(name) ?? [0, 0];
    if (size > sizeBefore || count > countBefore) grown.push({ name, count, size, countBefore, sizeBefore });
  }
  grown.sort((x, y) => y.size - y.sizeBefore - (x.size - x.sizeBefore) || y.count - y.countBefore - (x.count - x.countBefore));
  return {
    before: { nodes: b.nodes, total: b.total, detached: b.detached },
    after: { nodes: a.nodes, total: a.total, detached: a.detached },
    grown: grown.slice(0, limit),
  };
}

function signed(bytes: number): string {
  return `${bytes < 0 ? '-' : '+'}${mb(Math.abs(bytes))}`;
}

export function heapComparisonText(c: HeapComparison): string {
  const lines = [
    `オブジェクト ${c.before.nodes} → ${c.after.nodes} 個（${c.after.nodes - c.before.nodes >= 0 ? '+' : ''}${c.after.nodes - c.before.nodes}）、` +
      `自分の大きさの合計 ${mb(c.before.total)} → ${mb(c.after.total)}（${signed(c.after.total - c.before.total)}）`,
  ];
  if (c.after.detached !== c.before.detached || c.after.detached > 0) {
    lines.push(`文書から外れた DOM（Detached）: ${c.before.detached} → ${c.after.detached} 個。外したのに JS が持ち続けている要素`);
  }
  if (c.grown.length === 0) lines.push('増えたまとまりはない');
  else {
    lines.push('増えた順（自分の大きさの差、数の前 → 後）:');
    for (const g of c.grown) lines.push(`  ${signed(g.size - g.sizeBefore).padStart(10)}  ${String(g.countBefore).padStart(7)} → ${g.count} 個  ${g.name}`);
  }
  return lines.join('\n');
}

export function heapText(s: HeapSummary): string {
  const lines = [`オブジェクト ${s.nodes} 個、自分の大きさの合計 ${mb(s.total)}`];
  if (s.detached > 0) lines.push(`文書から外れた DOM（Detached）: ${s.detached} 個。外したのに JS が持ち続けている要素`);
  lines.push('大きい順（自分の大きさ。中から指す先の分は含まない）:');
  for (const [name, count, size] of s.top) lines.push(`  ${mb(size).padStart(9)}  ${String(count).padStart(8)} 個  ${name}`);
  return lines.join('\n');
}

function clipUrl(text: string): string {
  return text.length > 160 ? `${text.slice(0, 120)}…${text.slice(-30)}` : text;
}

function bytesText(bytes: number): string {
  return bytes < 1024 ? `${bytes}B` : mb(bytes);
}

function mb(bytes: number): string {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

// MARK: CPU プロファイル

/** Profiler.stop の profile（.cpuprofile の中身）。 */
export interface CpuProfile {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number }; children?: number[] }[];
  startTime: number;
  endTime: number;
  samples?: number[];
  timeDeltas?: number[];
}

export interface ProfileSummary {
  duration: number;
  /** (idle)・(program)・(garbage collector) を除いて JS を走らせていた時間。 */
  busy: number;
  gc: number;
  /** 関数ごとの自分の時間（呼んだ先の時間を含まない）。場所は 1 から数える。 */
  functions: { name: string; where: string; self: number; total: number }[];
  urls: [string, number][];
}

const profilerSpecial = new Set(['(idle)', '(program)', '(garbage collector)', '(root)']);

export function summarizeProfile(profile: CpuProfile): ProfileSummary {
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  const selfOf = new Map<number, number>();
  // 標本 i の時間は、次の標本までの間。最後の標本は記録の終わりまで。
  for (let i = 0; i < samples.length; i++) {
    const dur = i + 1 < deltas.length ? deltas[i + 1]! : 0;
    selfOf.set(samples[i]!, (selfOf.get(samples[i]!) ?? 0) + Math.max(0, dur));
  }
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parentOf = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parentOf.set(c, n.id);
  const keyOf = (id: number) => {
    const f = byId.get(id)!.callFrame;
    return `${f.functionName}\u0000${f.url}\u0000${f.lineNumber}\u0000${f.columnNumber}`;
  };
  const functions = new Map<string, { name: string; where: string; self: number; total: number }>();
  const urls = new Map<string, number>();
  let busy = 0;
  let gc = 0;
  for (const [id, self] of selfOf) {
    const f = byId.get(id)?.callFrame;
    if (!f || self === 0) continue;
    if (f.functionName === '(garbage collector)') gc += self;
    if (profilerSpecial.has(f.functionName)) continue;
    busy += self;
    const key = keyOf(id);
    const entry = functions.get(key) ?? { name: f.functionName || '(無名)', where: f.url ? `${f.url}:${f.lineNumber + 1}:${f.columnNumber + 1}` : '(URL なし)', self: 0, total: 0 };
    entry.self += self;
    functions.set(key, entry);
    urls.set(f.url || '(URL なし)', (urls.get(f.url || '(URL なし)') ?? 0) + self);
    // 呼んだ側にも、その時間を数える（再帰で同じ関数を二度数えない）。
    const seen = new Set<string>();
    for (let at: number | undefined = id; at !== undefined; at = parentOf.get(at)) {
      const frame = byId.get(at)!.callFrame;
      if (profilerSpecial.has(frame.functionName)) continue;
      const k = keyOf(at);
      if (seen.has(k)) continue;
      seen.add(k);
      const e = functions.get(k) ?? { name: frame.functionName || '(無名)', where: frame.url ? `${frame.url}:${frame.lineNumber + 1}:${frame.columnNumber + 1}` : '(URL なし)', self: 0, total: 0 };
      e.total += self;
      functions.set(k, e);
    }
  }
  const ms = (us: number) => Math.round(us / 100) / 10;
  return {
    duration: ms(profile.endTime - profile.startTime),
    busy: ms(busy),
    gc: ms(gc),
    functions: [...functions.values()]
      .filter((f) => f.self > 0)
      .sort((a, b) => b.self - a.self)
      .slice(0, 15)
      .map((f) => ({ ...f, self: ms(f.self), total: ms(f.total) })),
    urls: [...urls].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([u, t]) => [u, ms(t)]),
  };
}

export function profileText(s: ProfileSummary): string {
  const lines = [`記録した長さ ${s.duration}ms、JS を走らせていた時間 ${s.busy}ms、GC ${s.gc}ms（主フレームのプロセスの分だけ）`];
  if (s.functions.length === 0) lines.push('JS はほとんど走らなかった');
  else {
    lines.push('自分の時間が長い関数（自分 / 呼んだ先も含む。場所は logpoint に渡せる）:');
    for (const f of s.functions) lines.push(`  ${String(f.self).padStart(8)}ms / ${String(f.total).padStart(8)}ms  ${f.name}  ${clipUrl(f.where)}`);
    lines.push('スクリプトの時間（URL ごと。自分の時間の合計）:');
    for (const [url, time] of s.urls) lines.push(`  ${String(time).padStart(8)}ms  ${clipUrl(url)}`);
  }
  return lines.join('\n');
}

// MARK: カバレッジ

export interface ScriptCoverage {
  url: string;
  functions: { ranges: { startOffset: number; endOffset: number; count: number }[] }[];
}

/** 使った文字数と全体の文字数。範囲は入れ子で、内側の数え方が外側に勝つ。 */
export function scriptUsage(script: ScriptCoverage): { used: number; total: number } {
  const ranges = script.functions.flatMap((f) => f.ranges);
  const total = Math.max(0, ...ranges.map((r) => r.endOffset));
  const marks = new Uint8Array(total);
  // 外側（始まりが早く、終わりが遅い）から塗れば、内側が上に塗られる。
  for (const r of ranges.slice().sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)) marks.fill(r.count > 0 ? 1 : 0, r.startOffset, r.endOffset);
  let used = 0;
  for (const m of marks) used += m;
  return { used, total };
}

export interface CoverageRow {
  kind: 'JS' | 'CSS';
  url: string;
  used: number;
  total: number;
}

/** CSS のルールの使われ方を、stylesheet ごとの使った文字数にまとめる。lengths は styleSheetId から長さと URL。 */
export function cssUsage(rules: { styleSheetId: string; startOffset: number; endOffset: number; used: boolean }[], sheets: ReadonlyMap<string, { url: string; length: number }>): CoverageRow[] {
  const used = new Map<string, number>();
  for (const r of rules) if (r.used) used.set(r.styleSheetId, (used.get(r.styleSheetId) ?? 0) + (r.endOffset - r.startOffset));
  return [...sheets].map(([id, s]) => ({ kind: 'CSS' as const, url: s.url, used: Math.min(used.get(id) ?? 0, s.length), total: s.length }));
}

/** 同じ URL（ページの中の script 要素や style 要素は、ページの URL）をまとめ、使っていない量が多い順に並べる。 */
export function coverageText(rows: CoverageRow[], limit = 15): string {
  const merged = new Map<string, CoverageRow>();
  for (const r of rows) {
    if (r.total === 0) continue;
    const key = `${r.kind} ${r.url}`;
    const m = merged.get(key) ?? { ...r, used: 0, total: 0 };
    m.used += r.used;
    m.total += r.total;
    merged.set(key, m);
  }
  const list = [...merged.values()].sort((a, b) => b.total - b.used - (a.total - a.used));
  const sum = (kind: string) => list.filter((r) => r.kind === kind).reduce((s, r) => ({ used: s.used + r.used, total: s.total + r.total }), { used: 0, total: 0 });
  const percent = (r: { used: number; total: number }) => (r.total === 0 ? 0 : Math.round(((r.total - r.used) / r.total) * 100));
  const lines = ['JS', 'CSS'].map((kind) => {
    const s = sum(kind);
    return `${kind}: 全 ${mb(s.total)} のうち使っていない ${mb(s.total - s.used)}（${percent(s)}%）`;
  });
  if (list.length === 0) return `${lines.join('\n')}\n（記録の間に読み込まれた JS も CSS もない）`;
  lines.push('使っていない量が多い順（文字数。圧縮前の大きさ）:');
  for (const r of list.slice(0, limit)) lines.push(`  ${r.kind.padEnd(3)} ${mb(r.total - r.used).padStart(8)} / ${mb(r.total).padStart(8)}（${String(percent(r)).padStart(3)}%）  ${clipUrl(r.url || '(URL なし)')}`);
  if (list.length > limit) lines.push(`  … ほか ${list.length - limit} 個（--limit で増やせる）`);
  return lines.join('\n');
}
