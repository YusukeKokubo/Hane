// hanectl の keynav 系の命令。control.ts からは default の枝でここへ渡す。
import type { KeyNav } from './index.ts';

export const keyNavHelp = `  keynav                   キー操作を使わないサイトの一覧
  keynav-disable <ホスト>  そのサイト（サブドメインも）でキー操作を使わない。開いているページにも効く
  keynav-enable <ホスト>   使わないサイトの一覧から外す（キー操作の確かめは press で）`;

/** 受け持ちでなければ undefined。 */
export function keyNavControl(name: string, arg: string, keyNav: KeyNav): string | Promise<string> | undefined {
  switch (name) {
    case 'keynav':
      return keyNav.disabledSites().join('\n') || '（なし）';
    case 'keynav-disable':
    case 'keynav-enable': {
      if (!arg) throw new Error('ホストがない');
      const site = keyNav.setDisabled(arg, name === 'keynav-disable');
      return `${site} を${name === 'keynav-disable' ? '使わない一覧に入れた' : '使わない一覧から外した'}\n${keyNav.disabledSites().join('\n')}`;
    }
    default:
      return undefined;
  }
}
