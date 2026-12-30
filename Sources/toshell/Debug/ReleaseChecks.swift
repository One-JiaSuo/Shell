#if DEBUG
import Cocoa
import SwiftTerm

extension App {
    func runReleaseChecks() async {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["ZDOTDIR"], dir + "/" == env["TMPDIR"], env["TOSHELL_NO_ACTIVATE"] == "1",
              env["SHELL"] == "/bin/zsh", ProcessInfo.processInfo.processName.hasPrefix("toshell-check-") else { exit(2) }
        var failures = 0, count = 0
        func check(_ ok: Bool, _ why: String) {
            print((ok ? "通过：" : "失败：") + why)
            count += 1
            if !ok { failures += 1 }
            fflush(stdout)
        }
        func settle(_ ms: Int) async { try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000) }
        func finish() -> Never {
            print("本地版验收：\(count) 项，\(failures) 项失败")
            tabs.forEach { $0.terminateAll() }
            fflush(stdout)
            exit(failures == 0 ? 0 : 1)
        }
        let local = URL(fileURLWithPath: dir, isDirectory: true).appendingPathComponent("验收项目", isDirectory: true)
        let sub = local.appendingPathComponent("src", isDirectory: true)
        let package = local.appendingPathComponent("package.json")
        do {
            try FileManager.default.createDirectory(at: sub, withIntermediateDirectories: true)
            try #"{"scripts":{"start:ui":"print SECRET_BODY","demo":"echo demo","bad;cmd":"invalid","--help":"invalid"}}"#.write(to: package, atomically: true, encoding: .utf8)
        } catch { check(false,"建立项目样本"); finish() }
        let scripts = CommandSuggestion.matches("npm run ", directory: sub.path, recent: [])
        check(scripts.map(\.command) == ["npm run demo", "npm run start:ui"], "读取上级项目真实脚本，不建议不存在的脚本或附加参数")
        check(CommandSuggestion.matches("pnpm run st", directory: sub.path, recent: []).first?.command == "pnpm run start:ui", "按前缀补全带冒号的项目脚本")
        try? "invalid".write(to: package, atomically: true, encoding: .utf8)
        check(CommandSuggestion.matches("npm run ", directory: sub.path, recent: []).isEmpty, "项目清单损坏时安全退出，不执行脚本")
        let tab = makeNewTab(startingDirectory: local.path)
        tab.rename(to: "设计系统")
        let first = tab.focusedPane!
        let t = first.terminal
        await settle(450)
        let pid = t.shellProcess?.shellPid
        t.send(txt: "false\rprint -r -- '组件库预览就绪'\r")
        await settle(410)
        let bar = root.inlineBlocks
        window.layoutIfNeeded()
        check(!bar.isHidden && bar.current?.status == 0 && bar.current?.output == "组件库预览就绪\n", "最新命令在终端下方显示，状态和输出匹配")
        bar.older()
        check(bar.current?.status == 1, "无需离开主窗口即可回看失败命令")
        bar.newer()
        bar.toggle()
        window.layoutIfNeeded()
        await settle(230)
        check(bar.expanded && bar.frame.height > 100 && root.contentHost.frame.maxY <= bar.frame.minY && window.firstResponder === t,
              "展开输出不覆盖终端、不抢走输入焦点")
        if let shot = CGWindowListCreateImage(.null,.optionIncludingWindow,CGWindowID(window.windowNumber),[.boundsIgnoreFraming,.nominalResolution]) {
            try? NSBitmapImageRep(cgImage: shot).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir + "/inline.png"))
        }
        bar.toggle()
        toggleInline(nil)
        window.layoutIfNeeded()
        check(bar.isHidden && bar.frame.height == 0 && pid == t.shellProcess?.shellPid, "关闭内嵌条释放全部空间，原进程不变")
        toggleInline(nil)
        let n = journal.entries.count
        pauseRecording(nil)
        t.send(txt: "print no_record\rgit ch")
        await settle(350)
        check(recordingPaused && journal.entries.count == n && !suggestions.isVisible && bar.isHidden, "暂停时无新增记录、无候选、隐藏内嵌内容")
        t.send(txt: "\u{15}")
        await settle(90)
        pauseRecording(nil)
        t.send(txt: "print again\r")
        await settle(300)
        check(bar.current?.command == "print again" && journal.entries.count == n + 1, "恢复记录不会补记暂停期间的输入")
        tab.split(true)
        tab.focusedPane.rename("构建日志")
        await settle(420)
        check(bar.isHidden && tab.focusedPane !== first, "新窗格不展示旧窗格的命令")
        let saved = tab.snapshot()!
        let state = Workspace(tabs: [saved], selected: 0)
        check(state.valid && state.paneCount == 2 && projects.store("示例", state), "完整保存双窗格项目")
        let oldCount = tabs.count
        guard let stored = projects.projects.first?.workspace else { check(false, "加载已保存的布局"); finish() }
        check(appendWorkspace(stored) && tabs.count == oldCount + 1 && activeTab?.panes.count == 2 && activeTab?.focusedPane.name == "构建日志" && activeTab?.customTitle == "设计系统",
              "追加项目保留活动窗格、名称和布局")
        check(t.shellProcess?.shellPid == pid && t.shellProcess?.running == true && bar.isHidden, "打开项目不影响旧进程，不重放已执行的命令")
        check(projects.store("示例", nil) && projects.projects.isEmpty && tabs.count == oldCount + 1, "移除项目不会关闭会话")
        let bad = Workspace(tabs: [saved], selected: 3)
        check(!appendWorkspace(bad) && !projects.store("无效", bad) && tabs.count == oldCount + 1, "错误布局不会产生残缺会话")
        let legacy = Data(#"{"selected":0,"tabs":[{"title":"旧会话","marker":0,"pinned":false,"tree":{"shell":{"_0":"/","_1":true}}}]}"#.utf8)
        check(Workspace.decode(legacy)?.tabs.first?.title == "旧会话" && Workspace.decode(Data([0x7b])) == nil, "兼容旧快照并拒绝截断数据")
        let folder = local.appendingPathComponent("recovery", isDirectory: true)
        var crashed = LayoutRecovery(folder: folder, pid: 101)
        var live = LayoutRecovery(folder: folder, pid: 102)
        do {
            try crashed.write(state)
            try live.write(state)
            let pending = live.stale(live: [102])
            check(pending.count == 1 && pending.first?.1.paneCount == 2 && pending.first?.0.lastPathComponent == "layout-101.json", "异常快照与其他运行实例严格分离")
            guard let file = pending.first?.0 else { finish() }
            let raw = try String(contentsOf: file, encoding: .utf8)
            check(!raw.contains("print again") && !raw.contains("no_record"), "恢复文件不包含命令或输出")
            crashed.finish()
            check(live.stale(live: [102]).isEmpty, "正常退出清理对应实例的恢复文件")
            live.finish()
        } catch { check(false, "快照落盘和读取") }
        let domain = "toshell-test-" + UUID().uuidString
        let isolated = UserDefaults(suiteName: domain)!
        isolated.set(18,forKey:"fontSize")
        isolated.set("不要导出",forKey:"shellHistory")
        isolated.set(true,forKey:"rememberCommands")
        let encoded = try! JSONEncoder().encode(PreferencesFile(isolated))
        let exported = String(decoding: encoded, as: UTF8.self)
        isolated.set(12,forKey:"fontSize")
        PreferencesFile.decode(encoded)?.apply(to: isolated)
        check(!exported.contains("不要导出") && !exported.contains("rememberCommands") && isolated.integer(forKey:"fontSize") == 18, "偏好往返不包含历史或隐私授权")
        let unexpected = Data(#"{"version":1,"flags":{"rememberCommands":true},"numbers":{},"strings":{}}"#.utf8)
        check(PreferencesFile.decode(unexpected) == nil, "不允许导入文件启用历史落盘")
        isolated.removePersistentDomain(forName: domain)
        let profile = Connection(name: "示例", address: "user@sample.invalid", port: 2222)
        check(profile.arguments(sftp:false) == ["-p","2222","user@sample.invalid"] && profile.arguments(sftp:true) == ["-P","2222","user@sample.invalid"], "SSH、SFTP 参数使用各自端口选项，不连接网络")
        check(!Connection(name:"错误", address:"-invalid",port:nil).valid && !Connection(name:"示例",address:"example.invalid",port:70000).valid, "拒绝无效的服务器地址和端口")
        let localCount = snapshotWorkspace()?.tabs.count
        let probe = makeNewTab(startingDirectory: dir, remote: ("/bin/cat", []))
        await settle(240)
        check(probe.focusedPane.terminal.hasForegroundJob && snapshotWorkspace()?.tabs.count == localCount,
              "用本机替身验证远程标签关闭保护及自动恢复排除")
        close(tab: probe)
        finish()
    }
}
#endif
