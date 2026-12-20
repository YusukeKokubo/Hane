// 見ていないのに CPU を食っているページ（無駄遣い）。あるときだけツールバーに数を出し、押すと一覧が開く。選ぶとそのページへ移る。
import { createSignal, For, Show } from 'solid-js';
import type { WasteView } from '../shared/protocol.ts';
import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/solid/popover';
import { useOverlay } from './useOverlay.ts';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function WasteButton(props: { waste: WasteView[] }) {
  const [open, setOpen] = createSignal(false);
  useOverlay(open);

  return (
    <Show when={props.waste.length > 0}>
      <div class="waste">
        <Popover open={open()} onOpenChange={(next) => setOpen(next)}>
          <PopoverTrigger title="バックグラウンドで CPU を使っているページ" aria-label="バックグラウンドで CPU を使っているページ">
            ⚡︎{props.waste.length}
          </PopoverTrigger>
          <PopoverContent class="waste-panel" aria-label="バックグラウンドで CPU を使っているページ" side="bottom" align="end" sideOffset={4}>
            <div class="note">30 秒間の平均 CPU 使用率（1 コアで 100%）</div>
            <For each={props.waste}>
              {(w) => (
                <button
                  class="waste-item"
                  onClick={() => {
                    setOpen(false);
                    send({ type: 'showWaste', windowId: w.windowId, tabId: w.id });
                  }}
                >
                  <span class="name">{w.title}</span>
                  <span class="percent">{w.percent}%</span>
                  <span class="detail">{w.where}</span>
                </button>
              )}
            </For>
          </PopoverContent>
        </Popover>
      </div>
    </Show>
  );
}
