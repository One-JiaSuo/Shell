import Cocoa
import SwiftTerm
import TerminalCore

// 双击打开链接：复用 SwiftTerm 双击时的 smart word 选区（整条 URL），识别后直接打开
// 基类必须用裸 TerminalView：LocalProcessTerminalView.setup() 在 init 里把输入通道
// 硬绑到它内部休眠的 LocalProcess（replaceDelivery，internal，无法改写），键盘输入到不了自管 PTY。
@MainActor
final class LinkTerminalView: TerminalView, TerminalViewDelegate {
    weak var processDelegate: TerminalViewDelegate?
    var onTerminated: ((Int32?) -> Void)?
    var onFocus: (() -> Void)?
    var onLaunchError: ((String) -> Void)?
    let channel = UUID()
    private(set) var editLine: String?
    private(set) var hasDraft = false
    var speechDraft = ""
    private var recordingGeneration: UInt64 = 0

    func setRecordingPaused(_ value: Bool) {
        recordingGeneration &+= 1
        ptyBridge?.setRecordingPaused(value, generation: recordingGeneration)
        if hasDraft { editLine = nil }
    }

#if DEBUG
    var pendingOutputBytes: Int { ptyBridge?.pendingOutputBytes ?? 0 }
#endif

    func receive(_ event: ShellStream.Event, generation: UInt64) {
        guard generation == recordingGeneration, let app = NSApp.delegate as? App, let pane = processDelegate as? SplitPane,
              let tab = pane.tab, app.tabs.contains(tab), tab.panes.contains(pane) else { return }
        switch event {
        case .draft:
            hasDraft = true
            editLine = nil
            if app.suggestions.terminal === self { app.suggestions.dismiss() }
        case .line(let text):
            hasDraft = text?.isEmpty == false
            guard text != editLine else { return }
            editLine = text
            app.suggestions.update(for: self, in: app)
        case .begin(let command, let directory, let date):
            hasDraft = false
            editLine = nil
            if app.suggestions.terminal === self { app.suggestions.dismiss() }
            guard !app.recordingPaused else { return }
            app.journal.begin(channel, command: command, directory: directory, at: date)
        case .end(let status, let duration, let output, let truncated):
            app.journal.finish(channel, status: status, duration: duration, output: output, truncated: truncated)
        }
    }

    override var mouseDownCanMoveWindow: Bool { false }

    static func speechLine(_ value: String) -> String? {
        guard SessionPolicy.canPasteText(value), value.utf8.count <= 16_384 else { return nil }
        let line = value.replacingOccurrences(of: "\r\n", with: "\n")
            .components(separatedBy: CharacterSet.newlines.union(CharacterSet(charactersIn: "\t"))).joined(separator: " ")
        return line.trimmingCharacters(in: .whitespaces).isEmpty ? nil : line
    }

    override func insertText(_ value: Any, replacementRange: NSRange) {
        // 部分输入法通过带属性的整段文本提交；底层编辑器只接收 NSString。
        guard let text = (value as? NSAttributedString)?.string ?? value as? String else {
            super.insertText(value, replacementRange: replacementRange); return
        }
        if text.utf16.count > 1 || hasMarkedText() {
            guard window?.firstResponder === self, shellProcess?.running == true, let line = Self.speechLine(text) else {
                unmarkText(); return
            }
            super.insertText(line, replacementRange: replacementRange)
        } else { super.insertText(text, replacementRange: replacementRange) }
    }

