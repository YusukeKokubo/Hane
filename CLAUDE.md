# Hane

個人用の Web ブラウザ。macOS で動き、Electron（Chromium）の上に組んである。持ち主は一人で、配布はしない。アプリの名前は `Hane`（バンドル ID は `local.personal.hane.electron`、データの置き場は `Hane Electron` のまま。`Hane` は Swift 版のデータの置き場）。

2026-12 までは SwiftUI と `WKWebView` で組んだ版だった（git のタグ `swift-final`）。タブ・組・ブックマークの UI を思いどおりに作ることと、外から操作しやすいことを取って作り替えた。コードやコメントの「Swift 版」はそれを指す。その版のデータ（`~/Library/Application Support/Hane/`）は、初めて開くときに読むだけで引き継ぐ。

## 守ること

- 状態は本体（main）が持つ。窓まわりの画面（`src/ui`、Solid 2.0）は本体から状態の写し（`UiState`）を受けて描き、操作は `UiCommand` で本体へ頼むだけ。画面の側に状態の正本を置かない。
- タブの並びと組は `src/shared/tabs.ts` の `TabStore`（Electron に依らない純粋なクラス）が持つ。並び・選択の決まりはここに書いてテストする。
- 表示していないタブのための処理を足さない。起動で戻したタブは眠らせたまま（履歴だけ）にし、選ばれたときに起こす。
- メモリと CPU の軽さを大事にする。常駐するタイマーを足さない（例外は無駄遣いを測る `src/main/waste.ts` の一本だけ。持ち主が測った重さを見て決めた）。速さや重さについては、測ってから案を出す（`docs/measuring.md`）。`scripts/bench.sh` は決まりとして回すものではなく、変更が bench の手順（ページを開く、移る、タブを足して閉じる）で通る道の重さを変えそうなときだけ前後で走らせる。迷ったら走らせない。
- テストはネットワークに出さない。
- 依存は増やす前に一度考える。足すなら、自分で書くより明らかに小さく確かになるときだけ。
- コメントと利用者向けの文言は日本語。コメントは「なぜそうしたか」だけを書く。コミットメッセージも日本語。

## コマンド

```sh
npm run build       # esbuild で dist/ にまとめる（1秒かからない）。画面の JSX は @solidjs/compiler に通す
SOLID_DEV=1 npm run build  # 画面に Solid の開発版を使う。読み書きの置き場の誤りを画面の console に出す
npm run typecheck   # tsc で型を見る（build は型を見ない）
npm test            # node:test で src/shared の純粋な部分を見る
npm run e2e         # 窓を見せない使い捨ての実体（e2e）を hanectl で通しで動かす（16 秒ほど）。本体のつなぎを見る
scripts/bundle.sh [--install] [--run]  # build/ に Hane.app を作る。--install で ~/Applications に置く
scripts/update-agent.sh install|uninstall  # Electron を latest に追従させるジョブを launchd に載せる・外す（1 時間おき）
scripts/update-electron.sh [--force]       # そのジョブの中身。記録は ~/Library/Logs/hane-electron-update.log
scripts/bench.sh [--no-build] [--runs N] [URL…]  # 決まった手順で負荷をかけてメモリ・CPU・起床回数を測り、前回と並べる（3 回で 6 分ほど）
```

Electron（Chromium）はセキュリティのため常に npm の latest（メジャー版も）へ追従させる。`update-electron.sh` は main の写しの作業ツリー（`~/Library/Caches/hane-electron-update`）で上げて、型・テスト・通し確認（`npm run e2e`）を確かめ、`package.json` と lock だけを main にコミットし、普段使いの実体が終わるのを待って `~/Applications` のものを入れ替える。手元の作りかけの変更は普段使いに入らない。通らなかった版は `~/Library/Caches/hane-electron-update.failed` に覚えて知らせを一度にとどめるので、直したらそのファイルを消すか `--force` で回す。

## 進め方

持ち主に都度確かめず、自分で決めて進める。迷ったら作りが素直になる方で決め、決めたことと気がかりは締めの報告にまとめて並べる。聞くのは、持ち主にしか決められないこと（使い勝手が変わる、取り返しがつかない）だけ。その代わり、無駄なことに時間を使わない。同じ確かめの繰り返し、本題から外れた調べもの、要らない待ちを自分で切る。

