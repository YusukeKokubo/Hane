// snapshot の中身を、Chromium のアクセシビリティツリー（CDP の Accessibility.getFullAXTree）から組む。
// 役割と名前はブラウザが計算したものなので、shadow DOM の中も、aria-labelledby なども正しく出る。
// ツリーの読み込み（dom.ts）と分けた、Electron に依らない純粋な部分。

export interface AxValue {
  value?: unknown;
}

export interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: AxValue;
  name?: AxValue;
  value?: AxValue;
  properties?: { name: string; value: AxValue }[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
}

/** 番号の控え。要素は、それがいるターゲット（別のプロセスの iframe か、ページそのもの）の中の backendNodeId で指す。 */
export interface Ref {
  role: string;
  name: string;
  backendNodeId: number;
  /** ページから要素のターゲットまでの、別のプロセスの iframe のフレーム id の並び。ページそのものなら空。 */
  chain: string[];
}

/** snapshot に出るフレーム。label は "1"、"1.2" のような番号（frame 1.2 と出る）。 */
export interface FrameRef {
  label: string;
  frameId: string;
  chain: string[];
  url: string;
}

/** フレーム一枚ぶんのツリーと、その中の iframe（AX ノードの id から）の中身。 */
export interface FrameDump {
  frame: FrameRef;
  nodes: AxNode[];
  children: Map<string, FrameDump | { error: string; label: string }>;
}

const itemRoles = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'tab', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'option', 'slider', 'spinbutton', 'treeitem', 'gridcell', 'DisclosureTriangle',
]);
/** 開いたメニューやダイアログ。文書の末尾に足されることが多く、文書の順に並べると上限で切れるので先に出す。 */
const layerRoles = new Set(['dialog', 'alertdialog', 'menu', 'listbox']);
const valueRoles = new Set(['textbox', 'searchbox', 'combobox', 'slider', 'spinbutton']);
const checkRoles = new Set(['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio']);

const roleNames: Record<string, string> = { DisclosureTriangle: 'summary' };

export function text(value: AxValue | undefined): string {
  return value?.value == null ? '' : String(value.value).replace(/\s+/g, ' ').trim();
}

export function role(node: AxNode): string {
  return String(node.role?.value ?? '');
}

function property(node: AxNode, name: string): unknown {
  return node.properties?.find((p) => p.name === name)?.value.value;
}

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

/** ツリーの順（childIds をたどる順）。getFullAXTree の並びはツリーの順ではない。 */
export function treeOrder(nodes: AxNode[]): AxNode[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId || !byId.has(n.parentId));
  const out: AxNode[] = [];
  const visit = (node: AxNode | undefined) => {
    if (!node) return;
    out.push(node);
    for (const id of node.childIds ?? []) visit(byId.get(id));
  };
  visit(root);
  return out;
}

/** フレームの中の、見えている iframe の AX ノード（ツリーの順）。frame 1、frame 2 の番号はこの順。 */
export function iframeNodes(nodes: AxNode[]): AxNode[] {
  return treeOrder(nodes).filter((n) => !n.ignored && role(n) === 'Iframe' && n.backendDOMNodeId !== undefined);
}

type Entry =
  | { kind: 'item'; node: AxNode; options: string[] }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'frame'; node: AxNode };

/** フレーム一枚を、手前の層ごとの並びと残りに分ける。 */
function entries(nodes: AxNode[]): { layer: AxNode | null; entries: Entry[] }[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const layers: { layer: AxNode; entries: Entry[] }[] = [];
  const rest: Entry[] = [];
  const visit = (node: AxNode | undefined, layer: { layer: AxNode; entries: Entry[] } | undefined) => {
    if (!node) return;
    const r = role(node);
    if (!node.ignored) {
      if (!layer && layerRoles.has(r)) {
        layer = { layer: node, entries: [] };
        layers.push(layer);
      }
      const into = layer?.entries ?? rest;
      if (r === 'Iframe') {
        into.push({ kind: 'frame', node });
        return;
      }
      if (r === 'heading') {
        const level = Number(property(node, 'level') ?? 2);
        const heading = text(node.name);
        if (level <= 3 && heading) into.push({ kind: 'heading', level, text: heading });
      } else if (itemRoles.has(r) && node.backendDOMNodeId !== undefined) {
        // 閉じた select の選択肢は、select の行に並べて、別の行にはしない。
        const popup = r === 'combobox' ? (node.childIds ?? []).map((id) => byId.get(id)).find((c) => role(c!) === 'MenuListPopup') : undefined;
        if (popup) {
          const options = (popup.childIds ?? []).map((id) => text(byId.get(id)?.name)).filter(Boolean);
          into.push({ kind: 'item', node, options });
          return;
        }
        into.push({ kind: 'item', node, options: [] });
      }
    }
    for (const id of node.childIds ?? []) visit(byId.get(id), layer);
  };
  visit(treeOrder(nodes)[0], undefined);
  // 後から開いたものほど手前にあるので、後ろのものから。
  return [...layers.reverse(), { layer: null, entries: rest }];
}

