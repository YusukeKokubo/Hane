#!/bin/sh
# Swift 版と Electron 版を、bench.sh と同じ六つの段階で交互に測って並べる。
#
# 両方を同じものさしで測るため、アプリの中の stats ではなく外から測る（scripts/procstat.swift）。
# Swift 版はアプリと、同じ責任者の com.apple.WebKit.* を、Electron 版はアプリとその子孫（Helper）を一家として数える。
# 交互に回すのは、機械の混み具合のぶれを片方だけに寄せないため。
# 起動の段階は条件がそろわない。Electron 版は起動で選んでいたタブのページを起こし、Swift 版は起こさない。
#
# 使い方: scripts/compare.sh [--no-build] [--runs N] [--only swift|electron] [URL1 URL2 [URL3 URL4]]
#   URL1 と URL2 は開く二つで、同じタブで交互に5回移る。URL3 から URL4 へ移るタブを10枚足す（省くと URL1→URL2）。
#   URL を省くと Tests/Fixtures を手元の HTTP サーバーで引く（ネットワークに出ない）。
#   どちらも実体 bench で動かすので、普段使いには触れない。--runs の既定は 3。
#   --only は片方だけを測る（その版に手を入れた前後を比べるとき）。要約の下に、同じ版を測った前回の要約を並べる。
#   結果は build/compare/<日時>/{swift,electron}/run*/ に段階ごとの JSON と、summary.txt に要約を残す。
set -eu

cd "$(dirname "$0")/.."
ROOT="$(pwd)"
export HANE_INSTANCE=bench
SETTLE="${BENCH_SETTLE:-15}"
SECS="${BENCH_SECONDS:-10}"
NAV="${BENCH_NAVIGATE:-20}"
TABS="${BENCH_TABS:-10}"
SCTL="$ROOT/build/hanectl"
ECTL="$ROOT/electron/bin/hanectl"
EAPP="$ROOT/electron/build/Hane Electron-darwin-arm64/Hane Electron.app"
EBIN="$EAPP/Contents/MacOS/Hane Electron"
PROCSTAT="$ROOT/build/procstat"

BUILD=1
RUNS=3
KINDS="swift electron"
while [ "$#" -gt 0 ]; do
    case "$1" in
        --no-build) BUILD=0; shift ;;
        --runs) RUNS="$2"; shift 2 ;;
        --only)
            case "$2" in swift|electron) KINDS="$2" ;; *) echo "--only は swift か electron" >&2; exit 1 ;; esac
            shift 2 ;;
        *) break ;;
    esac
done

SERVER_PID=""
if [ "$#" -eq 0 ]; then
    port="$(python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
    python3 -I -m http.server "$port" --bind 127.0.0.1 --directory "$ROOT/Tests/Fixtures" >/dev/null 2>&1 &
    SERVER_PID=$!
    set -- "http://localhost:$port/smoke.html" "http://localhost:$port/second.html" \
           "http://localhost:$port/smoke.html" "http://127.0.0.1:$port/second.html"
fi
FIRST="$1"
SECOND="${2:-$1}"
MANY_FROM="${3:-$FIRST}"
MANY_TO="${4:-$SECOND}"

CTL=""
trap '[ -z "$CTL" ] || "$CTL" quit >/dev/null 2>&1 || true; [ -z "$SERVER_PID" ] || kill "$SERVER_PID" 2>/dev/null || true' EXIT

if [ "$BUILD" = 1 ]; then
    case "$KINDS" in *swift*) scripts/bundle.sh | tail -1 ;; esac
    case "$KINDS" in *electron*) (cd electron && scripts/bundle.sh | tail -1) ;; esac
fi
mkdir -p build
if [ ! -x "$PROCSTAT" ] || [ scripts/procstat.swift -nt "$PROCSTAT" ]; then
    swiftc -O scripts/procstat.swift -o "$PROCSTAT"
fi

start_app() {
    case "$1" in
    swift)
        CTL="$SCTL"
        HANE_LAUNCH=front "$SCTL" adblock >/dev/null
        PID="$("$SCTL" ui | sed -n 's/^app: pid \([0-9]*\),.*/\1/p')" ;;
    electron)
        CTL="$ECTL"
        open -n --env HANE_INSTANCE=bench "$EAPP"
        PID=""
        i=0
        while [ -z "$PID" ] && [ "$i" -lt 60 ]; do
            sleep 0.5; PID="$(pgrep -f "^$EBIN" | head -1 || true)"; i=$((i + 1))
        done
        # ソケットを開くまで待つ。開く前に hanectl を呼ぶと、node_modules の Electron で別に起こしてしまう。
        i=0
        while ! lsof -a -p "$PID" -U 2>/dev/null | grep -q "instances/bench/control.sock" && [ "$i" -lt 60 ]; do
            sleep 0.5; i=$((i + 1))
        done
        "$ECTL" adblock >/dev/null ;;
    esac
    [ -n "$PID" ] || { echo "$1 の pid が分からない" >&2; exit 1; }
}

measure() { "$PROCSTAT" "$PID" "$SECS" > "$1"; }
tab_count() {
    case "$CTL" in
        "$SCTL") "$CTL" tabs | grep -cE '^[* ] tab [0-9]+:' ;;
        *) "$CTL" tabs | grep -cE '^[ *]*[0-9]+\. ' ;;
    esac
}
close_to_one() {
    while [ "$(tab_count)" -gt 1 ]; do "$CTL" close >/dev/null; done
}

# 同じ版を測ったいちばん新しい回。要約の下に並べる。
PREVIOUS=""
for kind in $KINDS; do
    found="$(ls -d build/compare/*/"$kind" 2>/dev/null | tail -1 || true)"
    PREVIOUS="$PREVIOUS ${found:--}"
