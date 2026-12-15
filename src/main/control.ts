// hanectl からの命令を受ける。ソケットに一行の JSON（{ args }）が来て、一つの JSON（{ ok, text }）を返す。
import { Menu, app, clipboard, nativeImage, screen, type MenuItem, type WebContents } from 'electron';
import fs from 'node:fs';
import net from 'node:net';
import { resolveAddress, searchURL } from '../shared/address.ts';
import { judgePermission, permissionSite, type SavedPermissions } from '../shared/permissions.ts';
import { UNGROUPED } from '../shared/tabs.ts';
import { adblockText } from './adblock/index.ts';
import { controlSocket, headless, instance, reveal } from './instance.ts';
import { ControlError, UNGROUPED_NAME, batchCommands, findTab, groupName, hoistTab, integer, rejectGluedOptions, tabRef, takeFlag, takeOption } from './control/args.ts';
import { openPopups } from './popups.ts';
import { certErrorsCommand, credentialsCommand, watchTrust } from './control/trust.ts';
import { pageCommand, pageNames, untilDialog } from './control/pageCommands.ts';
import { helpFor, nearCommands, pageHelp } from './control/help.ts';
import type { Page } from './page.ts';
import { statsText } from './control/stats.ts';
import { downloadsText } from './control/downloads.ts';
import { openSettings, settingsContents } from './settings.ts';
import { clearSiteData, readMarkdown, writePDF } from './pageActions.ts';
import { keyNavControl, keyNavHelp } from './keynav/control.ts';
import type { KeyNav } from './keynav/index.ts';
import { requireAlive } from './frames.ts';
import type { Profile } from './profiles.ts';
import type { HaneWindow } from './window.ts';
import { activity, withCommand } from './activity.ts';
import { activityLine, maskArgs } from '../shared/activity.ts';

export interface ControlContext {
  front(): HaneWindow | undefined;
  buildTime: string;
  keyNav: KeyNav;
  /** 組を映す窓を、前に出さずに開く。 */
  openWindow(profile: Profile, groupId: string): HaneWindow;
}

type Reply = string | Promise<string>;

export function startControlServer(context: ControlContext): void {
  watchTrust(instance !== 'default');
  fs.rmSync(controlSocket, { force: true });
  const server = net.createServer((socket) => {
    let buffer = '';
    // hanectl が答えを待たずに終わったら（時間切れや Ctrl-C）、走っている命令に知らせる。打ち込みはそこで止まる。
    const abort = new AbortController();
    let replied = false;
    socket.on('close', () => {
      if (!replied) abort.abort();
    });
    socket.on('error', () => {});
    socket.on('data', async (chunk) => {
      buffer += chunk.toString('utf8');
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      const { args } = JSON.parse(buffer.slice(0, newline)) as { args: string[] };
      const entry = activity.begin(args, selectedTabText(context));
      let reply: { ok: boolean; text: string };
      try {
        reply = { ok: true, text: await withCommand(`hanectl ${maskArgs(args).join(' ')}`, abort.signal, () => run(context, args)) };
      } catch (error) {
        reply = { ok: false, text: error instanceof Error ? error.message : String(error) };
      }
      activity.end(entry, reply.ok, reply.text);
      replied = true;
      if (!socket.destroyed) socket.end(JSON.stringify(reply) + '\n');
    });
  });
  server.listen(controlSocket);
  app.on('will-quit', () => {
    server.close();
    fs.rmSync(controlSocket, { force: true });
  });
}

