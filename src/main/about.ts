// 「Hane について」。Hane の版と並べて、Electron と Chromium の版、Electron の更新が要るかを出す。
import { app, net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { describeElectronUpdate } from '../shared/electronUpdate.ts';

/** 最新の版は、開くたびに npm に聞く（常駐して見張らない）。 */
export async function showAbout(): Promise<void> {
  const { electron, chrome } = process.versions;
  const update = describeElectronUpdate({ current: electron!, installed: installedElectron(), latest: await latestElectron(), ready: updaterNote('ready'), failed: updaterNote('failed') });
  app.setAboutPanelOptions({ credits: `Electron ${electron}\nChromium ${chrome}\n\n${update}` });
  app.showAboutPanel();
}

async function latestElectron(): Promise<string | null> {
  try {
    // つながらないときに、パネルが出るのを長く待たせない。
    const response = await net.fetch('https://registry.npmjs.org/electron/latest', { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return null;
    const { version } = (await response.json()) as { version?: unknown };
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

/** 自分の .app にいま入っている版。動いている間に update-electron.sh や bundle.sh が入れ替えることがある。 */
function installedElectron(): string | null {
  try {
    const plist = path.join(path.dirname(process.execPath), '../Frameworks/Electron Framework.framework/Resources/Info.plist');
    return /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(fs.readFileSync(plist, 'utf8'))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** scripts/update-electron.sh が書き置く版（用意できた版と、通らなかった版）。 */
function updaterNote(kind: 'ready' | 'failed'): string | null {
  try {
    return fs.readFileSync(path.join(app.getPath('home'), 'Library/Caches', `hane-electron-update.${kind}`), 'utf8').trim() || null;
  } catch {
    return null;
  }
}
