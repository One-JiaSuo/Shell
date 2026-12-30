import Foundation

package enum SessionPolicy {
    package static func droppedPaths(_ paths: [String]) -> String? {
        guard !paths.isEmpty, paths.allSatisfy({ $0.hasPrefix("/") && !needsPasteReview($0) }) else { return nil }
        let result = paths.map { "'" + $0.replacingOccurrences(of: "'", with: "'\\''") + "'" }.joined(separator: " ")
        return needsPasteReview(result) ? nil : result
    }

    package static func font(_ value: Int) -> Int { min(32, max(9, value)) }
    package static func opacity(_ value: Double) -> Double { value.isFinite ? min(1, max(0.55, value)) : 1 }

    package static func matches(_ query: String, title: String, path: String) -> Bool {
        let text = title + " " + path
        return query.split(whereSeparator: { $0.isWhitespace }).allSatisfy {
            text.localizedStandardContains(String($0))
        }
    }

    package static func needsPasteReview(_ text: String) -> Bool {
        text.utf8.count > 16_384 || text.unicodeScalars.contains {
            $0.value < 32 || (127...159).contains($0.value) || $0 == "\u{2028}" || $0 == "\u{2029}"
        }
    }

    package enum PasteMode: Int {
        case smart, always, direct

        package static func current(_ defaults: UserDefaults = .standard) -> Self {
            if let value = defaults.object(forKey: "pasteMode") as? Int, let mode = Self(rawValue: value) { return mode }
            return defaults.bool(forKey: "confirmTextPaste") ? .always : .smart
        }

        package func shouldAsk(_ text: String) -> Bool {
            self == .always || (self == .smart && SessionPolicy.needsPasteReview(text))
        }
    }

    package static func canPasteText(_ text: String) -> Bool {
        !text.isEmpty && text.utf8.count <= 1_048_560 && !text.unicodeScalars.contains {
            let n = $0.value
            return (n < 32 && n != 9 && n != 10 && n != 13) || (127...159).contains(n)
        }
    }

    package static func needsCloseReview(total: Int, busy: Int) -> Bool { total > 1 || busy > 0 }

    package static func usableDirectory(_ path: String?) -> String {
        var directory: ObjCBool = false
        guard let path, path.hasPrefix("/"), !path.utf8.contains(0),
              FileManager.default.fileExists(atPath: path, isDirectory: &directory), directory.boolValue,
              FileManager.default.isExecutableFile(atPath: path) else { return NSHomeDirectory() }
        return path
    }
}

/// 仅保存本次运行中手动关闭的标签元数据，不落盘、不回放命令。
package struct ClosedTabs {
    package struct Entry {
        package let directory: String?
        package let title: String?
        package let nickname: String?
        package let group: String?
        package let marker: Int
        package let pinned: Bool
    }
    private var items: [Entry] = []
    package init() {}
    package var isEmpty: Bool { items.isEmpty }
    package mutating func record(directory: String?, title: String?, nickname: String? = nil,
                                 group: String? = nil, marker: Int = 0, pinned: Bool = false) {
        if items.count == 10 { items.removeFirst() }
        items.append(Entry(directory: directory, title: title, nickname: nickname, group: group, marker: marker, pinned: pinned))
    }
    package mutating func take() -> Entry? { items.popLast() }
}
