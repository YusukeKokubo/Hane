// タブバー。左にどの組でも並ぶブックマーク、仕切りを挟んで組の切り替え、その右に今の組の固定と普通のタブが並ぶ。
// ブックマークとタブはドラッグで行き来でき、タブをブックマークの並びへ落とすと固定、逆は固定を外す。
import { createEffect, createMemo, For, Show } from 'solid-js';
import type { BookmarkView, GroupNaming, TabView, UiState } from '../shared/protocol.ts';
import { titleEmoji } from '../shared/titleEmoji.ts';
import { useDropTarget, startDrag, type DragItem } from './drag.ts';
import { GroupSwitcher } from './GroupSwitcher.tsx';
import { GlobeIcon, PersonIcon, PlusIcon, XIcon } from './icons.tsx';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function TabBar(props: { state: UiState; askName: (naming: GroupNaming) => void }) {
  const visible = createMemo(() => props.state.tabs.filter((t) => t.groupId === props.state.currentGroupId));
  const newTabDrop = useDropTarget((item) => dropOnTabs(item, undefined));

  return (
    <div class="tabbar">
      <WindowLabel instance={props.state.instance} profile={props.state.profile} />
      <BookmarkStrip bookmarks={props.state.bookmarks.shared} pinned={false} selectedId={props.state.selectedId} />
      <GroupSwitcher state={props.state} askName={props.askName} />
      <BookmarkStrip bookmarks={props.state.bookmarks.pinned} pinned={true} selectedId={props.state.selectedId} />
      <div class="tabs-area">
        {/* 入りきらないときは、まずタブを縮め、最小の幅まで縮めても足りなければ横に流す。新規タブのボタンは流れの外に置く。 */}
        <div class="tabs">
          <For each={visible()}>{(tab) => <Tab tab={tab} selected={tab.id === props.state.selectedId} />}</For>
        </div>
        <button
          class={['new-tab', { 'drop-target': newTabDrop.over() }]}
          title="新規タブ (⌘T)"
          onClick={() => send({ type: 'newTab' })}
          onDragOver={newTabDrop.onDragOver}
          onDragLeave={newTabDrop.onDragLeave}
          onDrop={newTabDrop.onDrop}
        >
          <PlusIcon />
        </button>
      </div>
    </div>
  );
}

/** 普通のタブの並びへの落とし込み。タブなら並べ替え、ブックマークなら固定を外してタブに戻す。 */
function dropOnTabs(item: DragItem, before: string | undefined): void {
  if (item.kind === 'tab') send({ type: 'move', id: item.id, before });
  else if (item.kind === 'bookmark') send({ type: 'unpinBookmark', id: item.id, before });
}

/** ブックマークの並びへの落とし込み。タブなら固定、ブックマークなら並べ替え（置き場の移動も）。 */
function dropOnBookmarks(item: DragItem, pinned: boolean, before: string | undefined): void {
  if (item.kind === 'tab') send({ type: 'pinTab', id: item.id, pinned, before });
  else if (item.kind === 'bookmark') send({ type: 'moveBookmark', id: item.id, pinned, before });
}

function Tab(props: { tab: TabView; selected: boolean }) {
  let element!: HTMLDivElement;
  const drop = useDropTarget((item) => dropOnTabs(item, props.tab.id));
  const emoji = createMemo(() => titleEmoji(props.tab.title));

  // 流しているときは、選んだタブが見えるところまで送る。
  createEffect(
    () => props.selected,
    (selected) => {
      if (selected) element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    },
  );

  return (
    <div
      ref={element}
      role="tab"
      aria-selected={props.selected ? 'true' : 'false'}
      aria-label={props.tab.title}
      class={['tab', { selected: props.selected, 'drop-target': drop.over() }]}
      title={props.tab.url || props.tab.title}
      draggable="true"
      onDragStart={(e) => startDrag(e, { kind: 'tab', id: props.tab.id })}
      onDragOver={drop.onDragOver}
      onDragLeave={drop.onDragLeave}
      onDrop={drop.onDrop}
      onMouseDown={(e) => {
        if (e.button === 0) send({ type: 'select', id: props.tab.id });
      }}
      onAuxClick={(e) => {
        if (e.button === 1) send({ type: 'close', id: props.tab.id });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        send({ type: 'tabMenu', id: props.tab.id });
      }}
    >
      {/* 新しいタブには行き先がないので出さない。 */}
      <Show when={props.tab.url}>
        <Favicon favicon={props.tab.favicon} emoji={emoji()?.emoji} />
      </Show>
      <span class="title">{emoji()?.rest ?? props.tab.title}</span>
      <button class="close" title="タブを閉じる" onMouseDown={(e) => e.stopPropagation()} onClick={() => send({ type: 'close', id: props.tab.id })}>
        <XIcon />
      </button>
      {/* 裏のタブでも読み込み中かどうかが分かるようにする。下端は選択の線と重なるので上端に出す。 */}
      <Show when={props.tab.loading}>
        <span class="loading-line top" />
      </Show>
    </div>
  );
}