確かめは変更の大きさに合わせる。`src/shared` だけの変更なら `npm run typecheck` と `npm test`。本体（`src/main`）や preload、hanectl の命令を変えたら `npm run e2e` も回す（起動と終了、タブの復元、入力、iframe、権限、広告ブロック、通信の記録を一通り触る。`e2e/app.test.ts`）。本体に振る舞いを足したら、e2e にも一本足す。e2e は dev の実体にも普段使いにも触れないので、ほかの作業と並べて回せる（同時に二つ回すときは `HANE_E2E_INSTANCE` で名前を分ける）。ページは手元のサーバーが `127.0.0.1` と `localhost` で配るので、広告ブロックの見た目のルールは確かめられない（エンジンが、登録できるドメインのないホストにはサイトを問わないルールを当てない）。

- 止まった、時間切れになった、は不具合の症状として扱う。`timeout` を付けて避けて先へ進まず、まずそこを見る。
- 本題と関係のない不具合や気になる挙動を見つけたら、その場で追わずに溜めておいて、本題が済んだ所でまとめて並べる。追うたびに次の気がかりが出てくるようなら、そこで止まって一覧にする。
- 原因の見立ては、確かめる前に結論のように言わない。確かめる手が軽いなら、先に確かめてから話す。
- テストが通ったかは、総括の行（`ℹ pass N` と `ℹ fail 0`）で数える。時々落ちるテストに当たったら、落ちたテストだけをもう一度回し、通れば先へ進む。同じテストを何度も回して率を数えることに時間を使わない。
- 持ち主に普段使いで試してもらう前は `scripts/bundle.sh --install` し、⌘Q で終えて起動し直してもらう。持ち主に任されていれば `bin/hanectl restart`（前のプロセスが消えるのを待って `~/Applications/Hane.app` を開き直す）でもよいが、通話や入力の途中を切るので黙っては使わない。

## サブエージェントとほかのセッション

- サブエージェントに頼むときは、どこまで直してよく、どこで報告して止まるかを、頼む文に線として書く。確かめの上限（回してよいテスト、かけてよい時間の目安）も書く。
- 戻ってきた変更は、報告を信じて積まず、差分を読み、テストを自分で走らせ直してからコミットする。
- 書き写しが主の作り替え（大きなファイルを役目ごとに分ける、など）は、速いモデルのサブエージェントに頼む。
- 同じ作業ツリーでほかのセッションが動いていることがある。`dev` の実体を使う前に `lsof -U | grep control.sock` で持ち主がいないか見て、いたら `dev2` のような別の名前を使い、ほかのセッションの実体に `quit` を送らない。`pkill` は普段使いの実体も殺すので使わない。ほかのセッションが測っている間は、ビルドやテストを重ねない。未追跡の `.claude/` の下は、ほかのセッションの置き場なので触らない。

## 新しい作業ツリー

新しい作業ツリーでは、`npm install` のあとに `node node_modules/electron/install.js` も回す（npm の allowScripts で Electron 本体の取り込みが止まるため）。

## 画面（Solid 2.0）を書くとき

Solid 2.0 は React とも Solid 1.x とも書き方が違う。書く前に、同梱のスキル `node_modules/solid-js/skills/solid-2.0/SKILL.md` を読み、知らない名前は `node_modules/solid-js/CHEATSHEET.md` で確かめる。開発版で警告の符号（`STRICT_READ_UNTRACKED` など）が出たら `node_modules/solid-js/skills/reactivity-diagnostics/SKILL.md` の該当の節を読む。

- 本体から丸ごと届く `UiState` は、`App` の store へ id で突き合わせて流し込む（`reconcile`）。部品は props をばらさずに `props.state.x` で読む。
- `solid-js`、`@solidjs/web`、`@solidjs/compiler` は版を固定してある。上げるときは三つをそろえる（変換器とランタイムの版が合わないと、イベントの付け方が食い違って押しても何も起きない）。
- `aria-selected` や `draggable` は `'true'`/`'false'` の文字で渡す。真偽値だと属性があるかないかになる。
- 一覧・候補・欄のキー操作、フォーカス、ARIA は ui-sdk（`@ui-sdk/solid`、`@ui-sdk/core`）に任せる。組の切り替えは Menu、アドレスバーは Autocomplete、1Password の候補は Listbox、名前の欄は Dialog、ブックマークの編集欄とダウンロードの一覧は Popover。使う前に `node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md` を読み、部品ごとの手引きは `node_modules/@ui-sdk/solid/docs/components/` を見る。まだ beta なので版を固定してあり、上げるときは二つをそろえて触って確かめる。画面の JS は ui-sdk で 101KB から 395KB に増えた（ほとんどが core）。
- hanectl で裏にいる窓を触ると、`focus()` しても focus の出来事が届かない。ui-sdk の一覧はそれでフォーカスの位置を数えるので、確かめでは `FocusEvent('focus')` や `focusin` を手で流す。