const help = `命令:
  help [命令]              この一覧。命令を指すと、その説明だけ
  ui                       窓の様子（実体、pid、作った時刻、組、タブ）
  tab                      選んでいるタブの一行（open や click などの返事も、この一行だけ）
  windows                  前の窓のプロファイルで開いている窓と、それぞれが映している組（* が前の窓）
  window-new <組の名前>    その組を映す窓を、前に出さずに開く（組がなければ作る。もう映している窓があればそれを返す）。
                           エージェントはここで自分の窓を開き、タブを名札（--tab @…）で指して働くと、
                           持ち主の窓の選んでいるタブや組と取り合わない。名札で指した命令は、そのタブの組を映している窓に届く
  window-close <win-…>     その窓を閉じる（タブは組に残る）。window-new で開いた窓を片付ける
  tabs                     今の組のタブ（* が選んでいるもの。行の終わりの @… は、並びが変わっても同じタブを指す名札）。
                           ページが開いた小窓（ログインや支払い）も popup-1 のような名前で後ろに並ぶ
  open [--tab <番号|名札>] [--search] <URL>
                           選んでいるタブ（--tab ならそのタブ）で開き、読み込み終わるまで待つ（読み込めなければ失敗。
                           つながらずに切れたときは一度だけ読み直す）。URL として読めなければ断る。検索は --search を付ける
  new [--background] [--tab <名札>] [--search] [URL]
                           タブを足して選ぶ。--background は選ばずに裏で開く（持ち主の見ている画面を取らない）。
                           --tab はそのタブの右に足す（そのタブの組を映している窓で）
  select <番号|名札>       今の組の n 番目か、その名札のタブを選ぶ
  close [番号|名札|popup-N]  タブか小窓を閉じる（省くと選んでいるタブ）
  back | forward | reload [--hard]
                           戻る・進む・読み込み直す（読み込み終わるまで待つ）。--hard はキャッシュを使わずに読み込み直す
  swipe left|right         Magic Mouse を二本指で左（戻る）・右（進む）へ払ったことにする。端に矢印も出る
  downloads                ダウンロードの一覧（新しい順。状態、受け取った大きさ、保存先）
  ui-eval <JS>             窓まわりの画面で JS を走らせる
  groups                   組の一覧（[ ] が今の組、^ がバーに並べている組）
  group <名前>             組を切り替える（「グループなし」で組に入っていないタブ）
  group-new <名前>         組を作って切り替える
  menu <項目名>            メニューの項目を押す（例: menu 新しいタブ）
  read                     選んでいるタブの本文を Markdown で（題名とアドレスが頭に付く。ナビやフッターは落とす）
  pdf <保存先>             選んでいるタブを PDF に書き出す（印刷と同じ組み方。背景も入れる）
  clear-site-data          選んでいるタブのページに送られる cookie と、その origin の保存データを聞かずに消して読み直す
  window-screenshot <保存先>  窓全体（窓まわり＋ページ）を CSS の画素の PNG で撮る
  stats                    プロセスごとのメモリと CPU（30 秒ならし）、それぞれが描いているページ（別のサイトの iframe も）と
                           その JS ヒープ・DOM の数、見ていないのに CPU を食っているページ
  history [件数]           最近の履歴（既定は10件。回数と見ていた秒数つき）
  activity [--limit N] [--tab <名札|popup-N>]
                           hanectl で走らせた命令（時刻、選ばれていたタブ、かかった時間、結果。走っているものは実行中）と、
                           タブと小窓の開閉（きっかけつき: hanectl の命令、keynav のキー、ページ、メニュー、窓の画面）を古い順に
                           （既定は最後の30件）。打った文字列とパスワードは長さだけ。本体が終わるまでメモリにだけ持つ
  suggest <文字>           アドレスバーの補完の候補（* は打った続きとして補えるもの）
  adblock                  広告ブロックの様子（ルールの数、準備ができているか、止めた通信、隠した要素）
  permissions              今のプロファイルで覚えている、サイトごとの権限の答え
  permission <サイト> <名前> allow|deny|forget
                           権限の答えを覚える・忘れる（サイトは https://example.com の形、名前は notifications、media、
                           clipboard-read、geolocation、openExternal:mailto など）。窓を見せずに動かしている間は
                           聞かずに断るので、確かめる前にここで決めておく
  settings-eval <JS>       設定の窓（開いていなければ開く）で JS を走らせ、値を JSON で返す
  settings-screenshot <保存先>  設定の窓を PNG で撮る
  show                     窓を見せずに動かしている実体（HANE_HEADLESS=1）の窓を、起こし直さずに見せる。
                           ログインのように人が手で触る場面で使う。見せた後は、権限やダイアログを持ち主に聞く
  quit                     終える
  start                    動いていなければ起こす（普段使いの実体は ~/Applications の Hane.app で起こす）
  restart                  終えて、プロセスが消えるのを待ってから起こし直す（作り直した Hane.app に入れ替えた後など）
  batch <命令>…            一つの引数を一行の命令として、順に走らせて返事を並べる（各行の頭に $ 命令）。--stdin なら一行に一つ
                           （空行と # の行は飛ばす。頭の hanectl は省ける）。失敗したらそこで止め、それまでの返事ごと失敗として返す。
                           例: hanectl batch 'open example.com' 'click text=More' 'wait --idle' 'snapshot --diff'
  credentials [<サイト> <ユーザー名> <パスワード> | --clear]
                           HTTP の認証（Basic など）を求められたら、決めたユーザー名とパスワードで答える（サイトは host、
                           host:port、URL。番号まで書いたほうを先に使う）。覚えるのは終えるまでで、ファイルには書かない。
                           何も指さなければ一覧と、最近求められた認証。決めていなければ認証は取り消され、401 のページが出る
  cert-errors [ignore [<ホスト>…] | check]
                           自己署名などの証明書の誤りを見逃して読み込む（ホストを省くとすべて）。check で見逃すのをやめる
                           （一度見逃したホストは、Chromium が終えるまで覚えている）。何も指さなければ今の様子と最近の誤り。
                           開発用の実体だけ
  clipboard [read [--html]] | clipboard write <文字列>
                           OS のクリップボード（持ち主のものと共有）を読む・書く。ページの「コピー」を押した結果を読んだり、
                           書いてから press cmd+v で貼ったりする
${keyNavHelp}`;