function BookmarkStrip(props: { bookmarks: BookmarkView[]; pinned: boolean; selectedId?: string }) {
  const end = useDropTarget((item) => dropOnBookmarks(item, props.pinned, undefined));
  return (
    <div class="bookmarks">
      <For each={props.bookmarks}>
        {(b) => <BookmarkChip bookmark={b} pinned={props.pinned} selected={b.pageId !== undefined && b.pageId === props.selectedId} />}
      </For>
      {/* 末尾への落とし先を兼ねる仕切り。ブックマークがまだなくても、ここへタブを落とせば最初の1件になる。 */}
      <div
        class={['strip-end', { empty: props.bookmarks.length === 0, 'drop-target': end.over() }]}
        title={props.bookmarks.length === 0 ? (props.pinned ? 'タブをドロップすると、このグループに固定します' : 'タブをドロップすると、すべてのグループに固定します') : undefined}
        onDragOver={end.onDragOver}
        onDragLeave={end.onDragLeave}
        onDrop={end.onDrop}
      >
        <Show when={props.bookmarks.length > 0}>
          <span class="divider" />
        </Show>
      </div>
    </div>
  );
}

function BookmarkChip(props: { bookmark: BookmarkView; pinned: boolean; selected: boolean }) {
  const drop = useDropTarget((item) => dropOnBookmarks(item, props.pinned, props.bookmark.id));
  // Chrome や Arc の固定タブと同じく、アイコンだけで場所を取らない。名前は指したときの説明に回す。
  // ページを開いていても名前の方を見るのは、ページがほかへ移っても固定が何かを見失わないため。
  return (
    <div
      role="tab"
      aria-selected={props.selected ? 'true' : 'false'}
      aria-label={props.bookmark.title}
      class={[
        'bookmark',
        { selected: props.selected, live: !props.selected && props.bookmark.pageId !== undefined, 'drop-target': drop.over() },
      ]}
      data-bookmark={props.bookmark.id}
      title={props.bookmark.away ? `${props.bookmark.title} / ${props.bookmark.away}` : props.bookmark.title}
      draggable="true"
      onDragStart={(e) => startDrag(e, { kind: 'bookmark', id: props.bookmark.id })}
      onDragOver={drop.onDragOver}
      onDragLeave={drop.onDragLeave}
      onDrop={drop.onDrop}
      onMouseDown={(e) => {
        if (e.button === 0) send({ type: 'openBookmark', id: props.bookmark.id });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        send({ type: 'bookmarkMenu', id: props.bookmark.id });
      }}
    >
      <span class="favicon-wrap">
        <Favicon favicon={props.bookmark.favicon} emoji={titleEmoji(props.bookmark.title)?.emoji} />
        {/* ブックマークのアドレスから離れていることだけは、アイコンの上で分かるようにする。 */}
        <Show when={props.bookmark.away}>
          <span class="away-dot" />
        </Show>
      </span>
      <Show when={props.bookmark.loading}>
        <span class="loading-line bottom" />
      </Show>
    </div>
  );
}

/** サイトのアイコン。まだ取っていないサイトでは地球儀で場所を取っておき、題名の位置をそろえる。題名の頭の絵文字があればそれを先に出す。 */
export function Favicon(props: { favicon?: string; emoji?: string }) {
  return (
    <Show
      when={props.emoji}
      fallback={
        <Show
          when={props.favicon}
          fallback={
            <span class="favicon placeholder">
              <GlobeIcon />
            </span>
          }
        >
          <img class="favicon" src={props.favicon} draggable="false" alt="" />
        </Show>
      }
    >
      <span class="favicon emoji">{props.emoji}</span>
    </Show>
  );
}

/** どの実体の、どのプロファイルの窓か。普段使いの実体の標準のプロファイルでは出さない。 */
function WindowLabel(props: { instance: string; profile: string }) {
  const label = createMemo(() =>
    [props.instance === 'default' ? undefined : props.instance, props.profile === 'default' ? undefined : props.profile].filter(Boolean).join(' / '),
  );
  return (
    <Show when={label()}>
      <span class="window-label">
        <PersonIcon />
        {label()}
      </span>
    </Show>
  );
}
