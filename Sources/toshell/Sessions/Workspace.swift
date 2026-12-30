import Cocoa

indirect enum SavedPane: Codable {
    case shell(String, Bool, nickname: String?, number: Int?)
    case split(Bool, CGFloat, SavedPane, SavedPane)

    var firstDirectory: String {
        switch self {
        case .shell(let directory, _, _, _): return directory
        case .split(_, _, let first, _): return first.firstDirectory
        }
    }
    var count: Int {
        switch self {
        case .shell: return 1
        case .split(_, _, let first, let second): return first.count + second.count
        }
    }
}

struct SavedTab: Codable {
    let title: String?
    let group: String?
    let marker: Int
    let pinned: Bool
    let tree: SavedPane
    let collapsed: Bool?
}

struct Workspace: Codable {
    static let maximum = 64
    let tabs: [SavedTab]
    let selected: Int

    var paneCount: Int { tabs.reduce(0) { $0 + $1.tree.count } }
    var valid: Bool {
        guard tabs.indices.contains(selected), tabs.count <= Self.maximum, paneCount <= Self.maximum else { return false }
        func check(_ tree: SavedPane) -> Bool {
            switch tree {
            case .shell(let path, _, _, _): return path.hasPrefix("/") && !path.utf8.contains(0)
            case .split(_, let ratio, let a, let b): return (0...1).contains(ratio) && check(a) && check(b)
            }
        }
        return tabs.allSatisfy { (0...4).contains($0.marker) && check($0.tree) }
    }
    static func decode(_ data: Data?) -> Workspace? {
        guard let data, data.count <= 2_000_000, let result = try? JSONDecoder().decode(Self.self, from: data), result.valid else { return nil }
        return result
    }
}

// 每个运行实例写独立的原子快照，避免把另一个仍在运行的窗口误判成异常退出。
struct LayoutRecovery {
    let folder: URL
    let pid: Int32
    private var file: URL { folder.appendingPathComponent("layout-\(pid).json") }
    private var last: Data?
    init(folder: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("dev.toshell.app/Recovery", isDirectory: true), pid: Int32 = getpid()) {
        self.folder = folder
        self.pid = pid
    }
    mutating func write(_ state: Workspace) throws {
        guard state.valid else { throw CocoaError(.coderInvalidValue) }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let data = try encoder.encode(state)
        guard data.count <= 2_000_000 else { throw CocoaError(.fileReadTooLarge) }
        guard data != last else { return }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try data.write(to: file, options: .atomic)
        last = data
    }
    mutating func finish() {
        try? FileManager.default.removeItem(at: file)
        last = nil
    }
    func stale(live: Set<Int32>) -> [(URL, Workspace)] {
        let urls = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey, .isRegularFileKey, .fileSizeKey])) ?? []
        var records = [(URL, Workspace, Date)]()
        for url in urls where url.pathExtension == "json" {
            let name = url.deletingPathExtension().lastPathComponent
            guard name.hasPrefix("layout-"), let owner = Int32(name.dropFirst(7)), !live.contains(owner),
                  let meta = try? url.resourceValues(forKeys: [.contentModificationDateKey, .isRegularFileKey, .fileSizeKey]),
                  meta.isRegularFile == true, (meta.fileSize ?? Int.max) <= 2_000_000,
                  let layout = Workspace.decode(try? Data(contentsOf: url)) else { continue }
            records.append((url, layout, meta.contentModificationDate ?? .distantPast))
        }
        return records.sorted { $0.2 > $1.2 }.map { ($0.0, $0.1) }
    }
}

extension App {
    private var canPersistWorkspace: Bool {
        #if DEBUG
        if ProcessInfo.processInfo.environment["TOSHELL_NO_ACTIVATE"] == "1" { return false }
        #endif
        return UserDefaults.standard.bool(forKey: "restoreLayout")
    }

    func snapshotWorkspace() -> Workspace? {
        let local = tabs.filter { !$0.panes.contains(where: { $0.remote != nil }) }
        guard local.reduce(0, { $0 + $1.panes.count }) <= Workspace.maximum else { return nil }
        let state = Workspace(tabs: local.compactMap { $0.snapshot() }, selected: local.firstIndex(where: { $0 === activeTab }) ?? 0)
        return state.tabs.count == local.count && state.valid ? state : nil
    }

