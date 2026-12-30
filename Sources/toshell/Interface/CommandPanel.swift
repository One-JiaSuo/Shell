import Cocoa
import TerminalCore

extension App {
    static var commandModifiers: NSEvent.ModifierFlags {
        switch UserDefaults.standard.integer(forKey: "commandKey") {
        case 1: return [.shift, .command]
        case 2: return [.option, .command]
        default: return [.command]
        }
    }
    static var commandLabel: String {
        commandModifiers.contains(.shift) ? "⇧⌘P" : commandModifiers.contains(.option) ? "⌥⌘P" : "⌘P"
    }

    @objc func showCommands(_ sender: Any?) {
        if let palette, palette.isVisible { palette.dismiss(); return }
        palette = CommandPanel(app: self)
        palette?.present()
    }
}

final class CommandPanel: NSPanel, NSSearchFieldDelegate, NSWindowDelegate, NSTableViewDataSource, NSTableViewDelegate {
    private struct Entry {
        let name: String
        let detail: String
        let keywords: String
        let action: () -> Void
    }
    private weak var app: App?
    private let input = FlatSearchField()
    private let list = NSTableView()
    private let scroll = NSScrollView()
    private let hint = NSTextField(labelWithString: "")
    private var entries: [Entry] = []
    private var matches: [Entry] = []
    override var canBecomeKey: Bool { true }

    init(app: App) {
        self.app = app
        super.init(contentRect: NSRect(x: 0, y: 0, width: 510, height: 314), styleMask: [.borderless], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        delegate = self
        let body = NSView(frame: NSRect(x: 0, y: 0, width: 510, height: 314))
        contentView = body
        body.wantsLayer = true
        body.layer?.cornerRadius = 5
        body.layer?.borderWidth = 1
        body.layer?.borderColor = Theme.cardBorder.cgColor
        body.layer?.backgroundColor = Theme.sidebar.cgColor
        input.frame = NSRect(x: 14, y: 266, width: 482, height: 33)
        input.controlSize = .large
        input.placeholderString = "输入操作、会话、终端名称或路径…"
        input.setAccessibilityLabel("搜索命令和会话")
        input.delegate = self
        input.sendsSearchStringImmediately = true
        body.addSubview(input)
        scroll.frame = NSRect(x: 10, y: 34, width: 490, height: 224)
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.scrollerStyle = .overlay
        list.backgroundColor = .clear
        list.headerView = nil
        list.rowHeight = 30
        list.intercellSpacing = NSSize(width: 0, height: 2)
        list.selectionHighlightStyle = .regular
        list.style = .plain
        list.focusRingType = .none
        let column = NSTableColumn(identifier: .init("entry"))
        column.width = 490
        list.addTableColumn(column)
        list.delegate = self
        list.dataSource = self
        list.target = self
        list.action = #selector(pick)
        scroll.documentView = list
        body.addSubview(scroll)
        hint.frame = NSRect(x: 21, y: 9, width: 468, height: 17)
        hint.font = .systemFont(ofSize: 11)
        hint.textColor = Theme.subtitle
        body.addSubview(hint)
    }

    func present() {
        guard let app else { return }
        let frame = app.window.frame
        setFrameTopLeftPoint(NSPoint(x: frame.midX - 255, y: frame.maxY - min(85, frame.height * 0.15)))
        for tab in app.tabs {
            for pane in tab.panes {
                let session = tab.customTitle ?? (tab.showsPaneList ? tab.panes.first?.lastTitle : pane.lastTitle) ?? "shell"
                let label = tab.showsPaneList || pane.nickname != nil ? "\(session)  ›  \(pane.name)" : session
                let keywords = "\(tab.group ?? "") \(pane.currentDirectory ?? "") \(pane.lastTitle) \(pane.defaultName)"
                entries.append(Entry(name: "切换到  \(label)", detail: displayPath(pane.currentDirectory), keywords: keywords) { [weak app, weak pane] in
                    if let pane { app?.selectTerminal(pane) }
                })
            }
        }
        var actions: [Entry] = []
        for menu in NSApp.mainMenu?.items.compactMap(\.submenu) ?? [] {
            for item in menu.items where item.target === app && item.action != #selector(App.showCommands(_:)) && item.action != #selector(App.selectTabAction(_:)) {
                guard let selector = item.action, app.validateMenuItem(item) else { continue }
                let flags = item.keyEquivalentModifierMask
                let key = item.keyEquivalent
                let glyphs = ["\r":"↩", "\u{F702}":"←", "\u{F703}":"→", "\u{F700}":"↑", "\u{F701}":"↓"]
                let prefix = (flags.contains(.option) ? "⌥" : "") + (flags.contains(.shift) ? "⇧" : "") + (flags.contains(.command) ? "⌘" : "")
                let shortcut = key.isEmpty ? "" : prefix + (glyphs[key] ?? key.uppercased())
                actions.append(Entry(name: item.title, detail: shortcut, keywords: NSStringFromSelector(selector)) { [weak app] in
                    if let app, app.validateMenuItem(item) { NSApp.sendAction(selector, to: app, from: item) }
                })
            }
        }
        entries = Array(actions.prefix(4)) + entries + Array(actions.dropFirst(4))
        reload()
        app.window.addChildWindow(self, ordered: .above)
        makeKeyAndOrderFront(nil)
        makeFirstResponder(input)
    }