/** 前の命令が終わったときに選ばれていたタブ。持ち主が間に切り替えたかを見る。 */
let seen: { w: HaneWindow; id: string | undefined } | undefined;

async function run(context: ControlContext, args: string[]): Promise<string> {
  const [name = 'help', ...rest] = hoistTab(args);
  rejectGluedOptions(rest);
  const front = context.front();
  const w = front && windowOfTab(front, rest);
  try {
    if (w) requireSameSelection(w, name, rest);
    return await dispatch(context, w, name, rest);
  } finally {
    // 失敗でも覚え直す。止めた後に同じ命令を送り直せば、今選んでいるタブに効く。
    if (w && !w.window.isDestroyed()) seen = { w, id: w.store.selectedId() };
  }
}

/** --tab の名札が指すタブの組を映している窓。名札でなければ、どの窓も映していなければ前の窓。 */
function windowOfTab(front: HaneWindow, rest: string[]): HaneWindow {
  const spec = rest[rest.indexOf('--tab') + 1];
  if (!rest.includes('--tab') || !spec?.startsWith('@')) return front;
  const found = front.store.tabs.filter((t) => t.id.startsWith(spec.slice(1)));
  if (found.length !== 1) return front;
  const { profile } = front;
  return profile.windows.find((w) => w.id === profile.store.windowOfPage(found[0]!.id)) ?? front;
}

/** --tab を付けずに、選んでいるタブに効く命令か。 */
function usesSelectedTab(name: string, rest: string[]): boolean {
  if (rest.includes('--tab')) return false;
  if (name === 'close') return rest.length === 0;
  return pageNames.has(name) || ['open', 'back', 'forward', 'reload', 'swipe', 'read', 'pdf', 'clear-site-data'].includes(name);
}

/**
 * 前の命令の後に選んでいるタブが変わっていたら、--tab のない命令を止める。
 * 選んでいるタブは持ち主と共有なので、持ち主が切り替えた先（別の組のタブも）を知らずに押さないため。
 */
function requireSameSelection(w: HaneWindow, name: string, rest: string[]): void {
  if (!seen || !usesSelectedTab(name, rest)) return;
  const now = w.store.selectedId();
  if (seen.w === w && seen.id === now) return;
  const describe = (window: HaneWindow, id: string | undefined) =>
    id === undefined ? '（なし）' : `${tabRef(id)}（組「${groupName(window.store.groups, window.store.groupOf(id) ?? '')}」）`;
  const change = seen.w === w ? `${describe(w, seen.id)} → ${describe(w, now)}` : '前に出ている窓が別の窓に替わった';
  throw new ControlError(
    `選んでいるタブが前の命令の後に変わった（${change}）。持ち主が切り替えたのかもしれないので、何もせずに止めた。\n` +
      `自分のタブに効かせるなら --tab <名札> で指すこと。今選んでいるタブでよければ、同じ命令をもう一度送る。\n${tabText(w)}`,
  );
}

