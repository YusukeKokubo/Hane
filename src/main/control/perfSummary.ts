// trace と heap の要約。Electron に依らない純粋な部分。
// 書き出したファイルは DevTools でそのまま開けるので、ここでは読み手（LLM）が次の手を決めるのに要るものだけを数える。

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

/** 自分の時間（中で呼んだものを除いた時間）を、この種類に分けて足す。名前に無いものは「その他」。 */
const kinds: Record<string, string> = {
  FunctionCall: 'スクリプト', EvaluateScript: 'スクリプト', 'v8.compile': 'スクリプト', 'v8.compileModule': 'スクリプト',
  'v8.evaluateModule': 'スクリプト', 'v8.run': 'スクリプト', TimerFire: 'スクリプト', FireAnimationFrame: 'スクリプト',
  EventDispatch: 'スクリプト', RunMicrotasks: 'スクリプト', FireIdleCallback: 'スクリプト', 'V8.Execute': 'スクリプト',
  BlinkScheduler_PerformMicrotaskCheckpoint: 'スクリプト', 'V8.HandleInterrupts': 'スクリプト',
  // 記録のために CPU プロファイラを立ち上げる時間。ページの重さではない。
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
  /** 記録した長さ（ms）。 */
  duration: number;
  /** ページの描画プロセスのメインスレッドの、種類ごとの自分の時間（ms。多い順）。 */
  busy: [string, number][];
  /** 50ms を超えたタスク（長い順に最大 10 個）。 */
  longTasks: { start: number; duration: number; top: string }[];
  longTaskCount: number;
  /** スクリプトの URL ごとの時間（外側の呼び出しだけを足す。ms。多い順）。 */
  scripts: [string, number][];
  fcp?: number;
  lcp?: { time: number; size?: number };
  cls?: number;
}

/**
 * 要約を組む。pids はページ（と iframe）を描くプロセス。省くと TracingStartedInBrowser に出るフレームのプロセスを使う。
 * トレースはブラウザ全体のものなので、ほかのタブや窓まわりの画面のプロセスを数えないよう絞る。
 */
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
  // 長いタスクの中身は、スクリプトがあればいちばん長いスクリプトを、なければいちばん長い出来事を見せる。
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

  // 読み込みの指標は、記録の中で主フレームが移ったとき（--reload）だけ数える。
  const navigation = events.filter((e) => e.name === 'navigationStart' && e.args?.data?.isLoadingMainFrame && e.args?.data?.documentLoaderURL).at(-1);
  if (navigation) {
    const frame = navigation.args.frame;
    const after = (e: TraceEvent) => e.ts >= navigation.ts && (!frame || e.args?.frame === frame);
    const fcp = events.find((e) => e.name === 'firstContentfulPaint' && after(e));
    if (fcp) summary.fcp = ms(fcp.ts - navigation.ts);
    const lcp = events.filter((e) => e.name === 'largestContentfulPaint::Candidate' && after(e)).at(-1);
    if (lcp) summary.lcp = { time: ms(lcp.ts - navigation.ts), size: lcp.args?.data?.size };
    const shifts = events.filter((e) => e.name === 'LayoutShift' && e.ts >= navigation.ts && !e.args?.data?.had_recent_input && (pages.size === 0 || pages.has(e.pid)));
    summary.cls = Math.round(shifts.reduce((sum, e) => sum + (e.args?.data?.weighted_score_delta ?? e.args?.data?.score ?? 0), 0) * 1000) / 1000;
  }
  return summary;
}

function scriptLabel(e: TraceEvent): string {
  const data = e.args?.data ?? {};
  const where = data.url ? ` ${data.url}${data.lineNumber !== undefined ? `:${data.lineNumber}` : ''}` : '';
  return `${e.name}${data.functionName ? ` ${data.functionName}` : ''}${where}`;
}

export function traceText(s: TraceSummary): string {
  const lines = [`記録した長さ ${s.duration}ms`];
  if (s.fcp !== undefined || s.lcp || s.cls !== undefined) {
    const parts = [
      s.fcp !== undefined && `FCP ${s.fcp}ms`,
      s.lcp && `LCP ${s.lcp.time}ms${s.lcp.size ? `（${s.lcp.size} 画素²）` : ''}`,
      s.cls !== undefined && `CLS ${s.cls}`,
    ].filter(Boolean);
    lines.push(`読み込み: ${parts.join('、')}（読み込みの始まりから）`);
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
  return lines.join('\n');
}

/** heap snapshot（.heapsnapshot の JSON）を、型ごとの自分の大きさで数える。保持する大きさ（retained）は数えない。 */
export interface HeapSummary {
  nodes: number;
  total: number;
  /** [名前, 個数, 自分の大きさの合計]。大きい順。 */
  top: [string, number, number][];
  detached: number;
}

export function summarizeHeap(snapshot: any, limit = 15): HeapSummary {
  const meta = snapshot.snapshot.meta;
  const fields: string[] = meta.node_fields;
  const types: string[] = meta.node_types[0];
  const nodes: number[] = snapshot.nodes;
  const strings: string[] = snapshot.strings;
  const width = fields.length;
  const typeAt = fields.indexOf('type');
  const nameAt = fields.indexOf('name');
  const sizeAt = fields.indexOf('self_size');
  const groups = new Map<string, [number, number]>();
  let total = 0;
  let detached = 0;
  for (let i = 0; i < nodes.length; i += width) {
    const type = types[nodes[i + typeAt]!]!;
    const name = strings[nodes[i + nameAt]!] ?? '';
    const size = nodes[i + sizeAt]!;
    total += size;
    if (name.startsWith('Detached ')) detached++;
    // DevTools の「Summary」と同じく、オブジェクトは作った関数の名前で、それ以外は型でまとめる。
    const key = type === 'object' || type === 'native' ? (name.startsWith('Detached ') ? 'Detached' : name.slice(0, 80)) || `(${type})` : `(${type})`;
    const group = groups.get(key) ?? [0, 0];
    group[0]++;
    group[1] += size;
    groups.set(key, group);
  }
  return {
    nodes: nodes.length / width,
    total,
    top: [...groups].sort((a, b) => b[1][1] - a[1][1]).slice(0, limit).map(([k, [count, size]]) => [k, count, size]),
    detached,
  };
}

export function heapText(s: HeapSummary): string {
  const lines = [`オブジェクト ${s.nodes} 個、自分の大きさの合計 ${mb(s.total)}`];
  if (s.detached > 0) lines.push(`文書から外れた DOM（Detached）: ${s.detached} 個。外したのに JS が持ち続けている要素`);
  lines.push('大きい順（自分の大きさ。中から指す先の分は含まない）:');
  for (const [name, count, size] of s.top) lines.push(`  ${mb(size).padStart(9)}  ${String(count).padStart(8)} 個  ${name}`);
  return lines.join('\n');
}

/** 読み込みをまとめる URL は数千字になるので、頭と終わり（行番号）を残して縮める。 */
function clipUrl(text: string): string {
  return text.length > 160 ? `${text.slice(0, 120)}…${text.slice(-30)}` : text;
}

function mb(bytes: number): string {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}
