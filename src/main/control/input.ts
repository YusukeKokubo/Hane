// ページへ本物の入力（isTrusted が true）を渡す。マウスとキーは CDP の Input、wheel は webContents.sendInputEvent。
// どちらも窓に出ているページにしか効かない（裏のタブでは何も起きない）。
import { ClipboardItem, clipboard, type WebContents } from 'electron';
import type { Cdp } from './cdp.ts';
import type { Point } from './dom.ts';
import type { Modifier, PageKey, Stroke } from './keys.ts';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface ClickOptions {
  right: boolean;
  double: boolean;
  modifiers: Modifier[];
}

const modifierBits: Record<Modifier, number> = { alt: 1, control: 2, meta: 4, shift: 8 };

// マウスは CDP で送る。sendInputEvent は主フレームのウィジェットへ直に渡すので、別のプロセスの iframe に届かない。
export async function click(cdp: Cdp, x: number, y: number, options: ClickOptions): Promise<void> {
  const button = options.right ? 'right' : 'left';
  const modifiers = options.modifiers.reduce((bits, m) => bits | modifierBits[m], 0);
  const mouse = (type: string, clickCount: number) =>
    cdp.send('Input.dispatchMouseEvent', { type, x, y, button, buttons: type === 'mousePressed' ? (options.right ? 2 : 1) : 0, clickCount, modifiers });
  // ポインタが先にその位置へ来るので、ホバーで変わるページでも本物の操作と同じ順になる。
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
  for (const clickCount of options.double ? [1, 2] : [1]) {
    await mouse('mousePressed', clickCount);
    await mouse('mouseReleased', clickCount);
  }
  await sleep(30);
}

/** settle は、載せた後にページが描き直すのを待つ間（ミリ秒）。 */
export async function hover(cdp: Cdp, x: number, y: number, settle = 200): Promise<void> {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await sleep(settle);
}

/**
 * 押したまま from から to へ動かして離す。HTML5 のドラッグ＆ドロップは、Chromium が OS へ渡す前に CDP で横取りして
 * 落とす所へ届ける（そのままだと OS のドラッグになり、合成した入力では終わらない）。
 * ポインタの事象で動かすページ（並べ替えの部品など）は、動かす途中の事象で動く。
 */
export async function drag(cdp: Cdp, from: Point, to: Point): Promise<'html5' | 'pointer'> {
  const mouse = (type: string, at: Point, buttons: number) =>
    cdp.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
  let data: unknown;
  const off = cdp.on('Input.dragIntercepted', (params) => (data = params.data));
  await cdp.send('Input.setInterceptDrags', { enabled: true });
  try {
    await mouse('mouseMoved', from, 0);
    await mouse('mousePressed', from, 1);
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }, 1);
      await sleep(16);
    }
    if (data) {
      for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data });
    }
    await mouse('mouseReleased', to, 0);
  } finally {
    off();
    await cdp.send('Input.setInterceptDrags', { enabled: false }).catch(() => {});
  }
  await sleep(200);
  return data ? 'html5' : 'pointer';
}

/**
 * トラックパッドの wheel を 16ms おきに count 回送る。dx・dy はページの WheelEvent の deltaX・deltaY と同じ向き
 * （Chromium の入力の値は逆向きなので裏返す）。慣性の分はない。
 */
export async function wheel(wc: WebContents, x: number, y: number, dx: number, dy: number, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(x), y: Math.round(y), deltaX: -dx, deltaY: -dy, hasPreciseScrollingDeltas: true });
    await sleep(16);
  }
  // スクロールや移動が画面に出るのを待つ。
  await sleep(300);
}

/** mouse down・key down で押したままのボタンと修飾キー。ページ（webContents）ごと。 */
interface Held {
  at: Point;
  buttons: number;
  modifiers: Set<Modifier>;
}

const helds = new WeakMap<WebContents, Held>();

function heldOf(wc: WebContents): Held {
  let held = helds.get(wc);
  if (!held) helds.set(wc, (held = { at: { x: 0, y: 0 }, buttons: 0, modifiers: new Set() }));
  return held;
}

const buttonBits = { left: 1, right: 2 } as const;

/** 押したままの様子（mouse と key の返事に添える）。 */
export function heldText(wc: WebContents): string {
  const held = heldOf(wc);
  const parts = [
    ...(['left', 'right'] as const).filter((b) => held.buttons & buttonBits[b]).map((b) => `マウスの${b === 'left' ? '左' : '右'}ボタン`),
    ...[...held.modifiers].map((m) => ({ shift: 'shift', control: 'ctrl', alt: 'opt', meta: 'cmd' })[m]),
  ];
  return parts.length === 0 ? '押したままのものはない' : `押したまま: ${parts.join('、')}`;
}

/** ボタンを押したまま動かせるよう、押している間のボタンを mouseMoved にも付ける。to が省かれれば今の位置で。 */
export async function mouse(wc: WebContents, cdp: Cdp, action: 'move' | 'down' | 'up', to: Point | undefined, button: 'left' | 'right'): Promise<void> {
  const held = heldOf(wc);
  const modifiers = [...held.modifiers].reduce((bits, m) => bits | modifierBits[m], 0);
  if (to) {
    held.at = to;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to.x, y: to.y, buttons: held.buttons, modifiers, button: held.buttons ? (held.buttons & 1 ? 'left' : 'right') : 'none' });
  }
  if (action === 'down') held.buttons |= buttonBits[button];
  if (action === 'up') held.buttons &= ~buttonBits[button];
  if (action !== 'move') {
    await cdp.send('Input.dispatchMouseEvent', {
      type: action === 'down' ? 'mousePressed' : 'mouseReleased',
      x: held.at.x,
      y: held.at.y,
      button,
      buttons: held.buttons,
      clickCount: 1,
      modifiers,
    });
  }
  await sleep(30);
}

