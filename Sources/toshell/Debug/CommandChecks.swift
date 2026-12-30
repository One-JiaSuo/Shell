#if DEBUG
import Cocoa
import SwiftTerm

extension App {
    func runCommandChecks() async {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["ZDOTDIR"], dir + "/" == env["TMPDIR"], env["TOSHELL_NO_ACTIVATE"] == "1",
              env["SHELL"] == "/bin/zsh", ProcessInfo.processInfo.processName.hasPrefix("toshell-check-") else { exit(2) }
        var failures = 0, total = 0
        func check(_ ok: Bool, _ name: String) {
            total += 1
            print((ok ? "通过：" : "失败：") + name)
            if !ok { failures += 1 }
            fflush(stdout)
        }
        func settle(_ ms: Int) async {
            try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000)
        }
        func key(_ code: UInt16, _ chars: String, _ flags: NSEvent.ModifierFlags = []) {
            let ev = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                characters: chars, charactersIgnoringModifiers: chars, isARepeat: false, keyCode: code)!
            NSApp.sendEvent(ev)
        }
        func shot(_ name: String, _ target: NSWindow) {
            guard let image = CGWindowListCreateImage(.null, .optionIncludingWindow, CGWindowID(target.windowNumber),
                    [.boundsIgnoreFraming, .nominalResolution]) else { return }
            try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir + "/" + name + ".png"))
        }
        let tab = makeNewTab(startingDirectory: dir)
        let left = tab.focusedPane.terminal
        await settle(530)
        check(left.editLine == "", "本地 zsh 启动后仅在提示符处启用命令功能")
        let command = "printf '\\033[32m构建成功\\033[0m\\n第二行\\n'"
        left.send(txt: "false\r" + command + "\r")
        await settle(350)
        check(journal.entries.first?.command == command && journal.entries.first?.directory == dir && journal.entries.first?.status == 0, "连续命令与各自的执行目录、状态对应")
        check(journal.entries.dropFirst().first?.status == 1 && journal.entries.first?.duration != nil, "失败标记与耗时来自真实 Shell")
        let expected = "构建成功\n第二行\n"
        check(journal.entries.first?.output == expected, "多行输出移除颜色和提示符，不丢中文")
        check(UserDefaults.standard.data(forKey: "shellHistory") == nil, "默认不落盘普通命令和输出")
        showBlocks(nil)
        await settle(220)
        guard let panel = shelf else { exit(3) }
        shot("blocks", panel)
        check(panel.isVisible && panel.expanded && panel.rows.count == 2, "当前命令块仅展示本窗格的执行记录")
        panel.toggleOutput()
        check(!panel.expanded && panel.rows.first?.output == expected, "折叠输出不丢失记录")
        let board = NSPasteboard.withUniqueName()
        check(panel.copySelection(outputOnly: true, to: board) && board.string(forType: .string) == expected &&
              panel.copySelection(outputOnly: false, to: board) && board.string(forType: .string) == command, "独立剪贴板分别复制命令和输出")
        board.releaseGlobally()
        panel.toggleStar()
        panel.select(.favorites)
        check(panel.rows.count == 1 && CommandJournal().favorites.first?.command == command && CommandJournal().favorites.first?.output == nil, "收藏可重新加载且不保存输出")
        panel.dismiss()
        left.send(txt: " print skipped\rprint API_KEY=DEMO\r")
        await settle(240)
        check(journal.entries.count == 2, "跳过空格开头和疑似敏感命令")
        tab.split(true)
        await settle(430)
        let right = tab.focusedPane.terminal
        right.send(txt: "print right\r")
        await settle(220)
        showBlocks(nil)
        check(shelf?.rows.count == 1 && shelf?.rows.first?.command == "print right", "两个分屏的输出不串到对方命令块")
        shelf?.dismiss()
        key(15, "r", .control)
        await settle(180)
        check(shelf?.isVisible == true && shelf?.rows.count == 3, "在真实提示符按 Ctrl+R 搜索跨窗格历史")
        if let shelf {
            shelf.search.stringValue = "构建成功"
            shelf.reload()
            check(shelf.rows.count == 1 && shelf.rows.first?.command == command, "按中文内容筛选历史")
            shelf.insertCommand()
            await settle(240)
            check(right.editLine == command && left.editLine == "" && journal.entries.count == 3, "历史只填入打开面板的窗格，不加回车")
            right.send(txt: "\u{15}")
        }
        await settle(160)
        UserDefaults.standard.set(true, forKey: "rememberCommands")
        journal.saveHistory()
        let restored = CommandJournal()
        check(restored.entries.count == 3 && restored.entries.allSatisfy { $0.output == nil }, "按需跨启动保存命令与目录，不保存输出")
        UserDefaults.standard.set(false, forKey: "rememberCommands")
        journal.saveHistory()
        check(CommandJournal().entries.isEmpty && !CommandJournal().favorites.isEmpty, "关闭保存后删除持久历史但保留收藏")
        right.send(txt: "git ch")
        await settle(390)
        check(suggestions.isVisible && suggestions.items.map(\.command).prefix(2) == ["git checkout", "git cherry-pick"] &&
              window.firstResponder === right, "输入 git ch 列出中文解释的候选，键盘焦点仍在右侧终端")
        if suggestions.isVisible { shot("suggestions", suggestions) }
        key(125, "\u{f701}", [.function, .numericPad])
        key(124, "\u{f703}", [.function, .numericPad])
        await settle(300)
        check(right.editLine == "git cherry-pick" && left.editLine == "" && journal.entries.count == 3,
              "下键选择、右键补全第二项，不执行、不改动另一个分屏")
        right.send(txt: "\u{15}print r")
        await settle(350)
        check(suggestions.isVisible && suggestions.items.first?.command == "print right", "从当前目录的真实历史匹配输入前缀")
        key(53, "\u{1b}")
        check(!suggestions.isVisible && right.editLine == "print r", "Esc 只收起候选，不清空输入")
        try? FileManager.default.createDirectory(atPath: dir + "/项目 文件", withIntermediateDirectories: true)
        right.send(txt: "\u{15}cd 项")
        await settle(380)
        check(suggestions.isVisible && suggestions.items.first?.command == "cd 项目\\ 文件/", "按当前目录补全中文路径，空格正确转义")
        tab.focus(pane: tab.panes[0])
        check(!suggestions.isVisible && window.firstResponder === left, "切换分屏后不保留旧候选")
        tab.focus(pane: tab.panes[1])
        try? FileManager.default.createDirectory(atPath: dir + "/.git/refs/heads/feature", withIntermediateDirectories: true)
        try? "测试".write(toFile: dir + "/.git/refs/heads/feature/demo", atomically: true, encoding: .utf8)
        right.send(txt: "\u{15}git switch fe")
        await settle(370)
        check(suggestions.isVisible && suggestions.items.first?.command == "git switch feature/demo", "从本地分支目录补全带斜线的分支名")
        right.send(txt: "\u{15}git ch\u{1}")
        await settle(330)
        check(!suggestions.isVisible && right.editLine == nil, "光标移到行首后不插入行尾候选")
        UserDefaults.standard.set(false, forKey: "autoSuggest")
        right.send(txt: "\u{5}\u{15}git st")
        await settle(320)
        check(!suggestions.isVisible && right.editLine == "git st", "关闭智能补全后仍可正常编辑命令")
        UserDefaults.standard.set(true, forKey: "autoSuggest")
        right.send(txt: "\u{15}cat\r")
        await settle(220)
        right.send(txt: "git ch")
        await settle(310)
        check(right.hasForegroundJob && right.editLine == nil && !suggestions.isVisible, "前台程序接管输入时不弹出命令候选")
        right.send(txt: "\u{3}")
        await settle(230)
        journal.clear()
        if let item = journal.favorites.first { journal.toggleFavorite(item) }
        print("命令体验：\(total) 项，\(failures) 项失败")
        tabs.forEach { $0.terminateAll() }
        fflush(stdout)
        exit(failures == 0 ? 0 : 1)
    }
}
#endif
