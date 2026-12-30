import Cocoa
import SwiftTerm
import TerminalCore

final class FlatSearchField: NSSearchField {
    override init(frame: NSRect) {
        super.init(frame: frame)
        bezelStyle = .squareBezel
        drawsBackground = false
        focusRingType = .none
        wantsLayer = true
        layer?.cornerRadius = 3
        layer?.borderWidth = 1
        applyTheme()
    }
    required init?(coder: NSCoder) { fatalError() }

    func applyTheme() {
        textColor = Theme.fieldText
        layer?.backgroundColor = Theme.canvas.cgColor
        layer?.borderColor = (currentEditor() == nil ? Theme.stripEdge : Theme.subtitle).cgColor
    }

    override func becomeFirstResponder() -> Bool {
        let accepted = super.becomeFirstResponder()
        if accepted { layer?.borderColor = Theme.subtitle.cgColor }
        return accepted
    }

    override func textDidEndEditing(_ notification: Notification) {
        super.textDidEndEditing(notification)
        layer?.borderColor = Theme.stripEdge.cgColor
    }
}

final class ToolButton: NSButton {
    private var hover = false
    var prominent = false { didSet { restyle() } }
    var selected = false { didSet { restyle() } }

    init(_ symbol: String, _ label: String, _ target: AnyObject?, _ action: Selector?, title: String = "") {
        super.init(frame: .zero)
        self.target = target
        self.action = action
        self.title = title
        self.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
        imagePosition = title.isEmpty ? .imageOnly : .imageLeading
        font = .systemFont(ofSize: 12, weight: .medium)
        symbolConfiguration = .init(pointSize: 13, weight: .medium)
        toolTip = label
        setAccessibilityLabel(label)
        isBordered = false
        bezelStyle = .regularSquare
        wantsLayer = true
        layer?.cornerRadius = 3
        restyle()
    }
    required init?(coder: NSCoder) { fatalError() }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.filter { $0.owner === self }.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.inVisibleRect,.mouseEnteredAndExited,.activeAlways], owner: self))
    }
    override func mouseEntered(with event: NSEvent) { hover = true; restyle() }
    override func mouseExited(with event: NSEvent) { hover = false; restyle() }
    func restyle() {
        let ink = selected || prominent || hover ? Theme.title : Theme.titleIdle
        contentTintColor = ink
        if !title.isEmpty {
            attributedTitle = NSAttributedString(string: title, attributes: [.foregroundColor: ink, .font: font!])
        }
        layer?.backgroundColor = (hover ? Theme.selection : selected || prominent ? Theme.hoverFill : .clear).cgColor
    }
}

final class SidebarGrip: NSView {
    var resize: ((CGFloat?) -> Void)?
    override func resetCursorRects() { addCursorRect(bounds, cursor: .resizeLeftRight) }
    override func mouseDown(with event: NSEvent) { if event.clickCount == 2 { resize?(nil) } }
    override func mouseDragged(with event: NSEvent) { resize?(event.locationInWindow.x) }
}

private final class WindowDragBar: NSView {
    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 1 { window?.performDrag(with: event) }
        else { super.mouseDown(with: event) }
    }
}

final class RootView: NSView {
    override var isFlipped: Bool { true }
    private let top = WindowDragBar(), sidebar = NSView(), footer = NSView()
    private let grip = SidebarGrip()
    private let edge = NSView(), rule = NSView(), baseline = NSView()
    private let scroll = NSScrollView()
    private let title = NSTextField(labelWithString: "toshell")
    private let sessionCount = NSTextField(labelWithString: "会话")
    let addTerminal: ToolButton
    private let empty = NSTextField(wrappingLabelWithString: "没有匹配的会话\n按 Esc 清空筛选")
    private let status = NSTextField(labelWithString: "")
    private let path = NSButton()
    private let mic: ToolButton
    let speechField = NSTextField()
    private let speechApply = NSButton(title: "填入", target: nil, action: nil)
    private(set) weak var speechTarget: LinkTerminalView?
    private let notice = NSTextField(labelWithString: "")
    private var dismiss: DispatchWorkItem?
    private let sidebarButton, command, folder, plus, splitH, splitV, zoom, find, help, copyButton: ToolButton
    let settingsButton: ToolButton
    private let blocks, history: ToolButton
    let filter = FlatSearchField()
    let tabStack = FlippedStackView()
    let contentHost = NSView()
    let inlineBlocks = InlineBlocks(frame: .zero)
    var isRecordingPaused = false
    let finder = OutputSearch()
    private var buttons: [ToolButton] { [sidebarButton, command, folder, plus, addTerminal, splitH, splitV, zoom, find, blocks, history, settingsButton, help, copyButton, mic] }
    private var wantsSidebar = true
    private var forceSidebar = false
    var sidebarShown: Bool { !sidebar.isHidden }
    private var requestedWidth = UserDefaults.standard.double(forKey: "sidebarWidth")
    private var shortStatus = "", longStatus = ""

