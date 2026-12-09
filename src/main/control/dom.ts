// CDP でページを読む下回り。アクセシビリティツリーをフレームごとに読み、番号の控えから要素を引き、位置を測る。
// 別のサイトの iframe は別のターゲットなので、要素はそのターゲットの session で引き、位置は外側の iframe の位置を足して測る。
import type { WebContents } from 'electron';
import { ControlError, matchRefs, parseLocator } from './args.ts';
import type { Cdp } from './cdp.ts';
import * as scripts from './scripts.ts';
import { formatSnapshot, iframeNodes, role, text, type AxNode, type FrameDump, type FrameRef, type Ref, type SnapshotFilter, type SnapshotResult } from './snapshot.ts';

export interface Point {
  x: number;
  y: number;
}

const stale = 'フレームがなくなった（ページが変わった）。snapshot を取り直すこと。';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function sessionOf(cdp: Cdp, chain: string[]): string {
  if (chain.length === 0) return '';
  const session = cdp.targets.get(chain.at(-1)!);
  if (session === undefined) throw new ControlError(stale);
  return session;
}

// MARK: ツリーを読む

async function frameUrls(cdp: Cdp): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  const walk = (tree: any) => {
    urls.set(tree.frame.id, tree.frame.url);
    for (const child of tree.childFrames ?? []) walk(child);
  };
  await Promise.all(cdp.sessions().map((s) => cdp.send('Page.getFrameTree', {}, s).then((r) => walk(r.frameTree), () => {})));
  return urls;
}

/** ページのすべてのフレームのツリー。iframe の番号（1、1.2）はツリーの順に振る。 */
export async function loadFrames(cdp: Cdp): Promise<FrameDump> {
  const urls = await frameUrls(cdp);
  const { frameTree } = await cdp.send('Page.getFrameTree');
  return loadFrame(cdp, { label: '', frameId: frameTree.frame.id, chain: [], url: frameTree.frame.url }, urls);
}

async function loadFrame(cdp: Cdp, frame: FrameRef, urls: Map<string, string>): Promise<FrameDump> {
  const session = sessionOf(cdp, frame.chain);
  const { nodes } = (await cdp.send('Accessibility.getFullAXTree', { frameId: frame.frameId }, session)) as { nodes: AxNode[] };
  const children: FrameDump['children'] = new Map();
  for (const [i, node] of iframeNodes(nodes).entries()) {
    const label = frame.label ? `${frame.label}.${i + 1}` : String(i + 1);
    try {
      const { node: dom } = await cdp.send('DOM.describeNode', { backendNodeId: node.backendDOMNodeId }, session);
      if (!dom.frameId) throw new Error('中の文書がない');
      const chain = cdp.targets.has(dom.frameId) ? [...frame.chain, dom.frameId] : frame.chain;
      children.set(node.nodeId, await loadFrame(cdp, { label, frameId: dom.frameId, chain, url: urls.get(dom.frameId) ?? '' }, urls));
    } catch (error) {
      children.set(node.nodeId, { label, error: message(error) });
    }
  }
  return { frame, nodes, children };
}

/** 番号の控えと、振ったときの履歴の項目。backendNodeId はプロセスごとに振り直されるので、ページが移ったら使わない。 */
const refsOf = new WeakMap<WebContents, { refs: Ref[]; entry: number }>();

async function currentEntry(cdp: Cdp): Promise<number> {
  const history = await cdp.send('Page.getNavigationHistory');
  return history.entries[history.currentIndex]?.id ?? -1;
}

const linesOf = new WeakMap<WebContents, { lines: string[]; entry: number }>();

export async function takeSnapshot(cdp: Cdp, limit: number, filter?: SnapshotFilter): Promise<SnapshotResult> {
  const result = formatSnapshot(await loadFrames(cdp), limit, filter);
  const entry = await currentEntry(cdp);
  refsOf.set(cdp.wc, { refs: result.refs, entry });
  if (!filter) linesOf.set(cdp.wc, { lines: [...result.lines], entry });
  return result;
}

export async function previousLines(cdp: Cdp): Promise<{ lines: string[]; samePage: boolean } | undefined> {
  const taken = linesOf.get(cdp.wc);
  if (!taken) return undefined;
  return { lines: taken.lines, samePage: taken.entry === (await currentEntry(cdp)) };
}

/** 番号を振り直さずに、操作できる要素の数だけを数える。 */
export async function countInteractive(cdp: Cdp): Promise<number> {
  return formatSnapshot(await loadFrames(cdp), Number.MAX_SAFE_INTEGER).refs.length;
}

/** 直前の snapshot の番号の控え。取っていないか、その後にページが移っていれば undefined。 */
export async function currentRefs(cdp: Cdp): Promise<Ref[] | undefined> {
  const taken = refsOf.get(cdp.wc);
  return taken && taken.entry === (await currentEntry(cdp)) ? taken.refs : undefined;
}

