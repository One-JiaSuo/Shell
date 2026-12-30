import Cocoa

// MARK: - Drawn marks

final class TermCircleView: NSView {
    var color: NSColor = Theme.titleIdle
    var symbol = "terminal"
    override func draw(_ dirtyRect: NSRect) {
        let r = min(bounds.width, bounds.height) / 2
        let rect = NSRect(x: bounds.midX - r, y: bounds.midY - r, width: r * 2, height: r * 2)
        color.withAlphaComponent(0.07).setFill()
        NSBezierPath(roundedRect: rect, xRadius: 2, yRadius: 2).fill()
        let config = NSImage.SymbolConfiguration(pointSize: 12, weight: .semibold)
            .applying(.init(paletteColors: [color]))
        if let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?.withSymbolConfiguration(config) {
            image.draw(at: NSPoint(x: (bounds.width-image.size.width)/2, y: (bounds.height-image.size.height)/2),
                       from: .zero, operation: .sourceOver, fraction: 1)
        }
    }
}

// MARK: - Session row

final class FlippedStackView: NSStackView {
    override var isFlipped: Bool { true }
}

final class PaneRow: NSButton {
    weak var pane: SplitPane?
    private let number = NSTextField(labelWithString: "")
    private let detail = NSTextField(labelWithString: "")
    private let dot = NSView()
    private let close = ToolButton("xmark", "只关闭此终端", nil, nil)
    private var running = false
    private var selected = false
    private var hovered = false

