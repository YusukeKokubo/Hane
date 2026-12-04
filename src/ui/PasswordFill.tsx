// 1Password で入れる鍵のボタン。待っている間は回り、候補が複数のときの一覧と、入れられなかったときの理由をここから出す。
import { createMemo, For, Match, onSettled, Show, Switch } from 'solid-js';
import { createListboxController, Listbox, ListboxItem } from '@ui-sdk/solid/listbox';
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
          <button
            class={{ teaching: props.fill.kind === 'teaching' }}
            title={props.fill.kind === 'teaching' ? `入れる場所を教わるのを終える（${props.fill.title}）` : '1Password のログインを入れる (⌘\\)'}
            disabled={!props.enabled && props.fill.kind !== 'teaching'}
            onClick={() => send({ type: 'passwordFill' })}
          >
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
  const list = createListboxController();
  onSettled(() => {
    // 一覧を出したら、画面にキーが届くようにしてもらい、先頭の候補にフォーカスを置く。
    window.focus();
    const first = props.items[0];
    if (first) list.highlight(first.id);
    list.focus();
  });

  // 矢印・頭文字・Return での選び方は ui-sdk の Listbox に任せ、選んだら入れてもらう。
  return (
    <Listbox
      class="password-panel choices"
      aria-label="1Password のログイン"
      activation="manual"
      value={null}
      controller={list}
      onValueChange={(id, details) => {
        if (details.reason === 'item-press' && id) send({ type: 'passwordChoose', id });
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') send({ type: 'passwordDismiss' });
      }}
    >
      <For each={props.items}>
        {(item) => (
          <ListboxItem class="choice" value={item.id} label={item.title}>
            <span>{item.title}</span>
            <Show when={item.detail}>
              <span class="detail">{item.detail}</span>
            </Show>
          </ListboxItem>
        )}
      </For>
    </Listbox>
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
