// DevTools の Issues（CSP の違反、mixed content、cookie が送られないわけ、フォームの label 抜けなど）。
// Chromium は DevTools を付けていない間も Issues を溜めていて、Audits.enable でそれまでのものを出し直すので、
// logs のたびに付けて読み、すぐ外す（常駐の見張りを足さない）。
import type { Cdp } from './cdp.ts';

export interface Issue {
  code: string;
  details: Record<string, unknown>;
}

/** 読むたびに出る id や位置の番号。見比べる役に立たず、行が長くなるだけ。 */
const skippedKeys = new Set(['requestId', 'frameId', 'backendNodeId', 'violatingNodeId', 'issueId', 'loaderId', 'scriptId', 'columnNumber', 'sourceCodeLocation']);

function leaves(value: unknown, key: string, out: string[]): void {
  if (skippedKeys.has(key) || value === undefined || value === null) return;
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== 'object')) {
      if (value.length > 0) out.push(`${key}=${value.join(',')}`);
    } else value.forEach((v) => leaves(v, key, out));
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) leaves(v, k, out);
    return;
  }
  out.push(`${key}=${String(value)}`);
}

/** 一つの Issue を一行に。中身の形は種類ごとに違うので、末端の値を名前つきで並べる。 */
export function issueLine(issue: Issue): string {
  const out: string[] = [];
  for (const details of Object.values(issue.details)) leaves(details, '', out);
  const line = `[${issue.code.replace(/Issue$/, '')}] ${out.join(' ')}`;
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

/** 同じ行は回数をつけて一つにまとめる。 */
export function issuesText(issues: Issue[]): string {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    const line = issueLine(issue);
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return [...counts].map(([line, n]) => (n > 1 ? `${line}（${n} 回）` : line)).join('\n');
}

/** 今のページ（別のサイトの iframe も）に溜まっている Issues。 */
export async function readIssues(cdp: Cdp): Promise<Issue[]> {
  const issues: Issue[] = [];
  const off = cdp.on('Audits.issueAdded', ({ issue }) => issues.push(issue));
  try {
    const sessions = cdp.sessions();
    // 溜まっていたものは enable の返事より先に知らせとして届く。
    await Promise.all(sessions.map((s) => cdp.send('Audits.enable', {}, s).catch(() => {})));
    await Promise.all(sessions.map((s) => cdp.send('Audits.disable', {}, s).catch(() => {})));
  } finally {
    off();
  }
  return issues;
}
