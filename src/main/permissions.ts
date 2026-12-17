// ページからの権限の頼みに答える。決まりは shared/permissions.ts で、ここは聞くことと覚えることだけ。
import { dialog, type BaseWindow, type Session } from 'electron';
import {
  judgePermission,
  permissionKey,
  permissionLabel,
  permissionSite,
  rememberPermission,
  type Decision,
  type SavedPermissions,
} from '../shared/permissions.ts';
import { headless } from './instance.ts';
import { readJSON, writeJSON } from './storage.ts';

export class Permissions {
  private saved: SavedPermissions;
  /** 答えを待っている頼み。同じ頼みが重なっても、聞くのは一度にする。 */
  private readonly asking = new Map<string, Promise<Decision>>();

  private readonly file: string;
  private readonly parent: () => BaseWindow | undefined;

  constructor(file: string, parent: () => BaseWindow | undefined) {
    this.file = file;
    this.parent = parent;
    this.saved = readJSON<{ sites: SavedPermissions }>(file)?.sites ?? {};
  }

  attach(session: Session): void {
    session.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const key = permissionKey(permission, 'externalURL' in details ? details.externalURL : undefined);
      void this.answer(key, permissionSite(details.requestingUrl)).then((decision) => callback(decision === 'allow'));
    });
    // 聞かずに確かめるだけの口（Notification.permission など）。ここでは聞けないので、もう許してあるものだけ通す。
    session.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
      const site = permissionSite(requestingOrigin || details.requestingUrl);
      return judgePermission(permission, site, this.saved) === 'allow';
    });
    // 何を映すかは macOS の選び窓（15 以降）で持ち主が毎回選ぶ。選び窓が出せないときだけ、この handler が呼ばれて断る。
    session.setDisplayMediaRequestHandler((_request, callback) => callback(null), { useSystemPicker: true });
  }

  list(): SavedPermissions {
    return this.saved;
  }

  /** 答えを覚える。decision を省くと忘れ、key も省くとそのサイトの答えを全部忘れる。 */
  set(site: string, key?: string, decision?: Decision): void {
    for (const k of key ? [key] : Object.keys(this.saved[site] ?? {})) this.saved = rememberPermission(this.saved, site, k, decision);
    writeJSON(this.file, { version: 1, sites: this.saved });
  }

  private answer(key: string, site: string | undefined): Promise<Decision> {
    const judged = judgePermission(key, site, this.saved);
    if (judged !== 'ask' || !site) return Promise.resolve(judged === 'allow' ? 'allow' : 'deny');
    const pending = `${site} ${key}`;
    let asking = this.asking.get(pending);
    if (!asking) {
      asking = this.ask(site, key).finally(() => this.asking.delete(pending));
      this.asking.set(pending, asking);
    }
    return asking;
  }

  private async ask(site: string, key: string): Promise<Decision> {
    const parent = this.parent();
    // 窓を見せずに動かしているときは答える人がいないので、覚えずに断る（確かめでは hanectl permission で先に決めておく）。
    if (headless || !parent) return 'deny';
    const { response } = await dialog.showMessageBox(parent, {
      type: 'question',
      message: `${new URL(site).host} が${permissionLabel(key)}を求めています`,
      detail: 'この選択はサイトごとに記憶されます。「ファイル」メニューの「このサイトの権限設定をリセット」で取り消せます。',
      buttons: ['許可しない', '許可'],
      defaultId: 0,
      cancelId: 0,
    });
    const decision: Decision = response === 1 ? 'allow' : 'deny';
    this.set(site, key, decision);
    return decision;
  }
}
