import { ControlError } from './args.ts';
import type { Cdp } from './cdp.ts';
import { callOn, chainOffset, hitAt, resolve, type Handle, type Target } from './dom.ts';
import type { Ref } from './snapshot.ts';
import * as scripts from './scripts.ts';

const defaultStyles = [
  'display', 'visibility', 'opacity', 'position', 'z-index', 'pointer-events', 'overflow', 'cursor',
  'color', 'background-color', 'font-size', 'font-weight', 'font-family', 'width', 'height', 'margin', 'padding',
];

const read = String.raw`function (names, htmlLimit) {
  const el = this;
  const style = getComputedStyle(el);
  const all = names.length === 1 && names[0] === 'all';
  const styles = {};
  for (const name of all ? Array.from(style) : names) styles[name] = style.getPropertyValue(name);
  const html = el.outerHTML || '';
  const root = el.getRootNode();
  return {
    tag: el.localName,
    attributes: Array.from(el.attributes || [], (a) => [a.name, a.value]),
    text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    value: 'value' in el && typeof el.value === 'string' ? el.value : undefined,
    checked: 'checked' in el && typeof el.checked === 'boolean' && (el.type === 'checkbox' || el.type === 'radio') ? el.checked : undefined,
    disabled: el.matches(':disabled'),
    focused: root.activeElement === el,
    editable: el.isContentEditable || el.matches('input:not([readonly]):not([type=hidden]), textarea:not([readonly]), select'),
    hidden: style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0',
    inShadow: root !== document,
    styles,
    html: html.length > htmlLimit ? html.slice(0, htmlLimit) + '…（全 ' + html.length + ' 字）' : html,
  };
}`;

interface Read {
  tag: string;
  attributes: [string, string][];
  text: string;
  value?: string;
  checked?: boolean;
  disabled: boolean;
  focused: boolean;
  editable: boolean;
  hidden: boolean;
  inShadow: boolean;
  styles: Record<string, string>;
  html: string;
}

export interface InspectOptions {
  css: boolean;
  listeners: boolean;
  styles?: string[];
  htmlLimit: number;
}

/** spec は指した書き方（番号か css=… など）で、頭の行に出す。 */
export async function inspect(cdp: Cdp, { ref, what }: Target, spec: string, options: InspectOptions): Promise<string> {
  const element = await resolve(cdp, ref, what);
  const info = (await callOn(cdp, element, read, [options.styles ?? defaultStyles, options.htmlLimit])) as Read;
  const lines = [`[${spec}] ${ref.role} "${ref.name}" — <${info.tag}>${info.inShadow ? '（shadow DOM の中）' : ''}`];
  if (info.attributes.length > 0) lines.push(`属性: ${info.attributes.map(([k, v]) => (v === '' ? k : `${k}="${clip(v, 120)}"`)).join(' ')}`);
  if (info.text) lines.push(`文字: ${info.text}`);
  if (info.value !== undefined) lines.push(`値: "${clip(info.value, 200)}"`);
  lines.push(`状態: ${await stateText(cdp, element, ref, info)}`);
  lines.push('計算後のスタイル:');
  for (const [name, value] of Object.entries(info.styles)) lines.push(`  ${name}: ${value}`);
  if (options.css) lines.push(...(await matchedRules(cdp, element.session, ref.backendNodeId)));
  if (options.listeners) lines.push(...(await listenersText(cdp, element)));
  lines.push('outerHTML:', info.html);
  return lines.join('\n');
}

