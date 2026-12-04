// トラックパッドを横に払って戻る・進む。決まりは src/shared/swipe.ts。
//
// ページが横にスクロールできるかや wheel を止めたかを知っているのはページだけなので、wheel はここ（isolated world）で拾い、
// 移るのだけ本体に頼む。合成された wheel（isTrusted でないもの）は無視する。ページが勝手に戻れないようにするため。
import { ipcRenderer } from 'electron';
import { SwipeTracker, swipeChannel, swipeLimits, type SwipeDirection } from '../shared/swipe.ts';

function main(): void {
  const tracker = new SwipeTracker();
  // 払って移った直後なら、読み込まれる前から続いている慣性をこのページで拾わない。答えはすぐ返る。
  void ipcRenderer.invoke(swipeChannel.hello).then(
    (justSwiped: unknown) => {
      if (justSwiped === true) tracker.ignoreCurrent(performance.now());
    },
    () => {},
  );

  addEventListener(
    'wheel',
    (event) => {
      if (!event.isTrusted) return;
      // ページの listener はこちらより後に走るので、止めたか（defaultPrevented）は配り終わってから見る。
      // 道筋は配り終わると空になるので、先に控える。
      const path = event.composedPath();
      setTimeout(() => handle(event, path), 0);
    },
    { passive: true },
  );
  function handle(event: WheelEvent, path: EventTarget[]): void {
    // ピンチは ctrlKey つきの wheel で届く。修飾キーつきのマウスのホイールも払う操作にしない。
    const modified = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
    const step = tracker.wheel({
      dx: event.deltaX,
      dy: event.deltaY,
      time: event.timeStamp,
      consumed: () => modified || event.defaultPrevented || pageScrolls(path, event.deltaX < 0 ? -1 : 1),
    });
    switch (step.kind) {
      case 'none':
        indicator.hide();
        break;
      case 'progress':
        indicator.show(step.direction, step.ratio);
        break;
      case 'navigate':
        indicator.hide();
        ipcRenderer.send(swipeChannel.navigate, step.direction);
        break;
    }
  }

  // 戻る・進むで離れたページは、裏に残したまま後でそのまま戻ってくることがある。
  addEventListener('pagehide', () => indicator.hide());
}

/** wheel を受けた所から外へたどり、その向きにまだ横へスクロールできる箱があるか。 */
function pageScrolls(path: EventTarget[], sign: -1 | 1): boolean {
  const root = document.scrollingElement ?? document.documentElement;
  for (const target of path) {
    if (!(target instanceof Element)) continue;
    const room = target.scrollWidth - target.clientWidth;
    if (room <= 1) continue;
    const left = Math.abs(target.scrollLeft);
    const hasRoom = sign < 0 ? left > 0.5 : left < room - 0.5;
    if (!hasRoom) continue;
    if (target === root) {
      const blocked = (e: Element | null) => e !== null && /hidden|clip/.test(getComputedStyle(e).overflowX);
      if (!blocked(document.documentElement) && !blocked(document.body)) return true;
      continue;
    }
    if (/auto|scroll|overlay/.test(getComputedStyle(target).overflowX)) return true;
  }
  return false;
}

/** ページの端に出す矢印。払っている間だけ置き、ページの DOM に残さない。 */
const indicator = (() => {
  const size = 40;
  let host: HTMLElement | undefined;
  let mark: HTMLElement | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const hide = () => {
    clearTimeout(hideTimer);
    hideTimer = undefined;
    host?.remove();
  };

  const show = (direction: SwipeDirection, ratio: number) => {
    if (!host || !mark) {
      host = document.createElement('div');
      // ページの CSS が届かないよう、閉じたシャドウ DOM の中に描く。
      const shadow = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = `
        :host { all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }
        div { position: absolute; top: calc(50% - ${size / 2}px); width: ${size}px; height: ${size}px; border-radius: 50%;
              display: grid; place-items: center; font: 600 22px -apple-system, sans-serif; color: white;
              background: rgb(60 60 67 / 0.8); box-shadow: 0 1px 4px rgb(0 0 0 / 0.3); }
      `;
      mark = document.createElement('div');
      shadow.append(style, mark);
    }
    if (!host.isConnected) document.documentElement.append(host);
    const back = direction === 'back';
    mark.textContent = back ? '←' : '→';
    // 端の外から入ってきて、届く手前で止まる。届くまでは薄く出す。
    const offset = -size + ratio * (size + 16);
    mark.style.left = back ? `${offset}px` : '';
    mark.style.right = back ? '' : `${offset}px`;
    mark.style.opacity = String(0.3 + ratio * 0.7);
    // 指を離して wheel が止まったら消す（届かずに終わった払い）。
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, swipeLimits.gap);
  };

  return { show, hide };
})();

// iframe の中の wheel はトップのページに届かないので、iframe の上で払っても移らない。頼みの出どころの確かめを簡単にするため、それでよしとする。
if (process.isMainFrame) main();
