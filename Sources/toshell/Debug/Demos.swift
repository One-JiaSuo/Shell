import Cocoa
import SwiftTerm
import TerminalCore

#if DEBUG
extension TerminalTab {
    func runTerminalDemos() {
        if ProcessInfo.processInfo.environment["TOSHELL_SELFTEST"] == "1" {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
                self?.focusedPane.terminal.send(txt: "echo __TOSHELL_SELFTEST_OK__ > \"${TMPDIR:-/tmp}/toshell-selftest.txt\"\r")
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) {
                NSApp.terminate(nil)
            }
        }
        if ProcessInfo.processInfo.environment["TOSHELL_LINK_DEMO"] == "1" {
            if let sink = ProcessInfo.processInfo.environment["TOSHELL_LINK_SINK"] {
                try? FileManager.default.removeItem(atPath: sink)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) { [weak self] in
                guard let view = self?.focusedPane.terminal else { return }
                let oscPath = (ProcessInfo.processInfo.environment["TMPDIR"] ?? "/tmp") + "/toshell-link-osc8.txt"
                try? FileManager.default.removeItem(atPath: oscPath)
                view.osc8ProbeToken = view.observeOscEvents(codes: [8]) { event in
                    let payload = String(decoding: event.payload, as: UTF8.self)
                    let line = "code=\(event.code) payload=\(payload) row=\(event.cursor.row) col=\(event.cursor.col)\n"
                    if let h = FileHandle(forWritingAtPath: oscPath) {
                        h.seekToEndOfFile()
                        h.write(Data(line.utf8))
                        try? h.close()
                    } else {
                        try? line.write(toFile: oscPath, atomically: true, encoding: .utf8)
                    }
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
                self?.focusedPane.terminal.send(txt: "echo https://www.baidu.com\r")
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.4) { [weak self] in
                self?.focusedPane.terminal.debugSimulateDoubleClickScan()
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 3.2) { [weak self] in
                guard let view = self?.focusedPane.terminal else { return }
                let stylePath = (ProcessInfo.processInfo.environment["TMPDIR"] ?? "/tmp") + "/toshell-link-style.txt"
                let dump = view.debugProbeLinkStyleDump() + LinkTerminalView.debugHeadlessCellProbe()
                try? dump.write(toFile: stylePath, atomically: true, encoding: .utf8)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) {
                NSApp.terminate(nil)
            }
        }
    }
}

extension App {
    func runAppDemos() {
        if ProcessInfo.processInfo.environment["TOSHELL_STABILITY_TEST"] == "1" {
            Task { @MainActor in await self.runStabilityChecks() }
            return
        }
        if ProcessInfo.processInfo.environment["TOSHELL_RELEASE_TEST"] == "1" {
            Task { @MainActor in await self.runReleaseChecks() }
            return
        }
        if ProcessInfo.processInfo.environment["TOSHELL_COMMAND_TEST"] == "1" {
            Task { @MainActor in await self.runCommandChecks() }
            return
        }
        if ProcessInfo.processInfo.environment["TOSHELL_INTERACTION_TEST"] == "1" {
            Task { @MainActor in await self.runInteractionChecks() }
            return
        }
        if ProcessInfo.processInfo.environment["TOSHELL_WORKSPACE_TEST"] == "1" {
            runWorkspaceChecks()
            return
        }
        if ProcessInfo.processInfo.environment["TOSHELL_OPEN_SETTINGS"] == "1" {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in
                guard let self else { return }
                self.showSettingsAction(nil)
            }
        }
        if let demo = ProcessInfo.processInfo.environment["TOSHELL_SPLIT_DEMO"] {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
                guard let self, let tab = self.activeTab else { return }
                switch demo {
                case "h": tab.split(true)
                case "h3":
                    tab.split(true)
                    tab.split(true)
                case "v": tab.split(false)
                case "v3":
                    tab.split(false)
                    tab.split(false)
                case "both":
                    tab.split(true)
                    tab.split(false)
                case "focus":
                    tab.split(true)
                    tab.split(false)
                    tab.focusAdjacent(.left)
                case "close":
                    tab.split(true)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak tab] in
                        tab?.closeFocusedPane()
                    }
                case "close3":
                    tab.split(true)
                    tab.split(true)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak tab] in
                        tab?.closeFocusedPane()
                    }
                case "probe":
                    tab.split(false)
                    tab.split(false)
                    for (i, p) in tab.panes.enumerated() {
                        p.terminal.send(txt: "echo PANE_\(i)\r")
                    }
                case "probeh":
                    tab.split(true)
                    tab.split(true)
                    for (i, p) in tab.panes.enumerated() {
                        p.terminal.send(txt: "echo PANE_\(i)\r")
                    }
                default: break
                }
            }
        }
        if ProcessInfo.processInfo.environment["TOSHELL_RENAME_DEMO"] == "1" {
            runRenameDemo()
        }
    }

    // 无头验证：走真实 field editor（beginRenaming → 键入 → 回车），再测清空回退与 Esc 取消
    private func runRenameDemo() {
        let path = (ProcessInfo.processInfo.environment["TMPDIR"] ?? "/tmp") + "/toshell-rename-demo.txt"
        var log = ""
        func typeIntoEditor(_ text: String, selectAll: Bool = true) {
            guard let editor = window.firstResponder as? NSTextView else { return }
            if selectAll { editor.selectAll(nil) }
            editor.insertText(text, replacementRange: editor.selectedRange())
            editor.insertNewline(nil)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
            guard let self, let tab = self.activeTab else { return }
            tab.row.beginRenaming()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                guard let self else { return }
                typeIntoEditor("my-tab")
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
                    guard let self else { return }
                    log += "STEP1 customTitle=\(tab.customTitle ?? "nil") row=\(tab.row.debugTitle) win=\(self.window.title)\n"
                    try? log.write(toFile: path, atomically: true, encoding: .utf8)
                    tab.row.beginRenaming()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                        guard let self else { return }
                        typeIntoEditor("")
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
                            guard let self else { return }
                            log += "STEP2 customTitle=\(tab.customTitle ?? "nil") row=\(tab.row.debugTitle) win=\(self.window.title)\n"
                            try? log.write(toFile: path, atomically: true, encoding: .utf8)
                            tab.row.beginRenaming()
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                                guard let self else { return }
                                if let editor = self.window.firstResponder as? NSTextView {
                                    editor.selectAll(nil)
                                    editor.insertText("zzz", replacementRange: editor.selectedRange())
                                    tab.row.debugSimulateEscape()
                                }
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
                                    guard let self else { return }
                                    log += "STEP3 customTitle=\(tab.customTitle ?? "nil") row=\(tab.row.debugTitle) win=\(self.window.title)\n"
                                    try? log.write(toFile: path, atomically: true, encoding: .utf8)
                                    NSApp.terminate(nil)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
#endif
