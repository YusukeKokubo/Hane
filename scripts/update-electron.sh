#!/bin/sh
# Electron（Chromium）を npm の latest に追従させる。scripts/update-agent.sh で launchd に載せ、1 時間おきに回す。
# 新しい版が出ていたら、main の写しの作業ツリーで上げて型・テスト・起動を確かめ、main にコミットして push し、
# 普段使いの Hane が終わるのを待って ~/Applications のものを入れ替える。
#   --force  版が同じでも作り直して入れ替える（仕組みの確かめ用）
set -eu
REPO="$(cd "$(dirname "$0")/.." && pwd)"
# 手元の作業ツリーには作りかけの変更があるので、それを普段使いに入れないよう、main の写しで組む。
WORKTREE="$HOME/Library/Caches/hane-electron-update"
APP="$HOME/Applications/Hane.app"
# 通らなかった版を覚えておき、同じ版で毎時間作り直して知らせ続けないようにする。
FAILED="$HOME/Library/Caches/hane-electron-update.failed"
# 用意ができて Hane の終了を待っている間、その版を書いておく。「Hane について」が読む。
READY="$HOME/Library/Caches/hane-electron-update.ready"
# 待っている途中で Mac の電源が落ちるなどして残ったものは、もう待っていないので消す。
rm -f "$READY"
# 通し確認の出力。落ちたときに、どのテストで落ちたかを見る。毎回上書きする。
E2E_LOG="$HOME/Library/Logs/hane-electron-update-e2e.log"
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

log() { echo "$(date '+%F %T') $*"; }
notify() { osascript -e "display notification \"$2\" with title \"$1\"" >/dev/null 2>&1 || true; }
# 閉じて眠っている Mac も、保守のために画面を点けずに短く起きる（DarkWake）。その間も launchd はこれを回すが、
# 全画面や窓の切り替えが効かず、途中でまた眠るので、通し確認が Electron と関係なく落ちる。
screen_off() {
    state="$(pmset -g systemstate 2>/dev/null)" || return 1
    case "$state" in
    *Graphics*) return 1 ;;
    *Capabilities*) return 0 ;;
    *) return 1 ;; # 読めない形なら、更新が止まったままにならないよう回す
    esac
}
last_sleep() { sysctl -n kern.sleeptime 2>/dev/null || true; }
# 入れて確かめる間だけ、始める前の値を入れておく。
slept_before=""
fail() {
    # 途中で眠ったあとの失敗は版のせいにせず、次の回にやり直す。
    if [ -n "$slept_before" ] && [ "$(last_sleep)" != "$slept_before" ]; then
        log "途中で Mac が眠ったので次の回にやり直す: $*"
        exit 0
    fi
    log "失敗: $*"
    [ -n "${latest:-}" ] && echo "$latest" >"$FAILED"
    notify "Hane の更新に失敗" "$* （~/Library/Logs/hane-electron-update.log）"
    exit 1
}

# このスクリプトのコミットを GitHub に送る。手元にだけ残すと、main を origin/main にそろえ直したときに外れてしまう。
# 公開リポジトリなので、手で足した未 push のコミットが混じっているときは勝手に送らない。
# 送れなければ、わけを push_problem に入れて 1 を返す（次の回にまた試す）。
push_main() {
    push_problem=""
    # 確かめたあとに足されたコミットまで送らないよう、ここで見た main だけを送る。
    tip="$(git -C "$REPO" rev-parse main)"
    [ -n "$(git -C "$REPO" rev-list "origin/main..$tip")" ] || return 0
    git -C "$REPO" fetch --quiet origin main 2>/dev/null || { push_problem="GitHub につながらなかった"; return 1; }
    if ! git -C "$REPO" merge-base --is-ancestor origin/main "$tip"; then
        push_problem="GitHub の main に手元にないコミットがある"
        return 1
    fi
    if git -C "$REPO" log --format=%s "origin/main..$tip" | grep -qv '（update-electron.sh）$'; then
        push_problem="手で足した未 push のコミットがある"
        return 1
    fi
    # launchd からは入力に答えられないので、認証を聞かれたら待たずに失敗させる。
    GIT_TERMINAL_PROMPT=0 git -C "$REPO" push --quiet origin "$tip:refs/heads/main" 2>/dev/null || { push_problem="git push が通らなかった"; return 1; }
    log "main を push した"
}

# 依存を入れるときは、対話のシェルと同じく Aikido safe-chain を通す（入れる包みに悪いものが紛れていないか見る）。
NPM=npm
command -v aikido-npm >/dev/null 2>&1 && NPM=aikido-npm

latest="$(npm view electron@latest version)" || fail "npm から最新の版を引けなかった"
installed="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' \
    "$APP/Contents/Frameworks/Electron Framework.framework/Resources/Info.plist" 2>/dev/null || echo なし)"
# リポジトリが固めている版も見る。入れ替えだけ済んで main へのコミットを見送ったまま止まると、
# 手で bundle.sh --install したときに古い版へ戻ってしまう。
locked="$(node -p "require('$REPO/package-lock.json').packages['node_modules/electron'].version")"
# 前の回に送れなかったコミットがあれば送る。まだ送れなくても、知らせは済んでいるので黙って進む。
push_main || true
if [ "$FORCE" = 0 ]; then
    [ "$latest" = "$installed" ] && [ "$latest" = "$locked" ] && exit 0
    [ "$latest" = "$(cat "$FAILED" 2>/dev/null)" ] && exit 0
fi
if [ "$FORCE" = 0 ] && screen_off; then
    log "electron@$latest が出ているが、画面が消えているので次の回にする"
    exit 0
