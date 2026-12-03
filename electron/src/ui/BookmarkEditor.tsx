// ブックマークの編集欄。右クリックのメニューの「編集…」で、そのブックマークの下に出す。
import { useLayoutEffect, useState } from 'react';
import type { BookmarkView } from '../shared/protocol.ts';
import { useOverlay } from './useOverlay.ts';

export function BookmarkEditor({ bookmark, onClose }: { bookmark: BookmarkView; onClose: () => void }) {
  const [position, setPosition] = useState({ left: 80, top: 40 });
  useOverlay(true);
  useLayoutEffect(() => {
    const anchor = document.querySelector(`[data-bookmark="${bookmark.id}"]`)?.getBoundingClientRect();
    if (anchor) setPosition({ left: Math.max(8, Math.min(anchor.left, window.innerWidth - 340)), top: anchor.bottom + 6 });
  }, [bookmark.id]);

  return (
    <>
      <div className="backdrop" onMouseDown={onClose} />
      <form
        className="popover bookmark-editor"
        style={position}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          window.hane.send({ type: 'editBookmark', id: bookmark.id, title: String(data.get('title')), url: String(data.get('url')) });
          onClose();
        }}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <label>
          名前
          <input name="title" defaultValue={bookmark.title} autoFocus />
        </label>
        <label>
          アドレス
          <input name="url" defaultValue={bookmark.url} spellCheck={false} />
        </label>
        <div className="buttons">
          <button type="button" onClick={onClose}>
            やめる
          </button>
          <button type="submit" className="primary">
            保存
          </button>
        </div>
      </form>
    </>
  );
}
