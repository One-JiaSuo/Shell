import Foundation
import TerminalCore

private func decorated(_ text: String, width: Int = 1) -> String {
    let parser = URLDecorator()
    let bytes = Array(text.utf8)
    var result: [UInt8] = []
    for i in stride(from: 0, to: bytes.count, by: width) {
        result += parser.scan(bytes[i..<min(i + width, bytes.count)])
    }
    return String(decoding: result + parser.flush(), as: UTF8.self)
}

func streamingLinks() {
    let esc = "\u{1b}"
    let url = "https://example.org/a_(b)"
    for width in [1, 2, 9, 512] {
        let actual = decorated("你好，(\(url)).", width: width)
        expect(actual == "你好，(\(esc)]8;;\(url)\(esc)\\\(url)\(esc)]8;;\(esc)\\).")
    }
    expect(LinkTarget.url("(\(url)).")?.absoluteString == url)
    expect(LinkTarget.url("www.example.org")?.scheme == "https")
    expect(LinkTarget.url("file:///tmp/file") == nil)
    expect(LinkTarget.url("https://") == nil)
}

func preservesApplicationOutput() {
    let osc = "\u{1b}]8;;https://example.org\u{7}https://example.net\u{1b}]8;;\u{7}"
    for s in [osc, "\u{1b}]0;https://example.org\u{7}", "\u{1b}[31m红\u{1b}[0m", "mywww.example.org", "ht", "https://" + String(repeating: "a", count: 5000)] {
        expect(decorated(s) == s)
    }
    expect(decorated("你 好 https://example.org").contains("\u{1b}]8;;"))
}

func searchAndPaste() {
    expect(SessionPolicy.matches("开发  APP", title: "开发环境", path: "/src/app"))
    expect(!SessionPolicy.matches("dev prod", title: "dev", path: "/src"))
    expect(!SessionPolicy.needsPasteReview("echo 你好"))
    expect(!SessionPolicy.PasteMode.smart.shouldAsk("hello"))
    expect(SessionPolicy.PasteMode.always.shouldAsk("hello"))
    expect(SessionPolicy.PasteMode.smart.shouldAsk("中文\r\n测试"))
    expect(!SessionPolicy.PasteMode.direct.shouldAsk("hello\nworld"))
    expect(SessionPolicy.canPasteText("中文\t输入\n下一行"))
    expect(!SessionPolicy.canPasteText("text\u{1b}[0m"))
    expect(!SessionPolicy.canPasteText(String(repeating: "测", count: 360000)))
    for s in ["ls\n", "\r", "a\tb", "\u{1b}[A", String(repeating: "x", count: 16385)] {
        expect(SessionPolicy.needsPasteReview(s))
    }
    expect(SessionPolicy.droppedPaths(["/tmp/完整路径/file name.txt"]) == "'/tmp/完整路径/file name.txt'")
    expect(SessionPolicy.droppedPaths(["/tmp/带'引号/file"])?.hasPrefix("'/tmp/") == true)
    expect(SessionPolicy.droppedPaths(["relative/file.txt"]) == nil)
}

func sessionSafety() {
    expect(SessionPolicy.usableDirectory("relative") == NSHomeDirectory())
    expect(SessionPolicy.usableDirectory("/bin/zsh") == NSHomeDirectory())
    expect(SessionPolicy.usableDirectory("/tmp") == "/tmp")
    expect(!SessionPolicy.needsCloseReview(total: 1, busy: 0))
    expect(SessionPolicy.needsCloseReview(total: 1, busy: 1))
    expect(SessionPolicy.needsCloseReview(total: 2, busy: 0))
    expect(SessionPolicy.opacity(.nan) == 1)
    expect(SessionPolicy.font(600) == 32)
}

func closedTabsAreBoundedAndOrdered() {
    var history = ClosedTabs()
    for i in 0...10 { history.record(directory: "/tmp", title: String(i)) }
    for i in (1...10).reversed() { expect(history.take()?.title == String(i)) }
    expect(history.isEmpty)
}

// 独立检查入口：在只安装 Command Line Tools、未安装 Xcode 的机器上也能运行。
private var checks = 0
private var failures = 0
func expect(_ value: Bool, line: Int = #line) {
    checks += 1
    if !value { failures += 1; print("断言失败：第 \(line) 行") }
}
streamingLinks()
preservesApplicationOutput()
searchAndPaste()
sessionSafety()
closedTabsAreBoundedAndOrdered()
print("终端核心：\(checks) 项检查，\(failures) 项失败")
if failures > 0 { exit(1) }