fi
log "入っている版 ${installed}、main の版 ${locked}、最新 $latest"

if git -C "$REPO" diff --quiet HEAD -- package.json package-lock.json; then :; else
    fail "手元で package.json か package-lock.json を変えている最中なので見送った"
fi
base="$(git -C "$REPO" rev-parse main)"

if [ ! -d "$WORKTREE" ]; then
    git -C "$REPO" worktree add --detach "$WORKTREE" "$base" >/dev/null || fail "作業ツリーを作れなかった"
fi
git -C "$WORKTREE" checkout --quiet --force --detach "$base" || fail "作業ツリーを main にそろえられなかった"
cd "$WORKTREE"

# 入れて確かめる間は、放っておいても眠らないようにする（蓋を閉じれば眠る）。
# 確認が固まったときに点けっぱなしにならないよう、1 時間で切る。
slept_before="$(last_sleep)"
caffeinate -di -t 3600 &
awake=$!
trap 'kill "$awake" 2>/dev/null || true' EXIT

$NPM ci --no-audit --no-fund >/dev/null || fail "npm ci が通らなかった"
$NPM install --save-dev --no-audit --no-fund "electron@$latest" >/dev/null || fail "electron@$latest を入れられなかった"
# allowScripts で Electron 本体の取り込みが止まるので、手で取ってくる。
node node_modules/electron/install.js || fail "Electron 本体を取ってこられなかった"

npm run typecheck >/dev/null || fail "electron@$latest で型が通らなかった"
npm test >/dev/null 2>&1 || fail "electron@$latest でテストが通らなかった"
# メジャー版が上がると API の振る舞いが変わることがあるので、使い捨ての実体を通しで動かして確かめる（build も中でする）。
HANE_E2E_INSTANCE=update-check npm run e2e >"$E2E_LOG" 2>&1 \
    || fail "electron@$latest で通し確認（npm run e2e）が通らなかった（出力は ~/Library/Logs/hane-electron-update-e2e.log）"
log "electron@$latest で型・テスト・通し確認が通った"
# このあと Hane が終わるのを何日も待つことがあるので、眠れるように戻す。
kill "$awake" 2>/dev/null || true
trap - EXIT
slept_before=""

# main がこの間に依存を変えていたら、そちらを潰さないようにコミットは次の回へ回す。
if ! git diff --quiet -- package.json package-lock.json; then
    if git -C "$REPO" diff --quiet "$base" HEAD -- package.json package-lock.json \
        && git -C "$REPO" diff --quiet HEAD -- package.json package-lock.json \
        && [ "$(git -C "$REPO" branch --show-current)" = main ]; then
        cp package.json package-lock.json "$REPO/"
        git -C "$REPO" commit --quiet -m "Electron を $latest に上げる（update-electron.sh）" \
            -- package.json package-lock.json || fail "main にコミットできなかった"
        (cd "$REPO" && $NPM install --no-audit --no-fund >/dev/null && node node_modules/electron/install.js) \
            || log "手元の node_modules をそろえられなかった（npm install を手で回す）"
        log "main にコミットした"
        if ! push_main; then
            log "push は見送った: $push_problem"
            notify "Hane の更新" "Electron $latest のコミットを push できなかった（${push_problem}）"
        fi
    else
        log "main の依存がこの間に変わったか main 以外を開いているので、コミットは見送った（入れ替えはする）"
    fi
fi

if [ "$installed" = "$latest" ] && [ "$FORCE" = 0 ]; then
    rm -f "$FAILED"
    exit 0
fi
# 動いている最中に入れ替えると、後から起こすレンダラーなどが別の版になって落ちるので、終わるのを待つ。
running() { pgrep -f "^$APP/Contents/MacOS/Hane" >/dev/null; }
if running; then
    notify "Hane の更新" "Chromium（Electron ${latest}）を用意した。Hane を終えると入れ替わる"
    log "終わるのを待つ"
    echo "$latest" >"$READY"
    trap 'rm -f "$READY"' EXIT
    while running; do sleep 5; done
    # 待つ間（何日にもなる）に手で bundle.sh --install していれば、それは新しい main から組んだもの。
    # ここで組むのは待ち始めた頃の main の写しなので、入れると手で入れた直しを古い版へ戻してしまう。
    now="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' \
        "$APP/Contents/Frameworks/Electron Framework.framework/Resources/Info.plist" 2>/dev/null || echo なし)"
    if [ "$now" = "$latest" ]; then
        rm -f "$FAILED"
        log "待つ間に electron@$latest が入っていたので入れ替えない"
        exit 0
    fi
    # 待つ間に main が先へ進んでいれば、そちらで入った直しを戻さないよう今の main から組む。
    # main の Electron がまだ上がっていない（コミットを見送った）ときは、上げた写しのまま組む。
    head="$(git -C "$REPO" rev-parse main)"
    head_electron="$(git -C "$REPO" show "$head:package-lock.json" \
        | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).packages['node_modules/electron'].version")"
    if [ "$head" != "$base" ] && [ "$head_electron" = "$latest" ]; then
        log "待つ間に main が進んだので、$(git -C "$REPO" rev-parse --short main) から組み直す"
        git checkout --quiet --force --detach "$head" || fail "作業ツリーを今の main にそろえられなかった"
        $NPM ci --no-audit --no-fund >/dev/null || fail "今の main で npm ci が通らなかった"
        node node_modules/electron/install.js || fail "Electron 本体を取ってこられなかった"
    fi
fi
scripts/bundle.sh --install >/dev/null || fail "組んで入れ替えられなかった"
rm -f "$FAILED"
log "electron@$latest を入れた"
notify "Hane の更新" "Electron $latest を入れた"
