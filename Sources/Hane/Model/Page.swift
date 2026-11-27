import AppKit
import Observation
import WebKit

/// ページ側から新しいタブを開いてもらうための窓口。
@MainActor
protocol TabOpening: AnyObject {
    func openTab(with request: URLRequest, inBackground: Bool)
    /// タブのページが `window.close()` で自分を閉じた。
    func closeTab(_ tab: Tab)
    /// タブのページの中のキー操作から頼まれたこと。
    func perform(_ command: KeyCommand, from tab: Tab)
    /// タブのページが自分だけのアイコンを示した、または示さなくなった（`Tab.pageIcon`）。
    func pageIconChanged(in tab: Tab)
}

/// タブや小窓が今読み込んでいるページ。`WKWebView` を一つ持ち、画面と操作に要る値を Observable にして見せる。
///
/// `WebPage` を使わないのは、足りない所を埋めるのに WebKit の中を差し替える裏技が要ったため
/// （プロセスプールと環境設定の共有、`window.open` の受け口）。`WKWebView` ならどれも公開の API で済み、
/// 戻る・進むの履歴を書き出して戻せる（`interactionState`）ので、タブを眠らせても履歴を失わない。
///
/// 読み込みの節目、ダウンロード、ページが利用者に尋ねるものは、タブでも小窓でもここの案内役が受ける
/// （受けないと WebKit が黙って取り消すので、受け口を一か所にしておく）。
///
/// ページを手放すと Web ビューごとページのプロセスも返る。いつ手放すかは持ち主（`Tab` か `PopupWindow`）が決める。
@MainActor
@Observable
final class Page {
    /// 読み込みの節目。`Tab` が履歴の記録や失敗の表示に使う。
    enum Event {
        case started, committed, finished
        /// ページの題名が変わった。空の題名では知らせない。
        case titleChanged(String)
        /// 失敗の文言。利用者による中断のように見せなくてよい失敗なら `nil`。
        case failed(String?)
        /// 上のフレームでページの中のリンクをたどり始めた。履歴で「リンクから来た」と数える。
        case linkFollowed
        /// ページが `window.close()` で自分を閉じた。タブなら閉じ、小窓なら窓を閉じる。
        case closeRequested
        /// ページの中のキー操作が、ブラウザにしかできないことを頼んできた（`KeyNavigation`）。
        case keyCommand(KeyCommand)
    }

    private(set) var url: URL?
    private(set) var title = ""
    private(set) var isLoading = false
    private(set) var estimatedProgress = 0.0
    private(set) var canGoBack = false
    private(set) var canGoForward = false

    @ObservationIgnored let webView: WKWebView
    @ObservationIgnored private let delegate: Delegate
    @ObservationIgnored private let onEvent: @MainActor (Event) -> Void
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []

    /// `configuration` は Web ビューの設定。`window.open` で開く小窓では、WebKit が渡したものをそのまま使う。
    /// `opener` は、このページから新しいタブや小窓を開くときに頼む先。弱く持つので循環しない。
    /// `downloads` は、このページから始まったダウンロードを引き受ける先。
    init(
        configuration: WKWebViewConfiguration,
        opener: (any TabOpening)?,
        downloads: Downloads,
        log: PageLog,
        onEvent: @escaping @MainActor (Event) -> Void
    ) {
        webView = WKWebView(frame: .zero, configuration: configuration)
        self.onEvent = onEvent
        delegate = Delegate(opener: opener, downloads: downloads, onEvent: onEvent)
        webView.navigationDelegate = delegate
        webView.uiDelegate = delegate
        webView.allowsBackForwardNavigationGestures = true
        webView.isInspectable = true
        PageLog.route(from: webView, to: log)
        KeyNavigation.route(from: webView, to: self)
        observe()
    }

    // MARK: 操作

    func load(_ request: URLRequest) {
        webView.load(request)
    }

    func goBack() {
        webView.goBack()
    }

    func goForward() {
        webView.goForward()
    }

    func reload() {
        webView.reload()
    }

    /// キャッシュを使わず、元のサーバーから取り直す。
    func reloadFromOrigin() {
        webView.reloadFromOrigin()
    }

