import { useEffect, useRef, useState } from 'react';
import type { Suggestion } from '../shared/history.ts';
import { useOverlay } from './useOverlay.ts';

/**
 * 打っている間は打った字を、そうでなければ選んでいるタブの URL を出す。打つと、履歴からの候補を下に並べる。
 * 打った続きとして補える候補が先頭にあるときは、はじめからそれを選んでおく（Return でそのページへ移る）。
 * 文字を消しているときは補わない。消した字がすぐ戻ってきてしまうため。
 */
export function AddressBar({
  url,
  tabId,
  focusRequest,
  suggestions,
}: {
  url: string;
  tabId?: string;
  focusRequest: number;
  suggestions?: { seq: number; items: Suggestion[] };
}) {
  const [draft, setDraft] = useState<string>();
  const [focused, setFocused] = useState(false);
  /** 一覧を閉じた（Esc）。次に打つまで出さない。 */
  const [dismissed, setDismissed] = useState(false);
  const [picked, setPicked] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const autoSelect = useRef(true);

  // 今の打ちかけの答えだけを使う。
  const items = draft !== undefined && suggestions?.seq === seq.current ? suggestions.items : [];
  const open = focused && !dismissed && items.length > 0;
  useOverlay(open);

  // 答えが届いたら、補える先頭を選んでおく。
  useEffect(() => {
    setPicked(autoSelect.current && items[0]?.completion ? 0 : -1);
  }, [suggestions]);

  // タブを替えたら打ちかけは捨てる。
  useEffect(() => setDraft(undefined), [tabId]);
  useEffect(() => {
    if (focusRequest === 0) return;
    input.current?.focus();
    input.current?.select();
  }, [focusRequest]);

  const go = (text: string) => {
    window.hane.send({ type: 'navigate', text });
    setDraft(undefined);
    input.current?.blur();
  };

  return (
    <form
      className="address"
      onSubmit={(e) => {
        e.preventDefault();
        const chosen = open ? items[picked] : undefined;
        if (chosen) go(chosen.url);
        else if (draft?.trim()) go(draft);
        else setDraft(undefined);
      }}
    >
      <input
        ref={input}
        value={draft ?? url}
        placeholder="検索または URL"
        spellCheck={false}
        onChange={(e) => {
          const text = e.target.value;
          autoSelect.current = text.length > (draft ?? '').length;
          setDraft(text);
          setDismissed(false);
          seq.current += 1;
          window.hane.send({ type: 'suggest', text, seq: seq.current });
        }}
        onFocus={(e) => {
          setFocused(true);
          e.target.select();
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            if (open) {
              setDismissed(true);
              return;
            }
            setDraft(undefined);
            e.currentTarget.blur();
          } else if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            // 端から先は「選んでいない」（打った字のまま）に戻る。
            setPicked((p) => {
              const next = p + step;
              return next < -1 ? items.length - 1 : next >= items.length ? -1 : next;
            });
          }
        }}
      />
      {open && (
        <ul className="suggestions" onMouseDown={(e) => e.preventDefault()}>
          {items.map((item, i) => (
            <li key={item.url} className={i === picked ? 'picked' : undefined} onMouseEnter={() => setPicked(i)} onClick={() => go(item.url)}>
              <span className="title">{item.title || item.url}</span>
              <span className="url">{item.url}</span>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