function itemLine(number: number, node: AxNode, options: string[]): string {
  const r = role(node);
  let line = `[${number}] ${roleNames[r] ?? r} "${clip(text(node.name), 80)}"`;
  const value = text(node.value);
  if (valueRoles.has(r) && value) line += ` value="${clip(value, 60)}"`;
  if (options.length > 0) line += ` options=[${options.slice(0, 20).join(' | ')}]`;
  const url = property(node, 'url');
  if (r === 'link' && url) line += ` -> ${clip(String(url), 120)}`;
  const checked = property(node, 'checked');
  if (checkRoles.has(r) && checked !== undefined) line += checked === 'true' ? ' (checked)' : checked === 'mixed' ? ' (mixed)' : ' (unchecked)';
  if (r === 'option' && property(node, 'selected') === true) line += ' (selected)';
  const expanded = property(node, 'expanded');
  if (expanded !== undefined && r !== 'combobox') line += expanded ? ' (expanded)' : ' (collapsed)';
  if (property(node, 'disabled') === true) line += ' (disabled)';
  return line;
}

function layerLabel(node: AxNode): string {
  const name = text(node.name);
  return role(node) + (name ? ` "${clip(name, 60)}"` : '');
}

export interface SnapshotResult {
  lines: string[];
  refs: Ref[];
  frames: FrameRef[];
  skipped: number;
}

/** 操作できる要素の一覧。iframe の中は、その iframe の行の下に字下げして続ける。番号はページ全体の通し。 */
export function formatSnapshot(root: FrameDump, limit: number): SnapshotResult {
  const result: SnapshotResult = { lines: [], refs: [], frames: [], skipped: 0 };
  writeFrame(result, root, 0, limit);
  return result;
}

function writeFrame(result: SnapshotResult, dump: FrameDump, depth: number, limit: number): void {
  const indent = '  '.repeat(depth);
  const push = (line: string) => result.lines.push(indent + line);
  const groups = entries(dump.nodes);
  const hasLayers = groups.length > 1 && groups.slice(0, -1).some((g) => g.entries.length > 0);
  // 名前のない同じ役割の要素が続く所（表のセルなど）は、番号の範囲と数の一行にまとめる。
  let run: { from: number; to: number; role: string; line: string } | null = null;
  const flush = () => {
    if (!run) return;
    push(run.from === run.to ? run.line : `[${run.from}-${run.to}] ${run.role} ""（名前なしが ${run.to - run.from + 1} 個）`);
    run = null;
  };
  for (const group of groups) {
    if (group.entries.length === 0) continue;
    if (group.layer) {
      flush();
      if (result.refs.length < limit) push(`（手前の層: ${layerLabel(group.layer)}）`);
    } else if (hasLayers) {
      flush();
      if (result.refs.length < limit) push('（ここからページ）');
    }
    for (const entry of group.entries) {
      if (entry.kind === 'heading') {
        if (result.refs.length < limit) {
          flush();
          push(`${'#'.repeat(entry.level)} ${clip(entry.text, 100)}`);
        }
        continue;
      }
      if (entry.kind === 'frame') {
        flush();
        writeChild(result, dump, entry.node, depth, limit);
        continue;
      }
      if (result.refs.length >= limit) {
        result.skipped++;
        continue;
      }
      const node = entry.node;
      result.refs.push({ role: role(node), name: text(node.name), backendNodeId: node.backendDOMNodeId!, chain: dump.frame.chain });
      const number = result.refs.length;
      const line = itemLine(number, node, entry.options);
      const r = roleNames[role(node)] ?? role(node);
      const plain = line === `[${number}] ${r} ""`;
      if (plain && run && run.role === r && run.to === number - 1) {
        run.to = number;
        continue;
      }
      flush();
      if (plain) run = { from: number, to: number, role: r, line };
      else push(line);
    }
    flush();
  }
}

function writeChild(result: SnapshotResult, parent: FrameDump, node: AxNode, depth: number, limit: number): void {
  const indent = '  '.repeat(depth);
  const child = parent.children.get(node.nodeId);
  const name = text(node.name);
  if (!child) return;
  const label = 'frame' in child ? child.frame.label : child.label;
  const header = `${indent}frame ${label}${name ? ` "${clip(name, 60)}"` : ''}`;
  if ('error' in child) {
    result.lines.push(`${header}（中を読めなかった: ${child.error}）`);
    return;
  }
  result.frames.push(child.frame);
  result.lines.push(`${header} — ${child.frame.url}`);
  writeFrame(result, child, depth + 1, limit);
}