export async function refOf(cdp: Cdp, number: number): Promise<Ref> {
  const taken = refsOf.get(cdp.wc);
  if (!taken) throw new ControlError('番号を振っていない。先に snapshot を取ること。');
  if (taken.entry !== (await currentEntry(cdp))) throw new ControlError('snapshot の後にページが移った。snapshot を取り直すこと。');
  const ref = taken.refs[number - 1];
  if (!ref) throw new ControlError(`番号 ${number} の要素はない（直前の snapshot は ${taken.refs.length} 個）。`);
  await requireUnchanged(cdp, ref, number);
  return ref;
}

// MARK: 番号か書き方で要素を引く

/** 要素と、知らせに使う呼び名（「番号 3」や「text=保存」）。 */
export interface Target {
  ref: Ref;
  what: string;
}

/** snapshot の番号か、css=…・text=…・role=… で指した要素。一つに決まらなければ断る。 */
export async function targetOf(cdp: Cdp, spec: string | undefined): Promise<Target> {
  if (spec === undefined) throw new ControlError('要素がない。snapshot の番号か、css=…・text=…・role=… で指すこと。');
  if (/^\d+$/.test(spec)) return { ref: await refOf(cdp, Number(spec)), what: `番号 ${spec}` };
  const locator = parseLocator(spec);
  if (!locator) throw new ControlError(`要素は snapshot の番号か、css=…・text=…・role=… で指すこと: ${spec}`);
  if (locator.kind === 'css') return { ref: await refBySelector(cdp, locator.selector, spec), what: spec };
  const { refs } = formatSnapshot(await loadFrames(cdp), Number.MAX_SAFE_INTEGER);
  const found = matchRefs(refs, locator);
  if (found.length === 1) return { ref: refs[found[0]!]!, what: spec };
  if (found.length === 0) {
    throw new ControlError(`${spec} に当てはまる操作できる要素はない（操作できる要素は ${refs.length} 個）。snapshot か snapshot --name で名前を確かめること。`);
  }
  // 候補を番号で選び直せるよう、番号を振る。
  const taken = await takeSnapshot(cdp, Number.MAX_SAFE_INTEGER);
  const again = matchRefs(taken.refs, locator);
  const list = again.slice(0, 20).map((i) => `[${i + 1}] ${taken.refs[i]!.role} "${taken.refs[i]!.name}"`);
  if (again.length > 20) list.push(`… ほか ${again.length - 20} 個`);
  throw new ControlError(`${spec} に当てはまる要素が ${again.length} 個ある。番号を振ったので、次の番号で指すか、名前を引用符でくくって同じ名前のものだけにすること:\n${list.join('\n')}`);
}

/** 主フレームでセレクタに当たる要素。見えているものが一つならそれ。役割と名前はアクセシビリティツリーから。 */
async function refBySelector(cdp: Cdp, selector: string, spec: string): Promise<Ref> {
  const expression = `(() => {
    const all = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const shown = all.filter((e) => e.getClientRects().length > 0);
    const pick = shown.length > 0 ? shown : all;
    if (pick.length === 1) return pick[0];
    const name = (e) => e.localName + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\\s+/).join('.') : '');
    return JSON.stringify({ count: pick.length, shown: shown.length > 0, samples: pick.slice(0, 10).map((e) => name(e) + ' "' + (e.innerText ?? e.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 40) + '"') });
  })()`;
  const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { expression });
  if (exceptionDetails) throw new ControlError(`セレクタを読めない: ${selector}`);
  if (result.subtype !== 'node') {
    const { count, shown, samples } = JSON.parse(result.value) as { count: number; shown: boolean; samples: string[] };
    if (count === 0) throw new ControlError(`${spec} に当たる要素は主フレームにない（iframe の中は snapshot の番号で指すこと）。`);
    throw new ControlError(`${spec} に当たる${shown ? '見えている' : ''}要素が ${count} 個ある。セレクタを絞るか、snapshot の番号で指すこと:\n${samples.join('\n')}`);
  }
  const { node } = await cdp.send('DOM.describeNode', { objectId: result.objectId });
  await cdp.send('Runtime.releaseObject', { objectId: result.objectId }).catch(() => {});
  let role = node.localName as string;
  let name = '';
  try {
    const { nodes } = (await cdp.send('Accessibility.getPartialAXTree', { backendNodeId: node.backendNodeId, fetchRelatives: false })) as { nodes: AxNode[] };
    const ax = nodes.find((n) => n.backendDOMNodeId === node.backendNodeId) ?? nodes[0];
    if (ax && !ax.ignored) {
      role = String(ax.role?.value ?? role);
      name = String(ax.name?.value ?? '');
    }
  } catch {}
  return { role, name, backendNodeId: node.backendNodeId, chain: [] };
}

