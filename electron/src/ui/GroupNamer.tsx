// 組の名前を打つ欄。切り替えの一覧や、タブ・組の右クリックのメニューから頼まれて出す。
import { onSettled, Show } from 'solid-js';
import type { GroupNaming } from '../shared/protocol.ts';
import { useOverlay } from './useOverlay.ts';

export function GroupNamer(props: { naming: GroupNaming; onClose: () => void }) {
  let input!: HTMLInputElement;
  useOverlay(() => true);
  onSettled(() => input.focus());
  // 頼みごとは出している間に変わらない（変われば作り直される）ので、最初に一度だけ読む。
  const naming = props.naming;
  const renaming = naming.kind === 'rename';
  const message = renaming ? '' : naming.moving !== undefined ? `「${naming.tabTitle ?? ''}」を連れて、作ったグループへ移ります。` : '作ったグループへ移ります。';
  return (
    <>
      <div class="backdrop dim" onMouseDown={() => props.onClose()} />
      <form
        class="popover alert"
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get('name')).trim();
          if (name) {
            if (naming.kind === 'rename') window.hane.send({ type: 'renameGroup', id: naming.id, name });
            else window.hane.send({ type: 'createGroup', name, moving: naming.moving });
          }
          props.onClose();
        }}
        onKeyDown={(e) => e.key === 'Escape' && props.onClose()}
      >
        <h3>{renaming ? 'グループの名前を変える' : '新しいグループ'}</h3>
        <Show when={message}>
          <p>{message}</p>
        </Show>
        <input ref={input} name="name" aria-label="名前" placeholder="名前" defaultValue={naming.kind === 'rename' ? naming.name : ''} />
        <div class="buttons">
          <button type="button" onClick={() => props.onClose()}>
            キャンセル
          </button>
          <button type="submit" class="primary">
            {renaming ? '変える' : '作る'}
          </button>
        </div>
      </form>
    </>
  );
}
