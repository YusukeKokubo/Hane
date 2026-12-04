# Hane

> Electron 版へ乗り換え中（`electron/`、計画は `electron/PLAN.md`）。`electron/` の下を触るときは `electron/CLAUDE.md` に従い、この文書の Swift 向けの決まり（外部ライブラリを使わない、など）は当てはめない。

個人用の軽量Webブラウザ。macOS 26.7以降で動き、画面は SwiftUI、ページは `WKWebView` で組んである。持ち主は一人で、配布はしない。

## 守ること

- 外部ライブラリは使わない。Apple標準のフレームワークだけで完結させる。
- ページは `Page`（`WKWebView` を一つ持つ）を通して扱い、`WKWebView` を直に触るのは `Page`、`PageView`、小窓（`PopupWindow`）、`PageProcess` に限る。WebKit for SwiftUI の `WebPage` は使わない（足りない所を埋めるのに WebKit の中を差し替える裏技が要り、履歴を書き出す口もないため。経緯は `docs/pitfalls.md` の「タブとページ」）。普段の動作を WebKit の非公開の中身や実行時の差し替えに頼らせない（開発用の計測で非公開の値を読むのは `PageProcess` だけ）。
- 古いmacOS向けの分岐（`#available`）は書かない。例外は `hanectl` が iframe の中へ下りる口（macOS 27 の `WKJSHandle`）の一か所だけで、26 では iframe の中は読めないものとして扱う（`PageScripting.canEnterFrames`）。
- メモリとCPUの軽さが最優先。常駐するタイマーや、表示していないタブのための処理を足さない。`scripts/bench.sh` は触った場所で決まりとして回すものではない。変更が bench の手順（ページを開く、移る、タブを足して閉じる）で通る道の重さを変えそうで、何の数字を見たいか言えるときだけ前後で走らせる（測り方は `docs/measuring.md`）。見たいものが bench の道を通らないなら、`hanectl stats` や `sample` で狙って見る。迷ったら走らせない。
- Swift 6の厳格な並行性チェックで、警告ゼロを保つ。

## コマンド

```sh
swift build                 # デバッグビルド
swift test                  # 単体テストを全部（5秒ほど）。重いテストは飛ばし、飛ばした行に回す条件が出る
HANE_HEAVY_TESTS=1 swift test --filter <名前>  # 飛ばしている重いテストも回す。飛ばした行の条件に当たる所を変えたときだけ
scripts/bundle.sh [--install] [--run]  # リリースビルド → build/Hane.app と build/hanectl（Ad-hoc署名）。--install で ~/Applications に置く（Raycast から起動できる）
scripts/verify.sh           # テスト → ビルド → 開発用の別実体で通し確認（1分ほど）。決まりで回すものではない（進め方を参照）
scripts/bench.sh [--no-build] [--runs N] [URL…]  # 決まった手順で負荷をかけてメモリ・CPU・起床回数を測り、前回と並べる
scripts/profile.sh record <秒>  # 動いている実体に Time Profiler を付けて記録し、文字で要約する
scripts/compare.sh [--no-build] [--runs N] [--only swift|electron] [URL…]  # Swift 版と Electron 版を bench と同じ手順で交互に測り、同じものさしで並べる。--only は片方だけを測って前回と並べる
scripts/update-filters.sh   # 広告ブロックのフィルタリストを取ってきて Support/Filters を置き換え、コンパイルできるか確かめる
scripts/real-mouse.sh drag <x1>,<y1> <x2>,<y2>  # 本物のマウスでページの中を引きずる（ドラッグ＆ドロップの確かめ）。3秒の予告の札を出してから奪う
```

## 進め方

持ち主に都度確かめず、自分で決めて進める。迷ったら作りが素直になる方で決め、決めたことと気がかりは締めの報告にまとめて並べる。聞くのは、持ち主にしか決められないこと（使い勝手が変わる、取り返しがつかない）だけ。その代わり、無駄なことに時間を使わない。同じ確かめの繰り返し、本題から外れた調べもの、要らない待ちを自分で切る。

確かめは変更の大きさに合わせて軽く済ませる。作っている間は `swift build` と `swift test` を回し、画面に関わる変更なら `hanectl` で一つ二つ触って見る。テストは選ばずに全部回す（5秒ほどで済み、選び損ねがない）。出力に重いテストを飛ばした行が出るので、そこに書いてある条件が触った場所に当たるときだけ、そのテストを `HANE_HEAVY_TESTS=1` を付けて回す。一本だけを直しながら繰り返すときは `swift test --filter <名前>` でよい。作業の締めもこれで足りる。ふつうのコードの変更でも、素材や `bundle.sh`、`Info.plist` だけの変更でも、その変更が通る所を確かめたら終わりにし、`verify.sh` は回さない。