    init(pane: SplitPane) {
        self.pane = pane
        super.init(frame: .zero)
        title = ""
        isBordered = false
        bezelStyle = .regularSquare
        wantsLayer = true
        layer?.cornerRadius = 2
        dot.wantsLayer = true
        dot.layer?.cornerRadius = 2.5
        detail.font = .systemFont(ofSize: 11)
        detail.lineBreakMode = .byTruncatingMiddle
        detail.alignment = .right
        number.lineBreakMode = .byTruncatingTail
        close.target = self
        close.action = #selector(closeOnly)
        close.symbolConfiguration = .init(pointSize: 10, weight: .medium)
        close.isHidden = true
        [dot, number, detail].forEach(addSubview)
        addSubview(close)
        target = self
        action = #selector(choose)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func hitTest(_ point: NSPoint) -> NSView? {
        guard let hit = super.hitTest(point) else { return nil }
        return hit === close ? close : self
    }
    override func layout() {
        super.layout()
        dot.frame = NSRect(x: 10, y: floor(bounds.midY - 2.5), width: 5, height: 5)
        close.frame = NSRect(x: bounds.width - 26, y: floor(bounds.midY - 11), width: 22, height: 22)
        let room = max(0, bounds.width - (close.isHidden ? 32 : 50))
        let detailWidth = running ? min(room, 46) : min(room * 0.41, detail.intrinsicContentSize.width + 4)
        let showDetail = room >= 100 || running
        let textWidth = showDetail ? max(0, room - detailWidth - 5) : room
        number.frame = NSRect(x: 22, y: floor(bounds.midY - 9), width: textWidth, height: 18)
        detail.frame = NSRect(x: 27 + textWidth, y: floor(bounds.midY - 8), width: showDetail ? detailWidth : 0, height: 16)
    }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.filter { $0.owner === self }.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.inVisibleRect, .mouseEnteredAndExited, .activeInKeyWindow], owner: self))
    }
    override func mouseEntered(with event: NSEvent) { hovered = true; restyle() }
    override func mouseExited(with event: NSEvent) { hovered = false; restyle() }
    private func restyle() {
        layer?.backgroundColor = (selected ? Theme.selection : hovered ? Theme.hoverFill : .clear).cgColor
        dot.layer?.backgroundColor = (running ? NSColor.systemGreen : selected ? Theme.title : Theme.subtitle.withAlphaComponent(0.42)).cgColor
        number.textColor = selected ? Theme.title : Theme.titleIdle
        number.font = .systemFont(ofSize: 12, weight: selected ? .semibold : .regular)
        detail.textColor = selected ? Theme.titleIdle : Theme.subtitle
        close.isHidden = !hovered
        close.restyle()
        needsLayout = true
    }
    func update(index: Int, active: Bool) {
        guard let pane else { return }
        selected = active
        number.stringValue = pane.name
        let path = displayPath(pane.currentDirectory)
        running = pane.busy
        detail.stringValue = running ? "运行中" : pane.lastTitle == "shell" ? path : pane.lastTitle
        detail.toolTip = detail.stringValue
        detail.invalidateIntrinsicContentSize()
        toolTip = "\(pane.name) · \(pane.lastTitle)\n\(path)\n双击重命名，右键管理此终端"
        setAccessibilityLabel("\(pane.name)，第 \(index) 个终端，\(path)" + (running ? "，运行中" : ""))
        let last = pane.tab?.panes.count == 1
        let label = last ? "关闭最后一个终端及所在会话…" : "只关闭「\(pane.name)」"
        close.toolTip = label
        close.setAccessibilityLabel(label)
        setAccessibilitySelected(active)
        restyle()
    }
    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 { editName(); return }
        super.mouseDown(with: event)
    }
    override func rightMouseDown(with event: NSEvent) {
        let menu = NSMenu()
        for (text, selector) in [("切换到此终端", #selector(choose)), ("重命名终端…", #selector(editName)),
                                  ("向右分屏", #selector(splitRight)), ("向下分屏", #selector(splitDown))] {
            menu.addItem(withTitle: text, action: selector, keyEquivalent: "").target = self
        }
        menu.addItem(.separator())
        menu.addItem(withTitle: close.toolTip ?? "只关闭此终端", action: #selector(closeOnly), keyEquivalent: "").target = self
        NSMenu.popUpContextMenu(menu, with: event, for: self)
    }
    @objc private func editName() {
        guard let pane else { return }
        pane.tab?.app?.editTerminalName(pane)
    }
    @objc func closeOnly() {
        guard let pane, let tab = pane.tab, tab.panes.contains(pane) else { return }
        tab.app?.requestClosePane(pane)
    }
    @objc private func splitRight() { choose(); pane?.tab?.split(true) }
    @objc private func splitDown() { choose(); pane?.tab?.split(false) }
    @objc private func choose() {
        guard let pane, let tab = pane.tab else { return }
        tab.app?.selectTerminal(pane)
    }
}

final class TabRow: NSView, NSTextFieldDelegate, NSDraggingSource {
    weak var tab: TerminalTab?
    private static let dragType = NSPasteboard.PasteboardType("dev.toshell.tab")
    private var startPoint: NSPoint?
    private var dropEdge: Bool?
    private var rowHeight: NSLayoutConstraint!
    private var cardHeight: NSLayoutConstraint!
    private var titleOffset: NSLayoutConstraint!
    private let card = NSView()
    private let circle = TermCircleView()
    private let titleField = NSTextField(labelWithString: "shell")
    private let pathField = NSTextField(labelWithString: "~")
    private var hovered = false
    var isActive = false { didSet { refresh() } }
    var onClick: (() -> Void)?
    var onRename: ((String) -> Void)?
    var onClose: (() -> Void)?
    private var isEditing = false
    private var preEditText = ""
    private let closeButton = NSButton()
    private(set) var childrenRows: [PaneRow] = []
    let disclosure = ToolButton("chevron.down", "折叠终端列表", nil, nil)
    var collapsed = false { didSet { if oldValue != collapsed { refresh() } } }
    private var matches: Set<ObjectIdentifier>?
    private var expanded: Bool { !childrenRows.isEmpty && (!collapsed || matches != nil) }
    let addPane = ToolButton("plus", "在此会话中新增分屏终端", nil, nil)
    private var headerHeight: CGFloat = 56
    private var childHeight: CGFloat = 32
    private var titleTrailing: NSLayoutConstraint!

    override init(frame: NSRect) {
        super.init(frame: NSRect(x: 0, y: 0, width: 245, height: 64))
        wantsLayer = true
        registerForDraggedTypes([Self.dragType])

        card.wantsLayer = true
        card.layer?.cornerRadius = 3
        card.translatesAutoresizingMaskIntoConstraints = false
        addSubview(card)

        circle.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(circle)
        disclosure.translatesAutoresizingMaskIntoConstraints = false
        disclosure.target = self
        disclosure.action = #selector(toggleDisclosure)
        disclosure.symbolConfiguration = .init(pointSize: 11, weight: .semibold)
        card.addSubview(disclosure)

        closeButton.isBordered = false
        closeButton.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: "关闭整个标签")
        closeButton.imagePosition = .imageOnly
        closeButton.symbolConfiguration = .init(pointSize: 10, weight: .medium)
        closeButton.toolTip = "关闭整个标签及其所有窗格"
        closeButton.target = self
        closeButton.action = #selector(closeAction(_:))
        closeButton.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(closeButton)
        addPane.translatesAutoresizingMaskIntoConstraints = false
        addPane.target = self
        addPane.action = #selector(appendPane)
        card.addSubview(addPane)
        setAccessibilityElement(true)
        setAccessibilityRole(.button)

        titleField.font = .systemFont(ofSize: 13, weight: .medium)
        titleField.lineBreakMode = .byTruncatingTail
        titleField.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(titleField)

        pathField.font = hack(11)
        pathField.textColor = Theme.subtitle
        pathField.lineBreakMode = .byTruncatingMiddle
        pathField.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(pathField)

        rowHeight = heightAnchor.constraint(equalToConstant: 56)
        cardHeight = card.heightAnchor.constraint(equalToConstant: 52)
        titleOffset = titleField.topAnchor.constraint(equalTo: card.topAnchor, constant: 7)
        titleTrailing = titleField.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -54)
        NSLayoutConstraint.activate([
            rowHeight,

            card.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            card.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            card.topAnchor.constraint(equalTo: topAnchor, constant: 2),
            cardHeight,

            circle.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 10),
            circle.centerYAnchor.constraint(equalTo: card.centerYAnchor),
            circle.widthAnchor.constraint(equalToConstant: 24),
            circle.heightAnchor.constraint(equalToConstant: 24),
            disclosure.centerXAnchor.constraint(equalTo: circle.centerXAnchor),
            disclosure.centerYAnchor.constraint(equalTo: circle.centerYAnchor),
            disclosure.widthAnchor.constraint(equalToConstant: 24),
            disclosure.heightAnchor.constraint(equalToConstant: 24),

            titleField.leadingAnchor.constraint(equalTo: circle.trailingAnchor, constant: 10),
            closeButton.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -6),
            closeButton.centerYAnchor.constraint(equalTo: card.centerYAnchor),
            closeButton.widthAnchor.constraint(equalToConstant: 22),
            closeButton.heightAnchor.constraint(equalToConstant: 24),
            addPane.trailingAnchor.constraint(equalTo: closeButton.leadingAnchor, constant: -1),
            addPane.centerYAnchor.constraint(equalTo: card.centerYAnchor),
            addPane.heightAnchor.constraint(equalToConstant: 23),
            addPane.widthAnchor.constraint(equalToConstant: 23),
            titleTrailing,
            titleOffset,

            pathField.leadingAnchor.constraint(equalTo: titleField.leadingAnchor),
            pathField.trailingAnchor.constraint(equalTo: titleField.trailingAnchor),
            pathField.topAnchor.constraint(equalTo: titleField.bottomAnchor, constant: 1),
        ])
        refresh()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    func update(title: String, path: String) {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if !isEditing { titleField.stringValue = trimmed.isEmpty ? "shell" : trimmed }
        let panes = tab?.panes ?? []
        let nested = tab?.showsPaneList == true ? panes : []
        if !childrenRows.elementsEqual(nested, by: { $0.pane === $1 }) {
            let oldRows = childrenRows
            for row in oldRows where !nested.contains(where: { $0 === row.pane }) { row.removeFromSuperview() }
            childrenRows = nested.map { pane in
                if let existing = oldRows.first(where: { $0.pane === pane }) { return existing }
                let newRow = PaneRow(pane: pane)
                addSubview(newRow)
                return newRow
            }
            setAccessibilityRole(nested.isEmpty ? .button : .group)
        }
        let name = tab?.customTitle == nil ? nil : panes.first?.nickname
        let summary = nested.isEmpty ? [name, path].compactMap { $0 }.joined(separator: " · ") : "\(nested.count) 个终端"
        pathField.stringValue = [tab?.group, summary].compactMap { $0 }.joined(separator: " · ")
        refresh()
        toolTip = "\(titleField.stringValue)\n\(path)\n双击重命名"
        setAccessibilityLabel("\(titleField.stringValue)，\(summary)")
    }

    override func layout() {
        super.layout()
        var index = 0
        for row in childrenRows where !row.isHidden {
            row.frame = NSRect(x: 32, y: bounds.height - headerHeight - CGFloat(index + 1) * childHeight + 1,
                               width: max(0, bounds.width - 42), height: childHeight - 2)
            index += 1
        }
    }

    func showMatches(_ ids: Set<ObjectIdentifier>?) {
        guard ids != matches else { return }
        matches = ids
        refresh()
    }

    @objc private func toggleDisclosure() {
        if matches != nil { tab?.app?.clearFilter(); collapsed = true }
        else { collapsed.toggle() }
    }

    @objc private func appendPane() {
        guard let tab, let app = tab.app, app.tabs.contains(tab) else { return }
        app.splitTerminal(UserDefaults.standard.integer(forKey: "splitDirection") != 1, within: tab)
    }

    override func accessibilityPerformPress() -> Bool { onClick?(); return true }
    @objc private func closeAction(_ sender: Any?) {
        if sender as? NSButton === closeButton, !childrenRows.isEmpty {
            organizationMenu().popUp(positioning: nil, at: NSPoint(x: 0, y: closeButton.bounds.height), in: closeButton)
        } else { onClose?() }
    }

