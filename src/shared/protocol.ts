// 本体（main）と窓まわりの画面（ui）のあいだで受け渡す形。状態は本体が持ち、画面は写しを受けて描くだけ。
import type { Suggestion } from './history.ts';
import type { NewTabData } from './historyNewTab.ts';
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

export interface BookmarkView {
  id: string;
  title: string;
  url: string;
  groupId?: string;
  favicon?: string;
  /** そこから開いているページ。開いていなければなし。 */
  pageId?: string;
  /** 開いているページがブックマークのアドレスから離れていれば、そのページの題名。 */
  away?: string;
  loading: boolean;
}

/** 組の名前を尋ねる用件。作るときは、moving のタブを連れて移る。 */
export type GroupNaming = { kind: 'create'; moving?: string; tabTitle?: string } | { kind: 'rename'; id: string; name: string };

/** 1Password で入れる操作の様子。候補が複数あるときは一覧を出し、入れられなかったときは理由を出す。teaching は入れる場所を教わっている最中。 */
export type PasswordFillView =
  | { kind: 'idle' }
  | { kind: 'teaching'; title: string }
  | { kind: 'working' }
  | { kind: 'failed'; message: string }
  | { kind: 'choosing'; items: { id: string; title: string; detail: string }[] };

export interface DownloadView {
  id: string;
  filename: string;
  path: string;
  received: number;
  total: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
}

/** 見ていないのに CPU を食っているページ（shared/waste.ts）。窓はプロファイルの id で指す。 */
export interface WasteView {
  windowId: string;
  /** タブ（ブックマークのページも）の id。 */
  id: string;
  title: string;
  /** どこにあるか（「裏のタブ」「別の窓に出ている」）。 */
  where: string;
  /** ならした CPU（%、整数）。 */
  percent: number;
}

/** 画面共有で選べるもの。tab はこのプロファイルのタブ、window と screen は Mac の窓と画面。thumbnail は data: の URL。 */
export interface ShareSourceView {
  id: string;
  kind: 'tab' | 'window' | 'screen';
  title: string;
  icon?: string;
  thumbnail?: string;
}

/** ページが画面の共有を頼んでいる。audio はページが音声も求めたか。窓と画面は集め終わってから sources に加わる。 */
export interface ShareView {
  id: string;
  site: string;
  audio: boolean;
  sources: ShareSourceView[];
  /** 窓と画面を集めている所か。denied は Mac の画面収録を Hane に許していない。 */
  desktop: 'loading' | 'listed' | 'denied' | 'failed';
}

