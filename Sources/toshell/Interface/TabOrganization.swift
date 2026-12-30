import Cocoa

extension App {
    func addOrganizationMenu(for tab: TerminalTab, to menu: NSMenu) {
        func add(_ menu: NSMenu, _ text: String, _ selector: Selector) -> NSMenuItem {
            let item = menu.addItem(withTitle: text, action: selector, keyEquivalent: "")
            item.target = self
            item.representedObject = tab
            return item
        }
        _ = add(menu, tab.pinned ? "取消置顶" : "置顶标签", #selector(togglePin(_:)))
        _ = add(menu, "设置分组…", #selector(editGroup(_:)))
        let colors = NSMenu()
        for (i, label) in ["默认", "橙色", "绿色", "紫色", "粉色"].enumerated() {
            let item = add(colors, label, #selector(markTab(_:)))
            item.tag = i
            item.state = tab.marker == i ? .on : .off
        }
        menu.addItem(withTitle: "颜色标记", action: nil, keyEquivalent: "").submenu = colors
    }

    @objc func markTab(_ sender: NSMenuItem) {
        guard let tab = sender.representedObject as? TerminalTab else { return }
        tab.marker = sender.tag
        tab.refreshRow()
    }

    @objc func togglePin(_ sender: NSMenuItem) {
        guard let tab = sender.representedObject as? TerminalTab, tabs.contains(tab) else { return }
        togglePinState(of: tab)
    }

    func togglePinState(of tab: TerminalTab) {
        guard tabs.contains(tab) else { return }
        tab.pinned.toggle()
        tabs.removeAll { $0 === tab }
        tabs.insert(tab, at: tabs.prefix(while: { $0.pinned }).count)
        reorderRows()
    }

    @objc func editGroup(_ sender: NSMenuItem) {
        guard let tab = sender.representedObject as? TerminalTab else { return }
        let alert = NSAlert()
        alert.messageText = "设置标签分组"
        alert.informativeText = "同组标签将排在一起。可按组名筛选，留空即可移出分组。"
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 250, height: 24))
        field.stringValue = tab.group ?? ""
        field.placeholderString = "例如：本地开发"
        alert.accessoryView = field
        alert.window.initialFirstResponder = field
        alert.addButton(withTitle: "保存")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { [weak self, weak tab] response in
            guard let self, let tab, self.tabs.contains(tab), response == .alertFirstButtonReturn else { return }
            let name = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            tab.group = name.isEmpty ? nil : String(name.prefix(24))
            if let target = self.tabs.last(where: { $0 !== tab && $0.group == tab.group && $0.pinned == tab.pinned }) {
                self.move(tab, relativeTo: target, after: true)
            }
            tab.refreshRow()
            self.updateFilter()
        }
    }

    func move(_ source: TerminalTab, relativeTo target: TerminalTab, after: Bool) {
        guard source !== target, source.pinned == target.pinned, tabs.contains(source), tabs.contains(target) else { return }
        tabs.removeAll { $0 === source }
        tabs.insert(source, at: tabs.firstIndex(of: target)! + (after ? 1 : 0))
        reorderRows()
    }

    func reorderRows() {
        clearFilter()
        for tab in tabs { root.tabStack.removeArrangedSubview(tab.row); tab.row.removeFromSuperview() }
        for tab in tabs {
            root.tabStack.addArrangedSubview(tab.row)
            tab.row.widthAnchor.constraint(equalTo: root.tabStack.widthAnchor).isActive = true
            tab.refreshRow()
        }
        window.layoutIfNeeded()
        if let row = activeTab?.row { row.scrollToVisible(row.bounds) }
    }
}
