import Cocoa
import CoreText
import TerminalCore

// MARK: - App

@main
@MainActor
final class App: NSObject, NSApplicationDelegate, NSSearchFieldDelegate, NSWindowDelegate {
    var window: NSWindow!
    private(set) var root: RootView!
    var tabs: [TerminalTab] = []
    private weak var hostedTabView: NSView?
    private(set) var activeTab: TerminalTab?
    var history = ClosedTabs()
    let journal = CommandJournal()
    let projects = ProjectLibrary(defaults: .standard)
    private(set) var recordingPaused = false
    // 每实例独立的空目录是 zsh 可见的开关，不在文件中写入任何命令或用户输入。
    let pausePath = FileManager.default.temporaryDirectory.appendingPathComponent("toshell-pause-" + UUID().uuidString).path
    private var directoryTimer: Timer?
    var recovery = LayoutRecovery()
    var recoveryWarning = false
    private var recoveryTimer: Timer?
    private var appearanceObserver: NSKeyValueObservation?
    private var inheritDirectory = true
    private var shuttingDown = false
    private var fontSize: CGFloat = 13
    private var currentThemeID = "warp"
    private var windowOpacity: CGFloat = 1
    private(set) var settingsPopover: NSPopover?
    var palette: CommandPanel?
    var shelf: CommandShelf?
    lazy var suggestions = Suggestions()
    private var keyMonitor: Any?

    static func main() {
        let app = NSApplication.shared
        let delegate = App()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        app.run()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        registerHackFonts()
        let defaults = UserDefaults.standard
        defaults.register(defaults: ["theme": "warp", "opacity": 1.0, "fontSize": 13,
                                    "autoCollapse": true, "sidebarWidth": 222.0, "panePadding": 9, "lineSpacing": 1.0,
                                    "inheritDirectory": true, "sidebarVisible": true, "taskNotifications": true,
                                    "showPaneTitles": true, "optionAsMeta": true, "doubleClickLinks": true,
                                    "commandIntegration": true, "autoSuggest": true, "inlineBlocks": true,
                                    "scrollbackLines": SplitPane.historySizes[0]])
        currentThemeID = defaults.string(forKey: "theme") ?? "system"
        fontSize = CGFloat(SessionPolicy.font(defaults.integer(forKey: "fontSize")))
        windowOpacity = SessionPolicy.opacity(defaults.double(forKey: "opacity"))
        inheritDirectory = defaults.bool(forKey: "inheritDirectory")
        resolveAppearance()
        buildMenu()
        buildWindow()
        journal.refreshInline = { [weak self] in
            guard let self else { return }
            self.root.inlineBlocks.sync(self)
        }
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown, .rightMouseDown, .scrollWheel]) { [weak self] event in
            guard let self else { return event }
            if self.suggestions.handle(event, in: self) { return nil }
            guard event.type == .keyDown, let terminal = self.activeTab?.focusedPane.terminal,
                  event.window === self.window, self.window.firstResponder === terminal, !terminal.hasMarkedText(),
                  self.window.attachedSheet == nil, terminal.editLine != nil else { return event }
            if !self.recordingPaused, event.modifierFlags.intersection([.control, .shift, .command, .option]) == .control,
               event.charactersIgnoringModifiers?.lowercased() == "r", !terminal.hasForegroundJob {
                self.openShelf(.history)
                return nil
            }
            return event
        }
        if !restoreWorkspace() { makeNewTab(startingDirectory: nil) }
        window.alphaValue = windowOpacity
        window.makeKeyAndOrderFront(nil)
        if !defaults.bool(forKey: "seenIntro03"), ProcessInfo.processInfo.environment["TOSHELL_NO_ACTIVATE"] != "1" {
            defaults.set(true, forKey: "seenIntro03")
            root.toast("按 ⌘P 查找操作，⌘/ 查看常用快捷键")
        }
        appearanceObserver = NSApp.observe(\.effectiveAppearance) { [weak self] _, _ in
            DispatchQueue.main.async { [weak self] in
                guard let self, self.currentThemeID == "system" else { return }
                self.applyTheme("system")
            }
        }
        directoryTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.window.isVisible, !self.window.isMiniaturized else { return }
                self.activeTab?.panes.forEach { $0.refreshDirectory() }
                for tab in self.tabs {
                    var changed = false
                    for pane in tab.panes {
                        let running = pane.terminal.hasForegroundJob
                        if pane.busy != running { pane.busy = running; changed = true }
                    }
                    if changed {
                        let busy = tab.panes.contains { $0.busy }
                        if tab.busy && !busy && tab === self.activeTab && UserDefaults.standard.bool(forKey: "taskNotifications") {
                            self.root.toast("前台任务已结束")
                        }
                        tab.busy = busy
                        tab.refreshRow()
                        self.tabFocusChanged(tab)
                    }
                }
            }
        }
        directoryTimer?.tolerance = 0.35
        recoveryTimer = Timer.scheduledTimer(withTimeInterval: 8, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.checkpoint() }
        }
        checkpoint()
        if ProcessInfo.processInfo.environment["TOSHELL_NO_ACTIVATE"] != "1" {
            NSApp.activate(ignoringOtherApps: true)
        }
        if CommandLine.arguments.contains("--show-settings") {
            DispatchQueue.main.async { [weak self] in
                guard let self, self.settingsPopover?.isShown != true else { return }
                self.showSettingsAction(nil)
            }
        }