    init(frame: NSRect, owner: App) {
        sidebarButton = ToolButton("sidebar.left", "显示或隐藏侧边栏  ⌘\\", owner, #selector(App.toggleSidebarAction(_:)))
        command = ToolButton("command", "搜索命令或切换标签  ⌘P", owner, #selector(App.showCommands(_:)), title: "  搜索命令或切换标签       ⌘P")
        folder = ToolButton("folder.badge.plus", "在文件夹中新建  ⌘O", owner, #selector(App.openFolder(_:)))
        addTerminal = ToolButton("plus", "新建独立终端会话  ⌘T", owner, #selector(App.newTabAction(_:)))
        plus = ToolButton("plus", "新建标签  ⌘T", owner, #selector(App.newTabAction(_:)))
        splitH = ToolButton("rectangle.split.2x1", "向右分屏  ⌘D", owner, #selector(App.splitRightAction(_:)))
        splitV = ToolButton("rectangle.split.1x2", "向下分屏  ⇧⌘D", owner, #selector(App.splitDownAction(_:)))
        zoom = ToolButton("arrow.up.left.and.arrow.down.right", "放大或还原当前窗格  ⇧⌘↩", owner, #selector(App.zoomPane(_:)))
        find = ToolButton("magnifyingglass", "查找终端输出  ⌘F", owner, #selector(App.findOutput(_:)))
        blocks = ToolButton("rectangle.stack", "当前命令块  ⌘B", owner, #selector(App.showBlocks(_:)))
        history = ToolButton("clock.arrow.circlepath", "历史命令与收藏  ⌘R", owner, #selector(App.showHistory(_:)))
        help = ToolButton("keyboard", "快捷键与使用帮助  ⌘/", owner, #selector(App.showGuide(_:)))
        mic = ToolButton("mic", "语音输入栏 · 配合微信输入法使用  ⇧⌘M", owner, #selector(App.toggleSpeech(_:)))
        copyButton = ToolButton("doc.on.doc", "复制路径  ⌥⌘C", owner, #selector(App.copyPath(_:)))
        settingsButton = ToolButton("gearshape", "偏好设置  ⌘,", owner, #selector(App.showSettingsAction(_:)))
        super.init(frame: frame)
        wantsLayer = true
        for view in [top, sidebar, contentHost, inlineBlocks, footer, edge, rule, baseline, grip, finder, notice] as [NSView] {
            view.wantsLayer = true
            addSubview(view)
        }
        [sidebarButton, title, command, plus, splitH, splitV, zoom, find, blocks, history, settingsButton].forEach(top.addSubview)
        [sessionCount, folder, addTerminal, filter, scroll, empty].forEach(sidebar.addSubview)
        [path, copyButton, status, help].forEach(footer.addSubview)
        footer.addSubview(mic)
        footer.addSubview(speechField)
        footer.addSubview(speechApply)
        speechField.isHidden = true
        speechApply.isHidden = true
        speechField.usesSingleLineMode = true
        speechField.placeholderString = "使用微信输入法的语音键说话，回车只填入"
        speechField.setAccessibilityLabel("语音转写草稿")
        speechField.delegate = self
        for control in [speechApply as NSControl, speechField] {
            control.target = owner
            control.action = #selector(App.applySpeech(_:))
        }
        plus.prominent = true
        command.layer?.borderWidth = 1
        command.imagePosition = .noImage
        updateCommandKey()
        title.font = .systemFont(ofSize: 14, weight: .bold)
        sessionCount.font = .systemFont(ofSize: 12, weight: .semibold)
        sessionCount.lineBreakMode = .byTruncatingTail
        filter.placeholderString = "筛选会话或终端  ⇧⌘F"
        filter.setAccessibilityLabel("筛选会话、终端、分组或路径")
        filter.sendsSearchStringImmediately = true
        filter.sendsWholeSearchString = false
        filter.delegate = owner
        filter.font = .systemFont(ofSize: 12)
        empty.alignment = .center
        empty.font = .systemFont(ofSize: 12)
        empty.isHidden = true
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.scrollerStyle = .overlay
        scroll.autohidesScrollers = true
        tabStack.orientation = .vertical
        tabStack.alignment = .leading
        tabStack.spacing = 2
        tabStack.detachesHiddenViews = true
        tabStack.translatesAutoresizingMaskIntoConstraints = false
        scroll.documentView = tabStack
        NSLayoutConstraint.activate([tabStack.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
            tabStack.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
            tabStack.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor)])
        grip.toolTip = "拖动调整侧栏宽度，双击重置"
        grip.setAccessibilityRole(.splitter)
        grip.setAccessibilityLabel("调整会话侧栏宽度")
        grip.resize = { [weak self] value in
            guard let self else { return }
            self.requestedWidth = min(380, max(172, value ?? 222))
            UserDefaults.standard.set(self.requestedWidth, forKey: "sidebarWidth")
            self.needsLayout = true
        }
        path.isBordered = false
        path.font = .monospacedSystemFont(ofSize: 11.5, weight: .medium)
        path.alignment = .left
        path.image = NSImage(systemSymbolName: "folder", accessibilityDescription: nil)
        path.imagePosition = .imageLeading
        path.cell?.lineBreakMode = .byTruncatingMiddle
        path.target = owner
        path.action = #selector(App.showDirectory(_:))
        status.font = .monospacedDigitSystemFont(ofSize: 11.5, weight: .medium)
        status.alignment = .right
        status.lineBreakMode = .byTruncatingTail
        notice.isHidden = true
        notice.alignment = .center
        notice.font = .systemFont(ofSize: 12, weight: .semibold)
        notice.layer?.cornerRadius = 4
        notice.layer?.borderWidth = 1
        finder.isHidden = true
        finder.onDismiss = { [weak self] in self?.needsLayout = true; self?.find.selected = false }
        applyTheme()
    }
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        let w = bounds.width, h = bounds.height
        let showing = wantsSidebar && (forceSidebar || w >= 880 || !UserDefaults.standard.bool(forKey: "autoCollapse"))
        let width = showing ? min(max(172, requestedWidth), min(380, floor(w * 0.34))) : 0
        sidebar.isHidden = !showing
        grip.isHidden = !showing
        edge.isHidden = !showing
        if sidebarButton.selected != showing { sidebarButton.selected = showing }
        top.frame = NSRect(x: 0, y: 0, width: w, height: 46)
        rule.frame = NSRect(x: 0, y: 45, width: w, height: 1)
        sidebarButton.frame = NSRect(x: 80, y: 8, width: 32, height: 30)
        title.frame = NSRect(x: 122, y: 13, width: 65, height: 21)
        var trailing = w - 12
        for button in [settingsButton, zoom, splitV, splitH, find, history, blocks, plus] where !button.isHidden {
            trailing -= 33
            button.frame = NSRect(x: trailing, y: 8, width: 30, height: 30)
            if button === settingsButton || button === find { trailing -= 5 }
        }
        let length = min(354, w * 0.34, trailing - 215)
        command.frame = NSRect(x: min((w - length)/2, trailing - length - 10), y: 8, width: length, height: 30)
        sidebar.frame = NSRect(x: 0, y: 46, width: showing ? width : 190, height: h - 46)
        let sw = sidebar.bounds.width, sh = sidebar.bounds.height
        folder.isHidden = sw < 205
        sessionCount.frame = NSRect(x: 14, y: sh - 29, width: sw - (folder.isHidden ? 52 : 82), height: 18)
        folder.frame = NSRect(x: sw - 66, y: sh - 34, width: 28, height: 28)
        addTerminal.frame = NSRect(x: sw - 37, y: sh - 34, width: 28, height: 28)
        filter.frame = NSRect(x: 12, y: sh - 68, width: sw - 24, height: 26)
        scroll.frame = NSRect(x: 0, y: 0, width: sw, height: sh - 79)
        empty.frame = NSRect(x: 8, y: sh - 155, width: sw - 16, height: 50)
        edge.frame = NSRect(x: width - 1, y: 46, width: 1, height: sh)
        grip.frame = NSRect(x: width - 4, y: 46, width: 8, height: sh)
        let cw = w - width, fh: CGFloat = finder.isHidden ? 0 : 40
        finder.frame = NSRect(x: width, y: 46, width: cw, height: fh)
        let blockHeight = min(inlineBlocks.requiredHeight, max(0, sh - fh - 186))
        contentHost.frame = NSRect(x: width, y: 46 + fh, width: cw, height: sh - fh - 32 - blockHeight)
        inlineBlocks.frame = NSRect(x: width, y: h - 32 - blockHeight, width: cw, height: blockHeight)
        footer.frame = NSRect(x: width, y: h - 32, width: cw, height: 32)
        baseline.frame = NSRect(x: width, y: h - 32, width: cw, height: 1)
        let label = cw < 655 ? shortStatus : longStatus
        if status.stringValue != label { status.stringValue = label }
        let labelWidth = min(cw * 0.45, status.intrinsicContentSize.width + 6)
        help.frame = NSRect(x: cw - 40, y: 1, width: 30, height: 28)
        mic.frame = NSRect(x: cw - 72, y: 1, width: 30, height: 28)
        speechField.frame = NSRect(x: 9, y: 4, width: max(44,cw - 155), height: 24)
        speechApply.frame = NSRect(x: cw - 145, y: 1, width: 68, height: 29)
        status.frame = NSRect(x: cw - 82 - labelWidth, y: 6, width: labelWidth, height: 18)
        let pw = min(cw - labelWidth - 137, path.intrinsicContentSize.width + 4)
        path.frame = NSRect(x: 14, y: 4, width: max(45, pw), height: 24)
        copyButton.frame = NSRect(x: path.frame.maxX + 4, y: 2, width: 27, height: 27)
        let nw = min(cw - 30, notice.intrinsicContentSize.width + 32)
        notice.frame = NSRect(x: width + (cw - nw)/2, y: h - 85, width: nw, height: 34)
    }

    func updateSessionCount(_ count: Int, total: Int, terminals: Int) {
        empty.isHidden = count > 0
        let searching = !filter.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        sessionCount.stringValue = searching ? "匹配 \(terminals) 个终端" : "会话 \(total)  ·  终端 \(terminals)"
        sessionCount.toolTip = searching ? "匹配 \(count) 个会话中的 \(terminals) 个终端" : "共 \(total) 个会话，\(terminals) 个终端"
    }

    func setSpeechTarget(_ target: LinkTerminalView?) {
        if !speechField.isHidden {
            speechTarget?.speechDraft = speechField.stringValue
            window?.endEditing(for: speechField)
        }
        speechTarget = target
        mic.selected = target != nil
        speechField.stringValue = target?.speechDraft ?? ""
        speechField.isHidden = target == nil
        speechApply.isHidden = target == nil
        path.isHidden = target != nil
        copyButton.isHidden = target != nil
        status.isHidden = target != nil
        if target != nil { window?.makeFirstResponder(speechField) }
    }
#if DEBUG
    var sessionSummary: String { sessionCount.stringValue }
#endif

    func update(path value: String?, paneCount: Int, font: Int, title: String?, zoomed: Bool, busy: Bool) {
        path.title = "  " + displayPath(value)
        path.toolTip = "在访达中打开：" + (value ?? NSHomeDirectory())
        path.setAccessibilityLabel(path.toolTip)
        zoom.isHidden = paneCount < 2
        zoom.selected = zoomed
        let mode = zoomed ? "专注模式" : "\(paneCount) 个窗格"
        shortStatus = (isRecordingPaused ? "已暂停记录" : (busy ? "运行中" : "就绪")) + "    ·    " + mode
        longStatus = shortStatus + "    ·    \(font) 磅"
        status.toolTip = title
        status.textColor = busy ? Theme.titleIdle : Theme.subtitle
        needsLayout = true
    }

    func setSidebarVisible(_ visible: Bool, force: Bool = false) {
        wantsSidebar = visible
        forceSidebar = force && visible && bounds.width < 880
        needsLayout = true
    }
    func resetSidebarOverride() { forceSidebar = false; needsLayout = true }
    func reloadSidebarWidth() {
        requestedWidth = UserDefaults.standard.double(forKey: "sidebarWidth")
        needsLayout = true
    }

    func updateCommandKey() {
        command.title = "搜索命令或切换标签       " + App.commandLabel
        command.toolTip = "命令面板 " + App.commandLabel
        command.setAccessibilityLabel(command.toolTip)
        command.restyle()
    }
    func showFinder(for terminal: LinkTerminalView, direction: Int) {
        finder.present(terminal, direction: direction)
        find.selected = true
        needsLayout = true
    }
    func toast(_ message: String) {
        dismiss?.cancel()
        notice.stringValue = message
        notice.alphaValue = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 1 : 0
        notice.isHidden = false
        if notice.alphaValue < 1 {
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.14
                notice.animator().alphaValue = 1
            }
        }
        needsLayout = true
        NSAccessibility.post(element: self, notification: .announcementRequested,
            userInfo: [.announcement: message, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
        let work = DispatchWorkItem { [weak self] in self?.notice.isHidden = true }
        dismiss = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.8, execute: work)
    }

    func applyTheme() {
        layer?.backgroundColor = Theme.canvas.cgColor
        for view in [top, sidebar, footer] { view.layer?.backgroundColor = Theme.sidebar.cgColor }
        contentHost.layer?.backgroundColor = Theme.canvas.cgColor
        for view in [rule, edge, baseline] { view.layer?.backgroundColor = Theme.stripEdge.cgColor }
        buttons.forEach { $0.restyle() }
        filter.applyTheme()
        command.layer?.borderColor = Theme.cardBorder.cgColor
        title.textColor = Theme.title
        path.contentTintColor = Theme.titleIdle
        sessionCount.textColor = Theme.titleIdle
        empty.textColor = Theme.subtitle
        status.textColor = Theme.subtitle
        notice.layer?.backgroundColor = Theme.cardFill.cgColor
        notice.layer?.borderColor = Theme.cardBorder.cgColor
        notice.textColor = Theme.title
        finder.applyTheme()
        inlineBlocks.refresh()
    }
}

extension RootView: NSTextFieldDelegate {
    func controlTextDidChange(_ notification: Notification) {
        if notification.object as? NSTextField === speechField { speechTarget?.speechDraft = speechField.stringValue }
    }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        if control === speechField && selector == #selector(NSResponder.cancelOperation(_:)) && !textView.hasMarkedText() {
            let terminal = speechTarget
            setSpeechTarget(nil)
            if let terminal { window?.makeFirstResponder(terminal) }
            return true
        }
        return false
    }
}

extension App {
    @objc func toggleSpeech(_ sender: Any?) {
        guard let terminal = activeTab?.focusedPane.terminal else { return }
        if !root.speechField.isHidden {
            root.setSpeechTarget(nil); window.makeFirstResponder(terminal); return
        }
        suggestions.dismiss()
        root.finder.dismiss(restore: false)
        root.setSpeechTarget(terminal)
    }
    @objc func applySpeech(_ sender: Any?) {
        guard let terminal = root.speechTarget, activeTab?.focusedPane.terminal === terminal,
              terminal.shellProcess?.running == true,
              (root.speechField.currentEditor() as? NSTextView)?.hasMarkedText() != true,
              let line = LinkTerminalView.speechLine(root.speechField.stringValue) else {
            root.toast("请先完成输入，并检查当前终端与转写内容"); return
        }
        guard window.makeFirstResponder(terminal), window.firstResponder === terminal else { return }
        root.setSpeechTarget(nil)
        terminal.speechDraft = ""
        terminal.pasteText(line)
    }
}