    func stopLoading() {
        webView.stopLoading()
    }

    /// キー操作から頼まれたことを、持ち主（タブか小窓）へ渡す。
    func receive(_ command: KeyCommand) {
        onEvent(.keyCommand(command))
    }

    /// 戻る・進むの履歴と今の位置の控え。眠らせるときと閲覧状態の保存に使う。中身は WebKit だけが読める。
    var interactionState: Data? {
        webView.interactionState as? Data
    }

    /// 控えから履歴を戻し、そのとき開いていたページを読み込む。戻せなければ `false`
    /// （WebKit の版が変わって控えを読めないときなど。そのときは呼んだ側がアドレスから読み込む）。
    func restore(_ state: Data) -> Bool {
        webView.interactionState = state
        return webView.backForwardList.currentItem != nil
    }

    /// 眠らせると困る最中か。音や動画を流している、カメラやマイクを使っている。
    func isBusy() async -> Bool {
        if webView.cameraCaptureState != .none || webView.microphoneCaptureState != .none { return true }
        return await webView.requestMediaPlaybackState() == .playing
    }

    /// `frame` を省くと主フレームで走らせる。
    func callJavaScript(_ body: String, arguments: [String: Any], in frame: WKFrameInfo? = nil, contentWorld: WKContentWorld) async throws -> Any? {
        try await webView.callAsyncJavaScript(body, arguments: arguments, in: frame, contentWorld: contentWorld)
    }

    /// ページの中の位置（CSS の画素。表示している範囲の左上から）にメニューを出す。選ぶか閉じるまで戻らない。
    func popUp(_ menu: NSMenu, at point: CGPoint) {
        menu.popUp(positioning: nil, at: viewLocation(of: point), in: webView)
    }

    /// ページの中の位置（CSS の画素）を、Web ビューの座標に直す。
    private func viewLocation(of point: CGPoint) -> CGPoint {
        let scale = webView.pageZoom * webView.magnification
        var location = CGPoint(x: point.x * scale, y: point.y * scale)
        if !webView.isFlipped { location.y = webView.bounds.height - location.y }
        return location
    }

    // MARK: 外からの入力（hanectl）

    /// 窓に載って見えているか。見えていないページには入力を渡せない。
    var canReceiveInput: Bool {
        webView.window != nil && !webView.isHidden
    }

    /// ページの中の位置（CSS の画素）を押して離す。ページには利用者が押したのと同じ本物の事象（`isTrusted`）として届く。
    ///
    /// 窓（`NSWindow.sendEvent`）を通さず Web ビューへ直に渡す。窓を通すと、アプリが裏にいるときページまで届かなかった。
    func click(at point: CGPoint, right: Bool, modifiers: NSEvent.ModifierFlags) -> Bool {
        guard canReceiveInput, let window = webView.window else { return false }
        window.makeFirstResponder(webView)
        let location = webView.convert(viewLocation(of: point), to: nil)
        let types: [NSEvent.EventType] = right ? [.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp]
        for type in types {
            guard let event = Self.mouseEvent(type, at: location, modifiers: modifiers, in: window) else { return false }
            switch type {
            case .leftMouseDown: webView.mouseDown(with: event)
            case .leftMouseUp: webView.mouseUp(with: event)
            case .rightMouseDown: webView.rightMouseDown(with: event)
            default: webView.rightMouseUp(with: event)
            }
        }
        return true
    }

    /// ポインタをページの中の位置（CSS の画素）へ動かす。アプリが裏にいるとき WebKit はポインタの動きを捨てるので、
    /// 前面にいるときしか効かない。
    func moveMouse(to point: CGPoint) -> Bool {
        guard canReceiveInput, let window = webView.window else { return false }
        let location = webView.convert(viewLocation(of: point), to: nil)
        guard let event = Self.mouseEvent(.mouseMoved, at: location, modifiers: [], in: window) else { return false }
        // Web ビューの mouseMoved を直に呼んでもページに届かなかった。窓を通すと届く。
        window.sendEvent(event)
        return true
    }

