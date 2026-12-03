// ブックマークの編集欄。右クリックのメニューの「編集…」で、そのブックマークの下に出す。
import { onSettled } from 'solid-js';
import type { BookmarkView } from '../shared/protocol.ts';
import { useOverlay } from './useOverlay.ts';

export function BookmarkEditor(props: { bookmark: BookmarkView; onClose: () => void }) {
  let form!: HTMLFormElement;
  let title!: HTMLInputElement;
  useOverlay(() => true);
  // 置き場はブックマークの位置で決まるので、描いてから測って動かす。
  onSettled(() => {
    const anchor = document.querySelector(`[data-bookmark="${props.bookmark.id}"]`)?.getBoundingClientRect();
    if (anchor) {
      form.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - 340))}px`;
      form.style.top = `${anchor.bottom + 6}px`;
    }
    title.focus();
  });

  return (
    <>
      <div class="backdrop" onMouseDown={() => props.onClose()} />
      <form
        ref={form}
        class="popover bookmark-editor"
        style={{ left: '80px', top: '40px' }}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          window.hane.send({ type: 'editBookmark', id: props.bookmark.id, title: String(data.get('title')), url: String(data.get('url')) });
          props.onClose();
        }}
        onKeyDown={(e) => e.key === 'Escape' && props.onClose()}
      >
        <label>
          名前
          <input ref={title} name="title" defaultValue={props.bookmark.title} />
        </label>
        <label>
          アドレス
          <input name="url" defaultValue={props.bookmark.url} spellcheck={false} />
        </label>
        <div class="buttons">
          <button type="button" onClick={() => props.onClose()}>
            やめる
          </button>
          <button type="submit" class="primary">
            保存
          </button>
        </div>
      </form>
    </>
  );
}
