// ブックマークの編集欄。右クリックのメニューの「編集…」で、そのブックマークの下に出す。
// 置き場・フォーカス・Esc や外を押して閉じるのは ui-sdk の Popover に任せる。
import { Popover, PopoverClose, PopoverContent } from '@ui-sdk/solid/popover';
import type { BookmarkView } from '../shared/protocol.ts';
import { useOverlay } from './useOverlay.ts';

export function BookmarkEditor(props: { bookmark: BookmarkView; onClose: () => void }) {
  useOverlay(() => true);
  return (
    <Popover open onOpenChange={(open) => !open && props.onClose()}>
      <PopoverContent
        class="popover bookmark-editor"
        aria-label="ブックマークを編集"
        anchor={`[data-bookmark="${props.bookmark.id}"]`}
        side="bottom"
        align="start"
        sideOffset={6}
        collisionPadding={8}
      >
        <form
          class="fields"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            window.hane.send({ type: 'editBookmark', id: props.bookmark.id, title: String(data.get('title')), url: String(data.get('url')) });
            props.onClose();
          }}
        >
          <label>
            名前
            <input name="title" defaultValue={props.bookmark.title} />
          </label>
          <label>
            URL
            <input name="url" defaultValue={props.bookmark.url} spellcheck={false} />
          </label>
          <div class="buttons">
            <PopoverClose type="button">キャンセル</PopoverClose>
            <button type="submit" class="primary">
              保存
            </button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