    /// キーを押して離す。ページには本物のキー（`isTrusted`）として届く。
    func press(keyCode: UInt16, characters: String, ignoringModifiers: String, modifiers: NSEvent.ModifierFlags) -> Bool {
        guard canReceiveInput, let window = webView.window else { return false }
        if window.firstResponder !== webView { window.makeFirstResponder(webView) }
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            guard let event = NSEvent.keyEvent(
                with: type, location: .zero, modifierFlags: modifiers,
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, characters: characters, charactersIgnoringModifiers: ignoringModifiers,
                isARepeat: false, keyCode: keyCode
            ) else { return false }
            if type == .keyDown { webView.keyDown(with: event) } else { webView.keyUp(with: event) }
        }
        return true
    }

    /// 文字列を、入力方式で確定したのと同じ道でページへ入れる。キーで打てない字（日本語など）のため。
    func insertText(_ text: String) -> Bool {
        guard canReceiveInput, let window = webView.window else { return false }
        if window.firstResponder !== webView { window.makeFirstResponder(webView) }
        webView.insertText(text)
        return true
    }

    private static func mouseEvent(
        _ type: NSEvent.EventType, at location: NSPoint, modifiers: NSEvent.ModifierFlags, in window: NSWindow
    ) -> NSEvent? {
        let pressing = type == .leftMouseDown || type == .rightMouseDown
        return NSEvent.mouseEvent(
            with: type, location: location, modifierFlags: modifiers, timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, eventNumber: 0,
            clickCount: type == .mouseMoved ? 0 : 1, pressure: pressing ? 1 : 0)
    }

    /// 画面に出ている範囲を PNG にする。`fullPage` なら、画面の外も含めたページ全体を撮る。
    func snapshot(fullPage: Bool) async throws -> Data {
        guard fullPage else {
            return try Self.png(from: try await webView.takeSnapshot(configuration: nil))
        }
        // macOS の takeSnapshot は画面に見えている所しか描かず、外は白くなる。PDF ならページ全体を描くので、それを画像に直す。
        let pdf = try await webView.pdf(configuration: WKPDFConfiguration())
        guard let page = NSPDFImageRep(data: pdf) else { throw CocoaError(.fileReadCorruptFile) }
        let scale = webView.window?.backingScaleFactor ?? 2
        let size = page.bounds.size
        guard let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ), let context = NSGraphicsContext(bitmapImageRep: bitmap) else { throw CocoaError(.fileWriteUnknown) }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        page.draw(in: NSRect(x: 0, y: 0, width: size.width * scale, height: size.height * scale))
        NSGraphicsContext.restoreGraphicsState()
        guard let png = bitmap.representation(using: .png, properties: [:]) else { throw CocoaError(.fileWriteUnknown) }
        return png
    }

    private static func png(from image: NSImage) throws -> Data {
        guard let tiff = image.tiffRepresentation,
              let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
        else { throw CocoaError(.fileWriteUnknown) }
        return png
    }

    /// 手放す前に呼ぶ。見張りと案内役を外し、読み込みを打ち切る。
    func tearDown() {
        observations = []
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
    }

    // MARK: 内部

    /// Web ビューの値が変わったら写す。KVO の知らせはメインスレッドで届く。
    private func observe() {
        observations = [
            webView.observe(\.url) { [weak self] _, _ in MainActor.assumeIsolated { self?.sync() } },
            webView.observe(\.title) { [weak self] _, _ in MainActor.assumeIsolated { self?.sync() } },
            webView.observe(\.isLoading) { [weak self] _, _ in MainActor.assumeIsolated { self?.sync() } },
            webView.observe(\.estimatedProgress) { [weak self] _, _ in MainActor.assumeIsolated { self?.sync() } },
            webView.observe(\.canGoBack) { [weak self] _, _ in MainActor.assumeIsolated { self?.sync() } },
            webView.observe(\.canGoForward) { [weak self] _, _ in MainActor.assumeIsolated { self?.sync() } },
        ]
        sync()
    }

    /// 変わった値だけを入れる。同じ値を入れても画面の見張りが動くので、比べてから入れる。
    private func sync() {
        if url != webView.url { url = webView.url }
        let title = webView.title ?? ""
        if self.title != title {
            self.title = title
            if !title.isEmpty { onEvent(.titleChanged(title)) }
        }
        if isLoading != webView.isLoading { isLoading = webView.isLoading }
        if estimatedProgress != webView.estimatedProgress { estimatedProgress = webView.estimatedProgress }
        if canGoBack != webView.canGoBack { canGoBack = webView.canGoBack }
        if canGoForward != webView.canGoForward { canGoForward = webView.canGoForward }
    }

    /// 読み込みの節目、新しいタブ・小窓の頼み、ダウンロード、利用者に尋ねるものを受ける。
    /// `Page` とは分けて、Web ビューから `Page` へ循環させない。
    private final class Delegate: NSObject, WKNavigationDelegate, WKUIDelegate {
        weak var opener: (any TabOpening)?
        let downloads: Downloads
        let onEvent: @MainActor (Event) -> Void

        init(opener: (any TabOpening)?, downloads: Downloads, onEvent: @escaping @MainActor (Event) -> Void) {
            self.opener = opener
            self.downloads = downloads
            self.onEvent = onEvent
        }

        /// `download` 属性のリンクはダウンロードにする。
        /// `target="_blank"` のように新しい窓を求めるリンクと、Command キーを押しながらのクリックは新しいタブに振り替える。
        /// `window.open` はここを通らず、下の `createWebViewWith` に来る。
        func webView(
            _ webView: WKWebView,
            decidePolicyFor action: WKNavigationAction,
            preferences: WKWebpagePreferences
        ) async -> (WKNavigationActionPolicy, WKWebpagePreferences) {
            if action.shouldPerformDownload { return (.download, preferences) }
            let wantsNewWindow = action.targetFrame == nil
            let commandClick = action.navigationType == .linkActivated && action.modifierFlags.contains(.command)
            guard wantsNewWindow || commandClick, let opener, action.request.url != nil else {
                if action.navigationType == .linkActivated, action.targetFrame?.isMainFrame == true {
                    onEvent(.linkFollowed)
                }
                return (.allow, preferences)
            }
            opener.openTab(with: action.request, inBackground: commandClick)
            return (.cancel, preferences)
        }

        /// 表示できない型と、添付ファイルとして送られてきたものはダウンロードにする。
        /// 任せたままだと WebKit は読み込みを打ち切るだけで、何も保存されない。
        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
            let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")
            let isAttachment = disposition?.lowercased().hasPrefix("attachment") ?? false
            return response.canShowMIMEType && !isAttachment ? .allow : .download
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            downloads.start(download)
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            downloads.start(download)
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            onEvent(.started)
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            onEvent(.committed)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            onEvent(.finished)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
            onEvent(.failed(Self.message(for: error)))
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
            onEvent(.failed(Self.message(for: error)))
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            Diagnostics.pageProcessTerminated(at: webView.url)
            onEvent(.failed("ページを表示するプロセスが終了しました。再読み込みしてください。"))
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for action: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            PopupWindows.create(
                with: configuration, for: action, features: windowFeatures, from: webView, opener: opener, downloads: downloads)
        }

        func webViewDidClose(_ webView: WKWebView) {
            onEvent(.closeRequested)
        }

        // MARK: 利用者に尋ねるもの

        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
            await PageDialogs.alert(message, from: frame, in: webView)
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
            await PageDialogs.confirm(message, from: frame, in: webView)
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptTextInputPanelWithPrompt prompt: String,
            defaultText: String?,
            initiatedByFrame frame: WKFrameInfo
        ) async -> String? {
            await PageDialogs.prompt(prompt, defaultText: defaultText, from: frame, in: webView)
        }

        func webView(
            _ webView: WKWebView,
            runOpenPanelWith parameters: WKOpenPanelParameters,
            initiatedByFrame frame: WKFrameInfo
        ) async -> [URL]? {
            await PageDialogs.chooseFiles(parameters, in: webView)
        }

        /// 表示すべき失敗なら文言を返す。利用者による中断などは `nil`。
        private static func message(for error: any Error) -> String? {
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled { return nil }
            // 102: ダウンロードなどでフレームの読み込みが打ち切られた場合。
            if nsError.domain == "WebKitErrorDomain", nsError.code == 102 { return nil }
            return nsError.localizedDescription
        }
    }
}
