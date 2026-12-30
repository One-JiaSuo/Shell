import Cocoa
import SwiftTerm

/// 独立于终端网格的查找行，窄窗格也不会遮住命令和输出。
final class OutputSearch: NSView, NSSearchFieldDelegate {
    private(set) weak var terminal: LinkTerminalView?
    let field = FlatSearchField()
    private let result = NSTextField(labelWithString: "")
    private let previous = ToolButton("chevron.up", "上一个匹配项  ⇧⌘G", nil, nil)
    private let next = ToolButton("chevron.down", "下一个匹配项  ⌘G", nil, nil)
    private let close = ToolButton("xmark", "结束查找  Esc", nil, nil)
    private let matchCase = NSButton(checkboxWithTitle: "区分大小写", target: nil, action: nil)
    private var pending: DispatchWorkItem?
    var onDismiss: (() -> Void)?
    override init(frame: NSRect) {
        super.init(frame: frame)
        field.placeholderString = "查找当前窗格的输出"
        field.delegate = self
        field.sendsSearchStringImmediately = true
        field.setAccessibilityLabel("查找终端输出")
        result.font = .monospacedDigitSystemFont(ofSize: 11, weight: .medium)
        result.alignment = .right
        matchCase.font = .systemFont(ofSize: 11)
        for control in [matchCase, previous, next, close] {
            control.target = self
            control.action = #selector(click(_:))
            addSubview(control)
        }
        addSubview(field)
        addSubview(result)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func layout() {
        super.layout()
        let w = bounds.width
        guard w > 0 else { return }
        field.frame = NSRect(x: 12, y: 7, width: max(90, w - 310), height: 26)
        result.frame = NSRect(x: w - 292, y: 10, width: 84, height: 18)
        matchCase.frame = NSRect(x: w - 197, y: 9, width: 92, height: 21)
        for (i, button) in [previous, next, close].enumerated() {
            button.frame = NSRect(x: w - 100 + 31 * CGFloat(i), y: 6, width: 28, height: 28)
        }
    }
    func applyTheme() {
        layer?.backgroundColor = Theme.sidebar.cgColor
        field.applyTheme()
        result.textColor = Theme.subtitle
        [previous, next, close].forEach { $0.restyle() }
    }
    func present(_ view: LinkTerminalView, direction: Int) {
        let wasHidden = isHidden
        if terminal !== view { terminal?.clearSearchHighlights(); terminal = view }
        isHidden = false
        if wasHidden, let selected = view.getSelection(), !selected.isEmpty, selected.count <= 200, !selected.contains("\n") {
            field.stringValue = selected
        }
        if direction == 0 || field.stringValue.isEmpty { window?.makeFirstResponder(field); field.selectText(nil) }
        if !field.stringValue.isEmpty { run(forward: direction >= 0) }
    }
    func dismiss(restore: Bool = true) {
        guard !isHidden else { return }
        pending?.cancel()
        isHidden = true
        terminal?.clearSearchHighlights()
        if restore { window?.makeFirstResponder(terminal) }
        terminal = nil
        result.stringValue = ""
        onDismiss?()
    }
    @objc private func click(_ sender: NSButton) {
        if sender === close { dismiss() } else { run(forward: sender !== previous) }
    }
    func controlTextDidChange(_ notification: Notification) {
        pending?.cancel()
        guard (field.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
        let work = DispatchWorkItem { [weak self] in self?.run(forward: true) }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: work)
    }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
        guard !textView.hasMarkedText() else { return false }
        if command == #selector(NSResponder.cancelOperation(_:)) { dismiss(); return true }
        if command == #selector(NSResponder.insertNewline(_:)) {
            run(forward: !NSEvent.modifierFlags.contains(.shift)); return true
        }
        return false
    }
    private func run(forward: Bool) {
        pending?.cancel()
        guard let terminal else { return }
        let query = field.stringValue
        guard !query.isEmpty else { terminal.clearSearch(); result.stringValue = ""; return }
        var options = SearchOptions()
        options.caseSensitive = matchCase.state == .on
        let found = forward ? terminal.findNext(query, options: options) : terminal.findPrevious(query, options: options)
        if found {
            let n = terminal.searchMatchSummary(query, options: options)
            result.stringValue = n.total >= 1000 ? "1000+ 项" : "\(n.index) / \(n.total)"
        } else { result.stringValue = "无匹配" }
    }
}
