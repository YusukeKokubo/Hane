# 測る

いつ測るかは CLAUDE.md の「守ること」。ここには測り方と読み方を残す。

## bench.sh

ほかのセッションのビルドや計測、重いアプリと時間を重ねて走らせない。重なると、何もしない段階の起床回数がアプリ本体・ページ・GPU・ネットワークのプロセスでそろって増え、変更の良し悪しと見分けがつかなくなる（二つのセッションで同じ時間に測って、一度そうなった）。

`scripts/bench.sh` は `bench` という使い捨ての実体で、起動直後・ページを開き終えた後・タブを閉じた後・タブを10枚足した後・それをまた閉じた後の五つを、それぞれ15秒待ってから10秒ずつ測る。後ろの二つから、タブ1枚あたりに増えるメモリと、閉じても戻らない分（閉じたタブが残っていないかの目安）を要約の下に出す。足すタブはどれも別のサイトへ一度移る（手元で立てた HTTP サーバーを `localhost` と `127.0.0.1` の二つの名前で引く）。WebKit は別のサイトへ移るとプロセスを乗り換えて前のページを残すので、同じサイトの中だけで測ると少なく出る。その間に、同じタブでページを5回移る間の CPU も測る（`3-navigate` の `app cpu %` が操作の重さの目安。何もしない段階と違って待たずに測る）。読み込みの直後はWebKitが15秒ほど動いていて起床回数が跳ねるので、待たずに測ると変更の良し悪しが埋もれる。結果は `build/bench/<日時>/` に残り、前回の要約と並べて出る。一度の計測でも数割ぶれるので、差が小さいときは `--runs 3` で起動からやり直して何度か測る（真ん中の値と、括弧の中に最小〜最大が出る）。

## compare.sh

`scripts/compare.sh` は Swift 版と Electron 版を bench.sh と同じ六つの段階で交互に測り、`build/compare/<日時>/summary.txt` に並べる。アプリの中の `stats` は Electron 版にないので、外から `scripts/procstat.swift`（`ProcessStats` と同じ数え方。初回に `build/procstat` へ組む）で測る。Swift 版はアプリと同じ責任者の `com.apple.WebKit.*`、Electron 版はアプリとその子孫を一家として数え、Electron の Helper の役目は引数の `--type=` で分ける。起動の段階は条件がそろわない（Electron 版は選んでいたタブのページを起動で起こし、Swift 版は起こさない）。2026-12 の結果では、土台の重さと閉じたあとの戻りは Swift 版、軽いページのタブ1枚あたりとページを移る間の CPU は Electron 版が軽く、本物のサイトのタブの重さはほぼ同じだった。いちばん差が出たのは CSS の無限アニメーション（Wikipedia の `mw-pulsating-dot`）を前に出している間で、Electron 版は GPU と renderer で 19〜26%、Swift 版は 0.3% だった。

## Electron 版を狙って見る

`compare.sh` の道を通らないものは、`dev` の実体を立てて `build/procstat <pid> <秒>` で外から測る（pid は `bin/hanectl ui` の二行目）。どの `renderer` がどのページかは引数では分からないので、知りたいときは本体で `app.getAppMetrics()` と `webContents.getAllWebContents()` の `getOSProcessId()` を突き合わせる一時の命令を足す。`dev` の実体はプロファイルを二つ持っていて窓が二枚開くので、前後で比べるときはその条件をそろえる。窓は前に出せず（`osascript` で前に出すには権限がない）、裏にいる窓のページは時計が 1 秒に 1 回ほどに絞られ、`ResizeObserver` などの知らせも遅れる。何かを外して比べるときは、`process.env` を見る一時の切り替えを入れて起動し直す。本物のサイト（ヤフーニュース）は広告で毎回中身が変わり、全体のメモリが 372〜770MB で揺れて比べられなかったので、比べるときは手元の HTTP サーバーで作ったページを `127.0.0.1` で引く（`localhost` は別のものにつながっていたことがある）。

## 起床回数とプロセスの見方

起床回数（wakeups/s）は、タイマーや割り込みでスレッドが起こされた回数。何もしていないはずの時間にこれが増えていれば、常駐する処理が紛れ込んでいる。`hanectl stats --seconds N --json` で期間を延ばしたり、機械で読める形にしたりできる。ページのプロセス（WebContent）の行には、描いているタブの番号が付く（`PageProcess` が Web ビューの非公開のプロセス番号を読んでいる。WebKit が変わって引けなくなると `pageProcessIsFound` のテストが落ちる）。番号のないページのプロセスは、どのタブにも結びついていないもの。最後の行に測った実行ファイルが出るので、入れてある版を測っていないか確かめる。

