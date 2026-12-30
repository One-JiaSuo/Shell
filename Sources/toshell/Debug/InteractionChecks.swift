#if DEBUG
import Cocoa
import SwiftTerm

extension App {
    /// 只在隔离的调试实例中测试跨窗格操作。用真实 zsh 结果判断命令的实际接收方。
    func runInteractionChecks() async {
        guard let directory = ProcessInfo.processInfo.environment["ZDOTDIR"],
              directory + "/" == ProcessInfo.processInfo.environment["TMPDIR"],
              ProcessInfo.processInfo.environment["TOSHELL_NO_ACTIVATE"] == "1",
              activeTab != nil else { exit(2) }
        var failures = 0
        func check(_ ok: Bool, _ label: String) {
            print((ok ? "通过：" : "失败：") + label)
            fflush(stdout)
            if !ok { failures += 1 }
        }
        func settle(_ ms: Int) async {
            await withCheckedContinuation { c in
                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms)) { c.resume() }
            }
        }
        @discardableResult
        func key(_ code: CGKeyCode, shift: Bool = false) -> Bool {
            // 让系统根据键码和 Shift 计算字符；手填小写字母可能误触未按 Shift 的菜单。
            guard let cg = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true) else { return false }
            cg.flags = shift ? [.maskCommand, .maskShift] : [.maskCommand]
            guard let event = NSEvent(cgEvent: cg) else { return false }
            return NSApp.mainMenu!.performKeyEquivalent(with: event)
        }
        func filter(_ text: String) {
            focusSearchAction(nil)
            guard let editor = root.filter.currentEditor() as? NSTextView else { exit(2) }
            editor.selectAll(nil)
            editor.insertText(text, replacementRange: editor.selectedRange())
            window.layoutIfNeeded()
        }
        func rightClick(_ view: NSView) {
            let token = NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification,
                object: nil, queue: .main) { note in
                guard let menu = note.object as? NSMenu else { return }
                RunLoop.main.perform(inModes: [.eventTracking, .default]) { menu.cancelTrackingWithoutAnimation() }
            }
            defer { NotificationCenter.default.removeObserver(token) }
            let point = view.convert(NSPoint(x: 35, y: 35), to: nil)
            let event = NSEvent.mouseEvent(with: .rightMouseDown, location: point, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!
            window.sendEvent(event)
        }
        func checkSelection(_ view: LinkTerminalView, fromPadding: Bool, label: String) async {
            window.layoutIfNeeded()
            // 将已知输出定位到第三行。只检查窗口坐标无法发现拖选落在空行的情况。
            view.send(txt: "printf '\\033[2J\\033[3;1HSELECT_ME\\n'\r")
            await settle(180)
            let frame = window.frame
            let size = view.getOptimalFrameSize().size
            let y = view.bounds.maxY - 2.5 * size.height / CGFloat(view.terminalDimensions.rows)
            let start = view.convert(NSPoint(x: fromPadding ? -1 : 1, y: y), to: nil)
            let end = view.convert(NSPoint(x: min(view.bounds.width - 8, 225), y: y), to: nil)
            view.selectNone()
            for (type, point) in [(NSEvent.EventType.leftMouseDown, start),
                                  (.leftMouseDragged, end), (.leftMouseUp, end)] {
                guard let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                    context: nil, eventNumber: 2, clickCount: 1, pressure: 1) else { continue }
                window.sendEvent(event)
            }
            await settle(60)
            let selected = view.getSelection()?.trimmingCharacters(in: .whitespaces)
            check(selected == "SELECT_ME" && window.frame == frame && window.firstResponder === view,
                  "\(label)拖选命中指定文字，窗口不移动，输入焦点一致")
            view.selectNone()
        }

        let group = makeNewTab(startingDirectory: directory)
        await settle(400)
        await checkSelection(group.focusedPane.terminal, fromPadding: false, label: "单窗格")
        group.split(true)
        let left = group.panes[0], right = group.panes[1]
        left.rename("前端服务")
        right.rename("构建日志")
        await settle(580)
        left.terminal.send(txt: "QA_SIDE=left\r")
        right.terminal.send(txt: "QA_SIDE=right\r")
        await settle(130)
        rightClick(left.terminal)
        await settle(90)
        check(group.focusedPane === left && window.firstResponder === left.terminal, "右键菜单退出后，选中窗格和键盘目标一致")
        if let input = window.firstResponder as? LinkTerminalView {
            input.insertText("print -r -- \"$QA_SIDE\" > \"$ZDOTDIR/receiver\"", replacementRange: NSRange(location: NSNotFound, length: 0))
            input.send(txt: "\r")
        }
        await settle(220)
        check((try? String(contentsOfFile: directory + "/receiver", encoding: .utf8)) == "left\n", "真实命令仅由右键选中的左侧 Shell 接收")
        group.focus(pane: right)
        await checkSelection(left.terminal, fromPadding: false, label: "非活动分屏")
        group.toggleZoom()
        await checkSelection(left.terminal, fromPadding: true, label: "放大窗格从左侧留白开始")
        group.toggleZoom()
        await checkFileInput(left.terminal, other: right.terminal, directory: directory, check: check, settle: settle)

        group.focus(pane: right)
        filter("前端服务")
        check(group.row.childrenRows[1].isHidden && !group.row.childrenRows[0].isHidden, "筛选已隐藏当前的右侧终端")
        let split = key(2)
        await settle(350)
        if let created = group.focusedPane, created !== left && created !== right {
            check(split && !group.row.isHidden && group.row.childrenRows.contains { $0.pane === created && !$0.isHidden } && window.firstResponder === created.terminal,
                  "筛选中按 ⌘D 后新增终端可见并接收输入")
            check(created.container.superview === left.container.superview, "仅有一个筛选结果时，分屏紧邻该结果")
            clearFilter()
            group.closePane(created)
        } else { check(false, "筛选中按 ⌘D 创建分屏") }

        group.focus(pane: right)
        filter("前端服务")
        let closedSearch = key(13)
        check(closedSearch && group.panes.count == 2 && root.filter.stringValue.isEmpty && window.firstResponder === right.terminal,
              "筛选时 ⌘W 只退出筛选，不能关闭隐藏的右侧进程")
        clearFilter()
        let originalCount = tabs.flatMap(\.panes).count
        let search = key(3, shift: true)
        check(search && root.filter.currentEditor() != nil && root.finder.isHidden, "⇧⌘F 定位侧栏而非输出查找")
        filter("终端")
        check(key(2) && tabs.flatMap(\.panes).count == originalCount && root.filter.currentEditor() != nil,
              "有多个筛选结果时不擅自分屏")
        filter("不匹配任何终端_6QK9")
        check(key(2, shift: true) && tabs.flatMap(\.panes).count == originalCount && root.filter.currentEditor() != nil,
              "零匹配时向下分屏不操作隐藏的会话")
        filter("前端服务")
        check(key(3) && root.finder.terminal === left.terminal && group.focusedPane === left && root.filter.stringValue.isEmpty,
              "筛选后 ⌘F 只查找唯一匹配终端的输出")
        check(key(3, shift: true) && root.finder.isHidden && root.filter.currentEditor() != nil,
              "从查找切回筛选只保留一个输入框")
        key(13)
        let findGroup = makeNewTab(startingDirectory: directory)
        let down = key(2, shift: true)
        await settle(400)
        check(down && findGroup.panes.count == 2 && (findGroup.container.subviews.first as? NSSplitView)?.isVertical == false,
              "⇧⌘D 创建上下分屏而非左右分屏")
        key(3)
        let dismissed = key(13)
        check(dismissed && root.finder.isHidden && findGroup.panes.count == 2 && window.firstResponder === findGroup.focusedPane.terminal,
              "查找输出时 ⌘W 先退出查找，保留两个终端")
        root.finder.dismiss()
        showCommands(nil)
        check(palette?.isVisible == true && key(13) && palette?.isVisible == false && findGroup.panes.count == 2,
              "命令面板中 ⌘W 只关闭面板")
        palette?.dismiss()
        let editing = key(15, shift: true)
        await settle(100)
        let editor = window.firstResponder as? NSTextView
        editor?.insertText("不应保存", replacementRange: editor?.selectedRange() ?? NSRange())
        check(editing && editor != nil && key(13) && window.firstResponder === editor && findGroup.panes.count == 2,
              "编辑会话名时 ⌘W 不误关终端")
        let escape = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
            characters: "\u{1B}", charactersIgnoringModifiers: "\u{1B}", isARepeat: false, keyCode: 53)!
        window.sendEvent(escape)
        await settle(100)
        check(editor != nil && findGroup.customTitle == nil && findGroup.row.debugTitle != "不应保存" &&
              window.firstResponder === findGroup.focusedPane.terminal, "按 Esc 取消重命名后不改名，键盘回到当前终端")
        let survivor = findGroup.panes[0]
        let survivingPID = survivor.terminal.shellProcess?.shellPid
        let exiting = findGroup.panes[1]
        survivor.rename("常驻会话")
        filter("常驻会话")
        exiting.terminal.send(txt: "exit\r")
        await settle(500)
        check(findGroup.panes.count == 1 && findGroup.focusedPane === survivor && root.filter.currentEditor() != nil &&
              root.filter.stringValue == "常驻会话", "筛选期间其他 Shell 自行退出，不把筛选输入转发给剩余终端")
        key(13)
        window.layoutIfNeeded()
        check(window.firstResponder === survivor.terminal && survivor.terminal.shellProcess?.running == true &&
              survivingPID == survivor.terminal.shellProcess?.shellPid && survivor.container.frame == findGroup.container.bounds &&
              findGroup.row.childrenRows.isEmpty && findGroup.row.disclosure.isHidden && findGroup.row.debugTitle == "常驻会话",
              "Shell 自行退出后恢复单卡片，保留剩余名称、原进程和整屏显示")
        // 仅本进程的模态窗口；自动取消，禁止对系统或其他实例派发按键。
        var askedToClose = false
        let cancel = Timer(timeInterval: 0.12, repeats: false) { _ in
            MainActor.assumeIsolated {
                guard NSApp.modalWindow != nil else { return }
                askedToClose = true
                NSApp.stopModal(withCode: .alertFirstButtonReturn)
            }
        }
        RunLoop.main.add(cancel, forMode: .modalPanel)
        key(13)
        cancel.invalidate()
        check(askedToClose && activeTab === findGroup && survivor.terminal.shellProcess?.running == true && history.isEmpty,
              "关闭组内最后一个终端先确认，取消后不结束进程也不写入关闭记录")
        close(tab: findGroup)

        let expiring = makeNewTab(startingDirectory: directory)
        await settle(340)
        filter("前端服务")
        expiring.focusedPane.terminal.send(txt: "exit\r")
        await settle(480)
        check(!tabs.contains(expiring) && activeTab === group && root.filter.currentEditor() != nil &&
              root.filter.stringValue == "前端服务", "整组会话自行退出也不清空筛选或抢走输入")
        if root.filter.currentEditor() != nil { key(13) }

        for vertical in [true, false] {
            let stripe = makeNewTab(startingDirectory: directory)
            let direction = vertical ? "左右" : "上下"
            func checkSizes(_ count: Int, _ label: String) {
                window.layoutIfNeeded()
                let lengths = stripe.panes.map { vertical ? $0.container.frame.width : $0.container.frame.height }
                let total = vertical ? stripe.container.bounds.width : stripe.container.bounds.height
                let ideal = (total - CGFloat(count - 1) * ThemedSplitView.thickness) / CGFloat(count)
                check(lengths.count == count && ideal > 0 && lengths.allSatisfy { abs($0 - ideal) <= 1 },
                      "\(direction)分屏\(label)均分 \(count) 个窗格：\(lengths)")
            }
            stripe.split(vertical)
            stripe.split(vertical)
            checkSizes(3, "连续新增后")
            stripe.split(vertical)
            checkSizes(4, "连续新增后")
            stripe.closePane(stripe.panes[1])
            checkSizes(3, "关闭中间项后")
            stripe.focus(pane: stripe.panes[0])
            stripe.split(vertical)
            checkSizes(4, "从首项新增后")
            close(tab: stripe)
        }

        let grid = makeNewTab(startingDirectory: directory)
        grid.split(true)
        grid.split(false)
        window.layoutIfNeeded()
        let tall = grid.panes[0]
        grid.focus(pane: tall)
        grid.focusAdjacent(.up)
        check(grid.focusedPane === tall, "左侧通高窗格向上移动不跳到右上角")
        grid.focus(pane: grid.panes[2])
        grid.focusAdjacent(.up)
        check(grid.focusedPane === grid.panes[1], "下方向上移动进入同列的上方窗格")
        if let split = grid.container.subviews.first as? NSSplitView {
            grid.equalizeAll()
            window.layoutIfNeeded()
            check(abs(tall.container.frame.width - grid.panes[1].container.frame.width) <= 1 &&
                  abs(grid.panes[1].container.frame.height - grid.panes[2].container.frame.height) <= 1,
                  "手动均分按行列计算，右侧上下两格不挤占左列")
            split.setPosition(260, ofDividerAt: 0)
            window.layoutIfNeeded()
            let width = tall.container.frame.width
            grid.closePane(grid.panes[2])
            window.layoutIfNeeded()
            check(abs(tall.container.frame.width - width) < 2, "收起右侧嵌套分屏时不重置左侧手调宽度")
            grid.split(false)
            window.layoutIfNeeded()
            check(abs(tall.container.frame.width - width) < 2, "再次分屏不改变无关分栏的宽度")
        }
        close(tab: grid)

        let named = makeNewTab(startingDirectory: directory)
        named.rename(to: "独立会话")
        named.focusedPane.rename("日志查看")
        named.group = "应用"
        named.marker = 2
        togglePinState(of: named)
        let pid = named.focusedPane.terminal.shellProcess?.shellPid
        await settle(430)
        requestCloseTab(named)
        let previous = tabs
        let recorded = !history.isEmpty && !previous.contains(named)
        let reopened = key(17, shift: true)
        await settle(400)
        let restored = recorded && reopened && history.isEmpty && tabs.count == previous.count + 1 &&
            activeTab?.customTitle == "独立会话" && !previous.contains(where: { $0 === activeTab })
        check(restored, "⇧⌘T 只恢复一次最近关闭的会话而非新建空白标签")
        check(activeTab?.focusedPane.nickname == "日志查看" && activeTab?.group == "应用" && activeTab?.marker == 2,
              "重开保留独立终端名称、分组和颜色")
        check(activeTab?.pinned == true && tabs.first === activeTab, "重开置顶会话后仍在置顶区")
        let process = activeTab?.focusedPane.terminal.shellProcess
        check(restored && (pid ?? 0) > 0 && (process?.shellPid ?? 0) > 0 && process?.shellPid != pid && process?.running == true &&
              activeTab?.focusedPane.terminal.shellDirectory == directory, "重开在原目录启动新的 Shell 进程")
        let count = tabs.count
        key(17, shift: true)
        check(tabs.count == count && history.isEmpty, "没有可重开的会话时 ⇧⌘T 不创建空标签")
        print("组合交互：\(failures) 项失败")
        tabs.forEach { $0.terminateAll() }
        fflush(stdout)
        exit(failures == 0 ? 0 : 1)
    }

    private func checkFileInput(_ terminal: LinkTerminalView, other: LinkTerminalView, directory: String,
                                check: (Bool, String) -> Void, settle: (Int) async -> Void) async {
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let folder = URL(fileURLWithPath: directory, isDirectory: true).appendingPathComponent("中文 资料", isDirectory: true)
        let first = folder.appendingPathComponent("带'引号 #100%.txt")
        let second = folder.appendingPathComponent("$HOME [副本].txt")
        let files = [first, second, folder]
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try Data().write(to: first)
            try Data().write(to: second)
        } catch { check(false, "建立临时路径样本"); return }
        func item(_ url: URL) -> NSPasteboardItem {
            let file = NSPasteboardItem()
            file.setString(url.absoluteString, forType: .fileURL)
            file.setString(url.lastPathComponent, forType: .string)
            return file
        }
        for drop in [false, true] {
            let mode = drop ? "拖入" : "粘贴"
            let name = drop ? "drop-args" : "paste-args"
            let output = directory + "/" + name
            terminal.onFocus?()
            board.clearContents()
            let command = "printf '%s\\n' > \"$ZDOTDIR/\(name)\" "
            guard board.setString(command, forType: .string), terminal.paste(from: board) else {
                check(false, "普通文本粘贴到当前终端"); return
            }
            board.clearContents()
            let written = drop ? board.writeObjects(files as [NSURL]) : board.writeObjects(files.map(item))
            guard written else { check(false, "创建多文件剪贴板"); return }
            if drop {
                other.onFocus?()
                check(window.firstResponder === other && !terminal.paste(from: board), "失去焦点的终端拒绝接收粘贴")
            }
            let inserted = terminal.paste(from: board, asDrop: drop)
            await settle(120)
            check(inserted && window.firstResponder === terminal && !FileManager.default.fileExists(atPath: output),
                  "\(mode)多文件只填入目标终端，不自动执行")
            let appendArgument = UserDefaults.standard.bool(forKey: "spaceAfterPaths")
            terminal.send(txt: appendArgument ? "NEXT\r" : "\r")
            await settle(240)
            let received = try? String(contentsOfFile: output, encoding: .utf8)
            let expected = files.map(\.path) + (appendArgument ? ["NEXT"] : [])
            check(received == expected.joined(separator: "\n") + "\n",
                  "\(mode)后 zsh 按原顺序收到文件和文件夹的完整路径，空格、中文、引号与特殊字符无损")
        }
        let text = NSPasteboardItem()
        text.setString("只有名称.txt", forType: .string)
        board.clearContents()
        check(board.writeObjects([item(first), text]) && !terminal.paste(from: board) && !terminal.paste(from: board, asDrop: true),
              "文件和残缺条目混合时整批拒绝，不漏项或回退成文件名")
        board.clearContents()
        check(board.writeObjects([item(first), item(folder.appendingPathComponent("换\n行"))]) && !terminal.paste(from: board),
              "路径包含换行时不插入同批其他文件")
        board.clearContents()
        let nonlocal = NSPasteboardItem()
        nonlocal.setString("file://example.invalid/dir/name.txt", forType: .fileURL)
        check(board.writeObjects([nonlocal]) && !terminal.paste(from: board), "非本机文件地址不能丢掉主机名后变成本地路径")
    }
}
#endif
