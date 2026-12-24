// メニューとキーボードショートカット。押されたら前面の窓へ頼む。
import { Menu, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { showAbout } from './about.ts';
import { hiddenCount, unhideSite } from './adblock/index.ts';
import type { KeyNav } from './keynav/index.ts';
import { confirmClearSiteData, copyMarkdown, printPage, saveFullImageAs, savePDFAs } from './pageActions.ts';
import { withCause } from './activity.ts';
import type { HaneWindow } from './window.ts';

export interface MenuContext {
  front(): HaneWindow | undefined;
  windows(): HaneWindow[];
  profiles(): { name: string; open: boolean; activate(): void }[];
  newWindow(): void;
  newProfile(): void;
  makeDefaultBrowser(): void;
  openSettings(): void;
  keyNav: KeyNav;
}

/** 開くたびに有効・無効や印を合わせる項目の id。 */
const ids = { forgetPlaces: 'forget-password-places', keyNavSite: 'keynav-site', unhide: 'unhide-elements' } as const;

export function installMenu({ front, windows, profiles, newWindow, newProfile, makeDefaultBrowser, openSettings, keyNav }: MenuContext): void {
  const on = (action: (w: HaneWindow) => void) => () => {
    const w = front();
    if (w) withCause('メニュー', () => action(w));
  };
  const onPage = (action: (w: HaneWindow, wc: WebContents) => unknown) =>
    on((w) => {
      const wc = w.selectedPage()?.webContents;
      if (wc) void action(w, wc);
    });
  const pageURL = () => front()?.selectedPage()?.webContents.getURL() ?? '';
  const tabNumbers: MenuItemConstructorOptions[] = Array.from({ length: 9 }, (_, i) => ({
    label: i === 8 ? '最後のタブ' : `バーの ${i + 1} 番目`,
    accelerator: `CmdOrCtrl+${i + 1}`,
    click: on((w) => w.activateBarItem(i + 1)),
  }));
  const template: MenuItemConstructorOptions[] = [
    {
      role: 'appMenu',
      submenu: [
        { label: 'Hane について', click: () => void showAbout() },
        { type: 'separator' },
        { label: '設定…', accelerator: 'CmdOrCtrl+,', click: openSettings },
        { label: '既定のブラウザにする', click: makeDefaultBrowser },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'ファイル',
      submenu: [
        { label: '新しいタブ', accelerator: 'CmdOrCtrl+T', click: on((w) => w.newTab()) },
        { label: '新しいウインドウ', accelerator: 'CmdOrCtrl+N', click: newWindow },
        {
          label: 'プロファイル',
          submenu: [
            ...profiles().map((p, i) => ({
              label: p.name,
              type: 'checkbox' as const,
              checked: p.open,
              accelerator: i < 9 ? `Ctrl+${i + 1}` : undefined,
              click: p.activate,
            })),
            { type: 'separator' as const },
            { label: '新しいプロファイル…', accelerator: 'Shift+CmdOrCtrl+N', click: newProfile },
          ],
        },
        { label: 'アドレスバーを選択', accelerator: 'CmdOrCtrl+L', click: on((w) => w.focusAddress()) },
        { label: '1Password で入力', accelerator: 'CmdOrCtrl+\\', click: on((w) => w.fillPassword()) },
        { label: '1Password の入力欄を登録…', accelerator: 'Alt+CmdOrCtrl+\\', click: on((w) => w.teachPassword()) },
        { id: ids.forgetPlaces, label: 'このサイトで登録した入力欄を削除', click: on((w) => w.forgetPasswordPlaces()) },
        { label: 'このサイトの権限設定をリセット', click: on((w) => w.forgetPermissions()) },
        { label: 'このサイトの cookie とデータを消去…', click: onPage((w, wc) => confirmClearSiteData(w.window, wc)) },
        { type: 'separator' },
        { label: '印刷…', accelerator: 'CmdOrCtrl+P', click: onPage((_, wc) => printPage(wc)) },
        { label: 'PDF として書き出す…', accelerator: 'Alt+CmdOrCtrl+P', click: onPage((w, wc) => savePDFAs(w.window, wc)) },
        { label: 'ページ全体を画像で保存…', click: onPage((w, wc) => saveFullImageAs(w.window, wc)) },
        { label: '本文を Markdown でコピー', accelerator: 'Shift+CmdOrCtrl+C', click: onPage((w, wc) => copyMarkdown(w.window, wc)) },
        { type: 'separator' },
        { label: 'タブを閉じる', accelerator: 'CmdOrCtrl+W', click: on((w) => w.closeTab()) },
        { label: 'ウインドウを閉じる', accelerator: 'Shift+CmdOrCtrl+W', click: on((w) => w.window.close()) },
        { label: '閉じたタブを再度開く', accelerator: 'Shift+CmdOrCtrl+T', click: on((w) => w.reopenClosedTab()) },
      ],
    },
    {
      // 検索を足すので、Electron の用意する編集メニュー（role: 'editMenu'）は使わずに組む。
      label: '編集',
      submenu: [
        { role: 'undo', label: '取り消す' },
        { role: 'redo', label: 'やり直す' },
        { type: 'separator' },
        { role: 'cut', label: 'カット' },
        { role: 'copy', label: 'コピー' },
        { role: 'paste', label: 'ペースト' },
        { role: 'pasteAndMatchStyle', label: 'ペーストしてスタイルを合わせる' },
        { role: 'delete', label: '削除' },
        { role: 'selectAll', label: 'すべてを選択' },
        { type: 'separator' },
        {
          label: '検索',
          submenu: [
            { label: '検索…', accelerator: 'CmdOrCtrl+F', click: on((w) => w.showFind()) },
            { label: '次を検索', accelerator: 'CmdOrCtrl+G', click: on((w) => w.findNext(true)) },
            { label: '前を検索', accelerator: 'Shift+CmdOrCtrl+G', click: on((w) => w.findNext(false)) },
            { label: '選択部分を検索に使用', accelerator: 'CmdOrCtrl+E', click: on((w) => void w.findSelection()) },
          ],
        },
      ],
    },
    {
      label: 'ブックマーク',
      submenu: [
        { label: 'このページをブックマーク', accelerator: 'CmdOrCtrl+D', click: on((w) => w.pinSelected(false)) },
        { label: 'このページをこのグループに固定', accelerator: 'Shift+CmdOrCtrl+D', click: on((w) => w.pinSelected(true)) },
      ],
    },
    {
      label: '広告ブロック',
      submenu: [
        // 選ぶ操作はページの中で拾うのでメニューからは始められないが、やり方をここで見せる。
        { label: '⌥ + 右クリックで要素を選んで非表示にする', enabled: false },
        { type: 'separator' },
        {
          id: ids.unhide,
          label: 'このサイトで非表示にした要素を元に戻す',
          click: on((w) => {
            const page = w.selectedPage();
            // 当てた CSS はページに残るので、読み込み直して外す。
            if (page && unhideSite(page.webContents.getURL()) > 0) page.webContents.reload();
          }),
        },
      ],
    },
    {
      label: '表示',
      submenu: [
        { label: '再読み込み', accelerator: 'CmdOrCtrl+R', click: on((w) => w.command({ type: 'reload' })) },
        { label: 'キャッシュを使わずに再読み込み', accelerator: 'Shift+CmdOrCtrl+R', click: on((w) => w.selectedPage()?.webContents.reloadIgnoringCache()) },
        { label: '読み込みを中止', accelerator: 'CmdOrCtrl+.', click: on((w) => w.command({ type: 'stop' })) },
        { type: 'separator' },
        { label: 'フルスクリーンにする', accelerator: 'Ctrl+CmdOrCtrl+F', click: on((w) => w.window.setFullScreen(!w.window.isFullScreen())) },
        { type: 'separator' },
        { label: '開発者ツール', accelerator: 'Alt+CmdOrCtrl+I', click: on((w) => w.selectedPage()?.webContents.toggleDevTools()) },
        { label: 'ブラウザ UI の開発者ツール', click: on((w) => w.ui.webContents.openDevTools({ mode: 'detach' })) },
      ],
    },
    {
      label: '移動',
      submenu: [
        { label: '戻る', accelerator: 'CmdOrCtrl+[', click: on((w) => w.command({ type: 'back' })) },
        { label: '進む', accelerator: 'CmdOrCtrl+]', click: on((w) => w.command({ type: 'forward' })) },
        { type: 'separator' },
        { label: '次のタブ', accelerator: 'Shift+CmdOrCtrl+]', click: on((w) => w.selectRelative(1)) },
        { label: '前のタブ', accelerator: 'Shift+CmdOrCtrl+[', click: on((w) => w.selectRelative(-1)) },
        // 同じ働きの二つ目のキー。メニューには一つずつだけ見せる。
        { label: '次のタブ', accelerator: 'Ctrl+Tab', visible: false, acceleratorWorksWhenHidden: true, click: on((w) => w.selectRelative(1)) },
        { label: '前のタブ', accelerator: 'Ctrl+Shift+Tab', visible: false, acceleratorWorksWhenHidden: true, click: on((w) => w.selectRelative(-1)) },
        { type: 'separator' },
        ...tabNumbers,
        { type: 'separator' },
        { id: ids.keyNavSite, label: 'このサイトではキー操作を使わない', type: 'checkbox', click: () => keyNav.toggleSite(pageURL()) },
      ],
    },
    {
      role: 'windowMenu',
      submenu: [
        { role: 'minimize', label: 'しまう' },
        { role: 'zoom', label: '拡大/縮小' },
        { type: 'separator' },
        { role: 'front', label: 'すべてを手前に移動' },
        { label: 'すべてのウインドウを閉じる', accelerator: 'Alt+CmdOrCtrl+W', click: () => windows().forEach((w) => w.window.close()) },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  // 今のページによって変わる項目は、メニューを開くときに合わせる。
  const refresh = () => {
    const url = pageURL();
    const forget = menu.getMenuItemById(ids.forgetPlaces);
    if (forget) forget.enabled = (front()?.passwordPlaceCount() ?? 0) > 0;
    const unhide = menu.getMenuItemById(ids.unhide);
    if (unhide) unhide.enabled = hiddenCount(url) > 0;
    const site = menu.getMenuItemById(ids.keyNavSite);
    if (site) {
      site.enabled = keyNav.enabled() && /^https?:/.test(url);
      site.checked = keyNav.disabledSiteFor(url) !== undefined;
    }
  };
  for (const item of menu.items) item.submenu?.on('menu-will-show', refresh);
  Menu.setApplicationMenu(menu);
}
