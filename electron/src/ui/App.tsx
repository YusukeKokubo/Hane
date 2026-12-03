// 窓まわりの画面。上から、タブバー（ブックマーク・組の切り替え・タブ）、ナビゲーションの段、ページの枠。
// 状態は本体から写しを受けるだけで、操作は全部 window.hane.send で本体へ頼む。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Suggestion } from '../shared/history.ts';
import type { NewTabData } from '../shared/historyNewTab.ts';
import type { GroupNaming, UiState } from '../shared/protocol.ts';
import { AddressBar } from './AddressBar.tsx';
import { BookmarkEditor } from './BookmarkEditor.tsx';
import { DownloadsButton } from './Downloads.tsx';
import { GroupNamer } from './GroupNamer.tsx';
import { ProfileNamer } from './ProfileNamer.tsx';
import { NewTabView } from './NewTabView.tsx';
import { TabBar } from './TabBar.tsx';
import { PasswordFillButton } from './PasswordFill.tsx';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function App() {
  const [state, setState] = useState<UiState>();
  const [addressFocus, setAddressFocus] = useState(0);
  const [editing, setEditing] = useState<string>();
  const [namingProfile, setNamingProfile] = useState(false);
  const [namingGroup, setNamingGroup] = useState<GroupNaming>();
  const [suggestions, setSuggestions] = useState<{ seq: number; items: Suggestion[] }>();
  const [newTab, setNewTab] = useState<NewTabData>();

  useEffect(() => {
    window.hane.onEvent((event) => {
      if (event.type === 'state') setState(event.state);
      else if (event.type === 'focusAddress') setAddressFocus((n) => n + 1);
      else if (event.type === 'editBookmark') setEditing(event.id);
      else if (event.type === 'askProfileName') setNamingProfile(true);
      else if (event.type === 'askGroupName') setNamingGroup(event.naming);
      else if (event.type === 'suggestions') setSuggestions({ seq: event.seq, items: event.items });
      else if (event.type === 'newTabSuggestions') setNewTab(event.data);
    });
  }, []);

  if (!state) return null;
  const selected = state.selected;
  const bookmarks = [...state.bookmarks.shared, ...state.bookmarks.pinned];
  const editingBookmark = bookmarks.find((b) => b.id === editing);

  return (
    <div className="window">
      <TabBar state={state} askName={setNamingGroup} />
      <div className="toolbar">
        <button disabled={!state.canGoBack} title="戻る (⌘[)" onClick={() => send({ type: 'back' })}>
          ‹
        </button>
        <button disabled={!state.canGoForward} title="進む (⌘])" onClick={() => send({ type: 'forward' })}>
          ›
        </button>
        {selected?.loading ? (
          <button title="止める" onClick={() => send({ type: 'stop' })}>
            ×
          </button>
        ) : (
          <button title="読み込み直す (⌘R)" disabled={!selected || selected.kind === 'blank'} onClick={() => send({ type: 'reload' })}>
            ↻
          </button>
        )}
        <AddressBar url={selected?.url ?? ''} tabId={selected?.id} focusRequest={addressFocus} suggestions={suggestions} />
        <DownloadsButton downloads={state.downloads} />
        <PasswordFillButton fill={state.passwordFill} enabled={!!selected && selected.kind !== 'blank'} />
      </div>
      <PageSlot blank={!selected || selected.kind === 'blank'} tabId={selected?.id} newTab={newTab} />
      {namingProfile && <ProfileNamer onClose={() => setNamingProfile(false)} />}
      {namingGroup && <GroupNamer naming={namingGroup} onClose={() => setNamingGroup(undefined)} />}
      {editingBookmark && <BookmarkEditor bookmark={editingBookmark} onClose={() => setEditing(undefined)} />}
    </div>
  );
}

/** ページを置く枠。大きさを本体へ知らせ、本体がそこへページを重ねる。まっさらなタブならここに中身を描く。 */
function PageSlot({ blank, tabId, newTab }: { blank: boolean; tabId?: string; newTab?: NewTabData }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    const report = () => {
      const r = element.getBoundingClientRect();
      send({ type: 'pageRect', rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } });
    };
    const observer = new ResizeObserver(report);
    observer.observe(element);
    report();
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} className="page-slot">{blank && <NewTabView key={tabId} data={newTab} />}</div>;
}
