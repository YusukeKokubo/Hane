// メニューとキーボードショートカット。押されたら前面の窓へ頼む。
import { Menu, type MenuItemConstructorOptions } from 'electron';
import type { HaneWindow } from './window.ts';

export function installMenu(front: () => HaneWindow | undefined, newWindow: () => void): void {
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
    { role: 'appMenu' },
    {
      label: 'ファイル',
      submenu: [
        { label: '新しいタブ', accelerator: 'CmdOrCtrl+T', click: on((w) => w.newTab()) },
        { label: '新しい窓', accelerator: 'CmdOrCtrl+N', click: newWindow },
        { label: 'アドレスを開く', accelerator: 'CmdOrCtrl+L', click: on((w) => w.focusAddress()) },
        { label: '1Password で入力', accelerator: 'CmdOrCtrl+\\', click: on((w) => w.fillPassword()) },
        { type: 'separator' },
        { label: 'タブを閉じる', accelerator: 'CmdOrCtrl+W', click: on((w) => w.closeTab()) },
        { label: '閉じたタブを開き直す', accelerator: 'Shift+CmdOrCtrl+T', click: on((w) => w.reopenClosedTab()) },
      ],
    },
    { role: 'editMenu' },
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
        { label: '止める', accelerator: 'CmdOrCtrl+.', click: on((w) => w.command({ type: 'stop' })) },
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
        { label: '次のタブ', accelerator: 'Ctrl+Tab', click: on((w) => w.selectRelative(1)) },
        { label: '前のタブ', accelerator: 'Ctrl+Shift+Tab', click: on((w) => w.selectRelative(-1)) },
        { type: 'separator' },
        ...tabNumbers,
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
