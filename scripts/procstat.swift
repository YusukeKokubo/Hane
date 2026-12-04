// 使い方: procstat <アプリの pid> <秒>
// scripts/compare.sh が Swift 版と Electron 版を同じものさしで測るための道具。compare.sh が build/procstat に組む。
// アプリの pid と、その子孫（Electron の Helper）と、同じ責任者を持つ com.apple.WebKit.*（Swift 版のページ）を
// 一家として、phys_footprint・CPU・割り込み起床を Swift 版の ProcessStats と同じ数え方で測って JSON で出す。
// 各プロセスの引数も添える（Electron の Helper は --type= でしか役目が分からないため）。
import Darwin
import Foundation

let args = CommandLine.arguments
guard args.count == 3, let root = pid_t(args[1]), let seconds = Double(args[2]) else {
    FileHandle.standardError.write("usage: procstat <pid> <seconds>\n".data(using: .utf8)!)
    exit(2)
}

typealias RespFn = @convention(c) (pid_t) -> pid_t
let respSym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid")!
let responsible = unsafeBitCast(respSym, to: RespFn.self)

func allPids() -> [pid_t] {
    var buf = [pid_t](repeating: 0, count: 8192)
    let n = proc_listallpids(&buf, Int32(buf.count * MemoryLayout<pid_t>.size))
    return Array(buf.prefix(Int(n)))
}
func ppid(_ p: pid_t) -> pid_t {
    var info = proc_bsdinfo()
    let r = proc_pidinfo(p, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size))
    return r > 0 ? pid_t(info.pbi_ppid) : -1
}
func name(_ p: pid_t) -> String {
    var buf = [CChar](repeating: 0, count: 4096)
    if proc_pidpath(p, &buf, UInt32(buf.count)) > 0 {
        let path = String(cString: buf)
        // Electron の Helper は .app の名前で見分ける。
        if let r = path.range(of: "/Contents/MacOS/") { return String(path[r.upperBound...]) }
        return (path as NSString).lastPathComponent
    }
    return "?"
}
func arguments(_ p: pid_t) -> String {
    var mib = [CTL_KERN, KERN_PROCARGS2, p]
    var size = 0
    guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 0 else { return "" }
    var buf = [UInt8](repeating: 0, count: size)
    guard sysctl(&mib, 3, &buf, &size, nil, 0) == 0, size > 4 else { return "" }
    // 頭の argc のあとに実行ファイルの道筋、詰め物の NUL、引数が NUL 区切りで続く。
    let argc = buf.withUnsafeBytes { $0.load(as: Int32.self) }
    var parts: [String] = []
    var i = 4
    while i < size && buf[i] != 0 { i += 1 }
    while i < size && buf[i] == 0 { i += 1 }
    while i < size && parts.count < Int(argc) {
        let start = i
        while i < size && buf[i] != 0 { i += 1 }
        parts.append(String(decoding: buf[start..<i], as: UTF8.self))
        i += 1
    }
    return parts.joined(separator: " ")
}
func family() -> [pid_t] {
    let pids = allPids()
    let owner = responsible(root)
    var set: Set<pid_t> = [root]
    var changed = true
    let parents = Dictionary(uniqueKeysWithValues: pids.map { ($0, ppid($0)) })
    while changed {
        changed = false
        for p in pids where !set.contains(p) {
            if let pp = parents[p], set.contains(pp) { set.insert(p); changed = true }
        }
    }
    for p in pids where !set.contains(p) && responsible(p) == owner && name(p).hasPrefix("com.apple.WebKit.") {
        set.insert(p)
    }
    return Array(set)
}

struct Sample { let footprint: UInt64; let cpu: UInt64; let wakeups: UInt64 }
var timebase = mach_timebase_info_data_t()
mach_timebase_info(&timebase)
func sample(_ p: pid_t) -> Sample? {
    var u = rusage_info_v4()
    let r = withUnsafeMutablePointer(to: &u) {
        $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(p, RUSAGE_INFO_V4, $0) }
    }
    guard r == 0 else { return nil }
    let ticks = u.ri_user_time + u.ri_system_time
    return Sample(footprint: u.ri_phys_footprint,
                  cpu: ticks * UInt64(timebase.numer) / UInt64(timebase.denom),
                  wakeups: u.ri_interrupt_wkups)
}

let start = Date()
var before: [pid_t: Sample] = [:]
for p in family() { before[p] = sample(p) }
Thread.sleep(forTimeInterval: seconds)
let elapsed = Date().timeIntervalSince(start)
var rows: [[String: Any]] = []
for p in family() {
    guard let s = sample(p) else { continue }
    let b = before[p]
    let cpu = Double(s.cpu &- (b?.cpu ?? s.cpu)) / 1e9
    let wk = Double(s.wakeups &- (b?.wakeups ?? s.wakeups))
    rows.append(["pid": Int(p), "name": name(p), "args": arguments(p), "memoryBytes": Int(s.footprint),
                 "cpuPercent": cpu / elapsed * 100, "wakeupsPerSecond": wk / elapsed])
}
rows.sort { ($0["memoryBytes"] as! Int) > ($1["memoryBytes"] as! Int) }
let total: [String: Any] = [
    "memoryBytes": rows.reduce(0) { $0 + ($1["memoryBytes"] as! Int) },
    "cpuPercent": rows.reduce(0.0) { $0 + ($1["cpuPercent"] as! Double) },
    "wakeupsPerSecond": rows.reduce(0.0) { $0 + ($1["wakeupsPerSecond"] as! Double) },
]
let out: [String: Any] = ["seconds": elapsed, "processes": rows, "total": total]
print(String(data: try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), encoding: .utf8)!)
