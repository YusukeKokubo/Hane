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
const recipe = 2;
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
const attachedSessions = new WeakSet<Session>();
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
  // 動的 SPA で DOM 変更のたびに querySelectorAll と IPC が走り続けるのを避けるため、
  // MutationObserver は止め、初期ルール（ホスト名ルール＋DOMContentLoaded 時の走査）だけを使う。
  const blocker = ElectronBlocker.parse(lists.map((l) => l.text).join('\n'), { enableMutationObserver: false });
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
  if (state.kind !== 'ready') {
    try {
      const { blocker, meta, built } = loadEngine();
      blocker.on('request-blocked', () => blocked++);
      engine = blocker;
      state = { kind: 'ready', network: meta.network, cosmetic: meta.cosmetic, built };
    } catch (error) {
      state = { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
      registerHandlers();
      session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'preload-adblock.cjs') });
      return;
    }
  }
  registerHandlers();
  if (attachedSessions.has(session)) return;
  attachedSessions.add(session);
  session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'preload-adblock.cjs') });
  if (engine) {
    const blocker = engine;
    // data: や blob: などの通信で本体を往復させないよう、外部通信のスキームに絞る。
    session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, callback) =>
      blocker.onBeforeRequest(details, callback),
    );
    // 応答の頭を手入れするのはページとフレームの CSP だけなので、種類も絞る。
    session.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'], types: ['mainFrame', 'subFrame'] }, (details, callback) =>
      blocker.onHeadersReceived(details, callback),
    );
    enabledSessions++;
  }
}

function registerHandlers(): void {
  if (registered) return;
  registered = true;
  // 広告ブロックの preload から（どのセッションでも同じエンジンが答えるので口は一度だけ開く）。
  ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event, url, msg) => engine?.onInjectCosmeticFilters(event, url, msg));
  ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', (event) => (engine ? engine.onIsMutationObserverEnabled(event) : false));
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

/** そのページのサイトで隠した要素の数。 */
export function hiddenCount(url: string): number {
  const site = siteFor(url);
  return site ? hidden.selectors(site).length : 0;
}

/** そのページのサイトで隠した要素をすべて戻し、戻した数を返す。当てた CSS は読み込み直すまで残るので、ページは呼んだ側で読み直す。 */
export function unhideSite(url: string): number {
  const site = siteFor(url);
  const removed = site ? hidden.removeAll(site) : 0;
  if (removed > 0) saveHidden(hiddenFile, hidden);
  return removed;
}
