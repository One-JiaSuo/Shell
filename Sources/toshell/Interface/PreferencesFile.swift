import Cocoa
import UniformTypeIdentifiers

/// 只迁移声明过的界面与交互选项，不传递命令、目录、收藏和隐私授权。
struct PreferencesFile: Codable {
    let version: Int
    let flags: [String: Bool]
    let numbers: [String: Double]
    let strings: [String: String]
    private static let boolKeys: Set<String> = ["fullPaths", "compactTabs", "autoCollapse", "inheritDirectory",
        "taskNotifications", "showPaneTitles", "optionAsMeta", "spaceAfterPaths", "autoSuggest", "inlineBlocks"]
    private static let ranges: [String: ClosedRange<Double>] = ["fontSize":9...32, "opacity":0.55...1,
        "sidebarWidth":172...380, "cursorIndex":0...5, "lineSpacing":1...1.5, "commandKey":0...2,
        "splitDirection":0...1, "splitFocus":0...1, "splitDirectory":0...1, "inactiveDim":0...2,
        "scrollbackLines":500...50000, "panePadding":4...22]
    private static let choices = ["theme":["warp", "black", "system", "light"], "fontName":["Hack", "系统等宽", "Menlo"]]
    init(_ defaults: UserDefaults) {
        version = 1
        flags = Dictionary(uniqueKeysWithValues: Self.boolKeys.map { ($0, defaults.bool(forKey: $0)) })
        numbers = Self.ranges.reduce(into: [:]) { result, pair in
            let key = pair.key
            let value = defaults.double(forKey: key)
            if pair.value.contains(value) { result[key] = value }
        }
        strings = ["theme":defaults.string(forKey: "theme") ?? "warp", "fontName":defaults.string(forKey: "fontName") ?? "Hack"]
    }
    static func decode(_ data: Data) -> Self? {
        guard data.count <= 32768, let file = try? JSONDecoder().decode(Self.self, from: data), file.version == 1,
              Set(file.flags.keys).isSubset(of: boolKeys),
              file.strings.allSatisfy({ choices[$0.key]?.contains($0.value) == true }) else { return nil }
        for (key, value) in file.numbers {
            guard ranges[key]?.contains(value) == true else { return nil }
            if key != "opacity" && key != "lineSpacing" && value != value.rounded() { return nil }
            if key == "scrollbackLines" && ![500,2000,5000,10000,50000].contains(Int(value)) { return nil }
            if key == "panePadding" && ![4,9,15,22].contains(Int(value)) { return nil }
        }
        return file
    }
    func apply(to defaults: UserDefaults) {
        for (key, value) in flags { defaults.set(value, forKey: key) }
        for (key, value) in numbers { defaults.set(value, forKey: key) }
        for (key, value) in strings { defaults.set(value, forKey: key) }
    }
}

extension App {
    @objc func exportPreferences(_ sender: Any?) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "toshell-偏好设置.json"
        panel.allowedContentTypes = [.json]
        panel.message = "只导出外观、终端和操作偏好，不含隐私选项、历史、目录或项目。"
        panel.beginSheetModal(for: window) { [weak self] result in
            guard result == .OK, let url = panel.url else { return }
            do {
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
                try encoder.encode(PreferencesFile(.standard)).write(to: url, options: .atomic)
                self?.root.toast("已导出偏好设置")
            } catch { self?.root.toast("导出失败，请检查保存位置") }
        }
    }
    @objc func importPreferences(_ sender: Any?) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.message = "选择由 toshell 导出的设置文件。不会更改当前终端、项目、历史或隐私授权。"
        panel.prompt = "导入并应用"
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self, result == .OK, let url = panel.url else { return }
            guard let meta = try? url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]),
                  meta.isRegularFile == true, (meta.fileSize ?? Int.max) <= 32768,
                  let data = try? Data(contentsOf: url), let prefs = PreferencesFile.decode(data) else {
                self.root.toast("不支持的设置文件，未作更改")
                return
            }
            prefs.apply(to: .standard)
            self.applyImportedSettings()
            self.root.toast("已应用偏好设置，回滚上限仅影响新终端")
        }
    }
}