#if DEBUG
        runAppDemos()
#endif
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    private func registerHackFonts() {
        var dirs: [URL] = []
        if let res = Bundle.main.resourceURL { dirs.append(res.appendingPathComponent("Fonts")) }
        dirs.append(Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/Fonts"))
        for dir in dirs {
            for name in ["Hack-Regular", "Hack-Bold", "Hack-Italic", "Hack-BoldItalic"] {
                let url = dir.appendingPathComponent("\(name).ttf")
                guard FileManager.default.fileExists(atPath: url.path) else { continue }
                var error: Unmanaged<CFError>?
                CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error)
            }
        }
    }

    private func buildWindow() {
        let rect = NSRect(x: 0, y: 0, width: 1120, height: 740)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "toshell"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = false
        window.backgroundColor = Theme.canvas
        window.minSize = NSSize(width: 720, height: 400)
        window.center()
        window.isReleasedWhenClosed = false
        window.delegate = self
#if DEBUG
        if ProcessInfo.processInfo.environment["TOSHELL_NO_ACTIVATE"] != "1" {
            window.setFrameAutosaveName("toshell.main")
        }
#else
        window.setFrameAutosaveName("toshell.main")
#endif
        root = RootView(frame: rect, owner: self)
        window.contentView = root
        root.setSidebarVisible(UserDefaults.standard.bool(forKey: "sidebarVisible"))
    }

    // MARK: - Tabs

    @objc func newTabAction(_ sender: Any?) {
        activeTab?.focusedPane.refreshDirectory()
        makeNewTab(startingDirectory: inheritDirectory ? activeTab?.currentDirectory : nil)
    }

    func windowDidResignKey(_ notification: Notification) { suggestions.dismiss() }
    func windowWillStartLiveResize(_ notification: Notification) { suggestions.dismiss() }

    func windowDidEndLiveResize(_ notification: Notification) {
        if window.frame.width >= 880 { root.resetSidebarOverride() }
    }

    @objc func toggleSidebarAction(_ sender: Any?) {
        let visible = !root.sidebarShown
        UserDefaults.standard.set(visible, forKey: "sidebarVisible")
        if !visible { clearFilter() }
        root.setSidebarVisible(visible, force: true)
        window.makeFirstResponder(activeTab?.focusedPane.terminal)
    }

    // MARK: - Settings

    @objc func pauseRecording(_ sender: Any?) {
        let next = !recordingPaused
        let result = next ? mkdir(pausePath, 0o700) : rmdir(pausePath)
        if result != 0 && !(next ? errno == EEXIST : errno == ENOENT) {
            root.toast("无法切换记录状态，当前设置未变")
            return
        }
        recordingPaused = next
        for tab in tabs { for pane in tab.panes { pane.terminal.setRecordingPaused(next) } }
        suggestions.dismiss()
        shelf?.dismiss()
        if recordingPaused { journal.discardPending() }
        if let activeTab { refreshChrome(for: activeTab) }
        root.toast(recordingPaused ? "已暂停应用命令记录和补全，Shell 自身历史不变" : "已恢复应用命令记录和补全")
    }

    @objc func toggleInline(_ sender: Any?) {
        let d = UserDefaults.standard
        let enabled = !d.bool(forKey: "inlineBlocks")
        d.set(enabled, forKey: "inlineBlocks")
        root.inlineBlocks.sync(self)
        if enabled && root.inlineBlocks.isHidden { root.toast("下条命令完成后将显示内嵌命令块") }
    }

    func applyImportedSettings() {
        let d = UserDefaults.standard
        inheritDirectory = d.bool(forKey: "inheritDirectory")
        applyTheme(d.string(forKey: "theme") ?? "warp")
        applyOpacity(d.double(forKey: "opacity"))
        setFontSize(CGFloat(d.integer(forKey: "fontSize")))
        root.reloadSidebarWidth()
        root.resetSidebarOverride()
        tabs.forEach { tab in
            tab.panes.forEach { $0.configureTerminal() }
            tab.refreshPaneAppearance()
        }
        suggestions.dismiss()
        buildMenu()
        root.updateCommandKey()
        if let activeTab { tabFocusChanged(activeTab) }
    }

    private func resolveAppearance() {
        if currentThemeID == "system" {
            if NSApp.appearance != nil { NSApp.appearance = nil }
            Theme.current = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? .warp : .light
        } else {
            Theme.current = Palette.named(currentThemeID)
            NSApp.appearance = NSAppearance(named: Theme.current.isLight ? .aqua : .darkAqua)
        }
    }

    func applyTheme(_ id: String) {
        currentThemeID = id
        resolveAppearance()
        window.backgroundColor = Theme.canvas
        root.applyTheme()
        tabs.forEach { $0.applyTheme() }
        UserDefaults.standard.set(id, forKey: "theme")
    }

    func applyOpacity(_ value: CGFloat) {
        windowOpacity = SessionPolicy.opacity(value)
        window.alphaValue = windowOpacity
        UserDefaults.standard.set(Double(windowOpacity), forKey: "opacity")
    }

    @objc func showSettingsAction(_ sender: Any?) {
        if let pop = settingsPopover, pop.isShown {
            pop.performClose(nil)
            return
        }
        let vc = SettingsViewController()
        _ = vc.view
        vc.configure(theme: currentThemeID, opacity: windowOpacity, font: fontSize, inheritDirectory: inheritDirectory)
        vc.onFont = { [weak self] size in self?.setFontSize(size) }
        vc.onInherit = { [weak self] value in
            self?.inheritDirectory = value
            UserDefaults.standard.set(value, forKey: "inheritDirectory")
        }
        vc.onTheme = { [weak self] id in self?.applyTheme(id) }
        vc.onPreference = { [weak self] key in
            guard let self else { return }
            switch key {
            case "compactTabs": self.tabs.forEach { $0.refreshRow() }
            case "autoCollapse": self.root.resetSidebarOverride()
            case "sidebarWidth": self.root.reloadSidebarWidth()
            case "fullPaths", "showPaneTitles", "inactiveDim":
                self.tabs.forEach { $0.refreshPaneAppearance() }
                if let tab = self.activeTab { self.tabFocusChanged(tab) }
            case "restoreLayout":
                if UserDefaults.standard.bool(forKey: key) { self.checkpoint() } else { self.forgetWorkspace() }
            case "commandKey": self.buildMenu(); self.root.updateCommandKey()
            case "rememberCommands": self.journal.saveHistory()
            case "inlineBlocks": self.root.inlineBlocks.sync(self)
            case "commandIntegration", "autoSuggest": self.suggestions.dismiss()
            case "fontName": self.tabs.forEach { $0.applyFont() }
            case "cursorIndex", "lineSpacing", "panePadding", "copyOnSelect", "optionAsMeta":
                self.tabs.flatMap(\.panes).forEach { $0.configureTerminal() }
            default: break
            }
        }
        vc.onOpacity = { [weak self] value in self?.applyOpacity(value) }
        let pop = NSPopover()
        pop.behavior = .transient
        pop.contentViewController = vc
        let anchor = (sender as? NSButton) ?? root.settingsButton
        pop.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .minY)
        settingsPopover = pop
    }

    @discardableResult
    func makeNewTab(startingDirectory: String?, remote: (String, [String])? = nil) -> TerminalTab {
        let tab = TerminalTab(app: self, fontSize: fontSize, startingDirectory: startingDirectory)
        tab.focusedPane.remote = remote
        tabs.append(tab)
        root.tabStack.addArrangedSubview(tab.row)
        tab.row.widthAnchor.constraint(equalTo: root.tabStack.widthAnchor).isActive = true
        window.layoutIfNeeded()
        activate(tab: tab)
        return tab
    }

    func activate(tab: TerminalTab, preservingFilter: Bool = false) {
        guard tabs.contains(tab) else { return }
        root.finder.dismiss(restore: false)
        if !preservingFilter { clearFilter() }
        activeTab = tab
        tab.focusedPane.refreshDirectory()
        tabs.forEach { $0.row.isActive = ($0 === tab) }
        hostedTabView?.removeFromSuperview()
        let host = root.contentHost
        tab.container.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(tab.container)
        NSLayoutConstraint.activate([
            tab.container.topAnchor.constraint(equalTo: host.topAnchor, constant: 2),
            tab.container.leadingAnchor.constraint(equalTo: host.leadingAnchor, constant: 3),
            tab.container.trailingAnchor.constraint(equalTo: host.trailingAnchor, constant: -3),
            tab.container.bottomAnchor.constraint(equalTo: host.bottomAnchor, constant: -2),
        ])
        hostedTabView = tab.container
        window.layoutIfNeeded()
        tab.row.reveal(tab.focusedPane)
        refreshChrome(for: tab)
        if !preservingFilter { window.makeFirstResponder(tab.focusedPane.terminal) }
        tab.startIfNeeded()
    }

    func tabFocusChanged(_ tab: TerminalTab) {
        updateFilter()
        guard tab === activeTab else { return }
        refreshChrome(for: tab)
    }

    func selectTerminal(_ pane: SplitPane) {
        guard let tab = pane.tab, tabs.contains(tab), tab.panes.contains(pane) else { return }
        tab.row.collapsed = false
        if activeTab !== tab { activate(tab: tab) } else { clearFilter() }
        tab.focus(pane: pane)
    }

    private func refreshChrome(for tab: TerminalTab) {
        if !root.speechField.isHidden && root.speechTarget !== tab.focusedPane.terminal { root.setSpeechTarget(nil) }
        root.isRecordingPaused = recordingPaused
        root.inlineBlocks.sync(self)
        if suggestions.terminal !== tab.focusedPane.terminal { suggestions.dismiss() }
        if shelf?.terminal !== tab.focusedPane.terminal { shelf?.dismiss() }
        if root.finder.terminal !== tab.focusedPane.terminal { root.finder.dismiss(restore: false) }
        root.update(path: tab.currentDirectory, paneCount: tab.panes.count, font: Int(fontSize), title: tab.displayTitle, zoomed: tab.zoomed, busy: tab.busy)
        if let title = tab.displayTitle, !title.isEmpty {
            window.title = title
        } else {
            window.title = "toshell"
        }
    }

    @objc func closeTabAction(_ sender: Any?) {
        if !root.speechField.isHidden { toggleSpeech(nil); return }
        if shelf?.isVisible == true { shelf?.dismiss(); return }
        if palette?.isVisible == true { palette?.dismiss(); return }
        if root.filter.currentEditor() != nil || !root.filter.stringValue.isEmpty {
            clearFilter()
            window.makeFirstResponder(activeTab?.focusedPane.terminal)
            return
        }
        if !root.finder.isHidden { root.finder.dismiss(); return }
        if window.firstResponder is NSTextView {
            root.toast("请先完成编辑，再关闭终端")
            return
        }
        guard let pane = activeTab?.focusedPane else { return }
        if let source = (sender as? NSMenuItem)?.representedObject as? LinkTerminalView,
           source !== pane.terminal { return }
        requestClosePane(pane)
    }

    func requestClosePane(_ pane: SplitPane) {
        guard let tab = pane.tab, tabs.contains(tab), tab.panes.contains(pane) else { return }
        if tab.panes.count == 1 { requestCloseTab(tab); return }
        guard confirmClose([pane]), tabs.contains(tab), tab.panes.contains(pane) else { return }
        let filtered = !root.filter.stringValue.isEmpty && !tab.row.isHidden
        let closingFocused = pane === tab.focusedPane
        tab.closePane(pane)
        let focusHidden = tab.row.childrenRows.contains { $0.pane === tab.focusedPane && $0.isHidden }
        if filtered && (tab.row.isHidden || (closingFocused && focusHidden)) {
            tab.row.collapsed = false
            clearFilter()
            tab.row.reveal(tab.focusedPane)
            if tab === activeTab && closingFocused { window.makeFirstResponder(tab.focusedPane.terminal) }
        }
    }

    func selectFilteredTarget(within group: TerminalTab? = nil) -> Bool {
        if let group, !tabs.contains(group) { return false }
        let query = root.filter.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if !query.isEmpty {
            let candidates = (group.map { [$0] } ?? tabs).flatMap { matchingPanes(in: $0, query: query) }
            guard candidates.count == 1, let pane = candidates.first else {
                root.toast(candidates.isEmpty ? "没有匹配的终端，请先清除筛选" : "请先选择一个终端")
                return false
            }
            selectTerminal(pane)
            return pane.tab === activeTab && pane === activeTab?.focusedPane && window.firstResponder === pane.terminal
        } else if let group, group !== activeTab {
            activate(tab: group)
        }
        return true
    }

    func splitTerminal(_ vertical: Bool, within group: TerminalTab? = nil) {
        guard selectFilteredTarget(within: group) else { return }
        activeTab?.split(vertical)
    }

    @objc func splitRightAction(_ sender: Any?) { splitTerminal(true) }
    @objc func splitDownAction(_ sender: Any?) { splitTerminal(false) }
    @objc func focusSplitLeftAction(_ sender: Any?) { activeTab?.focusAdjacent(.left) }
    @objc func focusSplitRightAction(_ sender: Any?) { activeTab?.focusAdjacent(.right) }
    @objc func focusSplitUpAction(_ sender: Any?) { activeTab?.focusAdjacent(.up) }
    @objc func focusSplitDownAction(_ sender: Any?) { activeTab?.focusAdjacent(.down) }

    func close(tab: TerminalTab) {
        guard let index = tabs.firstIndex(of: tab) else { return }
        let wasActive = tab === activeTab
        tabs.remove(at: index)
        root.tabStack.removeArrangedSubview(tab.row)
        tab.row.removeFromSuperview()
        if hostedTabView === tab.container { hostedTabView = nil }
        tab.container.removeFromSuperview()
        tab.terminateAll()
        updateFilter()
        if tabs.isEmpty {
            activeTab = nil
            window.close()
            return
        }
        if wasActive { activate(tab: tabs[min(index, tabs.count - 1)], preservingFilter: root.filter.currentEditor() != nil) }
    }

    func requestCloseTab(_ tab: TerminalTab) {
        // 单卡片不显示分屏列表，但仍要保护分屏后留下的最后一个终端。
        let lastInGroup = tab.panes.count == 1 && tab.panes.first?.paneNumber != nil
        guard tabs.contains(tab), confirmClose(tab.panes, lastInGroup: lastInGroup), tabs.contains(tab) else { return }
        tab.focusedPane.refreshDirectory()
        if !tab.panes.contains(where: { $0.remote != nil }) {
            history.record(directory: tab.currentDirectory, title: tab.customTitle, nickname: tab.focusedPane.nickname,
                           group: tab.group, marker: tab.marker, pinned: tab.pinned)
        }
        close(tab: tab)
    }

    private func confirmClose(_ panes: [SplitPane], lastInGroup: Bool = false) -> Bool {
        let busy = panes.filter { $0.terminal.hasForegroundJob }.count
        let drafts = panes.filter { $0.terminal.hasDraft || $0.terminal.hasMarkedText() || !$0.terminal.speechDraft.isEmpty }.count
        guard drafts > 0 || lastInGroup || (!panes.isEmpty && UserDefaults.standard.bool(forKey: "confirmEveryClose")) ||
                SessionPolicy.needsCloseReview(total: panes.count, busy: busy) else { return true }
        let defaults = UserDefaults.standard
        let idle = panes.count == 1 && drafts == 0 && busy == 0 && panes[0].remote == nil && panes[0].terminal.editLine == ""
        if idle && defaults.bool(forKey: "skipIdleClose") && !defaults.bool(forKey: "confirmEveryClose") { return true }
        let alert = NSAlert()
        if idle {
            alert.showsSuppressionButton = true
            alert.suppressionButton?.title = "记住选择，以后单个空闲终端直接关闭"
        }
        alert.messageText = panes.count == 1 ? "确认关闭「\(panes[0].name)」？" : "确认关闭全部 \(panes.count) 个终端？"
        if lastInGroup { alert.messageText = "确认关闭最后一个终端「\(panes[0].name)」并结束此会话？" }
        alert.informativeText = (drafts > 0 ? "有 \(drafts) 个窗格存在尚未发送的输入，关闭后无法恢复。\n" : "") +
            (busy > 0 ? "有 \(busy) 个窗格可能正在运行前台任务。" : "") + "关闭会结束会话，未保存的工作可能丢失。"
        alert.addButton(withTitle: "取消").keyEquivalent = "\r"
        alert.addButton(withTitle: "关闭").hasDestructiveAction = true
        guard alert.runModal() == .alertSecondButtonReturn else { return false }
        if idle && alert.suppressionButton?.state == .on {
            defaults.set(true, forKey: "skipIdleClose")
            defaults.set(false, forKey: "confirmEveryClose")
        }
        return true
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        shuttingDown = confirmClose(tabs.flatMap(\.panes))
        return shuttingDown
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        (shuttingDown || confirmClose(tabs.flatMap(\.panes))) ? .terminateNow : .terminateCancel
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let keyMonitor { NSEvent.removeMonitor(keyMonitor) }
        directoryTimer?.invalidate()
        recoveryTimer?.invalidate()
        saveWorkspace()
        tabs.forEach { $0.terminateAll() }
        if recordingPaused { _ = rmdir(pausePath) }
    }

    @objc func nextTabAction(_ sender: Any?) {
        guard tabs.count > 1, let activeTab, let idx = tabs.firstIndex(of: activeTab) else { return }
        activate(tab: tabs[(idx + 1) % tabs.count])
    }

    @objc func previousTabAction(_ sender: Any?) {
        guard tabs.count > 1, let activeTab, let idx = tabs.firstIndex(of: activeTab) else { return }
        activate(tab: tabs[(idx - 1 + tabs.count) % tabs.count])
    }

    @objc func selectTabAction(_ sender: NSMenuItem) {
        let idx = sender.tag
        guard tabs.indices.contains(idx) else { return }
        activate(tab: tabs[idx])
    }

    // MARK: - Search

    func controlTextDidChange(_ obj: Notification) {
        showSidebar()
        updateFilter()
    }

    private func matchingPanes(in tab: TerminalTab, query: String) -> [SplitPane] {
        let label = (tab.customTitle ?? "") + " " + (tab.group ?? "")
        return tab.panes.compactMap { pane in
            let title = "\(label) \(pane.nickname ?? "") \(pane.lastTitle) \(pane.defaultName)"
            let path = (pane.currentDirectory ?? "") + " " + displayPath(pane.currentDirectory)
            return SessionPolicy.matches(query, title: title, path: path) ? pane : nil
        }
    }

    func updateFilter() {
        let query = root.filter.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        var count = 0
        var terminals = 0
        for tab in tabs {
            let matches = query.isEmpty ? tab.panes : matchingPanes(in: tab, query: query)
            terminals += matches.count
            tab.row.showMatches(query.isEmpty ? nil : Set(matches.map(ObjectIdentifier.init)))
            let match = !matches.isEmpty
            if tab.row.isHidden == match { tab.row.isHidden = !match }
            if match { count += 1 }
        }
        root.updateSessionCount(count, total: tabs.count, terminals: terminals)
    }

    func clearFilter() {
        root.filter.stringValue = ""
        updateFilter()
    }

    func showSidebar() {
        if !root.sidebarShown {
            UserDefaults.standard.set(true, forKey: "sidebarVisible")
            root.setSidebarVisible(true, force: true)
            window.layoutIfNeeded()
        }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
        guard control === root.filter, !textView.hasMarkedText() else { return false }
        if command == #selector(NSResponder.cancelOperation(_:)) {
            clearFilter()
            window.makeFirstResponder(activeTab?.focusedPane.terminal)
            return true
        }
        if command == #selector(NSResponder.insertNewline(_:)) {
            if let match = tabs.first(where: { !$0.row.isHidden }) {
                let query = root.filter.stringValue
                if !query.isEmpty, let pane = matchingPanes(in: match, query: query).first { selectTerminal(pane) }
                else { activate(tab: match) }
            }
            else { NSSound.beep() }
            return true
        }
        return false
    }

    @objc func focusSearchAction(_ sender: Any?) {
        root.finder.dismiss(restore: false)
        showSidebar()
        window.makeFirstResponder(root.filter)
        root.filter.selectText(nil)
    }

    // MARK: - Terminal actions

    @objc func clearScreenAction(_ sender: Any?) {
        guard let terminal = activeTab?.focusedPane.terminal else { return }
        guard window.firstResponder === terminal, root.filter.stringValue.isEmpty, palette?.isVisible != true else {
            root.toast("请先选中要清屏的终端")
            return
        }
        terminal.clearScrollback()
        terminal.send([0x0C])
    }

    @objc func increaseFontAction(_ sender: Any?) { setFontSize(fontSize + 1) }
    @objc func decreaseFontAction(_ sender: Any?) { setFontSize(fontSize - 1) }
    @objc func resetFontAction(_ sender: Any?) { setFontSize(13) }

    private func setFontSize(_ size: CGFloat) {
        fontSize = CGFloat(SessionPolicy.font(Int(size)))
        UserDefaults.standard.set(Int(fontSize), forKey: "fontSize")
        tabs.forEach { $0.fontSize = fontSize; $0.applyFont() }
        if let activeTab { refreshChrome(for: activeTab) }
    }

    // MARK: - Menu
}
