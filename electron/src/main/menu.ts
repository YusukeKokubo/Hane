// メニューとキーボードショートカット。押されたら前面の窓へ頼む。
import { Menu, type MenuItemConstructorOptions } from 'electron';
import type { HaneWindow } from './window.ts';

export interface MenuContext {
  front(): HaneWindow | undefined;
  windows(): HaneWindow[];
  profiles(): { name: string; open: boolean; activate(): void }[];
  newProfile(): void;
  makeDefaultBrowser(): void;
}

export function installMenu({ front, windows, profiles, newProfile, makeDefaultBrowser }: MenuContext): void {
  const on = (action: (w: HaneWindow) => void) => () => {
    const w = front();
    if (w) action(w);
  };
  const tabNumbers: MenuItemConstructorOptions[] = Array.from({ length: 9 }, (_, i) => ({
    label: i === 8 ? '最後のタブ' : `バーの ${i + 1} 番目`,
    accelerator: `CmdOrCtrl+${i + 1}`,
    click: on((w) => w.activateBarItem(i + 1)),
  }));
  const template: MenuItemConstructorOptions[] = [
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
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
        {
          label: 'プロファイル',
          submenu: [
            ...profiles().map((p) => ({ label: p.name, type: 'checkbox' as const, checked: p.open, click: p.activate })),
            { type: 'separator' as const },
            { label: '新しいプロファイル…', accelerator: 'CmdOrCtrl+N', click: newProfile },
          ],
        },
        { label: 'アドレスを開く', accelerator: 'CmdOrCtrl+L', click: on((w) => w.focusAddress()) },
        { label: '1Password で入力', accelerator: 'CmdOrCtrl+\\', click: on((w) => w.fillPassword()) },
        { type: 'separator' },
        { label: 'タブを閉じる', accelerator: 'CmdOrCtrl+W', click: on((w) => w.closeTab()) },
        { label: 'ウインドウを閉じる', accelerator: 'Shift+CmdOrCtrl+W', click: on((w) => w.window.close()) },
        { label: '閉じたタブを開き直す', accelerator: 'Shift+CmdOrCtrl+T', click: on((w) => w.reopenClosedTab()) },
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
        { label: 'このページをこの組に固定', accelerator: 'Shift+CmdOrCtrl+D', click: on((w) => w.pinSelected(true)) },
      ],
    },
    {
      label: '表示',
      submenu: [
        { label: '読み込み直す', accelerator: 'CmdOrCtrl+R', click: on((w) => w.command({ type: 'reload' })) },
        { label: 'キャッシュを使わずに読み込み直す', accelerator: 'Shift+CmdOrCtrl+R', click: on((w) => w.selectedPage()?.webContents.reloadIgnoringCache()) },
        { label: '止める', accelerator: 'CmdOrCtrl+.', click: on((w) => w.command({ type: 'stop' })) },
        { type: 'separator' },
        { label: 'フルスクリーンにする', accelerator: 'Ctrl+CmdOrCtrl+F', click: on((w) => w.window.setFullScreen(!w.window.isFullScreen())) },
        { type: 'separator' },
        { label: '開発者ツール', accelerator: 'Alt+CmdOrCtrl+I', click: on((w) => w.selectedPage()?.webContents.toggleDevTools()) },
        { label: '窓まわりの開発者ツール', click: on((w) => w.ui.webContents.openDevTools({ mode: 'detach' })) },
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
      ],
    },
    {
      role: 'windowMenu',
      submenu: [
        { role: 'minimize', label: 'しまう' },
        { role: 'zoom', label: '拡大/縮小' },
        { type: 'separator' },
        { role: 'front', label: 'すべてを手前に移動' },
        { label: 'すべての窓を閉じる', accelerator: 'Alt+CmdOrCtrl+W', click: () => windows().forEach((w) => w.window.close()) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