export interface UiState {
  instance: string;
  /** この窓のプロファイルの名前。 */
  profile: string;
  /** アプリ全体のダウンロード。新しいものが先。 */
  downloads: DownloadView[];
  /** アプリ全体で、見ていないのに CPU を食っているページ。多い順。 */
  waste: WasteView[];
  groups: Group[];
  /** 今出している組。'' はグループなし。 */
  currentGroupId: string;
  tabs: TabView[];
  /** 今の組でバーに並べるブックマーク。shared はどの組でも並ぶもの、pinned は今の組の固定。 */
  bookmarks: { shared: BookmarkView[]; pinned: BookmarkView[] };
  selectedId?: string;
  /** 選んでいるページ。普通のタブでもブックマークのページでも。 */
  selected?: TabView;
  canGoBack: boolean;
  canGoForward: boolean;
  passwordFill: PasswordFillView;
  /** ページ内検索の帯。matches は選んでいるページで見つかった数、active はそのうち今いる所（1 から）。 */
  find: { open: boolean; text: string; active: number; matches: number };
  /** 答えを待っている画面共有の頼み。 */
  share?: ShareView;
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
  /** 普通のタブを、今の組の before の前へ（省くと末尾へ）。 */
  | { type: 'move'; id: string; before?: string }
  | { type: 'openBookmark'; id: string }
  /** 普通のタブをブックマークにする。pinned なら今の組の固定、そうでなければどの組でも並ぶもの。 */
  | { type: 'pinTab'; id: string; pinned: boolean; before?: string }
  /** ブックマークを消し、開いていたページは普通のタブとして before の前に残す。 */
  | { type: 'unpinBookmark'; id: string; before?: string }
  | { type: 'moveBookmark'; id: string; pinned: boolean; before?: string }
  | { type: 'editBookmark'; id: string; title: string; url: string }
  | { type: 'downloadOpen'; id: string }
  | { type: 'downloadReveal'; id: string }
  | { type: 'downloadCancel'; id: string }
  | { type: 'downloadsClear' }
  /** 無駄遣いの一覧から、そのページの窓を前に出して選ぶ。 */
  | { type: 'showWaste'; windowId: string; tabId: string }
  | { type: 'createProfile'; name: string }
  /** 右クリックのメニュー。本体が出す。 */
  | { type: 'tabMenu'; id: string }
  | { type: 'bookmarkMenu'; id: string }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload' }
  | { type: 'stop' }
  | { type: 'switchGroup'; id: string }
  /** 組を作って出す。moving のタブがあれば連れて移る。 */
  | { type: 'createGroup'; name: string; moving?: string }
  | { type: 'renameGroup'; id: string; name: string }
  | { type: 'removeGroup'; id: string }
  | { type: 'moveGroup'; id: string; before?: string }
  | { type: 'setShowsInBar'; id: string; shows: boolean }
  | { type: 'groupMenu'; id: string }
  /** タブバーからページ内検索の帯までの高さ。ページはその下に窓いっぱいに置く。画面の配置を決めるのは ui なので、ui が測って知らせる。 */
  | { type: 'chromeHeight'; height: number }
  /** 画面がページの上に重なるもの（一覧やポップオーバー）を出している間は、ui をページより手前に出す。 */
  | { type: 'overlay'; on: boolean }
  /** 1Password で入れる（⌘\ と鍵のボタン）。 */
  | { type: 'passwordFill' }
  | { type: 'passwordChoose'; id: string }
  | { type: 'passwordDismiss' }
  /** アドレスバーの補完の候補を尋ねる。seq は答えを取り違えないための番号。 */
  | { type: 'suggest'; text: string; seq: number }
  /** 新しいタブの提案や候補の一覧から開く。打って訪れたものとは数えない（補う候補が偏らないため）。 */
  | { type: 'openURL'; url: string }
  /** 最初をこのタブで、残りを隣の裏のタブで開く。 */
  | { type: 'openAll'; urls: string[] }
  /** まっさらなタブに出す提案を尋ねる。 */
  | { type: 'newTabSuggestions' }
  /** ページ内検索の字が変わった。初めから探し直す。 */
  | { type: 'find'; text: string }
  | { type: 'findNext'; forward: boolean }
  | { type: 'findClose' }
  /** 画面共有の頼みに答える。source を省くと断る。 */
  | { type: 'shareChoose'; id: string; source?: string; audio: boolean }
  /** システム設定の画面収録の欄を開く。 */
  | { type: 'openScreenCaptureSettings' };

/** 本体から ui へ送る知らせ。 */
export type UiEvent =
  | { type: 'state'; state: UiState }
  | { type: 'focusAddress' }
  /** ページ内検索の欄へフォーカスを移す。 */
  | { type: 'focusFind' }
  /** 本体がページ内検索の字を替えた（⌘E）。打っている字の写しとは別に、欄へ入れ直させる。 */
  | { type: 'findText'; text: string }
  /** 新しいプロファイルの名前を尋ねる。 */
  | { type: 'askProfileName' }
  /** ブックマークの編集欄を開く。 */
  | { type: 'editBookmark'; id: string }
  /** 組の名前を打つ欄を出す（右クリックのメニューから頼まれたとき）。 */
  | { type: 'askGroupName'; naming: GroupNaming }
  | { type: 'suggestions'; seq: number; items: Suggestion[] }
  | { type: 'newTabSuggestions'; data: NewTabData }
  /** 払って戻る・進むで移った。ページの端に矢印を出す。 */
  | { type: 'swiped'; direction: 'back' | 'forward' };

export const uiChannel = { command: 'hane:command', event: 'hane:event' } as const;
