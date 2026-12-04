#!/bin/sh
# update-electron.sh を launchd に載せて 1 時間おき（とログインしたとき）に回す。
#   install    載せる（載っていれば載せ直す）
#   uninstall  外す
set -eu
LABEL=local.personal.hane.electron.update
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SCRIPT="$(cd "$(dirname "$0")" && pwd)/update-electron.sh"
LOG="$HOME/Library/Logs/hane-electron-update.log"

case "${1:-}" in
install)
    # launchd はログインシェルの PATH を持たないので、今の node・npm・aikido-npm の置き場を書き込む。
    # mise の shim は置き場ごとの設定で版を選ぶので避け、実体のある置き場を使う。
    node_dir="$(dirname "$(readlink -f /opt/homebrew/bin/node 2>/dev/null || command -v node)")"
    path="$node_dir:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    aikido="$(ls -d "$HOME"/.local/share/mise/installs/npm-aikidosec-safe-chain/*/bin 2>/dev/null | tail -1 || true)"
    [ -n "$aikido" ] && path="$aikido:$path"
    mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
    cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>$LABEL</string>
    <!-- 「ログイン項目」に sh ではなくアプリの名前で出す。 -->
    <key>AssociatedBundleIdentifiers</key><string>local.personal.hane.electron</string>
    <key>ProgramArguments</key><array><string>/bin/sh</string><string>$SCRIPT</string></array>
    <key>StartInterval</key><integer>3600</integer>
    <key>RunAtLoad</key><true/>
    <key>ProcessType</key><string>Background</string>
    <key>LowPriorityIO</key><true/>
    <key>EnvironmentVariables</key><dict><key>PATH</key><string>$path</string></dict>
    <key>StandardOutPath</key><string>$LOG</string>
    <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "載せた: ${PLIST}（記録は ${LOG}）"
    ;;
uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "外した"
    ;;
*)
    echo "使い方: $0 install | uninstall" >&2
    exit 2
    ;;
esac
