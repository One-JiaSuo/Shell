import Cocoa
import SwiftTerm
import TerminalCore

// MARK: - Split panes

final class PassthroughView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

final class ThemedSplitView: NSSplitView {
    static let thickness: CGFloat = 5
    override var dividerColor: NSColor { Theme.sidebar }
    override var dividerThickness: CGFloat { Self.thickness }
}

final class PaneContainer: NSView {
    override var mouseDownCanMoveWindow: Bool { false }
    weak var pane: SplitPane?
    let caption = NSTextField(labelWithString: "")
    var split = false
    var focused = false
    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        caption.font = .systemFont(ofSize: 11.5, weight: .medium)
        caption.lineBreakMode = .byTruncatingMiddle
        caption.toolTip = "双击放大当前窗格，按 ⇧⌘↩ 还原"
        addSubview(caption)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func layout() {
        super.layout()
        guard let pane else { return }
        let n = CGFloat(max(2, min(UserDefaults.standard.integer(forKey: "panePadding"), 24)))
        caption.frame = NSRect(x: 10, y: bounds.height - 23, width: max(1, bounds.width - 20), height: 18)
        let frame = NSRect(x: n, y: n, width: max(1, bounds.width - n * 2), height: max(1, bounds.height - n * 2 - (split ? 23 : 0)))
        if pane.terminal.superview === self, pane.terminal.frame != frame { pane.terminal.frame = frame }
    }
    override func mouseDown(with event: NSEvent) {
        guard let pane else { return }
        pane.tab?.focus(pane: pane)
        if split && event.clickCount == 2 && convert(event.locationInWindow, from: nil).y >= bounds.height - 26 {
            pane.tab?.toggleZoom()
        }
    }
    override func hitTest(_ point: NSPoint) -> NSView? {
        let view = super.hitTest(point)
        // 从行首左侧的内边距开始拖动也应选中第一列，保留标题与分隔条的原有操作。
        if view === self, let terminal = pane?.terminal, terminal.superview === self,
           terminal.currentMouseMode == .off {
            let local = convert(point, from: superview)
            if local.x < terminal.frame.minX && local.y >= terminal.frame.minY && local.y < terminal.frame.maxY {
                return terminal
            }
        }
        return view === caption ? self : view
    }
}

@MainActor
final class SplitPane: NSObject, TerminalViewDelegate {
    static let historySizes = [500, 2000, 5000, 10000, 50000]
    weak var tab: TerminalTab?
    let terminal: LinkTerminalView
    let container = PaneContainer()
    private let dim = PassthroughView()
    private var started = false
    var remote: (String, [String])?
    private let startingDirectory: String?
    private(set) var currentDirectory: String?
    private(set) var lastTitle = "shell"
    private(set) var nickname: String?
    var busy = false
    // 编号属于终端本身，不能随其他窗格关闭而改变。未分屏的独立会话没有组内编号。
    var paneNumber: Int?
    var defaultName: String { "终端 \(paneNumber ?? 1)" }
    var name: String { nickname ?? defaultName }

    func rename(_ text: String) {
        let label = text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        nickname = label.isEmpty ? nil : String(label.prefix(40))
        tab?.paneUpdated(self)
    }
    private(set) var oscTitle: String?

