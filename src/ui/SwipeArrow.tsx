// 払って戻る・進むで移ったとき、ページの端から矢印をのぞかせる。払う操作は一度に届くだけで途中の量が分からないので、
// 移るのと同時に出して引っ込める。
import { useOverlay } from './useOverlay.ts';

export function SwipeArrow(props: { direction: 'back' | 'forward'; onDone: () => void }) {
  // ページの上に描くので、出している間は画面を手前に出してもらう。
  useOverlay(() => true);
  return (
    <div class={['swipe-arrow', props.direction]} aria-hidden="true" onAnimationEnd={() => props.onDone()}>
      {props.direction === 'back' ? '‹' : '›'}
    </div>
  );
}
