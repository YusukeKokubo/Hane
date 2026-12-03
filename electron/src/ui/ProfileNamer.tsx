// 新しいプロファイルの名前を打つ欄。メニューの「新しいプロファイル…」（⌘N）で出す。
import { onSettled } from 'solid-js';
import { useOverlay } from './useOverlay.ts';

export function ProfileNamer(props: { onClose: () => void }) {
  let input!: HTMLInputElement;
  useOverlay(() => true);
  onSettled(() => input.focus());
  return (
    <>
      <div class="backdrop" onMouseDown={() => props.onClose()} />
      <form
        class="popover profile-namer"
        style={{ left: '50%', top: '80px', 'margin-left': '-160px' }}
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get('name')).trim();
          if (name) window.hane.send({ type: 'createProfile', name });
          props.onClose();
        }}
        onKeyDown={(e) => e.key === 'Escape' && props.onClose()}
      >
        <label>
          新しいプロファイルの名前（ログインやブックマークを分けて、別の窓で開く）
          <input ref={input} name="name" />
        </label>
        <div class="buttons">
          <button type="button" onClick={() => props.onClose()}>
            やめる
          </button>
          <button type="submit" class="primary">
            作って開く
          </button>
        </div>
      </form>
    </>
  );
}
