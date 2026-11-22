import AppKit

/// `key`（窓まわりへ）と `page-key`（ページへ）で書くキーの名前を、仮想キーコードと文字に引き直す。
enum KeySpec {
    /// `key` のキー。小文字にしてから読む。
    static func windowKey(from spec: String) throws -> (flags: NSEvent.ModifierFlags, code: UInt16, characters: String) {
        var parts = spec.lowercased().split(separator: "+").map(String.init)
        guard let name = parts.popLast() else { throw ControlError("キーがない。") }
        let flags = try modifiers(from: parts)
        guard let (keyCode, characters) = keys[name] else {
            let named = keys.keys.filter { letterKeys[$0] == nil }.sorted()
            throw ControlError("知らないキー: \(name)（a〜z, \(named.joined(separator: ", "))）")
        }
        // 本物のキーボードと同じく、Shift つきの英字は大文字で届ける。小文字のままだと ⇧⌘T が ⌘T の項目に取られる。
        return (flags, keyCode, flags.contains(.shift) && letterKeys[name] != nil ? characters.uppercased() : characters)
    }

    /// `page-key` と `page-type` が送る一つのキー。
    struct PageKey {
        let code: UInt16
        let characters: String
        let ignoringModifiers: String
        let modifiers: NSEvent.ModifierFlags
    }

    /// `page-key` のキー。`key` と同じ書き方に、大文字（Shift つきの英字）と Shift で打つ記号（@ や * など）を加える。
    static func pageKey(from spec: String) throws -> PageKey {
        var parts = spec.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
        // 「+」そのものは区切りと重なるので、末尾の空っぽ二つを「+」のキーと読む（+ や cmd++）。
        if parts.count >= 2, parts.suffix(2).allSatisfy(\.isEmpty) {
            parts.removeLast(2)
            parts.append("+")
        }
        guard let last = parts.popLast(), !last.isEmpty else { throw ControlError("キーがない: \(spec)") }
        let modifiers = try Self.modifiers(from: parts.map { $0.lowercased() })
        let name = last.count == 1 ? last : last.lowercased()
        guard let key = key(named: name, modifiers: modifiers) else {
            let named = keys.keys.filter { letterKeys[$0] == nil }.sorted()
            throw ControlError("知らないキー: \(name)（a〜z、A〜Z, \(named.joined(separator: " ")), \(shiftedSymbols.keys.sorted().joined(separator: " "))）")
        }
        return key
    }

    /// `page-type` で打つ一文字ぶんのキー。US 配列のキーボードで打つのと同じキーにする。打てない字なら nil。
    static func typedKey(for character: Character) -> PageKey? {
        switch character {
        case " ": key(named: "space", modifiers: [])
        case "\n", "\r", "\r\n": key(named: "return", modifiers: [])
        case "\t": key(named: "tab", modifiers: [])
        default: character.isASCII && !character.isWhitespace ? key(named: String(character), modifiers: []) : nil
        }
    }

    private static func key(named name: String, modifiers: NSEvent.ModifierFlags) -> PageKey? {
        var modifiers = modifiers
        var base = name
        if let shifted = shiftedSymbols[name] {
            modifiers.insert(.shift)
            base = shifted
        } else if name.count == 1, let letter = name.first, letter.isUppercase, letter.isASCII {
            modifiers.insert(.shift)
            base = name.lowercased()
        }
        guard let (code, plain) = keys[base] else { return nil }
        // 本物のキーボードと同じく、Shift つきなら Shift で打てる字（大文字や記号）を届ける。
        let characters = modifiers.contains(.shift) ? (letterKeys[base] != nil ? plain.uppercased() : shiftedCharacters[plain] ?? plain) : plain
        return PageKey(code: code, characters: characters, ignoringModifiers: plain, modifiers: modifiers)
    }

    static func modifiers(from names: [String]) throws -> NSEvent.ModifierFlags {
        var flags: NSEvent.ModifierFlags = []
        for name in names {
            switch name {
            case "cmd": flags.insert(.command)
            case "ctrl": flags.insert(.control)
            case "opt", "alt": flags.insert(.option)
            case "shift": flags.insert(.shift)
            default: throw ControlError("知らない修飾キー: \(name)（cmd, ctrl, opt, shift）")
            }
        }
        return flags
    }

    /// 送れるキー。値は仮想キーコード（US 配列の位置）と、そのキーが打ち出す文字。
    private static let keys: [String: (UInt16, String)] = [
        "1": (18, "1"), "2": (19, "2"), "3": (20, "3"), "4": (21, "4"), "5": (23, "5"),
        "6": (22, "6"), "7": (26, "7"), "8": (28, "8"), "9": (25, "9"), "0": (29, "0"),
        "-": (27, "-"), "=": (24, "="), "[": (33, "["), "]": (30, "]"), "\\": (42, "\\"),
        ";": (41, ";"), "'": (39, "'"), ",": (43, ","), ".": (47, "."), "/": (44, "/"), "`": (50, "`"),
        "up": (126, function(NSUpArrowFunctionKey)),
        "down": (125, function(NSDownArrowFunctionKey)),
        "left": (123, function(NSLeftArrowFunctionKey)),
        "right": (124, function(NSRightArrowFunctionKey)),
        "home": (115, function(NSHomeFunctionKey)),
        "end": (119, function(NSEndFunctionKey)),
        "pageup": (116, function(NSPageUpFunctionKey)),
        "pagedown": (121, function(NSPageDownFunctionKey)),
        "forwarddelete": (117, function(NSDeleteFunctionKey)),
        "return": (36, "\r"),
        "escape": (53, "\u{1b}"),
        "delete": (51, "\u{7f}"),
        "tab": (48, "\t"),
        "space": (49, " "),
    ].merging(letterKeys) { $1 }

    private static func function(_ key: Int) -> String {
        String(UnicodeScalar(UInt32(key))!)
    }

    /// Shift で打つ記号と、そのキーの Shift なしの字。
    private static let shiftedSymbols: [String: String] = [
        "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
        "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/", "~": "`",
    ]

    /// Shift なしの字から、Shift つきで打てる字へ。
    private static let shiftedCharacters = Dictionary(uniqueKeysWithValues: shiftedSymbols.map { ($0.value, $0.key) })

    /// 英字キー。仮想キーコードは並びが文字の順ではない（US 配列の位置で決まっている）。
    private static let letterKeys: [String: (UInt16, String)] = {
        let codes: [Character: UInt16] = [
            "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12,
            "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38,
            "k": 40, "n": 45, "m": 46,
        ]
        return Dictionary(uniqueKeysWithValues: codes.map { (String($0.key), ($0.value, String($0.key))) })
    }()
}
