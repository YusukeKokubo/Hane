// snapshot --diff: 前の snapshot の行と突き合わせて、足された行と消えた行だけを出す。Electron に依らない純粋な部分。
// 番号は要素が一つ増えると後ろが全部ずれるので、番号を外した行で突き合わせる。

/** 行頭の番号（[12] や [4-30]）を外した、突き合わせに使う形。 */
export function lineKey(line: string): string {
  return line.replace(/^(\s*)\[\d+(?:-\d+)?\] /, '$1').replace(/（名前なしが \d+ 個）$/, '');
}

/** 突き合わせの表がこれより大きくなるときは、並びを見ずに行の数だけで比べる（メモリを食いすぎないため）。 */
const tableLimit = 4_000_000;

/**
 * 足された行（今の番号つき）と消えた行（番号を外した形。前の番号はもう使えない）を、今の並びの順に返す。
 * 何も変わっていなければ空。
 */
export function diffLines(before: string[], after: string[]): string[] {
  const a = before.map(lineKey);
  const b = after.map(lineKey);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  const out: string[] = [];
  const added = (j: number) => out.push(`+ ${after[start + j]!.trimStart()}`);
  const removed = (i: number) => out.push(`- ${a[start + i]!.trimStart()}`);
  if ((n + 1) * (m + 1) > tableLimit) {
    const count = new Map<string, number>();
    for (let i = 0; i < n; i++) count.set(a[start + i]!, (count.get(a[start + i]!) ?? 0) + 1);
    for (let j = 0; j < m; j++) {
      const left = count.get(b[start + j]!) ?? 0;
      if (left > 0) count.set(b[start + j]!, left - 1);
      else added(j);
    }
    for (let i = 0; i < n; i++) {
      const left = count.get(a[start + i]!) ?? 0;
      if (left > 0) {
        count.set(a[start + i]!, left - 1);
        removed(i);
      }
    }
    return out;
  }
  // 最長共通部分列の長さの表（後ろから）。table[i][j] は a[i..] と b[j..] の共通部分の長さ。
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[start + i] === b[start + j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      i++;
      j++;
    } else if (j < m && (i >= n || table[i * width + j + 1]! >= table[(i + 1) * width + j]!)) {
      added(j++);
    } else {
      removed(i++);
    }
  }
  return out;
}