`verify.sh` は、単体テストと一つ二つの手触りでは確かめきれない変更のときだけ回す。たとえば、いくつもの場所にまたがる作り替えや、起動と終了、ページの解放や眠らせ方、外部操作の仕組みのように、壊れると広く効いてくる所を変えたとき。回すかどうか迷ったら、回さない。回すときも一続きの作業の終わりに一度だけにし、単体テストも全部走らせるので、直前に `swift test` を全部回さない。段階ごとにコミットするときは、`swift test` が通っていればコミットしてよい。

- 止まった、時間切れになった、は不具合の症状として扱う。`timeout` を付けて避けて先へ進まず、まずそこを見る（`hanectl` は120秒答えがなければ落ちる。`lsof -U | grep control.sock` でソケットの持ち主を、`sample <pid> 1` で止まっている所を見る）。
- 速さや重さについては、測ってから案を出す。
- `git stash` などで別の版を試したら、確かめる前に作り直し、`ui` の二行目の作った時刻を見る。`verify.sh` も `build/` を作り直すので、その後の手作業はその版で動く。
- 本題と関係のない不具合や気になる挙動を見つけたら、深追いせず、その場で一つずつ追わずに溜めておいて、本題が済んだ所でまとめて並べる。調べものが本題から外れたり長引きそうになったら、そこで切り上げて本題へ戻る。「任せる」と言われて追い始めても、追うたびに次の気がかりが出てくるようなら、そこで止まって一覧にする（一つ一つは筋が通っていても、重なると本題から離れていく）。
- 原因の見立ては、確かめる前に結論のように言わない。確かめる手が軽いなら、先に確かめてから話す。
- テストが通ったかは、総括の行（`✔ Test run with N tests … passed`）が出たことで数える。終了コード 0 でも、途中で黙って終わっていることがあった。ほかのビルドや実体が動いている最中の失敗は、機械が混んでいたせいかもしれないので割り引く。
- 同じテストを何度も回して率を数えることに時間を使わない。時々落ちるテストに当たったら、落ちたテストだけをもう一度回し、通れば先へ進む。何度も邪魔をするなら、原因がすぐ分かるものは直し、分からなければ追わずにそのテストを消して、何を見張っていたかを締めの報告に書く（アプリの側の不具合らしいと分かったものだけは消さずに残して報告する）。全部のテストを版ごとに繰り返して率を比べることはしない（一度、6〜20 回ずつ版ごとに回して比べ、サブエージェントの作業時間の四割強がそれに消えた。実装そのものと同じだけの時間だった）。

## サブエージェントとほかのセッション

- サブエージェントに頼むときは、どこまで直してよく、どこで報告して止まるかを、頼む文に線として書く（「小さければ直してよい」のような緩い書き方だと、止まってほしい所で直して返ってくる）。持ち主に「ここでは直さない」と約束したなら、その約束をそのまま頼む文に入れる。
- 戻ってきた変更は、報告を信じて積まず、差分を読み、`swift test` を自分で走らせ直してからコミットする。報告の数字（何回中何回落ちた、など）は、測ったときの状況込みで読む。
- サブエージェントに頼む文には、確かめの上限も書く。回してよいテスト（`swift test` を全部、区切りごとに一度ずつ）と、繰り返してよい回数、かけてよい時間の目安を入れる（「20 回回して数える」のような頼み方をしない）。時間の上限を越えそうなら、途中の形で止まって報告させる。
- 書き写しが主の作り替え（大きなファイルを役目ごとに分ける、など）は、考える所が少なく書く量が多いので、速いモデルのサブエージェントに頼む。
- 同じ作業ツリーでほかのセッションが動いていることがある。`dev` の実体を使う前に `lsof -U | grep control.sock` で持ち主がいないか見て、いたら `dev2` のような別の名前を使い、ほかのセッションの実体に `quit` を送らない。ほかのセッションが測っている間は、ビルドやテストを重ねない（数字がぶれる）。未追跡の `.claude/` の下は、ほかのセッションの置き場なので触らない。

## 動かして確かめる

画面キャプチャ（`screencapture`）はこの環境では権限がなく撮れない。UIの確認は `hanectl` で行い、見た目は `hanectl window-screenshot <保存先>` で窓の中身を撮って Read で見る（窓が裏にいても撮れる）。命令の一覧は `build/hanectl help`。

