# Hane

Hane は個人用の Web ブラウザで、macOS 上で Electron（Chromium）を使って動く。ユーザーは一人で、配布はしない。アプリ名は `Hane`。バンドル ID は `local.personal.hane.electron`、データの保存先は `Hane Electron` のままにしてある（`Hane` は Swift 版のデータの保存先）。

2026-12 までは SwiftUI と `WKWebView` で作った版だった（git のタグ `swift-final`）。タブ・グループ・ブックマークの UI を自由に作れることと、外部から操作しやすいことを優先して作り直した。コードやコメントの「Swift 版」はこの版を指す。Swift 版のデータ（`~/Library/Application Support/Hane/`）は、初回起動時に読み込んで引き継ぐ（Swift 版のデータには書き込まない）。

用語: このファイルの「グループ」「ウィンドウ」は、コードのコメントやテスト名では「組」「窓」と書かれていることがある。

## 守ること

- 状態は main プロセスが持つ。ウィンドウの UI（`src/ui`、Solid 2.0）は main から状態のスナップショット（`UiState`）を受け取って描画し、操作は `UiCommand` で main に依頼するだけにする。UI 側に状態の元データを持たない。
- タブの並びとグループは `src/shared/tabs.ts` の `TabStore`（Electron に依存しない純粋なクラス）がプロファイルごとに一つ持つ。ウィンドウは何枚でも開け、それぞれがグループを一つ表示する。同じグループを二つのウィンドウに同時には表示しない。並び順と選択のルールはここに書いてテストする。
- 表示していないタブのための処理を追加しない。起動時に復元したタブはスリープ状態（履歴だけ）にしておき、選択されたときに読み込む。
- メモリと CPU の消費を小さく保つ。常駐するタイマーを追加しない（例外は、無駄な CPU 消費を測る `src/main/waste.ts` の 1 本だけ。ユーザーが計測結果を見て決めた）。速度や負荷の改善案は、計測してから出す（`docs/measuring.md`）。`scripts/bench.sh` は毎回実行するものではない。変更が bench の手順（ページを開く、移動する、タブを追加して閉じる）で通る処理の負荷を変えそうなときだけ、変更の前後で実行する。迷ったら実行しない。
- テストはネットワークにアクセスしない。
- 依存パッケージを増やす前に一度検討する。追加するのは、自分で書くより明らかに小さく確実になるときだけ。
- UI の文言は、macOS や一般的なブラウザと同じ言い回しにする（例: 「窓」ではなく「ウインドウ」、「組」ではなく「グループ」、「読み込み直す」ではなく「再読み込み」）。

## コマンド

```sh
npm run build       # esbuild で dist/ にまとめる（1 秒かからない）。UI の JSX は @solidjs/compiler で変換する
SOLID_DEV=1 npm run build  # UI に Solid の開発版を使う。リアクティブな値の読み書きの誤りを UI の console に出す
npm run typecheck   # tsc で型チェックする（build は型チェックしない）
npm test            # node:test で src/shared の純粋な部分をテストする
npm run e2e         # ウィンドウを表示しない使い捨てのインスタンス（e2e）を hanectl で操作する E2E テスト（1 分ほど）。main プロセスの結合部分を確かめる
scripts/bundle.sh [--install] [--run]  # build/ に Hane.app を作る。--install で ~/Applications に置く
scripts/update-agent.sh install|uninstall  # Electron を latest に追従させるジョブを launchd に登録・解除する（1 時間おき）
scripts/update-electron.sh [--force]       # そのジョブの本体。ログは ~/Library/Logs/hane-electron-update.log
scripts/feedback.sh < フィードバック.md  # hanectl の使い勝手のフィードバックを受け取り、直すセッションを背面（claude --bg）に立ち上げる
scripts/bench.sh [--no-build] [--runs N] [URL…]  # 決まった手順で負荷をかけてメモリ・CPU・wakeup 回数を測り、前回の結果と並べる（3 回で 6 分ほど）
```