    // 从其他应用切回来也能直接拖选；不要把激活窗口的首个点击发给接管鼠标的程序。
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        currentMouseMode == .off && event?.type == .leftMouseDown
    }

    override func paste(_ sender: Any) {
        _ = paste(from: .general)
    }

    // readObjects 会跳过无法解码的项目。逐项检查，避免漏掉某个文件，或退回显示名称。
    private static func fileURLString(_ item: NSPasteboardItem) -> String? {
        if item.types.contains(.fileURL) { return item.string(forType: .fileURL) }
        guard let raw = item.string(forType: .URL), raw.lowercased().hasPrefix("file:") else { return nil }
        return raw
    }

    private static func pathText(for items: [NSPasteboardItem]) -> String? {
        var paths: [String] = []
        for item in items {
            guard let raw = fileURLString(item), let url = URL(string: raw), url.isFileURL,
                  ["", "localhost"].contains(url.host?.lowercased() ?? ""),
                  url.user == nil, url.password == nil, url.port == nil, url.query == nil, url.fragment == nil,
                  !raw.lowercased().contains("%2f"), url.path.hasPrefix("/"), !SessionPolicy.needsPasteReview(url.path)
            else { return nil }
            paths.append(url.standardizedFileURL.path)
        }
        return SessionPolicy.droppedPaths(paths)
    }

    func paste(from board: NSPasteboard, asDrop: Bool = false) -> Bool {
        let items = board.pasteboardItems ?? []
        if asDrop || items.contains(where: { $0.types.contains(.fileURL) || Self.fileURLString($0) != nil }) {
            guard let paths = Self.pathText(for: items) else {
                (NSApp.delegate as? App)?.root.toast("无法完整读取本地路径，未插入任何文件")
                return false
            }
            if asDrop { onFocus?() }
            guard window?.firstResponder === self else { return false }
            pasteText(UserDefaults.standard.bool(forKey: "spaceAfterPaths") ? paths + " " : paths)
            return true
        }
        guard window?.firstResponder === self, let process = shellProcess, process.running,
              let value = board.string(forType: .string), !value.isEmpty else { return false }
        guard SessionPolicy.canPasteText(value) else {
            (NSApp.delegate as? App)?.root.toast("文本过长或含终端控制字符，未粘贴")
            return false
        }
        if SessionPolicy.PasteMode.current().shouldAsk(value) {
            let alert = NSAlert()
            alert.messageText = "确认粘贴到终端？"
            let preview = String(value.prefix(320))
            alert.informativeText = "多行文本可能立即执行命令。可以在「设置 → 交互 → 粘贴确认」改回。\n\n" + preview + (preview.utf8.count < value.utf8.count ? "…" : "")
            alert.showsSuppressionButton = true
            alert.suppressionButton?.title = "记住选择，以后直接粘贴（包括多行）"
            alert.suppressionButton?.state = .off
            alert.addButton(withTitle: "取消").keyEquivalent = "\r"
            alert.addButton(withTitle: "继续粘贴")
            guard alert.runModal() == .alertSecondButtonReturn, window?.firstResponder === self,
                  shellProcess === process, process.running else { return false }
            if alert.suppressionButton?.state == .on {
                UserDefaults.standard.set(SessionPolicy.PasteMode.direct.rawValue, forKey: "pasteMode")
            }
        }
        pasteText(value)
        return true
    }
#if DEBUG
    var osc8ProbeToken: TerminalOscObservation?

    // 无头验证用：确认 OSC8 被终端解析、且链接高亮/颜色开关处于生效态
    func debugProbeLinkStyleDump() -> String {
        var s = "OSC8_ENABLED=\(enableOsc8Hyperlinks)\n"
        s += "HIGHLIGHT_MODE=\(String(describing: linkHighlightMode))\n"
        s += "LINK_COLOR=\(linkColor != nil)\n"
        return s
    }

    // 无头验证用：往离屏 HeadlessTerminal 喂同样的 OSC8 装饰字节，读回单元格 payload，
    // 证明链接信息真的挂在单元格上（渲染器对 hasPayload 的单元格画下划线+linkColor）
    static func debugHeadlessCellProbe() -> String {
        let esc = "\u{1B}"
        let url = "https://www.baidu.com"
        let line = "See \(esc)]8;;\(url)\(esc)\\\(url)\(esc)]8;;\(esc)\\ now\r\n"
        let ht = HeadlessTerminal(queue: DispatchQueue(label: "toshell.cellprobe")) { _ in }
        ht.terminal.terminalLock.withLock {
            ht.terminal.feed(text: line)
        }
        var s = ""
        ht.terminal.terminalLock.withLock {
            for col in 0..<40 {
                guard let cd = ht.terminal.getCharData(col: col, row: 0) else { continue }
                let ch = ht.terminal.getText(col: col, row: 0) ?? "?"
                if cd.hasPayload {
                    let payload = cd.getPayload().map { "\($0)" } ?? "nil"
                    s += "cell[\(col)] ch=\(ch) PAYLOAD=\(payload)\n"
                }
            }
        }
        return s.isEmpty ? "NO_PAYLOAD_CELLS\n" : s
    }