```sh
export HANE_INSTANCE=dev         # 必ず付ける。付けないと持ち主の普段使いのブラウザを操作してしまう
build/hanectl open "file://$PWD/Tests/Fixtures/smoke.html"
build/hanectl ui                 # アドレスバー、ボタン、タブの並び、窓の枠。二行目に pid と作った時刻
build/hanectl snapshot           # ページ内の操作できる要素（番号つき）
build/hanectl ui-snapshot        # 窓まわりの部品。ui-click / ui-menu で名前を指して触る
build/hanectl key cmd+1          # メニューやバーへのキー。アプリが裏にいても届く
build/hanectl logs               # console出力、例外、読み込み失敗
build/hanectl quit               # 終わったら止める（pkill は普段使いの実体も殺すので使わない）
```

`dev` の実体は使い捨てで、起動していなければ `hanectl` が隣の `build/Hane.app` を裏に起こす。プロファイルは実体の中で `profile-open` で切り替える（実体を分けるのは開発用の隔離だけ）。持ち主に普段使いで試してもらう前は `scripts/bundle.sh --install` し、⌘Q で終えて起動し直してもらう。

## 詳しい文書

触る場所に応じて読む。

- `docs/pitfalls.md` — はまりどころ。画面とキー操作、タブとページ（ページの解放と眠らせ方、閲覧状態、プロセスプール、`window.open`）、プロファイル、広告ブロック、1Password、hanectl と窓まわりの操作、テストの節がある。その場所を触る前に該当する節を読む。
- `docs/hanectl.md` — `hanectl` の仕組み（起こし方、キーと入力の届け方、窓まわりの部品の拾い方、普段使いの版の入れ替え）。命令を足すときや、確かめ方が思いどおりに動かないときに読む。
- `docs/measuring.md` — `bench.sh` の手順と読み方、起床回数、`sample` や Instruments、`profile.sh`。測るときに読む。

## 構成

