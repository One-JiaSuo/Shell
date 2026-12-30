import Cocoa

struct ProjectLibrary {
    struct Project: Codable {
        let name: String
        let workspace: Workspace
    }
    let defaults: UserDefaults
    private let key = "projects.v1"
    var projects: [Project] {
        guard let data = defaults.data(forKey: key), let items = try? JSONDecoder().decode([Project].self, from: data) else { return [] }
        return items.filter { $0.workspace.valid }
    }
    @discardableResult
    func store(_ name: String, _ workspace: Workspace?) -> Bool {
        var items = projects.filter { $0.name != name }
        if let workspace {
            guard workspace.valid, items.count < 32, !name.isEmpty, name.count <= 48 else { return false }
            items.insert(Project(name: name, workspace: workspace), at: 0)
        }
        guard let data = try? JSONEncoder().encode(items), data.count <= 2_000_000 else { return false }
        defaults.set(data, forKey: key)
        return true
    }
}

extension App {
    @objc func saveProject(_ sender: Any?) {
        guard let state = snapshotWorkspace() else { root.toast("请保留 1 至 64 个本地窗格，远程连接不保存"); return }
        let alert = NSAlert()
        alert.messageText = "保存当前布局为项目"
        alert.informativeText = "保存 \(state.tabs.count) 个本地会话、\(state.paneCount) 个窗格的目录、布局和名称。不保存远程连接、命令或输出。"
        let name = NSTextField(frame: NSRect(x: 0, y: 0, width: 290, height: 24))
        name.stringValue = activeTab?.customTitle ?? ""
        name.placeholderString = "项目名称，例如：商城开发"
        alert.accessoryView = name
        alert.window.initialFirstResponder = name
        alert.addButton(withTitle: "保存")
        alert.addButton(withTitle: "取消")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        let value = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.count <= 48 else { root.toast("请输入 1 至 48 个字符的项目名"); return }
        if projects.projects.contains(where: { $0.name == value }) {
            let confirm = NSAlert()
            confirm.messageText = "替换「\(value)」原来的布局？"
            confirm.addButton(withTitle: "取消")
            confirm.addButton(withTitle: "替换")
            guard confirm.runModal() == .alertSecondButtonReturn else { return }
        }
        guard projects.store(value, state) else { root.toast("项目存储已满，请先移除不用的布局"); return }
        root.toast("已保存项目「\(value)」")
        buildMenu()
    }

    @objc func openProject(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String,
              let project = projects.projects.first(where: { $0.name == name }) else { return }
        let state = project.workspace
        guard canAppend(state) else {
            root.toast("当前 \(localPaneCount) 个本地窗格，追加 \(state.paneCount) 个将超过 64 个，未打开项目")
            return
        }
        let small = state.paneCount <= 12
        let alert = NSAlert()
        if small {
            alert.showsSuppressionButton = true
            alert.suppressionButton?.title = "记住选择，以后直接追加小型本地项目（最多 12 个窗格）"
        }
        alert.messageText = "追加打开「\(name)」？"
        alert.informativeText = "新增 \(state.tabs.count) 个会话、\(state.paneCount) 个窗格，保留当前所有终端。每个新窗格都启动新的 Shell，不会重跑命令。"
        alert.addButton(withTitle: "打开项目")
        alert.addButton(withTitle: "取消")
        let defaults = UserDefaults.standard
        if !(small && defaults.bool(forKey: "skipLocalOpen")) {
            guard alert.runModal() == .alertFirstButtonReturn else { return }
            if small && alert.suppressionButton?.state == .on { defaults.set(true, forKey: "skipLocalOpen") }
        }
        root.toast(appendWorkspace(state) ? "已打开「\(name)」" : "无法完整追加项目，原会话已保留")
    }

    @objc func removeProject(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String else { return }
        let alert = NSAlert()
        alert.messageText = "移除「\(name)」的已保存布局？"
        alert.informativeText = "不删除目录或文件，也不关闭正在运行的终端。"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "移除").hasDestructiveAction = true
        if alert.runModal() == .alertSecondButtonReturn, projects.store(name, nil) { buildMenu() }
    }
}
