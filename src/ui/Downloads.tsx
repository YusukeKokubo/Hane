// ダウンロードの一覧。一つでもあればツールバーにボタンを出し、押すと一覧が開く。
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js';
import type { DownloadView } from '../shared/protocol.ts';
import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/solid/popover';
import { useOverlay } from './useOverlay.ts';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function DownloadsButton(props: { downloads: DownloadView[] }) {
  const [open, setOpen] = createSignal(false);
  useOverlay(open);
  const active = createMemo(() => props.downloads.filter((d) => d.state === 'progressing'));
  const progress = createMemo(() => active().reduce((n, d) => n + d.received, 0) / Math.max(1, active().reduce((n, d) => n + d.total, 0)));

  return (
    <Show when={props.downloads.length > 0}>
      <div class="downloads">
        <Popover open={open()} onOpenChange={(next) => setOpen(next)}>
          <PopoverTrigger title="ダウンロード" aria-label="ダウンロード">
            ↓
            <Show when={active().length > 0}>
              <span class="progress" style={{ width: `${Math.round(progress() * 100)}%` }} />
            </Show>
          </PopoverTrigger>
          <PopoverContent class="downloads-panel" aria-label="ダウンロード" side="bottom" align="end" sideOffset={4}>
            <For each={props.downloads}>
              {(d) => (
                <div class={['download', d.state]} onDblClick={() => send({ type: 'downloadOpen', id: d.id })}>
                  <div class="name">{d.filename}</div>
                  <div class="detail">{describe(d)}</div>
                  <div class="actions">
                    <Switch>
                      <Match when={d.state === 'progressing'}>
                        <button onClick={() => send({ type: 'downloadCancel', id: d.id })}>キャンセル</button>
                      </Match>
                      <Match when={true}>
                        <Show when={d.state === 'completed'}>
                          <button onClick={() => send({ type: 'downloadOpen', id: d.id })}>開く</button>
                        </Show>
                        <button onClick={() => send({ type: 'downloadReveal', id: d.id })}>Finder で見る</button>
                      </Match>
                    </Switch>
                  </div>
                </div>
              )}
            </For>
            <hr />
            <button class="clear" onClick={() => send({ type: 'downloadsClear' })}>
              完了したものを一覧から消去
            </button>
          </PopoverContent>
        </Popover>
      </div>
    </Show>
  );
}

function describe(d: DownloadView): string {
  switch (d.state) {
    case 'progressing':
      return d.total > 0 ? `${size(d.received)} / ${size(d.total)}` : size(d.received);
    case 'completed':
      return size(d.total || d.received);
    case 'cancelled':
      return 'キャンセル済み';
    case 'interrupted':
      return '中断';
  }
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}
