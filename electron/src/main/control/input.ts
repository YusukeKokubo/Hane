// ページへ本物の入力（isTrusted が true）を渡す。webContents.sendInputEvent を使う。
import type { WebContents } from 'electron';
import type { Modifier, PageKey, Stroke } from './keys.ts';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function click(wc: WebContents, x: number, y: number, options: { right: boolean; modifiers: Modifier[] }): Promise<void> {
  const at = { x: Math.round(x), y: Math.round(y), modifiers: options.modifiers };
  const button = options.right ? 'right' : 'left';
  // ポインタが先にその位置へ来るので、ホバーで変わるページでも本物の操作と同じ順になる。
  wc.sendInputEvent({ type: 'mouseMove', ...at });
  wc.sendInputEvent({ type: 'mouseDown', button, clickCount: 1, ...at });
  wc.sendInputEvent({ type: 'mouseUp', button, clickCount: 1, ...at });
  await sleep(30);
}

export async function hover(wc: WebContents, x: number, y: number): Promise<void> {
  wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
  await sleep(200);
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

function sendKey(wc: WebContents, key: PageKey): void {
  const { keyCode, modifiers, text } = key;
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (text !== undefined) wc.sendInputEvent({ type: 'char', keyCode: text, modifiers });
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

/** キーを順に送る。フォーカスをページへ移してから。 */
export async function sendStrokes(wc: WebContents, strokes: Stroke[]): Promise<void> {
  wc.focus();
  for (const stroke of strokes) {
    if (stroke.kind === 'key') sendKey(wc, stroke.key);
    else await wc.insertText(stroke.text);
    await sleep(30);
  }
  // スクロールやタブの移動が画面に出るのを待つ。
  await sleep(300);
}
