import type { WebContents } from 'electron';
import fs from 'node:fs';
import { ControlError } from './args.ts';
import { Cdp } from './cdp.ts';
import { compareHeaps, heapComparisonText, heapText, summarizeHeap, summarizeTrace, traceText, type TraceEvent } from './perfSummary.ts';

const holder = 'trace';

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
  } catch (error) {
    off();
    cdp.release(holder);
    throw error;
  }
  off();
  const pids = pagePids(wc);
  const summary = summarizeTrace(events, pids.size > 0 ? pids : undefined);
  let nodes: Map<number, string>;
  try {
    nodes = await describeNodes(cdp, [...(summary.interactions ?? []).slice(0, 5).map((i) => i.nodeId), ...(summary.shifts ?? []).flatMap((s) => s.nodeIds)]);
  } finally {
    cdp.release(holder);
  }
  const lines = [traceText(summary, nodes)];
  if (file) {
    fs.writeFileSync(file, JSON.stringify({ traceEvents: events }));
    lines.push(`${file} に書き出した（${(fs.statSync(file).size / 1024 / 1024).toFixed(1)}MB。DevTools の Performance に読み込める）`);
  }
  return lines.join('\n');
}

/** 主フレームのプロセスの要素だけ引ける（別のサイトの iframe の要素や、もう外れた要素は引けない）。 */
async function describeNodes(cdp: Cdp, ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  for (const id of new Set(ids)) {
    if (!id) continue;
    try {
      const { node } = await cdp.send('DOM.describeNode', { backendNodeId: id });
      const attributes = new Map<string, string>();
      for (let i = 0; i + 1 < (node.attributes ?? []).length; i += 2) attributes.set(node.attributes[i], node.attributes[i + 1]);
      const cls = attributes.get('class')?.trim().split(/\s+/)[0];
      out.set(id, `${node.localName || node.nodeName}${attributes.get('id') ? `#${attributes.get('id')}` : ''}${cls ? `.${cls}` : ''}`);
    } catch {}
  }
  return out;
}

function pagePids(wc: WebContents): Set<number> {
  const pids = new Set<number>([wc.getOSProcessId()]);
  for (const frame of wc.mainFrame.framesInSubtree) if (frame.osProcessId) pids.add(frame.osProcessId);
  return pids;
}

/** compare は前に同じページで書き出したスナップショット。あれば要約の代わりに、間に増えたものを出す。 */
export async function heapSnapshot(wc: WebContents, file: string, compare?: string): Promise<string> {
  if (compare !== undefined) readableSnapshot(compare);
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
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (compare === undefined) return `${head}\n${heapText(summarizeHeap(after))}`;
  return `${head}\n${compare} と比べた\n${heapComparisonText(compareHeaps(JSON.parse(fs.readFileSync(compare, 'utf8')), after))}`;
}

function readableSnapshot(file: string): void {
  if (!fs.existsSync(file)) throw new ControlError(`比べるスナップショットがない: ${file}`);
  if (fs.statSync(file).size > summaryLimit) throw new ControlError(`比べるスナップショットが大きすぎる（${summaryLimit / 1024 / 1024}MB まで）: ${file}`);
}

const summaryLimit = 150 * 1024 * 1024;