#endif

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        terminalDelegate = self
        registerForDraggedTypes([.fileURL])
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        sender.draggingPasteboard.canReadObject(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) ? .copy : []
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        paste(from: sender.draggingPasteboard, asDrop: true)
    }

    override func rightMouseDown(with event: NSEvent) {
        onFocus?()
        guard let window, window.firstResponder === self else { return }
        guard currentMouseMode == .off || event.modifierFlags.contains(.shift) else {
            super.rightMouseDown(with: event); return
        }
        guard let app = NSApp.delegate as? App else { return }
        let menu = NSMenu()
        menu.addItem(withTitle: "复制", action: #selector(copy(_:)), keyEquivalent: "").target = self
        menu.addItem(withTitle: "粘贴", action: #selector(paste(_:)), keyEquivalent: "").target = self
        menu.addItem(withTitle: "全选", action: #selector(selectAll(_:)), keyEquivalent: "").target = self
        menu.addItem(.separator())
        for (name, action) in [("重命名当前终端…", #selector(App.renameTerminal(_:))),
                               ("当前命令块…", #selector(App.showBlocks(_:))), ("历史命令与收藏…", #selector(App.showHistory(_:))),
                               ("查找终端输出…", #selector(App.findOutput(_:))), ("复制当前路径", #selector(App.copyPath(_:))),
                               ("向右分屏", #selector(App.splitRightAction(_:))), ("向下分屏", #selector(App.splitDownAction(_:))),
                               ("放大或还原窗格", #selector(App.zoomPane(_:))), ("关闭当前窗格或标签", #selector(App.closeTabAction(_:)))] {
            let item = menu.addItem(withTitle: name, action: action, keyEquivalent: "")
            item.target = app
            item.representedObject = self
        }
        NSMenu.popUpContextMenu(menu, with: event, for: self)
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        terminalDelegate = self
    }

    override func mouseDown(with event: NSEvent) {
        onFocus?()
        super.mouseDown(with: event)
        guard event.clickCount == 2, UserDefaults.standard.bool(forKey: "doubleClickLinks"), let text = getSelection(),
              let url = LinkTarget.url(text) else { return }
        selectNone()
        Self.open(url)
    }

    static func open(_ url: URL) {
#if DEBUG
        // 无头验证：只把地址写入文件，不真正拉起浏览器
        if let sink = ProcessInfo.processInfo.environment["TOSHELL_LINK_SINK"] {
            try? "\(url.absoluteString)\n".write(toFile: sink, atomically: true, encoding: .utf8)
            return
        }
#endif
        NSWorkspace.shared.open(url)
    }

    // MARK: 自管 PTY（为了在输出流里给 URL 注入 OSC 8 常驻样式）

    private(set) var shellProcess: LocalProcess?
    private var ptyBridge: PTYLinkBridge?
    private var lastPTYSize: (rows: UInt16, cols: UInt16)?

    func startShell(executable: String, args: [String], environment: [String]?,
                    currentDirectory: String?) {
        guard shellProcess?.running != true else { return }
        let queue = DispatchQueue(label: "dev.toshell.pty")
        let bridge = PTYLinkBridge(view: self, queue: queue, channel: environment?.contains("TOSHELL_CHANNEL=\(channel.uuidString)") == true ? channel.uuidString : nil)
        bridge.setRecordingPaused((NSApp.delegate as? App)?.recordingPaused == true, generation: recordingGeneration)
        ptyBridge = bridge
        let process = LocalProcess(delegate: bridge, dispatchQueue: queue, directDelivery: false)
        shellProcess = process
        if let ws = currentWinsize() { bridge.updateSize(ws) }
        let result = process.startProcessChecked(executable: executable, args: args,
            environment: environment, currentDirectory: currentDirectory)
        if case .failure(let error) = result {
            DispatchQueue.main.async { [weak self] in self?.onLaunchError?(String(describing: error)) }
        }
    }

    var hasForegroundJob: Bool {
        guard let process = shellProcess, process.running else { return false }
        if (processDelegate as? SplitPane)?.remote != nil { return true }
        guard case .success(let fd?) = process.duplicatePrimaryDescriptor() else { return true }
        defer { Darwin.close(fd) }
        let group = tcgetpgrp(fd)
        return group <= 0 || group != process.shellPid
    }

    // 默认 zsh 不一定发送 OSC 7；仅查询这个窗格自己启动的本地 shell。
    var shellDirectory: String? {
        guard let process = shellProcess, process.running, process.shellPid > 0 else { return nil }
        var info = proc_vnodepathinfo()
        let size = Int32(MemoryLayout.size(ofValue: info))
        guard proc_pidinfo(process.shellPid, PROC_PIDVNODEPATHINFO, 0, &info, size) == size else { return nil }
        let path = withUnsafeBytes(of: &info.pvi_cdir.vip_path) {
            String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self)
        }
        return path.hasPrefix("/") ? path : nil
    }

    func stop() {
        speechDraft = ""
        setRecordingPaused(true)
        editLine = nil
        (NSApp.delegate as? App)?.journal.detach(channel)
        onTerminated = nil
        onLaunchError = nil
        shellProcess?.terminate()
        // 交互式 zsh 可以忽略终止请求。立即释放 PTY 所有权，不等菜单或视图销毁才让 SwiftTerm 回收子进程。
        shellProcess = nil
        ptyBridge = nil
        lastPTYSize = nil
    }

    private func currentWinsize() -> winsize? {
        let dims = terminalDimensions
        guard dims.cols > 0, dims.rows > 0 else { return nil }
        return winsize(ws_row: UInt16(clamping: dims.rows),
                       ws_col: UInt16(clamping: dims.cols),
                       ws_xpixel: 0, ws_ypixel: 0)
    }

    override func layout() {
        super.layout()
        syncPTYSize()
    }

    private func syncPTYSize() {
        guard let ws = currentWinsize() else { return }
        if let last = lastPTYSize, last.rows == ws.ws_row, last.cols == ws.ws_col { return }
        lastPTYSize = (ws.ws_row, ws.ws_col)
        ptyBridge?.updateSize(ws)
        if let process = shellProcess, process.running {
            var size = ws
            _ = process.updateWindowSize(&size)
        }
    }

    func send(source: TerminalView, data: ArraySlice<UInt8>) {
        // 在 PTY 回送行状态前立即关闭时，也应保护刚输入的文本。
        if editLine != nil, let first = data.first, first >= 32, first != 127 { hasDraft = true }
        shellProcess?.send(data: data)
    }

    // 其余 TerminalViewDelegate 要求：转发给 SplitPane（标题/目录跟踪）
    func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
        syncPTYSize()
        processDelegate?.sizeChanged(source: source, newCols: newCols, newRows: newRows)
    }

    func setTerminalTitle(source: TerminalView, title: String) {
        processDelegate?.setTerminalTitle(source: source, title: title)
    }

    func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {
        processDelegate?.hostCurrentDirectoryUpdate(source: source, directory: directory)
    }

    func scrolled(source: TerminalView, position: Double) {}

    func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}

    func requestOpenLink(source: TerminalView, request: TerminalLinkRequest) {
        // 单击不打开，打开动作只走双击
    }

#if DEBUG
    // 合成双击扫描（仅 TOSHELL_LINK_DEMO 用）：从顶部逐行找 URL 文本，坐标 y 自下而上（视图未翻转）
    func debugSimulateDoubleClickScan() {
        guard let window else {
            Self.writeDemoLog("NO_WINDOW")
            return
        }
        let sink = ProcessInfo.processInfo.environment["TOSHELL_LINK_SINK"]
        let found = { sink.map { FileManager.default.fileExists(atPath: $0) } ?? false }
        outer: for dy in stride(from: 6.0, through: min(bounds.height - 6, 260), by: 3) {
            for dx in [14.0, 30.0, 50.0] {
                if found() { break outer }
                let viewPoint = NSPoint(x: dx, y: bounds.height - dy)
                let winPoint = convert(viewPoint, to: nil)
                guard let ev = NSEvent.mouseEvent(
                    with: .leftMouseDown, location: winPoint, modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: window.windowNumber, context: nil,
                    eventNumber: 0, clickCount: 2, pressure: 1) else { continue }
                mouseDown(with: ev)
            }
        }
        Self.writeDemoLog(found() ? "FOUND" : "NOT_FOUND")
    }

    static func writeDemoLog(_ text: String) {
        let path = (ProcessInfo.processInfo.environment["TMPDIR"] ?? "/tmp") + "/toshell-link-demo.txt"
        try? text.write(toFile: path, atomically: true, encoding: .utf8)
    }
#endif
}
