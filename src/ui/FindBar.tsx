// ページ内検索の帯（⌘F）。探す字と見つけた数の正本は本体が持ち、ここは打った字を送って結果を出すだけ。
import { createEffect } from 'solid-js';
import type { UiState } from '../shared/protocol.ts';

export function FindBar(props: { find: UiState['find']; focusRequest: number; textRequest?: { text: string } }) {
  let input!: HTMLInputElement;

  createEffect(
    () => props.focusRequest,
    (n) => {
      if (n === 0) return;
      input.focus();
      input.select();
    },
  );
  // 欄の字は状態の写しから毎回は入れない。打っている間に入れると、遅れて届いた前の字で打ちかけを上書きしてしまう。
  // 入れるのは、帯を出したときと、本体が字を替えたと知らせてきたとき（⌘E）だけ。
  createEffect(
    () => props.textRequest,
    (request) => {
      if (request) input.value = request.text;
    },
  );

  const status = () => {
    const f = props.find;
    if (!f.text) return '';
    if (f.matches === 0) return '見つかりません';
    return `${f.active} / ${f.matches}`;
  };

  return (
    <div class="findbar">
      <input
        ref={(el) => {
          input = el;
          el.value = props.find.text;
        }}
        aria-label="ページ内を検索"
        placeholder="ページ内を検索"
        onInput={(e) => window.hane.send({ type: 'find', text: e.currentTarget.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            window.hane.send({ type: 'findNext', forward: !e.shiftKey });
          } else if (e.key === 'Escape') {
            e.preventDefault();
            window.hane.send({ type: 'findClose' });
          }
        }}
      />
      <span class="find-status" aria-live="polite">
        {status()}
      </span>
      <button title="前を検索 (⇧⌘G)" disabled={props.find.matches === 0} onClick={() => window.hane.send({ type: 'findNext', forward: false })}>
        ‹
      </button>
      <button title="次を検索 (⌘G)" disabled={props.find.matches === 0} onClick={() => window.hane.send({ type: 'findNext', forward: true })}>
        ›
      </button>
      <button class="find-done" onClick={() => window.hane.send({ type: 'findClose' })}>
        完了
      </button>
    </div>
  );
}
