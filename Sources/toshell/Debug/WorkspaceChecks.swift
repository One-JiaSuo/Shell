#if DEBUG
import Cocoa
import TerminalCore

extension App {
    func runWorkspaceChecks() {
        guard let first = activeTab else { exit(1) }
        guard let directory = ProcessInfo.processInfo.environment["TMPDIR"] else { exit(1) }
        let output = URL(fileURLWithPath: directory, isDirectory: true)
        func check(_ passed: Bool, _ label: String) {
            print((passed ? "通过：" : "失败：") + label)
            if !passed { exit(1) }
        }
        func clickSidebarClose(_ row: PaneRow) {
            window.layoutIfNeeded()
            let point = NSPoint(x: row.bounds.maxX - 15, y: row.bounds.midY)
            let location = row.convert(point, to: nil)
            guard let hover = NSEvent.enterExitEvent(with: .mouseEntered, location: location,
                modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, eventNumber: 1, trackingNumber: 0, userData: nil) else { exit(1) }
            row.mouseEntered(with: hover)
            window.layoutIfNeeded()
            let hit = root.hitTest(row.convert(point, to: root.superview)) as? NSButton
            check(hit?.superview === row && hit?.action == #selector(PaneRow.closeOnly), "侧栏 × 命中对应子终端，不是整组关闭")
            hit?.performClick(nil)
            window.layoutIfNeeded()
        }
        func capture(_ name: String, _ target: NSWindow? = nil) {
            window.layoutIfNeeded()
            // 仅取本进程的自测窗口；cacheDisplay 无法读取 SwiftTerm 已合成的图层。
            guard let image = CGWindowListCreateImage(.null, .optionIncludingWindow,
                CGWindowID((target ?? window).windowNumber), [.boundsIgnoreFraming, .nominalResolution]) else { exit(1) }
            let bitmap = NSBitmapImageRep(cgImage: image)
            do {
                guard let png = bitmap.representation(using: .png, properties: [:]) else { exit(1) }
                try png.write(to: output.appendingPathComponent(name + ".png"))
            } catch { print(error); exit(1) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
            first.focusedPane.terminal.send(txt: "cd / && printf 'toshell ready\\n'\r")
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.15) { [self] in
            first.focusedPane.refreshDirectory()
            check(first.currentDirectory == "/", "读取真实 shell 工作目录")
            check(!first.focusedPane.terminal.hasForegroundJob, "空闲 shell 不误报前台任务")
            first.rename(to: "工作区")
            root.addTerminal.performClick(nil)
            guard let second = activeTab, second !== first else { exit(1) }
            check(tabs.count == 2 && second.panes.count == 1, "侧栏顶部加号新建独立终端")
            check(second.currentDirectory == "/", "从活动会话继承目录")
            second.rename(to: "本地开发")
            window.layoutIfNeeded()
            let singleHeight = second.row.frame.height
            second.row.addPane.performClick(nil)
            check(second.row.childrenRows.count == 2 && root.sessionSummary == "会话 2  ·  终端 3", "会话内加号新增子终端，总数由 2 变 3")
            second.split(false)
            check(second.panes.count == 3, "嵌套横纵分屏")
            check(SessionPolicy.droppedPaths(["/a b", "/tmp/a'b"]) == "'/a b' '/tmp/a'\\''b'", "文件拖入时对空格和引号转义")
            check(SessionPolicy.droppedPaths(["/a\nb"]) == nil, "拒绝含换行的文件路径")
            second.group = "服务"
            second.marker = 3
            second.panes[0].rename("  前端服务  ")
            second.panes[1].rename("构建日志")
            second.panes[2].rename("  ")
            check(second.panes[0].name == "前端服务" && second.panes[2].name == "终端 3" && second.customTitle == "本地开发", "各终端独立命名，清空后恢复编号")
            second.row.disclosure.performClick(nil)
            check(second.row.collapsed && second.row.childrenRows.allSatisfy(\.isHidden), "折叠会话但不关闭终端")
            root.filter.stringValue = "服务 构建日志"
            updateFilter()
            let visible = second.row.childrenRows.filter { !$0.isHidden }
            check(visible.count == 1 && visible.first?.pane === second.panes[1] && root.sessionSummary == "匹配 1 个终端", "按名称组合筛选，临时展开并仅显示命中的子项")
            clearFilter()
            check(second.row.childrenRows.allSatisfy(\.isHidden), "清除筛选后恢复折叠状态")
            let old = Data(#"{"title":"旧会话","marker":0,"pinned":false,"tree":{"shell":{"_0":"/","_1":true}}}"#.utf8)
            check((try? JSONDecoder().decode(SavedTab.self, from: old))?.tree.firstDirectory == "/", "兼容 0.3.1 的工作区数据")
            second.refreshRow()
            guard let saved = second.snapshot(), let data = try? JSONEncoder().encode(saved),
                  let decoded = try? JSONDecoder().decode(SavedTab.self, from: data) else { exit(1) }
            let clone = makeNewTab(startingDirectory: decoded.tree.firstDirectory)
            clone.restore(decoded)
            check(clone.panes.count == 3 && clone.group == "服务" && clone.marker == 3 && clone.customTitle == "本地开发", "布局编码和工作区恢复")
            check(clone.row.collapsed && clone.panes[1].name == "构建日志", "恢复终端名称及折叠状态")
            check(clone.row.childrenRows.count == 3 && root.sessionSummary == "会话 3  ·  终端 7", "恢复后按会话重建分屏子项和终端总数")
            clone.closePane(clone.panes[0])
            check(clone.row.childrenRows.count == 2 && root.sessionSummary == "会话 3  ·  终端 6", "关闭非焦点分屏后同步计数")
            close(tab: clone)
            check(activeTab === second, "返回原标签")
            second.row.disclosure.performClick(nil)
            let pin = NSMenuItem()
            pin.representedObject = second
            togglePin(pin)
            check(tabs.first === second && second.pinned, "置顶会话保持激活状态")
            togglePin(pin)
            move(first, relativeTo: second, after: false)
            check(tabs.first === first && activeTab === second, "移动标签不改变焦点")
            second.toggleZoom()
            window.layoutIfNeeded()
            check(second.zoomed && second.focusedPane.terminal.bounds.width > 600, "放大窗格")
            second.toggleZoom()
            check(!second.zoomed && second.focusedPane.terminal.superview === second.focusedPane.container, "还原窗格及原始终端视图")
            second.closeFocusedPane()
            check(second.panes.count == 2 && second.container.subviews.count == 1, "收起嵌套分屏")
            check(root.sessionSummary == "会话 2  ·  终端 3" && second.row.childrenRows.count == 2, "两组会话三个终端正确显示")
            activate(tab: first)
            let child = second.row.childrenRows[0]
            let point = child.convert(NSPoint(x: child.bounds.midX, y: child.bounds.midY), to: second.row.superview)
            check(second.row.hitTest(point) === child, "子项点击未被会话行拦截")
            child.performClick(nil)
            check(activeTab === second && second.focusedPane === second.panes[0] && window.firstResponder === second.panes[0].terminal, "跨组点击子终端并定位输入焦点")
            second.toggleZoom()
            second.row.childrenRows[1].performClick(nil)
            check(!second.zoomed && second.focusedPane === second.panes[1], "放大时切换子项可还原并聚焦目标终端")
            root.filter.stringValue = "终端 2"
            updateFilter()
            check(first.row.isHidden && !second.row.isHidden, "按子终端编号筛选所在分组")
            root.filter.stringValue = "工作"
            updateFilter()
            check(second.row.isHidden && !first.row.isHidden, "按自定义标签筛选")
            clearFilter()
            root.setSidebarVisible(false)
            window.layoutIfNeeded()
            check(abs(root.contentHost.frame.width - root.bounds.width) < 1, "隐藏侧栏释放可用空间")
            root.setSidebarVisible(true)
            window.layoutIfNeeded()
            check(second.panes.allSatisfy { $0.container.bounds.width > 100 && $0.container.bounds.height > 100 }, "拆分后的窗格尺寸")
            second.panes.first?.terminal.send(txt: "printf 'TOSHELL_%s\\n' KEPT; cat > /dev/null\r")
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.75) { [self] in
                check(second.panes.first?.terminal.hasForegroundJob == true, "识别仍在运行的前台任务")
                capture("workspace")
                showCommands(nil)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [self] in
                guard let palette else { exit(1) }
                check(palette.isVisible, "命令面板可显示")
                capture("commands", palette)
                check(palette.verifySearch(), "命令面板搜索后可执行标签切换")
                second.row.collapsed = true
                showCommands(nil)
                check(self.palette?.verifySearch("构建日志") == true && !second.row.collapsed && second.focusedPane === second.panes[1], "命令面板按名称直达已折叠的目标终端")
                second.panes.first?.terminal.send([0x03])
                let keep = second.panes[0]
                let originalPID = keep.terminal.shellProcess?.shellPid
                second.focus(pane: keep)
                clickSidebarClose(second.row.childrenRows[1])
                window.layoutIfNeeded()
                check(second.panes.count == 1 && second.focusedPane === keep, "只关指定子终端，不切换或关闭同组其他终端")
                check(window.firstResponder === keep.terminal, "收起分隔线后保留原终端的键盘输入焦点")
                check(keep.container.frame == second.container.bounds && keep.terminal.visibleRect.width > 200 && keep.terminal.visibleRect.height > 100, "关闭分屏后剩余终端铺满可用区域，不坍缩为黑屏")
                check(originalPID != nil && keep.terminal.shellProcess?.shellPid == originalPID && keep.terminal.findNext("TOSHELL_KEPT"), "同一 Shell 保留关闭前的终端输出")
                check(second.container.subviews.first === second.focusedPane.container, "关闭最后一道分隔线后恢复单窗格")
                check(root.sessionSummary == "会话 2  ·  终端 2" && second.row.childrenRows.isEmpty && second.row.disclosure.isHidden &&
                      !second.row.isHiddenOrHasHiddenAncestor && second.row.frame.height == singleHeight && singleHeight > 0,
                      "关闭第二项后恢复最初单卡片的高度，不留箭头、子项或占位")
                activate(tab: first)
                _ = second.row.accessibilityPerformPress()
                check(window.firstResponder === keep.terminal && keep.name == "前端服务" && second.row.debugTitle == "本地开发", "点击单卡片回到原终端，会话名和独立名称都保留")
                second.row.addPane.performClick(nil)
                check(second.row.childrenRows.count == 2 && !second.row.disclosure.isHidden && second.row.childrenRows.allSatisfy { !$0.isHidden } &&
                      root.sessionSummary == "会话 2  ·  终端 3", "再次分屏只展开两条子项并更新总数")
                let right = second.panes[1]
                let rightRow = second.row.childrenRows[1]
                check(right.name == "终端 2", "再次分屏时新增终端编号正确")
                second.focus(pane: keep)
                root.filter.stringValue = "前端服务"
                updateFilter()
                check(rightRow.isHidden && !keep.terminal.hasForegroundJob, "只匹配即将关闭的第一项")
                clickSidebarClose(second.row.childrenRows[0])
                check(root.filter.stringValue.isEmpty && !second.row.isHidden && second.row.childrenRows.isEmpty && second.row.disclosure.isHidden &&
                      second.row.frame.height == singleHeight && root.sessionSummary == "会话 2  ·  终端 2", "关闭筛选出的第一项后，剩余终端恢复为一张可见卡片")
                check(right.name == "终端 2" && second.focusedPane === right && window.firstResponder === right.terminal && right.container.frame == second.container.bounds, "关闭第一项，第二项保留编号、焦点和显示面积")
                guard let one = second.snapshot(), let oneData = try? JSONEncoder().encode(one),
                      let savedOne = try? JSONDecoder().decode(SavedTab.self, from: oneData) else { exit(1) }
                let restoredGroup = makeNewTab(startingDirectory: savedOne.tree.firstDirectory)
                restoredGroup.restore(savedOne)
                check(restoredGroup.row.childrenRows.isEmpty && restoredGroup.row.disclosure.isHidden && restoredGroup.focusedPane.name == "终端 2", "恢复工作区后旧编号不触发额外子卡片")
                close(tab: restoredGroup)
                requestCloseTab(first)
                check(activeTab === second && tabs.count == 1, "关闭非活动标签不抢焦点")
                reopenTab(nil)
                guard let restored = activeTab else { exit(1) }
                check(restored.customTitle == "工作区" && restored.currentDirectory == "/", "重开名称与目录")
                close(tab: second)
                window.setContentSize(NSSize(width: 820, height: 460))
                window.layoutIfNeeded()
                findOutput(nil)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [self] in
                    capture("compact")
                    check(!root.sidebarShown && !root.finder.isHidden && root.contentHost.frame.minY >= root.finder.frame.maxY, "窄屏自动收起和非遮挡查找")
                    root.finder.dismiss()
                    check(window.firstResponder === restored.focusedPane.terminal, "查找完成后焦点返回终端")
                    check(restored.focusedPane.terminal.shellProcess?.running == true, "恢复后的 shell 运行中")
                    showSettingsAction(nil)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in
                        guard let settings = settingsPopover?.contentViewController as? SettingsViewController,
                              let pop = settings.view.window else { exit(1) }
                        let pages = [("外观", "settings"), ("终端", "terminal"), ("工作区", "options"),
                                     ("分屏", "split"), ("交互", "interaction"), ("命令", "command-options")]
                        @MainActor func inspect(_ page: Int) {
                            guard pages.indices.contains(page) else {
                                settingsPopover?.performClose(nil)
                                if ProcessInfo.processInfo.processName.hasPrefix("toshell-check-") {
                                    checkSplitPreferences(settings, tab: restored, check: check)
                                }
                                close(tab: restored)
                                NSApp.terminate(nil)
                                return
                            }
                            check(settings.inspectPage(page), "「\(pages[page].0)」设置单独显示，不遮挡分类或说明")
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) {
                                capture(pages[page].1, pop)
                                inspect(page + 1)
                            }
                        }
                        inspect(0)
                    }
                }
                }
            }
        }
    }

    private func checkSplitPreferences(_ settings: SettingsViewController, tab: TerminalTab,
                                       check: @MainActor (Bool, String) -> Void) {
        settings.inspectPage(3)
        func popup(in view: NSView, key: String) -> NSPopUpButton? {
            if view.identifier?.rawValue == key { return view as? NSPopUpButton }
            for child in view.subviews {
                if let match = popup(in: child, key: key) { return match }
            }
            return nil
        }
        let original = tab.focusedPane!
        for key in ["splitDirection", "splitFocus", "splitDirectory"] {
            guard let control = popup(in: settings.view, key: key) else { exit(1) }
            control.selectItem(at: 1)
            control.sendAction(control.action, to: control.target)
        }
        tab.row.addPane.performClick(nil)
        check((tab.container.subviews.first as? NSSplitView)?.isVertical == false &&
              tab.focusedPane === original && window.firstResponder === original.terminal,
              "按设置向下分屏，键盘留在原终端")
        check(tab.panes.count == 2 && tab.panes[1].terminal.shellDirectory == NSHomeDirectory() &&
              original.currentDirectory == "/", "新窗格从主目录启动，不改变原终端目录")
    }
}
#endif
