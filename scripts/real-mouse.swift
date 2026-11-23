// 本物のマウスでページの中を引きずる。scripts/real-mouse.sh から呼ぶ。
//
// 使い方: real-mouse drag <pid> <ページの高さ> <x1> <y1> <x2> <y2>
//   座標はページの中の位置（CSS の画素、拡大なし）。pid の実体のいちばん大きな窓の、下端に詰めて置かれたページとして画面の位置に直す。
//
// 持ち主のマウスを奪うので、画面の真ん中に大きな札を出して 3 秒数えてから窓を前に出して動かし、終わったらポインタを元の位置へ戻す。
// 動かしている間は札を小さくして残し、終わったら消す。
// いきなり前に出ると、持ち主の操作とぶつかるため。
import AppKit

let args = Array(CommandLine.arguments.dropFirst())
let numbers = args.dropFirst(2).compactMap(Double.init)
guard args.count == 7, args[0] == "drag", let pid = Int32(args[1]), numbers.count == 5 else {
    FileHandle.standardError.write("使い方: real-mouse drag <pid> <ページの高さ> <x1> <y1> <x2> <y2>\n".data(using: .utf8)!)
    exit(2)
}
guard CGPreflightPostEventAccess() else {
    FileHandle.standardError.write("マウスの事象を流す権限がない。システム設定のアクセシビリティで、この端末を許可する\n".data(using: .utf8)!)
    exit(1)
}

/// pid の窓のうち、いちばん大きなもの（本体の窓）の位置。画面の座標は左上から測る。
func mainWindowBounds(of pid: Int32) -> CGRect? {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return list
        .filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }
        .compactMap { info -> CGRect? in
            guard let dict = info[kCGWindowBounds as String] as? NSDictionary else { return nil }
            return CGRect(dictionaryRepresentation: dict as CFDictionary)
        }
        .max { $0.width * $0.height < $1.width * $1.height }
}

guard let window = mainWindowBounds(of: pid) else {
    FileHandle.standardError.write("pid \(pid) の窓が画面に見当たらない\n".data(using: .utf8)!)
    exit(1)
}
let pageTop = window.maxY - numbers[0]
let from = CGPoint(x: window.minX + numbers[1], y: pageTop + numbers[2])
let to = CGPoint(x: window.minX + numbers[3], y: pageTop + numbers[4])

@MainActor
final class Notice {
    static let size = NSSize(width: 640, height: 300)
    let panel: NSPanel
    let big = NSTextField(labelWithString: "")
    let message = NSTextField(labelWithString: "")

    init() {
        panel = NSPanel(contentRect: NSRect(origin: .zero, size: Self.size),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .screenSaver
        panel.ignoresMouseEvents = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let box = NSVisualEffectView(frame: NSRect(origin: .zero, size: Self.size))
        box.material = .hudWindow
        box.state = .active
        box.wantsLayer = true
        box.layer?.cornerRadius = 24
        big.font = .systemFont(ofSize: 140, weight: .bold)
        big.alignment = .center
        big.frame = NSRect(x: 0, y: 90, width: Self.size.width, height: 180)
        message.font = .systemFont(ofSize: 28, weight: .semibold)
        message.alignment = .center
        message.frame = NSRect(x: 20, y: 36, width: Self.size.width - 40, height: 40)
        box.addSubview(big)
        box.addSubview(message)
        panel.contentView = box
        // 持ち主が見ている画面（ポインタのある画面）の真ん中に、どこを見ていても目に入る大きさで出す。
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main!
        let area = screen.visibleFrame
        panel.setFrameOrigin(NSPoint(x: area.midX - Self.size.width / 2, y: area.midY - Self.size.height / 2))
    }

    func show(_ bigText: String, _ text: String) {
        big.stringValue = bigText
        message.stringValue = text
        panel.orderFrontRegardless()
    }

    /// 動かしている間は小さくして残し、消えたことで終わったと分かるようにする。
    func shrink(_ text: String) {
        let size = NSSize(width: 460, height: 72)
        let center = NSPoint(x: panel.frame.midX, y: panel.frame.midY)
        big.isHidden = true
        message.stringValue = text
        message.font = .systemFont(ofSize: 22, weight: .semibold)
        message.frame = NSRect(x: 16, y: (size.height - 30) / 2, width: size.width - 32, height: 30)
        panel.contentView?.frame = NSRect(origin: .zero, size: size)
        panel.setFrame(NSRect(x: center.x - size.width / 2, y: center.y - size.height / 2, width: size.width, height: size.height), display: true)
    }
}

func post(_ type: CGEventType, _ point: CGPoint, source: CGEventSource?) {
    CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left)!.post(tap: .cghidEventTap)
}

@MainActor
func run() async {
    let notice = Notice()
    for n in [3, 2, 1] {
        notice.show("\(n)", "Hane の確かめでマウスを使います")
        try? await Task.sleep(for: .seconds(1))
    }
    notice.shrink("Hane の確かめでマウスを使っています")
    // 別のアプリからの前に出す頼みは macOS が聞き流すことがあるので、System Events に頼む。
    let front = Process()
    front.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
    front.arguments = ["-e", "tell application \"System Events\" to set frontmost of (first process whose unix id is \(pid)) to true"]
    try? front.run()
    front.waitUntilExit()
    try? await Task.sleep(for: .milliseconds(300))

    let source = CGEventSource(stateID: .hidSystemState)
    let saved = CGEvent(source: nil)!.location
    post(.mouseMoved, from, source: source)
    try? await Task.sleep(for: .milliseconds(150))
    post(.leftMouseDown, from, source: source)
    try? await Task.sleep(for: .milliseconds(150))
    // 一度に飛ぶと WebKit がドラッグを始めないので、少しずつ動かす。
    let steps = 30
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        post(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t), source: source)
        try? await Task.sleep(for: .milliseconds(30))
    }
    try? await Task.sleep(for: .milliseconds(300))
    post(.leftMouseDragged, to, source: source)
    try? await Task.sleep(for: .milliseconds(200))
    post(.leftMouseUp, to, source: source)
    try? await Task.sleep(for: .milliseconds(200))
    post(.mouseMoved, saved, source: source)
    print("dragged (\(Int(from.x)), \(Int(from.y))) -> (\(Int(to.x)), \(Int(to.y))) on screen")
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
Task { @MainActor in await run() }
app.run()