    init(tab: TerminalTab, fontSize: CGFloat, startingDirectory: String?) {
        self.tab = tab
        self.startingDirectory = SessionPolicy.usableDirectory(startingDirectory)
        currentDirectory = self.startingDirectory
        terminal = LinkTerminalView(frame: .zero)
        super.init()
        terminal.processDelegate = self
        terminal.onFocus = { [weak self] in
            guard let self, let tab = self.tab, tab.app?.activeTab === tab else { return }
            if tab.focusedPane === self, self.terminal.window?.firstResponder === self.terminal,
               tab.app?.root.filter.stringValue.isEmpty == true { return }
            tab.focus(pane: self)
        }
        terminal.onLaunchError = { [weak self] in self?.showFailure($0) }
        terminal.onTerminated = { [weak self] code in
            guard let self else { return }
            if self.remote != nil {
                self.terminal.feed(text: "\r\n[远程会话已结束 · 可关闭此标签，或从服务器菜单重新连接]\r\n")
                self.tab?.rename(to: "已断开 · " + (self.tab?.customTitle ?? "远程会话"))
                return
            }
            if code == 127 && self.launchedAt.timeIntervalSinceNow > -1 {
                self.showFailure("Shell 提前退出（127）。请检查登录脚本和默认 Shell。")
                return
            }
            self.tab?.paneTerminated(self)
        }
        container.pane = self
        terminal.font = terminalFont(fontSize)
        // 缩减回滚上限会删除已有输出，因此仅在创建终端时设置。
        let lines = UserDefaults.standard.integer(forKey: "scrollbackLines")
        if Self.historySizes.contains(lines), lines != Self.historySizes[0] { terminal.changeScrollback(lines) }
        configureTerminal()
        terminal.nativeBackgroundColor = Theme.canvas
        terminal.nativeForegroundColor = Theme.terminalFG
        terminal.caretColor = Theme.caret
        terminal.linkHighlightMode = .always
        terminal.linkColor = Theme.link
        terminal.autoresizingMask = [.width, .height]
        container.wantsLayer = true
        container.addSubview(terminal)
        dim.wantsLayer = true
        dim.layer?.backgroundColor = NSColor.black.cgColor
        dim.autoresizingMask = [.width, .height]
        // 首窗格初始就是焦点窗格，遮罩必须从透明开始（NSView 默认 alpha=1 会整块盖住终端）
        dim.alphaValue = 0
        container.addSubview(dim)
        setFocused(true)
    }

    func configureTerminal() {
        let defaults = UserDefaults.standard
        let styles: [CursorStyle] = [.steadyBlock, .steadyBar, .steadyUnderline, .blinkBlock, .blinkBar, .blinkUnderline]
        terminal.setCursorStyle(styles[max(0, min(5, defaults.integer(forKey: "cursorIndex")))])
        let spacing = max(1, min(1.5, defaults.double(forKey: "lineSpacing")))
        if terminal.lineSpacing != spacing { terminal.lineSpacing = spacing }
        terminal.copyOnSelect = defaults.bool(forKey: "copyOnSelect") ? .clipboard : .off
        terminal.optionAsMetaKey = defaults.bool(forKey: "optionAsMeta")
        container.needsLayout = true
        if terminal.superview !== container { terminal.superview?.needsLayout = true }
    }

    func reattachTerminal() {
        container.addSubview(terminal, positioned: .below, relativeTo: dim)
        container.needsLayout = true
        container.layoutSubtreeIfNeeded()
    }

    func applyTheme() {
        terminal.nativeBackgroundColor = Theme.canvas
        terminal.nativeForegroundColor = Theme.terminalFG
        terminal.caretColor = Theme.caret
        terminal.linkColor = Theme.link
        terminal.needsDisplay = true
    }

    func setFocused(_ focused: Bool) {
        let split = (tab?.panes.count ?? 0) > 1 && UserDefaults.standard.bool(forKey: "showPaneTitles")
        container.split = split
        container.focused = focused
        container.caption.isHidden = !split
        updateCaption()
        container.caption.textColor = focused ? Theme.title : Theme.subtitle
        container.layer?.backgroundColor = Theme.canvas.cgColor
        container.layer?.cornerRadius = 0
        let dimLevel = UserDefaults.standard.integer(forKey: "inactiveDim")
        let amount: CGFloat = dimLevel == 2 ? (Theme.current.isLight ? 0.12 : 0.28) : (Theme.current.isLight ? 0.035 : 0.12)
        dim.alphaValue = focused || dimLevel == 1 ? 0 : amount
        container.needsLayout = true
    }

