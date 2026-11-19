import Darwin
import Foundation

/// 普段使いで起きたことを後から読めるよう、たまにしか起きない出来事を記録に残す。
///
/// 出すのは `AppLog` の notice で、ディスクに残り、アプリを起こし直した後でも `log show` で読める（`docs/measuring.md`）。
/// 読み込みのたびのような頻繁な出来事は残さない。残る量には限りがあり、肝心な記録が押し流されるため。
/// 定期的に測って残すこともしない（常駐するタイマーになる）。
@MainActor
enum Diagnostics {
    /// 生きているページを数える。起動したときに `start` が窓の一覧から数えるものに差し替える。テストでは数えない。
    private static var countLivePages: () -> Int = { 0 }
    /// メモリの不足の知らせ。受け取っている間は掴んでおく。
    private static var memoryPressure: DispatchSourceMemoryPressure?

    static func start(model: BrowserModel) {
        countLivePages = { [weak model] in
            let tabs = model?.windows.compactMap(\.store).flatMap(\.everyTab).count { $0.page != nil } ?? 0
            return tabs + PopupWindows.windows.count
        }
        // 知らせを待つだけで、来なければ何もしない。裏のタブを早めに眠らせるかどうかを、知らせが来る頻度を見て決めるため。
        let source = DispatchSource.makeMemoryPressureSource(eventMask: [.normal, .warning, .critical], queue: .main)
        source.setEventHandler {
            MainActor.assumeIsolated {
                guard let event = memoryPressure?.data else { return }
                let level = event.contains(.critical) ? "critical" : event.contains(.warning) ? "warning" : "normal"
                AppLog.logger.notice("macOS がメモリの状態を知らせました（\(level, privacy: .public)）: \(state(), privacy: .public)")
            }
        }
        source.resume()
        memoryPressure = source
    }

    /// ページのプロセスが終わった（落ちた、メモリの不足で macOS に止められた）とき。どのサイトがよく落ちるかを後から読むため。
    /// アドレスそのものは残さず、サイトだけにする。
    static func pageProcessTerminated(at url: URL?) {
        let site = url.map { $0.host() ?? $0.scheme ?? "?" } ?? "?"
        AppLog.logger.notice("ページのプロセスが終了しました（\(site, privacy: .public)）: \(state(), privacy: .public)")
    }

    /// 記録に残す、かかった時間（ミリ秒）。
    nonisolated static func milliseconds(since start: ContinuousClock.Instant) -> Int {
        let elapsed = ContinuousClock.now - start
        return Int(elapsed.components.seconds * 1000 + elapsed.components.attoseconds / 1_000_000_000_000_000)
    }

    /// 生きているページの数と、アプリ本体のメモリ。ページのプロセスのメモリは、自分の子でないので測らない。
    private static func state() -> String {
        "生きているページ \(countLivePages()) 枚、アプリ本体 \(appFootprint() / 1_048_576)MB"
    }

    private static func appFootprint() -> UInt64 {
        var usage = rusage_info_v4()
        let status = withUnsafeMutablePointer(to: &usage) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
                proc_pid_rusage(getpid(), RUSAGE_INFO_V4, $0)
            }
        }
        return status == 0 ? usage.ri_phys_footprint : 0
    }
}
