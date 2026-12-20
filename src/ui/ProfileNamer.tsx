// 新しいプロファイルの名前を打つ欄。メニューの「新しいプロファイル…」（⌘N）で出す。
import { Dialog, DialogClose, DialogContent } from '@ui-sdk/solid/dialog';
import { useOverlay } from './useOverlay.ts';

export function ProfileNamer(props: { onClose: () => void }) {
  useOverlay(() => true);
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent class="popover profile-namer" aria-label="新しいプロファイル">
        <form
          class="fields"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get('name')).trim();
            if (name) window.hane.send({ type: 'createProfile', name });
            props.onClose();
          }}
        >
          <label>
            新しいプロファイルの名前（ログイン情報やブックマークを分けて、別のウインドウで開きます）
            <input name="name" />
          </label>
          <div class="buttons">
            <DialogClose type="button">キャンセル</DialogClose>
            <button type="submit" class="primary">
              作成して開く
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
