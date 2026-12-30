import Cocoa
import TerminalCore

extension App {
    @objc func showBlocks(_ sender: Any?) { openShelf(.blocks) }
    @objc func showHistory(_ sender: Any?) { openShelf(.history) }

    func openShelf(_ mode: CommandShelf.Mode) {
        guard !recordingPaused else { root.toast("应用命令记录已暂停，请先在「终端」菜单恢复"); return }
        if let shelf, shelf.isVisible { shelf.select(mode); return }
        guard window.attachedSheet == nil, selectFilteredTarget(), let target = activeTab?.focusedPane.terminal else { return }
        palette?.dismiss()
        root.finder.dismiss()
        let shelf = CommandShelf(app: self, target: target)
        self.shelf = shelf
        shelf.present(mode)
    }
}

/// 命令块浏览器不替换终端视图，不重新解释或执行滚动缓冲区的文本。
final class CommandShelf: NSPanel, NSWindowDelegate, NSSearchFieldDelegate, NSTableViewDataSource, NSTableViewDelegate {
    enum Mode: Int { case blocks, history, favorites }
    private weak var app: App?
    private(set) weak var terminal: LinkTerminalView?
    private let journal: CommandJournal
    private let tabs = NSSegmentedControl(labels: ["当前命令块", "全部历史", "收藏"], trackingMode: .selectOne, target: nil, action: nil)
    let search = FlatSearchField()
    let table = NSTableView()
    private let scroll = NSScrollView()
    private let preview = NSScrollView()
    private let output = NSTextView()
    private let tip = NSTextField(labelWithString: "")
    private let empty = NSTextField(wrappingLabelWithString: "")
    private lazy var fold = ToolButton("chevron.down", "展开或折叠输出", self, #selector(toggleOutput), title: " 输出")
    private lazy var star = ToolButton("star", "收藏命令到本机", self, #selector(toggleStar), title: " 收藏")
    private lazy var copyCommand = ToolButton("doc.on.doc", "复制命令", self, #selector(copyText(_:)), title: " 复制命令")
    private lazy var copyOutput = ToolButton("text.alignleft", "复制纯文本输出", self, #selector(copyText(_:)), title: " 复制输出")
    private lazy var fill = ToolButton("arrow.turn.down.left", "填入当前终端，不执行", self, #selector(insertCommand), title: " 填入终端")
    private(set) var rows = [CommandJournal.Entry]()
    private(set) var expanded = true
    private var mode: Mode { Mode(rawValue: tabs.selectedSegment) ?? .blocks }
    private var selected: CommandJournal.Entry? { rows.indices.contains(table.selectedRow) ? rows[table.selectedRow] : nil }
    override var canBecomeKey: Bool { true }

    init(app: App, target: LinkTerminalView) {
        self.app = app
        terminal = target
        journal = app.journal
        let size = NSSize(width: 660, height: max(362, min(538, app.window.frame.height - 50)))
        super.init(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        delegate = self
        backgroundColor = .clear
        isOpaque = false
        hasShadow = true
        let body = NSView(frame: NSRect(origin: .zero, size: size))
        contentView = body
        body.wantsLayer = true
        body.layer?.backgroundColor = Theme.sidebar.cgColor
        body.layer?.cornerRadius = 5
        body.layer?.borderColor = Theme.cardBorder.cgColor
        body.layer?.borderWidth = 1
        let h = size.height
        let close = ToolButton("xmark", "关闭  Esc", self, #selector(dismiss))
        let clear = ToolButton("trash", "清空应用中的全部历史和命令块，保留收藏", self, #selector(clearHistory))
        tabs.frame = NSRect(x: 15, y: h - 43, width: 285, height: 30)
        tabs.target = self
        tabs.action = #selector(changeScope)
        tabs.segmentStyle = .texturedRounded
        clear.frame = NSRect(x: 580, y: h - 41, width: 28, height: 27)
        close.frame = NSRect(x: 613, y: h - 41, width: 28, height: 27)
        search.frame = NSRect(x: 17, y: h - 85, width: 626, height: 32)
        search.controlSize = .large
        search.placeholderString = "搜索命令、路径或执行状态…"
        search.sendsSearchStringImmediately = true
        search.delegate = self
        for view in [scroll, preview] {
            view.hasVerticalScroller = true
            view.autohidesScrollers = true
            view.scrollerStyle = .overlay
            view.drawsBackground = false
        }
        table.style = .plain
        table.backgroundColor = .clear
        table.headerView = nil
        table.focusRingType = .none
        table.selectionHighlightStyle = .none
        table.rowHeight = 50
        table.intercellSpacing = NSSize(width: 0, height: 3)
        let column = NSTableColumn(identifier: .init("command"))
        column.width = 626
        table.addTableColumn(column)
        table.delegate = self
        table.dataSource = self
        table.target = self
        table.doubleAction = #selector(toggleOutput)
        scroll.documentView = table
        output.isEditable = false
        output.isRichText = false
        output.isVerticallyResizable = true
        output.autoresizingMask = [.width]
        output.textContainer?.widthTracksTextView = true
        output.textContainerInset = NSSize(width: 9, height: 10)
        output.backgroundColor = Theme.canvas
        output.textColor = Theme.terminalFG
        output.font = hack(12)
        preview.documentView = output
        tip.frame = NSRect(x: 19, y: 10, width: 620, height: 17)
        tip.font = .systemFont(ofSize: 11.5)
        tip.textColor = Theme.subtitle
        empty.alignment = .center
        empty.textColor = Theme.subtitle
        fill.prominent = true
        for view in [tabs, clear, close, search, scroll, preview, empty, tip, fold, star, copyCommand, copyOutput, fill] as [NSView] { body.addSubview(view) }
    }

    func present(_ mode: Mode) {
        guard let parent = app?.window else { return }
        setFrameOrigin(NSPoint(x: parent.frame.midX - frame.width / 2, y: parent.frame.midY - frame.height / 2))
        parent.addChildWindow(self, ordered: .above)
        makeKeyAndOrderFront(nil)
        select(mode)
        journal.changed = { [weak self] in self?.reload(keepingSelection: true) }
    }
    func select(_ mode: Mode) {
        tabs.selectedSegment = mode.rawValue
        changeScope()
    }
    @objc private func changeScope() {
        expanded = mode == .blocks
        search.stringValue = mode == .history ? terminal?.editLine ?? "" : ""
        reload()
        makeFirstResponder(search)
    }
    @objc func dismiss() {
        guard let parent else { return }
        detach()
        parent.makeKey()
        if terminal === app?.activeTab?.focusedPane.terminal { parent.makeFirstResponder(terminal) }
    }
    private func detach() {
        guard let parent else { return }
        journal.changed = nil
        parent.removeChildWindow(self)
        orderOut(nil)
        if app?.shelf === self { app?.shelf = nil }
    }
    func windowDidResignKey(_ notification: Notification) { if attachedSheet == nil { detach() } }
    override func cancelOperation(_ sender: Any?) { dismiss() }

    func reload(keepingSelection: Bool = false) {
        let previous = keepingSelection ? selected?.id : nil
        let items = mode == .favorites ? journal.favorites : journal.entries
        rows = items.filter { (mode != .blocks || $0.channel == terminal?.channel) &&
            SessionPolicy.matches(search.stringValue, title: $0.command, path: $0.directory + " " + $0.result) }
        table.reloadData()
        if !rows.isEmpty { move(to: rows.firstIndex { $0.id == previous } ?? 0) }
        render()
    }
    private func move(to index: Int) {
        guard !rows.isEmpty else { return }
        let i = (index + rows.count) % rows.count
        table.selectRowIndexes([i], byExtendingSelection: false)
        table.scrollRowToVisible(i)
    }
    func tableViewSelectionDidChange(_ notification: Notification) {
        table.enumerateAvailableRowViews { row, _ in row.needsDisplay = true }
        render()
    }
    private func render() {
        let item = selected
        let h = frame.height
        let show = expanded && item != nil
        let y: CGFloat = show ? floor(h * 0.34) + 46 : 36
        scroll.frame = NSRect(x: 17, y: y + 36, width: 626, height: h - y - 131)
        empty.isHidden = !rows.isEmpty
        empty.frame = NSRect(x: 30, y: scroll.frame.midY - 28, width: 600, height: 56)
        if !search.stringValue.isEmpty { empty.stringValue = "没有匹配的记录" }
        else if mode == .favorites { empty.stringValue = "在命令块或历史中点「收藏」，常用命令就会出现在这里。" }
        else { empty.stringValue = "还没有记录。请在本地 zsh 执行一条命令。\n若未生效，请检查「设置 › 命令」并新建终端。" }
        preview.isHidden = !show
        if show, let item {
            preview.frame = NSRect(x: 17, y: 36, width: 626, height: y - 43)
            output.frame = NSRect(origin: .zero, size: preview.contentSize)
            let content = item.output.map { $0.isEmpty ? "（无输出）" : $0 } ?? (item.status == nil ? "运行中，结束后显示输出…" : "（未保留输出）")
            output.string = "$ " + item.command + "\n\n" + content + (item.truncated ? "\n… 仅保留前 256 KiB" : "")
            output.scrollToBeginningOfDocument(nil)
        }
        fold.image = NSImage(systemSymbolName: show ? "chevron.down" : "chevron.right", accessibilityDescription: "输出")
        let saved = item.map(journal.isFavorite) ?? false
        star.image = NSImage(systemSymbolName: saved ? "star.fill" : "star", accessibilityDescription: "收藏")
        star.toolTip = saved ? "取消收藏" : "收藏命令到本机（不含输出）"
        fold.isEnabled = item != nil
        star.isEnabled = item?.status != nil
        copyCommand.isEnabled = item != nil
        copyOutput.isEnabled = item?.output?.isEmpty == false
        fill.isEnabled = item?.status != nil
        for (button, x, width) in [(fold,17,78),(star,139,78),(copyCommand,232,108),(copyOutput,353,108),(fill,531,112)] {
            button.frame = NSRect(x: CGFloat(x), y: y, width: CGFloat(width), height: 27)
        }
        tip.stringValue = "\(rows.count) 条    ↑ ↓ 选择    ↩ 只填入，不执行    Esc 返回终端" + (item?.truncated == true ? "    ·    输出已截断" : "")
    }
    @objc func toggleOutput() { expanded.toggle(); render() }
    @objc func toggleStar() { if let item = selected { journal.toggleFavorite(item) } }
    @objc private func copyText(_ sender: NSButton) {
        let ok = copySelection(outputOnly: sender === copyOutput, to: .general)
        tip.stringValue = ok ? (sender === copyOutput && selected?.truncated == true ? "已复制保留的部分输出" : "已复制到剪贴板") : "复制失败"
    }
    func copySelection(outputOnly: Bool, to board: NSPasteboard) -> Bool {
        guard let item = selected, let text = outputOnly ? item.output : item.command else { return false }
        board.clearContents()
        return board.setString(text, forType: .string)
    }
    @objc func insertCommand() {
        guard let item = selected, item.status != nil, let terminal, terminal === app?.activeTab?.focusedPane.terminal,
              let line = terminal.editLine, !terminal.hasForegroundJob, item.command.hasPrefix(line),
              !SessionPolicy.needsPasteReview(item.command) else {
            tip.stringValue = "请回到本地 zsh 空提示符，或输入与命令匹配的前缀。未改变当前输入。"
            return
        }
        dismiss()
        guard let window = terminal.window, window.firstResponder === terminal, terminal.editLine == line,
              !terminal.hasForegroundJob else { return }
        let suffix = String(item.command.dropFirst(line.count))
        if !suffix.isEmpty { terminal.pasteText(suffix) }
    }
    @objc private func clearHistory() {
        let alert = NSAlert()
        alert.messageText = "清空所有终端的命令块和应用历史？"
        alert.informativeText = "无法撤销。保留收藏，不修改 Shell 自己的历史文件和屏幕内容。"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "清空").hasDestructiveAction = true
        alert.beginSheetModal(for: self) { [weak self] response in
            if response == .alertSecondButtonReturn { self?.journal.clear() }
        }
    }
    func controlTextDidChange(_ obj: Notification) { reload() }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
        guard !textView.hasMarkedText() else { return false }
        switch command {
        case #selector(NSResponder.moveDown(_:)): move(to: table.selectedRow + 1)
        case #selector(NSResponder.moveUp(_:)): move(to: table.selectedRow - 1)
        case #selector(NSResponder.insertNewline(_:)): insertCommand()
        case #selector(NSResponder.cancelOperation(_:)): dismiss()
        default: return false
        }
        return true
    }
    func numberOfRows(in tableView: NSTableView) -> Int { rows.count }
    func tableView(_ tableView: NSTableView, rowViewForRow row: Int) -> NSTableRowView? { CommandRow() }
    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        let item = rows[row]
        let cell = NSTableCellView(frame: NSRect(x: 0, y: 0, width: 626, height: 50))
        let name = NSTextField(labelWithString: item.command)
        name.frame = NSRect(x: 13, y: 25, width: 449, height: 19)
        name.font = hack(13)
        name.textColor = Theme.title
        name.toolTip = item.command
        let time = item.date.formatted(date: .numeric, time: .standard)
        let meta = NSTextField(labelWithString: (journal.isFavorite(item) ? "★  " : "") + time + "    ·    " + displayPath(item.directory))
        meta.frame = NSRect(x: 13, y: 5, width: 586, height: 17)
        meta.font = .systemFont(ofSize: 11.5)
        meta.textColor = Theme.subtitle
        meta.lineBreakMode = .byTruncatingMiddle
        let result = NSTextField(labelWithString: item.result)
        result.frame = NSRect(x: 464, y: 25, width: 143, height: 18)
        result.alignment = .right
        result.font = .monospacedDigitSystemFont(ofSize: 11.5, weight: .medium)
        result.textColor = item.status == nil ? .systemOrange : item.status == 0 ? (Theme.current.isLight ? rgb(0x23724c) : rgb(0x80d6aa)) : .systemRed
        cell.textField = name
        [name, meta, result].forEach(cell.addSubview)
        return cell
    }
}

private final class CommandRow: NSTableRowView {
    override func drawBackground(in dirtyRect: NSRect) {
        (isSelected ? Theme.selection : Theme.cardFill).setFill()
        NSBezierPath(roundedRect: bounds, xRadius: 3, yRadius: 3).fill()
        if isSelected { Theme.titleIdle.setFill(); NSRect(x: 0, y: 4, width: 2, height: bounds.height - 8).fill() }
    }
}
