import { createEffect, createMemo, createSignal, For } from 'solid-js';
import {
  Autocomplete,
  AutocompleteContent,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  createAutocompleteController,
} from '@ui-sdk/solid/autocomplete';
import type { Suggestion } from '../shared/history.ts';
import { useOverlay } from './useOverlay.ts';

/**
 * 打っている間は打った字を、そうでなければ選んでいるタブの URL を出す。打つと、履歴からの候補を下に並べる。
 * 打った続きとして補える候補が先頭にあるときは、はじめからそれを選んでおく（Return でそのページへ移る）。
 * 文字を消しているときは補わない。消した字がすぐ戻ってきてしまうため。
 * 候補の一覧のキー操作と読み上げは ui-sdk の Autocomplete に任せ、候補選びは本体がする（ここでは絞らない）。
 */
export function AddressBar(props: { url: string; tabId?: string; focusRequest: number; suggestions?: { seq: number; items: Suggestion[] } }) {
  let input!: HTMLInputElement;
  /** 打ちかけの字。タブを替えたら捨てる。 */
  const [draft, setDraft] = createSignal<string | undefined>(() => {
    void props.tabId;
    return undefined;
  });
  const [focused, setFocused] = createSignal(false);
  /** 一覧を閉じた（Esc や外を押した）。次に打つまで出さない。 */
  const [dismissed, setDismissed] = createSignal(false);
  const [seq, setSeq] = createSignal(0);
  const [growing, setGrowing] = createSignal(true);

  // 今の打ちかけの答えだけを使う。
  const items = createMemo(() => (draft() !== undefined && props.suggestions?.seq === seq() ? props.suggestions.items : []));
  const open = createMemo(() => focused() && !dismissed() && items().length > 0);
  useOverlay(open);

  // 候補は打ったあとで本体から届くので、autoHighlight（打った瞬間に先頭を選ぶ）では間に合わない。届いて一覧が出てから選ぶ。
  const list = createAutocompleteController();
  createEffect(
    () => (open() && growing() ? items()[0] : undefined),
    (first) => {
      if (!first?.completion) return;
      // 描いた直後はまだ ui-sdk が候補を数えていないので、次の描画を待ってから選ぶ。
      const frame = requestAnimationFrame(() => list.highlight(first.url));
      return () => cancelAnimationFrame(frame);
    },
  );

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
    <div class="address">
      <Autocomplete
        value={draft() ?? props.url}
        onValueChange={(text, details) => {
          // 候補を選んだら（Return でもクリックでも）そのページへ移る。
          if (details.reason === 'item-press') return go(details.item?.value ?? text);
          if (details.reason !== 'input-change') return;
          const next = seq() + 1;
          setGrowing(text.length > (draft() ?? '').length);
          setDraft(text);
          setDismissed(false);
          setSeq(next);
          window.hane.send({ type: 'suggest', text, seq: next });
        }}
        open={open()}
        onOpenChange={(next) => {
          if (!next) setDismissed(true);
        }}
        filter={false}
        controller={list}
        onSubmit={(text, details) => {
          // 候補を選ばずに Return を押したときだけ来る。
          details.event?.preventDefault();
          if (text.trim() && draft() !== undefined) go(text);
          else setDraft(undefined);
        }}
      >
        <AutocompleteInput
          ref={input}
          aria-label="検索または URL"
          placeholder="検索または URL"
          spellcheck={false}
          onFocus={(e) => {
            setFocused(true);
            e.currentTarget.select();
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            // 一覧を閉じたあとの Esc は、打ちかけを捨てて離れる。
            if (e.key === 'Escape' && !open()) {
              setDraft(undefined);
              e.currentTarget.blur();
            }
          }}
        />
        <AutocompleteContent class="suggestions" side="bottom" align="start" sideOffset={4}>
          <AutocompleteList>
            <For each={items()}>
              {(item) => (
                <AutocompleteItem class="suggestion" value={item.url} label={item.url}>
                  <span class="title">{item.title || item.url}</span>
                  <span class="url">{item.url}</span>
                </AutocompleteItem>
              )}
            </For>
          </AutocompleteList>
        </AutocompleteContent>
      </Autocomplete>
    </div>
  );
}
