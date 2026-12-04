// 設定の窓の画面。本体から写しを受けて描き、変えたいことは頼むだけ。
import type { HaneSettingsApi } from '../preload/settings.ts';
import type { SettingsCommand, SettingsView } from '../shared/settings.ts';

declare global {
  interface Window {
    haneSettings: HaneSettingsApi;
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const defaultStatus = $('default-status');
const makeDefault = $<HTMLButtonElement>('make-default');
const keyNavEnabled = $<HTMLInputElement>('keynav-enabled');
const sitesSection = $('sites-section');
const sites = $<HTMLUListElement>('sites');
const newSite = $<HTMLInputElement>('new-site');
const siteError = $('site-error');

function render(view: SettingsView): void {
  defaultStatus.hidden = !view.isDefaultBrowser;
  makeDefault.hidden = view.isDefaultBrowser;
  keyNavEnabled.checked = view.keyNavigation.enabled;
  sitesSection.hidden = !view.keyNavigation.enabled;
  sites.replaceChildren(
    ...view.keyNavigation.disabledSites.map((site) => {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = site;
      const remove = document.createElement('button');
      remove.textContent = '⊖';
      remove.title = '一覧から外す';
      remove.addEventListener('click', () => void send({ type: 'keyNavSite', site, disabled: false }));
      item.append(name, remove);
      return item;
    }),
  );
}

/** 足せなかったら false。 */
async function send(command: SettingsCommand): Promise<boolean> {
  const reply = await window.haneSettings.set(command);
  render(reply.view);
  siteError.hidden = reply.error === undefined;
  siteError.textContent = reply.error ?? '';
  return reply.error === undefined;
}

const refresh = async () => render(await window.haneSettings.get());

makeDefault.addEventListener('click', () => void send({ type: 'makeDefaultBrowser' }));
keyNavEnabled.addEventListener('change', () => void send({ type: 'keyNavEnabled', enabled: keyNavEnabled.checked }));
newSite.addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter' || e.isComposing || newSite.value.trim() === '') return;
  if (await send({ type: 'keyNavSite', site: newSite.value, disabled: true })) newSite.value = '';
});
// メニューや hanectl で変わったものは、窓が前に出たときに読み直して合わせる。
window.addEventListener('focus', () => void refresh());
void refresh();
