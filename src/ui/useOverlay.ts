import { createEffect } from 'solid-js';

// 重なるものはいくつも同時に出入りする（一覧を閉じて名前の欄を出す、など）。片付けと出す順は決まっていないので、
// 本体へは数が 0 から増えたときと 0 に戻ったときだけ知らせる。
let open = 0;

/** ページの上に重なるもの（一覧やポップオーバー）を出している間、画面をページより手前に出してもらう。 */
export function useOverlay(shown: () => boolean): void {
  createEffect(shown, (on) => {
    if (!on) return;
    if (open++ === 0) window.hane.send({ type: 'overlay', on: true });
    return () => {
      if (--open === 0) window.hane.send({ type: 'overlay', on: false });
    };
  });
}
