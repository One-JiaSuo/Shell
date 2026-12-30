import Foundation

@MainActor
final class CommandJournal {
    struct Entry: Codable {
        let id: UUID
        let channel: UUID
        let command: String
        let directory: String
        let date: Date
        var status: Int?
        var duration: TimeInterval?
        var output: String?
        var truncated = false

        // 即使启用了跨启动历史记录，输出也只在本次运行的内存里保留。
        enum CodingKeys: String, CodingKey { case id, channel, command, directory, date, status, duration }

        var result: String {
            guard let status, let duration else { return "运行中" }
            let time = duration < 1 ? String(format: "%.0f ms", duration * 1000) : String(format: "%.2f s", duration)
            return (status == 0 ? "成功" : "失败 \(status)") + " · " + time
        }
    }

    private(set) var entries: [Entry] = []
    private(set) var favorites: [Entry] = []
    var changed: (() -> Void)?
    var refreshInline: (() -> Void)?
    private func notify() { changed?(); refreshInline?() }
    private let defaults = UserDefaults.standard

    init() {
        if defaults.bool(forKey: "rememberCommands") { entries = load("shellHistory") }
        favorites = load("shellFavorites")
    }

    private func load(_ key: String) -> [Entry] {
        guard let data = defaults.data(forKey: key), let records = try? JSONDecoder().decode([Entry].self, from: data) else { return [] }
        return records.filter { $0.status != nil && !$0.command.isEmpty && !ShellStream.privateInput($0.command) }
    }

    func begin(_ channel: UUID, command: String, directory: String, at date: Date) {
        guard !ShellStream.privateInput(command), !command.isEmpty else { return }
        entries.insert(Entry(id: UUID(), channel: channel, command: command, directory: directory, date: date), at: 0)
        notify()
    }

    func discardPending() {
        entries.removeAll { $0.status == nil }
        notify()
    }

    func finish(_ channel: UUID, status: Int, duration: TimeInterval, output: String, truncated: Bool) {
        guard let index = entries.firstIndex(where: { $0.channel == channel && $0.status == nil }) else { return }
        entries[index].status = status
        entries[index].duration = duration
        entries[index].output = output
        entries[index].truncated = truncated
        var budget = 8 * 1024 * 1024
        for i in entries.indices {
            budget -= entries[i].output?.utf8.count ?? 0
            if budget < 0 { entries[i].output = nil }
        }
        while entries.count > 500, let i = entries.lastIndex(where: { $0.status != nil }) { entries.remove(at: i) }
        saveHistory()
        notify()
    }

    func detach(_ channel: UUID) {
        entries.removeAll { $0.channel == channel && $0.status == nil }
        for i in entries.indices where entries[i].channel == channel { entries[i].output = nil }
        notify()
    }

    func saveHistory() {
        if defaults.bool(forKey: "rememberCommands") {
            defaults.set(try? JSONEncoder().encode(Array(entries.filter { $0.status != nil }.prefix(200))), forKey: "shellHistory")
        } else { defaults.removeObject(forKey: "shellHistory") }
    }

    func isFavorite(_ entry: Entry) -> Bool { favorites.contains { $0.command == entry.command } }

    func toggleFavorite(_ entry: Entry) {
        guard entry.status != nil else { return }
        if isFavorite(entry) { favorites.removeAll { $0.command == entry.command } }
        else {
            var item = entry
            item.output = nil
            favorites.insert(item, at: 0)
        }
        defaults.set(try? JSONEncoder().encode(favorites), forKey: "shellFavorites")
        notify()
    }

    func clear() {
        entries.removeAll()
        defaults.removeObject(forKey: "shellHistory")
        notify()
    }
}