## 動かして確かめる

```sh
export HANE_INSTANCE=dev      # 必ず付ける。付けないと普段使いの実体を操作する
bin/hanectl open example.com  # dev が動いていなければ、この置き場の Electron で起こす
bin/hanectl ui                # 実体、pid、作った時刻、組、タブ
bin/hanectl window-screenshot /path/to/x.png   # 窓まわり＋ページを撮って Read で見る
bin/hanectl snapshot          # 操作できる要素を番号つきで（click 3、fill 3 …、press --on 3 …）
bin/hanectl requests --reload # 読み直して通信を記録する（response <番号> で中身）
bin/hanectl stats             # どのプロセスがどのページと iframe を描いているか、メモリと JS ヒープ
bin/hanectl help
bin/hanectl quit              # ビルドし直したら quit してから触る（ui の作った時刻で確かめる）
```

入力（click・press・type など）と screenshot は窓に出ているタブにだけ効く（裏のタブでは CDP の入力が何も起こさず、撮影は返ってこない）。`HANE_CDP_PORT=9222` を付けて dev を起こすと remote debugging の口が開き、chrome-devtools MCP などからつなげる。`HANE_HEADLESS=1` を付けて起こすと窓を見せずに動かす（`ui` の二行目に出る）。窓を出さないままだと Chromium がページを隠れたものと扱い、`requestAnimationFrame` が止まり、時計が 1 秒に 1 回に絞られ、撮れもしなかったので、透明でマウスも素通しの窓を前に出さずに出している。その窓がほかの窓の下に丸ごと隠れても同じことが起きた（クリックもキーも届かず、撮影は `UnknownVizError`）。普段使いでも、覆われた窓で新しく出したタブは一枚目の絵を出すまで押す事象を捨てる（mousemove だけ届く）ので、どの実体でも隠れたかどうかを Chromium に見させない（`disable-backgrounding-occluded-windows` と `MacWebContentsOcclusion` の無効化）。代わりに覆われた窓の選んでいるタブは描き続け、回るアニメーションがあると GPU 9% と renderer 5% ほどを使う。最小化した窓は、これでも止まって押せない。hanectl で確かめるときは `HANE_HEADLESS=1` で起こす。

データは `~/Library/Application Support/Hane Electron/`（dev などは `instances/<名前>/` の下）。

## 測って決めたこと（2026-12）

測り方は `docs/measuring.md`。

