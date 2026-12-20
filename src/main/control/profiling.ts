// profiler（JS の CPU プロファイル）と coverage（使っていない JS と CSS）。どちらも主フレームのプロセスの分だけ。
// 記録している間だけ CDP を付けておく。
import type { WebContents } from 'electron';
import fs from 'node:fs';
import { ControlError } from './args.ts';
import { Cdp } from './cdp.ts';
import { coverageText, cssUsage, profileText, scriptUsage, summarizeProfile, type CoverageRow, type ScriptCoverage } from './perfSummary.ts';

const profiling = new WeakMap<WebContents, Cdp>();

export async function startProfiler(wc: WebContents): Promise<void> {
  if (profiling.has(wc)) throw new ControlError('もう記録している。profiler stop で止めること。');
  const cdp = await Cdp.open(wc, 'profiler');
  try {
    await cdp.send('Profiler.enable');
    // 既定の 1ms おきでは短い関数を取りこぼすので、0.1ms おきに取る。
    await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
    await cdp.send('Profiler.start');
  } catch (error) {
    cdp.release('profiler');
    throw error;
  }
  profiling.set(wc, cdp);
}

export async function stopProfiler(wc: WebContents, file: string | undefined): Promise<string> {
  const cdp = profiling.get(wc);
  if (!cdp) throw new ControlError('記録していない。profiler start か profiler --reload で始めること。');
  profiling.delete(wc);
  let profile;
  try {
    ({ profile } = await cdp.send('Profiler.stop'));
  } finally {
    // coverage も Profiler を使うので、記録していれば切らない。
    if (!coverages.has(wc)) await cdp.send('Profiler.disable').catch(() => {});
    cdp.release('profiler');
  }
  const lines = [profileText(summarizeProfile(profile))];
  if (file) {
    fs.writeFileSync(file, JSON.stringify(profile));
    lines.push(`${file} に書き出した（DevTools の Performance に読み込める）`);
  }
  return lines.join('\n');
}

interface Coverage {
  cdp: Cdp;
  sheets: Map<string, { url: string; length: number }>;
  off: () => void;
}

const coverages = new WeakMap<WebContents, Coverage>();

export async function startCoverage(wc: WebContents): Promise<void> {
  if (coverages.has(wc)) throw new ControlError('もう記録している。coverage stop で止めること。');
  const cdp = await Cdp.open(wc, 'coverage');
  const sheets = new Map<string, { url: string; length: number }>();
  const off = cdp.on('CSS.styleSheetAdded', ({ header }, session) => {
    if (!session && header.origin === 'regular') sheets.set(header.styleSheetId, { url: header.sourceURL || '(style 要素)', length: header.length ?? 0 });
  });
  try {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.startPreciseCoverage', { callCount: false, detailed: true });
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    await cdp.send('CSS.startRuleUsageTracking');
  } catch (error) {
    off();
    cdp.release('coverage');
    throw error;
  }
  coverages.set(wc, { cdp, sheets, off });
}

export async function stopCoverage(wc: WebContents, limit: number | undefined): Promise<string> {
  const coverage = coverages.get(wc);
  if (!coverage) throw new ControlError('記録していない。coverage start か coverage --reload で始めること。');
  coverages.delete(wc);
  const { cdp, sheets, off } = coverage;
  const rows: CoverageRow[] = [];
  try {
    const { result } = (await cdp.send('Profiler.takePreciseCoverage')) as { result: ScriptCoverage[] };
    // Hane の preload（file://）と、拡張の中の JS は数えない。
    for (const script of result) if (/^https?:/.test(script.url)) rows.push({ kind: 'JS', url: script.url, ...scriptUsage(script) });
    const { ruleUsage } = await cdp.send('CSS.stopRuleUsageTracking');
    rows.push(...cssUsage(ruleUsage, sheets));
  } finally {
    off();
    await cdp.send('Profiler.stopPreciseCoverage').catch(() => {});
    if (!profiling.has(wc)) await cdp.send('Profiler.disable').catch(() => {});
    await cdp.send('CSS.disable').catch(() => {});
    await cdp.send('DOM.disable').catch(() => {});
    cdp.release('coverage');
  }
  return `${coverageText(rows, limit)}\n（主フレームのプロセスの分だけ。記録を始める前に走った JS は、使ったことが数えられないことがあるので、coverage --reload で測るほうが確か）`;
}
