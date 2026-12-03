// 1Password で入れる鍵のボタン。待っている間は回り、候補が複数のときの一覧と、入れられなかったときの理由をここから出す。
import { useEffect, useState } from 'react';
import type { PasswordFillView } from '../shared/protocol.ts';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function PasswordFillButton({ fill, enabled }: { fill: PasswordFillView; enabled: boolean }) {
  const showsPanel = fill.kind === 'choosing' || fill.kind === 'failed';

  // 一覧はページの上に重なるので、出している間は画面をページより手前に出してもらう。
  useEffect(() => {
    send({ type: 'overlay', on: showsPanel });
  }, [showsPanel]);

  return (
    <div className="password-fill">
      {fill.kind === 'working' ? (
        <span className="spinner" title="1Password に尋ねています" />
      ) : (
        <button title="1Password のログインを入れる (⌘\)" disabled={!enabled} onClick={() => send({ type: 'passwordFill' })}>
          🔑
        </button>
      )}
      {showsPanel && (
        <>
          <div className="backdrop" onMouseDown={() => send({ type: 'passwordDismiss' })} />
          {fill.kind === 'choosing' ? <Choices items={fill.items} /> : <Failure message={fill.message} />}
        </>
      )}
    </div>
  );
}

function Choices({ items }: { items: { id: string; title: string; detail: string }[] }) {
  const [selected, setSelected] = useState(0);
  // 矢印キーで選び、Return で入れる。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') setSelected((n) => Math.min(n + 1, items.length - 1));
      else if (e.key === 'ArrowUp') setSelected((n) => Math.max(n - 1, 0));
      else if (e.key === 'Enter') send({ type: 'passwordChoose', id: items[selected]!.id });
      else if (e.key === 'Escape') send({ type: 'passwordDismiss' });
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, selected]);
  // 一覧を出したら、画面にキーが届くようにしてもらう。
  useEffect(() => window.focus(), []);

  return (
    <div className="password-panel choices">
      {items.map((item, i) => (
        <button
          key={item.id}
          className={i === selected ? 'selected' : ''}
          onMouseEnter={() => setSelected(i)}
          onClick={() => send({ type: 'passwordChoose', id: item.id })}
        >
          <span>{item.title}</span>
          {item.detail && <span className="detail">{item.detail}</span>}
        </button>
      ))}
    </div>
  );
}

function Failure({ message }: { message: string }) {
  return (
    <div className="password-panel failure">
      <p>{message}</p>
      <button autoFocus onClick={() => send({ type: 'passwordDismiss' })}>
        OK
      </button>
    </div>
  );
}