/** キーを押す・離す。修飾キーは離すまで、続く mouse の命令と key の命令に効く。 */
export async function holdKey(wc: WebContents, cdp: Cdp, action: 'down' | 'up', key: PageKey & { modifier?: Modifier }): Promise<void> {
  const held = heldOf(wc);
  if (key.modifier && action === 'down') held.modifiers.add(key.modifier);
  const modifiers = [...held.modifiers, ...key.modifiers].reduce((bits, m) => bits | modifierBits[m], 0);
  if (key.modifier && action === 'up') held.modifiers.delete(key.modifier);
  const common = { key: key.key, code: key.code, windowsVirtualKeyCode: key.windowsVirtualKeyCode, modifiers };
  wc.focus();
  if (action === 'down') {
    await cdp.send('Input.dispatchKeyEvent', { ...common, type: key.text === undefined ? 'rawKeyDown' : 'keyDown', text: key.text, unmodifiedText: key.text, commands: key.commands });
  } else {
    await cdp.send('Input.dispatchKeyEvent', { ...common, type: 'keyUp' });
  }
  await sleep(30);
}

async function sendKey(cdp: Cdp, key: PageKey): Promise<void> {
  const modifiers = key.modifiers.reduce((bits, m) => bits | modifierBits[m], 0);
  const common = { key: key.key, code: key.code, windowsVirtualKeyCode: key.windowsVirtualKeyCode, modifiers };
  // 字の入るキーは keyDown に text を付けると keypress と入力まで起きる。入らないキーは rawKeyDown。
  await cdp.send('Input.dispatchKeyEvent', {
    ...common,
    type: key.text === undefined ? 'rawKeyDown' : 'keyDown',
    text: key.text,
    unmodifiedText: key.text,
    commands: key.commands,
  });
  await cdp.send('Input.dispatchKeyEvent', { ...common, type: 'keyUp' });
}

/**
 * 同じページへの打ち込み（type・press・paste）は、フォーカスを移すところから一つずつ順に走らせる。
 * hanectl が時間切れで終わった後に次の命令が来ても、二つの命令の文字が混ざらないように。
 */
const typing = new WeakMap<WebContents, Promise<unknown>>();

export function exclusive<T>(wc: WebContents, body: () => Promise<T>): Promise<T> {
  const previous = typing.get(wc) ?? Promise.resolve();
  const run = previous.then(body, body);
  typing.set(wc, run.catch(() => {}));
  return run;
}

export interface StrokeOptions {
  /** 立ったら、次のキーの前で止める（hanectl が答えを待たずに終わったとき）。 */
  signal?: AbortSignal;
  /** キーを一つ送るたびに呼び、入力欄からフォーカスが外れていれば止める理由を返す。 */
  check?: () => Promise<string | undefined>;
}

export interface StrokeResult {
  /** 送り終えた文字数。 */
  sent: number;
  /** 途中で止めたなら、その理由。 */
  stopped?: string;
}

/**
 * キーを順に送る。キーで打てない字（日本語など）は insertText で入れる。
 * どちらも CDP で送る。sendInputEvent のキーは別のプロセスの iframe に届かず、webContents.insertText はその iframe を落とした。
 */
export async function sendStrokes(wc: WebContents, cdp: Cdp, strokes: Stroke[], options: StrokeOptions = {}): Promise<StrokeResult> {
  wc.focus();
  let sent = 0;
  for (const stroke of strokes) {
    if (options.signal?.aborted) return { sent, stopped: 'hanectl が答えを待たずに終わった' };
    if (wc.isDestroyed()) return { sent, stopped: 'ページが閉じた' };
    if (stroke.kind === 'key') await sendKey(cdp, stroke.key);
    else await cdp.send('Input.insertText', { text: stroke.text });
    sent += stroke.kind === 'key' ? 1 : [...stroke.text].length;
    await sleep(30);
    const stopped = await options.check?.();
    if (stopped && sent < strokeLength(strokes)) return { sent, stopped };
  }
  // スクロールやタブの移動が画面に出るのを待つ。
  await sleep(300);
  return { sent };
}

export function strokeLength(strokes: Stroke[]): number {
  return strokes.reduce((n, s) => n + (s.kind === 'key' ? 1 : [...s.text].length), 0);
}

/**
 * OS のクリップボードを通して貼り付ける（⌘V）。ページには本物の paste イベントが届く。
 * クリップボードは持ち主のものと共有なので、貼ったら元に戻す。戻せない形式があれば、その名前を返す。
 */
export async function paste(wc: WebContents, cdp: Cdp, text: string, pasteKey: PageKey): Promise<string[]> {
  const { saved, lost } = await saveClipboard();
  try {
    await clipboard.writeText(text);
    wc.focus();
    await sendKey(cdp, pasteKey);
    await sleep(100);
  } finally {
    if (saved.length === 0) clipboard.clear();
    else await clipboard.write(saved).catch(() => lost.push('すべての形式'));
  }
  await sleep(200);
  return lost;
}

/** 今のクリップボードの中身を、書き換えた後でも書き戻せる形で読む。読めなかった形式の名前も返す。 */
async function saveClipboard(): Promise<{ saved: ClipboardItem[]; lost: string[] }> {
  const saved: ClipboardItem[] = [];
  const lost: string[] = [];
  for (const item of await clipboard.read()) {
    const data: Record<string, string | Blob | Electron.ClipboardBookmark> = {};
    for (const type of item.types) {
      try {
        data[type] = await item.getType(type);
      } catch {
        lost.push(type);
      }
    }
    if (Object.keys(data).length > 0) saved.push(new ClipboardItem(data));
  }
  return { saved, lost };
}
