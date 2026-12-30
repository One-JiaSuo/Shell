import Cocoa
import SwiftTerm

/// 候选窗口不接管第一响应者；输入、回车和 Tab 仍然交给原来的终端。
final class Suggestions: NSPanel {
    private(set) weak var terminal: LinkTerminalView?
    private(set) var items = [CommandSuggestion]()
    private var pending: Task<Void, Never>?
    private var prefix = ""
    private var index = 0
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    init() {
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        hidesOnDeactivate = true
    }

    func dismiss() {
        pending?.cancel()
        pending = nil
        terminal = nil
        items.removeAll()
        prefix = ""
        parent?.removeChildWindow(self)
        if isVisible { orderOut(nil) }
    }

    private func isEditing(_ target: LinkTerminalView, in app: App) -> Bool {
        guard !app.recordingPaused, target === app.activeTab?.focusedPane.terminal, target.window === app.window,
              app.window.firstResponder === target, app.window.attachedSheet == nil,
              app.shelf?.isVisible != true, app.palette?.isVisible != true, app.settingsPopover?.isShown != true,
              UserDefaults.standard.bool(forKey: "autoSuggest"), !target.hasMarkedText(),
              target.editLine == prefix, !target.hasForegroundJob else { return false }
#if DEBUG
        if ProcessInfo.processInfo.environment["TOSHELL_NO_ACTIVATE"] == "1" { return true }
#endif
        return app.window.isKeyWindow && NSApp.isActive
    }

    func update(for target: LinkTerminalView, in app: App) {
        guard target === app.activeTab?.focusedPane.terminal else { return }
        dismiss()
        guard let line = target.editLine, line.count >= 2 else { return }
        prefix = line
        guard isEditing(target, in: app) else { return }
        terminal = target
        pending = Task { [weak self, weak target, weak app] in
            do { try await Task.sleep(nanoseconds: 120_000_000) } catch { return }
            guard let self, let app, let target, self.isEditing(target, in: app) else { return }
            let directory = target.shellDirectory
            var recent = [CommandSuggestion]()
            var seen: Set<String> = [line]
            func collect(_ records: [CommandJournal.Entry], _ detail: String, local: Bool = false) {
                for item in records where item.status != nil && (!local || item.directory == directory) {
                    if recent.count == 5 { break }
                    if item.command.hasPrefix(line), seen.insert(item.command).inserted {
                        recent.append(CommandSuggestion(command: item.command, detail: detail))
                    }
                }
            }
            collect(app.journal.favorites, "收藏")
            collect(app.journal.entries, "当前目录历史", local: true)
            collect(app.journal.entries, "历史命令")
            let choices = await Task.detached(priority: .userInitiated) { [recent] in
                CommandSuggestion.matches(line, directory: directory, recent: recent)
            }.value
            guard !Task.isCancelled, !choices.isEmpty, self.isEditing(target, in: app) else { return }
            self.items = choices
            self.index = 0
            self.present(at: target, in: app.window)
        }
    }

    func handle(_ event: NSEvent, in app: App) -> Bool {
        guard terminal != nil else { return false }
        if event.window === self { return false }
        guard isVisible, event.type == .keyDown, event.window === app.window,
              event.modifierFlags.intersection([.control, .shift, .command, .option]).isEmpty,
              let terminal, isEditing(terminal, in: app), !items.isEmpty else { dismiss(); return false }
        switch event.keyCode {
        case 125, 126:
            index = (index + (event.keyCode == 125 ? 1 : items.count - 1)) % items.count
            highlight()
        case 124: accept(index)
        case 53: dismiss()
        default: dismiss(); return false
        }
        return true
    }

    private func accept(_ choice: Int) {
        defer { dismiss() }
        guard let app = NSApp.delegate as? App, let terminal, isEditing(terminal, in: app),
              items.indices.contains(choice), items[choice].command.hasPrefix(prefix) else { return }
        let suffix = String(items[choice].command.dropFirst(prefix.count))
        if !suffix.isEmpty { terminal.pasteText(suffix) }
    }

    private func present(at target: LinkTerminalView, in host: NSWindow) {
        let caret = target.firstRect(forCharacterRange: NSRange(location: 0, length: 0), actualRange: nil)
        let bounds = (host.screen?.visibleFrame ?? host.frame).insetBy(dx: 6, dy: 6)
        let width: CGFloat = 400, height = CGFloat(items.count) * 28 + 35
        let x = min(max(caret.minX - 9, bounds.minX), bounds.maxX - width)
        let below = caret.minY - height - 4
        let y = below >= bounds.minY ? below : min(bounds.maxY - height, caret.maxY + 4)
        setFrame(NSRect(x: x, y: y, width: width, height: height).integral, display: false)
        let body = NSView(frame: NSRect(x: 0, y: 0, width: width, height: height))
        contentView = body
        body.wantsLayer = true
        body.layer?.backgroundColor = Theme.sidebar.cgColor
        body.layer?.cornerRadius = 4
        body.layer?.borderWidth = 1
        body.layer?.borderColor = Theme.cardBorder.cgColor
        for (i, item) in items.enumerated() {
            let row = SuggestionRow(frame: NSRect(x: 5, y: height - 5 - 28 * CGFloat(i + 1), width: width - 10, height: 27))
            row.wantsLayer = true
            row.layer?.cornerRadius = 3
            row.select = { [weak self] in self?.accept(i) }
            row.toolTip = item.command
            let command = NSTextField(labelWithString: item.command)
            command.font = hack(12)
            command.frame = NSRect(x: 6, y: 5, width: 244, height: 17)
            command.lineBreakMode = .byTruncatingMiddle
            command.textColor = Theme.title
            let detail = NSTextField(labelWithString: item.detail)
            detail.font = .systemFont(ofSize: 11)
            detail.alignment = .right
            detail.textColor = Theme.titleIdle
            detail.frame = NSRect(x: 252, y: 5, width: 130, height: 17)
            row.addSubview(command)
            row.addSubview(detail)
            body.addSubview(row)
        }
        let tip = NSTextField(labelWithString: "↑ ↓ 选择      → 补全      Esc 收起      Tab 交给 Shell")
        tip.font = .systemFont(ofSize: 11)
        tip.textColor = Theme.subtitle
        tip.frame = NSRect(x: 11, y: 6, width: width - 22, height: 17)
        body.addSubview(tip)
        highlight()
        host.addChildWindow(self, ordered: .above)
        orderFront(nil)
    }

    private func highlight() {
        guard let body = contentView else { return }
        for (i, row) in body.subviews.enumerated() where row is SuggestionRow {
            row.layer?.backgroundColor = (i == index ? Theme.selection : NSColor.clear).cgColor
        }
    }
}

private final class SuggestionRow: NSView {
    var select: (() -> Void)?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
    override func mouseDown(with event: NSEvent) { select?() }
}