function dispatch(context: ControlContext, target: HaneWindow | undefined, name: string, rest: string[]): Reply {
  const arg = rest.join(' ');
  const fullHelp = `${help}\n${pageHelp}`;
  if (name === 'help') {
    if (!arg) return fullHelp;
    const one = helpFor(fullHelp, arg);
    if (!one) throw new Error(unknownCommand(fullHelp, arg));
    return one;
  }
  if (name === 'quit') {
    setImmediate(() => app.quit());
    return 'quit';
  }
  if (name === 'batch') return batch(context, rest);
  if (name === 'clipboard') return clipboardCommand(rest);
  if (name === 'activity') return activityCommand([...rest]);
  if (name === 'credentials') return credentialsCommand(rest);
  if (name === 'cert-errors') return certErrorsCommand(rest, instance !== 'default');
  const w = target;
  if (!w) throw new Error('窓がない');
  const paged = pageCommand({ w, uiText: () => uiText(w, context.buildTime) }, name, rest);
  if (paged) return paged;
  switch (name) {
    case 'ui':
      return uiText(w, context.buildTime);
    case 'tab':
      return tabText(w);
    case 'tabs':
      return tabsText(w);
    case 'open': {
      const tab = takeOption(rest, '--tab');
      const url = address(rest, takeFlag(rest, '--search'));
      if (url === undefined) throw new ControlError('開く先がない');
      if (tab === undefined) return loaded(w, w.open(url));
      const { id } = tabOf(w, tab);
      return loaded(w, w.open(url, undefined, id), id);
    }
    case 'new': {
      const background = takeFlag(rest, '--background');
      const beside = takeOption(rest, '--tab');
      const url = address(rest, takeFlag(rest, '--search'));
      const before = new Set(w.store.tabs.map((t) => t.id));
      const page = w.newTab(url, { select: !background, after: beside === undefined ? undefined : tabOf(w, beside).id });
      return loaded(w, page, w.store.tabs.find((t) => !before.has(t.id))?.id);
    }
    case 'select':
      w.select(tabOf(w, arg).id);
      return tabText(w);
    case 'close': {
      const popup = openPopups().find((p) => p.name === arg);
      if (popup) {
        popup.window.close();
        return tabText(w);
      }
      w.closeTab(arg ? tabOf(w, arg).id : undefined);
      return tabText(w);
    }
    case 'back':
    case 'forward':
    case 'reload': {
      const page = requirePage(w);
      const hard = rest[0] === '--hard';
      if (rest.length > (name === 'reload' && hard ? 1 : 0)) throw new Error(`${name} に余分な引数がある: ${rest.join(' ')}`);
      if (hard) page.webContents.reloadIgnoringCache();
      else w.command({ type: name });
      return loaded(w, page);
    }
    case 'swipe': {
      if (arg !== 'left' && arg !== 'right') throw new ControlError('使い方: swipe left|right');
      const page = requirePage(w);
      w.window.emit('swipe', {}, arg);
      return loaded(w, page);
    }
    case 'ui-eval':
      return w.ui.webContents.executeJavaScript(arg, true).then((v) => JSON.stringify(v, null, 2) ?? 'undefined');
    case 'history':
      return w.profile.history.store
        .recent(Number(arg) || 10)
        .map((e) => `${new Date(e.lastVisit).toLocaleString('ja-JP')}  ${e.visitCount}回（打 ${e.typedCount}、リンク ${e.linkCount}）${Math.round(e.viewedSeconds)}秒  ${e.title || '-'}  ${e.url}`)
        .join('\n') || '（履歴なし）';
    case 'suggest':
      return w.profile.history.store.suggest(arg).map((s) => `${s.completion ? '*' : ' '} ${s.text}  ${s.title}`).join('\n') || '（候補なし）';
    case 'adblock':
      return adblockText(w.selectedPage()?.webContents.getURL());
    case 'permissions':
      return permissionsText(w.profile.permissions.list());
    case 'permission': {
      const [target, key, decision] = rest;
      const site = permissionSite(target);
      if (!site || !key || !(decision === 'allow' || decision === 'deny' || decision === 'forget')) {
        throw new Error('使い方: permission <サイト> <名前> allow|deny|forget');
      }
      if (decision !== 'forget' && judgePermission(key, site, {}) !== 'ask') throw new Error(`${key} は聞かずに決まる権限なので、覚えられない`);
      w.profile.permissions.set(site, key, decision === 'forget' ? undefined : decision);
      return permissionsText(w.profile.permissions.list());
    }
    case 'show':
      if (!reveal()) return `窓はもう見えている\n${uiText(w, context.buildTime)}`;
      w.window.focus();
      return uiText(w, context.buildTime);
    case 'downloads':
      return downloadsText(w.downloads);
    case 'groups':
      return groupsText(w);
    case 'windows':
      return windowsText(w);
    case 'window-close': {
      const found = w.profile.windows.find((other) => windowRef(other) === arg);
      if (!found) throw new ControlError(`窓 ${arg} はない。windows で確かめること。`);
      return new Promise((resolve) => {
        found.window.once('closed', () => setImmediate(() => resolve(windowsText(context.front() ?? w))));
        found.window.close();
      });
    }
    case 'window-new': {
      if (!arg) throw new ControlError('組の名前がない。例: window-new 作業');
      const store = w.profile.store;
      let id = arg === UNGROUPED_NAME ? UNGROUPED : store.groups.find((g) => g.name === arg)?.id;
      const shown = id === undefined ? undefined : w.profile.windows.find((other) => other.id === store.shownBy(id!));
      if (shown) return `（組「${arg}」はもう窓 ${windowRef(shown)} が映している）\n${uiText(shown, context.buildTime)}\n${ownWindowHint}`;
      if (id === undefined) {
        id = crypto.randomUUID();
        store.addGroup(id, arg);
      }
      return `${uiText(context.openWindow(w.profile, id), context.buildTime)}\n${ownWindowHint}`;
    }
    case 'stats':
      return statsText(w);
    case 'group': {
      const id = arg === UNGROUPED_NAME ? UNGROUPED : w.store.groups.find((g) => g.name === arg)?.id;
      if (id === undefined) throw new Error(`組「${arg}」はない`);
      w.command({ type: 'switchGroup', id });
      return uiText(w, context.buildTime);
    }
    case 'group-new':
      if (!arg) throw new Error('組の名前がない');
      w.command({ type: 'createGroup', name: arg });
      return uiText(w, context.buildTime);
    case 'menu': {
      const item = findMenuItem(Menu.getApplicationMenu()?.items ?? [], arg);
      if (!item) throw new Error(`メニューに「${arg}」がない`);
      item.click();
      return new Promise((resolve) => setTimeout(() => resolve(tabText(w)), 100));
    }
    case 'read':
      return readMarkdown(requireLivePage(w).webContents);
    case 'pdf': {
      if (!arg) throw new Error('保存先がない。例: pdf /tmp/a.pdf');
      return writePDF(requireLivePage(w).webContents, arg).then(() => `${arg}（${fs.statSync(arg).size} バイト）`);
    }
    case 'clear-site-data': {
      const page = requirePage(w);
      return clearSiteData(page.webContents).then(({ origin, cookies }) => loaded(w, page).then((tab) => `${origin} の cookie ${cookies} 個と保存データを消した\n${tab}`));
    }
    case 'window-screenshot':
      return windowScreenshot(w).then((png) => `${save(arg, png)}（${png.readUInt32BE(16)}x${png.readUInt32BE(20)}、CSS の画素。画像の中の位置をそのまま ui-click x,y に渡せる）`);
    case 'settings-eval':
    case 'settings-screenshot': {
      // 開いていなければ開き、読み込みを待ってから触る。
      const wc = settingsContents() ?? openSettings(context.keyNav).webContents;
      const ready = wc.isLoading() ? new Promise<void>((resolve) => wc.once('did-finish-load', () => resolve())) : Promise.resolve();
      return ready.then(async () => {
        if (name === 'settings-screenshot') return save(arg, (await wc.capturePage()).toPNG());
        return JSON.stringify(await wc.executeJavaScript(arg, true));
      });
    }
    default: {
      const reply = keyNavControl(name, arg, context.keyNav);
      if (reply !== undefined) return reply;
      throw new Error(unknownCommand(fullHelp, name));
    }
  }
}