- `Sources/Hane` 直下 — `main.swift`（入口）、`AppDelegate`（起動の段取り。窓を戻し、Dock からの開き直しを受ける）、`MainMenu`（メニューとキーボードショートカット。AppKit の `NSMenu` を手で組み、有効・無効は押される直前に答える）、`ExternalLinks`（既定のブラウザとして受けたリンクを開く。既定にする頼みの `DefaultBrowser` もここ）、`AppLog`（アプリ自身の記録の出し口。`NSLog` は使わず、ここの `Logger` で出すと `hanectl app-logs` で読める）。
- `Sources/Hane/Model` — 状態。`TabStore`（タブの一覧と選択。普通のタブと、ブックマークからその場で開いたページを分けて持つ。普通のタブは組（`TabGroup`）に分け、バーには出している組のタブだけを出す。ブックマークには、どの組でも並ぶものと、組ごとの固定がある）、`Tab`（中身は、まっさら・控えだけ・生きているページの三つの形のどれか。ページ `Page` は要るあいだだけ持つ）、`Page`（`WKWebView` を一つ持ち、値を Observable にして見せる）、`BookmarkStore`（ブックマークの並びと保存。組の固定も同じ並びに、どの組のものかの印を付けて持つ）、`SessionStore`（閲覧状態の保存。再起動したときにタブを戻す。変化を拾って書き出す `SessionRecorder` もここ）、`HistoryStore`（閲覧履歴と、アドレスバーで補う候補選び。来た道・訪れた時刻・見ていた時間も持つ。見ていた時間は `ViewingRecorder` が数える）、`NewTabSuggestions`（新しいタブに並べる、今の時間にいつも開くもの・よく行くもの・読みかけを履歴から選ぶ）、`PageFactory`（ページの設定をすべてここで行う。プロファイルごとに一つ）、`BrowserModel`（プロファイルの一覧と開いている窓。窓一枚（`BrowserWindowSlot`）がプロファイル一つとその `TabStore` を持ち、閉じるまで入れ替えない。ほかのプロファイルは新しい窓で開く。メニュー・外部操作は最後に前へ出たプロファイルの窓の `TabStore` を見る）、`SharedConfiguration`（設定の元。写して使うと全ページでプロセスプールと環境設定が一つになる）、`SettingsStore`（設定の窓で変える値の保存と WebKit への反映）、`PopupWindows`（`window.open` を新しいタブか小窓で開く）、`Downloads`（ダウンロードの一覧と保存先。アプリ全体で一つ）、`PasswordFill`（⌘\ で 1Password のログインをページの入力欄に入れる。窓ごとに一つ）、`OnePassword`（1Password の CLI `op` を押したときだけ起こして尋ねる）、`Signposts`（Instruments に出す区間の印）、`AddressResolver`、`PageLog`（`hanectl logs` 用に console 出力・例外・読み込み失敗を溜める。console と例外を拾うのは開発用の実体だけ）、`BrowserSettings`（検索先やUser-Agentなどの固定値。変えたい値はここに集める）。
- `Sources/Hane/Views` — 画面。`BrowserWindow`（上からタブバー、ナビゲーションの段、ページ。ページの Web ビューは中の `PageView` が置く。⌘N で開いてプロファイルを選ぶ前の窓では、選ぶ画面を出す。ほかのプロファイルを新しい窓で開く頼みもここで受けて窓を開く）、`AddressBar`、`NewTabView`（まっさらなタブの中身。`NewTabSuggestions` を出したときに一度だけ数えて並べる）、`TabBar`（左にブックマーク、組の切り替え、右に普通のタブを一列に並べる）、`GroupSwitcher`（組の切り替え。バーに出す組の名前と、ほかの組を選ぶ一覧のボタン、組の名前を打つ欄）、`BookmarkBar`（ブックマークの項目、追加・編集のポップオーバー）、`SettingsView`（設定の窓。⌘,）、`MainWindow`（本体の窓一枚。AppKit の窓を作って `BrowserWindow` を載せ、前に出た・閉じたをモデルへ伝える）、`SettingsWindow`（設定の窓一枚。AppKit の窓に `SettingsView` を載せる）、`PopupWindow`（大きさを指定して開かれた小窓。中身はタブと同じ `Page` で、AppKit の窓に置く）、`PageDialogs`（ページの `alert` などとファイルの選択を窓のシートで出す）、`DownloadsButton`（ダウンロードの一覧）、`PasswordFillButton`（1Password で入れるボタンと、候補を選ぶ一覧）。
- `Sources/Hane/Model` の広告ブロック — `ContentBlocker`（ルールリストのコンパイルと全ページへの配布）、`FilterList`（Adblock Plus 形式をWebKitのルールに訳す）、`ContentRule`（WebKitのルールのJSON）、`HiddenElementStore`（⌥右クリックで隠した要素の保存）、`ElementPicker`（⌥右クリックで要素を選ぶページ内スクリプト）。フィルタリストの本体は `Support/Filters`。
- `Sources/Hane/Model/KeyNavigation` — 文字のキーでの操作（Vimium と同じ考え方）。ページ内スクリプトがスクロールとリンクの印を受け持ち、タブの移動などは `KeyCommand` としてタブ管理へ頼む。使わないサイトの一覧は `SettingsStore` が持つ。
- `Sources/Hane/Control` — 外部操作。`ControlServer`（ソケット）、`ControlService`（命令の名前と引数を読んで受け持ちへ振り分ける）、`PageScripting`（ページの中を読む・操作する。iframe の辿り方、snapshot、wait もここ）、`PageRequests`（通信の記録）、`PageInput`（ページへの本物の入力と撮影）、`WindowInput`（窓まわりへのキーと文字、新しい窓の重ね方、窓の撮影）、`StateText`（状態を答えの文字に整える）、`KeySpec`（キーの名前）、`MenuCatcher`（出たメニューをすぐ閉じる）、`PageScripts`（ページ内で走らせるJavaScript）、`WindowElements`（窓まわりの部品の一覧とマウス操作）、`ProcessStats`、`PageProcess`（タブとページのプロセスの対応）。依り方は `ControlService` から各層への一方向で、層どうしでは `PageScripting` がいちばん下。
- `Sources/ControlWire` — アプリと `hanectl` が共有する通信の取り決めと、命令の説明文（`ControlHelp`。これが仕様の正本）、実体とプロファイルの決まり（`Profile`。`HANE_INSTANCE` の実体、プロファイルの名前と置き場、登録した一覧）。
- `Sources/hanectl` — コマンド本体。引数をそのまま送るだけで、命令の意味は知らない。

新しい操作命令を足すときは `ControlService` の命令の群れ（タブ、ページ、窓まわりなど）に `case` を足して受け持ちの層へ渡し、`ControlHelp` の文面と `ControlServiceTests`、必要なら `scripts/verify.sh` を一緒に直す。`hanectl` 側の変更は要らない。

## いつも気をつけること

- **APIは定義ファイルで確かめる。** WebKit は版ごとに API が増えていて、記憶と食い違うことがある。`$(xcrun --show-sdk-path)/System/Library/Frameworks/WebKit.framework/Headers` を grep する。振る舞い（プールが分かれるか、など）は思い込まず、テストで確かめる。定義にあっても、最低の macOS（`Package.swift` の `platforms`）より新しい API は `#available` なしには使えないので、使えるかどうかは最低の macOS と見比べて決める。`xcrun` の指す SDK と `swift build` が使う SDK が食い違うこともある（`xcode-select -p` と `xcodebuild -version` で見る）。
- **テストはネットワークに出さない。** HTMLは一時ファイルに書いて `file://` で開く。

## 書き方

コメントと利用者向けの文言は日本語。コメントは「なぜそうしたか」だけを書く。コミットメッセージも日本語。
