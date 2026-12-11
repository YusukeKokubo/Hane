#!/bin/sh
# Electron（Chromium）を npm の latest に追従させる。scripts/update-agent.sh で launchd に載せ、1 時間おきに回す。
# 新しい版が出ていたら、main の写しの作業ツリーで上げて型・テスト・起動を確かめ、main にコミットし、
# 普段使いの Hane が終わるのを待って ~/Applications のものを入れ替える。
#   --force  版が同じでも作り直して入れ替える（仕組みの確かめ用）
set -eu
REPO="$(cd "$(dirname "$0")/.." && pwd)"
# 手元の作業ツリーには作りかけの変更があるので、それを普段使いに入れないよう、main の写しで組む。
WORKTREE="$HOME/Library/Caches/hane-electron-update"
APP="$HOME/Applications/Hane.app"
# 通らなかった版を覚えておき、同じ版で毎時間作り直して知らせ続けないようにする。
FAILED="$HOME/Library/Caches/hane-electron-update.failed"
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

log() { echo "$(date '+%F %T') $*"; }
notify() { osascript -e "display notification \"$2\" with title \"$1\"" >/dev/null 2>&1 || true; }
fail() {
    log "失敗: $*"
    [ -n "${latest:-}" ] && echo "$latest" >"$FAILED"
    notify "Hane の更新に失敗" "$* （~/Library/Logs/hane-electron-update.log）"
    exit 1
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
if [ "$FORCE" = 0 ]; then
    [ "$latest" = "$installed" ] && [ "$latest" = "$locked" ] && exit 0
    [ "$latest" = "$(cat "$FAILED" 2>/dev/null)" ] && exit 0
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

$NPM ci --no-audit --no-fund >/dev/null || fail "npm ci が通らなかった"
$NPM install --save-dev --no-audit --no-fund "electron@$latest" >/dev/null || fail "electron@$latest を入れられなかった"
# allowScripts で Electron 本体の取り込みが止まるので、手で取ってくる。
node node_modules/electron/install.js || fail "Electron 本体を取ってこられなかった"

npm run typecheck >/dev/null || fail "electron@$latest で型が通らなかった"
npm test >/dev/null 2>&1 || fail "electron@$latest でテストが通らなかった"
# メジャー版が上がると API の振る舞いが変わることがあるので、使い捨ての実体を通しで動かして確かめる（build も中でする）。
HANE_E2E_INSTANCE=update-check npm run e2e >/dev/null 2>&1 || fail "electron@$latest で通し確認（npm run e2e）が通らなかった"
log "electron@$latest で型・テスト・通し確認が通った"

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
