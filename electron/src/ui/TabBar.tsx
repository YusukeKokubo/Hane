// タブバー。左から、どの組でも並ぶブックマーク、組の切り替え、今の組の固定、普通のタブ。
// ブックマークとタブはドラッグで行き来でき、タブをブックマークの並びへ落とすと固定、逆は固定を外す。
import { useState, type DragEvent } from 'react';
import type { BookmarkView, TabView, UiState } from '../shared/protocol.ts';
import { draggedItem, dropSide, isOurDrag, startDrag } from './drag.ts';
import { GroupSwitcher } from './GroupSwitcher.tsx';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function TabBar({ state }: { state: UiState }) {
  const [dragging, setDragging] = useState(false);
  const visible = state.tabs.filter((t) => t.groupId === state.currentGroupId);
  const { shared, pinned } = state.bookmarks;

  return (
    <div className={`tabbar${dragging ? ' dragging' : ''}`} onDragStart={() => setDragging(true)} onDragEnd={() => setDragging(false)}>
      <BookmarkRow bookmarks={shared} pinned={false} selectedId={state.selectedId} />
      <GroupSwitcher groups={state.groups} currentId={state.currentGroupId} tabs={state.tabs} />
      <BookmarkRow bookmarks={pinned} pinned={true} selectedId={state.selectedId} />
      <div className="tabs">
        {visible.map((tab, i) => (
          <Tab key={tab.id} tab={tab} next={visible[i + 1]?.id} selected={tab.id === state.selectedId} />
        ))}
        <button
          className="new-tab"
          title="新しいタブ (⌘T)"
          onClick={() => send({ type: 'newTab' })}
          onDragOver={(e) => isOurDrag(e) && e.preventDefault()}
          onDrop={(e) => dropOnTabs(e, undefined)}
        >
          +
        </button>
      </div>
    </div>
  );
}

/** 普通のタブの並びへの落とし込み。タブなら並べ替え、ブックマークなら固定を外してタブに戻す。 */
function dropOnTabs(event: DragEvent, before: string | undefined): void {
  const item = draggedItem(event);
  if (!item) return;
  event.preventDefault();
  if (item.kind === 'tab') send({ type: 'move', id: item.id, before });
  else send({ type: 'unpinBookmark', id: item.id, before });
}

/** ブックマークの並びへの落とし込み。タブなら固定、ブックマークなら並べ替え（置き場の移動も）。 */
function dropOnBookmarks(event: DragEvent, pinned: boolean, before: string | undefined): void {
  const item = draggedItem(event);
  if (!item) return;
  event.preventDefault();
  if (item.kind === 'tab') send({ type: 'pinTab', id: item.id, pinned, before });
  else send({ type: 'moveBookmark', id: item.id, pinned, before });
}

/** 落とす位置の印。要素の前か後ろに線を出す。 */
function useDropMark() {
  const [mark, setMark] = useState<'before' | 'after'>();
  return {
    className: mark ? ` drop-${mark}` : '',
    side: mark,
    handlers: {
      onDragOver(e: DragEvent) {
        if (!isOurDrag(e)) return;
        e.preventDefault();
        setMark(dropSide(e));
      },
      onDragLeave() {
        setMark(undefined);
      },
    },
    clear: () => setMark(undefined),
  };
}

function Tab({ tab, next, selected }: { tab: TabView; next?: string; selected: boolean }) {
  const drop = useDropMark();
  return (
    <div
      role="tab"
      aria-selected={selected}
      className={`tab${selected ? ' selected' : ''}${drop.className}`}
      title={`${tab.title}\n${tab.url}`}
      draggable
      onDragStart={(e) => startDrag(e, { kind: 'tab', id: tab.id })}
      {...drop.handlers}
      onDrop={(e) => {
        const before = dropSide(e) === 'before' ? tab.id : next;
        drop.clear();
        dropOnTabs(e, before);
      }}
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
      <Icon loading={tab.loading} favicon={tab.favicon} />
      <span className="title">{tab.title || tab.url || '新しいタブ'}</span>
      <button className="close" title="閉じる (⌘W)" onMouseDown={(e) => e.stopPropagation()} onClick={() => send({ type: 'close', id: tab.id })}>
        ×
      </button>
    </div>
  );
}

function BookmarkRow({ bookmarks, pinned, selectedId }: { bookmarks: BookmarkView[]; pinned: boolean; selectedId?: string }) {
  return (
    <div
      className={`bookmarks ${pinned ? 'pinned' : 'shared'}${bookmarks.length === 0 ? ' empty' : ''}`}
      onDragOver={(e) => isOurDrag(e) && e.preventDefault()}
      onDrop={(e) => dropOnBookmarks(e, pinned, undefined)}
      title={bookmarks.length === 0 ? (pinned ? 'タブを落とすと、この組に固定' : 'タブを落とすと、どの組でも並ぶブックマーク') : undefined}
    >
      {bookmarks.map((b, i) => (
        <BookmarkItem key={b.id} bookmark={b} next={bookmarks[i + 1]?.id} pinned={pinned} selected={b.pageId !== undefined && b.pageId === selectedId} />
      ))}
    </div>
  );
}

function BookmarkItem({ bookmark, next, pinned, selected }: { bookmark: BookmarkView; next?: string; pinned: boolean; selected: boolean }) {
  const drop = useDropMark();
  const open = bookmark.pageId !== undefined;
  return (
    <div
      role="tab"
      aria-selected={selected}
      className={`bookmark${selected ? ' selected' : ''}${open ? ' open' : ''}${drop.className}`}
      data-bookmark={bookmark.id}
      title={`${bookmark.title}\n${bookmark.url}`}
      draggable
      onDragStart={(e) => startDrag(e, { kind: 'bookmark', id: bookmark.id })}
      {...drop.handlers}
      onDrop={(e) => {
        e.stopPropagation();
        const before = dropSide(e) === 'before' ? bookmark.id : next;
        drop.clear();
        dropOnBookmarks(e, pinned, before);
      }}
      onMouseDown={(e) => {
        if (e.button === 0) send({ type: 'openBookmark', id: bookmark.id });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        send({ type: 'bookmarkMenu', id: bookmark.id });
      }}
    >
      <Icon loading={bookmark.loading} favicon={bookmark.favicon} />
      <span className="title">{bookmark.title}</span>
    </div>
  );
}

function Icon({ loading, favicon }: { loading: boolean; favicon?: string }) {
  if (loading) return <span className="spinner" />;
  if (favicon) return <img className="favicon" src={favicon} draggable={false} />;
  return <span className="favicon placeholder" />;
}
