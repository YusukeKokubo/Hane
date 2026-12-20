// 二枚の画像の画素を比べる。screenshot --compare で、前に撮った画像との違いを数と範囲で返し、違う所を赤く塗った画像を作る。
// 画素は 4 バイト（nativeImage の toBitmap と同じ BGRA の並び）。

export interface Bitmap {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface ImageDiff {
  /** 違う画素の数。大きさが違えば、重ならない所も違うとして数える。 */
  differing: number;
  total: number;
  /** 違う画素をすべて囲む箱。違いがなければ undefined。 */
  box?: { x: number; y: number; width: number; height: number };
  /** 新しい画像を薄くし、違う画素を赤く塗った画像（新しい画像の大きさ、BGRA）。 */
  image: Bitmap;
}

/** どれかの色の差がこれを超えた画素を、違うとみなす（文字のにじみで出る小さな差は数えない）。 */
const threshold = 32;

export function diffImages(before: Bitmap, after: Bitmap): ImageDiff {
  const { width, height } = after;
  const out = new Uint8Array(width * height * 4);
  let differing = 0;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      let changed = x >= before.width || y >= before.height;
      if (!changed) {
        const j = (y * before.width + x) * 4;
        for (let c = 0; c < 3 && !changed; c++) changed = Math.abs(after.data[i + c]! - before.data[j + c]!) > threshold;
      }
      if (changed) {
        differing++;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
        out.set([0, 0, 255, 255], i);
      } else {
        // 灰色にして白へ寄せ、赤い所を目立たせる。
        const gray = (after.data[i]! + after.data[i + 1]! + after.data[i + 2]!) / 3;
        const light = Math.round(gray * 0.3 + 255 * 0.7);
        out.set([light, light, light, 255], i);
      }
    }
  }
  // 古い画像のほうが大きければ、新しい画像からはみ出た所も違いとして数える（箱には入れない）。
  const outside = before.width * before.height - Math.min(before.width, width) * Math.min(before.height, height);
  differing += outside;
  const total = Math.max(width * height, before.width * before.height);
  const box = right < 0 ? undefined : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
  return { differing, total, box, image: { data: out, width, height } };
}
