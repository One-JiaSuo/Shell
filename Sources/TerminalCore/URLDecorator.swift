import Foundation

package enum LinkTarget {
    static let schemes = ["https://", "http://", "ftp://", "mailto:", "www."]

    package static func url(_ text: String) -> URL? {
        let s = text.trimmingCharacters(in: .whitespacesAndNewlines)
            .drop(while: { "([{'\"<".contains($0) })
        let bytes = Array(s.utf8)
        return destination(String(decoding: bytes[..<end(of: bytes)], as: UTF8.self))
    }

    static func destination(_ text: String) -> URL? {
        guard !text.isEmpty, !text.contains(where: { $0.isWhitespace }),
              text.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        let lower = text.lowercased()
        guard let prefix = schemes.first(where: { lower.hasPrefix($0) }), text.count > prefix.count,
              let result = URL(string: prefix == "www." ? "https://" + text : text) else { return nil }
        if prefix == "mailto:" { return result.path.isEmpty ? nil : result }
        guard let host = result.host, !host.isEmpty else { return nil }
        return result
    }

    // 文档链接可能包含成对括号，不能直接剥掉末尾的所有右括号。
    static func end(of bytes: [UInt8]) -> Int {
        var end = bytes.count
        var balance = [UInt8: Int]()
        let pairs: [UInt8: UInt8] = [41: 40, 93: 91, 125: 123]
        while end > 0 {
            let b = bytes[end - 1]
            if let opening = pairs[b] {
                if balance[b] == nil {
                    balance[b] = bytes.reduce(0) { $0 + ($1 == b ? 1 : $1 == opening ? -1 : 0) }
                }
                guard balance[b, default: 0] > 0 else { break }
                balance[b, default: 0] -= 1
            } else if !".,;:!?*>'\"".utf8.contains(b) { break }
            end -= 1
        }
        return end
    }
}

/// 单个 PTY 串行队列独占。只修饰普通文本，不改写应用自己的 OSC 8 链接。
package final class URLDecorator {
    private enum State { case text, escape, csi, osc, string, oscEscape, stringEscape, single }
    private var state: State = .text
    private static let prefixes = LinkTarget.schemes.map { Array($0.utf8) }
    private var pending: [UInt8] = []
    private var confirmed = false
    private var boundary = true
    private var explicitLink = false
    private var oscPrefix: [UInt8] = []
    private var continuation = 0

    package init() {}
    package var hasPendingText: Bool { !pending.isEmpty }

    package func scan(_ input: ArraySlice<UInt8>) -> [UInt8] {
        var out: [UInt8] = []
        out.reserveCapacity(input.count)
        for b in input {
            // UTF-8 的续字节可能恰好等于 C1 控制码，跨次读取也要保留状态。
            if continuation > 0, b & 0xC0 == 0x80 {
                continuation -= 1
                out.append(b)
                continue
            }
            continuation = b >= 0xF0 ? 3 : b >= 0xE0 ? 2 : b >= 0xC2 ? 1 : 0
            if state != .text {
                out.append(b)
                consumeControl(b)
                continue
            }
            if b <= 32 || b >= 127 {
                finish(into: &out)
                out.append(b)
                boundary = true
                switch b {
                case 27: state = .escape
                case 0x9B: state = .csi
                case 0x9D: state = .osc
                case 0x90, 0x98, 0x9E, 0x9F: state = .string
                default: break
                }
                continue
            }
            let lower = (65...90).contains(b) ? b + 32 : b
            let possible = boundary && (lower == 104 || lower == 102 || lower == 119 || lower == 109)
            boundary = !((97...122).contains(lower) || (48...57).contains(b) || b == 95)
            guard !explicitLink, possible || !pending.isEmpty else { out.append(b); continue }
            pending.append(b)
            if confirmed {
                if pending.count >= 4096 {
                    out.append(contentsOf: pending)
                    pending.removeAll(keepingCapacity: true)
                    confirmed = false
                }
            } else {
                let folded = pending.map { (65...90).contains($0) ? $0 + 32 : $0 }
                if let prefix = Self.prefixes.first(where: { $0.starts(with: folded) }) {
                    confirmed = prefix.count == pending.count
                } else {
                    finish(into: &out)
                }
            }
        }
        return out
    }

    private func consumeControl(_ b: UInt8) {
        switch state {
        case .escape:
            switch b {
            case 91: state = .csi
            case 93: state = .osc
            case 80, 88, 94, 95: state = .string
            case 78, 79: state = .single
            default: state = .text
            }
        case .csi:
            if (64...126).contains(b) || b == 0x9C { state = .text }
        case .osc, .oscEscape:
            if b == 7 || b == 0x9C || (state == .oscEscape && b == 92) {
                if oscPrefix.starts(with: [56, 59]), let i = oscPrefix.dropFirst(2).firstIndex(of: 59) {
                    explicitLink = i + 1 < oscPrefix.count
                }
                oscPrefix.removeAll(keepingCapacity: true)
                state = .text
            } else if b == 27 { state = .oscEscape }
            else {
                state = .osc
                if oscPrefix.count < 1024 { oscPrefix.append(b) }
            }
        case .string, .stringEscape:
            if b == 0x9C || (state == .stringEscape && b == 92) { state = .text }
            else { state = b == 27 ? .stringEscape : .string }
        case .single, .text: state = .text
        }
    }

    package func flush() -> [UInt8] {
        var out: [UInt8] = []
        finish(into: &out)
        return out
    }

    private func finish(into out: inout [UInt8]) {
        guard !pending.isEmpty else { return }
        defer { pending.removeAll(keepingCapacity: true); confirmed = false }
        guard confirmed else { out.append(contentsOf: pending); return }
        let end = LinkTarget.end(of: pending)
        let label = pending[..<end]
        guard let url = LinkTarget.destination(String(decoding: label, as: UTF8.self)) else {
            out.append(contentsOf: pending)
            return
        }
        out += "\u{1B}]8;;\(url.absoluteString)\u{1B}\\".utf8
        out += label
        out += "\u{1B}]8;;\u{1B}\\".utf8
        out += pending[end...]
    }
}
