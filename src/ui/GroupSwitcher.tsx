// ブックマークとタブの間に置く、組の切り替え。
// バーに出す組は名前を並べて一押しで移れるようにし、ほかの組はボタンの一覧から選ぶ。
// 一つも並べなければボタンだけ、すべて並べれば名前の列になる。
// 一覧は ui-sdk の Menu に任せ、矢印・頭文字で選ぶ・Esc・フォーカスの戻し先をそちらで受け持ってもらう。
import { createMemo, createSignal, For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import {
  Menu,
  MenuContent,
  MenuGroupLabel,
  MenuItem,
  MenuItemIcon,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/solid/menu';
import type { GroupNaming, UiState } from '../shared/protocol.ts';
import { UNGROUPED } from '../shared/tabs.ts';
import { startDrag, useDropTarget } from './drag.ts';
import { CheckIcon, ChevronDownIcon, GridIcon, NewStackIcon, PencilIcon, PinIcon, PlusSquareIcon, StackIcon, UngroupIcon } from './icons.tsx';
import { useOverlay } from './useOverlay.ts';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

// 「グループなし」の id は '' で、ラジオの値には空でない字を使いたいので置き換える。
const UNGROUPED_VALUE = 'ungrouped';
const toValue = (id: string) => (id === UNGROUPED ? UNGROUPED_VALUE : `g:${id}`);
const fromValue = (value: string) => (value === UNGROUPED_VALUE ? UNGROUPED : value.slice(2));

export function GroupSwitcher(props: { state: UiState; askName: (naming: GroupNaming) => void }) {
  const [open, setOpen] = createSignal(false);
  const current = createMemo(() => props.state.groups.find((g) => g.id === props.state.currentGroupId));
  const inBar = createMemo(() => props.state.groups.filter((g) => g.showsInBar));
  const count = (id: string) => props.state.tabs.filter((t) => t.groupId === id).length;
  // ブックマークのページは組に入れないので、選んでいるのが普通のタブのときだけ連れて行ける。
  const selectedTab = createMemo(() => props.state.tabs.find((t) => t.id === props.state.selectedId));
  const endDrop = useDropTarget((item) => item.kind === 'group' && send({ type: 'moveGroup', id: item.id }));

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
      <Menu open={open()} onOpenChange={(next) => setOpen(next)}>
        <MenuTrigger class={['group-button', { open: open() }]} title="グループを切り替える" aria-label="グループ">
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
        </MenuTrigger>
        <MenuContent class="group-list" side="bottom" align="start" sideOffset={4}>
          <MenuRadioGroup
            value={toValue(props.state.currentGroupId)}
            onValueChange={(value) => send({ type: 'switchGroup', id: fromValue(value) })}
          >
            <RadioRow value={UNGROUPED_VALUE} title="グループなし" icon={<GridIcon />} count={count(UNGROUPED)} />
            <MenuSeparator class="separator" />
            <Show when={props.state.groups.length > 0}>
              <MenuGroupLabel class="caption">グループ</MenuGroupLabel>
              <For each={props.state.groups}>{(g) => <GroupRow id={g.id} name={g.name} count={count(g.id)} />}</For>
            </Show>
          </MenuRadioGroup>
          <Show when={props.state.groups.length > 0}>
            {/* 末尾への落とし先を兼ねる、仕切りの上の隙間。 */}
            <div
              class={['list-end', { 'drop-target': endDrop.over() }]}
              onDragOver={endDrop.onDragOver}
              onDragLeave={endDrop.onDragLeave}
              onDrop={endDrop.onDrop}
            />
            <MenuSeparator class="separator" />
          </Show>
          <ActionRow
            title="現在のタブで新しいグループを作成…"
            icon={<NewStackIcon />}
            disabled={!selectedTab()}
            onSelect={() => props.askName({ kind: 'create', moving: selectedTab()?.id, tabTitle: selectedTab()?.title })}
          />
          <ActionRow title="空のグループを作成…" icon={<PlusSquareIcon />} onSelect={() => props.askName({ kind: 'create' })} />
          <Show when={current()}>
            {(c) => (
              <>
                <MenuSeparator class="separator" />
                <ActionRow
                  title={c().showsInBar ? `「${c().name}」をバーに表示しない` : `「${c().name}」をバーに表示`}
                  icon={<PinIcon off={c().showsInBar} />}
                  keepOpen
                  onSelect={() => send({ type: 'setShowsInBar', id: c().id, shows: !c().showsInBar })}
                />
                <ActionRow title="名前を変更…" icon={<PencilIcon />} onSelect={() => props.askName({ kind: 'rename', id: c().id, name: c().name })} />
                <ActionRow title="グループを解除（タブは「グループなし」へ移動）" icon={<UngroupIcon />} onSelect={() => send({ type: 'removeGroup', id: c().id })} />
              </>
            )}
          </Show>
        </MenuContent>
      </Menu>
    </div>
  );
}

/** 組の行。一覧の中でだけ、ドラッグで並べ替えられる。 */
function GroupRow(props: { id: string; name: string; count: number }) {
  const drop = useDropTarget((item) => item.kind === 'group' && send({ type: 'moveGroup', id: item.id, before: props.id }));
  return (
    <RadioRow
      value={toValue(props.id)}
      title={props.name}
      icon={<StackIcon />}
      count={props.count}
      dropTarget={drop.over()}
      draggable="true"
      onDragStart={(e) => startDrag(e, { kind: 'group', id: props.id })}
      onDragOver={drop.onDragOver}
      onDragLeave={drop.onDragLeave}
      onDrop={drop.onDrop}
    />
  );
}

/** 選べる組の一行。左に印とアイコン、右にタブの数。選ぶと一覧を閉じてその組へ移る。 */
function RadioRow(props: {
  value: string;
  title: string;
  icon: JSX.Element;
  count: number;
  dropTarget?: boolean;
  draggable?: 'true';
  onDragStart?: (e: DragEvent) => void;
  onDragOver?: (e: DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (e: DragEvent) => void;
}) {
  return (
    <MenuRadioItem
      value={props.value}
      label={props.title}
      closeOnSelect
      class={['list-row', 'group-row', { 'drop-target': !!props.dropTarget }]}
      draggable={props.draggable}
      onDragStart={props.onDragStart}
      onDragOver={props.onDragOver}
      onDragLeave={props.onDragLeave}
      onDrop={props.onDrop}
    >
      <span class="check">
        <MenuItemIndicator>
          <CheckIcon />
        </MenuItemIndicator>
      </span>
      <MenuItemIcon class="row-icon">{props.icon}</MenuItemIcon>
      <span class="row-title">{props.title}</span>
      <span class="detail">{props.count}</span>
    </MenuRadioItem>
  );
}

/** 操作の一行。 */
function ActionRow(props: { title: string; icon: JSX.Element; disabled?: boolean; keepOpen?: boolean; onSelect: () => void }) {
  return (
    <MenuItem class="list-row" disabled={props.disabled} closeOnSelect={!props.keepOpen} onSelect={() => props.onSelect()}>
      <span class="check" />
      <MenuItemIcon class="row-icon">{props.icon}</MenuItemIcon>
      <span class="row-title">{props.title}</span>
    </MenuItem>
  );
}