/** 命令を順に走らせ、返事を並べる。失敗したらそこで止め、それまでの返事ごと失敗として返す。 */
async function batch(context: ControlContext, args: string[]): Promise<string> {
  const commands = batchCommands(args);
  if (commands.length === 0) throw new Error(`命令がない。例: hanectl batch 'open example.com' 'snapshot'、hanectl batch --stdin < 命令.txt`);
  const nested = commands.find((c) => c[0] === 'batch' || c[0] === 'start' || c[0] === 'restart');
  if (nested) throw new Error(`${nested[0]} は batch の中では使えない。`);
  const out: string[] = [];
  for (const [i, command] of commands.entries()) {
    out.push(`$ ${command.map((a) => (/[\s'"]/.test(a) || a === '' ? JSON.stringify(a) : a)).join(' ')}`);
    const entry = activity.begin(command, selectedTabText(context));
    try {
      const reply = await run(context, command);
      activity.end(entry, true, reply);
      out.push(reply);
    } catch (error) {
      activity.end(entry, false, error instanceof Error ? error.message : String(error));
      out.push(`失敗: ${error instanceof Error ? error.message : String(error)}`);
      const left = commands.length - i - 1;
      if (left > 0) out.push(`（失敗したので、残りの ${left} 個は走らせていない）`);
      throw new Error(out.join('\n'));
    }
  }
  return out.join('\n');
}

