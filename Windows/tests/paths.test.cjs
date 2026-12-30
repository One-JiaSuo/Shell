const test = require("node:test"),
  assert = require("node:assert/strict"),
  c = require("../ui/core.js");
test("复制为路径：多个中文、特殊字符、网络共享和末尾换行均作为参数，不产生回车", () => {
  const paths = [
    "C:\\中文 目录\\O'Brien $1.txt",
    "\\\\server\\team\\数据 1",
    "D:\\目录\\",
  ];
  for (const separator of ["\r\n", "\n", " "]) {
    const parsed = c.copiedPaths(
      paths.map((x) => '"' + x + '"').join(separator) + "\r\n",
    );
    assert.deepEqual(parsed, paths);
    const text = c.fileText(parsed, "pwsh");
    assert.equal(
      text,
      "'C:\\中文 目录\\O''Brien $1.txt' '\\\\server\\team\\数据 1' 'D:\\目录\\'",
    );
    assert.doesNotMatch(text, /[\r\n]/);
  }
  assert.equal(
    c.fileText(c.copiedPaths("D:\\文件 1\r\nE:\\文件 2"), "cmd"),
    '"D:\\文件 1" "E:\\文件 2"',
  );
});
test("路径列表不完整、相对路径、夹杂命令或控制字符均整批拒绝，普通文本不误当路径", () => {
  for (const bad of [
    '"C:\\demo"\nreadme.txt',
    '"C:\\demo"\necho text',
    '"C:\\demo" "notfile"',
    '"D:\\broken',
    "D:\\ok\r\n\r\nE:\\next",
    "C:\\a\u001b[0m",
    "\\\\server",
    'C:\\demo"',
  ])
    assert.deepEqual(c.copiedPaths(bad), []);
  assert.equal(c.copiedPaths("cd C:\\project"), null);
  assert.equal(c.copiedPaths("echo hello\necho world"), null);
  assert.deepEqual(c.copiedPaths("only.txt", true), []);
  assert.equal(c.fileText(["C:\\test", "C:\\%temp%"], "cmd"), null);
  const long = "\\\\?\\D:\\" + "项目".repeat(160);
  assert.equal(c.fileText([long], "powershell"), "'" + long + "'");
});
