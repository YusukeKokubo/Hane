# Hane（Electron 版）

Swift 版（リポジトリ直下）を置き換えるために作っている Electron 版。普段使いを乗り換えるまでは両方を残し、乗り換えたら Swift 版を消してこちらを直下へ移す。進み具合は `PLAN.md`。

一番の動機は、タブ・組・ブックマークの UI を思いどおりに作ること。WebKit のクセから逃れるために Chromium を選んだ。

## 守ること

- 状態は本体（main）が持つ。窓まわりの画面（`src/ui`、React）は本体から状態の写し（`UiState`）を受けて描き、操作は `UiCommand` で本体へ頼むだけ。画面の側に状態の正本を置かない。
- タブの並びと組は `src/shared/tabs.ts` の `TabStore`（Electron に依らない純粋なクラス）が持つ。並び・選択の決まりはここに書いてテストする。
- 表示していないタブのための処理を足さない。起動で戻したタブは眠らせたまま（履歴だけ）にし、選ばれたときに起こす。
- 依存は増やす前に一度考える。足すなら、自分で書くより明らかに小さく確かになるときだけ。
- コメントと利用者向けの文言は日本語。コメントは「なぜそうしたか」だけを書く。コミットメッセージも日本語。

## コマンド

```sh
npm run build       # esbuild で dist/ にまとめる（1秒かからない）
npm run typecheck   # tsc で型を見る（build は型を見ない）
npm test            # node:test で src/shared の純粋な部分を見る
```

## 動かして確かめる

```sh
export HANE_INSTANCE=dev      # 必ず付ける。付けないと普段使いの実体を操作する
bin/hanectl open example.com  # dev が動いていなければ、この置き場の Electron で起こす
bin/hanectl ui                # 実体、pid、作った時刻、組、タブ
bin/hanectl window-screenshot /path/to/x.png   # 窓まわり＋ページを撮って Read で見る
bin/hanectl help
bin/hanectl quit              # ビルドし直したら quit してから触る（ui の作った時刻で確かめる）
```

データは `~/Library/Application Support/Hane Electron/`（dev などは `instances/<名前>/` の下）。

## 構成

- `src/shared` — Electron に依らない部分。`tabs.ts`（タブと組）、`address.ts`（アドレスバーの入力の解釈）、`protocol.ts`（本体と画面の受け渡し）、`paths.ts`（実体ごとの置き場）。
- `src/main` — 本体。`index.ts`（入口、窓の保存と復元）、`window.ts`（窓一枚。画面を窓いっぱいに敷き、選んでいるタブのページを画面が知らせた枠 `pageRect` に重ねる。一覧などページに重なるものを出す間は `overlay` で画面を手前に出す）、`page.ts`（`WebContentsView` 一つ）、`menu.ts`、`control.ts`（hanectl の命令）。
- `src/main/control/` — hanectl のページ命令。`pageCommands.ts`（命令の振り分けと中身）、`frames.ts`（iframe をたどってスクリプトを走らせる）、`scripts.ts`（Swift 版の PageScripts から移したページ内スクリプト）、`input.ts` と `keys.ts`（本物の入力）、`log.ts`、`requests.ts`、`args.ts`、`help.ts`。純粋な部分は test/control.test.ts。
- `src/preload/ui.ts` — 画面に `window.hane`（send と onEvent）だけを渡す。
- `src/ui` — 窓まわりの画面。
- `src/hanectl` — 命令を送るだけの CLI。
