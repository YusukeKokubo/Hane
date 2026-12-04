// 設定の窓と本体の受け渡し。設定の正本は本体が持ち、窓は写しを描いて頼むだけ。

export const settingsChannel = { get: 'hane-settings:get', set: 'hane-settings:set' } as const;

export interface SettingsView {
  isDefaultBrowser: boolean;
  keyNavigation: { enabled: boolean; disabledSites: string[] };
}

export type SettingsCommand =
  | { type: 'makeDefaultBrowser' }
  | { type: 'keyNavEnabled'; enabled: boolean }
  | { type: 'keyNavSite'; site: string; disabled: boolean };

/** 頼みの答え。足せなかったときは理由を添える（打ったものがホスト名として読めない、など）。 */
export interface SettingsReply {
  view: SettingsView;
  error?: string;
}
