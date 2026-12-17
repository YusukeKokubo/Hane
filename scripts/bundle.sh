#!/bin/sh
# リリース用に組んで build/Hane.app を作る（Ad-hoc 署名）。
#   --install  ~/Applications に置く（Raycast や Spotlight から起動できるようにするため）
#   --run      作ったものを開く
set -eu
cd "$(dirname "$0")/.."
INSTALL=0
RUN=0
for arg in "$@"; do
    case "$arg" in
        --install) INSTALL=1 ;;
        --run) RUN=1 ;;
        *) echo "知らない引数: $arg" >&2; exit 2 ;;
    esac
done
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

npm run build >/dev/null
OUT_DIR="$(node scripts/package.mjs | tail -1)"
APP="$OUT_DIR/Hane.app"

# アプリアイコン。Icon Composer 形式を焼いて、Assets.car と AppIcon.icns を作る。
ICON="$PWD/resources/AppIcon.icon"
actool "$ICON" --compile "$PWD/$APP/Contents/Resources" \
    --app-icon AppIcon --enable-on-demand-resources NO --development-region ja \
    --target-device mac --platform macosx --minimum-deployment-target 26.0 \
    --output-partial-info-plist "$PWD/build/AppIcon-partial.plist" >/dev/null
rm -f build/AppIcon-partial.plist "$APP/Contents/Resources/electron.icns"
# actool は失敗しても終了コードが 0 なので、できたものを見て確かめる。
if [ ! -f "$APP/Contents/Resources/Assets.car" ]; then
    echo "アプリアイコンを作れなかった（actool を直に走らせて出力を見る）" >&2
    exit 1
fi
/usr/libexec/PlistBuddy -c "Set :CFBundleIconFile AppIcon" "$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Add :CFBundleIconName string AppIcon" "$APP/Contents/Info.plist" 2>/dev/null || true

codesign --force --deep --sign - "$APP"
# ad-hoc の署名は、macOS が画面収録などの許可を中身の cdhash に結ぶので、組み直すたびに許可が外れる。
# 外側だけ、バンドル ID で同じアプリと見なす決まりを付けて署名し直し、許可を組み直しの後も残す。
BUNDLE_ID=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$APP/Contents/Info.plist")
REQUIREMENT="designated => identifier \"$BUNDLE_ID\""
codesign --force --sign - -r="$REQUIREMENT" "$APP"
echo "作成: $APP"

if [ "$INSTALL" = 1 ]; then
    # シンボリックリンクだと Raycast の索引に載らないことがあるので、実体を複製する。
    DEST="$HOME/Applications/Hane.app"
    mkdir -p "$HOME/Applications"
    rm -rf "$DEST"
    ditto "$APP" "$DEST"
    "$LSREGISTER" -f "$DEST"
    mdimport "$DEST"
    echo "配置: $DEST"
fi

# 既定のブラウザとしてリンクを受け持つのは、置いた方だけにする（build/ のものが候補に並ばないように）。
/usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "$APP/Contents/Info.plist"
# 変えたのは Info.plist だけで、中の Helper や Framework の署名はそのまま生きているので、外側だけ署名し直す。
codesign --force --sign - -r="$REQUIREMENT" "$APP" 2>/dev/null
"$LSREGISTER" -f "$APP"
if [ "$INSTALL" = 1 ]; then
    APP="$DEST"
fi
if [ "$RUN" = 1 ]; then
    open "$APP"
fi
