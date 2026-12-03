import { useEffect, useRef, useState } from 'react';

/** 打っている間は打った字を、そうでなければ選んでいるタブの URL を出す。 */
export function AddressBar({ url, tabId, focusRequest }: { url: string; tabId?: string; focusRequest: number }) {
  const [draft, setDraft] = useState<string>();
  const input = useRef<HTMLInputElement>(null);

  // タブを替えたら打ちかけは捨てる。
  useEffect(() => setDraft(undefined), [tabId]);
  useEffect(() => {
    if (focusRequest === 0) return;
    input.current?.focus();
    input.current?.select();
  }, [focusRequest]);

  return (
    <form
      className="address"
      onSubmit={(e) => {
        e.preventDefault();
        if (draft?.trim()) window.hane.send({ type: 'navigate', text: draft });
        setDraft(undefined);
        input.current?.blur();
      }}
    >
      <input
        ref={input}
        value={draft ?? url}
        placeholder="検索または URL"
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setDraft(undefined);
            e.currentTarget.blur();
          }
        }}
      />
    </form>
  );
}