/** OS のクリップボード（持ち主のものと共有）。 */
async function clipboardCommand(args: string[]): Promise<string> {
  const [how = 'read', ...rest] = args;
  if (how === 'read') {
    const html = rest[0] === '--html';
    if (rest.length > (html ? 1 : 0)) throw new Error(`clipboard read に余分な引数がある: ${rest.join(' ')}`);
    const items = await clipboard.read();
    const holder = html ? items.find((item) => item.types.includes('text/html')) : undefined;
    const body = html ? await holder?.getType('text/html').then((blob) => (blob as Blob).text()) : await clipboard.readText();
    if (body) return body;
    const types = [...new Set(items.flatMap((item) => item.types))];
    return `（${html ? 'HTML' : '文字'}は入っていない。入っている形式: ${types.join('、') || 'なし'}）`;
  }
  if (how === 'write') {
    if (rest.length === 0) throw new Error("書く文字列がない。例: clipboard write 'こんにちは'");
    const text = rest.join(' ');
    await clipboard.writeText(text);
    return `クリップボードに ${[...text].length} 字を書いた（ページへは press cmd+v で貼る）`;
  }
  throw new Error('clipboard は read か write で使う。例: clipboard、clipboard read --html、clipboard write <文字列>');
}

/** 窓を開いた直後に --tab なしの命令を送ると、持ち主の窓に効いて取り違える。 */
const ownWindowHint =
  '以後この窓のタブは --tab @… の名札で指すこと（一覧は tabs --tab @…、足すのは new --tab @… <URL>）。' +
  '--tab のない命令（tabs・new・text なども）は、前に出ている持ち主の窓に効く。';

function unknownCommand(fullHelp: string, name: string): string {
  const near = nearCommands(fullHelp, name);
  return `知らない命令: ${name}${near.length > 0 ? `\n近い命令: ${near.join('、')}` : ''}\n一覧は help、命令ごとの説明は help <命令>。`;
}

/** 今の組のタブを番号か名札で引く。 */
function tabOf(w: HaneWindow, spec: string) {
  return findTab(w.store.tabs, w.store.currentGroupId, spec, { across: false, groupName: (id) => groupName(w.store.groups, id) });
}

/**
 * open と new の開く先。検索は --search で頼まれたときだけにする。シェルの変数を一語で渡して
 * `--tab @x https://…` が丸ごと届いたときなどに、黙って持ち主のタブで検索を走らせないため。
 */
function address(words: string[], search: boolean): string | undefined {
  const text = words.join(' ').trim();
  if (!text) return undefined;
  if (search) return searchURL(text);
  const option = words.find((word) => word.startsWith('-'));
  if (option) throw new ControlError(`知らない指定: ${option}（指定と URL は別々の引数で渡すこと）`);
  const url = resolveAddress(text);
  if (!url || url === searchURL(text)) throw new ControlError(`URL として読めない: ${text}\n検索するなら --search を付けること。`);
  return url;
}

/** つながったのに切られた（ERR_CONNECTION_CLOSED・RESET）。読み直すと通ることが多い。 */
const dropped = /\((-100|-101)\) (\S+)$/;

/**
 * 読み込みが終わるのを待ってタブの行（id を指せばそのタブ、省けば選んでいるタブ）を返す。
 * 読み込めなければ失敗にし、途中でダイアログが出たらそこで知らせる。
 */