    func checkpoint() {
        guard canPersistWorkspace else { return }
        do {
            try refreshRecovery()
            recoveryWarning = false
        } catch {
            if !recoveryWarning {
                root.toast(localPaneCount > Workspace.maximum ? "超过 64 个本地窗格，已暂停更新并保留上次快照" : "快照未更新，已保留上次有效布局")
            }
            recoveryWarning = true
        }
    }

    var localPaneCount: Int {
        tabs.reduce(0) { count, tab in count + tab.panes.filter { $0.remote == nil }.count }
    }

    func refreshRecovery() throws {
        // 仅主动清空本地工作区时删除。超限或布局切换中拿不到完整树，不等于用户清空了会话。
        guard localPaneCount > 0 else { recovery.finish(); return }
        guard let state = snapshotWorkspace() else { throw CocoaError(.coderInvalidValue) }
        try recovery.write(state)
    }

    private var otherInstances: Set<Int32> {
        Set(NSRunningApplication.runningApplications(withBundleIdentifier: "dev.toshell.app").map(\.processIdentifier)).subtracting([getpid()])
    }

    func forgetWorkspace() {
        UserDefaults.standard.removeObject(forKey: "workspace03")
        UserDefaults.standard.removeObject(forKey: "workspace10")
        recovery.finish()
        for (file, _) in recovery.stale(live: otherInstances) { try? FileManager.default.removeItem(at: file) }
    }

    func saveWorkspace() {
        guard canPersistWorkspace else { return }
        let defaults = UserDefaults.standard
        if localPaneCount == 0 { defaults.removeObject(forKey: "workspace10") }
        else if let state = snapshotWorkspace(), let data = try? JSONEncoder().encode(state), data.count <= 2_000_000 {
            defaults.set(data, forKey: "workspace10")
        } else { return }
        defaults.removeObject(forKey: "workspace03")
        recovery.finish()
    }

    func restoreWorkspace() -> Bool {
        guard canPersistWorkspace, !NSEvent.modifierFlags.contains(.shift) else { return false }
        let defaults = UserDefaults.standard
        let interrupted = recovery.stale(live: otherInstances).first
        guard let state = interrupted?.1 ?? Workspace.decode(defaults.data(forKey: "workspace10"))
                ?? Workspace.decode(defaults.data(forKey: "workspace03")) else { return false }
        let count = state.paneCount
        if count > 12 || interrupted != nil {
            let question = NSAlert()
            question.messageText = interrupted == nil ? "恢复上次的 \(count) 个终端窗格？" : "检测到未正常退出的窗口，恢复 \(count) 个窗格？"
            question.informativeText = "每个窗格都会启动新的登录 Shell。也可以只打开一个空白标签。"
            question.addButton(withTitle: interrupted == nil ? "只打开空白标签" : "丢弃快照，打开空白标签")
            question.addButton(withTitle: "全部恢复")
            guard question.runModal() == .alertSecondButtonReturn else {
                if let file = interrupted?.0 { try? FileManager.default.removeItem(at: file) }
                return false
            }
        }
        guard appendWorkspace(state) else { return false }
        if let file = interrupted?.0 { try? FileManager.default.removeItem(at: file) }
        return true
    }

    @discardableResult
    func appendWorkspace(_ state: Workspace) -> Bool {
        guard state.valid, canAppend(state) else { return false }
        var opened = [TerminalTab]()
        for saved in state.tabs {
            let tab = makeNewTab(startingDirectory: saved.tree.firstDirectory)
            tab.restore(saved)
            opened.append(tab)
        }
        tabs = tabs.filter(\.pinned) + tabs.filter { !$0.pinned }
        reorderRows()
        activate(tab: opened[state.selected])
        return true
    }

    func canAppend(_ state: Workspace) -> Bool {
        localPaneCount + state.paneCount <= Workspace.maximum
    }
}
