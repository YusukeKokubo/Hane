// 窓まわりの画面。上から、タブバー（組の切り替えとタブ）、ナビゲーションの段、ページの枠。
// 状態は本体から写しを受けるだけで、操作は全部 window.hane.send で本体へ頼む。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TabView, UiState } from '../shared/protocol.ts';
import { AddressBar } from './AddressBar.tsx';
import { GroupSwitcher } from './GroupSwitcher.tsx';
import { PasswordFillButton } from './PasswordFill.tsx';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function App() {
  const [state, setState] = useState<UiState>();
  const [addressFocus, setAddressFocus] = useState(0);

  useEffect(() => {
    window.hane.onEvent((event) => {
      if (event.type === 'state') setState(event.state);
      else if (event.type === 'focusAddress') setAddressFocus((n) => n + 1);
    });
  }, []);

  if (!state) return null;
  const visible = state.tabs.filter((t) => t.groupId === state.currentGroupId);
  const selected = state.tabs.find((t) => t.id === state.selectedId);

  return (
    <div className="window">
      <div className="tabbar">
        <GroupSwitcher groups={state.groups} currentId={state.currentGroupId} tabs={state.tabs} />
        <div className="tabs">
          {visible.map((tab) => (
            <Tab key={tab.id} tab={tab} selected={tab.id === state.selectedId} />
          ))}
          <button className="new-tab" title="新しいタブ (⌘T)" onClick={() => send({ type: 'newTab' })}>
            +
          </button>
        </div>
      </div>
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
        <AddressBar url={selected?.url ?? ''} tabId={selected?.id} focusRequest={addressFocus} />
        <PasswordFillButton fill={state.passwordFill} enabled={!!selected && selected.kind !== 'blank'} />
      </div>
      <PageSlot blank={!selected || selected.kind === 'blank'} />
    </div>
  );
}

function Tab({ tab, selected }: { tab: TabView; selected: boolean }) {
  return (
    <div
      className={`tab${selected ? ' selected' : ''}`}
      title={`${tab.title}\n${tab.url}`}
      onMouseDown={(e) => {
        if (e.button === 0) send({ type: 'select', id: tab.id });
      }}
      onAuxClick={(e) => {
        if (e.button === 1) send({ type: 'close', id: tab.id });
      }}
    >
      {tab.loading ? <span className="spinner" /> : tab.favicon ? <img className="favicon" src={tab.favicon} /> : <span className="favicon" />}
      <span className="title">{tab.title || tab.url || '新しいタブ'}</span>
      <button
        className="close"
        title="閉じる (⌘W)"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => send({ type: 'close', id: tab.id })}
      >
        ×
      </button>
    </div>
  );
}

/** ページを置く枠。大きさを本体へ知らせ、本体がそこへページを重ねる。まっさらなタブならここに中身を描く。 */
function PageSlot({ blank }: { blank: boolean }) {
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
  return <div ref={ref} className="page-slot">{blank && <div className="blank-page">新しいタブ</div>}</div>;
}