    func dismiss() {
        guard let parent else { return }
        parent.removeChildWindow(self)
        orderOut(nil)
        parent.makeKey()
        parent.makeFirstResponder(app?.activeTab?.focusedPane.terminal)
    }
    func windowDidResignKey(_ notification: Notification) {
        if let parent { parent.removeChildWindow(self); orderOut(nil) }
    }
    override func cancelOperation(_ sender: Any?) { dismiss() }
    private func reload() {
        matches = entries.filter { SessionPolicy.matches(input.stringValue, title: $0.name, path: $0.detail + " " + $0.keywords) }
        hint.stringValue = matches.isEmpty ? "没有匹配项，试试「分屏」或标签名" : "↑ ↓ 选择      ↩ 执行      Esc 返回终端"
        list.reloadData()
        if !matches.isEmpty { select(0) }
    }
    private func select(_ index: Int) {
        guard !matches.isEmpty else { return }
        let i = (index + matches.count) % matches.count
        list.selectRowIndexes([i], byExtendingSelection: false)
        list.scrollRowToVisible(i)
    }
    @objc private func pick() {
        guard matches.indices.contains(list.selectedRow) else { NSSound.beep(); return }
        let entry = matches[list.selectedRow]
        dismiss()
        entry.action()
    }
    func controlTextDidChange(_ obj: Notification) { reload() }
#if DEBUG
    func verifySearch(_ query: String = "工作区") -> Bool {
        input.stringValue = query
        reload()
        guard matches.count == 1, list.selectedRow == 0 else { return false }
        pick()
        return app?.activeTab?.customTitle == query || app?.activeTab?.focusedPane.nickname == query
    }
#endif
    func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
        guard !textView.hasMarkedText() else { return false }
        switch command {
        case #selector(NSResponder.moveDown(_:)): select(list.selectedRow + 1)
        case #selector(NSResponder.moveUp(_:)): select(list.selectedRow - 1)
        case #selector(NSResponder.insertNewline(_:)): pick()
        case #selector(NSResponder.cancelOperation(_:)): dismiss()
        default: return false
        }
        return true
    }
    func numberOfRows(in tableView: NSTableView) -> Int { matches.count }
    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        let entry = matches[row]
        let cell = NSTableCellView(frame: NSRect(x: 0, y: 0, width: 490, height: 30))
        let text = NSTextField(labelWithString: entry.name)
        text.frame = NSRect(x: 10, y: 5, width: 282, height: 20)
        text.lineBreakMode = .byTruncatingTail
        text.font = .systemFont(ofSize: 13, weight: .medium)
        cell.addSubview(text)
        cell.textField = text
        let side = NSTextField(labelWithString: entry.detail)
        side.frame = NSRect(x: 295, y: 6, width: 174, height: 18)
        side.alignment = .right
        side.font = .systemFont(ofSize: 11)
        side.lineBreakMode = .byTruncatingMiddle
        cell.addSubview(side)
        return cell
    }
}