Electron（Chromium）はセキュリティのため、常に npm の latest（メジャーバージョンも含む）に追従させる。`update-electron.sh` は main ブランチのコピーの作業ツリー（`~/Library/Caches/hane-electron-update`）でバージョンを上げ、型チェック・テスト・E2E テスト（`npm run e2e`）が通るのを確かめて、`package.json` と lock ファイルだけを main にコミットして push する（手で足した未 push のコミットがあるときや、GitHub の main が先に進んでいるときは push せずに通知し、次の回にまた試す）。そのあと普段使いのインスタンスが終了するのを待って、`~/Applications` の Hane.app を入れ替える。手元の作業中の変更は普段使いの Hane には入らない。テストが通らなかったバージョンは `~/Library/Caches/hane-electron-update.failed` に記録され、通知は一度だけ出る。画面が消えているとき（スリープ中に短く起きたときを含む）は実行せず、確認の途中で Mac がスリープしたときの失敗は記録せずに、次の回にやり直す。E2E テストの出力は `~/Library/Logs/hane-electron-update-e2e.log` に残る。直したらそのファイルを消すか、`--force` を付けて実行する。

## 進め方

ユーザーに都度確認せず、自分で決めて進める。迷ったら実装が単純になる方を選び、決めたことと懸念は最後の報告にまとめて書く。ユーザーに聞くのは、ユーザーにしか決められないこと（使い勝手が変わる、取り返しがつかない）だけにする。その代わり、無駄なことに時間を使わない。同じ確認の繰り返し、本題から外れた調査、不要な待ち時間は自分で打ち切る。

確認は変更の大きさに合わせる。`src/shared` だけの変更なら `npm run typecheck` と `npm test` を実行する。main プロセス（`src/main`）、preload、hanectl のコマンドを変えたら `npm run e2e` も実行する（起動と終了、タブの復元、入力、iframe、権限、広告ブロック、通信の記録を一通り確かめる。`e2e/app.test.ts`）。main プロセスに機能を追加したら、E2E テストも 1 本追加する。E2E テストは dev のインスタンスにも普段使いのインスタンスにも触れないので、ほかの作業と並行して実行できる（同時に二つ実行するときは `HANE_E2E_INSTANCE` で名前を分ける）。テスト用のページはローカルのサーバーが `127.0.0.1` と `localhost` で配信するので、広告ブロックの要素非表示（cosmetic）ルールは確かめられない（エンジンが、登録可能なドメインを持たないホストには汎用のルールを適用しないため）。

- 処理が止まる、タイムアウトする、は不具合の症状として扱う。`timeout` を付けて回避して先へ進まず、まずその原因を調べる。
- 本題と関係のない不具合や気になる挙動を見つけたら、その場で調べずにメモしておき、本題が済んでからまとめて報告する。調べるたびに次の懸念が出てくるようなら、そこで止めて一覧にする。
- 原因の推測を、確かめる前に結論のように言わない。確かめる手間が小さいなら、先に確かめてから話す。
- テストが通ったかは、最後の集計行（`ℹ pass N` と `ℹ fail 0`）で判断する。たまに落ちるテストに当たったら、落ちたテストだけをもう一度実行し、通れば先へ進む。同じテストを何度も実行して失敗率を数えることに時間を使わない。
- ユーザーに普段使いの Hane で試してもらう前は `scripts/bundle.sh --install` を実行し、⌘Q で終了して起動し直してもらう。ユーザーから任されていれば `bin/hanectl restart`（前のプロセスが終わるのを待って `~/Applications/Hane.app` を開き直す）を使ってもよいが、通話や入力の途中でも終了させるので、黙って使わない。

## サブエージェントとほかのセッション

- サブエージェントに依頼するときは、どこまで変更してよいか、どこで報告して止まるかを、依頼文に明記する。確認の上限（実行してよいテスト、かけてよい時間の目安）も書く。
- サブエージェントから戻ってきた変更は、報告をそのまま信じてコミットしない。差分を読み、テストを自分で実行し直してからコミットする。
- 書き写しが中心のリファクタリング（大きなファイルを役割ごとに分割する、など）は、速いモデルのサブエージェントに依頼する。
- 同じ作業ツリーでほかのセッションが動いていることがある。`dev` のインスタンスを使う前に `lsof -U | grep control.sock` で使っているプロセスがないか確かめ、いたら `dev2` のような別の名前を使う。ほかのセッションのインスタンスに `quit` を送らない。`pkill` は普段使いのインスタンスも終了させるので使わない。ほかのセッションが計測している間は、ビルドやテストを同時に走らせない。未追跡の `.claude/` の下はほかのセッションが使う場所なので触らない。