done
OUT="build/compare/$(date +%Y%m%d-%H%M%S)"
echo "== 計測（${KINDS} を ${RUNS} 回ずつ、${SETTLE} 秒待って ${SECS} 秒ずつ）"
run=1
while [ "$run" -le "$RUNS" ]; do
    for kind in $KINDS; do
        d="$OUT/$kind/run$run"
        mkdir -p "$d"
        start_app "$kind"
        sleep "$SETTLE"; measure "$d/1-launched.json"

        "$CTL" open "$FIRST" >/dev/null
        "$CTL" new "$SECOND" >/dev/null
        sleep "$SETTLE"; measure "$d/2-loaded.json"

        "$PROCSTAT" "$PID" "$NAV" > "$d/3-navigate.json" &
        stats_pid=$!
        started=$(date +%s)
        for target in "$FIRST" "$SECOND" "$FIRST" "$SECOND" "$FIRST"; do
            "$CTL" open "$target" >/dev/null
        done
        took=$(( $(date +%s) - started ))
        echo "$took" > "$d/navigate-seconds"
        [ "$took" -lt "$NAV" ] || echo "  注意: $kind が移り終えるのに ${NAV} 秒以上かかった。BENCH_NAVIGATE を延ばすこと" >&2
        wait "$stats_pid"
        sleep "$SETTLE"

        close_to_one
        sleep "$SETTLE"; measure "$d/4-closed.json"

        added=0
        while [ "$added" -lt "$TABS" ]; do
            "$CTL" new "$MANY_FROM" >/dev/null
            "$CTL" open "$MANY_TO" >/dev/null
            added=$((added + 1))
        done
        sleep "$SETTLE"; measure "$d/5-many-tabs.json"

        close_to_one
        sleep "$SETTLE"; measure "$d/6-closed-again.json"
        "$CTL" quit >/dev/null 2>&1 || true
        CTL=""
        sleep 3
        echo "  $kind $run 回目 済"
    done
    run=$((run + 1))
done

python3 -I - "$OUT" "$TABS" "$KINDS" "$PREVIOUS" > "$OUT/summary.txt" <<'PY'
import glob, json, os, re, statistics, sys

out = sys.argv[1]
tabs = int(sys.argv[2])
kinds = sys.argv[3].split()
previous = dict(zip(kinds, sys.argv[4].split()))


def cell(values, digits=1):
    middle = statistics.median(values)
    if len(values) == 1:
        return f"{middle:.{digits}f}"
    return f"{middle:.{digits}f} ({min(values):.{digits}f}-{max(values):.{digits}f})"


def role(kind, process):
    if kind == "swift":
        return "app" if process["name"] == "Hane" else process["name"].replace("com.apple.WebKit.", "")
    found = re.search(r"--type=(\S+)", process["args"])
    if not found:
        return "app"
    if found.group(1) == "utility":
        sub = re.search(r"--utility-sub-type=(\S+)", process["args"])
        return "utility:" + (sub.group(1).split(".")[-2] if sub else "?")
    return found.group(1)


def load(run, phase):
    return json.load(open(os.path.join(run, phase + ".json")))


def mb(value):
    return value / 1048576


def section(kind, where, label):
    runs = sorted(glob.glob(os.path.join(where, "run*")))
    if not runs:
        return
    phases = sorted(os.path.basename(p)[:-5] for p in glob.glob(os.path.join(runs[0], "*.json")))
    print(f"### {kind}{label}（{len(runs)} 回）")
    print(f"{'phase':<15} {'procs':>9} {'memory MB':>20} {'app MB':>18} {'cpu %':>18} {'wakeups/s':>20}")
    for phase in phases:
        reports = [load(run, phase) for run in runs]
        app = [mb(sum(p["memoryBytes"] for p in r["processes"] if role(kind, p) == "app")) for r in reports]
        print(f"{phase:<15} {cell([len(r['processes']) for r in reports], 0):>9}"
              f" {cell([mb(r['total']['memoryBytes']) for r in reports]):>20}"
              f" {cell(app):>18}"
              f" {cell([r['total']['cpuPercent'] for r in reports], 2):>18}"
              f" {cell([r['total']['wakeupsPerSecond'] for r in reports]):>20}")
    total = lambda run, phase: mb(load(run, phase)["total"]["memoryBytes"])
    print(f"タブ1枚あたり: {cell([(total(r, '5-many-tabs') - total(r, '4-closed')) / tabs for r in runs])} MB")
    print(f"閉じても戻らない分: {cell([total(r, '6-closed-again') - total(r, '4-closed') for r in runs])} MB")
    print(f"5回移るのにかかった秒: {cell([float(open(os.path.join(r, 'navigate-seconds')).read()) for r in runs], 0)}")
    for phase in ["1-launched", "2-loaded", "5-many-tabs"]:
        roles = {}
        for run in runs:
            per_run = {}
            for p in load(run, phase)["processes"]:
                c = per_run.setdefault(role(kind, p), [0, 0.0])
                c[0] += 1
                c[1] += mb(p["memoryBytes"])
            for name, c in per_run.items():
                roles.setdefault(name, []).append(c)
        parts = sorted(((statistics.median(v[1] for v in cs), statistics.median(v[0] for v in cs), name)
                        for name, cs in roles.items()), reverse=True)
        print(f"  {phase} の内訳: " + ", ".join(f"{name}×{count:.0f} {memory:.0f}MB" for memory, count, name in parts))
    print()


for kind in kinds:
    section(kind, os.path.join(out, kind), "")
    if previous[kind] != "-":
        section(kind, previous[kind], " 前回 " + os.path.basename(os.path.dirname(previous[kind])))
PY

cat "$OUT/summary.txt"
echo "回ごとの内訳: $OUT/*/run*/*.json"