function loaded(w: HaneWindow, page: Page | undefined, id?: string): Promise<string> {
  const line = () => (id === undefined ? tabText(w) : tabLines(w, id));
  if (!page) return Promise.resolve(line());
  const done = waitLoad(page.webContents).then(async () => {
    const retry = page.log.failure && dropped.exec(page.log.failure)?.[2];
    if (retry) {
      void page.load(retry);
      await waitLoad(page.webContents);
    }
    if (page.log.failure) throw new Error(`読み込みに失敗${retry ? '（一度読み直しても）' : ''}: ${page.log.failure}\n${line()}`);
    return line() + (retry ? '\n（一度つながらずに切れたので、読み直した）' : '');
  });
  return untilDialog(page, done, line);
}

function permissionsText(saved: SavedPermissions): string {
  const lines = Object.entries(saved).flatMap(([site, answers]) => Object.entries(answers).map(([key, decision]) => `${decision.padEnd(5)}  ${site}  ${key}`));
  return lines.join('\n') || '（覚えている答えはない）';
}

/** 命令を受けたときに選ばれていたタブ。記録に添える。 */
function selectedTabText(context: ControlContext): string | undefined {
  const w = context.front();
  const id = w?.store.selectedId();
  if (!w || id === undefined) return undefined;
  const url = w.pageOf(id)?.webContents.getURL();
  return url ? `${tabRef(id)} ${url}` : tabRef(id);
}

function activityCommand(args: string[]): string {
  const limit = takeOption(args, '--limit');
  const tab = takeOption(args, '--tab');
  if (args.length) throw new Error(`activity に余分な引数がある: ${args.join(' ')}`);
  return activity.recent(limit === undefined ? 30 : integer(limit, '--limit'), tab).map((e) => activityLine(e)).join('\n') || '（記録なし）';
}

function requirePage(w: HaneWindow) {
  const page = w.selectedPage();
  if (!page) throw new Error('選んでいるタブにページがない（まっさらなタブ）');
  return page;
}

function requireLivePage(w: HaneWindow) {
  const page = requirePage(w);
  requireAlive(page.webContents);
  return page;
}

function waitLoad(wc: WebContents, timeout = 30_000): Promise<void> {
  return new Promise((resolve) => {
    // 読み込みが始まる前に呼ばれることがあるので、一拍おいてから見る。
    setTimeout(() => {
      if (!wc.isLoading()) return resolve();
      const timer = setTimeout(resolve, timeout);
      wc.once('did-stop-loading', () => {
        clearTimeout(timer);
        resolve();
      });
    }, 50);
  });
}

function findMenuItem(items: MenuItem[], label: string): MenuItem | undefined {
  for (const item of items) {
    if (item.label === label) return item;
    const found = item.submenu ? findMenuItem(item.submenu.items, label) : undefined;
    if (found) return found;
  }
  return undefined;
}

function save(file: string, png: Buffer): string {
  if (!file) throw new Error('保存先がない');
  fs.writeFileSync(file, png);
  return file;
}

function groupsText(w: HaneWindow): string {
  return [{ id: UNGROUPED, name: UNGROUPED_NAME, showsInBar: false }, ...w.store.groups]
    .map((g) => {
      const name = `${g.showsInBar ? '^' : ''}${g.name}`;
      return g.id === w.store.currentGroupId ? `[${name}]` : name;
    })
    .join(' ');
}

function uiText(w: HaneWindow, buildTime: string): string {
  const others = w.profile.windows.length - 1;
  return [
    `実体: ${instance}`,
    `pid ${process.pid}、作った時刻 ${buildTime}${headless ? '、窓を見せずに動かしている' : ''}`,
    `プロファイル: ${w.profile.name}`,
    `窓: ${windowRef(w)}${others > 0 ? `（このプロファイルの窓はほかに ${others} 枚。windows で一覧）` : ''}`,
    `組: ${groupsText(w)}`,
    tabsText(w),
  ].join('\n');
}

function windowRef(w: HaneWindow): string {
  return `win-${w.id.slice(0, 8)}`;
}

function windowsText(front: HaneWindow): string {
  return front.profile.windows
    .map((w) => `${w === front ? '*' : ' '}${windowRef(w)}  組「${groupName(w.store.groups, w.store.currentGroupId)}」  タブ ${w.store.visibleTabs().length} 枚`)
    .join('\n');
}

