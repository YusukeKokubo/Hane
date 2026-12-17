// ページからの画面共有の頼み（getDisplayMedia）に、窓の画面で選ばせて答える。
// macOS の選び窓（useSystemPicker）は Hane のタブを出せず、音声も乗せられないので、自前で選ばせる。
import { randomUUID } from 'node:crypto';
import { desktopCapturer, systemPreferences, type DisplayMediaRequestHandlerHandlerRequest, type Streams, type WebContents } from 'electron';
import { permissionSite } from '../shared/permissions.ts';
import type { ShareSourceView, ShareView } from '../shared/protocol.ts';
import { headless } from './instance.ts';

export interface ShareableTab {
  id: string;
  title: string;
  favicon?: string;
  webContents: WebContents;
}

interface Pending {
  view: ShareView;
  grant: (streams: Streams | null) => void;
  tabs: Map<string, WebContents>;
  /** 窓と画面。id から desktopCapturer の名前へ。 */
  desktop: Map<string, string>;
}

const tabPrefix = 'tab:';

export class ShareRequests {
  private pending: Pending | undefined;
  private readonly changed: () => void;

  constructor(changed: () => void) {
    this.changed = changed;
  }

  view(): ShareView | undefined {
    return this.pending?.view;
  }

  ask(request: DisplayMediaRequestHandlerHandlerRequest, grant: (streams: Streams | null) => void, tabs: ShareableTab[]): void {
    this.answer(null);
    const id = randomUUID();
    this.pending = {
      view: {
        id,
        site: permissionSite(request.securityOrigin) ?? request.securityOrigin,
        audio: request.audioRequested,
        sources: tabs.map((t) => ({ id: tabPrefix + t.id, kind: 'tab', title: t.title, icon: t.favicon })),
        desktop: 'loading',
      },
      grant,
      tabs: new Map(tabs.map((t) => [tabPrefix + t.id, t.webContents])),
      desktop: new Map(),
    };
    this.changed();
    // 窓を見せずに動かしている間は、macOS に画面収録の許可を聞かせないよう、窓と画面を並べない。
    if (headless) this.setDesktop(id, 'listed', []);
    else void this.listDesktop(id);
  }

  /** 画面収録をまだ許していなければ、getSources が macOS に許可を聞かせ、空の一覧が返る。 */
  private async listDesktop(id: string): Promise<void> {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 } });
      if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') return this.setDesktop(id, 'denied', []);
      const pending = this.pending;
      if (pending?.view.id === id) for (const s of sources) pending.desktop.set(s.id, s.name);
      this.setDesktop(
        id,
        'listed',
        sources.map((s) => ({
          id: s.id,
          kind: s.id.startsWith('screen:') ? 'screen' : 'window',
          title: s.name,
          // 頼みが開いている間は状態を送るたびに載るので、PNG より軽い JPEG にする。
          thumbnail: s.thumbnail.isEmpty() ? undefined : `data:image/jpeg;base64,${s.thumbnail.toJPEG(70).toString('base64')}`,
        })),
      );
    } catch {
      this.setDesktop(id, systemPreferences.getMediaAccessStatus('screen') === 'granted' ? 'failed' : 'denied', []);
    }
  }

  private setDesktop(id: string, desktop: ShareView['desktop'], found: ShareSourceView[]): void {
    const pending = this.pending;
    if (pending?.view.id !== id) return;
    pending.view = { ...pending.view, desktop, sources: [...pending.view.sources, ...found] };
    this.changed();
  }

  /** source を省くと断る。音声はタブならそのタブの音、画面なら Mac の音を乗せる。窓には乗せない（窓だけの音は取れない）。 */
  choose(id: string, source: string | undefined, audio: boolean): void {
    const pending = this.pending;
    if (pending?.view.id !== id) return;
    const withAudio = audio && pending.view.audio;
    const tab = source === undefined ? undefined : pending.tabs.get(source);
    const name = source === undefined ? undefined : pending.desktop.get(source);
    if (tab && !tab.isDestroyed()) this.answer({ video: tab.mainFrame, audio: withAudio ? tab.mainFrame : undefined });
    else if (source !== undefined && name !== undefined)
      this.answer({ video: { id: source, name }, audio: withAudio && source.startsWith('screen:') ? 'loopback' : undefined });
    else this.answer(null);
  }

  private answer(streams: Streams | null): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    try {
      pending.grant(streams);
    } catch {
      // 頼んだページが答える前に移ったか閉じた。答える先がないので捨てる。
    }
    this.changed();
  }
}
