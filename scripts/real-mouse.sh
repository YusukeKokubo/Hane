#!/bin/sh
# 本物のマウスでページの中を引きずる。hanectl の事象ではドラッグ＆ドロップが起きないので、それを確かめるときに使う。
#
# 使い方: HANE_INSTANCE=dev scripts/real-mouse.sh drag <x1>,<y1> <x2>,<y2>
#   座標は選択中のタブのページの中の位置（CSS の画素。page-click の x,y と同じ）。ページを拡大していると合わない。
#
# 持ち主のマウスを奪うので、画面の真ん中に大きな札を出して 3 秒数えてから、窓を前に出して動かす。終わるとポインタは元の位置へ戻る。
# この端末にアクセシビリティの権限が要る（システム設定 → プライバシーとセキュリティ → アクセシビリティ）。
set -eu

cd "$(dirname "$0")/.."
case "${HANE_INSTANCE:-}" in
    ""|default) echo "HANE_INSTANCE に dev などを付ける（普段使いの実体は動かさない）" >&2; exit 2 ;;
esac
if [ "$#" -ne 3 ] || [ "$1" != drag ]; then
    echo "使い方: HANE_INSTANCE=dev scripts/real-mouse.sh drag <x1>,<y1> <x2>,<y2>" >&2
    exit 2
fi

TOOL=build/real-mouse
if [ ! -x "$TOOL" ] || [ scripts/real-mouse.swift -nt "$TOOL" ]; then
    mkdir -p build
    swiftc -O -swift-version 6 scripts/real-mouse.swift -o "$TOOL"
fi

PID=$(build/hanectl ui | sed -n 's/^app: pid \([0-9]*\),.*/\1/p')
HEIGHT=$(build/hanectl eval 'innerHeight')
FROM_X=${2%,*}; FROM_Y=${2#*,}
TO_X=${3%,*}; TO_Y=${3#*,}
exec "$TOOL" drag "$PID" "$HEIGHT" "$FROM_X" "$FROM_Y" "$TO_X" "$TO_Y"
