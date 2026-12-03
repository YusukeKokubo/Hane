// ブックマークとタブの間に置く、組の切り替え。
// バーに出す組は名前を並べて一押しで移れるようにし、ほかの組はボタンの一覧から選ぶ。
// 一つも並べなければボタンだけ、すべて並べれば名前の列になる。
import { createMemo, createSignal, For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { GroupNaming, UiState } from '../shared/protocol.ts';
import { UNGROUPED } from '../shared/tabs.ts';
import { startDrag, useDropTarget } from './drag.ts';
import { CheckIcon, ChevronDownIcon, GridIcon, NewStackIcon, PencilIcon, PinIcon, PlusSquareIcon, StackIcon, UngroupIcon } from './icons.tsx';
import { useOverlay } from './useOverlay.ts';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function GroupSwitcher(props: { state: UiState; askName: (naming: GroupNaming) => void }) {
  const [open, setOpen] = createSignal(false);
  const current = createMemo(() => props.state.groups.find((g) => g.id === props.state.currentGroupId));
  const inBar = createMemo(() => props.state.groups.filter((g) => g.showsInBar));

  // 一覧はページの上に重なるので、開いている間は画面をページより手前に出してもらう。
  useOverlay(open);

  return (
    <div class="group-switcher">
      <For each={inBar()}>
        {(g) => (
          <button
            class={['group-chip', { current: g.id === props.state.currentGroupId }]}
            aria-selected={g.id === props.state.currentGroupId ? 'true' : 'false'}
            onClick={() => send({ type: 'switchGroup', id: g.id })}
            onContextMenu={(e) => {
              e.preventDefault();
              send({ type: 'groupMenu', id: g.id });
            }}
          >
            {g.name}
          </button>
        )}
      </For>
      <button class={['group-button', { open: open() }]} title="グループを切り替える" aria-label="グループ" onClick={() => setOpen((o) => !o)}>
        {/* 並べていない組を出しているときは、ボタンにその名前を出す。並べた組とグループなしのときはアイコンだけ。 */}
        <Show when={current()} fallback={<GridIcon />}>
          {(c) => (
            <Show when={!c().showsInBar} fallback={<StackIcon />}>
              <span class="group-label">
                <StackIcon />
                {c().name}
              </span>
            </Show>
          )}
        </Show>
        <ChevronDownIcon />
      </button>
      <Show when={open()}>
        <div class="backdrop" onMouseDown={() => setOpen(false)} />
        <GroupList state={props.state} askName={props.askName} dismiss={() => setOpen(false)} />
      </Show>
    </div>
  );
}

/** ボタンから出す一覧。グループなし、組の並び、作る操作、今の組への操作。 */
function GroupList(props: { state: UiState; askName: (naming: GroupNaming) => void; dismiss: () => void }) {
  const current = createMemo(() => props.state.groups.find((g) => g.id === props.state.currentGroupId));
  const count = (id: string) => props.state.tabs.filter((t) => t.groupId === id).length;
  // ブックマークのページは組に入れないので、選んでいるのが普通のタブのときだけ連れて行ける。
  const selectedTab = createMemo(() => props.state.tabs.find((t) => t.id === props.state.selectedId));
  const show = (id: string) => {
    props.dismiss();
    send({ type: 'switchGroup', id });
  };
  const ask = (naming: GroupNaming) => {
    props.dismiss();
    props.askName(naming);
  };
  const endDrop = useDropTarget((item) => item.kind === 'group' && send({ type: 'moveGroup', id: item.id }));

  return (
    <div class="group-list" role="menu">
      <ListRow
        title="グループなし"
        icon={<GridIcon />}
        checked={props.state.currentGroupId === UNGROUPED}
        detail={count(UNGROUPED)}
        onClick={() => show(UNGROUPED)}
      />
      <hr />
      <Show when={props.state.groups.length > 0}>
        <div class="caption">グループ</div>
        <For each={props.state.groups}>
          {(g) => <GroupRow id={g.id} name={g.name} checked={g.id === props.state.currentGroupId} count={count(g.id)} onClick={() => show(g.id)} />}
        </For>
        {/* 末尾への落とし先を兼ねる、仕切りの上の隙間。 */}
        <div
          class={['list-end', { 'drop-target': endDrop.over() }]}
          onDragOver={endDrop.onDragOver}
          onDragLeave={endDrop.onDragLeave}
          onDrop={endDrop.onDrop}
        />
        <hr />
      </Show>
      <ListRow
        title="今のタブで新しいグループを作る…"
        icon={<NewStackIcon />}
        disabled={!selectedTab()}
        onClick={() => ask({ kind: 'create', moving: selectedTab()?.id, tabTitle: selectedTab()?.title })}
      />
      <ListRow title="空のグループを作る…" icon={<PlusSquareIcon />} onClick={() => ask({ kind: 'create' })} />
      <Show when={current()}>
        {(c) => (
          <>
            <hr />
            <ListRow
              title={c().showsInBar ? `「${c().name}」をバーから外す` : `「${c().name}」をバーに出す`}
              icon={<PinIcon off={c().showsInBar} />}
              onClick={() => send({ type: 'setShowsInBar', id: c().id, shows: !c().showsInBar })}
            />
            <ListRow title="名前を変える…" icon={<PencilIcon />} onClick={() => ask({ kind: 'rename', id: c().id, name: c().name })} />
            <ListRow
              title="グループを解く（タブはグループなしへ）"
              icon={<UngroupIcon />}
              onClick={() => {
                props.dismiss();
                send({ type: 'removeGroup', id: c().id });
              }}
            />
          </>
        )}
      </Show>
    </div>
  );
}

/** 組の行。一覧の中でだけ、ドラッグで並べ替えられる。 */
function GroupRow(props: { id: string; name: string; checked: boolean; count: number; onClick: () => void }) {
  const drop = useDropTarget((item) => item.kind === 'group' && send({ type: 'moveGroup', id: item.id, before: props.id }));
  return (
    <div
      class={['group-row', { 'drop-target': drop.over() }]}
      draggable="true"
      onDragStart={(e) => startDrag(e, { kind: 'group', id: props.id })}
      onDragOver={drop.onDragOver}
      onDragLeave={drop.onDragLeave}
      onDrop={drop.onDrop}
    >
      <ListRow title={props.name} icon={<StackIcon />} checked={props.checked} detail={props.count} onClick={props.onClick} />
    </div>
  );
}

/** 一覧の一行。左に印とアイコン、右に添え書き。 */
function ListRow(props: { title: string; icon: JSX.Element; checked?: boolean; detail?: number; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      class={['list-row', { checked: props.checked }]}
      role="menuitem"
      aria-checked={props.checked ? 'true' : 'false'}
      disabled={props.disabled}
      onClick={() => props.onClick()}
    >
      <span class="check">
        <Show when={props.checked}>
          <CheckIcon />
        </Show>
      </span>
      <span class="row-icon">{props.icon}</span>
      <span class="row-title">{props.title}</span>
      <Show when={props.detail !== undefined}>
        <span class="detail">{props.detail}</span>
      </Show>
    </button>
  );
}
