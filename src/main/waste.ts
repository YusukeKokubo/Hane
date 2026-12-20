// 見ていないのに CPU を食っているページ（無駄遣い）を、一定の間隔で測って覚える。決まりは shared/waste.ts。
// 隠れた窓でもページを止めないので、覆われた窓のタブが回り続けても気づけるよう、どの窓の帯にも Dock にも出す。
// 常駐するタイマーはこれだけ。測る重さは shared/waste.ts の wasteIntervalMs のところ。
import { app } from 'electron';
import type { WasteView } from '../shared/protocol.ts';
import { CpuHistory, wastefulPages } from '../shared/waste.ts';
import { wasteTiming } from './instance.ts';
import type { HaneWindow } from './window.ts';

const history = new CpuHistory(wasteTiming.window);
let rates = new Map<number, number>();
let current: WasteView[] = [];

/** windows は前の窓が先。changed は一覧が変わったときだけ呼ぶ（変わらなければ画面を起こさない）。 */
export function watchWaste(windows: () => readonly HaneWindow[], changed: () => void): void {
  const sample = () => {
    const metrics = app.getAppMetrics();
    history.push({ at: Date.now(), seconds: new Map(metrics.map((m) => [m.pid, m.cpu.cumulativeCPUUsage ?? 0])) });
    rates = history.rates();
    const all = windows();
    const pages = all.flatMap((w, index) =>
      w.livePages().map((page) => ({ key: { w, page }, pids: page.pids, front: index === 0 && page.shown })),
    );
    const next = wastefulPages(pages, rates).map(({ key: { w, page }, percent }) => ({
      windowId: w.profile.id,
      id: page.id,
      title: page.title,
      where: `${page.shown ? '別のウインドウに表示中' : 'バックグラウンドのタブ'}${all.length > 1 ? `（${w.profile.name}）` : ''}`,
      percent: Math.round(percent),
    }));
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    current = next;
    app.dock?.setBadge(current.length > 0 ? String(current.length) : '');
    changed();
  };
  setInterval(sample, wasteTiming.interval).unref();
}

export function wasteViews(): WasteView[] {
  return current;
}

/** ならした CPU（%）。測り始めてすぐと、その間に生まれたプロセスは undefined。 */
export function cpuPercent(pid: number): number | undefined {
  return rates.get(pid);
}
