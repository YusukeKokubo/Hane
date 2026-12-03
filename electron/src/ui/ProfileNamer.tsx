// 新しいプロファイルの名前を打つ欄。メニューの「新しいプロファイル…」（⌘N）で出す。
import { useOverlay } from './useOverlay.ts';

export function ProfileNamer({ onClose }: { onClose: () => void }) {
  useOverlay(true);
  return (
    <>
      <div className="backdrop" onMouseDown={onClose} />
      <form
        className="popover profile-namer"
        style={{ left: '50%', top: 80, marginLeft: -160 }}
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get('name')).trim();
          if (name) window.hane.send({ type: 'createProfile', name });
          onClose();
        }}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <label>
          新しいプロファイルの名前（ログインやブックマークを分けて、別の窓で開く）
          <input name="name" autoFocus />
        </label>
        <div className="buttons">
          <button type="button" onClick={onClose}>
            やめる
          </button>
          <button type="submit" className="primary">
            作って開く
          </button>
        </div>
      </form>
    </>
  );
}
