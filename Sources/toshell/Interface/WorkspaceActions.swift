import Cocoa
import SwiftTerm
import TerminalCore

extension App {
    @objc func renameTerminal(_ sender: Any?) {
        guard let pane = activeTab?.focusedPane else { return }
        editTerminalName(pane)
    }

    func editTerminalName(_ pane: SplitPane) {
        guard let tab = pane.tab, tabs.contains(tab), tab.panes.contains(pane) else { return }
        let alert = NSAlert()
        alert.messageText = "重命名终端"
        alert.informativeText = "仅修改这个终端的名称，不会改变会话名称。留空可恢复编号。"
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 265, height: 24))
        field.stringValue = pane.nickname ?? ""
        field.placeholderString = "例如：前端服务、构建日志"
        field.setAccessibilityLabel("终端名称")
        alert.accessoryView = field
        alert.addButton(withTitle: "保存")
        alert.addButton(withTitle: "取消")
        alert.window.initialFirstResponder = field
        alert.beginSheetModal(for: window) { [weak self, weak pane] answer in
            guard let self, let pane, let tab = pane.tab, self.tabs.contains(tab), tab.panes.contains(pane) else { return }
            if answer == .alertFirstButtonReturn { pane.rename(field.stringValue) }
            self.window.makeFirstResponder(self.activeTab?.focusedPane.terminal)
        }
    }

    @objc func reopenTab(_ sender: Any?) {
        guard let item = history.take() else { return }
        let tab = makeNewTab(startingDirectory: item.directory)
        tab.group = item.group
        tab.marker = item.marker
        if let name = item.nickname { tab.focusedPane.rename(name) }
        tab.rename(to: item.title)
        if item.pinned { togglePinState(of: tab) }
    }

    @objc func renameActive(_ sender: Any?) {
        showSidebar()
        clearFilter()
        window.layoutIfNeeded()
        if let row = activeTab?.row { row.scrollToVisible(row.bounds); row.beginRenaming() }
    }

    @objc func openFolder(_ sender: Any?) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = "新建终端"
        panel.message = "选择新标签的工作目录"
        panel.beginSheetModal(for: window) { [weak self] result in
            if result == .OK, let url = panel.url { self?.makeNewTab(startingDirectory: url.path) }
        }
    }

    @objc func showDirectory(_ sender: Any?) {
        activeTab?.focusedPane.refreshDirectory()
        guard let path = activeTab?.currentDirectory else { return }
        NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: path)
    }

    @objc func copyPath(_ sender: Any?) {
        activeTab?.focusedPane.refreshDirectory()
        guard let path = activeTab?.currentDirectory else { return }
        NSPasteboard.general.clearContents()
        let success = NSPasteboard.general.setString(path, forType: .string)
        root.toast(success ? "已复制当前路径" : "复制失败，请重试")
    }

    @objc func findOutput(_ sender: Any?) {
        guard selectFilteredTarget(), let terminal = activeTab?.focusedPane.terminal else { return }
        let tag = (sender as? NSMenuItem)?.tag
        let direction = tag == NSTextFinder.Action.nextMatch.rawValue ? 1 : tag == NSTextFinder.Action.previousMatch.rawValue ? -1 : 0
        root.showFinder(for: terminal, direction: direction)
    }

    @objc func zoomPane(_ sender: Any?) { activeTab?.toggleZoom() }

    @objc func balancePanes(_ sender: Any?) { activeTab?.equalizeAll() }

    @objc func showManual(_ sender: Any?) {
        guard let url = Bundle.main.url(forResource: "使用说明", withExtension: "md") else {
            root.toast("未找到随应用提供的使用说明")
            return
        }
        NSWorkspace.shared.open(url)
    }

    @objc func showGuide(_ sender: Any?) {
        let alert = NSAlert()
        alert.messageText = "toshell  ·  常用操作"
        alert.informativeText = """
        \(App.commandLabel)   搜索命令与会话　　⇧⌘回车   放大或还原窗格
        ⌘T   新建标签　　⌘O   选择文件夹新建
        ⌘B   当前命令块　　⌘R / Ctrl+R   历史与收藏
        ⇧⌘B   内嵌命令块　　⇧⌘S   保存项目布局
        本地 zsh 补全：↑ ↓ 选择，→ 填入，Esc 收起
        ⌘F   查找输出　　⇧⌘F   按名称或路径筛选标签
        ⌘D   向右分屏　　⇧⌘D   向下分屏
        ⌥⌘方向键   切换窗格　　⌘1–9   切换标签
        ⌘W   关闭当前窗格　　⇧⌘T   重开最近关闭的标签
        ⌘,   外观与会话设置　　⌘+ / ⌘−   调整字号

        「项目」可追加打开保存的布局。「服务器」可管理 SSH 与 SFTP 连接。「终端」可暂停应用记录；这不会关闭 Shell 自带历史。开启工作区恢复后，会定期保存本地布局快照。

        筛选、查找或命令面板打开时，⌘W 先退出该操作。重开恢复目录、名称、分组、标色与置顶，不会恢复进程或重跑命令。
        """
        alert.addButton(withTitle: "知道了")
        alert.beginSheetModal(for: window)
    }
}
