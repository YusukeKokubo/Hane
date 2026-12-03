// タブバー。左にどの組でも並ぶブックマーク、仕切りを挟んで組の切り替え、その右に今の組の固定と普通のタブが並ぶ。
// ブックマークとタブはドラッグで行き来でき、タブをブックマークの並びへ落とすと固定、逆は固定を外す。
import { useEffect, useRef } from 'react';
import type { BookmarkView, GroupNaming, TabView, UiState } from '../shared/protocol.ts';
import { titleEmoji } from '../shared/titleEmoji.ts';
import { useDropTarget, startDrag, type DragItem } from './drag.ts';
import { GroupSwitcher } from './GroupSwitcher.tsx';
import { GlobeIcon, PersonIcon, PlusIcon, XIcon } from './icons.tsx';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function TabBar({ state, askName }: { state: UiState; askName: (naming: GroupNaming) => void }) {
  const visible = state.tabs.filter((t) => t.groupId === state.currentGroupId);
  const { shared, pinned } = state.bookmarks;
  const newTabDrop = useDropTarget((item) => dropOnTabs(item, undefined));

  return (
    <div className="tabbar">
      <WindowLabel instance={state.instance} profile={state.profile} />
      <BookmarkStrip bookmarks={shared} pinned={false} selectedId={state.selectedId} />
      <GroupSwitcher state={state} askName={askName} />
      <BookmarkStrip bookmarks={pinned} pinned={true} selectedId={state.selectedId} />
      <div className="tabs-area">
        {/* 入りきらないときは、まずタブを縮め、最小の幅まで縮めても足りなければ横に流す。新規タブのボタンは流れの外に置く。 */}
        <div className="tabs">
          {visible.map((tab) => (
            <Tab key={tab.id} tab={tab} selected={tab.id === state.selectedId} />
          ))}
        </div>
        <button className={`new-tab${newTabDrop.className}`} title="新規タブ (⌘T)" onClick={() => send({ type: 'newTab' })} {...newTabDrop.handlers}>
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

function Tab({ tab, selected }: { tab: TabView; selected: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const drop = useDropTarget((item) => dropOnTabs(item, tab.id));
  const emoji = titleEmoji(tab.title);

  // 流しているときは、選んだタブが見えるところまで送る。
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected]);

  return (
    <div
      ref={ref}
      role="tab"
      aria-selected={selected}
      aria-label={tab.title}
      className={`tab${selected ? ' selected' : ''}${drop.className}`}
      title={tab.url || tab.title}
      draggable
      onDragStart={(e) => startDrag(e, { kind: 'tab', id: tab.id })}
      {...drop.handlers}
      onMouseDown={(e) => {
        if (e.button === 0) send({ type: 'select', id: tab.id });
      }}
      onAuxClick={(e) => {
        if (e.button === 1) send({ type: 'close', id: tab.id });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        send({ type: 'tabMenu', id: tab.id });
      }}
    >
      {/* 新しいタブには行き先がないので出さない。 */}
      {tab.url && <Favicon favicon={tab.favicon} emoji={emoji?.emoji} />}
      <span className="title">{emoji?.rest ?? tab.title}</span>
      <button className="close" title="タブを閉じる" onMouseDown={(e) => e.stopPropagation()} onClick={() => send({ type: 'close', id: tab.id })}>
        <XIcon />
      </button>
      {/* 裏のタブでも読み込み中かどうかが分かるようにする。下端は選択の線と重なるので上端に出す。 */}
      {tab.loading && <span className="loading-line top" />}
    </div>
  );
}

function BookmarkStrip({ bookmarks, pinned, selectedId }: { bookmarks: BookmarkView[]; pinned: boolean; selectedId?: string }) {
  const end = useDropTarget((item) => dropOnBookmarks(item, pinned, undefined));
  return (
    <div className="bookmarks">
      {bookmarks.map((b) => (
        <BookmarkChip key={b.id} bookmark={b} pinned={pinned} selected={b.pageId !== undefined && b.pageId === selectedId} />
      ))}
      {/* 末尾への落とし先を兼ねる仕切り。ブックマークがまだなくても、ここへタブを落とせば最初の1件になる。 */}
      <div
        className={`strip-end${bookmarks.length === 0 ? ' empty' : ''}${end.className}`}
        title={bookmarks.length === 0 ? (pinned ? 'タブを落とすと、このグループに固定' : 'タブを落とすと、すべてのグループに固定') : undefined}
        {...end.handlers}
      >
        {bookmarks.length > 0 && <span className="divider" />}
      </div>
    </div>
  );
}

function BookmarkChip({ bookmark, pinned, selected }: { bookmark: BookmarkView; pinned: boolean; selected: boolean }) {
  const drop = useDropTarget((item) => dropOnBookmarks(item, pinned, bookmark.id));
  const state = selected ? ' selected' : bookmark.pageId !== undefined ? ' live' : '';
  // Chrome や Arc の固定タブと同じく、アイコンだけで場所を取らない。名前は指したときの説明に回す。
  // ページを開いていても名前の方を見るのは、ページがほかへ移っても固定が何かを見失わないため。
  return (
    <div
      role="tab"
      aria-selected={selected}
      aria-label={bookmark.title}
      className={`bookmark${state}${drop.className}`}
      data-bookmark={bookmark.id}
      title={bookmark.away ? `${bookmark.title} / ${bookmark.away}` : bookmark.title}
      draggable
      onDragStart={(e) => startDrag(e, { kind: 'bookmark', id: bookmark.id })}
      {...drop.handlers}
      onMouseDown={(e) => {
        if (e.button === 0) send({ type: 'openBookmark', id: bookmark.id });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        send({ type: 'bookmarkMenu', id: bookmark.id });
      }}
    >
      <span className="favicon-wrap">
        <Favicon favicon={bookmark.favicon} emoji={titleEmoji(bookmark.title)?.emoji} />
        {/* ブックマークのアドレスから離れていることだけは、アイコンの上で分かるようにする。 */}
        {bookmark.away && <span className="away-dot" />}
      </span>
      {bookmark.loading && <span className="loading-line bottom" />}
    </div>
  );
}

/** サイトのアイコン。まだ取っていないサイトでは地球儀で場所を取っておき、題名の位置をそろえる。題名の頭の絵文字があればそれを先に出す。 */
function Favicon({ favicon, emoji }: { favicon?: string; emoji?: string }) {
  if (emoji) return <span className="favicon emoji">{emoji}</span>;
  if (favicon) return <img className="favicon" src={favicon} draggable={false} alt="" />;
  return (
    <span className="favicon placeholder">
      <GlobeIcon />
    </span>
  );
}

/** どの実体の、どのプロファイルの窓か。普段使いの実体の標準のプロファイルでは出さない。 */
function WindowLabel({ instance, profile }: { instance: string; profile: string }) {
  const label = [instance === 'default' ? undefined : instance, profile === 'default' ? undefined : profile].filter(Boolean).join(' / ');
  if (!label) return null;
  return (
    <span className="window-label">
      <PersonIcon />
      {label}
    </span>
  );
}
