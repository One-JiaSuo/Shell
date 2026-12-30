#if DEBUG
import Cocoa
import SwiftTerm
import TerminalCore

extension App {
    func runStabilityChecks() async {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["ZDOTDIR"], dir + "/" == env["TMPDIR"], env["TOSHELL_NO_ACTIVATE"] == "1",
              env["SHELL"] == "/bin/zsh", ProcessInfo.processInfo.processName.hasPrefix("toshell-check-"),
              let initial = activeTab else { exit(2) }
        var failures = 0, count = 0
        func check(_ ok: Bool, _ why: String) {
            print((ok ? "通过：" : "失败：") + why)
            count += 1
            if !ok { failures += 1 }
            fflush(stdout)
        }
        func waitFor(_ predicate: () -> Bool) async -> Bool {
            let deadline = ProcessInfo.processInfo.systemUptime + 6
            while !predicate() && ProcessInfo.processInfo.systemUptime < deadline {
                try? await Task.sleep(nanoseconds: 30_000_000)
            }
            return predicate()
        }
        func cancelling(_ action: () -> Void) -> Bool {
            var shown = false
            let timer = Timer(timeInterval: 0.1, repeats: false) { _ in
                MainActor.assumeIsolated {
                    if NSApp.modalWindow != nil { shown = true; NSApp.stopModal(withCode: .alertFirstButtonReturn) }
                }
            }
            RunLoop.main.add(timer, forMode: .modalPanel)
            action()
            timer.invalidate()
            return shown
        }
        func finish() -> Never {
            print("稳定性：\(count) 项，\(failures) 项失败")
            tabs.forEach { $0.terminateAll() }
            fflush(stdout)
            exit(failures == 0 ? 0 : 1)
        }

        let first = initial.focusedPane!
        let t = first.terminal
        guard await waitFor({ t.editLine == "" }) else { check(false, "本地命令钩子启动"); finish() }
        let pid = t.shellProcess?.shellPid
        t.insertText(NSAttributedString(string: "语音转写\n不会提交"), replacementRange: NSRange(location: NSNotFound, length: 0))
        check(await waitFor { t.editLine == "语音转写 不会提交" }, "带属性的中文输入法提交整段文本，换行只转空格")
        t.send(txt: "\u{15}")
        guard await waitFor({ t.editLine == "" }) else { check(false, "清空转写样本"); finish() }
        toggleSpeech(nil)
        if let editor = root.speechField.currentEditor() as? NSTextView {
            editor.insertText("系统语音草稿", replacementRange: editor.selectedRange())
        }
        check(t.editLine == "" && root.speechField.stringValue == "系统语音草稿", "语音编辑栏不边输入边执行")
        applySpeech(nil)
        check(await waitFor { t.editLine == "系统语音草稿" && self.window.firstResponder === t && t.speechDraft.isEmpty }, "语音栏填入原窗格并恢复焦点，不发送回车")
        t.send(txt: "\u{15}")
        guard await waitFor({ t.editLine == "" }) else { check(false, "恢复空提示符"); finish() }
        let board = NSPasteboard.withUniqueName()
        let prefs = UserDefaults.standard
        prefs.set(SessionPolicy.PasteMode.always.rawValue, forKey: "pasteMode")
        board.setString("print paste_check", forType: .string)
        func testPaste(approve: Bool) -> (Bool, Bool) {
            var shown = false
            let timer = Timer(timeInterval: 0.1, repeats: false) { _ in
                MainActor.assumeIsolated {
                    guard let alert = NSApp.modalWindow else { return }
                    var views = alert.contentView.map { [$0] } ?? []
                    while let view = views.popLast() {
                        if let box = view as? NSButton, box.title.hasPrefix("记住选择") {
                            box.state = .on
                            shown = true
                            break
                        }
                        views.append(contentsOf: view.subviews)
                    }
                    NSApp.stopModal(withCode: approve ? .alertSecondButtonReturn : .alertFirstButtonReturn)
                }
            }
            RunLoop.main.add(timer, forMode: .modalPanel)
            let accepted = t.paste(from: board)
            timer.invalidate()
            return (shown, accepted)
        }
        check(testPaste(approve: false) == (true, false) && SessionPolicy.PasteMode.current() == .always && !t.hasDraft,
              "勾选后取消粘贴，不发送也不保存免确认授权")
        check(testPaste(approve: true) == (true, true) && SessionPolicy.PasteMode.current() == .direct,
              "在原生确认框勾选并继续后记住偏好")
        check(testPaste(approve: false) == (false, true), "再次粘贴不再弹窗")
        check(await waitFor { t.editLine == "print paste_checkprint paste_check" }, "两次粘贴只填入，不额外发送回车")
        prefs.set(SessionPolicy.PasteMode.smart.rawValue, forKey: "pasteMode")
        board.clearContents()
        board.setString("line1\nline2", forType: .string)
        check(testPaste(approve: false) == (true, false), "改回智能确认后多行粘贴再次询问")
        board.releaseGlobally()
        t.send(txt: "\u{15}")
        guard await waitFor({ t.editLine == "" }) else { check(false, "粘贴检查后清空测试草稿"); finish() }
        t.send(txt: "print 尚未提交")
        let ready = await waitFor { t.editLine == "print 尚未提交" }
        check(ready && t.hasDraft && !t.hasForegroundJob, "空闲 zsh 的未提交输入也受到保护")
        guard ready && t.hasDraft else { finish() }
        check(cancelling { closeTabAction(nil) } && t.shellProcess?.shellPid == pid && t.editLine == "print 尚未提交" && history.isEmpty, "取消关闭后原输入、进程和历史不变")
        check(cancelling { _ = windowShouldClose(window) } && cancelling { _ = applicationShouldTerminate(NSApp) }, "关闭窗口与退出应用也保护单终端草稿")
        t.send(txt: "\u{1}")
        check(await waitFor { t.editLine == nil && t.hasDraft }, "行首或中间编辑时仍能识别未提交内容")
        initial.split(true)
        let second = initial.focusedPane!
        guard await waitFor({ second.terminal.editLine == "" }) else { check(false, "第二窗格启动"); finish() }
        check(cancelling { requestClosePane(first) } && initial.panes.count == 2 && initial.focusedPane === second && window.firstResponder === second.terminal,
              "侧栏取消关闭非活动窗格不改变输入对象")
        t.send(txt: "\u{5}\u{15} print hidden")
        check(await waitFor { t.hasDraft && t.editLine == nil } && cancelling { requestClosePane(first) }, "跳过记录的草稿也需确认")
        t.send(txt: "\u{15}")
        check(await waitFor { !t.hasDraft && t.editLine == "" }, "清空草稿后取消保护状态")
        check(!cancelling { requestClosePane(second) } && initial.panes.count == 1 && t.shellProcess?.shellPid == pid, "关闭真正空闲的分屏仍然只需一步")

        guard let saved = initial.snapshot() else { check(false, "工作区样本"); finish() }
        let full = Workspace(tabs: Array(repeating: saved, count: 64), selected: 0)
        let fit = Workspace(tabs: Array(repeating: saved, count: 63), selected: 0)
        check(full.valid && canAppend(fit) && !canAppend(full) && !appendWorkspace(full) && tabs.count == 1,
              "合计 64 个可追加，65 个在启动任何新进程前整批拒绝")
        recovery = LayoutRecovery(folder: URL(fileURLWithPath: dir).appendingPathComponent("stability-recovery"))
        do {
            try refreshRecovery()
            let previous = recovery.stale(live: []).first?.1
            // 模拟暂时不能序列化的工作区，不需要启动 65 个进程。
            let marker = initial.marker
            initial.marker = 99
            var rejected = false
            do { try refreshRecovery() } catch { rejected = true }
            initial.marker = marker
            check(previous != nil && rejected && recovery.stale(live: []).first?.1.paneCount == 1, "快照生成失败时保留上次有效文件")
            initial.rename(to: "恢复更新")
            try refreshRecovery()
            check(recovery.stale(live: []).first?.1.tabs.first?.title == "恢复更新", "布局恢复有效后自动继续写入快照")
            recovery.finish()
        } catch { check(false, "快照文件读写") }
        let beforePause = journal.entries.count
        t.send(txt: "print before_pause; cat\r")
        let started = await waitFor { t.pendingOutputBytes > 0 && t.hasForegroundJob }
        check(started, "主动暂停前，测试命令已有输出缓存")
        guard started else { finish() }
        pauseRecording(nil)
        check(recordingPaused && t.pendingOutputBytes == 0 && journal.entries.count == beforePause,
              "暂停立即丢弃进行中的记录和命令块缓存")
        t.send(txt: "during_pause\r")
        check(await waitFor { t.findNext("during_pause") } && t.pendingOutputBytes == 0, "暂停保留正常终端显示，但不积累命令块输出")
        t.send(txt: "\u{3}")
        guard await waitFor({ t.editLine == "" && !t.hasForegroundJob }) else { check(false, "前台程序退出回到提示符"); finish() }
        let during = makeNewTab(startingDirectory: dir)
        let fresh = during.focusedPane.terminal
        guard await waitFor({ fresh.editLine == "" }) else { check(false, "暂停时启动新终端"); finish() }
        fresh.send(txt: "print draft_private")
        // send() 会先置保护位；还需等 zsh 的行状态返回，不能把尚未刷新的一行当作已确认。
        check(await waitFor { fresh.hasDraft && fresh.editLine == nil } && !suggestions.isVisible,
              "暂停时新开的终端也只保留是否有输入的状态")
        check(cancelling { requestCloseTab(during) } && tabs.contains(during), "暂停期间仍会保护未提交内容")
        pauseRecording(nil)
        fresh.send(txt: "\r")
        check(await waitFor { fresh.editLine == "" } && journal.entries.count == beforePause,
              "在暂停期间输入、恢复后才按回车的命令不补记")
        fresh.send(txt: "print now_visible\r")
        check(await waitFor { journal.entries.first?.output == "now_visible\n" }, "下一条新命令恢复正常记录")
        close(tab: during)
        var delivered = [String]()
        let parser = ShellStream(channel: "debug") { event, _ in
            if case .begin(let command, _, _) = event { delivered.append(command) }
        }
        let header = "\u{1b}]777;debug;"
        let firstPart = parser.scan(Array(("A" + header + "B/\tprint hidden").utf8)[...])
        parser.setRecordingPaused(true, generation: 1)
        let secondPart = parser.scan(Array("more\u{7}B".utf8)[...])
        parser.setRecordingPaused(false, generation: 2)
        let thirdPart = parser.scan(Array((header + "B/\tprint visible\u{7}C").utf8)[...])
        check(delivered == ["print visible"] && String(decoding: firstPart + secondPart + thirdPart, as: UTF8.self) == "ABC",
              "切换暂停时分包的命令标记不泄露到屏幕或新记录")
        check(!FileManager.default.fileExists(atPath: pausePath), "恢复后移除本次实例的暂停标记")
        let grouped = (0..<20).map { _ in makeNewTab(startingDirectory: dir) }
        let isolated = await waitFor { grouped.allSatisfy { $0.focusedPane.terminal.editLine == "" } }
        let pids = grouped.compactMap { $0.focusedPane.terminal.shellProcess?.shellPid }.filter { $0 > 0 }
        check(isolated && Set(pids).count == 20, "20 个独立 zsh 同时就绪，进程互不复用")
        guard isolated else { finish() }
        let channels = Set(grouped.map { $0.focusedPane.terminal.channel })
        for (i, tab) in grouped.enumerated() {
            tab.focusedPane.terminal.send(txt: "print -r -- batch_\(i)_start; /usr/bin/seq 1 8000; print -r -- batch_\(i)_end\r")
        }
        let completed = await waitFor {
            grouped.enumerated().allSatisfy { i, tab in
                let id = tab.focusedPane.terminal.channel
                let entry = journal.entries.first(where: { $0.channel == id })
                return entry?.status == 0 && entry?.output?.hasPrefix("batch_\(i)_start\n1\n") == true &&
                       entry?.output?.hasSuffix("8000\nbatch_\(i)_end\n") == true && tab.focusedPane.terminal.editLine == ""
            }
        }
        check(completed, "20 个终端并行输出 16 万行，逐一核对首尾和接收窗格")
        guard completed else { finish() }
        let heavy = grouped[0].focusedPane.terminal
        heavy.send(txt: "/usr/bin/seq 1 60000\r")
        check(await waitFor { journal.entries.contains { $0.channel == heavy.channel && $0.status == 0 && $0.truncated && ($0.output?.utf8.count ?? Int.max) <= ShellStream.limit } },
              "大量日志超出 256 KiB 时命令块标明截断，终端继续接收输出")
        heavy.send(txt: "print still_responsive\r")
        check(await waitFor { journal.entries.first?.output == "still_responsive\n" }, "大量输出后同一 Shell 仍可执行下一条命令")
        activate(tab: initial)
        for tab in grouped { close(tab: tab) }
        check(await waitFor { pids.allSatisfy { getpgid($0) == -1 && errno == ESRCH } }, "关闭测试组后 20 个测试子进程全部退出")
        check(!journal.entries.contains { channels.contains($0.channel) && $0.output != nil } &&
              tabs.count == 1 && activeTab === initial && t.shellProcess?.shellPid == pid && window.firstResponder === t,
              "清理全部测试输出，不影响原会话、输入焦点和进程")
        finish()
    }
}
#endif
