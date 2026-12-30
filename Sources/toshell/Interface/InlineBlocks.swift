import Cocoa

/// 和 PTY 显示区分开布局，浏览执行结果时不遮挡提示符，也不向 Shell 发送按键。
final class InlineBlocks: NSView {
    private let title = NSTextField(labelWithString: "")
    private let status = NSTextField(labelWithString: "")
    private let scroller = NSScrollView()
    private let output = NSTextView()
    private lazy var previous = ToolButton("chevron.left", "上一条命令", self, #selector(older))
    private lazy var next = ToolButton("chevron.right", "下一条命令", self, #selector(newer))
    private lazy var expand = ToolButton("chevron.up", "展开或收起输出", self, #selector(toggle))
    private lazy var copyCommand = ToolButton("terminal", "复制命令", self, #selector(copyEntry(_:)))
    private lazy var copyOutput = ToolButton("doc.on.doc", "复制输出", self, #selector(copyEntry(_:)))
    private lazy var hide = ToolButton("xmark", "隐藏内嵌命令块  ⇧⌘B", nil, #selector(App.toggleInline(_:)))
    private weak var app: App?
    private var records = [CommandJournal.Entry]()
    private(set) var current: CommandJournal.Entry?
    private(set) var expanded = false
    var requiredHeight: CGFloat { isHidden ? 0 : (expanded ? 150 : 34) }
    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        isHidden = true
        title.font = hack(12)
        title.lineBreakMode = .byTruncatingMiddle
        status.font = .monospacedDigitSystemFont(ofSize: 11, weight: .medium)
        status.alignment = .right
        output.isEditable = false
        output.isRichText = false
        output.isVerticallyResizable = true
        output.autoresizingMask = [.width]
        output.textContainer?.widthTracksTextView = true
        output.textContainerInset = NSSize(width: 8, height: 6)
        output.font = hack(12)
        scroller.hasVerticalScroller = true
        scroller.autohidesScrollers = true
        scroller.scrollerStyle = .overlay
        scroller.documentView = output
        for view in [previous, next, expand, title, status, copyCommand, copyOutput, hide, scroller] as [NSView] { addSubview(view) }
    }
    required init?(coder: NSCoder) { fatalError() }

    func sync(_ owner: App) {
        app = owner
        hide.target = owner
        let channel = owner.activeTab?.focusedPane.terminal.channel
        let samePane = channel == current?.channel
        let enabled = UserDefaults.standard.bool(forKey: "inlineBlocks") && !owner.recordingPaused
        let follow = !samePane || (!expanded && current?.id == records.first?.id)
        records = enabled ? owner.journal.entries.filter { $0.channel == channel && $0.status != nil } : []
        let item = follow ? records.first : records.first { $0.id == current?.id } ?? records.first
        if (!samePane || item == nil), window?.firstResponder === output {
            window?.makeFirstResponder(owner.activeTab?.focusedPane.terminal)
        }
        if !samePane || item == nil { expanded = false }
        isHidden = item == nil
        if item?.id != current?.id || item?.output != current?.output { show(item) }
        else { refresh() }
    }

    private func show(_ item: CommandJournal.Entry?) {
        current = item
        title.stringValue = item.map { "$ " + $0.command } ?? ""
        title.toolTip = item?.command
        status.stringValue = item?.result ?? ""
        status.toolTip = item?.directory
        if expanded { renderOutput() } else { output.string = "" }
        refresh()
    }

    private func renderOutput() {
        let text = current?.output ?? "（未保留输出）"
        output.string = (text.isEmpty ? "（无输出）" : text) + (current?.truncated == true ? "\n… 仅保留前 256 KiB" : "")
        output.scrollToBeginningOfDocument(nil)
    }
    private var position: Int { records.firstIndex { $0.id == current?.id } ?? 0 }
    @objc func older() { if position + 1 < records.count { show(records[position + 1]) } }
    @objc func newer() { if position > 0 { show(records[position - 1]) } }
    @objc func toggle() {
        expanded.toggle()
        if expanded { renderOutput() } else { output.string = ""; window?.makeFirstResponder(app?.activeTab?.focusedPane.terminal) }
        refresh()
    }
    @objc private func copyEntry(_ sender: NSButton) {
        guard let item = current, let value = sender === copyCommand ? item.command : item.output else { return }
        NSPasteboard.general.clearContents()
        let ok = NSPasteboard.general.setString(value, forType: .string)
        app?.root.toast(ok ? (item.truncated && sender === copyOutput ? "已复制保留的部分输出" : "已复制") : "复制失败")
    }

    func refresh() {
        layer?.backgroundColor = Theme.sidebar.cgColor
        title.textColor = Theme.title
        status.textColor = current?.status == 0 ? (Theme.current.isLight ? rgb(0x23724c) : rgb(0x80d6aa)) : .systemRed
        output.backgroundColor = Theme.canvas
        output.textColor = Theme.terminalFG
        previous.isEnabled = position + 1 < records.count
        next.isEnabled = position > 0
        copyOutput.isEnabled = current?.output?.isEmpty == false
        expand.image = NSImage(systemSymbolName: expanded ? "chevron.down" : "chevron.up", accessibilityDescription: "输出")
        for button in [previous, next, expand, copyCommand, copyOutput, hide] { button.restyle() }
        scroller.isHidden = !expanded
        needsLayout = true
        if frame.height != requiredHeight { superview?.needsLayout = true }
    }
    override func layout() {
        super.layout()
        let w = bounds.width, y = bounds.height - 30
        for (i, button) in [previous,next,expand].enumerated() {
            button.frame = NSRect(x: 6 + CGFloat(i) * 28, y: y, width: 26, height: 26)
        }
        for (i, button) in [hide,copyOutput,copyCommand].enumerated() {
            button.frame = NSRect(x: w - 32 - CGFloat(i) * 28, y: y, width: 26, height: 26)
        }
        let resultWidth: CGFloat = w < 480 ? 90 : 140
        status.frame = NSRect(x: w - resultWidth - 97, y: y + 5, width: resultWidth, height: 17)
        status.lineBreakMode = .byTruncatingTail
        title.frame = NSRect(x: 94, y: y + 4, width: max(10, status.frame.minX - 100), height: 18)
        if expanded {
            scroller.frame = NSRect(x: 8, y: 5, width: max(1,w - 16), height: max(1,bounds.height - 39))
            output.setFrameSize(NSSize(width: scroller.contentSize.width, height: max(output.frame.height, scroller.contentSize.height)))
        }
    }
}