- 画面を窓いっぱいに敷いたままだと、GPU が窓ごとにその大きさの絵を抱える。ページを出している間は帯の高さまで縮めて、前の窓がページのとき GPU が 92MB から 77MB に減った（19e62e6）。
- 閲覧状態の控え（`session.json`）は九割以上が履歴の `pageState`。題名や読み込みの変化では書かない（2413df6）。
- 広告ブロックは、通信一つごとに本体を往復する（webRequest。素通しするだけでも 1 本 0.24ms ほど。照合そのものは軽い）。700 本のページを 10 回読み直して、本体の CPU が広告ブロックなしで 1.2 秒、ありで 3.3 秒。応答の頭を見る口はページとフレームだけに絞った（3.0 秒）。これより減らすには webRequest をやめるほかない。
- 窓から外したタブのページは `hidden` になり、時計も描画も絞られている（足す手はない）。dev の実体の四つ目のレンダラは予備ではなく、もう一枚の窓のページ。
- 普段使い（窓 2 枚、タブ 19 枚）で合計 2.88GB、八割がページの renderer 4 つで、その六割以上がサイト自身の JS ヒープ（vmmap の Memory Tag 255）だった。生かしたまま軽くする手はないので、画面から外れて 5 分経ったページのうち、プロセスが 500MB（`getAppMetrics` の working set。共有分込みで footprint より 70MB ほど大きい）を超えるものを眠らせる（`src/shared/sleep.ts`）。30 分で眠らせる決まりは持ち主の判断でそのまま。
- CSS の無限アニメーション（transform と opacity）は合成の側が画面の拍（内蔵の画面で 120Hz）で回す。`ThrottleMainFrameTo60Hz` は `requestAnimationFrame` を毎秒 120 回から 60 回に落とすが、GPU 9.7%・renderer 4.8% は変わらず、`HarmonicFrameRate` は何も変えなかった。全体を 60Hz に落とす（`ForceMacVSyncTimerForDebugging`）と合計 14.6% が 9.4% になるが、スクロールも 60Hz になるので入れていない。
- 隠れた窓でもページを止めないので、見ていないのに CPU を食っているページ（前の窓に出ているもの以外で、30 秒ならして 3% 以上）を 5 秒おきに測り、ツールバーの右端（⚡︎ と数）と Dock の数で知らせる。測るのは一回 1ms ほどで、何もしていない間の全体の CPU が 0.4〜0.5% から 0.6% ほどに、起床が毎秒 1.9 回から 2.3 回になった。画面は一覧が変わったときだけ描き直す。裏のタブは Chromium が絞るので、隠れてから数分で 3% を下回って消える。
- やらないと決めたもの。閲覧状態と閲覧履歴の書き出し（どちらも 370KB ほどで 1ms ほど）。起動での広告ブロックの用意（鍵作りと戻しで 25ms ほど）。題名が変わるたびに状態を丸ごと送ること（1 秒に 4 回変わっても本体 0.16%、画面 0.14%）。ページの枠ごとに入る preload（広告ブロックの部品の分も、こちらの三つも、外して測っても揺れの中で軽くならなかった）。

## 構成

- `src/shared` — Electron に依らない部分。`tabs.ts`（タブと組、ブックマークから開いたページ、選択の決まり。組に入っていないタブは `UNGROUPED`（''）の置き場で、Swift 版の「グループなし」）、`bookmarks.ts`（どの組でも並ぶものと組の固定）、`titleEmoji.ts`（題名の頭の絵文字をアイコンに回す）、`sleep.ts`（画面から外れたページを眠らせるかの決まり）、`waste.ts`（見ていないのに CPU を食っているページの決まり）、`favicon.ts`（画面に出すアイコンのアドレス。画面はプロファイルに属さないセッションで動くので、直に引かせず、本体がそのプロファイルのセッションで取り次ぐ）、`swipe.ts`（トラックパッドを横に払って戻る・進むの決まり。wheel の一続きを間で区切り、ページが使う横の wheel では移らない）、`address.ts`（アドレスバーの入力の解釈）、`protocol.ts`（本体と画面の受け渡し）、`paths.ts`（実体ごとの置き場）、`swiftImport.ts`（Swift 版のブックマークと組の写し）、`hidden-elements.ts`、`history.ts`（閲覧履歴と補完の候補選び）、`historyNewTab.ts`（新しいタブの提案）、`historyImport.ts`（Swift 版の履歴の引き継ぎ）、`markdown.ts`（ページの本文を Markdown にする。ページの中へ関数の文字列として送るので、外の名前を使わない）、`keepa.ts`（Amazon の商品ページのアドレスから Keepa の価格グラフのアドレスを組む）、`permissions.ts`（ページからの権限の頼みの決まり。害のないものは聞かずに許し、カメラ・通知・クリップボードの読み取りなどは持ち主に聞いてサイトごとに覚え、知らないものは断る）。
- `src/main` — 本体。
  - `index.ts`（入口。プロファイルを読み、セッションに広告ブロック・キー操作・ダウンロードを当て、終えたときの窓を戻す）、`profiles.ts`（プロファイル一つに窓は一枚。置き場は `profiles/<id>/`、初めて開くときに Swift 版から引き継ぐ）。
  - `window.ts`（窓一枚。画面が知らせた帯の高さ（`chromeHeight`）の下に、選んでいるタブのページを置く。ページを出している間は画面を帯の高さまで縮め（窓いっぱいの透けた画面は GPU のメモリを食う）、一覧などページに重なるものを出す間とまっさらなタブの間だけ、`overlay` で画面を窓いっぱいにして手前に出す。眠らせる・閉じたタブを戻す・右クリックのメニューもここ）、`page.ts`（`WebContentsView` 一つ。大きさを指定した window.open は opener つきの小窓で開く。alert / confirm は Electron の内側の口 `-run-dialog` を横取りして控え、箱は窓が出し、hanectl の `dialog` からも答えられる）。
  - `menu.ts`、`downloads.ts`（アプリ全体で一つ）、`adblock/`（`@ghostery/adblocker-electron` を main.cjs と preload-adblock.cjs へバンドルし、`onBeforeRequest`・`onHeadersReceived`・IPC を直接結ぶ。`MutationObserver` は無効）、`keynav/`、`swipe.ts`（払って戻る・進むの頼みを受けて移る。Electron は Chrome の払って戻るを持たず、窓の `swipe` の出来事は三本指の設定でしか来ないため、ページの中で決める）、`password/`（op CLI）、`history/`（履歴の読み書き。プロファイルごと）、`permissions.ts`（権限の頼みに答える。プロファイルごとに `permissions.json` へ覚える。Electron は何も決めないと全部を許すので、セッションには必ずこれを当てる。窓を見せずに動かしている間は聞かずに断るので、確かめでは `hanectl permission` で先に決める）、`waste.ts`（無駄遣いを 5 秒おきに測り、画面と Dock へ知らせる。hanectl の stats の CPU もこのならした値）、`pageActions.ts`（今のページの印刷、PDF と画像への書き出し、本文の Markdown、サイトの cookie と保存データを消す。メニューと hanectl から）、`settings.ts`（設定の窓。アプリ全体で一枚。画面は `src/settings` の素の DOM で、受け渡しは `src/shared/settings.ts`）。1Password で教わった入れる場所は `password/places.ts`（アプリ全体で一つ、Swift 版の login-fields.json を引き継ぐ）と `src/shared/loginFields.ts`。
  - `control.ts` と `control/`（hanectl の命令。仕様の文面は `control/help.ts`）。ページと窓まわりの画面は CDP（`webContents.debugger`）で読み書きする。`cdp.ts`（付け外し。使う者がいる間だけ付け、別のサイトの iframe には自動で session を張る）、`snapshot.ts`（アクセシビリティツリーから番号つきの一覧を組む純粋な部分）、`dom.ts`（ツリーの読み込み、番号から要素、位置の測り方）、`pageCommands.ts`（命令）、`input.ts`（マウスとキーは CDP の Input。`sendInputEvent` は別のプロセスの iframe に届かず、`webContents.insertText` はその iframe を落とした）、`network.ts` と `requests.ts`（通信の記録）、`emulate.ts`、`stats.ts`。
