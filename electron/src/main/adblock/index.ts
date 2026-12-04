// 広告ブロック。同梱のフィルタ（EasyList と AdGuard Japanese）で通信と見た目を止め、⌥右クリックで隠した要素を CSS で当てる。
// 組んだエンジンは置き場に直列化してとっておき、フィルタが変わったときだけ組み直す。
import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { ipcMain, type Session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { hidingCSS, siteFor } from '../../shared/hidden-elements.ts';
import { instanceDir } from '../instance.ts';
import { readJSON, writeJSON } from '../storage.ts';
import { engineKey } from './cache.ts';
import { loadHidden, saveHidden } from './hidden.ts';

/** 組み方（config）を変えたら上げる。 */
const recipe = 1;
const filtersDir = path.join(__dirname, '..', 'resources', 'filters');
const engineFile = path.join(instanceDir, 'adblock-engine.bin');
const metaFile = path.join(instanceDir, 'adblock-engine.json');
const hiddenFile = path.join(instanceDir, 'hidden-elements.json');

interface EngineMeta {
  key: string;
  network: number;
  cosmetic: number;
}

type State = { kind: 'preparing' } | { kind: 'ready'; network: number; cosmetic: number; built: boolean } | { kind: 'failed'; message: string };

const hidden = loadHidden(hiddenFile);
let state: State = { kind: 'preparing' };
let blocked = 0;
let engine: ElectronBlocker | undefined;
let registered = false;
let enabledSessions = 0;

function readLists(): { name: string; text: string }[] {
  return fs
    .readdirSync(filtersDir)
    .filter((n) => n.endsWith('.txt'))
    .sort()
    .map((name) => ({ name, text: fs.readFileSync(path.join(filtersDir, name), 'utf8') }));
}

function loadEngine(): { blocker: ElectronBlocker; meta: EngineMeta; built: boolean } {
  const lists = readLists();
  const key = engineKey(lists, recipe);
  const meta = readJSON<EngineMeta>(metaFile);
  if (meta?.key === key) {
    try {
      return { blocker: ElectronBlocker.deserialize(fs.readFileSync(engineFile)), meta, built: false };
    } catch {
      // 版違いなどで読めなければ組み直す。
    }
  }
  const blocker = ElectronBlocker.parse(lists.map((l) => l.text).join('\n'));
  const filters = blocker.getFilters();
  const built: EngineMeta = { key, network: filters.networkFilters.length, cosmetic: filters.cosmeticFilters.length };
  fs.mkdirSync(instanceDir, { recursive: true });
  fs.writeFileSync(engineFile, blocker.serialize());
  writeJSON(metaFile, built);
  return { blocker, meta: built, built: true };
}

/**
 * エンジンを用意して、渡したセッションに効かせる。これが終わるまでページを読ませないこと
 * （起動の初めにブロックしていないページが出る時間を作らない）。失敗してもブラウザは使えるよう、例外は投げず状態に残す。
 */
export function enableAdBlock(session: Session): void {
  registerHandlers();
  session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'preload-adblock.cjs') });
  if (state.kind !== 'ready') {
    try {
      const { blocker, meta, built } = loadEngine();
      blocker.on('request-blocked', () => blocked++);
      engine = blocker;
      state = { kind: 'ready', network: meta.network, cosmetic: meta.cosmetic, built };
    } catch (error) {
      state = { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
      return;
    }
  }
  if (engine && !engine.isBlockingEnabled(session)) {
    // 部品はセッションごとに ipcMain.handle で口を開くので、二つ目のプロファイルで同じ口が重なって投げる。
    // 口の答えはどのセッションでも同じエンジンが返すだけなので、前のものを外してから当てる。
    if (enabledSessions > 0) {
      ipcMain.removeHandler('@ghostery/adblocker/inject-cosmetic-filters');
      ipcMain.removeHandler('@ghostery/adblocker/is-mutation-observer-enabled');
    }
    engine.enableBlockingInSession(session);
    // 部品は応答の頭を全部の通信で本体へ回すが、手を入れるのはページとフレームの CSP だけ。
    // 本体への往復は通信一つごとに重いので、要る種類だけに掛け直す（同じ口は後から当てたもので置き換わる）。
    const blocker = engine;
    session.webRequest.onHeadersReceived({ urls: ['<all_urls>'], types: ['mainFrame', 'subFrame'] }, (details, callback) =>
      blocker.onHeadersReceived(details, callback),
    );
    enabledSessions++;
  }
}

function registerHandlers(): void {
  if (registered) return;
  registered = true;
  // ページ内（preload）から。フレームの URL のサイトに当てる CSS を返す。
  ipcMain.handle('hane:hidden-css', (_event, url: unknown) => {
    const site = typeof url === 'string' ? siteFor(url) : undefined;
    return site ? hidingCSS(hidden.selectors(site)) : '';
  });
  // 最上位のフレームからだけ受ける。
  ipcMain.on('hane:hide-element', (event, selector: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame || typeof selector !== 'string') return;
    const site = siteFor(event.sender.getURL());
    if (site && hidden.add(selector, site)) saveHidden(hiddenFile, hidden);
  });
}

export function adblockText(currentURL?: string): string {
  const lines: string[] = [];
  switch (state.kind) {
    case 'preparing':
      lines.push('フィルタリスト: 準備中');
      break;
    case 'failed':
      lines.push(`フィルタリスト: 失敗（${state.message}）`);
      break;
    case 'ready':
      lines.push(`フィルタリスト: 有効（ネットワーク ${state.network} 件、見た目 ${state.cosmetic} 件、${state.built ? '今回組んだ' : '置き場から読んだ'}）`);
      break;
  }
  lines.push(`効かせているセッション: ${enabledSessions}、止めた通信: ${blocked} 件`);
  const site = currentURL ? siteFor(currentURL) : undefined;
  lines.push(`隠した要素: ${hidden.elements.length} 件（${hidden.sites().length} サイト）${site ? `、このサイト ${hidden.selectors(site).length} 件` : ''}`);
  return lines.join('\n');
}