## 新しい作業ツリー

新しい作業ツリーでは、`npm install` のあとに `node node_modules/electron/install.js` も実行する（npm の allowScripts で Electron 本体のダウンロードが止まるため）。

## UI（Solid 2.0）を書くとき

Solid 2.0 は React とも Solid 1.x とも書き方が違う。書く前に、同梱のスキル `node_modules/solid-js/skills/solid-2.0/SKILL.md` を読み、知らない API は `node_modules/solid-js/CHEATSHEET.md` で確かめる。開発版で警告コード（`STRICT_READ_UNTRACKED` など）が出たら、`node_modules/solid-js/skills/reactivity-diagnostics/SKILL.md` の該当する節を読む。

- main から丸ごと届く `UiState` は、`App` の store に id で突き合わせて反映する（`reconcile`）。コンポーネントは props を分割代入せず、`props.state.x` の形で読む。
- `solid-js`、`@solidjs/web`、`@solidjs/compiler` はバージョンを固定してある。上げるときは三つをそろえる（コンパイラとランタイムのバージョンが合わないと、イベントの登録方法が食い違い、クリックしても何も起きない）。
- `aria-selected` や `draggable` は `'true'`/`'false'` の文字列で渡す。真偽値で渡すと、属性があるかないかの意味になる。
- リスト・候補・入力欄のキー操作、フォーカス、ARIA は ui-sdk（`@ui-sdk/solid`、`@ui-sdk/core`）に任せる。グループの切り替えは Menu、アドレスバーは Autocomplete、1Password の候補は Listbox、名前の入力欄は Dialog、ブックマークの編集欄とダウンロードの一覧は Popover、画面共有の選択ダイアログは Dialog と Tabs と Listbox と Checkbox を使う。使う前に `node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md` を読み、コンポーネントごとの説明は `node_modules/@ui-sdk/solid/docs/components/` を見る。まだ beta なのでバージョンを固定してあり、上げるときは二つをそろえて、実際に操作して確かめる。UI の JS は ui-sdk を入れて 101KB から 395KB に増えた（ほとんどが core）。
- hanectl で背面にあるウィンドウを操作すると、`focus()` しても focus イベントが届かない。ui-sdk のリストは focus イベントでフォーカスの位置を管理するので、確認するときは `FocusEvent('focus')` や `focusin` を手で発火させる。

## 動かして確かめる

```sh
export HANE_INSTANCE=dev      # 必ず付ける。付けないと普段使いのインスタンスを操作してしまう
bin/hanectl open example.com  # dev が起動していなければ、この作業ツリーの Electron で起動する
bin/hanectl ui                # インスタンス、pid、起動時刻、グループ、タブ
bin/hanectl window-screenshot /path/to/x.png   # ウィンドウの UI とページを撮影する。Read で見る
bin/hanectl snapshot          # 操作できる要素を番号つきで出す（click 3、fill 3 …、press --on 3 …）
bin/hanectl requests --reload # ページを再読み込みして通信を記録する（response <番号> で中身を見る）
bin/hanectl stats             # どのプロセスがどのページと iframe を描画しているか、メモリと JS ヒープ
bin/hanectl help
bin/hanectl quit              # ビルドし直したら quit してから操作する（ui の起動時刻で確かめる）
```

入力（click・press・type など）と screenshot は、ウィンドウに表示しているタブにだけ効く（背面のタブでは CDP の入力が何も起こさず、撮影は応答が返らない）。`HANE_CDP_PORT=9222` を付けて dev を起動すると remote debugging のポートが開き、chrome-devtools MCP などから接続できる。`HANE_HEADLESS=1` を付けて起動すると、ウィンドウを表示せずに動かす（`ui` の 2 行目に表示される）。

