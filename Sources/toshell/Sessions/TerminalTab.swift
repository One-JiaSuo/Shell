import Cocoa
import SwiftTerm
import TerminalCore

// MARK: - Terminal tab

@MainActor
final class TerminalTab: NSObject {
    let container = NSView()
    let row: TabRow
    weak var app: App?
    var fontSize: CGFloat
    private let startingDirectory: String?
    private(set) var panes: [SplitPane] = []
    var showsPaneList: Bool { panes.count > 1 }
    private(set) var focusedPane: SplitPane!
    private(set) var customTitle: String?
    var pinned = false
    var marker = 0
    var group: String?
    var busy = false
    private(set) var zoomed = false
    private var zoomHost: NSView?
    private var started = false

    var displayTitle: String? { customTitle ?? focusedPane?.oscTitle }

    enum Direction { case left, right, up, down }

    init(app: App, fontSize: CGFloat, startingDirectory: String?) {
        self.app = app
        self.fontSize = fontSize
        self.startingDirectory = startingDirectory
        row = TabRow(frame: .zero)
        super.init()
        row.tab = self
        let first = SplitPane(tab: self, fontSize: fontSize, startingDirectory: startingDirectory)
        panes = [first]
        focusedPane = first
        first.container.autoresizingMask = [.width, .height]
        container.addSubview(first.container)
        row.update(title: "shell", path: displayPath(first.currentDirectory))
        row.onClick = { [weak self] in
            guard let self else { return }
            self.app?.activate(tab: self)
        }
        row.onRename = { [weak self] name in self?.rename(to: name) }
        row.onClose = { [weak self] in
            guard let self else { return }
            self.app?.requestCloseTab(self)
        }
    }

    var currentDirectory: String? { focusedPane?.currentDirectory }

    func terminateAll() {
        panes.forEach { $0.terminal.stop() }
    }

    func applyTheme() {
        container.wantsLayer = true
        zoomHost?.layer?.backgroundColor = Theme.canvas.cgColor
        (zoomHost as? PaneContainer)?.caption.textColor = Theme.title
        panes.forEach {
            $0.applyTheme()
            $0.setFocused($0 === focusedPane)
        }
        row.applyTheme()
    }

    func applyFont() {
        let font = terminalFont(fontSize)
        panes.forEach { $0.applyFont(font) }
    }

    func refreshPaneAppearance() {
        updateFocusVisuals()
        refreshRow()
    }

    func startIfNeeded() {
        guard !started else { return }
        started = true
        focusedPane.startIfNeeded()
#if DEBUG
        runTerminalDemos()
#endif
    }

    // MARK: Splitting

    func split(_ vertical: Bool, directory: String? = nil) {
        guard let target = focusedPane else { return }
        guard target.remote == nil else { app?.root.toast("远程连接使用独立标签，请从服务器菜单新建连接"); return }
        if zoomed { toggleZoom() }
        target.refreshDirectory()
        let prefs = UserDefaults.standard
        // 重建工作区时必须保留保存的目录和树结构，不套用手动分屏偏好。
        let fromHome = prefs.integer(forKey: "splitDirectory") == 1
        let path = directory ?? (fromHome ? NSHomeDirectory() : target.currentDirectory ?? startingDirectory)
        let pane = SplitPane(tab: self, fontSize: fontSize, startingDirectory: path)
        if target.paneNumber == nil { target.paneNumber = 1 }
        pane.paneNumber = (panes.compactMap(\.paneNumber).max() ?? 1) + 1
        insert(pane, beside: target, vertical: vertical)
        panes.append(pane)
        row.collapsed = false
        pane.startIfNeeded()
        let keepFocus = directory == nil && prefs.integer(forKey: "splitFocus") == 1
        focus(pane: keepFocus ? target : pane)
    }

