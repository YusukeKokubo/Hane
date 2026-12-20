// trace と heap: パフォーマンスのトレースと、JS ヒープのスナップショットを取る。
// どちらも頼まれた間だけ CDP を付け、書き出したファイルは DevTools の Performance・Memory でそのまま開ける。
import type { WebContents } from 'electron';
import fs from 'node:fs';
import { ControlError } from './args.ts';
import { Cdp } from './cdp.ts';
import { heapText, summarizeHeap, summarizeTrace, traceText, type TraceEvent } from './perfSummary.ts';

const holder = 'trace';

// DevTools の Performance の記録とほぼ同じ。画面の絵（screenshot）は大きいので入れない。
const categories = [
  '-*', 'devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame',
  'toplevel', 'blink.console', 'blink.user_timing', 'latencyInfo', 'loading', 'v8.execute', 'v8',
  'disabled-by-default-devtools.timeline.stack', 'disabled-by-default-v8.cpu_profiler',
].join(',');

interface Tracing {
  cdp: Cdp;
  events: TraceEvent[];
  off: () => void;
  started: number;
}

const tracings = new WeakMap<WebContents, Tracing>();

export function isTracing(wc: WebContents): boolean {
  return tracings.has(wc);
}

export async function startTrace(wc: WebContents): Promise<void> {
  if (tracings.has(wc)) throw new ControlError('もう記録している。trace stop で止めること。');
  const cdp = await Cdp.open(wc, holder);
  const events: TraceEvent[] = [];
  const off = cdp.on('Tracing.dataCollected', ({ value }) => {
    for (const e of value) events.push(e);
  });
  try {
    await cdp.send('Tracing.start', { categories, transferMode: 'ReportEvents' });
  } catch (error) {
    off();
    cdp.release(holder);
    throw error;
  }
  tracings.set(wc, { cdp, events, off, started: Date.now() });
}

/** 止めて、要約を返す。file を指せば、DevTools で開ける形で書き出す。 */
export async function stopTrace(wc: WebContents, file: string | undefined): Promise<string> {
  const tracing = tracings.get(wc);
  if (!tracing) throw new ControlError('記録していない。trace start か trace --reload で始めること。');
  tracings.delete(wc);
  const { cdp, events, off } = tracing;
  try {
    const complete = new Promise<void>((resolve) => {
      const done = cdp.on('Tracing.tracingComplete', () => {
        done();
        resolve();
      });
    });
    await cdp.send('Tracing.end');
    await complete;
  } finally {
    off();
    cdp.release(holder);
  }
  const pids = pagePids(wc);
  const lines = [traceText(summarizeTrace(events, pids.size > 0 ? pids : undefined))];
  if (file) {
    fs.writeFileSync(file, JSON.stringify({ traceEvents: events }));
    lines.push(`${file} に書き出した（${(fs.statSync(file).size / 1024 / 1024).toFixed(1)}MB。DevTools の Performance に読み込める）`);
  }
  return lines.join('\n');
}

/** ページと、その iframe を描くプロセス。トレースにはほかのタブや窓まわりの画面のプロセスも入るので、これで絞る。 */
function pagePids(wc: WebContents): Set<number> {
  const pids = new Set<number>([wc.getOSProcessId()]);
  for (const frame of wc.mainFrame.framesInSubtree) if (frame.osProcessId) pids.add(frame.osProcessId);
  return pids;
}

/** 主フレームのプロセスの JS ヒープを書き出し、要約を返す。大きすぎるものは要約を省く（本体のメモリを食うので）。 */
export async function heapSnapshot(wc: WebContents, file: string): Promise<string> {
  const cdp = await Cdp.open(wc, 'heap');
  const fd = fs.openSync(file, 'w');
  const off = cdp.on('HeapProfiler.addHeapSnapshotChunk', ({ chunk }, session) => {
    if (!session) fs.writeSync(fd, chunk);
  });
  try {
    await cdp.send('HeapProfiler.enable');
    await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  } finally {
    off();
    fs.closeSync(fd);
    await cdp.send('HeapProfiler.disable').catch(() => {});
    cdp.release('heap');
  }
  const size = fs.statSync(file).size;
  const head = `${file} に書き出した（${(size / 1024 / 1024).toFixed(1)}MB。DevTools の Memory に読み込める。主フレームのプロセスの分だけで、別のサイトの iframe は入らない）`;
  if (size > summaryLimit) return `${head}\n大きいので要約は省いた（${summaryLimit / 1024 / 1024}MB まで）`;
  return `${head}\n${heapText(summarizeHeap(JSON.parse(fs.readFileSync(file, 'utf8'))))}`;
}

const summaryLimit = 150 * 1024 * 1024;