/** 今の組のタブの行。only を指せばそのタブの行だけ。 */
function tabLines(w: HaneWindow, only?: string): string {
  const state = w.state();
  const visible = state.tabs.filter((t) => t.groupId === state.currentGroupId);
  if (visible.length === 0) return '（タブなし）';
  const lines = visible
    .map((t, i) => {
      const mark = t.id === state.selectedId ? '*' : ' ';
      const kind = t.kind === 'live' ? (w.pageOf(t.id)?.webContents.isCrashed() ? ' (落ちている。reload で戻る)' : '') : ` (${t.kind === 'blank' ? 'まっさら' : '眠り'})`;
      return { id: t.id, line: `${mark}${i + 1}. ${t.title}${kind}${t.url ? `  ${t.url}` : ''}  ${tabRef(t.id)}` };
    })
    .filter((t) => only === undefined || t.id === only);
  return lines.map((t) => t.line).join('\n') || (only === undefined ? '（タブなし）' : '（選んでいるタブなし）');
}

/** 小窓は組に属さないので、どの組を見ていても後ろに並べる。 */
function tabsText(w: HaneWindow): string {
  const popups = openPopups().map((p) => {
    const wc = p.window.webContents;
    const opener = w.store.visibleTabs().find((t) => w.pageOf(t.id)?.webContents === p.opener);
    return `  ${p.name}. ${wc.getTitle() || wc.getURL()}  ${wc.getURL()}  （小窓${opener ? `。開いたのは ${tabRef(opener.id)}` : ''}）`;
  });
  return [tabLines(w), ...popups].join('\n');
}

/** 操作の返事。ほかのタブの題名（メールの件名など）まで出さないよう、選んでいるタブの一行だけ。 */
function tabText(w: HaneWindow): string {
  return tabLines(w, w.state().selectedId ?? '');
}

/** 窓まわりの画面とページを別々に撮り、ページを枠の位置へ重ねる。 */
async function windowScreenshot(w: HaneWindow): Promise<Buffer> {
  const scale = screen.getDisplayMatching(w.window.getBounds()).scaleFactor;
  const [width, height] = w.window.getContentSize().map((n) => Math.round(n * scale)) as [number, number];
  const canvas = Buffer.alloc(width * height * 4, 0xff);
  const drawUi = async () => {
    const ui = await capture(w.ui.webContents);
    blit(canvas, width, height, ui.toBitmap({ scaleFactor: scale }), ui.getSize(scale).width, 0, 0);
  };
  const drawPage = async () => {
    const page = w.selectedPage();
    if (!page) return;
    const shot = await capture(page.webContents);
    const rect = w.pageRect;
    blit(canvas, width, height, shot.toBitmap({ scaleFactor: scale }), shot.getSize(scale).width, Math.round(rect.x * scale), Math.round(rect.y * scale));
  };
  // 窓の中と同じ重なり順で描く。一覧などを出している間は、画面がページより手前にいる。
  if (w.overlay) {
    await drawPage();
    await drawUi();
  } else {
    await drawUi();
    await drawPage();
  }
  // ui-click の x,y と同じ CSS の画素にそろえる（端末の画素のままだと、読んだ位置を倍率で割る手間が要る）。
  const image = nativeImage.createFromBitmap(canvas, { width, height });
  return image.resize({ width: Math.round(width / scale), height: Math.round(height / scale), quality: 'best' }).toPNG();
}

/**
 * 中身を撮る。選んだばかりや起こしたばかりのページは、最初の絵が出るまで撮れずに失敗するので、少し待って撮り直す。
 */
async function capture(wc: WebContents): Promise<Electron.NativeImage> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await wc.capturePage();
    } catch (error) {
      if (attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

function blit(dst: Buffer, dstWidth: number, dstHeight: number, src: Buffer, srcWidth: number, x: number, y: number): void {
  const srcHeight = Math.floor(src.length / 4 / srcWidth);
  for (let row = 0; row < srcHeight && y + row < dstHeight; row++) {
    const length = Math.min(srcWidth, dstWidth - x) * 4;
    if (length <= 0) return;
    for (let i = 0; i < length; i += 4) {
      const s = row * srcWidth * 4 + i;
      const d = ((y + row) * dstWidth + x) * 4 + i;
      const alpha = src[s + 3]! / 255;
      for (let c = 0; c < 3; c++) dst[d + c] = Math.round(src[s + c]! * alpha + dst[d + c]! * (1 - alpha));
      dst[d + 3] = 255;
    }
  }
}
