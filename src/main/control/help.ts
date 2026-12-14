// ページを読む・触る命令の説明。読むのも押すのも CDP（Chromium の DevTools Protocol）で行う。
export const pageHelp = `
どの命令にも --tab <番号|名札> が付けられる（tabs の番号か、行の終わりの @… の名札。省くと選んでいるタブ）。
番号は並びが変わるとずれるので、自分で開いたタブは名札で指すと取り違えない。眠っているタブには使えない。
読むだけの命令（snapshot・text・find-text・eval・wait・logs・requests・response）は、名札なら今の組にないタブにも届く。
--tab を省いた命令は、前の命令の後に選んでいるタブが変わっていれば（持ち主が切り替えたなど）、何もせずに断る。
同じ命令を送り直すと今選んでいるタブに効く。
ページが開いた小窓は --tab popup-1 のように tabs に出る名前で指す（logs・requests・response・emulate・dialog・trace・profiler・coverage・heap・route・init-script・logpoint・record・state は使えない）。
どの命令も --stdin を付けると、標準入力の中身を最後の引数にする（長い JavaScript や文章を、シェルの引用なしで渡せる）。
例: hanectl eval --stdin < a.js、hanectl fill 3 --stdin < 本文.txt
本物の入力（click・check・hover・drag・press・type・wheel・mouse・key）と screenshot・record は、窓に出ているタブにだけ効く。

ページを読む
  snapshot [--limit N] [--role <役割>] [--name <部分一致>] [--in <CSSセレクタ>]
                         操作できる要素を番号つきで一覧する（Chromium のアクセシビリティツリーから。
                         shadow DOM の中も出る）。見出しも併せて出る。開いているダイアログやメニューの中身を
                         「（手前の層: …）」の下に先に出し、「（ここからページ）」から残りを出す。
                         名前のない同じ役割の要素が続く所は [4-30] gridcell ""（名前なしが 27 個）のように一行にまとめる。
                         iframe の中（別のサイトも）は、frame 1、frame 1.2 などの行の下に字下げして続く。
                         同じ役割と名前の要素が並ぶ所は、[3] button "削除" （行: りんご）のように、いちばん近い行や項目の
                         地の文を添える。--role button や --name 保存 で絞ると、当てはまる行だけを出す（番号は絞らないときと同じ）。
                         --in form や --in '#main' は、主フレームでセレクタに当たる最初の要素の中（中の見出しと iframe も）だけを出す。
                         番号はページ全体の通しで、ページが移るか次の snapshot を取るまで使える
  snapshot --diff [--across] [--limit N]
                         前に（絞らずに）取った snapshot と比べ、足された行（+ 今の番号つき）と消えた行（-）だけを出す。
                         押した後に何が出て何が消えたかを、一覧を読み直さずに知るのに使う。番号は振り直す。
                         前の snapshot がないか、その後にページが移っていれば、全部を出す。
                         --across はページが移っていても比べる（二つの URL を比べる。
                         例: hanectl batch 'open a.example/x' snapshot 'open b.example/x' 'snapshot --diff --across'）
  inspect <番号> [--css] [--listeners] [--style <名前,…|all>] [--limit N]
                         要素のタグと属性、文字、値、箱の位置（ページの左上から CSS の画素）、表示範囲の中か、
                         覆われているか、disabled・checked・フォーカス、主な計算後のスタイル、outerHTML（既定 2000 字まで）。
                         --style color,display で出すスタイルを選ぶ（all で全部）。--css は当たっている CSS のルールを、
                         勝つほうから、ファイルと行つきで（ブラウザの既定のルールは数だけ）。
                         --listeners はその要素と祖先（document と window も）のイベントリスナーを、種類と場所（URL:行:列。
                         logpoint にそのまま渡せる）で出す。祖先は押す・打つ・入れるに関わるものだけ。押しても何も起きないときに、
                         誰が受けているかを調べるのに使う
  text [--limit N] [--frame <フレーム>] [--grep <語>]
                         本文のテキスト。--frame 1.2 のように snapshot のフレームを指すと、その中の本文。
                         --grep は、その語を含む行だけを行番号つきで（大文字と小文字は区別しない）
  find-text [--limit N] [--frame <フレーム>] <字>
                         本文からその字を探し、当たった字の真ん中の位置 x,y（click x,y にそのまま渡せる）と、
                         字を持つ要素の一行を返す（既定は 20 個まで）。snapshot に出ない字（contenteditable の中など）を押すときに使う
  eval [--frame <フレーム>] <JavaScript>
                         式の値、または return した値を JSON で返す（ページの CSP に邪魔されない）
  wait                   読み込みが終わるのを待つ
  wait [--text <文字列>] [--selector <CSSセレクタ>] [--js <式>] [--url <パターン>] [--idle] [--gone] [--timeout 秒] [--frame <フレーム>]
                         条件が成り立つまで待つ。複数並べるとすべてが成り立つまで。--gone は逆で、消えるまで。
                         --url は主フレームのアドレス（* を含めば glob、なければ部分一致。例: --url '*/done*'）。
                         --idle は読み込みが終わり、通信が 500ms 途切れるまで（EventSource と WebSocket は数えない）。
                         click・press・fill などの間に始まった通信は数えるが、open などの読み込みの間に始まって
                         読み込みの後まで続く通信は数えられない。
                         --timeout は既定 10 秒、最大 100 秒。読み込みの途中でも、中の枠が読み込み中でも確かめる。
                         時間切れは失敗で、最後に見えた状態と、操作できる要素の数・本文の字数・読み込みの様子を出す
  wait --ms <ミリ秒>        決まった時間だけ待つ（batch の中で、アニメーションが終わるのを待つなど）。ほかの条件とは一緒に使えない
  wait --download [--timeout 秒]
                         まだ受け取っていないダウンロードが終わるのを待ち、保存先を返す（始まっていなければ始まるのも待つ。
                         --timeout の既定は 30 秒）。click の返事に「ダウンロードが始まった」と出たら使う。一覧は downloads
  scroll [down|up|left|right|top|bottom|pagedown|pageup|<番号>] [画素] [--in <番号>]
                         ページをスクロールする。番号なら、その要素を画面の中へ。--in はその要素か、いちばん近い
                         スクロールできる祖先（一覧やダイアログの中など）を動かす。返事に動かした要素と、今の位置と一番端の位置
  screenshot [--full] [--on <番号>] [--hidpi] [--annotate] [--compare <前の画像>] [--quality N] <保存先>
                         見えている所を PNG で撮る。保存先が .jpg・.webp なら、その形式で撮る（--quality は 1〜100、既定 80。
                         PNG より小さく、読み込ませる画像を軽くできる。--compare は PNG だけ）。--full はページの下まで全部、--on はその要素だけ。
                         CSS の画素で撮るので、画像の中の位置をそのまま click x,y に渡せる。
                         --hidpi は端末の画素（Retina で 2 倍）で細かく撮る。返事に撮れた大きさと画素の単位が出る。
                         --annotate は見えている要素を枠で囲み、直前の snapshot の番号を描く（取っていなければ取る。
                         撮る間だけページに層を足す）。--compare は前に撮った画像と画素で比べ、違う画素の数と範囲を返し、
                         違う所を赤く塗った画像を <保存先>.diff.png に書く
  record start <保存先のフォルダ> [--max-width 画素] | record stop
                         画面が変わるたびの絵を frame-00001.jpg から JPEG で書き出す（既定の幅 1280。1500 枚まで）。
                         止めると、ffmpeg があれば動画（record.mp4）と、間を空けて選んだ 12 枚を並べた一覧の画像（sheet.jpg）も作る。
                         操作の途中の見た目（アニメーションや一瞬出る表示）を後から確かめるのに使う
  a11y [--in <CSSセレクタ>] [--tags <タグ,…>] [--frame <フレーム>] [--limit N]
                         axe-core でアクセシビリティの違反を調べ、重い順にルールと要素（CSS セレクタ、HTML、直し方）を出す。
                         --in はその要素の中だけ、--tags は wcag2a,wcag2aa,best-practice などのタグのルールだけ。
                         --limit はルールごとに出す要素の数（既定 5）。iframe の中は調べないので、--frame で指して別に走らせる

cookie と保存データ（選んでいるページのもの）
  cookies [list|set <名前> <値> [--domain d] [--path p] [--http-only] [--secure] [--same-site lax|strict|none] [--expires <秒後>]|delete <名前>|clear]
                         ページに送られる cookie を一覧する（値は 60 字まで）・足す・消す。HttpOnly も読み書きできる
  storage local|session [get <鍵>|set <鍵> <値>|delete <鍵>|clear]
                         主フレームの localStorage・sessionStorage を一覧する（値は 200 字まで）・読む・書く・消す
  storage indexeddb [<データベース> [<object store>]] [--limit N]
                         主フレームの IndexedDB のデータベースの一覧、その中の object store（件数、keyPath、index）、
                         中身（鍵 = 値を JSON で。既定 20 件）。読むだけ
  storage cache [<名前>] [--limit N]
                         Cache Storage（Service Worker が使うもの）のキャッシュの一覧と、中の URL・状態・型（既定 20 件）
  state save <保存先> | state load <ファイル>
                         ログインの状態（ページのサイトの cookie を、サブドメインの分も含めて全部と、ページの origin の
                         localStorage）を JSON に書き出す・読み込む。普段使いの実体でログインしたサイトを、開発用の実体で
                         確かめるのに使う（例: HANE_INSTANCE=default hanectl state save /tmp/s.json の後、dev で state load）。
                         ファイルには鍵が入るので持ち主だけが読める形で書き、使い終えたら消す。load は開発用の実体だけで、
                         origin のページを開いて localStorage を入れ、保存したときのページを開く

ページを操作する（番号は直前の snapshot のもの。触る前に役割と名前を引き直し、snapshot のときと違えば断る）
  要素を番号で指す所（click・hover・drag・fill・choose・upload・scroll・inspect・press --on・type --on・screenshot --on）は、
  番号の代わりに次の書き方でも指せる（snapshot を取らずに済む）。一つに決まらなければ断り、当てはまる要素を並べる。
    css=<セレクタ>             主フレームでセレクタに当たる要素（見えているものが一つなら、それ）。例: click 'css=#save'
    text=<名前>                操作できる要素（snapshot に出るもの。iframe の中も）を名前で。同じ名前を先に、
                               なければ部分一致（大文字と小文字、空白の違いは見ない）。text='"保存"' のように引用符でくくると同じ名前だけ。
                               二つ以上当たると番号を振って並べるので、続けてその番号で指せる
    role=<役割>[name=<名前>]   役割（snapshot の行の役割）と名前で。例: click 'role=button[name=保存]'、fill 'role=textbox[name="メール"]' a@b.jp
  click [--double] [--right] [--with <修飾>] <番号|x,y|--name <名前> [--role <役割>]>
                         番号の代わりに css=…・text=…・role=… でも指せる（書き方は help の「ページを操作する」の頭）。
                         要素の真ん中か、位置 x,y（CSS の画素。ページの左上から）を本物のマウスで押す。
                         iframe の中（別のサイトも）も押せる。ほかの要素に覆われていれば、手前の要素が受けると添える。
                         --name は snapshot を取り直し、その名前（丸ごと一致、なければ部分一致）の要素を押す。
                         当てはまるのが一つでなければ押さずに候補を出す。入力で要素が増えて番号がずれるときに使う。
                         マウスを載せたときだけ出る要素も押せるよう、先にポインタを載せて一拍おいてから押す。
                         ダイアログやメニューが出たら（手前の層が出た: …）、何も変わらなければそう添え、
                         visibility: hidden や pointer-events: none など、押せなかったわけが分かれば併せて出す。
                         --with opt や --with cmd+shift で修飾キーを押しながら。
                         裏のタブでは、番号の要素にページの中で作った click を送る（isTrusted は false）
  check <番号> | uncheck <番号>
                         チェックボックス・ラジオ・スイッチ（aria-checked・aria-pressed）が違う状態のときだけ押し、
                         押した後にその状態になったかを確かめる（すでにそうなら押さない）
  choose <番号> <名前>     一覧（combobox やメニューのボタン）を押して開き、名前の項目を押す。名前は同じものを先に、
                         なければ部分一致で探す。開くと番号が振り直されるので、前の snapshot の番号で項目を押さずにこれを使う。
                         select 要素は開かずに選ぶ。見つからないか一つに決まらなければ、項目を新しい番号で並べて断る
  hover <番号|x,y>        ポインタをそこへ動かす
  drag <番号|x,y> <番号|x,y>
                         押したまま元から先へ動かして離す。HTML5 のドラッグ＆ドロップも落とせる
  fill <番号|--name <名前> [--role <役割>]> <文字列>
                         入力欄に文字列を入れる（値を入れて input と change を起こす）。select 要素なら選択肢を選ぶ
  fill <番号>=<文字列>…    複数の欄にまとめて入れる。例: fill 3=山田 5='東京都 港区' 7=
  upload <番号> <ファイル>…
                         ファイルを選ぶ欄（input type=file）にファイルを入れる。絶対パスで指す。
                         欄を click すると OS の選ぶ窓が出て触れなくなるので、押さずにこれを使う
  dialog [accept|dismiss]
                         ページが出した alert / confirm に答える（accept は OK、dismiss はキャンセル）。何も指さなければ今の様子。
                         答えるまでページは止まっていて、ほかの命令は「ダイアログが出ている」と断る。
                         click などの最中に出たら、その命令はすぐ返って文面を知らせる
  press [--on <番号>] <キー> [キー…]
                         キーを押して離す。並べると順に送る。--on はその要素にフォーカスしてから。
                         a〜z、A〜Z、0〜9、記号、return、escape、tab、space、up、down、left、right、home、end、
                         pageup、pagedown、delete など。修飾は cmd+ ctrl+ opt+ shift+。
                         cmd+a・c・x・v・z、cmd+shift+z、cmd+←→↑↓（行や文書の端へ）、opt+←→↑↓（語や段落）、
                         shift を足した選択、cmd+delete・opt+delete は、本物のキーと同じ編集の命令として効く。
                         例: press g g、press --on 3 cmd+a delete
  type [--on <番号>] <文字列>
                         英数字と記号、空白、改行を一文字ずつ本物のキーとして打ち、打ち終えてから返る。改行は return を押す。
                         キーで打てない字（日本語など）は続く分をまとめて入れる。キーは一つ 35ms ほどかかるので 2000 個まで。
                         打つ間はページのキー操作（x でタブを閉じるなど）を止める。入力欄からフォーカスが外れた、
                         hanectl が答えを待たずに終わった（時間切れ、Ctrl-C）ときは、そこで止めて送った文字数を返す（activity にも残る）
  paste [--on <番号>] <文字列> | paste [--on <番号>] --file <ファイル>
                         OS のクリップボードを通して一度に貼る（cmd+v）。ページには本物の paste イベントが届き、
                         bracketed paste に対応したシェル（bash 5.1 以降など）では、改行を含んでも一行ずつは走らない。長い文字列やファイルはこちら。
                         クリップボードは持ち主のものと共有なので、貼ったら元の中身に戻す
  mouse move <番号|x,y> | mouse down [<番号|x,y>] [--right] | mouse up [<番号|x,y>] [--right]
                         マウスを動かす・押す・離すを別々に送る（長押し、押したまま何度かに分けて動かす、など）。
                         押している間の move はボタンを押したまま動く。位置を省くと、前の位置のまま押す・離す
  key down <キー> | key up <キー>
                         キーを押したまま・離す（キーの書き方は press と同じ。shift・cmd・opt・ctrl も指せる）。
                         押したままの修飾キーは、離すまで続く mouse と key に効く（click には効かないので click --with を使う）
  wheel <横> <縦> [--count N] [--at <番号|x,y>]
                         トラックパッドの wheel を 16ms おきに N 回（既定 10）送る。量は WheelEvent の
                         deltaX・deltaY の向き（負の横は右へ払う＝戻る）。--at の既定は 100,100。
                         横に払って戻る・進むの確かめに使う（慣性の分は送らない）

真似る・差し替える（している間は CDP を付けたまま。タブを閉じるか --reset・unroute・init-script --clear で戻る）
  emulate [--dark|--light] [--device iphone|android|ipad] [--size <幅>x<高さ>] [--mobile]
          [--offline|--slow|--net slow-3g|fast-3g|slow-4g|fast-4g] [--cpu <倍>]
          [--ua <文字列>] [--geo <緯度>,<経度>] [--headers <JSON>] [--reduced-motion]
          [--timezone <IANA の名前>] [--locale <言語タグ>] [--reset]
                         外観、端末（--device は大きさ・画素の倍率・タッチ・User-Agent をまとめて。--size・--ua を併せて
                         指せばそちらを使う）、画面の大きさ（--mobile はタッチも）、回線（--slow は 400ms・400kbps、
                         --net は DevTools の同じ名前の設定と同じ値）、
                         CPU の遅さ、User-Agent、位置、通信に足す頭（{"名前":"値"}）、動きを減らす設定、
                         タイムゾーン（例: America/New_York。Date と Intl に効く）、言語（例: en-US。Intl、navigator.language、Accept-Language に効く）を真似る。
                         重ねて指せる。何も指さなければ今の様子。位置を読ませるには permission で geolocation を許しておく
  route [<パターン> [--type <種類,…>] (--abort | [--status N] [--body <文字列> | --file <ファイル>] [--content-type <型>])]
                         --type は通信の種類（script、image、stylesheet、font、fetch、xhr、document など。requests の種類の欄と同じ）で絞る。
                         例: route '*' --type image,font --abort。パターンに当たる通信を止める（--abort。ERR_BLOCKED_BY_CLIENT になる）か、決めた中身で答える
                         （--status の既定は 200、型は中身から推す）。パターンは * を含めば glob、なければ URL の部分一致。
                         別のサイトの iframe の通信にも効く。決まりがある間は、すべての通信が本体を通る。
                         何も指さなければ今の決まりと当たった回数
  unroute [<パターン>]     決まりを外す（省くと全部）
  init-script [<JavaScript>] [--clear]
                         次の読み込みから、ページのスクリプトより先に走らせる JS を登録する（Date や fetch の差し替え、
                         window.onerror で例外を拾うなど）。重ねて登録でき、何も指さなければ一覧。主フレームと同じサイトの
                         iframe に効き、別のサイトの iframe には効かない。--clear で全部外す

記録（logs・inspect・profiler・trace・logpoint の返事に出るスクリプトの場所 URL:行:列 には、ソースマップが
見つかれば「 → src/app.ts:12:5」のように元のファイルと行を書き添える。logpoint に渡すのは → の前の場所）
  logs [--limit N] [--clear]
                         console 出力、未処理の例外、読み込み失敗（時系列）。例外には呼び出し元（at …）を 12 段まで添える
                         （Error でないものを throw したときは添えられない）。
                         console と例外は開発用の実体（HANE_INSTANCE が default 以外）だけ。
                         後ろに DevTools の Issues（CSP の違反、mixed content、cookie が送られないわけ、label のない入力欄など）を続ける
  requests --reload       記録を始めてページを読み直し、通信が落ち着いたら記録を出す
  requests --start        今から記録する（ページを触った後に requests で読む）
  requests [--stop] [--failed] [--url <部分一致>] [--type <種類,…>] [--limit N] [--json]
                         記録した通信を、始まった順に番号つきで（新しいほう N 件。既定 200）。状態の欄は
                         HTTP の状態か、失敗の名前（広告ブロックで止めたものは ERR_BLOCKED_BY_CLIENT）。
                         別のサイトの iframe の通信も入り、[f1] のように出る。--failed は失敗と 400 以上だけ。
                         --stop で記録を止める（記録は残る）。記録の間は、ブラウザの知らせ（CSP の違反など）も logs に入る。
                         WebSocket は種類が websocket の行で出る（--type websocket で絞れる。送り受けしたフレームは response <番号>）
  requests --har <保存先> [--failed] [--url <部分一致>] [--type <種類,…>]
                         記録を HAR で書き出す（応答の中身は入れない）
  response <番号> [--save <保存先>] [--limit N]
                         その通信の頼みと応答の頭、中身（記録中だけ）。--save で中身をそのまま書き出す。
                         WebSocket（requests の種類が websocket）なら、送り受けしたフレームを新しいほう 50 個（--limit で変える）
  trace --reload [--save <保存先>]
                         パフォーマンスを記録しながら読み直し、読み終えて 1 秒で止めて要約する（FCP・LCP・CLS、
                         LCP の要素とその内訳（最初の 1 バイトまで・画像を読み始めるまで・画像の読み込み・描画まで）、
                         FCP より前に描画を止めた CSS とスクリプト、
                         文書（HTML）の取得の内訳（リダイレクト・DNS・接続・TLS・サーバーの応答待ち、転送量と圧縮）、
                         レイアウトのずれ（CLS）の大きいものとずれた要素、
                         ページのメインスレッドが種類ごとに働いた時間、50ms を超えたタスクとその中身、スクリプトの URL ごとの時間、
                         ホストごとの通信の数・転送量・スクリプトの時間（よそのサイトの重さを見る）。
                         --save で DevTools の Performance に読み込める JSON を書き出す
  trace start | trace stop [--save <保存先>]
                         記録を始める・止めて要約する（その間にページを触って重さを測る）。触った操作（押す・打つ）があれば、
                         INP（操作から次の描画までの最長）と、長い操作 5 つの内訳（入力の待ち・処理・描画まで）と要素を出す
  profiler --reload | profiler start | profiler stop [--save <保存先>]
                         主フレームのプロセスの JS を 0.1ms おきに標本を取って記録し、自分の時間が長い関数（呼んだ先も含む時間、
                         場所は URL:行:列）と URL ごとの時間を出す。--save で .cpuprofile を書き出す（DevTools に読み込める）。
                         trace より軽く、どの関数が重いかまで分かる
  coverage --reload | coverage start | coverage stop [--limit N]
                         記録の間に使われなかった JS と CSS の量を、ファイルごとに多い順に出す（主フレームのプロセスの分だけ）。
                         記録の前に走った JS は数えにくいので、読み込みの分は --reload で測る
  heap <保存先> [--compare <前の保存先>]
                         主フレームのプロセスの JS ヒープのスナップショットを書き出し（DevTools の Memory に読み込める）、
                         型ごとの数と大きさ、文書から外れた DOM の数を要約する。--compare は前に撮ったものと、
                         型ごとの数と大きさで比べ、増えたものを出す（操作を何度か繰り返して、減らずに増えるものを探す）
  logpoint [<URL の部分>:<行>[:<列>] <式>] [--clear]
                         スクリプトのその行を通るたびに、ページを止めずに式の値を logs に出す（DevTools のログポイント）。
                         行と列は 1 から数える（圧縮したスクリプトは列も指す）。式は , で区切ると並べて出し、その行の変数も読める。
                         式が例外を投げると、その誤りを出す。読み直しても残り、まだ読み込まれていないスクリプトにも効く。
                         付けたときにつながっている別のサイトの iframe にも効く。何も指さなければ一覧。--clear で全部外す。
                         開発用の実体だけ。例: logpoint app.js:42 'user.id, items.length'
  cdp [--frame <フレーム>] <メソッド> [引数の JSON]
                         Chrome DevTools Protocol をそのまま送り、返事を JSON で返す。--frame はそのフレームを
                         描くプロセスの session へ（同じサイトの iframe なら主フレームと同じ session）。例: cdp Runtime.evaluate '{"expression":"location.href"}'

窓まわりの画面（タブバーやアドレスバー。Web の画面なので、ページと同じ仕組みで読んで触る）
  ui-snapshot             窓まわりの部品を番号つきで一覧する
  ui-click <番号|x,y>      部品を本物のマウスで押し、窓の様子を返す（ui-hover も同じ形）
  ui-fill <番号> <文字列>  入力欄に文字列を入れる
  ui-press <キー>…        フォーカスのある部品へキーを送る
  ui-type [--replace] [--on <番号>] <文字列>
                         フォーカスのある入力欄へ本物のキーで打つ。--replace は今の中身を選んでから

開発用の実体だけ
  HANE_HEADLESS=1 で起こすと、窓を見せずに動かす（透明でマウスも素通しの窓。Dock にも出ない）。
  ページは見えているものとして描かれるので、本物の入力も撮影も普段どおり効く。
  HANE_CDP_PORT=9222 で起こすと、remote debugging の口が開き、chrome-devtools MCP や
  Playwright（connectOverCDP）からつなげる。普段使いの実体では開けない
`;

/** 説明の行の頭（`  back | forward | reload  …`）から命令の名前を引く。 */
function namesOf(line: string): string[] {
  const head = /^  (\S.*?)(?:\s{2,}|$)/.exec(line)?.[1];
  return head ? head.split(' | ').map((part) => part.split(' ')[0]!) : [];
}

/** 一つの命令の説明だけを抜く。続きの行（深い字下げ）も含める。なければ undefined。 */
export function helpFor(full: string, name: string): string | undefined {
  const out: string[] = [];
  let taking = false;
  for (const line of full.split('\n')) {
    if (/^  \S/.test(line)) taking = namesOf(line).includes(name);
    else if (!/^\s{3,}\S/.test(line)) taking = false;
    if (taking) out.push(line);
  }
  return out.length > 0 ? out.join('\n') : undefined;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** 打ち間違いに近い命令の名前。知らない命令に全文を返さずに済ませるため。 */
export function nearCommands(full: string, name: string): string[] {
  const names = [...new Set(full.split('\n').flatMap(namesOf))].filter((n) => /^[a-z][a-z-]*$/.test(n));
  return names.filter((n) => n.includes(name) || name.includes(n) || distance(n, name) <= 2).slice(0, 6);
}
