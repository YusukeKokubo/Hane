// ページを読む・触る命令の説明。Swift 版の ControlHelp に倣う。
export const pageHelp = `
どの命令にも --tab <番号> が付けられる（tabs の番号。省くと選んでいるタブ）。

ページを読む
  snapshot [--limit N]   操作できる要素を番号つきで一覧する。見出しも併せて出る。
                         開いているダイアログやメニューの中身を「（手前の層: …）」の下に先に出し、
                         「（ここからページ）」から残りを出す。名前のない同じ役割の要素が続く所は
                         [4-30] button ""（名前なしが 27 個）のように一行にまとめる。
                         iframe の中（別のオリジンも）は、frame 1、frame 1.2 などの行の下に字下げして続く。
                         番号はページ全体の通しで、どの命令でもそのまま使える
  text [--limit N] [--frame <フレーム>]
                         本文のテキスト。--frame 1.2 のように snapshot のフレームを指すと、その中の本文
  eval [--frame <フレーム>] <JavaScript>
                         式の値、または return した値を JSON で返す
  wait                   読み込みが終わるのを待つ
  wait [--text <文字列>] [--selector <CSSセレクタ>] [--js <式>] [--gone] [--timeout 秒] [--frame <フレーム>]
                         条件が成り立つまで待つ。複数並べるとすべてが成り立つまで。--gone は逆で、消えるまで。
                         --timeout は既定 10 秒、最大 100 秒。時間切れは失敗で、最後に見えた状態を理由に出す
  scroll [down|up|top|bottom|pagedown|pageup|<番号>] [画素]
                         ページをスクロールする。番号なら、その要素を画面の中へ

ページを操作する（番号は直前の snapshot のもの。ページの中で作った事象で、isTrusted は false）
  click <番号>            クリックする。ダイアログやメニューが出たら（手前の層が出た: …）と添える。
                         DOM もフォーカスも変わらなければ、page-click を試すよう添える
  dblclick <番号>         ダブルクリックする
  fill <番号> <文字列>     入力欄に文字列を入れる。select 要素なら選択肢を選ぶ（type <番号> <文字列> も同じ）
  press <キー> [番号]      キーを送る（Enter, Escape, Tab など）。Enter はフォームを送信する

ページへ本物の入力を渡す（isTrusted が true。選択中のタブのページだけ）
  page-click [--right] [--with <修飾>] <番号|x,y>
                         要素の真ん中か、位置 x,y（CSS の画素。ページの左上から）を押して離す。
                         iframe の中の要素は iframe の位置を足して押す。押した位置で事象を受ける要素を返す
                         --with opt や --with cmd+shift で修飾キーを押しながら
  page-hover <番号|x,y>  ポインタをそこへ動かす
  page-wheel <横> <縦> [--count N] [--at <番号|x,y>]
                         トラックパッドの wheel を 16ms おきに N 回（既定 10）送る。量は WheelEvent の
                         deltaX・deltaY の向き（負の横は右へ払う＝戻る）。--at の既定は 100,100。
                         横に払って戻る・進むの確かめに使う（慣性の分は送らない）
  page-key <キー> [キー…]  キーを押して離す。並べると順に送る。a〜z、A〜Z、0〜9、記号、return、escape、
                         tab、space、up、down、left、right、home、end、pageup、pagedown、delete など。
                         修飾は cmd+ ctrl+ opt+ shift+。例: page-key j、page-key g g、page-key shift+return
  page-type <文字列>       英数字と記号、空白、改行を一文字ずつ本物のキーとして打つ。
                         キーで打てない字（日本語など）は続く分をまとめて入れる

記録
  logs [--limit N] [--clear]
                         console 出力、未処理の例外、読み込み失敗（時系列）。
                         console と例外は開発用の実体（HANE_INSTANCE が default 以外）だけ
  requests --reload       記録を始めてページを読み直し、通信が落ち着いたら記録を出す
  requests --start        今から記録する（ページを触った後に requests で読む）
  requests [--stop] [--failed] [--url <部分一致>] [--type <種類,…>] [--limit N] [--json]
                         記録した通信を、始まった順に番号つきで（新しいほう N 件。既定 200）。状態の欄は
                         HTTP の状態か、失敗の名前（広告ブロックで止めたものは ERR_BLOCKED_BY_CLIENT）。
                         別のサイトの iframe の通信も入り、[f1] のように出る。--failed は失敗と 400 以上だけ。
                         --stop で記録を止める（記録は残る）。記録の間は、ブラウザの知らせ（CSP の違反など）も logs に入る
  response <番号> [--save <保存先>] [--limit N]
                         その通信の頼みと応答の頭、中身（記録中だけ）。--save で中身をそのまま書き出す
  cdp <メソッド> [引数の JSON]
                         Chrome DevTools Protocol をそのまま送り、返事を JSON で返す。
                         例: cdp Runtime.evaluate '{"expression":"location.href"}'

窓まわりの画面（タブバーやアドレスバー。Web の画面なので、ページと同じ仕組みで読む）
  ui-snapshot            窓まわりの部品を番号つきで一覧する
  ui-click <番号>         部品をクリックし、窓の様子を返す
  ui-fill <番号> <文字列>  入力欄に文字列を入れる
  type [--replace] <文字列>
                         フォーカスのある入力欄へ本物のキーで打つ。--replace は今の中身を選んでから
`;