ウィンドウを表示しないままだと、Chromium がページを非表示と判断して `requestAnimationFrame` が止まり、タイマーが 1 秒に 1 回に間引かれ、撮影もできなかった。そのため headless では、透明でマウスイベントも透過するウィンドウを、前面に出さずに表示している。このウィンドウがほかのウィンドウの下に完全に隠れた場合も同じことが起きた（クリックもキーも届かず、撮影は `UnknownVizError` になる）。普段使いでも、隠れたウィンドウで新しく開いたタブは、最初のフレームを描画するまでクリックなどの入力イベントを捨てる（mousemove だけ届く）。そこで、どのインスタンスでもウィンドウが隠れたことを Chromium に検出させない（`disable-backgrounding-occluded-windows` と `MacWebContentsOcclusion` を無効にする）。その代わり、隠れたウィンドウで選択中のタブは描画を続け、回転するアニメーションがあると GPU 9% と renderer 5% ほどを使う。最小化したウィンドウは、この設定でも止まり、操作できない。hanectl で確かめるときは `HANE_HEADLESS=1` を付けて起動する。

データは `~/Library/Application Support/Hane Electron/` に保存される（dev などは `instances/<名前>/` の下）。

## 計測して決めたこと（2026-12）

計測の方法は `docs/measuring.md` にある。

- UI をウィンドウ全体に広げたままだと、GPU がウィンドウごとにその大きさのテクスチャを持つ。ページを表示している間は UI をツールバーの高さまで縮めるようにして、前面のウィンドウでページを表示しているときの GPU メモリが 92MB から 77MB に減った（19e62e6）。
- 閲覧状態の保存ファイル（`session.json`）は、九割以上が履歴の `pageState` で占められている。タイトルや読み込み状態が変わっただけでは書き込まない（2413df6）。
- 広告ブロックは、リクエスト一つごとに main プロセスを往復する（webRequest。何もせずに通すだけでも 1 本 0.24ms ほどかかる。ルールとの照合自体は軽い）。700 リクエストのページを 10 回再読み込みして、main プロセスの CPU 時間が広告ブロックなしで 1.2 秒、ありで 3.3 秒だった。レスポンスヘッダを見る処理（`onHeadersReceived`）はページとフレームのリクエストだけに絞った（3.0 秒）。これ以上減らすには webRequest をやめるしかない。
- ウィンドウから外したタブのページは `hidden` になり、タイマーも描画も間引かれる（これ以上できることはない）。dev のインスタンスの四つ目の renderer は予備ではなく、もう一つのウィンドウのページを描画している。
- 普段使い（ウィンドウ 2 つ、タブ 19 枚）で合計 2.88GB、その八割がページの renderer 4 つで、さらにその六割以上がサイト自身の JS ヒープ（vmmap の Memory Tag 255）だった。ページを生かしたままメモリを減らす方法はないので、表示から外れて 5 分経ったページのうち、プロセスが 500MB（`getAppMetrics` の working set。共有メモリを含むので footprint より 70MB ほど大きい）を超えるものをスリープさせる（`src/shared/sleep.ts`）。30 分でスリープさせるルールは、ユーザーの判断でそのまま残している。
- CSS の無限アニメーション（transform と opacity）は、コンポジタが画面のリフレッシュレート（内蔵ディスプレイで 120Hz）で動かす。`ThrottleMainFrameTo60Hz` は `requestAnimationFrame` を毎秒 120 回から 60 回に減らすが、GPU 9.7%・renderer 4.8% は変わらなかった。`HarmonicFrameRate` は何も変えなかった。全体を 60Hz に落とす（`ForceMacVSyncTimerForDebugging`）と合計 14.6% が 9.4% になるが、スクロールも 60Hz になるので採用していない。
- 隠れたウィンドウでもページを止めないので、見ていないのに CPU を使っているページ（前面のウィンドウに表示しているもの以外で、30 秒の平均が 3% 以上）を 5 秒おきに計測し、ツールバーの右端（⚡︎ と件数）と Dock のバッジで知らせる。1 回の計測は 1ms ほどで、何もしていないときの全体の CPU が 0.4〜0.5% から 0.6% ほどに、wakeup が毎秒 1.9 回から 2.3 回に増えた。UI は一覧が変わったときだけ描画し直す。背面のタブは Chromium が間引くので、隠れてから数分で 3% を下回って一覧から消える。
- 計測した結果、やらないと決めたこと:
  - 閲覧状態と閲覧履歴の書き出しの最適化（どちらも 370KB ほどで、1ms ほどしかかからない）
  - 起動時の広告ブロックの準備の最適化（キャッシュキーの生成と、キャッシュしたエンジンの復元で 25ms ほど）
  - タイトルが変わるたびに状態を丸ごと送るのをやめること（1 秒に 4 回変わっても main 0.16%、UI 0.14%）
  - フレームごとに読み込まれる preload の削減（広告ブロックのものも、ほかの三つも、外して計測したが誤差の範囲で軽くならなかった）

