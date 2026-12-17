// 窓まわりの画面。上から、タブバー（ブックマーク・組の切り替え・タブ）、ナビゲーションの段、ページの枠。
// 状態は本体から写しを受けるだけで、操作は全部 window.hane.send で本体へ頼む。
import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, createStore, onSettled, reconcile, Show } from 'solid-js';
import type { Suggestion } from '../shared/history.ts';
import type { NewTabData } from '../shared/historyNewTab.ts';
import type { GroupNaming, UiState } from '../shared/protocol.ts';
import { AddressBar } from './AddressBar.tsx';
import { BookmarkEditor } from './BookmarkEditor.tsx';
import { DownloadsButton } from './Downloads.tsx';
import { WasteButton } from './Waste.tsx';
import { FindBar } from './FindBar.tsx';
import { GroupNamer } from './GroupNamer.tsx';
import { ProfileNamer } from './ProfileNamer.tsx';
import { NewTabView } from './NewTabView.tsx';
import { TabBar } from './TabBar.tsx';
import { PasswordFillButton } from './PasswordFill.tsx';
import { SwipeArrow } from './SwipeArrow.tsx';
import { SharePicker } from './SharePicker.tsx';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function App() {
  // 本体は変わるたびに状態を丸ごと送ってくる。id で突き合わせて流し込み、変わったところだけを描き直す。
  const [store, setStore] = createStore<{ ui?: UiState }>({});
  const [addressFocus, setAddressFocus] = createSignal(0);
  const [findFocus, setFindFocus] = createSignal(0);
  const [findText, setFindText] = createSignal<{ text: string }>();
  const [editing, setEditing] = createSignal<string>();
  const [namingProfile, setNamingProfile] = createSignal(false);
  const [namingGroup, setNamingGroup] = createSignal<GroupNaming>();
  const [suggestions, setSuggestions] = createSignal<{ seq: number; items: Suggestion[] }>();
  const [newTab, setNewTab] = createSignal<NewTabData>();
  // 払うたびに別のものにして、続けて払っても矢印を出し直す。
  const [swiped, setSwiped] = createSignal<{ direction: 'back' | 'forward' }>();

  window.hane.onEvent((event) => {
    if (event.type === 'state')
      setStore((s) => {
        if (s.ui) reconcile(event.state, 'id')(s.ui);
        else s.ui = event.state;
      });
    else if (event.type === 'focusAddress') setAddressFocus((n) => n + 1);
    else if (event.type === 'focusFind') setFindFocus((n) => n + 1);
    else if (event.type === 'findText') setFindText({ text: event.text });
    else if (event.type === 'editBookmark') setEditing(event.id);
    else if (event.type === 'askProfileName') setNamingProfile(true);
    else if (event.type === 'askGroupName') setNamingGroup(event.naming);
    else if (event.type === 'suggestions') setSuggestions({ seq: event.seq, items: event.items });
    else if (event.type === 'newTabSuggestions') setNewTab(event.data);
    else if (event.type === 'swiped') setSwiped({ direction: event.direction });
  });

  const editingBookmark = createMemo(() => {
    const id = editing();
    const b = store.ui?.bookmarks;
    return id === undefined || !b ? undefined : [...b.shared, ...b.pinned].find((x) => x.id === id);
  });

  return (
    <Show when={store.ui}>
      {(state) => (
        <div class="window">
          <Chrome>
            <TabBar state={state()} askName={setNamingGroup} />
            <div class="toolbar">
              <button disabled={!state().canGoBack} title="戻る (⌘[)" onClick={() => send({ type: 'back' })}>
                ‹
              </button>
              <button disabled={!state().canGoForward} title="進む (⌘])" onClick={() => send({ type: 'forward' })}>
                ›
              </button>
              <Show
                when={state().selected?.loading}
                fallback={
                  <button title="再読み込み (⌘R)" disabled={!state().selected || state().selected?.kind === 'blank'} onClick={() => send({ type: 'reload' })}>
                    ↻
                  </button>
                }
              >
                <button title="読み込みを中止" onClick={() => send({ type: 'stop' })}>
                  ×
                </button>
              </Show>
              <AddressBar url={state().selected?.url ?? ''} tabId={state().selected?.id} focusRequest={addressFocus()} suggestions={suggestions()} />
              <WasteButton waste={state().waste} />
              <DownloadsButton downloads={state().downloads} />
              <PasswordFillButton fill={state().passwordFill} enabled={!!state().selected && state().selected?.kind !== 'blank'} />
            </div>
            <Show when={state().find.open}>
              <FindBar find={state().find} focusRequest={findFocus()} textRequest={findText()} />
            </Show>
          </Chrome>
          <PageSlot blank={!state().selected || state().selected?.kind === 'blank'} tabId={state().selected?.id} newTab={newTab()} />
          <Show when={namingProfile()}>
            <ProfileNamer onClose={() => setNamingProfile(false)} />
          </Show>
          <Show when={namingGroup()} keyed>
            {(naming) => <GroupNamer naming={naming} onClose={() => setNamingGroup(undefined)} />}
          </Show>
          <Show when={state().share} keyed>
            {(share) => <SharePicker share={share} />}
          </Show>
          <Show when={editingBookmark()} keyed>
            {(bookmark) => <BookmarkEditor bookmark={bookmark} onClose={() => setEditing(undefined)} />}
          </Show>
          <Show when={swiped()} keyed>
            {(s) => <SwipeArrow direction={s.direction} onDone={() => setSwiped(undefined)} />}
          </Show>
        </div>
      )}
    </Show>
  );
}

/**
 * タブバーからページ内検索の帯まで。高さを本体へ知らせ、本体はその下にページを置く。
 * ページを出している間、本体は画面をこの高さまで縮めるので、下の枠の大きさではなくこちらを測る。
 */
function Chrome(props: { children: JSX.Element }) {
  let element!: HTMLDivElement;
  onSettled(() => {
    const report = () => send({ type: 'chromeHeight', height: Math.round(element.getBoundingClientRect().height) });
    const observer = new ResizeObserver(report);
    observer.observe(element);
    report();
    return () => observer.disconnect();
  });
  return (
    <div ref={element} class="chrome">
      {props.children}
    </div>
  );
}

/** ページの枠。本体がここへページを重ねる。まっさらなタブならここに中身を描く。 */
function PageSlot(props: { blank: boolean; tabId?: string; newTab?: NewTabData }) {
  // タブが替わったら作り直し、提案を数え直してもらう。
  return (
    <div class="page-slot">
      <Show when={props.blank ? (props.tabId ?? 'none') : undefined} keyed>
        {(_tabId) => <NewTabView data={props.newTab} />}
      </Show>
    </div>
  );
}
