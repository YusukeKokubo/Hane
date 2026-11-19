import ControlWire
import Foundation
import Observation

/// 前回開いていたページの控え。
struct SavedPage: Codable, Equatable, Sendable {
    var url: URL
    var title: String
    /// ブックマークから開いたページなら、そのブックマーク。
    var bookmark: UUID?
    /// 組に入っている普通のタブなら、その組。前の版のファイルにはないので省ける。
    var group: UUID?
    /// 戻る・進むの履歴と今の位置の控え（`WKWebView.interactionState`）。中身は WebKit だけが読める。
    /// 前の版のファイルにはないので省ける。
    var state: Data?
}

/// 閲覧状態。再起動したときにタブを戻すために使う。
///
/// 戻る・進むの履歴もページごとに含めるので、再起動しても戻れる。
struct SavedSession: Codable, Equatable, Sendable {
    var version = 1
    /// バーに見える順。
    var pages: [SavedPage] = []
    /// `pages` の中で選んでいたページの位置。
    var selected: Int?
    /// 普通のタブの組。前の版のファイルにはないので省ける。
    var groups: [TabGroup]?
    /// バーに出していた組。`nil` はどの組にも入っていないタブ。
    var currentGroup: UUID?
}

/// 閲覧状態の保存先。
///
/// 保存先を渡さなければファイルには書かず、最後に保存した中身をメモリに持って `load()` で返す
/// （使い捨ての実体でプロファイルを行き来したときにタブを戻すため。テストでもこちら）。
@MainActor
final class SessionStore {
    private let fileURL: URL?
    private var lastSaved: SavedSession?
    /// 変化を拾ってから書き出すまで待つ時間（`SessionRecorder`）。テストでは待たない。
    let saveDelay: Duration

    init(fileURL: URL? = nil, saveDelay: Duration = BrowserSettings.sessionSaveDelay) {
        self.fileURL = fileURL
        self.saveDelay = saveDelay
    }

    var isPersistent: Bool { fileURL != nil }

    func load() -> SavedSession? {
        guard let fileURL else { return lastSaved }
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        do {
            let session = try JSONDecoder().decode(SavedSession.self, from: data)
            lastSaved = session
            return session
        } catch {
            // 読めないファイルを次の保存で上書きすると手がかりも消えるので、横へ退避しておく。
            let aside = fileURL.deletingPathExtension().appendingPathExtension("broken-\(Int(Date().timeIntervalSince1970)).json")
            try? FileManager.default.moveItem(at: fileURL, to: aside)
            AppLog.logger.error("閲覧状態を読めなかったため \(aside.path(percentEncoded: false), privacy: .public) に退避しました: \(String(describing: error), privacy: .public)")
            return nil
        }
    }

    /// 前回書いた中身と同じなら書かない。題名や読み込み状態の細かな変化のたびに書き直さないため。
    func save(_ session: SavedSession) {
        guard session != lastSaved else { return }
        guard let fileURL else {
            lastSaved = session
            return
        }
        do {
            try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            let started = ContinuousClock.now
            let bytes = try Signposts.interval("閲覧状態の書き出し") {
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
                let data = try encoder.encode(session)
                try data.write(to: fileURL, options: .atomic)
                return data.count
            }
            // 書いた大きさとかかった時間（メインスレッドで書くので、画面が引っかかる元になっていないか）、何が変わったかを残し、書き出しが多すぎたときに後から何がきっかけだったかを読めるようにする
            // （一度、あるページが閲覧中に書き出しを続けさせ、半日足らずで 2GB 書いていた）。
            // notice はディスクに残るので、アプリを起こし直した後でも `log show` で読める。
            AppLog.logger.notice("閲覧状態を書き出しました（\(bytes / 1024, privacy: .public)KB、\(Diagnostics.milliseconds(since: started), privacy: .public)ms）: \(Self.describeChange(from: self.lastSaved, to: session), privacy: .public)")
            lastSaved = session
        } catch {
            AppLog.logger.error("閲覧状態を保存できませんでした: \(String(describing: error), privacy: .public)")
        }
    }
}

extension SessionStore {
    /// 前に書いた中身から何が変わったかを、記録に残す一行にする。並びや選択が変わったか、どのサイトのページの何が変わったか。
    /// ページのアドレスそのものは残さず、サイトだけにする。
    static func describeChange(from old: SavedSession?, to new: SavedSession) -> String {
        guard let old else { return "初めての書き出し" }
        var parts: [String] = []
        if old.pages.count != new.pages.count {
            parts.append("タブ \(old.pages.count) → \(new.pages.count) 枚")
        }
        if old.selected != new.selected { parts.append("選択") }
        if old.groups != new.groups || old.currentGroup != new.currentGroup { parts.append("組") }
        if old.pages.count == new.pages.count {
            for (before, after) in zip(old.pages, new.pages) where before != after {
                let site = after.url.host() ?? after.url.scheme ?? "?"
                let what = before.url != after.url ? "アドレス" : before.state != after.state ? "履歴の控え" : "題名など"
                parts.append("\(site) の\(what)")
            }
        }
        return parts.isEmpty ? "変化なし" : parts.prefix(6).joined(separator: "、") + (parts.count > 6 ? " ほか" : "")
    }
}

/// 閲覧状態の変化を拾って書き出す。タブ管理一つにつき一つ。
///
/// 変化を一度拾うと `SessionStore.saveDelay` だけ待ち、その間の変化もまとめて一度だけ書き出してから見張り直す。
/// 閲覧中にアドレスを書き換え続けるページがあると、変化のたびに全タブぶんの控え（数百KB）を書き直すことになり、
/// 一度は半日足らずで 2GB 書いていたため。待つのは変化のあった後の一度きりで、常駐するタイマーではない。
/// 終了するときやプロファイルを離れるときは `saveNow()` で待たずに書くので、待っている間の変化が失われるのは落ちたときだけ。
/// 何を見張るかは持ち主が `watched` で決める（タブ管理は並び・行き先・選択だけを見張り、題名は見張らない）。
/// 手放すと見張りも止まる。
@MainActor
final class SessionRecorder {
    private let session: SessionStore
    private let watched: () -> Void
    private let snapshot: () -> SavedSession?
    /// 変化を拾って、書き出すのを待っているところ。
    private var pending: Task<Void, Never>?

    /// `watched` は書き出すきっかけになる値に触れるだけの処理、`snapshot` は書き出す中身。
    /// 保存先のない閲覧状態（テストと使い捨ての実体）は見張らず、`saveNow()` のときだけメモリに残す。
    init(session: SessionStore, watched: @escaping () -> Void, snapshot: @escaping () -> SavedSession?) {
        self.session = session
        self.watched = watched
        self.snapshot = snapshot
        if session.isPersistent { watch() }
    }

    /// 待たずに書き出す。待っている書き出しがあれば、それを繰り上げる。
    func saveNow() {
        if let pending {
            pending.cancel()
            self.pending = nil
            watch()
        }
        write()
    }

    private func write() {
        guard let current = snapshot() else { return }
        session.save(current)
    }

    private func watch() {
        withObservationTracking {
            watched()
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.scheduleWrite()
            }
        }
    }

    private func scheduleWrite() {
        guard pending == nil else { return }
        let delay = session.saveDelay
        pending = Task { [weak self] in
            if delay > .zero { try? await Task.sleep(for: delay) }
            guard !Task.isCancelled, let self else { return }
            self.pending = nil
            self.write()
            self.watch()
        }
    }
}