## 構成

- `src/shared` — Electron に依存しない部分。
  - `tabs.ts`: タブとグループ、ブックマークから開いたページ、ウィンドウごとの選択のルール。ウィンドウは `WindowTabs` を通して読み書きする。すべてのグループに表示するブックマークのページは、一つのページを二つのウィンドウに置けないのでウィンドウごとに持つ。どのグループにも入っていないタブは `UNGROUPED`（''）に置かれ、Swift 版の「グループなし」にあたる
  - `bookmarks.ts`: すべてのグループに表示するブックマークと、グループへの固定
  - `titleEmoji.ts`: タイトルの先頭の絵文字をアイコンとして使う
  - `sleep.ts`: 表示から外れたページをスリープさせるかの判定
  - `waste.ts`: 見ていないのに CPU を使っているページの判定
  - `favicon.ts`: UI に表示する favicon の URL。UI はどのプロファイルにも属さないセッションで動くので、UI から直接取得させず、main がそのプロファイルのセッションで取得して渡す
  - `address.ts`: アドレスバーの入力の解釈
  - `protocol.ts`: main と UI の間でやりとりするデータの型
  - `paths.ts`: インスタンスごとの保存先
  - `swiftImport.ts`: Swift 版のブックマークとグループの取り込み
  - `hidden-elements.ts`
  - `history.ts`: 閲覧履歴と補完候補の選択
  - `historyNewTab.ts`: 新しいタブに出す提案
  - `historyImport.ts`: Swift 版の履歴の引き継ぎ
  - `markdown.ts`: ページの本文を Markdown にする。関数を文字列にしてページの中に送るので、関数の外の名前を参照しない
  - `imageDiff.ts`: 二枚の画像の画素の比較（`screenshot --compare`）
  - `keepa.ts`: Amazon の商品ページの URL から、Keepa の価格グラフの URL を作る
  - `permissions.ts`: ページからの権限リクエストのルール。害のないものは聞かずに許可し、カメラ・通知・クリップボードの読み取りなどはユーザーに聞いてサイトごとに記録し、未知のものは拒否する
