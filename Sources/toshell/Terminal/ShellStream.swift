import Foundation
import TerminalCore

/// PTY 队列解析标记；主线程可同步停采。锁内事件只异步投递，不等待主线程。
final class ShellStream {
    static var scriptDirectory: String? {
        var resources = Bundle.main.resourceURL
#if DEBUG
        if Bundle.main.bundleURL.pathExtension != "app" {
            resources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Resources")
        }
#endif
        guard let dir = resources?.appendingPathComponent("Shell"),
              FileManager.default.isReadableFile(atPath: dir.appendingPathComponent(".zshenv").path) else { return nil }
        return dir.path
    }

    enum Event {
        case line(String?)
        case draft
        case begin(String, String, Date)
        case end(Int, TimeInterval, String, Bool)
    }
    private let marker: Data
    private var pending = Data()
    private var started: TimeInterval?
    private var output = Data()
    private var truncated = false
    private let lock = NSLock()
    private var paused = false
    private var generation: UInt64 = 0
    private var discardBody = false
    private var ignorePartialMarker = false
    private let deliver: (Event, UInt64) -> Void
    static let limit = 256 * 1024

    init(channel: String, emit: @escaping (Event, UInt64) -> Void) {
        marker = Data("\u{1b}]777;\(channel);".utf8)
        self.deliver = emit
    }

    private func emit(_ event: Event) { deliver(event, generation) }

    func setRecordingPaused(_ value: Bool, generation: UInt64) {
        lock.lock(); defer { lock.unlock() }
        self.generation = generation
        paused = value
        started = nil
        output = Data()
        truncated = false
        // 私有标记可能跨多个 PTY 包，不能把未收完的正文泄漏到终端或带入下一代。
        if pending.starts(with: marker) {
            pending = Data()
            discardBody = true
        } else if !pending.isEmpty { ignorePartialMarker = true }
    }

#if DEBUG
    var pendingOutputBytes: Int {
        lock.lock(); defer { lock.unlock() }
        return output.count
    }
#endif

    func scan(_ bytes: ArraySlice<UInt8>) -> [UInt8] {
        lock.lock(); defer { lock.unlock() }
        if discardBody {
            guard let end = bytes.firstIndex(of: 7) else { return [] }
            discardBody = false
            pending.append(contentsOf: bytes[(end + 1)...])
        } else { pending.append(contentsOf: bytes) }
        var visible = [UInt8]()
        func forward(_ data: Data) {
            visible.append(contentsOf: data)
            if !paused && started != nil {
                let space = Self.limit - output.count
                output.append(data.prefix(space))
                if data.count > space { truncated = true }
            }
        }
        var i = pending.startIndex
        while i < pending.endIndex {
            guard let esc = pending[i...].firstIndex(of: 27) else {
                forward(pending[i...]); i = pending.endIndex; break
            }
            forward(pending[i..<esc])
            i = esc
            if pending.count - (i - pending.startIndex) < marker.count, marker.starts(with: pending[i...]) { break }
            guard pending[i...].starts(with: marker) else { ignorePartialMarker = false; forward(pending[i...i]); i += 1; continue }
            let start = i + marker.count
            if ignorePartialMarker || (paused && start < pending.endIndex && pending[start] == 66) {
                ignorePartialMarker = false
                guard let end = pending[start...].firstIndex(of: 7) else {
                    discardBody = true; i = pending.endIndex; break
                }
                i = end + 1
                continue
            }
            guard let end = pending[start...].firstIndex(of: 7) else {
                if pending.endIndex - start < 32768 { break }
                forward(pending[i...i]); i += 1; continue
            }
            handle(pending[start..<end])
            i = end + 1
        }
        pending = i == pending.endIndex ? Data() : Data(pending[i...])
        return visible
    }

    private func handle(_ data: Data) {
        if paused {
            switch data.first {
            case 89: emit(.draft)
            case 88: emit(.line(nil))
            case 76: emit(data.count == 1 ? .line("") : .draft)
            default: break
            }
            return
        }
        guard let kind = data.first, let text = String(data: data.dropFirst(), encoding: .utf8) else { return }
        switch kind {
        case 76: emit(Self.privateInput(text) ? .draft : .line(text)) // L
        case 89: emit(.draft) // Y：有未提交内容，但不传递文本
        case 88: emit(.line(nil)) // X
        case 66: // B: 执行前的目录和未经展开的命令
            guard let tab = text.firstIndex(of: "\t") else { return }
            let command = String(text[text.index(after: tab)...])
            guard !command.isEmpty, !Self.privateInput(command) else { return }
            started = ProcessInfo.processInfo.systemUptime
            output.removeAll(keepingCapacity: true)
            truncated = false
            emit(.begin(command, String(text[..<tab]), Date()))
        case 68: // D: 下一个提示符前的退出码
            guard let started, let status = Int(text) else { return }
            let elapsed = ProcessInfo.processInfo.systemUptime - started
            self.started = nil
            emit(.end(status, elapsed, Self.plainOutput(output), truncated))
            output = Data()
        default: break
        }
    }

    private static let sensitive = try! NSRegularExpression(pattern: #"(?i)(password|passwd|secret|token|api[_-]?key|authorization:|private[_-]?key|://[^/\s]+:[^/\s]+@|(?:^|\s)(?:-p|--pass)\s*\S+)"#)
    static func privateInput(_ text: String) -> Bool {
        text.first?.isWhitespace == true || SessionPolicy.needsPasteReview(text) ||
            sensitive.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    static func plainOutput(_ bytes: Data) -> String {
        let raw = String(decoding: bytes, as: UTF8.self)
        // 不把全屏应用的重绘帧当成日志。去掉 OSC、CSI 和 zsh 的行尾补齐标记。
        if raw.contains("\u{1b}[?1049h") || raw.contains("\u{1b}[?47h") { return "（全屏程序，未保留画面）" }
        return raw.replacingOccurrences(of: #"\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[()][A-Za-z0-9]|.)"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"[%#] *\r+ *\r*$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: #"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]"#, with: "", options: .regularExpression)
    }
}
