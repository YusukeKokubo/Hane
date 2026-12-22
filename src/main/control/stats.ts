// stats: プロセスごとの重さと、どのプロセスがどのページ（別のサイトの iframe も）を描いているか。
// JS ヒープと DOM の数は、命令の間だけ CDP を付けて読む。
import { app, webContents, type WebContents } from 'electron';
import type { HaneWindow } from '../window.ts';
import { withCdp } from './cdp.ts';
import { liveFrames } from '../frames.ts';
import { popupOf } from '../popups.ts';
import { cpuPercent, wasteViews } from '../waste.ts';

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;

interface PageStats {
  heapUsed: number;
  heapTotal: number;
  nodes: number;
  listeners: number;
}

async function pageStats(wc: WebContents): Promise<PageStats | undefined> {
  // JS が回りっぱなしのページは答えないので、待たずに先へ進む。重いタブを探すときにこそ止まってはいけない。
  const timeout = new Promise<undefined>((resolve) => setTimeout(resolve, 1000));
  return Promise.race([measure(wc), timeout]);
}

async function measure(wc: WebContents): Promise<PageStats | undefined> {
  try {
    return await withCdp(wc, async (cdp) => {
      await cdp.send('Performance.enable');
      const { metrics } = (await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] };
      const value = (name: string) => metrics.find((m) => m.name === name)?.value ?? 0;
      return { heapUsed: value('JSHeapUsedSize'), heapTotal: value('JSHeapTotalSize'), nodes: value('Nodes'), listeners: value('JSEventListeners') };
    });
  } catch {
    return undefined;
  }
}

/** タブなら tabs の番号つきで（今の組のタブだけ番号が付く）。 */
function label(w: HaneWindow, wc: WebContents): string {
  if (wc === w.ui.webContents) return '窓まわりの画面';
  if (wc.getURL() === w.ui.webContents.getURL()) return '窓まわりの画面（ほかの窓）';
  const popup = popupOf(wc);
  if (popup) return `${popup.name}. ${wc.getTitle() || wc.getURL()}  ${wc.getURL()}（小窓）`;
  const tabs = w.store.visibleTabs();
  const index = tabs.findIndex((t) => w.pageOf(t.id)?.webContents === wc);
  const mark = w.selectedPage()?.webContents === wc ? '*' : ' ';
  const head = index >= 0 ? `${mark}${index + 1}. ` : '';
  return `${head}${wc.getTitle() || wc.getURL()}  ${wc.getURL()}`;
}

export async function statsText(w: HaneWindow): Promise<string> {
  const metrics = app.getAppMetrics();
  const owners = new Map<number, string[]>();
  const add = (pid: number, line: string) => owners.set(pid, [...(owners.get(pid) ?? []), line]);
  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed() || wc.getType() === 'remote') continue;
    const stats = await pageStats(wc);
    const detail = stats ? `  JS ヒープ ${mb(stats.heapUsed)}/${mb(stats.heapTotal)}  DOM ${stats.nodes}  listener ${stats.listeners}` : '';
    add(wc.getOSProcessId(), `${label(w, wc)}${detail}`);
    // 別のサイトの iframe は別のプロセスで描かれる。
    for (const frame of liveFrames(wc)) {
      if (frame.osProcessId !== wc.getOSProcessId()) add(frame.osProcessId, `iframe ${frame.url}（${label(w, wc).replace(/ {2}.*/, '')} の中）`);
    }
  }
  const total = metrics.reduce((sum, m) => sum + m.memory.workingSetSize * 1024, 0);
  const lines = [`プロセス（working set。共有分も入る。合計 ${mb(total)}。CPU は 30 秒ならし）`];
  for (const m of [...metrics].sort((a, b) => b.memory.workingSetSize - a.memory.workingSetSize)) {
    const name = m.type === 'Utility' && m.serviceName ? `Utility(${m.serviceName})` : m.type;
    lines.push(`  ${name.padEnd(12)} pid ${String(m.pid).padEnd(6)} ${mb(m.memory.workingSetSize * 1024).padStart(9)}  CPU ${cpuPercent(m.pid)?.toFixed(1) ?? '-'}%`);
    for (const owner of owners.get(m.pid) ?? []) lines.push(`      ${owner}`);
  }
  const waste = wasteViews();
  lines.push(
    waste.length > 0 ? '見ていないのに CPU を食っているページ（帯と Dock に出している）' : '見ていないのに CPU を食っているページはない',
    ...waste.map((v) => `  ${v.percent}%  ${v.title}  ${v.where}`),
  );
  return lines.join('\n');
}