/**
 * 番号の要素が、snapshot のときと同じ役割と名前か。ページが要素を使い回して中身を書き換えると、
 * 同じ番号のまま「次へ」が「キャンセル」になっていることがあるので、触る前に引き直して違えば止める。
 */
async function requireUnchanged(cdp: Cdp, ref: Ref, number: number): Promise<void> {
  let node: AxNode | undefined;
  try {
    node = (await cdp.send('Accessibility.getPartialAXTree', { backendNodeId: ref.backendNodeId, fetchRelatives: false }, sessionOf(cdp, ref.chain))).nodes[0];
  } catch {
    return; // 消えた要素は、この後の resolve が断る。
  }
  if (!node || node.ignored) return;
  const now = { role: role(node), name: text(node.name) };
  if (now.role === ref.role && now.name === ref.name) return;
  throw new ControlError(
    `番号 ${number} は snapshot のとき ${ref.role} "${ref.name}" だったが、今は ${now.role} "${now.name}"。何もしていない。` +
      `snapshot を取り直すこと（click --name <名前> なら名前で指せる）。`,
  );
}

/** `--frame 1.2` のフレーム。省けば主フレーム。 */
export async function frameByLabel(cdp: Cdp, label: string | undefined): Promise<FrameRef> {
  if (!label) {
    const { frameTree } = await cdp.send('Page.getFrameTree');
    return { label: '', frameId: frameTree.frame.id, chain: [], url: frameTree.frame.url };
  }
  const root = await loadFrames(cdp);
  const find = (dump: FrameDump): FrameRef | undefined => {
    for (const child of dump.children.values()) {
      if ('error' in child) continue;
      if (child.frame.label === label) return child.frame;
      const found = find(child);
      if (found) return found;
    }
    return undefined;
  };
  const frame = find(root);
  if (!frame) throw new ControlError(`frame ${label} はない。snapshot に出るフレームの番号（1 や 1.2）で指すこと。`);
  return frame;
}

// MARK: ページの中で走らせる

export interface Handle {
  session: string;
  objectId: string;
}

/** what は知らせに使う要素の呼び名（「番号 3」や「text=保存」）。 */
export async function resolve(cdp: Cdp, ref: Ref, what: string): Promise<Handle> {
  const session = sessionOf(cdp, ref.chain);
  try {
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: ref.backendNodeId }, session);
    return { session, objectId: object.objectId };
  } catch {
    throw new ControlError(`${what} の要素が見つからない。snapshot を取り直すこと。`);
  }
}

/** this を handle にして関数を呼ぶ。引数は値か、ほかの handle。byValue でなければ、返した物の handle を返す。 */
export async function callOn(cdp: Cdp, handle: Handle, fn: string, args: unknown[] = [], byValue = true): Promise<any> {
  const reply = await cdp.send(
    'Runtime.callFunctionOn',
    {
      objectId: handle.objectId,
      functionDeclaration: fn,
      arguments: args.map((a) => (isHandle(a) ? { objectId: a.objectId } : { value: a })),
      returnByValue: byValue,
      awaitPromise: true,
    },
    handle.session,
  );
  if (reply.exceptionDetails) {
    const details = reply.exceptionDetails;
    throw new ControlError(details.exception?.description ?? details.text ?? 'ページの中で例外が出た');
  }
  return byValue ? reply.result.value : { session: handle.session, objectId: reply.result.objectId };
}

function isHandle(value: unknown): value is Handle {
  return typeof value === 'object' && value !== null && 'objectId' in value && 'session' in value;
}

/** フレームの文書（そのフレームの主ワールド）。 */
async function documentOf(cdp: Cdp, frame: FrameRef): Promise<Handle> {
  const session = sessionOf(cdp, frame.chain);
  let backendNodeId: number;
  if (frame.label === '' || frame.chain.at(-1) === frame.frameId) {
    backendNodeId = (await cdp.send('DOM.getDocument', { depth: 0 }, session)).root.backendNodeId;
  } else {
    const owner = await cdp.send('DOM.getFrameOwner', { frameId: frame.frameId }, session);
    const { node } = await cdp.send('DOM.describeNode', { backendNodeId: owner.backendNodeId }, session);
    if (!node.contentDocument) throw new ControlError(stale);
    backendNodeId = node.contentDocument.backendNodeId;
  }
  const { object } = await cdp.send('DOM.resolveNode', { backendNodeId }, session);
  return { session, objectId: object.objectId };
}