async function stateText(cdp: Cdp, element: Handle, ref: Ref, info: Read): Promise<string> {
  const parts: string[] = [];
  let box: { x: number; y: number; width: number; height: number } | undefined;
  try {
    const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: ref.backendNodeId }, element.session);
    const offset = await chainOffset(cdp, ref.chain);
    const xs = [model.border[0], model.border[2], model.border[4], model.border[6]];
    const ys = [model.border[1], model.border[3], model.border[5], model.border[7]];
    box = { x: Math.min(...xs) + offset.x, y: Math.min(...ys) + offset.y, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  } catch {}
  if (!box) parts.push('箱なし（display: none か、文書から外れている）');
  else {
    parts.push(`箱 ${round(box.x)},${round(box.y)} ${round(box.width)}x${round(box.height)}`);
    const { cssLayoutViewport: view } = await cdp.send('Page.getLayoutMetrics');
    const inside = box.x + box.width > 0 && box.y + box.height > 0 && box.x < view.clientWidth && box.y < view.clientHeight;
    parts.push(inside ? '表示範囲の中' : `表示範囲（${view.clientWidth}x${view.clientHeight}）の外`);
    if (inside && box.width > 0 && box.height > 0 && ref.chain.length === 0) {
      const hit = await hitAt(cdp, element.session, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
      if (hit && !(await callOn(cdp, element, scripts.contains, [hit]).catch(() => false))) parts.push(`覆われている（真ん中は ${await callOn(cdp, hit, scripts.describe)} が受ける）`);
    }
  }
  if (info.hidden) parts.push('見えない（display・visibility・opacity）');
  if (info.disabled) parts.push('disabled');
  if (info.checked !== undefined) parts.push(info.checked ? 'checked' : 'unchecked');
  if (info.focused) parts.push('フォーカスあり');
  if (info.editable) parts.push('入力できる');
  return parts.join('、');
}

interface CssProperty {
  name: string;
  value: string;
  important?: boolean;
  disabled?: boolean;
  /** ルールに書かれたもの。省略形から展開されたものには無い。 */
  range?: unknown;
}

interface CssRule {
  rule: { selectorList: { text: string }; origin: string; styleSheetId?: string; style: { cssProperties: CssProperty[]; range?: { startLine: number } } };
}

async function matchedRules(cdp: Cdp, session: string, backendNodeId: number): Promise<string[]> {
  const sheets = new Map<string, { url: string; startLine: number }>();
  const off = cdp.on('CSS.styleSheetAdded', ({ header }, from) => {
    if (from === session) sheets.set(header.styleSheetId, { url: header.sourceURL || '(style 要素)', startLine: header.startLine ?? 0 });
  });
  try {
    await cdp.send('DOM.enable', {}, session);
    // CSS.enable は、今ある stylesheet をすべて styleSheetAdded で知らせてから返る。
    await cdp.send('CSS.enable', {}, session);
    await cdp.send('DOM.getDocument', { depth: 0 }, session);
    const { nodeIds } = await cdp.send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [backendNodeId] }, session);
    if (!nodeIds?.[0]) throw new ControlError('要素を CSS の側で引けなかった');
    const matched = await cdp.send('CSS.getMatchedStylesForNode', { nodeId: nodeIds[0] }, session);
    const lines = ['当たっている CSS（上ほど強い。打ち消された宣言も含む）:'];
    const inline = (matched.inlineStyle?.cssProperties ?? []) as CssProperty[];
    const written = (props: CssProperty[]) => props.filter((p) => p.range !== undefined && !p.disabled);
    if (written(inline).length > 0) lines.push('  style 属性', ...written(inline).map(declaration));
    const rules = ((matched.matchedCSSRules ?? []) as CssRule[]).slice().reverse();
    let agent = 0;
    for (const { rule } of rules) {
      if (rule.origin === 'user-agent') {
        agent++;
        continue;
      }
      const sheet = rule.styleSheetId ? sheets.get(rule.styleSheetId) : undefined;
      const where = sheet ? `  （${sheet.url}:${(rule.style.range?.startLine ?? 0) + 1}）` : '';
      lines.push(`  ${rule.selectorList.text}${where}`, ...written(rule.style.cssProperties).map(declaration));
    }
    if (agent > 0) lines.push(`  ほかにブラウザの既定のルールが ${agent} 個`);
    if (lines.length === 1) lines.push('  （ページのルールは当たっていない）');
    return lines;
  } catch (error) {
    return [`当たっている CSS: 読めなかった（${error instanceof Error ? error.message : String(error)}）`];
  } finally {
    off();
    // coverage が CSS の使われ方を記録している間は、切ると記録が消える。
    if (session !== '' || !cdp.isHeld('coverage')) {
      await cdp.send('CSS.disable', {}, session).catch(() => {});
      await cdp.send('DOM.disable', {}, session).catch(() => {});
    }
  }
}

