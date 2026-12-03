// ブックマークとタブの間に置く、組の切り替え。
// バーに出す組は名前を並べて一押しで移れるようにし、ほかの組はボタンの一覧から選ぶ。
// 一つも並べなければボタンだけ、すべて並べれば名前の列になる。
import { useState, type ReactNode } from 'react';
import type { GroupNaming, UiState } from '../shared/protocol.ts';
import { UNGROUPED } from '../shared/tabs.ts';
import { startDrag, useDropTarget } from './drag.ts';
import { CheckIcon, ChevronDownIcon, GridIcon, NewStackIcon, PencilIcon, PinIcon, PlusSquareIcon, StackIcon, UngroupIcon } from './icons.tsx';
import { useOverlay } from './useOverlay.ts';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function GroupSwitcher({ state, askName }: { state: UiState; askName: (naming: GroupNaming) => void }) {
  const [open, setOpen] = useState(false);
  const current = state.groups.find((g) => g.id === state.currentGroupId);

  // 一覧はページの上に重なるので、開いている間は画面をページより手前に出してもらう。
  useOverlay(open);

  return (
    <div className="group-switcher">
      {state.groups
        .filter((g) => g.showsInBar)
        .map((g) => {
          const isCurrent = g.id === state.currentGroupId;
          return (
            <button
              key={g.id}
              className={`group-chip${isCurrent ? ' current' : ''}`}
              aria-selected={isCurrent}
              onClick={() => send({ type: 'switchGroup', id: g.id })}
              onContextMenu={(e) => {
                e.preventDefault();
                send({ type: 'groupMenu', id: g.id });
              }}
            >
              {g.name}
            </button>
          );
        })}
      <button className={`group-button${open ? ' open' : ''}`} title="グループを切り替える" aria-label="グループ" onClick={() => setOpen(!open)}>
        {/* 並べていない組を出しているときは、ボタンにその名前を出す。並べた組とグループなしのときはアイコンだけ。 */}
        {current && !current.showsInBar ? (
          <span className="group-label">
            <StackIcon />
            {current.name}
          </span>
        ) : current ? (
          <StackIcon />
        ) : (
          <GridIcon />
        )}
        <ChevronDownIcon />
      </button>
      {open && (
        <>
          <div className="backdrop" onMouseDown={() => setOpen(false)} />
          <GroupList state={state} askName={askName} dismiss={() => setOpen(false)} />
        </>
      )}
    </div>
  );
}

/** ボタンから出す一覧。グループなし、組の並び、作る操作、今の組への操作。 */
function GroupList({ state, askName, dismiss }: { state: UiState; askName: (naming: GroupNaming) => void; dismiss: () => void }) {
  const current = state.groups.find((g) => g.id === state.currentGroupId);
  const count = (id: string) => state.tabs.filter((t) => t.groupId === id).length;
  // ブックマークのページは組に入れないので、選んでいるのが普通のタブのときだけ連れて行ける。
  const selectedTab = state.tabs.find((t) => t.id === state.selectedId);
  const show = (id: string) => {
    dismiss();
    send({ type: 'switchGroup', id });
  };
  const ask = (naming: GroupNaming) => {
    dismiss();
    askName(naming);
  };
  const endDrop = useDropTarget((item) => item.kind === 'group' && send({ type: 'moveGroup', id: item.id }));

  return (
    <div className="group-list" role="menu">
      <ListRow title="グループなし" icon={<GridIcon />} checked={state.currentGroupId === UNGROUPED} detail={count(UNGROUPED)} onClick={() => show(UNGROUPED)} />
      <hr />
      {state.groups.length > 0 && (
        <>
          <div className="caption">グループ</div>
          {state.groups.map((g) => (
            <GroupRow key={g.id} id={g.id} name={g.name} checked={g.id === state.currentGroupId} count={count(g.id)} onClick={() => show(g.id)} />
          ))}
          {/* 末尾への落とし先を兼ねる、仕切りの上の隙間。 */}
          <div className={`list-end${endDrop.className}`} {...endDrop.handlers} />
          <hr />
        </>
      )}
      <ListRow
        title="今のタブで新しいグループを作る…"
        icon={<NewStackIcon />}
        disabled={!selectedTab}
        onClick={() => ask({ kind: 'create', moving: selectedTab?.id, tabTitle: selectedTab?.title })}
      />
      <ListRow title="空のグループを作る…" icon={<PlusSquareIcon />} onClick={() => ask({ kind: 'create' })} />
      {current && (
        <>
          <hr />
          <ListRow
            title={current.showsInBar ? `「${current.name}」をバーから外す` : `「${current.name}」をバーに出す`}
            icon={<PinIcon off={current.showsInBar} />}
            onClick={() => send({ type: 'setShowsInBar', id: current.id, shows: !current.showsInBar })}
          />
          <ListRow title="名前を変える…" icon={<PencilIcon />} onClick={() => ask({ kind: 'rename', id: current.id, name: current.name })} />
          <ListRow
            title="グループを解く（タブはグループなしへ）"
            icon={<UngroupIcon />}
            onClick={() => {
              dismiss();
              send({ type: 'removeGroup', id: current.id });
            }}
          />
        </>
      )}
    </div>
  );
}

/** 組の行。一覧の中でだけ、ドラッグで並べ替えられる。 */
function GroupRow({ id, name, checked, count, onClick }: { id: string; name: string; checked: boolean; count: number; onClick: () => void }) {
  const drop = useDropTarget((item) => item.kind === 'group' && send({ type: 'moveGroup', id: item.id, before: id }));
  return (
    <div className={`group-row${drop.className}`} draggable onDragStart={(e) => startDrag(e, { kind: 'group', id })} {...drop.handlers}>
      <ListRow title={name} icon={<StackIcon />} checked={checked} detail={count} onClick={onClick} />
    </div>
  );
}

/** 一覧の一行。左に印とアイコン、右に添え書き。 */
function ListRow(props: { title: string; icon: ReactNode; checked?: boolean; detail?: number; disabled?: boolean; onClick: () => void }) {
  return (
    <button className={`list-row${props.checked ? ' checked' : ''}`} role="menuitem" aria-checked={props.checked} disabled={props.disabled} onClick={props.onClick}>
      <span className="check">{props.checked && <CheckIcon />}</span>
      <span className="row-icon">{props.icon}</span>
      <span className="row-title">{props.title}</span>
      {props.detail !== undefined && <span className="detail">{props.detail}</span>}
    </button>
  );
}
