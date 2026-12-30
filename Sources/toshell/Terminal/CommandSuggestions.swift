import Foundation
import TerminalCore

struct CommandSuggestion: Sendable {
    let command: String
    let detail: String

    private static let common: [(String, String)] = [
        ("git status", "查看工作区状态"), ("git checkout", "切换分支或还原文件"),
        ("git cherry-pick", "应用指定提交"), ("git check-ignore", "检查忽略规则"),
        ("git switch", "切换分支"), ("git branch", "列出本地分支"), ("git diff", "查看修改"),
        ("git log --oneline", "精简提交记录"), ("git add", "暂存文件"), ("git commit", "提交暂存内容"),
        ("git fetch", "获取远程更新"), ("git pull", "拉取并整合更新"), ("git push", "推送提交"),
        ("npm run dev", "启动开发服务"), ("npm run build", "构建项目"), ("npm test", "运行测试"),
        ("npm install", "安装依赖"), ("pnpm install", "安装依赖"), ("pnpm dev", "启动开发服务"),
        ("docker ps", "查看运行中的容器"), ("docker compose up", "启动服务"), ("docker logs", "查看容器日志"),
        ("swift build", "构建 Swift 项目"), ("swift run", "运行 Swift 项目"), ("swift test", "运行测试"),
        ("git status --short", "精简状态"), ("git log --graph", "图形化提交关系"), ("git diff --staged", "查看暂存改动"),
        ("docker ps -a", "列出全部容器"), ("docker compose logs", "查看服务日志"), ("docker compose ps", "查看项目容器"),
        ("brew list", "查看本机软件包"), ("brew info", "查看包信息"), ("brew search", "搜索软件包"),
        ("python3 -m venv .venv", "创建虚拟环境"), ("ls -la", "查看目录详情"), ("pwd", "显示当前目录")
    ]

    static func matches(_ prefix: String, directory: String?, recent: [CommandSuggestion]) -> [CommandSuggestion] {
        guard prefix.count >= 2, !ShellStream.privateInput(prefix) else { return [] }
        var results = [CommandSuggestion]()
        var seen: Set<String> = [prefix]
        func add(_ command: String, _ detail: String) {
            guard results.count < 5, command.hasPrefix(prefix), seen.insert(command).inserted,
                  !ShellStream.privateInput(command) else { return }
            results.append(CommandSuggestion(command: command, detail: detail))
        }
        for item in recent.prefix(2) { add(item.command, item.detail) }
        var scripts: Set<String>?
        if let directory {
            let root = URL(fileURLWithPath: directory, isDirectory: true)
            if let head = ["npm run ", "pnpm run ", "yarn run ", "bun run "].first(where: { prefix.hasPrefix($0) }),
               let names = projectScripts(root) {
                scripts = Set(names.map { head + $0 })
                for name in names { add(head + name, "项目脚本") }
            }
            if let head = ["git switch ", "git checkout ", "git merge "].first(where: { prefix.hasPrefix($0) }) {
                for name in branches(root) where name.hasPrefix(prefix.dropFirst(head.count)) {
                    add(head + name, "本地分支")
                }
            } else if let head = ["cd ", "ls ", "cat ", "open ", "less ", "tail ", "head ", "git add "].first(where: { prefix.hasPrefix($0) }) {
                let argument = String(prefix.dropFirst(head.count))
                for (path, isFolder) in paths(argument, root: root, foldersOnly: head == "cd ") {
                    add(head + path, isFolder ? "文件夹" : "文件")
                }
            }
        }
        for (command, detail) in common where scripts?.contains(command) ?? true { add(command, detail) }
        for item in recent.dropFirst(2) { add(item.command, item.detail) }
        return results
    }

    private static func literal(_ c: Character) -> Bool {
        c.isLetter || c.isNumber || "_-./".contains(c)
    }

    // 仅解析脚本名称，不运行包管理器，也不把脚本内容放进建议或命令历史。
    private static func projectScripts(_ root: URL) -> [String]? {
        var dir = root
        for _ in 0..<6 {
            let file = dir.appendingPathComponent("package.json")
            if let meta = try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .isSymbolicLinkKey]) {
                guard meta.isRegularFile == true, meta.isSymbolicLink != true, (meta.fileSize ?? Int.max) <= 524288,
                      let data = try? Data(contentsOf: file), let object = try? JSONSerialization.jsonObject(with: data) as? [String:Any]
                else { return [] }
                let scripts = object["scripts"] as? [String:Any] ?? [:]
                return scripts.keys.filter { name in
                    !name.isEmpty && name.count <= 128 && !name.hasPrefix("-") && scripts[name] is String &&
                        name.allSatisfy { literal($0) || $0 == ":" }
                }.sorted()
            }
            if dir.path == "/" || FileManager.default.fileExists(atPath: dir.appendingPathComponent(".git").path) { break }
            dir.deleteLastPathComponent()
        }
        return nil
    }

    // 只枚举一个目录，不把用户输入交给 Shell 解读。候选中的空格和元字符按字面量插入。
    private static func paths(_ argument: String, root: URL, foldersOnly: Bool) -> [(String, Bool)] {
        guard !argument.hasPrefix("-"), argument.allSatisfy(literal) else { return [] }
        let split = argument.lastIndex(of: "/").map { argument.index(after: $0) } ?? argument.startIndex
        let base = String(argument[..<split]), partial = argument[split...]
        let url = base.isEmpty ? root : URL(fileURLWithPath: base, isDirectory: true, relativeTo: root).absoluteURL
        guard let files = FileManager.default.enumerator(at: url, includingPropertiesForKeys: [.isDirectoryKey],
                options: [.skipsSubdirectoryDescendants]) else { return [] }
        var values: [(String, Bool)] = []
        for case let file as URL in files.prefix(1000) {
            let name = file.lastPathComponent
            guard name.hasPrefix(partial), !name.hasPrefix(".") || partial.hasPrefix("."),
                  !(base.isEmpty && name.hasPrefix("-")), !SessionPolicy.needsPasteReview(name) else { continue }
            let folder = (try? file.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
            if foldersOnly && !folder { continue }
            let escaped = name.map { literal($0) ? String($0) : "\\" + String($0) }.joined()
            values.append((base + escaped + (folder ? "/" : ""), folder))
            if values.count == 50 { break }
        }
        return values.sorted { $0.0 < $1.0 }
    }

    // 只读当前仓库的分支名，不启动 git，也不访问远端。
    private static func branches(_ root: URL) -> [String] {
        let git = root.appendingPathComponent(".git", isDirectory: true)
        let heads = git.appendingPathComponent("refs/heads", isDirectory: true)
        var names = Set<String>()
        if let files = FileManager.default.enumerator(at: heads, includingPropertiesForKeys: [.isRegularFileKey], options: [.skipsHiddenFiles]) {
            for case let url as URL in files.prefix(500) where (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true {
                names.insert(String(url.path.dropFirst(heads.path.count + 1)))
            }
        }
        let packed = git.appendingPathComponent("packed-refs")
        if (try? packed.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
           let handle = try? FileHandle(forReadingFrom: packed) {
            defer { try? handle.close() }
            if let bytes = try? handle.read(upToCount: 256 * 1024) {
                for line in String(decoding: bytes, as: UTF8.self).components(separatedBy: "\n").dropLast() {
                    if let range = line.range(of: " refs/heads/") { names.insert(String(line[range.upperBound...])) }
                }
            }
        }
        return names.filter { !$0.hasPrefix("-") && $0.allSatisfy(literal) && !$0.hasSuffix(".lock") }.sorted()
    }
}