// MARK: イベントリスナー

interface Listener {
  type: string;
  useCapture: boolean;
  passive: boolean;
  once: boolean;
  scriptId: string;
  lineNumber: number;
  columnNumber: number;
}

/** 祖先や window で受けて振り分けるページ（React など）が多いので、祖先は押す・打つ・入れるに関わるものだけを出す。 */
const delegated = /^(click|dblclick|auxclick|contextmenu|mouse|pointer|touch|key|input|change|submit|focus|blur|beforeinput)/;

/** 要素と祖先（shadow DOM の外も、document と window も）のイベントリスナー。場所は logpoint にそのまま渡せる形（1 から数える）。 */
async function listenersText(cdp: Cdp, element: Handle): Promise<string[]> {
  const session = element.session;
  const urls = new Map<string, string>();
  const off = cdp.on('Debugger.scriptParsed', (params, from) => {
    if (from === session) urls.set(params.scriptId, params.url || `(URL なし: スクリプト ${params.scriptId})`);
  });
  // logpoint が Debugger を使っている間は、切らずに残す。
  const debugging = cdp.isHeld('logpoint');
  try {
    // Debugger.enable は、今あるスクリプトをすべて scriptParsed で知らせてから返る。
    await cdp.send('Debugger.enable', {}, session);
    const lines = ['イベントリスナー（場所は logpoint に渡せる。祖先は押す・打つ・入れるに関わるものだけ）:'];
    let node: Handle | undefined = element;
    let depth = 0;
    let found = 0;
    while (node && depth < 60) {
      const { listeners } = (await cdp.send('DOMDebugger.getEventListeners', { objectId: node.objectId }, session)) as { listeners: Listener[] };
      const shown = depth === 0 ? listeners : listeners.filter((l) => delegated.test(l.type));
      if (shown.length > 0) {
        lines.push(`  ${depth === 0 ? 'この要素' : await callOn(cdp, node, describeTarget)}`);
        for (const l of shown) lines.push(`    ${listenerLine(l, urls)}`);
        found += shown.length;
      }
      const parent = (await callOn(cdp, node, parentTarget, [], false)) as Handle;
      node = parent.objectId ? parent : undefined;
      depth++;
    }
    if (found === 0) lines.push('  （ない。iframe の外の親や、ブラウザの既定の動きは数えない）');
    return lines;
  } catch (error) {
    return [`イベントリスナー: 読めなかった（${error instanceof Error ? error.message : String(error)}）`];
  } finally {
    off();
    if (!debugging) await cdp.send('Debugger.disable', {}, session).catch(() => {});
  }
}

/** 次に事象が伝わる先。shadow root の次はその host、document の次は window、window で終わり。 */
const parentTarget = String.raw`function () {
  if (this === this.window) return null;
  if (this.nodeType === 9) return this.defaultView;
  if (this.nodeType === 11 && this.host) return this.host;
  return this.parentNode;
}`;

const describeTarget = String.raw`function () {
  if (this === this.window) return 'window';
  if (this.nodeType === 9) return 'document';
  if (this.nodeType === 11) return '#shadow-root';
  const cls = typeof this.className === 'string' ? this.className.trim().split(/\s+/)[0] : '';
  return this.localName + (this.id ? '#' + this.id : '') + (cls ? '.' + cls : '');
}`;

function listenerLine(l: Listener, urls: ReadonlyMap<string, string>): string {
  const flags = [l.useCapture && 'capture', l.passive && 'passive', l.once && 'once'].filter(Boolean).join(' ');
  const url = urls.get(l.scriptId);
  const where = url ? `${url}:${l.lineNumber + 1}:${l.columnNumber + 1}` : '（場所は不明）';
  return `${l.type}${flags ? ` (${flags})` : ''}  ${where}`;
}

function declaration(p: CssProperty): string {
  return `    ${p.name}: ${p.value}${p.important ? ' !important' : ''};`;
}

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function round(n: number): number {
  return Math.round(n);
}
