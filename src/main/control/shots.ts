// screenshot の --annotate（snapshot の番号を画像に描く）と --compare（前の画像と画素で比べる）。
import { nativeImage } from 'electron';
import fs from 'node:fs';
import { diffImages } from '../../shared/imageDiff.ts';
import { ControlError } from './args.ts';
import type { Cdp } from './cdp.ts';
import { chainOffset, currentRefs, frameByLabel, runIn, sessionOf, takeSnapshot } from './dom.ts';

export interface Label {
  number: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 番号の要素のうち、表示範囲に見えているものの箱（ページの左上から、CSS の画素）。スクロールはしない。 */
async function visibleLabels(cdp: Cdp): Promise<{ labels: Label[]; note: string }> {
  let refs = await currentRefs(cdp);
  let note = '';
  if (!refs) {
    refs = (await takeSnapshot(cdp, 300)).refs;
    note = '（snapshot を取っていないか、その後にページが移ったので、番号を振り直した）';
  }
  const view = (await cdp.send('Page.getLayoutMetrics')).cssLayoutViewport;
  const offsets = new Map<string, Promise<{ x: number; y: number }>>();
  const labels = await Promise.all(
    refs.map(async (ref, i): Promise<Label | undefined> => {
      try {
        const key = ref.chain.join(' ');
        if (!offsets.has(key)) offsets.set(key, chainOffset(cdp, ref.chain));
        const offset = await offsets.get(key)!;
        const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: ref.backendNodeId }, sessionOf(cdp, ref.chain));
        const xs = [0, 2, 4, 6].map((k) => model.border[k] + offset.x);
        const ys = [1, 3, 5, 7].map((k) => model.border[k] + offset.y);
        const box = { number: i + 1, x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
        const inside = box.width > 0 && box.height > 0 && box.x < view.clientWidth && box.y < view.clientHeight && box.x + box.width > 0 && box.y + box.height > 0;
        return inside ? box : undefined;
      } catch {
        return undefined;
      }
    }),
  );
  return { labels: labels.filter((l) => l !== undefined), note };
}

// 主フレームの文書に、ページのスタイルが効かない shadow root の層を重ねる。撮ったらすぐ外す。
const drawLabels = String.raw`const host = document.createElement('hane-annotate');
host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:block';
const root = host.attachShadow({ mode: 'closed' });
for (const l of labels) {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;box-sizing:border-box;border:1px solid rgba(230,0,60,.8)';
  Object.assign(box.style, { left: l.x + 'px', top: l.y + 'px', width: l.width + 'px', height: l.height + 'px' });
  const tag = document.createElement('div');
  tag.textContent = l.number;
  tag.style.cssText = 'position:fixed;background:#e6003c;color:#fff;font:bold 11px/13px -apple-system,sans-serif;padding:0 3px;border-radius:3px';
  Object.assign(tag.style, { left: Math.max(0, l.x - 1) + 'px', top: Math.max(0, l.y - 14) + 'px' });
  root.append(box, tag);
}
document.documentElement.append(host);
await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));`;

const removeLabels = "document.querySelector('hane-annotate')?.remove();";

/** 番号を重ねた状態で撮る。 */
export async function withLabels<T>(cdp: Cdp, shoot: () => Promise<T>): Promise<{ result: T; count: number; note: string }> {
  const { labels, note } = await visibleLabels(cdp);
  const frame = await frameByLabel(cdp, undefined);
  await runIn(cdp, frame, drawLabels, { labels });
  try {
    return { result: await shoot(), count: labels.length, note };
  } finally {
    await runIn(cdp, frame, removeLabels).catch(() => {});
  }
}

/** 前に撮った画像と比べ、違う所を赤く塗った画像を書き出して、違いを文にする。 */
export function compareText(baseline: string, png: Buffer, file: string): string {
  if (!fs.existsSync(baseline)) throw new ControlError(`比べる画像がない: ${baseline}`);
  const before = nativeImage.createFromPath(baseline);
  if (before.isEmpty()) throw new ControlError(`比べる画像を読めない: ${baseline}`);
  const after = nativeImage.createFromBuffer(png);
  const a = before.getSize();
  const b = after.getSize();
  const diff = diffImages({ data: before.toBitmap(), ...a }, { data: after.toBitmap(), ...b });
  const sizes = a.width === b.width && a.height === b.height ? '' : `大きさが違う（前 ${a.width}x${a.height}、今 ${b.width}x${b.height}）。`;
  if (diff.differing === 0) return `${baseline} と比べて違う画素はない`;
  const out = file.replace(/(\.png)?$/i, '.diff.png');
  fs.writeFileSync(out, nativeImage.createFromBitmap(Buffer.from(diff.image.data), { width: diff.image.width, height: diff.image.height }).toPNG());
  const percent = ((diff.differing / diff.total) * 100).toFixed(2);
  const box = diff.box ? `、範囲は ${diff.box.x},${diff.box.y} から ${diff.box.width}x${diff.box.height}` : '';
  return `${sizes}${baseline} と比べて違う画素 ${diff.differing} 個（${percent}%）${box}。違う所を赤く塗った画像: ${out}`;
}
