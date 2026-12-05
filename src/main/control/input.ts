// ページへ本物の入力（isTrusted が true）を渡す。マウスとキーは CDP の Input、wheel は webContents.sendInputEvent。
// どちらも窓に出ているページにしか効かない（裏のタブでは何も起きない）。
import type { WebContents } from 'electron';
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
 * キーを順に送る。キーで打てない字（日本語など）は insertText で入れる。
 * どちらも CDP で送る。sendInputEvent のキーは別のプロセスの iframe に届かず、webContents.insertText はその iframe を落とした。
 */
export async function sendStrokes(wc: WebContents, cdp: Cdp, strokes: Stroke[]): Promise<void> {
  wc.focus();
  for (const stroke of strokes) {
    if (stroke.kind === 'key') await sendKey(cdp, stroke.key);
    else await cdp.send('Input.insertText', { text: stroke.text });
    await sleep(30);
  }
  // スクロールやタブの移動が画面に出るのを待つ。
  await sleep(300);
}