    private func insert(_ pane: SplitPane, beside target: SplitPane, vertical: Bool) {
        let parent = target.container.superview ?? container
        let frame = target.container.frame
        let split = ThemedSplitView(frame: frame)
        split.isVertical = vertical
        split.dividerStyle = .thin
        split.autoresizingMask = [.width, .height]

        let half = NSRect(x: 0, y: 0, width: vertical ? frame.width / 2 : frame.width,
                          height: vertical ? frame.height : frame.height / 2)
        // 先替换当前叶子，再按新布局均分同一排或同一列。
        parent.replaceSubview(target.container, with: split)
        split.frame = frame
        target.container.frame = half
        pane.container.frame = half
        // 横向分割也是子视图 0 在上：target 在前(上)，新窗格在后(下)
        split.addSubview(target.container)
        split.addSubview(pane.container)
        container.window?.layoutIfNeeded()
        split.adjustSubviews()
        equalizeGroup(containing: split)
    }

    func equalizeAll() {
        guard let root = container.subviews.compactMap({ $0 as? ThemedSplitView }).first else { return }
        container.layoutSubtreeIfNeeded()
        equalize(root, allDirections: true)
    }

    private func equalizeGroup(containing split: ThemedSplitView) {
        var root = split
        while let parent = root.superview as? ThemedSplitView, parent.isVertical == root.isVertical {
            root = parent
        }
        equalize(root, allDirections: false)
    }

    // 上下叠放的窗格只算一列，左右并排的窗格只算一行。
    private func trackCount(_ view: NSView, vertical: Bool) -> Int {
        guard let split = view as? ThemedSplitView, split.isVertical == vertical else { return 1 }
        return split.subviews.reduce(0) { $0 + trackCount($1, vertical: vertical) }
    }

    private func equalize(_ split: ThemedSplitView, allDirections: Bool) {
        guard split.subviews.count == 2 else { return }
        let vertical = split.isVertical
        let first = trackCount(split.subviews[0], vertical: vertical)
        let total = first + trackCount(split.subviews[1], vertical: vertical)
        let length = vertical ? split.bounds.width : split.bounds.height
        let gap = split.dividerThickness
        let available = length - CGFloat(total - 1) * gap
        if available > 0 {
            let position = available * CGFloat(first) / CGFloat(total) + CGFloat(first - 1) * gap
            split.setPosition(position, ofDividerAt: 0)
            split.layoutSubtreeIfNeeded()
        }
        for case let child as ThemedSplitView in split.subviews where allDirections || child.isVertical == vertical {
            equalize(child, allDirections: allDirections)
        }
    }

    func focus(pane: SplitPane) {
        guard panes.contains(pane), let app, app.activeTab === self else { return }
        if zoomed && pane !== focusedPane { toggleZoom() }
        if !app.root.filter.stringValue.isEmpty { app.clearFilter() }
        if pane !== focusedPane { row.collapsed = false }
        // 菜单、鼠标和键盘必须使用同一个已获得输入焦点的终端。
        guard pane.terminal.window === app.window else { return }
        if app.window.firstResponder !== pane.terminal && !app.window.makeFirstResponder(pane.terminal) { return }
        focusedPane = pane
        updateFocusVisuals()
        refreshRow()
        app.tabFocusChanged(self)
        row.reveal(pane)
    }

    private func updateFocusVisuals() {
        panes.forEach { $0.setFocused($0 === focusedPane) }
    }

    func refreshRow() {
        let name = customTitle ?? (showsPaneList ? panes.first?.lastTitle : focusedPane.nickname ?? focusedPane.lastTitle) ?? "shell"
        row.update(title: name, path: displayPath(focusedPane.currentDirectory))
    }