    func updateCaption() {
        let index = (tab?.panes.firstIndex(of: self) ?? 0) + 1
        container.caption.stringValue = (container.focused ? "●  " : "○  ") + name + "   ·   " + displayPath(currentDirectory)
        container.caption.setAccessibilityLabel((container.focused ? "当前" : "") + name + "，窗格 \(index)")
    }

    func applyFont(_ font: NSFont) { terminal.font = font }

    private var launchedAt = Date.distantPast

    func refreshDirectory() {
        guard let new = terminal.shellDirectory, currentDirectory != new else { return }
        currentDirectory = new
        tab?.paneUpdated(self)
    }

    private func showFailure(_ error: String) {
        guard let tab, tab.panes.contains(self) else { return }
        let alert = NSAlert()
        alert.messageText = "终端会话未能启动"
        alert.informativeText = error
        alert.addButton(withTitle: "用无配置 zsh 重试")
        alert.addButton(withTitle: "关闭窗格")
        if alert.runModal() == .alertFirstButtonReturn {
            started = false
            startIfNeeded(clean: true)
        } else { tab.paneTerminated(self) }
    }

    func startIfNeeded(clean: Bool = false) {
        guard !started else { return }
        started = true
        launchedAt = Date()
        var env = ProcessInfo.processInfo.environment
        let accountShell = getpwuid(getuid()).flatMap { $0.pointee.pw_shell }.map { String(cString: $0) }
        let preferred = env["SHELL"] ?? accountShell ?? "/bin/zsh"
        let shell = !clean && preferred.hasPrefix("/") && FileManager.default.isExecutableFile(atPath: preferred) ? preferred : "/bin/zsh"
        env["SHELL"] = shell
        env["TERM_PROGRAM"] = "toshell"
        env["PWD"] = startingDirectory
        env["TERM"] = "xterm-256color"
        env["COLORTERM"] = "truecolor"
        if env["LANG"] == nil { env["LANG"] = "en_US.UTF-8" }
        if let remote {
            terminal.onLaunchError = { [weak self] error in
                self?.terminal.feed(text: "\r\n[系统客户端启动失败：\(error)]\r\n")
            }
            terminal.startShell(executable: remote.0, args: remote.1, environment: env.map { "\($0.key)=\($0.value)" },
                                currentDirectory: NSHomeDirectory())
            return
        }
        if !clean, URL(fileURLWithPath: shell).lastPathComponent == "zsh",
           UserDefaults.standard.bool(forKey: "commandIntegration"), let script = ShellStream.scriptDirectory,
           script != env["ZDOTDIR"] {
            env["TOSHELL_ORIGINAL_ZDOTDIR"] = env["ZDOTDIR"]
            env["ZDOTDIR"] = script
            env["TOSHELL_CHANNEL"] = terminal.channel.uuidString
            env["TOSHELL_PAUSE_PATH"] = tab?.app?.pausePath
        }
        terminal.startShell(
            executable: shell,
            args: clean ? ["-f"] : ["-l"],
            environment: env.map { "\($0.key)=\($0.value)" },
            currentDirectory: startingDirectory ?? NSHomeDirectory()
        )
    }

    func setTerminalTitle(source: TerminalView, title: String) {
        oscTitle = title
        lastTitle = title.isEmpty ? "shell" : title
        tab?.paneUpdated(self)
    }

    func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {
        guard let directory, !directory.isEmpty else { return }
        if let url = URL(string: directory), url.isFileURL {
            currentDirectory = url.path
        } else if directory.hasPrefix("/") {
            currentDirectory = directory
        } else {
            return
        }
        tab?.paneUpdated(self)
    }

    func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {}

    func send(source: TerminalView, data: ArraySlice<UInt8>) {}

    func scrolled(source: TerminalView, position: Double) {}

    func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
}
