// 1Password で入れる鍵のボタン。待っている間は回り、候補が複数のときの一覧と、入れられなかったときの理由をここから出す。
import { createMemo, createSignal, For, Match, onSettled, Show, Switch } from 'solid-js';
import type { PasswordFillView } from '../shared/protocol.ts';
import { useOverlay } from './useOverlay.ts';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function PasswordFillButton(props: { fill: PasswordFillView; enabled: boolean }) {
  const showsPanel = createMemo(() => props.fill.kind === 'choosing' || props.fill.kind === 'failed');

  // 一覧はページの上に重なるので、出している間は画面をページより手前に出してもらう。
  useOverlay(showsPanel);

  return (
    <div class="password-fill">
      <Show
        when={props.fill.kind === 'working'}
        fallback={
          <button title="1Password のログインを入れる (⌘\)" disabled={!props.enabled} onClick={() => send({ type: 'passwordFill' })}>
            🔑
          </button>
        }
      >
        <span class="spinner" title="1Password に尋ねています" />
      </Show>
      <Show when={showsPanel()}>
        <div class="backdrop" onMouseDown={() => send({ type: 'passwordDismiss' })} />
        <Switch>
          <Match when={props.fill.kind === 'choosing' && props.fill}>{(fill) => <Choices items={fill().items} />}</Match>
          <Match when={props.fill.kind === 'failed' && props.fill}>{(fill) => <Failure message={fill().message} />}</Match>
        </Switch>
      </Show>
    </div>
  );
}

function Choices(props: { items: { id: string; title: string; detail: string }[] }) {
  const [selected, setSelected] = createSignal(0);
  onSettled(() => {
    // 矢印キーで選び、Return で入れる。
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') setSelected((n) => Math.min(n + 1, props.items.length - 1));
      else if (e.key === 'ArrowUp') setSelected((n) => Math.max(n - 1, 0));
      else if (e.key === 'Enter') send({ type: 'passwordChoose', id: props.items[selected()]!.id });
      else if (e.key === 'Escape') send({ type: 'passwordDismiss' });
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    // 一覧を出したら、画面にキーが届くようにしてもらう。
    window.focus();
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div class="password-panel choices">
      <For each={props.items}>
        {(item, i) => (
          <button class={{ selected: i() === selected() }} onMouseEnter={() => setSelected(i())} onClick={() => send({ type: 'passwordChoose', id: item.id })}>
            <span>{item.title}</span>
            <Show when={item.detail}>
              <span class="detail">{item.detail}</span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}

function Failure(props: { message: string }) {
  let ok!: HTMLButtonElement;
  onSettled(() => ok.focus());
  return (
    <div class="password-panel failure">
      <p>{props.message}</p>
      <button ref={ok} onClick={() => send({ type: 'passwordDismiss' })}>
        OK
      </button>
    </div>
  );
}
