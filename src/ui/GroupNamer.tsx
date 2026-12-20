// 組の名前を打つ欄。切り替えの一覧や、タブ・組の右クリックのメニューから頼まれて出す。
// フォーカスを欄に閉じ込める・Esc で閉じる・閉じたら元へ戻すは ui-sdk の Dialog に任せる。
import { Show } from 'solid-js';
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@ui-sdk/solid/dialog';
import type { GroupNaming } from '../shared/protocol.ts';
import { useOverlay } from './useOverlay.ts';

export function GroupNamer(props: { naming: GroupNaming; onClose: () => void }) {
  useOverlay(() => true);
  // 頼みごとは出している間に変わらない（変われば作り直される）ので、最初に一度だけ読む。
  const naming = props.naming;
  const renaming = naming.kind === 'rename';
  const message = renaming ? '' : naming.moving !== undefined ? `「${naming.tabTitle ?? ''}」を新しいグループへ移動し、そのグループに切り替えます。` : '作成後、そのグループに切り替えます。';
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogBackdrop class="backdrop dim" />
      <DialogContent class="popover alert">
        <DialogTitle class="title">{renaming ? 'グループ名を変更' : '新しいグループ'}</DialogTitle>
        <Show when={message}>
          <DialogDescription>{message}</DialogDescription>
        </Show>
        <form
          class="fields"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get('name')).trim();
            if (name) {
              if (naming.kind === 'rename') window.hane.send({ type: 'renameGroup', id: naming.id, name });
              else window.hane.send({ type: 'createGroup', name, moving: naming.moving });
            }
            props.onClose();
          }}
        >
          <input name="name" aria-label="名前" placeholder="名前" defaultValue={naming.kind === 'rename' ? naming.name : ''} />
          <div class="buttons">
            <DialogClose type="button">キャンセル</DialogClose>
            <button type="submit" class="primary">
              {renaming ? '変更' : '作成'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