タブを閉じた後や起動した直後に、アプリ本体の起床回数が数十回（毎秒60回を超えることも）に跳ねて、30秒から1分で静まることがある。出るかどうかは回ごとに違う。追ったときは、閉じた後の52秒でアプリ本体が使った CPU は合わせて45ms ほどで、中身は見張りに送った `hanectl stats` の処理と、WebKit のメモリ管理が空いたメモリを返すスレッド（`JavaScriptCore libpas scavenger`）だけだった。アプリのコードやアニメーションは動いていない。起動直後は、外の常駐アプリがアクセシビリティを問い合わせてくる分も乗る（`WindowElements` のコメントにある、`open` で起動すると木ができる件と同じもの）。どちらもアプリからは加減できないので、閉じた直後の段階の起床回数が一度だけ跳ねても、変更の良し悪しとは見なさない。続けて見るなら `--runs 3` の真ん中の値で比べる。追うときは、跳ねたのを見てから記録を付けると始まるまでに数秒から十数秒遅れて山を逃すので、先に `profile.sh record` を回し始めてから操作する。`hanectl` は `dev` などの使い捨ての実体を自動で起こすとき、隣にある `build/Hane.app` を選ぶ（バンドルIDで頼むと `~/Applications` の版が立ち上がるため）。

## 中身まで見る

中身まで見たいときは macOS の道具をそのまま使う。Ad-hoc 署名で Hardened Runtime を付けていないので、`sample`、`vmmap --summary`、`footprint`、`leaks`、`heap` も `xctrace record --template 'Time Profiler' --attach <pid>` も権限なしで刺さる（`bundle.sh` に `--options runtime` を足すとこれらが使えなくなる）。アプリはページの読み込み、タブの選択、閲覧状態と閲覧履歴の書き出し、フィルタリストの準備に区間の印（`Signposts`）を付けていて、Instruments の Points of Interest に出る。書き出すときは `xctrace export --xpath '/trace-toc/run[@number="1"]/data/table[@schema="os-signpost" and @category="PointsOfInterest"]'`。

## profile.sh

`scripts/profile.sh record <秒> [--tab N | --process gpu|networking]` はこの記録から、秒ごとのサンプル数、区間の印、重い関数（アプリ自身のコード、その関数自身、呼んだ先も含む全体）を文字にまとめる。既定ではアプリ本体を記録する。ページのスクリプトや描画が重いときはアプリ本体には出ないので、`--tab N` でそのタブのページのプロセスを記録する（WebKit のプロセスにも権限なしで刺さる）。操作しながら測るときは裏で走らせ、2秒ほど待ってから `hanectl` で操作する。秒ごとの表で山を見つけたら、`scripts/profile.sh summary <trace> <開始秒> <終了秒>` でその時間帯だけを見る。`xctrace` の書き出しは同じ値の2回目から参照で省くので、grep で数えると少なく見える。

## SwiftUI の中で重いとき

SwiftUI の中で重いときは、Time Profiler の関数名がレイアウトの内部ばかりになり、どの画面の部品かは分からない。そのときは部品を一つずつ `Color.clear` などに差し替えて、同じ操作の間のメインスレッドのサンプル数を比べると早い。Instruments の SwiftUI テンプレートは、attach でも起動からでも（get-task-allow を付けても）更新の表が空だったので頼れない。

## 普段使いで起きたことを後から読む

アプリの区間の印は Instruments を付けている間しか拾えないので、普段使いの最中に重かったことは後から読めない。後から読めるのは二つある。

一つは macOS の診断の記録（`/Library/Logs/DiagnosticReports`）。CPU を使いすぎた（`.cpu_resource.diag`）、ディスクに書きすぎた（`Hane_….diag` の `Event: disk writes`）、固まった（`.hang`、`.spin`）ときに、macOS がその間のスタックを付けて勝手に書く。ページのプロセスの分は `com.apple.WebKit.WebContent_…` の名前で出る。どのタブのものかまでは書かれない。

もう一つはアプリ自身の記録（`AppLog`）の notice。たまにしか起きない出来事だけを残している（`Diagnostics` の説明を参照）。閲覧状態の書き出し（大きさ、かかった時間、どのサイトのページの何が変わったか）、閲覧履歴の書き出し（件数、大きさ、かかった時間）、ページのプロセスが終わったとき（サイト）、macOS がメモリの状態を知らせたとき（warning、critical、戻った normal）で、後の二つには生きているページの数とアプリ本体のメモリが付く。どのサイトのページがよく落ちるか、メモリの不足がどれくらいの頻度で来るかを、普段使いの後で読める。notice はディスクに残るので、アプリを起こし直した後でも `/usr/bin/log show --last 1d --predicate 'subsystem == "local.personal.hane" AND process == "Hane"'` で読める（`hanectl app-logs` は今のプロセスの分しか読めない。テストの実行も同じ subsystem で出すので、プロセスの名前でも絞る。zsh では `log` が組み込みの命令に取られるので、置き場ごと書く）。残る期間は記録の量しだいで、数日ほど。