#if DEBUG
    var debugTitle: String { titleField.stringValue }
#endif

    override func mouseDown(with event: NSEvent) {
        startPoint = event.locationInWindow
        if !isActive { onClick?() } else if let tab { tab.focus(pane: tab.focusedPane) }
        if event.clickCount == 2 { beginRenaming() }
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard let hit = super.hitTest(point) else { return nil }
        if hit === closeButton || hit === addPane || hit === disclosure || hit is PaneRow || hit.superview is PaneRow || isEditing { return hit }
        return self
    }

    override func mouseDragged(with event: NSEvent) {
        guard !isEditing, let startPoint, abs(startPoint.y - event.locationInWindow.y) > 4,
              let rep = bitmapImageRepForCachingDisplay(in: bounds) else { return }
        self.startPoint = nil
        cacheDisplay(in: bounds, to: rep)
        let image = NSImage(size: bounds.size)
        image.addRepresentation(rep)
        let item = NSPasteboardItem()
        item.setString("tab", forType: Self.dragType)
        let drag = NSDraggingItem(pasteboardWriter: item)
        drag.setDraggingFrame(bounds, contents: image)
        beginDraggingSession(with: [drag], event: event, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .withinApplication ? .move : []
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { draggingUpdated(sender) }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard let source = sender.draggingSource as? TabRow, source !== self,
              source.tab?.pinned == tab?.pinned else { return [] }
        dropEdge = convert(sender.draggingLocation, from: nil).y < bounds.midY
        needsDisplay = true
        return .move
    }
    override func draggingExited(_ sender: NSDraggingInfo?) { dropEdge = nil; needsDisplay = true }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        defer { dropEdge = nil; needsDisplay = true }
        guard let source = (sender.draggingSource as? TabRow)?.tab, let tab, let after = dropEdge else { return false }
        tab.app?.move(source, relativeTo: tab, after: after)
        return true
    }
    override func draw(_ dirtyRect: NSRect) {
        if expanded {
            Theme.subtitle.withAlphaComponent(0.25).setFill()
            NSRect(x: 20, y: 12, width: 1, height: max(0, bounds.height - headerHeight - 18)).fill()
        }
        guard let after = dropEdge else { return }
        Theme.subtitle.setFill()
        NSRect(x: 8, y: after ? 0 : bounds.height - 2, width: bounds.width - 16, height: 2).fill()
    }

    override func rightMouseDown(with event: NSEvent) {
        NSMenu.popUpContextMenu(organizationMenu(), with: event, for: self)
    }

    private func organizationMenu() -> NSMenu {
        let menu = NSMenu()
        let item = NSMenuItem(title: "重命名…", action: #selector(renameMenuItem(_:)), keyEquivalent: "")
        item.target = self
        menu.addItem(item)
        if let tab, let app = tab.app { app.addOrganizationMenu(for: tab, to: menu) }
        menu.addItem(.separator())
        let text = childrenRows.isEmpty ? "关闭会话" : "关闭整个会话（\(childrenRows.count) 个终端）…"
        menu.addItem(withTitle: text, action: #selector(closeAction(_:)), keyEquivalent: "").target = self
        return menu
    }

    @objc private func renameMenuItem(_ sender: Any?) { onClick?(); beginRenaming() }

    func beginRenaming() {
        guard !isEditing, let window else { return }
        isEditing = true
        preEditText = titleField.stringValue
        titleField.isEditable = true
        titleField.isSelectable = true
        titleField.isBezeled = false
        titleField.drawsBackground = true
        titleField.backgroundColor = Theme.cardFill
        titleField.textColor = Theme.title
        titleField.focusRingType = .none
        titleField.delegate = self
        window.makeFirstResponder(titleField)
        if let editor = titleField.currentEditor() {
            let len = (titleField.stringValue as NSString).length
            editor.selectedRange = NSRange(location: 0, length: len)
        }
    }

    private func endRenaming(commit: Bool) {
        guard isEditing else { return }
        isEditing = false
        titleField.delegate = nil
        titleField.isEditable = false
        titleField.isSelectable = false
        titleField.drawsBackground = false
        titleField.isBezeled = false
        if commit { onRename?(titleField.stringValue) }
        refresh()
    }

    func controlTextDidEndEditing(_ obj: Notification) {
        guard isEditing else { return }
        let raw = (obj.userInfo?["NSTextMovement"] as? Int) ?? 0
        if NSTextMovement(rawValue: raw) == .cancel {
            titleField.stringValue = preEditText
            endRenaming(commit: false)
        } else {
            endRenaming(commit: true)
        }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
            titleField.stringValue = preEditText
            endRenaming(commit: false)
            titleField.abortEditing()
            if let tab, tab.app?.activeTab === tab { window?.makeFirstResponder(tab.focusedPane.terminal) }
            return true
        }
        return false
    }

#if DEBUG
    func debugSimulateEscape() {
        guard isEditing, let editor = titleField.currentEditor() as? NSTextView else { return }
        _ = control(titleField, textView: editor, doCommandBy: #selector(NSResponder.cancelOperation(_:)))
    }
#endif

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeInKeyWindow], owner: self))
    }

    override func mouseEntered(with event: NSEvent) { hovered = true; refresh() }
    override func mouseExited(with event: NSEvent) { hovered = false; refresh() }

    private func refresh() {
        let compact = UserDefaults.standard.bool(forKey: "compactTabs")
        headerHeight = compact ? 38 : 56
        childHeight = compact ? 27 : 32
        let grouped = !childrenRows.isEmpty
        var count = 0
        for (index, row) in childrenRows.enumerated() {
            let included = row.pane.map { matches?.contains(ObjectIdentifier($0)) ?? true } ?? false
            row.isHidden = !expanded || !included
            if !row.isHidden { count += 1 }
            row.update(index: index + 1, active: isActive && row.pane === tab?.focusedPane)
        }
        rowHeight.constant = headerHeight + CGFloat(count) * childHeight + (count > 0 ? 5 : 0)
        disclosure.isHidden = !grouped
        circle.isHidden = grouped
        let hint = expanded ? "折叠终端列表" : "展开终端列表"
        disclosure.toolTip = hint
        disclosure.setAccessibilityLabel(hint)
        disclosure.image = NSImage(systemSymbolName: expanded ? "chevron.down" : "chevron.right", accessibilityDescription: hint)
        disclosure.restyle()
        if grouped, let tab {
            let count = matches?.count ?? childrenRows.count
            let info = matches != nil ? "匹配 \(count) / \(childrenRows.count)" : "\(count) 个终端"
            pathField.stringValue = [tab.pinned ? "置顶" : nil, tab.group, info].compactMap { $0 }.joined(separator: " · ")
        }
        needsLayout = true
        cardHeight.constant = compact ? 36 : 52
        titleOffset.constant = compact ? 9 : 7
        pathField.isHidden = compact
        let marker = tab?.marker ?? 0
        circle.color = [Theme.titleIdle, NSColor.systemOrange, .systemGreen, .systemPurple, .systemPink][max(0,min(4,marker))]
        circle.symbol = tab?.pinned == true ? "pin.fill" : tab?.busy == true ? "waveform" : "terminal"
        if marker != 0 { disclosure.contentTintColor = circle.color }
        circle.needsDisplay = true
        let actionLabel = grouped ? "更多会话操作" : "关闭会话"
        closeButton.toolTip = actionLabel
        closeButton.setAccessibilityLabel(actionLabel)
        closeButton.image = NSImage(systemSymbolName: grouped ? "ellipsis" : "xmark", accessibilityDescription: actionLabel)
        closeButton.isHidden = !hovered && !isActive
        addPane.isHidden = !hovered && !isActive
        titleTrailing.constant = addPane.isHidden ? -8 : -54
        addPane.restyle()
        closeButton.contentTintColor = Theme.subtitle
        setAccessibilitySelected(isActive)
        card.layer?.backgroundColor = (isActive && !expanded ? Theme.selection : hovered && !expanded ? Theme.hoverFill : .clear).cgColor
        titleField.textColor = isActive ? Theme.title : Theme.titleIdle
        pathField.textColor = Theme.subtitle
        needsDisplay = true
    }

    func applyTheme() {
        refresh()
        circle.needsDisplay = true
    }

    func reveal(_ pane: SplitPane) {
        guard !isHidden, window != nil else { return }
        window?.layoutIfNeeded()
        if let row = childrenRows.first(where: { $0.pane === pane && !$0.isHidden }) {
            row.scrollToVisible(row.bounds)
        } else { scrollToVisible(bounds) }
    }
}
