// 「Hane について」に出す、Electron の更新の様子。更新するのは scripts/update-electron.sh で、ここは知らせるだけ。

export interface ElectronUpdate {
  current: string;
  /** ディスクの上の Hane.app に入っている版。動いている間に入れ替わると current と食い違う。読めなければ null。 */
  installed: string | null;
  /** npm の latest。引けなければ null。 */
  latest: string | null;
  /** update-electron.sh が確かめ終え、Hane の終了を待っている版。 */
  ready: string | null;
  /** update-electron.sh の確認が通らなかった版。 */
  failed: string | null;
}

export function describeElectronUpdate({ current, installed, latest, ready, failed }: ElectronUpdate): string {
  if (installed && installed !== current) return `Electron ${installed} に更新済みです。Hane を開き直すと反映されます。`;
  // 待っている間にさらに新しい版が出ても、終了したときに入るのは用意してあるほう。
  if (ready && ready !== current) return `Electron ${ready} の準備ができています。Hane を終了すると更新されます。`;
  if (!latest) return '最新バージョンを確認できませんでした。';
  if (latest === current) return '最新バージョンです。';
  if (latest === failed) return `Electron ${latest} への自動更新に失敗しました。`;
  return `Electron ${latest} があります。自動更新を待っています。`;
}