    func rename(to raw: String?) {
        let trimmed = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        customTitle = trimmed.isEmpty ? nil : trimmed
        refreshRow()
        if app?.activeTab === self {
            app?.tabFocusChanged(self)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.app?.activeTab === self,
                      !(self.app?.window.firstResponder is NSTextView), self.app?.root.finder.isHidden == true else { return }
                self.app?.window.makeFirstResponder(self.focusedPane.terminal)
            }
        }
    }

    func focusAdjacent(_ direction: Direction) {
        guard panes.count > 1, let current = focusedPane else { return }
        let host = container
        let cf = current.container.convert(current.container.bounds, to: host)
        var best: (SplitPane, CGFloat)?
        for pane in panes where pane !== current {
            let f = pane.container.convert(pane.container.bounds, to: host)
            // 必须沿移动方向有共同边界，不能按中心点误选斜对角窗格。
            let overlapX = min(f.maxX, cf.maxX) - max(f.minX, cf.minX)
            let overlapY = min(f.maxY, cf.maxY) - max(f.minY, cf.minY)
            let gap, overlap, offset: CGFloat
            switch direction {
            case .left:
                (gap, overlap, offset) = (cf.minX - f.maxX, overlapY, abs(f.midY - cf.midY))
            case .right:
                (gap, overlap, offset) = (f.minX - cf.maxX, overlapY, abs(f.midY - cf.midY))
            case .up:
                (gap, overlap, offset) = (f.minY - cf.maxY, overlapX, abs(f.midX - cf.midX))
            case .down:
                (gap, overlap, offset) = (cf.minY - f.maxY, overlapX, abs(f.midX - cf.midX))
            }
            guard overlap > 0, gap >= 0, gap <= ThemedSplitView.thickness + 1 else { continue }
            if offset < (best?.1 ?? .infinity) { best = (pane, offset) }
        }
        if let pane = best?.0 { focus(pane: pane) }
    }

    func closeFocusedPane() {
        guard let focusedPane else { return }
        closePane(focusedPane)
    }

    func closePane(_ pane: SplitPane) {
        guard panes.count > 1, panes.contains(pane) else { return }
        // 把保留的窗格移出旧分割视图时，AppKit 会撤销其键盘焦点。
        // Shell 可能在用户输入筛选词或编辑会话名称时自行退出。不能把后续按键送入另一个 Shell。
        let responder = app?.window.firstResponder
        let editing = responder is NSTextView && app?.root.finder.terminal !== pane.terminal
        let restoreInput = !editing && (pane === focusedPane || responder === focusedPane.terminal)
        if zoomed && (pane === focusedPane || panes.count == 2) { toggleZoom(restoreInput: false) }
        pane.terminal.stop()
        // 每次拆分都是二叉树；移除叶子后用其兄弟替代父节点，保留其余布局。
        let parent = pane.container.superview as? ThemedSplitView
        let sibling = parent?.subviews.first { $0 !== pane.container }
        let frame = parent?.frame
        pane.container.removeFromSuperview()
        if let parent, let host = parent.superview, let sibling, let frame {
            sibling.removeFromSuperview()
            // 离开 NSSplitView 后不再由分隔条布局，必须恢复普通视图的尺寸管理。
            sibling.translatesAutoresizingMaskIntoConstraints = true
            sibling.autoresizingMask = [.width, .height]
            host.replaceSubview(parent, with: sibling)
            sibling.frame = host === container ? host.bounds : frame
            (host as? NSSplitView)?.adjustSubviews()
            sibling.needsLayout = true
        }
        panes.removeAll { $0 === pane }
        busy = panes.contains { $0.busy }
        container.layoutSubtreeIfNeeded()
        if let parent, let sibling {
            let outer = sibling.superview as? ThemedSplitView
            let inner = sibling as? ThemedSplitView
            if let outer, outer.isVertical == parent.isVertical || outer.isVertical == inner?.isVertical {
                equalizeGroup(containing: outer)
            } else if let inner, inner.isVertical == parent.isVertical {
                equalizeGroup(containing: inner)
            }
        }
        if pane === focusedPane {
            focusedPane = panes.first { candidate in
                guard let sibling else { return false }
                return candidate.container === sibling || candidate.container.isDescendant(of: sibling)
            } ?? panes.first
        }
        if restoreInput, app?.activeTab === self {
            app?.window.makeFirstResponder(focusedPane.terminal)
        }
        updateFocusVisuals()
        refreshRow()
        app?.tabFocusChanged(self)
        if app?.activeTab === self && restoreInput { row.reveal(focusedPane) }
    }

    func paneUpdated(_ pane: SplitPane) {
        pane.updateCaption()
        guard panes.contains(pane) else { return }
        refreshRow()
        app?.tabFocusChanged(self)
    }

    func toggleZoom(restoreInput: Bool = true) {
        guard let pane = focusedPane, panes.count > 1 else { return }
        if let host = zoomHost {
            pane.terminal.removeFromSuperview()
            host.removeFromSuperview()
            zoomHost = nil
            zoomed = false
            pane.reattachTerminal()
        } else {
            let host = PaneContainer(frame: container.bounds)
            host.pane = pane
            host.split = true
            host.caption.textColor = Theme.title
            host.caption.stringValue = "专注模式   ·   双击这里还原窗格     ⇧⌘↩"
            host.autoresizingMask = [.width, .height]
            host.wantsLayer = true
            host.layer?.backgroundColor = Theme.canvas.cgColor
            container.addSubview(host)
            zoomHost = host
            zoomed = true
            pane.terminal.removeFromSuperview()
            host.addSubview(pane.terminal)
            pane.terminal.frame = host.bounds
            host.needsLayout = true
        }
        if restoreInput, app?.activeTab === self { app?.window.makeFirstResponder(pane.terminal) }
        app?.tabFocusChanged(self)
    }

    func snapshot() -> SavedTab? {
        func read(_ view: NSView) -> SavedPane? {
            if let split = view as? ThemedSplitView {
                guard split.subviews.count == 2, let first = read(split.subviews[0]), let second = read(split.subviews[1]) else { return nil }
                let area = split.subviews[0].frame
                let length = split.isVertical ? split.bounds.width : split.bounds.height
                let ratio = (split.isVertical ? area.width : area.height) / max(1, length)
                return .split(split.isVertical, max(0.05, min(0.95, ratio)), first, second)
            }
            guard let pane = (view as? PaneContainer)?.pane else { return nil }
            return .shell(pane.terminal.shellDirectory ?? pane.currentDirectory ?? NSHomeDirectory(), pane === focusedPane,
                          nickname: pane.nickname, number: pane.paneNumber)
        }
        guard let top = container.subviews.first, let tree = read(top) else { return nil }
        return SavedTab(title: customTitle, group: group, marker: marker, pinned: pinned, tree: tree, collapsed: row.collapsed)
    }

    func restore(_ saved: SavedTab) {
        customTitle = saved.title
        marker = saved.marker
        group = saved.group
        pinned = saved.pinned
        var active: SplitPane?
        var dividers: [(NSSplitView, CGFloat)] = []
        func rebuild(_ node: SavedPane, at pane: SplitPane) {
            switch node {
            case .shell(_, let current, let nickname, let number):
                if let number, (1...Int.max / 2).contains(number) { pane.paneNumber = number }
                if let nickname { pane.rename(nickname) }
                if current { active = pane }
            case .split(let vertical, let ratio, let a, let b):
                focus(pane: pane)
                split(vertical, directory: b.firstDirectory)
                guard let other = focusedPane, let parent = pane.container.superview as? NSSplitView else { return }
                dividers.append((parent, ratio))
                rebuild(a, at: pane)
                rebuild(b, at: other)
            }
        }
        rebuild(saved.tree, at: focusedPane)
        for (split, ratio) in dividers {
            let length = split.isVertical ? split.bounds.width : split.bounds.height
            split.setPosition(length * ratio, ofDividerAt: 0)
            split.layoutSubtreeIfNeeded()
        }
        if let active { focus(pane: active) }
        row.collapsed = saved.collapsed ?? false
        refreshRow()
    }

    func paneTerminated(_ pane: SplitPane) {
        guard panes.contains(pane) else { return }
        if panes.count > 1 {
            closePane(pane)
        } else {
            app?.close(tab: self)
        }
    }
}