- `src/main` — main プロセス。
  - `index.ts`: エントリポイント。プロファイルを読み込み、セッションに広告ブロック・キー操作・ダウンロードを設定し、前回終了時のウィンドウを復元する
  - `profiles.ts`: プロファイル。グループとタブ（`TabStore`）、タブの中身（`pages.ts`）、開いているウィンドウを持ち、閲覧状態を `session.json` に書く（バージョン 1 はウィンドウが一つだった頃の形式で、読み込むときに変換する）。保存先は `profiles/<id>/`。初回に Swift 版から引き継ぐ
  - `pages.ts`: タブの中身（空・スリープ中・読み込み済みのページ）。グループは別のウィンドウに移ることがあるので、ウィンドウではなくプロファイルが持つ。スリープもここで行う
  - `window.ts`: ウィンドウ一つ分。プロファイルのグループを一つ表示し、ほかのウィンドウが表示しているグループやそのタブを選ぶと、そのウィンドウを前に出す。UI から通知されたツールバーの高さ（`chromeHeight`）の下に、選択中のタブのページを配置する。ページを表示している間は UI をツールバーの高さまで縮める（ウィンドウ全体を覆う透明な UI は GPU メモリを使うため）。ポップアップなどページに重なるものを表示している間と、空のタブの間だけ、`overlay` で UI をウィンドウ全体に広げて前面に出す。閉じたタブの復元、右クリックメニュー、Magic Mouse の二本指スワイプで戻る・進むもここにある。横方向の wheel では移動しない（Magic Mouse の一本指とトラックパッドの二本指を見分けられないため）
  - `page.ts`: `WebContentsView` 一つ分。サイズを指定した window.open は、opener 付きの小さなウィンドウで開く。alert / confirm は Electron の内部 IPC `-run-dialog` を横取りして保留し、ダイアログはウィンドウの UI が表示する。hanectl の `dialog` からも応答できる。ページが `window.close()` したときは、型にない `close` イベントを受けてタブを閉じる
  - `frames.ts`: ページを描いているプロセスとフレーム。プロセスが落ちたフレームは読むだけで例外になるので、`framesInSubtree` を直接使わずここを通す。落ちたページへのスクリプトや CDP の命令は返事が来ないので、`requireAlive` で先に断る
  - `errors.ts`: main プロセスで捕まえていない例外を記録して知らせる。Electron の既定のダイアログは、閉じるまで main プロセスを止めるため使わない
  - `menu.ts`
  - `about.ts`: 「Hane について」。Electron と Chromium のバージョンと、更新が必要かを出す。開くたびに npm の latest を調べ、`update-electron.sh` が `~/Library/Caches/hane-electron-update.ready`（Hane の終了待ち）と `.failed` に書いたバージョンと合わせて判定する（`src/shared/electronUpdate.ts`）
  - `downloads.ts`: アプリ全体で一つ
  - `adblock/`: `@ghostery/adblocker-electron` を main.cjs と preload-adblock.cjs にバンドルし、`onBeforeRequest`・`onHeadersReceived`・IPC を直接つなぐ。`MutationObserver` は無効にしてある
  - `keynav/`
  - `password/`: 1Password の op CLI を使う。1Password で学習した入力欄の位置は `password/places.ts`（アプリ全体で一つ。Swift 版の login-fields.json を引き継ぐ）と `src/shared/loginFields.ts`
  - `history/`: 履歴の読み書き。プロファイルごと
  - `permissions.ts`: 権限リクエストに応答する。プロファイルごとに `permissions.json` に記録する。Electron は何も設定しないとすべて許可するので、セッションには必ずこれを設定する。ウィンドウを表示せずに動かしている間は聞かずに拒否するので、確認では `hanectl permission` で先に許可を決めておく
  - `waste.ts`: 無駄な CPU 消費を 5 秒おきに計測し、UI と Dock に知らせる。hanectl の stats の CPU もこの平均値
  - `pageActions.ts`: 表示中のページの印刷、PDF と画像への書き出し、本文の Markdown 化、サイトの cookie と保存データの削除。メニューと hanectl から呼ぶ
  - `share.ts`: ページからの画面共有のリクエスト（getDisplayMedia）に、ウィンドウの UI の選択ダイアログで応答する。タブは `WebFrameMain` で映像と音声、ウィンドウと画面は `audio: 'loopback'` で Mac 全体の音声を渡す（ウィンドウやアプリだけの音声を取る方法は Electron にない）。macOS の選択画面（`useSystemPicker`）はタブを出せず音声も渡せないので使わない。拒否すると、Electron はページに `AbortError` を返す
  - `settings.ts`: 設定ウィンドウ。アプリ全体で一つ。UI は `src/settings` の素の DOM で、データの型は `src/shared/settings.ts`
  - `control.ts` と `control/`: hanectl のコマンド。仕様の説明文は `control/help.ts`。ページとウィンドウの UI は CDP（`webContents.debugger`）で読み書きする
    - `cdp.ts`: debugger の attach と detach。使っている間だけ attach し、別サイトの iframe には自動で session を張る
    - `snapshot.ts`: アクセシビリティツリーから番号付きの一覧を作る純粋な部分
    - `dom.ts`: ツリーの読み込み、番号から要素を引く処理、位置の計算
    - `pageCommands.ts`: コマンドの実装
    - `input.ts`: マウスとキーボードは CDP の Input を使う。`sendInputEvent` は別プロセスの iframe に届かず、`webContents.insertText` はその iframe をクラッシュさせたため
    - `snapshotDiff.ts`: `snapshot --diff` の突き合わせ。番号を外した行で比べる純粋な部分
    - `inspect.ts`: 要素の中身と、当たっている CSS のルール（CSS ドメイン）
    - `network.ts` と `requests.ts`: 通信の記録と HAR の書き出し
    - `route.ts`: 通信を止める・差し替える（Fetch ドメイン。決まりがある間だけ attach する）
    - `initScripts.ts`: `init-script`。ページのスクリプトより先に走らせる JS（登録がある間だけ attach する）
    - `storage.ts`: cookie（Electron のセッションの API）と localStorage・sessionStorage
    - `tracing.ts` と `perfSummary.ts`: パフォーマンスのトレースと JS ヒープのスナップショット、その要約と比較（要約と比較は純粋な部分。比較はオブジェクトの id ではなく型ごとの数と大きさで行い、プロセスが替わった後のものとも比べられる）
    - `downloads.ts`: `downloads` と `wait --download`
    - `idle.ts`: `wait --idle` のための通信の見張り。click などの命令の初めから数え、通信が途切れたら外す
    - `issues.ts`: DevTools の Issues（`logs` の後ろに出す。`Audits.enable` でそれまでに溜まったものを読む）
    - `shots.ts`: `screenshot --annotate` と `--compare`（比べるのは `src/shared/imageDiff.ts`）
    - `logpoints.ts`: `logpoint`。行の条件式の中で console.log を呼び、止めずに値を出す（付けている間は Debugger を有効にしたまま attach する）
    - `a11y.ts`: `a11y`。axe-core（build.mjs が `dist/axe.min.js` に写す）を isolated world に入れて走らせる。自分でルールを書くより確実なので依存に加えた
    - `record.ts`: `record`。`Page.startScreencast` の絵を書き出し、ffmpeg があれば動画と一覧の画像を作る
    - `trust.ts`: `credentials` と `cert-errors`。HTTP の認証の答えと、証明書の誤りを見逃すホスト（プロセスが動いている間だけ覚える）
    - `profiling.ts`: `profiler`（JS の CPU プロファイル）と `coverage`（使っていない JS と CSS）。要約は `perfSummary.ts`
    - `state.ts`: `state save` と `state load`。サイトの cookie と localStorage を JSON に書き出し、開発用の実体に読み込む
    - `emulate.ts`、`stats.ts`