- `src/preload` — `ui.ts`（画面に `window.hane` だけを渡す）、`settings.ts`（設定の窓に `window.haneSettings` だけを渡す）、`keynav.ts`、`swipe.ts`（横向きの wheel を拾い、端に矢印を出す。ページの listener の後で決めるため一拍おく）、`adblock/`（ページのセッションの preload。isolated world）、`passkey.ts`（パスキーの頼みをすぐ断る。Electron は答えずに待たせ続けるため。いちばん上のフレームだけ）、`keepa.ts`（Amazon の商品ページに Keepa の価格の推移グラフの画像を差し込む。Keepa の拡張機能は Electron に無い API を使うので読み込まない）。
- `src/ui` — 窓まわりの画面（Solid 2.0）。`TabBar.tsx`（ブックマーク・組の切り替え・組の固定・タブ。ドラッグで行き来）、`AddressBar.tsx`、`GroupSwitcher.tsx`（バーに並べた組の名前と、組の一覧）、`GroupNamer.tsx`、`icons.tsx`、`BookmarkEditor.tsx`、`Downloads.tsx`、`PasswordFill.tsx`、`ProfileNamer.tsx`、`NewTabView.tsx`、`FindBar.tsx`（ページ内検索の帯。⌘F）、`Waste.tsx`（無駄遣いの数と一覧。選ぶとそのページへ移る）。ページに重なるもの（ui-sdk の一覧も）は `useOverlay` を使う（いくつ重なっているかを数え、本体へは出し始めと全部消えたときだけ知らせる）。
- `src/hanectl` — 命令を送るだけの CLI。
- `scripts/` — `bundle.sh`、`package.mjs`、`update-electron.sh` と `update-agent.sh`（Electron の追従）、`bench.sh` と `procstat.swift`（外からの計測）。
- `resources/` — `filters/`（広告ブロックのフィルタリスト）、`AppIcon.icon`（アプリアイコン）。

色は `ui.css` の変数に寄せ、Mac の外観（明るい・暗い）に従う。
