import Cocoa

extension App {
    func buildMenu() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于 toshell", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        addMenuItem(appMenu, "设置…", #selector(showSettingsAction(_:)), ",")
        addMenuItem(appMenu, "导出偏好设置…", #selector(exportPreferences(_:)), "")
        addMenuItem(appMenu, "导入偏好设置…", #selector(importPreferences(_:)), "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 toshell", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 toshell", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu

        let shellItem = NSMenuItem()
        mainMenu.addItem(shellItem)
        let shellMenu = NSMenu(title: "终端")
        let command = addMenuItem(shellMenu, "命令面板…", #selector(showCommands(_:)), "p")
        command.keyEquivalentModifierMask = App.commandModifiers
        addMenuItem(shellMenu, "当前命令块…", #selector(showBlocks(_:)), "b")
        addMenuItem(shellMenu, "显示内嵌命令块", #selector(toggleInline(_:)), "b").keyEquivalentModifierMask = [.command, .shift]
        addMenuItem(shellMenu, "历史命令与收藏…", #selector(showHistory(_:)), "r")
        addMenuItem(shellMenu, "暂停应用命令记录与补全", #selector(pauseRecording(_:)), "")
        addMenuItem(shellMenu, "新建标签", #selector(newTabAction(_:)), "t")
        addMenuItem(shellMenu, "在文件夹中新建…", #selector(openFolder(_:)), "o")
        addMenuItem(shellMenu, "重开关闭的标签", #selector(reopenTab(_:)), "t").keyEquivalentModifierMask = [.command, .shift]
        addMenuItem(shellMenu, "重命名标签…", #selector(renameActive(_:)), "r").keyEquivalentModifierMask = [.command, .shift]
        addMenuItem(shellMenu, "重命名当前终端…", #selector(renameTerminal(_:)), "r").keyEquivalentModifierMask = [.command, .option]
        addMenuItem(shellMenu, "关闭当前窗格或标签", #selector(closeTabAction(_:)), "w")
        shellMenu.addItem(.separator())
        addMenuItem(shellMenu, "向右分屏", #selector(splitRightAction(_:)), "d")
        let splitDown = addMenuItem(shellMenu, "向下分屏", #selector(splitDownAction(_:)), "d")
        splitDown.keyEquivalentModifierMask = [.command, .shift]
        let focusLeft = addMenuItem(shellMenu, "切换到左侧窗格", #selector(focusSplitLeftAction(_:)), "\u{F702}")
        focusLeft.keyEquivalentModifierMask = [.command, .option]
        let focusRight = addMenuItem(shellMenu, "切换到右侧窗格", #selector(focusSplitRightAction(_:)), "\u{F703}")
        focusRight.keyEquivalentModifierMask = [.command, .option]
        let focusUp = addMenuItem(shellMenu, "切换到上方窗格", #selector(focusSplitUpAction(_:)), "\u{F700}")
        focusUp.keyEquivalentModifierMask = [.command, .option]
        let focusDown = addMenuItem(shellMenu, "切换到下方窗格", #selector(focusSplitDownAction(_:)), "\u{F701}")
        focusDown.keyEquivalentModifierMask = [.command, .option]
        shellMenu.addItem(.separator())
        addMenuItem(shellMenu, "清屏并清除回滚记录", #selector(clearScreenAction(_:)), "k")
        addMenuItem(shellMenu, "均分窗格", #selector(balancePanes(_:)), "")
        addMenuItem(shellMenu, "放大或还原窗格", #selector(zoomPane(_:)), "\r").keyEquivalentModifierMask = [.command, .shift]
        addMenuItem(shellMenu, "显示或隐藏侧边栏", #selector(toggleSidebarAction(_:)), "\\")
        addMenuItem(shellMenu, "在访达中打开当前目录", #selector(showDirectory(_:)), "")
        addMenuItem(shellMenu, "复制当前路径", #selector(copyPath(_:)), "c").keyEquivalentModifierMask = [.option, .command]
        shellMenu.addItem(.separator())
        let nextItem = addMenuItem(shellMenu, "下一个标签", #selector(nextTabAction(_:)), "}")
        nextItem.keyEquivalentModifierMask = [.command, .shift]
        let prevItem = addMenuItem(shellMenu, "上一个标签", #selector(previousTabAction(_:)), "{")
        prevItem.keyEquivalentModifierMask = [.command, .shift]
        for i in 1...9 {
            let item = NSMenuItem(title: "标签 \(i)", action: #selector(selectTabAction(_:)), keyEquivalent: "\(i)")
            item.target = self
            item.tag = i - 1
            shellMenu.addItem(item)
        }
        shellMenu.addItem(.separator())
        addMenuItem(shellMenu, "增大字号", #selector(increaseFontAction(_:)), "=")
        addMenuItem(shellMenu, "减小字号", #selector(decreaseFontAction(_:)), "-")
        addMenuItem(shellMenu, "恢复默认字号", #selector(resetFontAction(_:)), "0")
        shellItem.submenu = shellMenu

        let projectMenu = NSMenu(title: "项目")
        mainMenu.addItem(withTitle: "项目", action: nil, keyEquivalent: "").submenu = projectMenu
        addMenuItem(projectMenu, "保存当前布局为项目…", #selector(saveProject(_:)), "s").keyEquivalentModifierMask = [.command, .shift]
        let saved = projects.projects
        if !saved.isEmpty {
            projectMenu.addItem(.separator())
            let remove = NSMenu()
            for entry in saved {
                let item = addMenuItem(projectMenu, "打开「\(entry.name)」 · \(entry.workspace.paneCount) 个窗格…", #selector(openProject(_:)), "")
                item.representedObject = entry.name
                addMenuItem(remove, entry.name, #selector(removeProject(_:)), "").representedObject = entry.name
            }
            projectMenu.addItem(.separator())
            projectMenu.addItem(withTitle: "移除已保存的项目", action: nil, keyEquivalent: "").submenu = remove
        }

        let hosts = NSMenu(title: "服务器")
        mainMenu.addItem(withTitle: "服务器", action: nil, keyEquivalent: "").submenu = hosts
        addMenuItem(hosts, "添加服务器…", #selector(editConnection(_:)), "")
        for connection in connections {
            let menu = NSMenu()
            hosts.addItem(withTitle: connection.name, action: nil, keyEquivalent: "").submenu = menu
            for (index, label) in ["SSH 终端…", "SFTP 文件传输…"].enumerated() {
                let entry = addMenuItem(menu, label, #selector(connectHost(_:)), "")
                entry.tag = index
                entry.representedObject = connection
            }
            menu.addItem(.separator())
            addMenuItem(menu, "编辑…", #selector(editConnection(_:)), "").representedObject = connection
            addMenuItem(menu, "移除…", #selector(removeConnection(_:)), "").representedObject = connection
        }

        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        addMenuItem(editMenu, "语音输入栏", #selector(toggleSpeech(_:)), "m").keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenu.addItem(.separator())
        addMenuItem(editMenu, "筛选标签…", #selector(focusSearchAction(_:)), "f").keyEquivalentModifierMask = [.command, .shift]
        addMenuItem(editMenu, "查找终端输出…", #selector(findOutput(_:)), "f")
        addMenuItem(editMenu, "下一个匹配项", #selector(findOutput(_:)), "g").tag = NSTextFinder.Action.nextMatch.rawValue
        let previous = addMenuItem(editMenu, "上一个匹配项", #selector(findOutput(_:)), "g")
        previous.tag = NSTextFinder.Action.previousMatch.rawValue
        previous.keyEquivalentModifierMask = [.command, .shift]
        editItem.submenu = editMenu

        let help = NSMenu(title: "帮助")
        addMenuItem(help, "快捷键与使用帮助", #selector(showGuide(_:)), "/")
        addMenuItem(help, "打开使用说明与版本说明", #selector(showManual(_:)), "")
        mainMenu.addItem(withTitle: "帮助", action: nil, keyEquivalent: "").submenu = help
        NSApp.helpMenu = help

        NSApp.mainMenu = mainMenu
    }

    @discardableResult
    private func addMenuItem(_ menu: NSMenu, _ title: String, _ action: Selector, _ key: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        menu.addItem(item)
        return item
    }
}

extension App: NSMenuItemValidation {
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(toggleInline(_:)):
            item.state = UserDefaults.standard.bool(forKey: "inlineBlocks") ? .on : .off
            return !recordingPaused
        case #selector(pauseRecording(_:)):
            item.title = recordingPaused ? "恢复应用命令记录与补全" : "暂停应用命令记录与补全"
            return true
        case #selector(reopenTab(_:)): return !history.isEmpty
        case #selector(selectTabAction(_:)):
            item.state = tabs.indices.contains(item.tag) && tabs[item.tag] === activeTab ? .on : .off
            return tabs.indices.contains(item.tag)
        case #selector(zoomPane(_:)), #selector(balancePanes(_:)), #selector(focusSplitLeftAction(_:)), #selector(focusSplitRightAction(_:)),
             #selector(focusSplitUpAction(_:)), #selector(focusSplitDownAction(_:)): return (activeTab?.panes.count ?? 0) > 1
        default: return true
        }
    }
}
