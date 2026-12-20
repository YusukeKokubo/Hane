// a11y: axe-core でページのアクセシビリティの違反を調べる。
// axe はページの isolated world に入れて走らせるので、ページの window に axe が残らない。
import fs from 'node:fs';
import path from 'node:path';
import { ControlError } from './args.ts';
import type { Cdp } from './cdp.ts';
import { sessionOf } from './dom.ts';
import type { FrameRef } from './snapshot.ts';

let source: string | undefined;

/** build.mjs が dist に写す。使うときに初めて読む（650KB ほど）。 */
function axeSource(): string {
  source ??= fs.readFileSync(path.join(__dirname, 'axe.min.js'), 'utf8');
  return source;
}

export interface AxeNode {
  target: string;
  html: string;
  summary: string;
}

export interface AxeRule {
  id: string;
  impact: string;
  help: string;
  helpUrl: string;
  nodes: AxeNode[];
  count: number;
}

export interface AxeReport {
  violations: AxeRule[];
  /** 自動では決められず、人が見て確かめる項目のルールの数。 */
  incomplete: number;
  passes: number;
}

/** ページの中で走らせる。結果を返せる大きさに縮めて返す。 */
const runner = `async (within, tags, perRule) => {
  const context = within === null ? document : { include: [within] };
  if (within !== null && !document.querySelector(within)) return { error: within + ' に当たる要素がない' };
  const options = { iframes: false, resultTypes: ['violations'] };
  if (tags.length > 0) options.runOnly = { type: 'tag', values: tags };
  const result = await axe.run(context, options);
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
  return {
    violations: result.violations.map((v) => ({
      id: v.id,
      impact: v.impact ?? 'minor',
      help: v.help,
      helpUrl: v.helpUrl.replace(/\\?.*$/, ''),
      count: v.nodes.length,
      nodes: v.nodes.slice(0, perRule).map((n) => ({
        target: n.target.map((t) => (Array.isArray(t) ? t.join(' ') : t)).join(' >>> '),
        html: clip(n.html.replace(/\\s+/g, ' '), 160),
        summary: clip(
          (n.failureSummary ?? '').split('\\n').map((l) => l.trim()).filter((l) => l && !/^Fix (any|all) of the following:$/.test(l)).join(' / '),
          300,
        ),
      })),
    })),
    incomplete: result.incomplete.length,
    passes: result.passes.length,
  };
}`;

export async function audit(cdp: Cdp, frame: FrameRef, options: { within?: string; tags: string[]; perRule: number }): Promise<AxeReport> {
  const session = sessionOf(cdp, frame.chain);
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frame.frameId, worldName: 'hane-a11y' }, session);
  const load = await cdp.send('Runtime.evaluate', { expression: axeSource(), contextId: executionContextId }, session);
  if (load.exceptionDetails) throw new ControlError(`axe を読み込めなかった: ${load.exceptionDetails.exception?.description ?? load.exceptionDetails.text}`);
  const { result, exceptionDetails } = await cdp.send(
    'Runtime.evaluate',
    {
      expression: `(${runner})(${JSON.stringify(options.within ?? null)}, ${JSON.stringify(options.tags)}, ${options.perRule})`,
      contextId: executionContextId,
      awaitPromise: true,
      returnByValue: true,
    },
    session,
  );
  if (exceptionDetails) throw new ControlError(`axe が失敗した: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  if (result.value?.error) throw new ControlError(result.value.error);
  return result.value as AxeReport;
}

const impactOrder = ['critical', 'serious', 'moderate', 'minor'];

export function auditText(report: AxeReport): string {
  const rules = [...report.violations].sort((a, b) => impactOrder.indexOf(a.impact) - impactOrder.indexOf(b.impact));
  const total = rules.reduce((n, r) => n + r.count, 0);
  const lines = [
    rules.length === 0
      ? `違反はない（${report.passes} 個のルールを満たした）`
      : `違反 ${rules.length} 種類、要素 ${total} 個（重い順。要素は css=<セレクタ> で inspect や click に渡せる）`,
  ];
  for (const rule of rules) {
    lines.push('', `[${rule.impact}] ${rule.id}: ${rule.help}（${rule.count} 個）  ${rule.helpUrl}`);
    for (const node of rule.nodes) {
      lines.push(`  ${node.target}  ${node.html}`);
      if (node.summary) lines.push(`    ${node.summary}`);
    }
    if (rule.count > rule.nodes.length) lines.push(`  … ほか ${rule.count - rule.nodes.length} 個`);
  }
  if (report.incomplete > 0) lines.push('', `ほかに、自動では決められず人が見て確かめるルールが ${report.incomplete} 種類ある`);
  return lines.join('\n');
}
