// 本体（main）と窓まわりの画面（ui）のあいだで受け渡す形。状態は本体が持ち、画面は写しを受けて描くだけ。
import type { Group } from './tabs.ts';

export type TabKind = 'blank' | 'asleep' | 'live';

export interface TabView {
  id: string;
  groupId: string;
  kind: TabKind;
  title: string;
  url: string;
  favicon?: string;
  loading: boolean;
}

/** 1Password で入れる操作の様子。候補が複数あるときは一覧を出し、入れられなかったときは理由を出す。 */
export type PasswordFillView =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'failed'; message: string }
  | { kind: 'choosing'; items: { id: string; title: string; detail: string }[] };

export interface UiState {
  instance: string;
  groups: Group[];
  currentGroupId: string;
  tabs: TabView[];
  selectedId?: string;
  canGoBack: boolean;
  canGoForward: boolean;
  passwordFill: PasswordFillView;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type UiCommand =
  | { type: 'navigate'; text: string }
  | { type: 'newTab' }
  | { type: 'select'; id: string }
  | { type: 'close'; id: string }
  | { type: 'move'; id: string; index: number }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload' }
  | { type: 'stop' }
  | { type: 'switchGroup'; id: string }
  | { type: 'addGroup'; name: string }
  | { type: 'renameGroup'; id: string; name: string }
  | { type: 'removeGroup'; id: string }
  /** ページを置く枠。画面の配置を決めるのは ui なので、ui が測って知らせる。 */
  | { type: 'pageRect'; rect: Rect }
  /** 画面がページの上に重なるもの（一覧やポップオーバー）を出している間は、ui をページより手前に出す。 */
  | { type: 'overlay'; on: boolean }
  /** 1Password で入れる（⌘\ と鍵のボタン）。 */
  | { type: 'passwordFill' }
  | { type: 'passwordChoose'; id: string }
  | { type: 'passwordDismiss' };

/** 本体から ui へ送る知らせ。 */
export type UiEvent = { type: 'state'; state: UiState } | { type: 'focusAddress' };

export const uiChannel = { command: 'hane:command', event: 'hane:event' } as const;
