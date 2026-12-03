// 組の名前を打つ欄。切り替えの一覧や、タブ・組の右クリックのメニューから頼まれて出す。
import type { GroupNaming } from '../shared/protocol.ts';
import { useOverlay } from './useOverlay.ts';

export function GroupNamer({ naming, onClose }: { naming: GroupNaming; onClose: () => void }) {
  useOverlay(true);
  const renaming = naming.kind === 'rename';
  const message = renaming ? '' : naming.moving !== undefined ? `「${naming.tabTitle ?? ''}」を連れて、作ったグループへ移ります。` : '作ったグループへ移ります。';
  return (
    <>
      <div className="backdrop dim" onMouseDown={onClose} />
      <form
        className="popover alert"
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get('name')).trim();
          if (name) {
            if (naming.kind === 'rename') window.hane.send({ type: 'renameGroup', id: naming.id, name });
            else window.hane.send({ type: 'createGroup', name, moving: naming.moving });
          }
          onClose();
        }}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <h3>{renaming ? 'グループの名前を変える' : '新しいグループ'}</h3>
        {message && <p>{message}</p>}
        <input name="name" aria-label="名前" placeholder="名前" defaultValue={renaming ? naming.name : ''} autoFocus />
        <div className="buttons">
          <button type="button" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" className="primary">
            {renaming ? '変える' : '作る'}
          </button>
        </div>
      </form>
    </>
  );
}
