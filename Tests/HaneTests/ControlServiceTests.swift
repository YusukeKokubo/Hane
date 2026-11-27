import ControlWire
import Foundation
import Testing
import WebKit
@testable import Hane

/// 操作用の命令を、ソケットを介さずに直接呼んで確かめる。
@MainActor
@Suite struct ControlServiceTests {
    private let store: TabStore
    private let service: ControlService

    init() {
        // テストの実行環境ではアプリの本体（`NSApp`）が誰かが窓を作るまでできず、窓まわりの命令が先に走ると落ちる。
        _ = NSApplication.shared
        // 本物のメニューを出すテストがあり、閉じたあとに届く起こしの合図でプロセスが黙って終わらないようにする。
        MainRunLoop.keepRunning()
        store = TabStore(factory: PageFactory(dataStore: .nonPersistent()))
        service = ControlService(store: store)
    }

    private func run(_ args: String...) async -> ControlResponse {
        await service.respond(to: ControlRequest(args: args))
    }

    /// HTMLを一時ファイルに書いて開く。ネットワークには出ない。
    private func open(html: String) async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "control-test-\(UUID().uuidString).html")
        try html.write(to: file, atomically: true, encoding: .utf8)
        let response = await run("open", file.absoluteString)
        try #require(response.ok, "\(response.output)")
    }

    private static let form = """
    <title>Form</title><h1>Sign in</h1>
    <label>Name <input id="name"></label>
    <select id="color"><option>Red</option><option>Blue</option></select>
    <button onclick="document.title = 'clicked ' + document.getElementById('name').value">Go</button>
    <input type="hidden" name="secret"><a href="#next">Next</a>
    """

    /// 前回の閲覧から戻しただけのタブは一覧で分かり、reload で読み込める。
    @Test func restoredTabsWaitUntilAsked() async throws {
        let directory = FileManager.default.temporaryDirectory.appending(path: "control-session-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appending(path: "session.json")
        let waiting = directory.appending(path: "waiting.html")
        SessionStore(fileURL: file).save(SavedSession(
            pages: [SavedPage(url: directory.appending(path: "shown.html"), title: "Shown"), SavedPage(url: waiting, title: "Waiting")],
            selected: 0
        ))
        let store = TabStore(factory: PageFactory(dataStore: .nonPersistent()), session: SessionStore(fileURL: file))
        let service = ControlService(store: store)

        let listing = await service.respond(to: ControlRequest(args: ["tabs"])).output
        #expect(listing.contains("tab 2: Waiting — \(waiting.absoluteString) [asleep]"))
        #expect(!listing.contains("Shown — \(directory.appending(path: "shown.html").absoluteString) [asleep]"))

        _ = await service.respond(to: ControlRequest(args: ["--tab", "2", "reload"]))
        #expect(store.tabs[1].hasContent)
        #expect(store.selectedID == store.tabs[0].id, "読み込んでも選択は動かさない")
    }

    /// 眠らせたタブは一覧で分かり、選べば起きる。画面に出ているタブは眠らせない。
    @Test func sleepCommand() async throws {
        try await open(html: "<title>First</title>")
        _ = await run("new")
        try await open(html: "<title>Second</title>")

        #expect(await !run("sleep", "2").ok, "選択中のタブは眠らせない")
        let slept = await run("sleep", "1")
        #expect(slept.ok, "\(slept.output)")
        #expect(slept.output.contains("tab 1: First"), "\(slept.output)")
        #expect(slept.output.contains("[asleep]"))
        #expect(await !run("sleep", "1").ok, "もう眠っている")

        let selected = await run("select", "1")
        #expect(!selected.output.contains("[asleep]"), "\(selected.output)")
        #expect(store.tabs[0].hasContent)
    }

    @Test func tabCommands() async {
        var response = await run("tabs")
        #expect(response.ok)
        #expect(response.output.hasPrefix("* tab 1:"))

        response = await run("new")
        #expect(response.output.hasPrefix("* tab 2:"))
        #expect(store.tabs.count == 2)

        response = await run("select", "1")
        #expect(store.selected?.number == 1)

        response = await run("tab")
        #expect(response.output.hasPrefix("* tab 1:"), "\(response.output)")
        #expect(!response.output.contains("tab 2"))
        #expect(await run("--tab", "2", "tab").output.hasPrefix("  tab 2:"))

        response = await run("close", "2")
        #expect(response.ok)
        #expect(response.output.hasPrefix("closed tab 2\n* tab 1:"), "残りは選ばれたタブだけ出す: \(response.output)")
        #expect(store.tabs.count == 1)

        response = await run("close")
        #expect(!response.ok)
        #expect(store.tabs.count == 1)
    }

    @Test func windowScreenshotNeedsAWindow() async {
        // テストには窓がないので、撮れないことを分かる言葉で返すことだけを見る。
        let response = await run("window-screenshot")
        #expect(!response.ok)
        #expect(response.output.contains("窓が出ていない"))
    }

    @Test func windowElementCommandsExplainWhatIsMissing() async {
        // テストには窓がないので、番号のない操作と、窓が要る操作が分かる言葉で断ることを見る。
        var response = await run("ui-click", "1")
        #expect(!response.ok)
        #expect(response.output.contains("ui-snapshot"))
        #expect(await !run("ui-click").ok)
        #expect(await !run("ui-hover", "x").ok)
        #expect(await run("ui-hover", "tab:Second").output.contains("窓が出ていない"), "名前で指すときは窓から拾い直す")
        #expect(await !run("ui-menu", "1").ok)

        response = await run("window-size", "800", "600")
        #expect(response.output.contains("窓が出ていない"))
        #expect(await run("appearance", "sepia").output.contains("dark、light、system"))
    }

    @Test func uiReportsWindowFrame() async {
        // テストには窓がないので、行があって「なし」と出ることだけを見る。
        let ui = await run("ui").output
        #expect(ui.contains("window frame: (なし)"))
        #expect(ui.contains("app: pid \(getpid()), started "), "古い版が動いていないか確かめられるよう、起動と作った時刻を出す")
    }

    @Test func groupCommands() async throws {
        _ = await run("new")
        let created = await run("group-new", "1on1", "--move")
        #expect(created.ok, "\(created.output)")
        #expect(created.output.contains("* 1on1 — 1 tabs"))
        #expect(created.output.contains("  (グループなし) — 1 tabs"))
        #expect(!(await run("group-new", "1on1")).ok, "同じ名前は作らない")

        #expect((await run("group-bar", "1on1", "on")).output.contains("1on1 — 1 tabs [bar]"))
        #expect((await run("ui")).output.contains("group: 1on1  bar: [*1on1]"))

        let shown = await run("group-show", "none")
        #expect(shown.output.contains("* (グループなし)"))
        #expect(store.currentGroupID == nil)

        #expect((await run("group-move", "1on1")).ok)
        #expect(store.tabs.count == 1, "最後のタブを移したので空のタブが開く")
        #expect((await run("group-rename", "1on1", "定例")).output.contains("定例 — 2 tabs"))
        #expect(!(await run("group-show", "1on1")).ok)

        _ = await run("group-new", "週次")
        let ordered = await run("group-order", "週次", "--before", "定例")
        #expect(ordered.output.contains("週次 — 1 tabs\n  定例"), "\(ordered.output)")
        #expect(!(await run("group-order", "週次", "--before", "none")).ok, "グループなしの前へは動かせない")
        #expect((await run("group-order", "週次")).output.hasSuffix("週次 — 1 tabs"), "目印を省くと末尾へ")
        _ = await run("group-remove", "週次")

        #expect((await run("group-remove", "定例")).output == "* (グループなし) — 4 tabs")
        #expect(store.groups.isEmpty)
    }

    @Test func bookmarkCommands() async throws {
        #expect(await run("bookmarks").output.contains("ブックマークなし"))
        #expect(await run("ui").output.contains("bookmarks bar: (なし)"))

        try await open(html: "<title>Pinned</title>")
        var response = await run("bookmark-add")
        #expect(response.ok, "\(response.output)")
        #expect(response.output.contains("* 1 Pinned"))
        #expect(store.tabs.isEmpty, "今のタブはブックマークの側へ移る")
        #expect(await !run("bookmark-add").ok, "ブックマークのページは重ねて登録できない")

        response = await run("bookmark-add", "about:blank", "--name", "Blank")
        #expect(response.output.contains("  2 Blank — about:blank"))
        #expect(!response.output.contains("2 Blank — about:blank (open"), "URLで足しただけではページを開かない")

        response = await run("ui")
        #expect(response.output.contains("bookmarks bar: [*Pinned (open)] [Blank]"))

        response = await run("bookmark-open", "2")
        #expect(response.ok, "\(response.output)")
        #expect(response.output.contains("[bookmark: Blank]"))
        #expect(await run("ui").output.contains("[Pinned (open)] [*Blank (open)]"))
        #expect(await !run("bookmark-open", "9").ok)

        response = await run("bookmark-remove", "1")
        #expect(!response.output.contains("Pinned"))
        #expect(store.tabs.map(\.title) == ["Pinned"], "消したブックマークのページはタブに残る")
    }

    @Test func groupBookmarkCommands() async throws {
        try await open(html: "<title>Pinned</title>")
        #expect((await run("group-new", "A", "--move")).ok)
        var response = await run("bookmark-add", "--group")
        #expect(response.ok, "\(response.output)")
        #expect(response.output.contains("* 1 Pinned"))
        #expect(response.output.contains("[group: A]"))
        #expect(await run("ui").output.contains("group bookmarks: [*Pinned (open)]"))
        #expect(await run("tab").output.contains("[group bookmark: Pinned]"))

        response = await run("bookmark-add", "about:blank", "--name", "Shared")
        #expect(response.output.contains("1 Shared — about:blank\n"), "どの組でも並ぶものが先に数えられる")
        #expect(response.output.contains("2 Pinned"))

        _ = await run("group-show", "none")
        #expect(!(await run("ui")).output.contains("group bookmarks:"), "ほかの組の固定は並ばない")

        response = await run("bookmark-move", "2", "--to", "none")
        #expect(response.output.contains("2 Pinned — "))
        #expect(response.output.contains("[group: none]"))
        #expect(await run("ui").output.contains("group bookmarks: [Pinned (open)]"))
        response = await run("bookmark-move", "2", "--before", "1")
        #expect(response.output.contains("1 Pinned"), "--before の置き場へ移る")
        #expect(!response.output.contains("[group:"))
        #expect(!(await run("bookmark-move", "1", "--to", "B")).ok)
        _ = await run("bookmark-move", "2", "--to", "A")
        #expect(!(await run("bookmark-move", "1", "--to", "none", "--before", "2")).ok, "--before が別の置き場なら断る")
    }

    @Test func tabOrderCommand() async {
        _ = await run("new")
        _ = await run("new")
        let numbers = store.tabs.map(\.number)
        var response = await run("tab-order", "\(numbers[2])", "--before", "\(numbers[0])")
        #expect(response.ok, "\(response.output)")
        #expect(store.tabs.map(\.number) == [numbers[2], numbers[0], numbers[1]])
        response = await run("tab-order", "\(numbers[2])")
        #expect(store.tabs.map(\.number) == numbers, "目印を省くと末尾へ")
        #expect(!(await run("tab-order", "99")).ok)
    }

    @Test func rejectsUnknownKeys() async {
        #expect(await !run("key").ok)
        #expect(await !run("key", "f13").ok)
        #expect(await !run("key", "hyper+1").ok)
    }

    @Test func listsHistory() async throws {
        #expect(await run("history").output == "（履歴なし）")
        try await open(html: "<title>Visited</title>")
        for _ in 0..<50 where store.history.entries.values.first?.title.isEmpty != false {
            try await Task.sleep(for: .milliseconds(20))
        }
        let listing = await run("history").output
        #expect(listing.contains("typed 0 visits 1  Visited — file://"))
    }

    @Test func rejectsBadInput() async {
        #expect(await !run("bogus").ok)
        #expect(await !run("type").ok)
        #expect(await !run("type", "abc").ok, "入力欄にフォーカスがない（テストではウインドウがない）")
        #expect(await !run("--tab", "99", "wait").ok)
        #expect(await !run("--tab").ok)
        #expect(await !run("click", "one").ok)
        #expect(await !run("snapshot").ok, "ページのないタブでは読めない")
        #expect(await run("help").output.contains("snapshot"))
    }

    /// 読み込みのあとにスクリプトが描く画面を、条件を付けた wait で待てる。時間切れは失敗で、理由に最後の状態が出る。
    @Test func waitsForConditions() async throws {
        try await open(html: """
        <title>Late</title><p id="box">first</p>
        <script>
        setTimeout(() => { document.getElementById('box').textContent = 'loaded body'; }, 400);
        setTimeout(() => {
          const el = document.createElement('button'); el.className = 'late'; el.textContent = 'Go';
          document.body.append(el);
          const hidden = document.createElement('i'); hidden.className = 'late-hidden'; hidden.style.display = 'none';
          document.body.append(hidden);
        }, 400);
        setTimeout(() => { window.ready = 42; }, 400);
        </script>
        """)

        var response = await run("wait", "--text", "loaded body")
        #expect(response.ok, "\(response.output)")
        #expect(response.output.contains("条件が成り立った"), "\(response.output)")
        #expect(await run("wait", "--selector", "button.late", "--js", "window.ready === 42").ok)
        #expect(await run("wait", "--js", "window.ready").ok, "await なしの式でも真偽で見る")

        // 見えていない要素は数えない。
        response = await run("wait", "--selector", ".late-hidden", "--timeout", "0.2")
        #expect(!response.ok)
        #expect(response.output.contains("最後に見えた状態"), "\(response.output)")
        #expect(response.output.contains("見えている要素 0 個"), "\(response.output)")

        response = await run("wait", "--text", "never appears", "--timeout", "0.2")
        #expect(!response.ok)
        #expect(response.output.contains(#"text "never appears": ない"#), "\(response.output)")

        #expect(await !run("wait", "--timeout", "500", "--text", "x").ok, "上限を超える時間切れは断る")
        #expect(await !run("wait", "--gone").ok, "条件なしの --gone は断る")
        #expect(await !run("wait", "--selector", "[", "--timeout", "0.1").ok, "書き損じのセレクタは成り立たないまま時間切れ")
    }

    /// --gone は、条件が消えるまで待つ。
    @Test func waitsForConditionsToGoAway() async throws {
        try await open(html: """
        <title>Spinner</title><div class="spinner">Loading…</div>
        <script>setTimeout(() => document.querySelector('.spinner').remove(), 400);</script>
        """)
        let response = await run("wait", "--gone", "--selector", ".spinner")
        #expect(response.ok, "\(response.output)")
        #expect(await run("wait", "--gone", "--text", "Loading", "--timeout", "0.4").ok, "消えたあとは --gone がすぐ通る")
    }

    /// 待っている間にページが移ったら、移った先で待ち続ける。
    @Test func waitFollowsNavigation() async throws {
        let target = FileManager.default.temporaryDirectory.appending(path: "control-wait-\(UUID().uuidString).html")
        try "<title>Next</title><p>arrived here</p>".write(to: target, atomically: true, encoding: .utf8)
        try await open(html: """
        <title>Start</title><p>before</p>
        <script>setTimeout(() => { location.href = '\(target.absoluteString)'; }, 300);</script>
        """)
        let response = await run("wait", "--text", "arrived here", "--timeout", "10")
        #expect(response.ok, "\(response.output)")
        #expect(response.output.contains("Next"), "\(response.output)")
    }

    /// アプリ自身の記録（AppLog）を、このプロセスの分だけ読める。ページの console 出力は混ざらない。
    ///
    /// 統一ログを読むのに 3 秒ほどかかり、記録の出し方か読み方を変えたときにしか結果が変わらないので、普段は飛ばす。
    @Test(.enabled(
        if: HeavyTests.enabled,
        "重いので飛ばした。AppLog か、StateText の app-logs の読み方を変えたら HANE_HEAVY_TESTS=1 swift test --filter readsAppLogs で回す"))
    func readsAppLogs() async throws {
        let marker = "app-log-test-\(UUID().uuidString.prefix(8))"
        AppLog.logger.error("保存できませんでした: \(marker, privacy: .public)")
        try await open(html: "<title>Console</title><script>console.log('page-only-message')</script>")

        let response = await run("app-logs", "--seconds", "60")
        #expect(response.ok, "\(response.output)")
        #expect(response.output.contains("[error] 保存できませんでした: \(marker)"), "\(response.output)")
        #expect(!response.output.contains("page-only-message"))
        #expect(await run("app-logs", "--limit", "1").output.split(separator: "\n").count == 2, "app: の行と記録1件")
        #expect(await !run("app-logs", "--seconds", "0").ok)
    }

    @Test func emptySnapshotSuggestsWaiting() async throws {
        try await open(html: "<title>Empty</title><p>nothing to press</p>")
        #expect(await run("snapshot").output.contains("`wait` で待って"))
    }

    @Test func readsAndOperatesPage() async throws {
        try await open(html: Self.form)

        var response = await run("snapshot")
        #expect(response.output.contains("Form"))
        #expect(response.output.contains("# Sign in"))
        #expect(response.output.contains(#"[1] textbox "Name""#))
        #expect(response.output.contains(#"[2] select "color" value="Red" options=[Red | Blue]"#))
        #expect(response.output.contains(#"[3] button "Go""#))
        #expect(response.output.contains(#"[4] link "Next""#))
        #expect(!response.output.contains("secret"))

        #expect(await run("fill", "1", "Mikawa", "Taro").ok)
        #expect(await run("fill", "2", "Blue").ok)
        #expect(await !run("fill", "2", "Green").ok)
        #expect(await !run("fill", "3", "x").ok)

        response = await run("click", "3")
        #expect(response.output.contains("clicked Mikawa Taro"))

        response = await run("snapshot")
        #expect(response.output.contains(#"value="Mikawa Taro""#))
        #expect(response.output.contains(#"value="Blue""#))

        #expect(await !run("click", "42").ok)
        #expect(await run("text").output.contains("Sign in"))
    }

    /// dblclick は、本物のダブルクリックと同じ順と detail で事象を送る（表のセルを直す画面など向け）。
    @Test func doubleClicksAnElement() async throws {
        try await open(html: """
            <title>Cells</title><button id="cell">Cell</button>
            <script>
              const seen = [];
              for (const type of ['mousedown', 'mouseup', 'click', 'dblclick'])
                cell.addEventListener(type, e => seen.push(type + e.detail));
              cell.addEventListener('dblclick', () => { document.title = seen.join(' '); });
            </script>
            """)
        _ = await run("snapshot")
        let response = await run("dblclick", "1")
        #expect(response.ok, "\(response.output)")
        let seen = await run("eval", "document.title").output
        #expect(seen.contains("mousedown1 mouseup1 click1 mousedown2 mouseup2 click2 dblclick2"), "\(seen)")
        #expect(await !run("dblclick", "9").ok)
    }

    /// page-click / page-key は、ページに本物の事象（isTrusted）として届く。
    @Test func realInputReachesThePageAsTrusted() async throws {
        try await open(html: """
            <title>Input</title><style>body { margin: 0 }</style>
            <button id="go">Go</button><select id="color"><option>Red</option><option>Blue</option></select>
            <script>
            window.seen = [];
            for (const type of ['mousedown', 'click', 'keydown'])
              addEventListener(type, e => seen.push([type, e.isTrusted, e.button ?? '', e.key ?? '', e.altKey].join(':')), true);
            </script>
            """)
        #expect(await run("page-click", "1").output.contains("窓に出ていない"), "窓に載っていないページには渡せない")

        // 本物の入力は窓に載って見えている Web ビューにしか届かない。
        let page = try #require(store.selected?.page)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        page.webView.frame = window.contentLayoutRect
        window.contentView = page.webView
        _ = await run("snapshot")

        var response = await run("page-click", "1")
        #expect(response.ok, "\(response.output)")
        #expect(response.output.hasPrefix("clicked button#go"), "\(response.output)")
        response = await run("page-click", "--right", "--with", "opt", "5,5")
        #expect(response.ok, "\(response.output)")
        response = await run("page-key", "z", "shift+q")
        #expect(response.ok, "\(response.output)")

        let seen = await run("eval", "seen").output
        #expect(seen.contains("mousedown:true:0::false"), "\(seen)")
        #expect(seen.contains("click:true:0::false"), "\(seen)")
        #expect(seen.contains("mousedown:true:2::true"), "⌥右クリック: \(seen)")
        #expect(seen.contains("keydown:true::z:false"), "\(seen)")
        #expect(seen.contains("keydown:true::Q:false"), "\(seen)")

        // 選択欄を押すと出るメニューは、出たそばから閉じて項目を返す。出たままだとメインスレッドがメニューの中を回り続ける。
        response = await run("page-click", "2")
        #expect(response.output.contains("menu (出たのですぐ閉じた。項目は選べない): Red / Blue"), "\(response.output)")

        #expect(await run("page-click", "9999,5").output.contains("範囲"))
        #expect(await run("page-click", "1,2,3").output.contains("x,y"))
        #expect(await run("page-click", "42").output.contains("snapshot を取り直す"))
        #expect(await !run("page-key", "hyper+j").ok)
        #expect(await !run("page-key", "f13").ok)
        #expect(await !run("page-key").ok)
    }

    /// iframe の中の要素も snapshot に出て、番号は通しで振られ、その番号で操作できる。
    /// `file://` のページは互いに別のオリジンなので、ページのスクリプトからは中に触れない場合を兼ねている。
    @Test(.enabled(if: PageScripting.canEnterFrames, "iframe の中へ下りるのは macOS 27 から")) func readsAndOperatesInsideFrames() async throws {
        let directory = FileManager.default.temporaryDirectory.appending(path: "control-frames-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let child = directory.appending(path: "child.html")
        try """
            <title>Child</title><style>body { margin: 0 }</style>
            <label>Card <input id="card"></label>
            <button onclick="document.getElementById('out').textContent = 'paid ' + document.getElementById('card').value + ' ' + event.isTrusted">Pay</button>
            <p id="out">not yet</p>
            <iframe srcdoc="<button onclick=&quot;this.textContent = 'nested ok'&quot;>Nested</button>" width="200" height="60"></iframe>
            """.write(to: child, atomically: true, encoding: .utf8)
        let top = directory.appending(path: "top.html")
        try """
            <title>Top</title><style>body { margin: 0 } iframe { border: 0; display: block }</style>
            <button>Top</button>
            <iframe id="pay" title="Payment" src="child.html" width="400" height="200"></iframe>
            <button>After</button>
            """.write(to: top, atomically: true, encoding: .utf8)
        let opened = await run("open", top.absoluteString)
        try #require(opened.ok, "\(opened.output)")
        // 子フレームの読み込みは主フレームの完了の知らせより遅れることがある。
        for _ in 0..<50 {
            if await run("eval", "--frame", "1", "document.title").output == #""Child""# { break }
            try await Task.sleep(for: .milliseconds(50))
        }

        var response = await run("snapshot")
        #expect(response.output.contains("""
            [1] button "Top"
            [2] button "After"
            frame 1: iframe#pay "Payment" — \(child.absoluteString)
              [3] textbox "Card"
              [4] button "Pay"
              frame 1.1: iframe — about:srcdoc
                [5] button "Nested"
            """), "\(response.output)")

        #expect(await run("fill", "3", "4242").ok)
        response = await run("click", "4")
        #expect(response.ok, "\(response.output)")
        #expect(await run("eval", "--frame", "1", "document.getElementById('out').textContent").output == #""paid 4242 false""#)
        #expect(await run("text", "--frame", "1").output.contains("paid 4242"))
        #expect(await !run("text").output.contains("paid 4242"), "主フレームの本文には子フレームの中身は入らない")
        _ = await run("click", "5")
        #expect(await run("eval", "--frame", "1.1", "document.body.innerText").output == #""nested ok""#)
        #expect(await run("eval", "--frame", "2", "1").output.contains("snapshot を取り直す"))
        #expect(await !run("eval", "--frame", "0", "1").ok)

        // あとから足された iframe も、snapshot を取り直せば出る。
        _ = await run("eval", "document.body.append(Object.assign(document.createElement('iframe'), { srcdoc: '<button>Late</button>' })); 1")
        for _ in 0..<50 {
            if await run("snapshot").output.contains("Late") { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        response = await run("snapshot")
        #expect(response.output.contains("frame 2: iframe — about:srcdoc\n  [6] button \"Late\""), "\(response.output)")

        // 本物の入力は、iframe の位置を足した位置で押す。
        let page = try #require(store.selected?.page)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        page.webView.frame = window.contentLayoutRect
        window.contentView = page.webView
        response = await run("page-click", "4")
        #expect(response.output.hasPrefix(#"clicked button "Pay" in frame 1 at "#), "\(response.output)")
        #expect(await run("eval", "--frame", "1", "document.getElementById('out').textContent").output == #""paid 4242 true""#)
    }

    /// page-type は記号も一文字ずつ本物のキーとして打ち、page-key は修飾つきのキーもページへ届ける。
    @Test func typesSymbolsAndModifiedKeysIntoThePage() async throws {
        try await open(html: """
            <title>Type</title><textarea id="t"></textarea>
            <script>
            window.keys = [];
            addEventListener('keydown', e => keys.push((e.shiftKey ? 'S' : '') + (e.metaKey ? 'M' : '') + e.key + (e.isTrusted ? '' : '!')), true);
            </script>
            """)
        let page = try #require(store.selected?.page)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        page.webView.frame = window.contentLayoutRect
        window.contentView = page.webView
        _ = await run("snapshot")
        _ = await run("page-click", "1")

        var response = await run("page-type", "/a @B-1 *0+")
        #expect(response.ok, "\(response.output)")
        #expect(await run("eval", "t.value").output == #""/a @B-1 *0+""#)
        response = await run("page-key", "shift+return", "y", "cmd+a", "end", "z")
        #expect(response.ok, "\(response.output)")
        #expect(response.output.contains("* tab "), "\(response.output)")
        // ⌘ 付きはページの keydown には届くが、メニューの「すべてを選択」は働かない（help に書いてある）。
        #expect(await run("eval", "t.value").output == #""/a @B-1 *0+\nyz""#)
        let keys = await run("eval", "keys.join(' ')").output
        #expect(keys.contains("/ a   S@ SB - 1   S* 0 S+ SEnter y Ma End z"), "\(keys)")

        #expect(!response.output.contains("\n "), "返事は相手のタブ一行だけ（ほかのタブの題名を出さない）: \(response.output)")
        #expect(await !run("page-key", "f13").ok)
    }

    /// page-type はキーで打てない字（日本語など）を入力方式で確定したのと同じく入れ、エディタにも届く。
    @Test func typesTextKeysCannotProduce() async throws {
        try await open(html: """
            <meta charset="utf-8"><title>IME</title><div id="e" contenteditable="true" style="height: 40px"></div>
            <script>
            window.inputs = [];
            e.addEventListener('beforeinput', ev => inputs.push(ev.inputType + ':' + ev.isTrusted));
            </script>
            """)
        let page = try #require(store.selected?.page)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        page.webView.frame = window.contentLayoutRect
        window.contentView = page.webView
        _ = await run("snapshot")
        _ = await run("page-click", "1")

        let response = await run("page-type", "prop(タスク) + 1")
        #expect(response.ok, "\(response.output)")
        let typed = await run("eval", "e.textContent").output
        #expect(typed == #""prop(タスク) + 1""#, "\(typed)")
        #expect(await run("eval", "inputs.includes('insertText:true')").output == "true")
    }

    /// snapshot は開いているメニューやダイアログの中身を先に出し、名前のない要素の続きは一行にまとめる。
    @Test func snapshotListsTheFrontLayerFirst() async throws {
        let cells = String(repeating: #"<div role="button"></div>"#, count: 30)
        try await open(html: """
            <meta charset="utf-8"><title>Layers</title><button>Page</button>\(cells)
            <div role="button" aria-label="元の数式に戻します。">すべての変更を破棄</div>
            <div role="menu" aria-label="型"><div role="gridcell">数式<div role="button"></div></div><div role="menuitemcheckbox">数値</div></div>
            """)
        let output = await run("snapshot", "--limit", "5").output
        let lines = output.split(separator: "\n").map(String.init)
        #expect(lines.dropFirst().first == #"（手前の層: menu "型"）"#, "\(output)")
        #expect(output.contains(#"[1] gridcell "数式"（中に名前なし: button [2]）"#), "\(output)")
        #expect(output.contains(#"[3] menuitemcheckbox "数値""#) && !output.contains("数値（字"), "名前と字が同じなら字は出さない: \(output)")
        #expect(output.contains("（ここからページ）"), "\(output)")
        #expect(output.contains(#"[4] button "Page""#), "\(output)")
        #expect(output.contains("ほか 30 個の要素を省略"), "\(output)")
        let all = await run("snapshot").output
        #expect(all.contains(#"button "元の数式に戻します。"（字: すべての変更を破棄）"#), "\(all)")
    }

    /// display: contents の要素は自分の箱を持たないが、子が見えていれば一覧に出し、click で押せる。
    @Test func snapshotListsDisplayContentsElements() async throws {
        try await open(html: """
            <meta charset="utf-8"><title>Contents</title>
            <div role="button" id="discard" style="display: contents"><span>すべての変更を破棄</span></div>
            <script>discard.addEventListener('click', () => { document.title = 'discarded'; });</script>
            """)
        let output = await run("snapshot").output
        #expect(output.contains(#"[1] button "すべての変更を破棄""#), "\(output)")
        #expect(await run("click", "1").output.contains("discarded"))
    }

    /// fill は、エディタ（contenteditable）にも入力の事象を通して入れる。番号が外枠を指していても中の欄に入れる。
    /// spellcheck の効いた欄では引用符が “ ” に置き換わる（打ったときと同じ）ので、コード向けのエディタと同じく切ってある。
    @Test func fillsContentEditableEditors() async throws {
        try await open(html: """
            <meta charset="utf-8"><title>Editor</title>
            <div role="button" id="box"><div id="e" contenteditable="true" spellcheck="false">old</div></div>
            <script>
            window.inputs = [];
            e.addEventListener('beforeinput', ev => inputs.push(ev.inputType));
            </script>
            """)
        _ = await run("snapshot")
        let response = await run("fill", "1", "prop(\"タスク\")")
        #expect(response.ok, "\(response.output)")
        let filled = await run("eval", "[e.textContent, inputs.join(' ')]").output
        #expect(filled == #"["prop(\"タスク\")","insertText"]"#, "\(filled)")
    }

    /// 合成した click で何も変わらなければ、本物の入力を試すよう添える。
    @Test func clickWithoutEffectSuggestsPageClick() async throws {
        try await open(html: """
            <title>Trusted</title>
            <button id="real">Real</button><button id="any">Any</button>
            <input type="checkbox" id="box">
            <script>
            real.addEventListener('click', e => { if (e.isTrusted) real.textContent = 'done'; });
            any.addEventListener('click', () => { any.textContent = 'done'; });
            </script>
            """)
        _ = await run("snapshot")
        #expect(await run("click", "1").output.contains("page-click 1 を試す"))
        #expect(await !run("click", "2").output.contains("page-click"))
        // チェックボックスは DOM が変わらなくても、checked が変われば効いている。
        let response = await run("click", "3")
        #expect(response.ok && !response.output.contains("page-click"), "\(response.output)")
        #expect(await run("eval", "box.checked").output == "true")
    }

    /// click でダイアログやメニューが出たら、返事で知らせる。
    @Test func clickReportsNewFrontLayers() async throws {
        try await open(html: """
            <meta charset="utf-8"><title>Menu</title><button id="show">Show</button>
            <script>
            show.addEventListener('click', () => {
              const menu = document.createElement('div');
              menu.setAttribute('role', 'menu');
              menu.setAttribute('aria-label', '型');
              menu.innerHTML = '<div role="menuitem">数式</div>';
              document.body.append(menu);
            });
            </script>
            """)
        _ = await run("snapshot")
        let response = await run("click", "1")
        #expect(response.output.contains(#"（手前の層が出た: menu "型"。"#), "\(response.output)")
    }

    @Test func evaluatesExpressionsAndStatements() async throws {
        try await open(html: "<title>T</title><p>x</p>")

        #expect(await run("eval", "1 + 2").output == "3")
        #expect(await run("eval", "document.title").output == #""T""#)
        #expect(await run("eval", "const n = 2; return { n }").output == #"{"n":2}"#)
        #expect(await run("eval", "undefined").output == "null")
        #expect(await run("eval", "document.title; 1").output == "null")
        // 式として読めない字を試しに走らせた跡が、ページの例外として残らない。
        #expect(!(await run("logs").output.contains("[exception]")))

        let failed = await run("eval", "missingFunction()")
        #expect(!failed.ok)
        #expect(failed.output.contains("missingFunction"))
    }

    @Test func reportsWindowChrome() async throws {
        var response = await run("ui")
        #expect(response.output.contains("buttons: back=disabled forward=disabled reload=disabled"))
        #expect(response.output.contains("page: empty"))

        try await open(html: "<title>One</title>")
        // 題名は読み込みの完了より遅れて届くことがあり、待たないとたまに落ちた。
        for _ in 0..<50 where store.selected?.title != "One" {
            try await Task.sleep(for: .milliseconds(20))
        }
        response = await run("ui")
        #expect(response.output.contains("window title: One"))
        #expect(response.output.contains("reload=enabled"))
        #expect(response.output.contains("page: loaded"))
    }

    @Test func collectsConsoleOutputAndExceptions() async throws {
        try await open(html: """
        <script>
        console.log('hello', { n: 1 });
        console.warn('careful');
        Promise.reject(new Error('boom'));
        </script>
        """)
        _ = await run("wait")

        var response = await run("logs")
        #expect(response.output.contains(#"[log] hello {"n":1}"#))
        #expect(response.output.contains("[warn] careful"))
        #expect(response.output.contains("[exception]"))
        #expect(response.output.contains("boom"))

        response = await run("logs", "--limit", "1", "--clear")
        #expect(!response.output.contains("hello"))
        #expect(await run("logs").output.contains("記録なし"))
    }

    /// 付けない設定のページには、ユーザースクリプトも受け口も入らず、`console` は包まれない。
    @Test func consoleIsNotCapturedWhenDisabled() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "control-console-\(UUID().uuidString).html")
        try "<title>Quiet</title><script>console.log('hidden')</script>".write(to: file, atomically: true, encoding: .utf8)
        let quiet = TabStore(factory: PageFactory(dataStore: .nonPersistent(), capturesConsole: false))
        let selected = quiet.open(URLRequest(url: file))
        for _ in 0..<100 where selected.title != "Quiet" {
            try await Task.sleep(for: .milliseconds(20))
        }
        let page = try #require(selected.page)
        let controller = page.webView.configuration.userContentController
        #expect(controller.userScripts.allSatisfy { !$0.source.contains(PageLog.handlerName) })
        let wrapped = try await page.webView.evaluateJavaScript("console.log.toString().includes('native code')")
        #expect(wrapped as? Bool == true)
        #expect(selected.log.entries.isEmpty)
    }

    @Test func logKeepsOnlyRecentEntries() {
        let log = PageLog()
        for index in 0..<(PageLog.capacity + 10) {
            log.append(level: "log", message: "\(index)")
        }
        #expect(log.entries.count == PageLog.capacity)
        #expect(log.entries.first?.message == "10")
    }

    @Test func statsListsThisProcess() async {
        let response = await run("stats")
        #expect(response.ok)
        #expect(response.output.contains("Hane (app)"))
        #expect(response.output.contains("total"))
        #expect(response.output.contains("wakeups/s"))
    }

    @Test func statsCanBeReadByMachines() async throws {
        let response = await run("stats", "--seconds", "0.2", "--json")
        #expect(response.ok)
        let object = try #require(try JSONSerialization.jsonObject(with: Data(response.output.utf8)) as? [String: Any])
        let report = try #require(object["report"] as? [String: Any])
        #expect((report["seconds"] as? Double ?? 0) >= 0.2)
        #expect(report["total"] is [String: Any])
        #expect(object["tabs"] is [String: Any])
    }

    /// ページのプロセスは WebKit の中身から引いているので、WebKit が変わると引けなくなる。それを知らせる。
    @Test func pageProcessIsFound() async throws {
        try await open(html: "<title>Process</title>")
        let tab = try #require(store.selected)
        let pid = try #require(tab.page.flatMap(PageProcess.identifier(of:)))
        #expect(pid != getpid())

        let response = await run("stats", "--seconds", "0.1", "--json")
        let object = try #require(try JSONSerialization.jsonObject(with: Data(response.output.utf8)) as? [String: Any])
        let report = try #require(object["report"] as? [String: Any])
        // 補助プロセスを特定できない環境では、アプリ本体しか並ばない。
        guard report["appOnly"] as? Bool == false else { return }
        let processes = try #require(report["processes"] as? [[String: Any]])
        let row = try #require(processes.first { $0["pid"] as? Int == Int(pid) }, "\(processes)")
        #expect(row["tabs"] as? [Int] == [tab.number])
    }

    /// 設定を別々に作るとプロセスプールも分かれ、「戻る」用のページと予備のプロセスがタブの数だけ溜まる。
    /// 設定を一つ写して使っているので、プールと環境設定は全ページで同じものになる。
    @Test func pagesShareOneProcessPool() async throws {
        try await open(html: "<title>One</title>")
        _ = await run("new")
        try await open(html: "<title>Two</title>")
        let views = store.allTabs.compactMap { $0.page?.webView }
        try #require(views.count == 2)
        let pools = views.map { $0.configuration.value(forKey: "processPool") as AnyObject }
        // AnyObject 同士を #expect の中で === で比べると、Swift 6.3.2 のコンパイラが落ちる。
        #expect(ObjectIdentifier(pools[0]) == ObjectIdentifier(pools[1]))
        // 設定画面で変えた値を開いているタブにもその場で効かせるため、環境設定も共有している。
        #expect(views.allSatisfy { $0.configuration.preferences === SharedConfiguration.preferences })
        // 別のプロファイルのページとも共有する。
        let other = PageFactory(dataStore: .nonPersistent()).makePage(opener: nil, log: PageLog()) { _ in }
        #expect(other.webView.configuration.value(forKey: "processPool") as AnyObject === pools[0])
    }

    /// `window.open` は、止めているときは操作の中から呼んだものだけ、許しているときはいつでも新しいタブで開く。
    @Test func popupsFollowTheSetting() async throws {
        let second = FileManager.default.temporaryDirectory.appending(path: "control-popup-\(UUID().uuidString).html")
        try "<title>Popped</title>".write(to: second, atomically: true, encoding: .utf8)
        let target = second.absoluteString
        // 環境設定はほかのテストのページとも共有なので、許したままにしない。
        defer { SharedConfiguration.preferences.javaScriptCanOpenWindowsAutomatically = false }
        let popup = "<title>Opener</title><script>setTimeout(() => window.open('\(target)#auto'), 50)</script>"

        #expect(await run("settings").output == "popups: block")
        try await open(html: popup)
        try await Task.sleep(for: .milliseconds(500))
        #expect(store.tabs.count == 1)

        // eval はクリックと同じく利用者の操作の中として扱われる。
        _ = await run("eval", "window.open('\(target)#click'); 1")
        try await waitForTabs(2)
        #expect(store.selected?.url?.fragment == "click")

        #expect(await run("settings", "popups", "allow").output == "popups: allow")
        _ = await run("select", "1")
        _ = await run("reload")
        try await waitForTabs(3)
        #expect(store.selected?.url?.fragment == "auto")

        #expect(await !run("settings", "popups", "maybe").ok)
        #expect(await !run("settings", "cookies", "block").ok)
    }

    /// 大きさを指定した window.open（ログインの小窓など）は別の窓で開いてページへ返し、opener でつながる。
    /// 小窓が window.close() を呼ぶと窓も閉じる。
    @Test func sizedPopupsOpenInTheirOwnWindow() async throws {
        let login = FileManager.default.temporaryDirectory.appending(path: "control-login-\(UUID().uuidString).html")
        try "<title>Login</title>".write(to: login, atomically: true, encoding: .utf8)
        try await open(html: "<title>Opener</title>")
        // 小窓の一覧はアプリ全体で一つで、並んで走るほかのテストの小窓も入るので、開いた側で見分ける。
        var popups: Int { PopupWindows.windows.count { $0.opener === store } }

        let opened = await run("eval", "window.login = window.open('\(login.absoluteString)', 'login', 'width=400,height=300'); return String(window.login !== null)")
        #expect(opened.output == "\"true\"")
        #expect(popups == 1)
        #expect(store.tabs.count == 1)
        #expect(await run("eval", "String(window.login.opener === window)").output == "\"true\"")

        // 小窓が読み終えてから閉じる。読み込みの途中で開いた側から close() すると、WebKit はその場で
        // window.closed を true にするが、あとから確定した読み込みで窓が生き返り、閉じた知らせ（webViewDidClose）も
        // 来ないことがあった。本物のログインの小窓は読み終えてから閉じるので、その順で確かめる。
        let popup = try #require(PopupWindows.windows.first { $0.opener === store })
        for _ in 0..<100 where popup.page.isLoading || popup.page.title != "Login" {
            try await Task.sleep(for: .milliseconds(20))
        }
        _ = await run("eval", "window.login.close(); 1")
        for _ in 0..<50 where popups > 0 {
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(popups == 0)
    }

    private func waitForTabs(_ count: Int) async throws {
        for _ in 0..<50 where store.tabs.count < count {
            try await Task.sleep(for: .milliseconds(50))
        }
        try #require(store.tabs.count == count)
    }

    /// 待ち受けをやめたら、そのパスにはつながらない（`quit` のあとの命令が、終わりかけの実体に吸われないため）。
    @Test func stoppedServerRefusesConnections() async throws {
        let path = FileManager.default.temporaryDirectory.appending(path: "c-\(UInt32.random(in: 0...UInt32.max)).sock").path(percentEncoded: false)
        let listener = try ControlServer.start(path: path) { request in
            ControlResponse(ok: true, output: request.args.joined(separator: " "))
        }
        let reply = await Task.detached { ControlSocket.send(["ping"], to: path) }.value
        #expect(reply?.output == "ping")
        listener.stop()
        #expect(ControlSocket.connect(to: path) == nil)
        #expect(!FileManager.default.fileExists(atPath: path))
    }

    /// 読み込む前のタブのために Web ビューを作らせない。
    @Test func pageProcessIsNotCreatedForEmptyTabs() {
        let tab = store.newTab()
        #expect(tab.page == nil)
    }

    @Test func statsRejectsTooLongMeasurements() async {
        let response = await run("stats", "--seconds", "600")
        #expect(!response.ok)
    }

    @Test func snapshotLimitIsReported() async throws {
        try await open(html: (1...5).map { "<a href='#\($0)'>L\($0)</a>" }.joined())

        let response = await run("snapshot", "--limit", "2")
        #expect(response.output.contains("[2] link"))
        #expect(!response.output.contains("[3]"))
        #expect(response.output.contains("3 個の要素を省略"))
    }

    /// `requests` はページが持っている記録を、フレームごとに読む。上限を超えた分は省いたと書く。
    @Test(.enabled(if: PageScripting.canEnterFrames, "iframe の中へ下りるのは macOS 27 から")) func listsRequestsPerFrame() async throws {
        #expect(await run("requests").output.contains("まだページがない"))
        try await open(html: "<title>Req</title><iframe srcdoc='<p>inner</p>'></iframe>")

        let response = await run("requests")
        #expect(response.ok)
        #expect(response.output.contains("main — file://"), "\(response.output)")
        #expect(response.output.contains("navigation    file://"), "\(response.output)")
        #expect(response.output.contains("frame 1 (iframe) — about:srcdoc"), "\(response.output)")
        #expect(response.output.hasSuffix("not loaded: なし"), "\(response.output)")

        let limited = await run("requests", "--limit", "0")
        #expect(limited.output.contains("件を省略（requests --limit"), "\(limited.output)")
        #expect(!limited.output.contains("navigation"), "\(limited.output)")
    }
}
