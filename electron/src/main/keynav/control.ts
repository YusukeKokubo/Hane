// hanectl の keynav 系の命令と、確かめ用の key 命令。control.ts からは default の枝でここへ渡す。
import type { HaneWindow } from '../window.ts';
import type { KeyNav } from './index.ts';

export const keyNavHelp = `  keynav                   キー操作を使わないサイトの一覧
  keynav-disable <ホスト>  そのサイト（サブドメインも）でキー操作を使わない。開いているページにも効く
  keynav-enable <ホスト>   使わないサイトの一覧から外す
  key <名前>               ページへ本物に近いキーを送る（j、G、Escape、shift+g など）。キー操作の確かめ用`;

/** 受け持ちでなければ undefined。 */
export function keyNavControl(name: string, arg: string, keyNav: KeyNav, w: HaneWindow): string | Promise<string> | undefined {
  switch (name) {
    case 'keynav':
      return keyNav.disabledSites().join('\n') || '（なし）';
    case 'keynav-disable':
    case 'keynav-enable': {
      if (!arg) throw new Error('ホストがない');
      const site = keyNav.setDisabled(arg, name === 'keynav-disable');
      return `${site} を${name === 'keynav-disable' ? '使わない一覧に入れた' : '使わない一覧から外した'}\n${keyNav.disabledSites().join('\n')}`;
    }
    case 'key': {
      const page = w.selectedPage();
      if (!page) throw new Error('選んでいるタブにページがない（まっさらなタブ）');
      sendKey(page.webContents, arg);
      // キーの効きは非同期（ページ内のスクリプト、本体への頼み）なので、一拍おいて返す。
      return new Promise((resolve) => setTimeout(() => resolve(`key ${arg}`), 150));
    }
    default:
      return undefined;
  }
}

const named: Record<string, string> = { escape: 'Escape', esc: 'Escape', enter: 'Return', return: 'Return', tab: 'Tab', backspace: 'Backspace', space: ' ' };
const modifierNames: Record<string, 'shift' | 'control' | 'alt' | 'meta'> = { shift: 'shift', ctrl: 'control', control: 'control', alt: 'alt', opt: 'alt', cmd: 'meta', meta: 'meta' };

/** keyDown、char、keyUp の順に送る。char を送らないと keypress や入力欄への文字が出ない。 */
function sendKey(wc: Electron.WebContents, spec: string): void {
  const parts = spec.split('+');
  const key = parts.pop() ?? '';
  const modifiers = parts.map((p) => modifierNames[p.toLowerCase()]).filter((m) => m !== undefined);
  const keyCode = named[key.toLowerCase()] ?? key;
  if (!keyCode) throw new Error('キーの名前がない');
  const isChar = [...keyCode].length === 1;
  // 大文字は shift 付きで送る。
  if (isChar && keyCode !== keyCode.toLowerCase() && !modifiers.includes('shift')) modifiers.push('shift');
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (isChar || keyCode === 'Return') wc.sendInputEvent({ type: 'char', keyCode, modifiers });
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}