/** 関数本体を、フレームの文書を this にして走らせ、return した値を返す。引数は名前で渡る。await も書ける。 */
export async function runIn(cdp: Cdp, frame: FrameRef, body: string, args: Record<string, unknown> = {}): Promise<any> {
  const names = Object.keys(args);
  const doc = await documentOf(cdp, frame);
  return callOn(cdp, doc, `async function (${names.join(', ')}) {\n${body}\n}`, Object.values(args));
}

// MARK: 位置を測る

function center(quad: number[]): Point {
  return { x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4, y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4 };
}

/** 別のサイトの iframe の中身の左上（ページの左上から）。外側から順に足す。 */
export async function chainOffset(cdp: Cdp, chain: string[]): Promise<Point> {
  const offset = { x: 0, y: 0 };
  for (let i = 0; i < chain.length; i++) {
    const parent = sessionOf(cdp, chain.slice(0, i));
    const { backendNodeId } = await cdp.send('DOM.getFrameOwner', { frameId: chain[i] }, parent);
    const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId }, parent);
    offset.x += model.content[0];
    offset.y += model.content[1];
  }
  return offset;
}

export interface Located {
  /** ページの左上から、CSS の画素。 */
  point: Point;
  /** 押した位置で事象を受ける要素の名札。 */
  target: string;
  box: { x: number; y: number; width: number; height: number };
  /** 位置で指したとき、その位置で事象を受ける要素。 */
  hit?: Handle;
}

async function viewport(cdp: Cdp): Promise<{ width: number; height: number }> {
  const metrics = await cdp.send('Page.getLayoutMetrics');
  return { width: metrics.cssLayoutViewport.clientWidth, height: metrics.cssLayoutViewport.clientHeight };
}

/** 番号の要素を表示範囲へ出し、真ん中の位置と、そこで事象を受ける要素を返す。 */
export async function locateRef(cdp: Cdp, ref: Ref, what: string): Promise<Located> {
  const element = await resolve(cdp, ref, what);
  // 外側の iframe から順に表示範囲へ出す。
  for (let i = 0; i < ref.chain.length; i++) {
    const parent = sessionOf(cdp, ref.chain.slice(0, i));
    const { backendNodeId } = await cdp.send('DOM.getFrameOwner', { frameId: ref.chain[i] }, parent);
    await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }, parent).catch(() => {});
  }
  await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: ref.backendNodeId }, element.session).catch(() => {});
  let model;
  try {
    model = (await cdp.send('DOM.getBoxModel', { backendNodeId: ref.backendNodeId }, element.session)).model;
  } catch {
    throw new ControlError(`${what} の要素は箱を持たず（隠れているか大きさがない）、押せない。`);
  }
  const local = center(model.border);
  const offset = await chainOffset(cdp, ref.chain);
  const point = { x: local.x + offset.x, y: local.y + offset.y };
  const view = await viewport(cdp);
  if (point.x < 0 || point.y < 0 || point.x >= view.width || point.y >= view.height) {
    throw new ControlError(`${what} の要素は表示範囲（${view.width}x${view.height}）の外にあり、出せなかった（${Math.round(point.x)},${Math.round(point.y)}）。`);
  }
  let target = await callOn(cdp, element, scripts.describe);
  const hit = await hitAt(cdp, element.session, local);
  // 当たった要素が別のフレームのものだと、同じワールドでないので比べられない。それは覆われているということ。
  if (hit && !(await callOn(cdp, element, scripts.contains, [hit]).catch(() => false))) {
    target += `（手前の ${await callOn(cdp, hit, scripts.describe)} が受ける）`;
  }
  const xs = [model.border[0], model.border[2], model.border[4], model.border[6]];
  const ys = [model.border[1], model.border[3], model.border[5], model.border[7]];
  const box = { x: Math.min(...xs) + offset.x, y: Math.min(...ys) + offset.y, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  return { point, target, box };
}

export async function hitAt(cdp: Cdp, session: string, at: Point): Promise<Handle | undefined> {
  try {
    const { backendNodeId } = await cdp.send('DOM.getNodeForLocation', { x: Math.round(at.x), y: Math.round(at.y), ignorePointerEventsNone: false }, session);
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId }, session);
    return { session, objectId: object.objectId };
  } catch {
    return undefined;
  }
}

/** 位置 x,y（ページの左上から）と、そこで事象を受ける要素。 */
export async function locatePoint(cdp: Cdp, point: Point): Promise<Located> {
  const view = await viewport(cdp);
  if (point.x < 0 || point.y < 0 || point.x >= view.width || point.y >= view.height) {
    throw new ControlError(`位置 ${point.x},${point.y} は表示範囲（${view.width}x${view.height}）の外。`);
  }
  const hit = await hitAt(cdp, '', point);
  const target = hit ? await callOn(cdp, hit, scripts.describe) : '(なにもない)';
  return { point, target, box: { x: point.x, y: point.y, width: 0, height: 0 }, hit };
}
