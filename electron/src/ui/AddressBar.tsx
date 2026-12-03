import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import type { Suggestion } from '../shared/history.ts';
import { useOverlay } from './useOverlay.ts';

/**
 * 打っている間は打った字を、そうでなければ選んでいるタブの URL を出す。打つと、履歴からの候補を下に並べる。
 * 打った続きとして補える候補が先頭にあるときは、はじめからそれを選んでおく（Return でそのページへ移る）。
 * 文字を消しているときは補わない。消した字がすぐ戻ってきてしまうため。
 */
export function AddressBar(props: { url: string; tabId?: string; focusRequest: number; suggestions?: { seq: number; items: Suggestion[] } }) {
  let input!: HTMLInputElement;
  /** 打ちかけの字。タブを替えたら捨てる。 */
  const [draft, setDraft] = createSignal<string | undefined>(() => {
    void props.tabId;
    return undefined;
  });
  const [focused, setFocused] = createSignal(false);
  /** 一覧を閉じた（Esc）。次に打つまで出さない。 */
  const [dismissed, setDismissed] = createSignal(false);
  const [seq, setSeq] = createSignal(0);
  let autoSelect = true;

  // 今の打ちかけの答えだけを使う。
  const items = createMemo(() => (draft() !== undefined && props.suggestions?.seq === seq() ? props.suggestions.items : []));
  const open = createMemo(() => focused() && !dismissed() && items().length > 0);
  useOverlay(open);

  // 答えが届いたら、補える先頭を選んでおく。矢印やマウスで選び直せる。
  const [picked, setPicked] = createSignal<number>(() => (autoSelect && items()[0]?.completion ? 0 : -1));

  createEffect(
    () => props.focusRequest,
    (n) => {
      if (n === 0) return;
      input.focus();
      input.select();
    },
  );

  const go = (text: string) => {
    window.hane.send({ type: 'navigate', text });
    setDraft(undefined);
    input.blur();
  };

  return (
    <form
      class="address"
      onSubmit={(e) => {
        e.preventDefault();
        const chosen = open() ? items()[picked()] : undefined;
        if (chosen) go(chosen.url);
        else if (draft()?.trim()) go(draft()!);
        else setDraft(undefined);
      }}
    >
      <input
        ref={input}
        value={draft() ?? props.url}
        placeholder="検索または URL"
        spellcheck={false}
        onInput={(e) => {
          const text = e.currentTarget.value;
          autoSelect = text.length > (draft() ?? '').length;
          const next = seq() + 1;
          setDraft(text);
          setDismissed(false);
          setSeq(next);
          window.hane.send({ type: 'suggest', text, seq: next });
        }}
        onFocus={(e) => {
          setFocused(true);
          e.currentTarget.select();
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            if (open()) {
              setDismissed(true);
              return;
            }
            setDraft(undefined);
            e.currentTarget.blur();
          } else if (open() && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            const count = items().length;
            // 端から先は「選んでいない」（打った字のまま）に戻る。
            setPicked((p) => {
              const next = p + step;
              return next < -1 ? count - 1 : next >= count ? -1 : next;
            });
          }
        }}
      />
      <Show when={open()}>
        <ul class="suggestions" onMouseDown={(e) => e.preventDefault()}>
          <For each={items()}>
            {(item, i) => (
              <li class={{ picked: i() === picked() }} onMouseEnter={() => setPicked(i())} onClick={() => go(item.url)}>
                <span class="title">{item.title || item.url}</span>
                <span class="url">{item.url}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </form>
  );
}