- `src/preload`
  - `ui.ts`: UI に `window.hane` だけを公開する
  - `settings.ts`: 設定ウィンドウに `window.haneSettings` だけを公開する
  - `keynav.ts`
  - `adblock/`: ページのセッションの preload。isolated world で動く
  - `passkey.ts`: パスキーのリクエストをすぐに拒否する。Electron は応答せずに待たせ続けるため。トップレベルのフレームだけで動く
  - `errors.ts`: 開発用のインスタンスだけで読み込む。ページの未処理の例外のスタックを main に送り、`hanectl logs` の例外に添える（console-message にはスタックが入っていないため）
  - `keepa.ts`: Amazon の商品ページに Keepa の価格推移グラフの画像を挿入する。Keepa の拡張機能は Electron にない API を使うので読み込まない
- `src/ui` — ウィンドウの UI（Solid 2.0）。
  - `TabBar.tsx`: ブックマーク、グループの切り替え、グループへの固定、タブ。ドラッグで並べ替えや移動ができる
  - `GroupSwitcher.tsx`: バーに並べたグループ名と、グループの一覧
  - `FindBar.tsx`: ページ内検索のバー（⌘F）
  - `Waste.tsx`: 無駄な CPU 消費の件数と一覧。選ぶとそのページへ移動する
  - `SharePicker.tsx`: 画面共有の選択ダイアログ（タブ・ウィンドウ・画面全体）
  - `SwipeArrow.tsx`: スワイプで戻る・進んだとき、ページの端から出す矢印
  - ほかに `AddressBar.tsx`、`GroupNamer.tsx`、`icons.tsx`、`BookmarkEditor.tsx`、`Downloads.tsx`、`PasswordFill.tsx`、`ProfileNamer.tsx`、`NewTabView.tsx`
  - ページに重なるもの（ui-sdk のポップアップも含む）は `useOverlay` を使う。重なっている数を数え、main には最初の一つが出たときと、すべて消えたときだけ通知する
- `src/hanectl` — コマンドを送るだけの CLI。
- `scripts/` — `bundle.sh`、`package.mjs`、`update-electron.sh` と `update-agent.sh`（Electron の追従）、`bench.sh` と `procstat.swift`（外部からの計測）、`feedback.sh`（hanectl スキルを使ったセッションが最後に呼ぶ。直すセッションはコミットまでで止まり、main に入れるかはユーザーが決める）。
- `resources/` — `filters/`（広告ブロックのフィルタリスト）、`AppIcon.icon`（アプリアイコン）。

色は `ui.css` の CSS 変数にまとめ、macOS の外観（ライト・ダーク）に合わせる。
