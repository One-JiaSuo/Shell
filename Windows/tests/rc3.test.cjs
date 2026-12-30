const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright-core");
// 使用发行版 Wails 调用封装和回调解析器，只在 WebView2 消息边界提供测试替身。
const moduleDir = execFileSync(
  "go",
  ["list", "-m", "-f", "{{.Dir}}", "github.com/wailsapp/wails/v2"],
  { encoding: "utf8" },
).trim();
const runtime = fs.readFileSync(
  path.join(moduleDir, "internal/frontend/runtime/runtime_prod_desktop.js"),
  "utf8",
);
const names = fs
  .readdirSync(".")
  .filter((p) => p.endsWith("_windows.go"))
  .flatMap((p) =>
    [
      ...fs
        .readFileSync(p, "utf8")
        .matchAll(/func \(\w+ \*Host\) ([A-Z]\w+)\(/g),
    ].map((m) => m[1]),
  );
let browser;
test.before(async () => {
  browser = await chromium.launch({
    executablePath:
      process.env.CHROME ||
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
});
test.after(async () => browser.close());
async function workspace(t, flags = {}) {
  const p = await browser.newPage({ viewport: { width: 1080, height: 670 } }),
    issues = [];
  p.setDefaultTimeout(5000);
  p.on("pageerror", (e) => issues.push(e.message));
  p.on("console", (m) => {
    if (m.type() === "error") issues.push(m.text());
  });
  t.after(async () => {
    await p.close();
    assert.deepEqual(issues, []);
  });
  await p.addInitScript(
    ({ names, flags }) => {
      const log = (window.sim = {
        opened: [],
        writes: [],
        closed: [],
        queue: [],
        checks: 0,
      });
      window.wailsbindings = JSON.stringify({
        main: { Host: Object.fromEntries(names.map((k) => [k, {}])) },
      });
      window.WailsInvoke = (raw) => {
        if (!raw.startsWith("C")) return;
        const { name, args, callbackID } = JSON.parse(raw.slice(1));
        const method = name.split(".").at(-1);
        const reply = (result, error = null) =>
          queueMicrotask(() =>
            window.wails.Callback(
              JSON.stringify({ result, error, callbackid: callbackID }),
            ),
          );
        switch (method) {
          case "Home":
            return reply("C:\\Users\\Local");
          case "Load":
            return reply(JSON.stringify(flags.state || {}));
          case "Start": {
            const r = args[0];
            log.opened.push(r);
            if (flags.failFirst && log.opened.length === 1)
              return reply(null, "无法启动原终端");
            log.queue.push({ Kind: "end", ID: r.ID, Text: "0" });
            return reply(r.Dir);
          }
          case "Save":
            log.saved = JSON.parse(args[0]);
            if (flags.delaySave && !log.save) {
              log.save = () => reply(null);
              return;
            }
            return reply(null);
          case "Pull":
            return reply(log.queue.splice(0));
          case "CheckTerminal":
            log.checks++;
            return reply({
              Result: flags.result || "ok",
              PowerShell7: false,
              SSH: true,
              SFTP: false,
            });
          case "Copy":
            log.copied = args[0];
            return reply(null);
          case "Write":
            log.writes.push(args);
            return reply(null);
          case "Close":
            log.closed.push(args[0]);
            return reply(null);
          case "Clipboard":
            log.clip = reply;
            return;
          case "ChooseDir":
            return reply("D:\\New");
          case "Resize":
            return reply(null);
          case "SetOpacity":
            (log.alpha ??= []).push(args[0]);
            return reply(
              null,
              flags.opacityError ? "模拟系统拒绝透明度" : null,
            );
          case "SkipRestore":
            return reply(!!flags.skip);
          case "Export":
            log.exported = JSON.parse(args[0]);
            return reply(null);
          case "Import":
            return reply(JSON.stringify(flags.imported || {}));
          case "Candidates":
            return reply([]);
          case "Pause":
            return reply(null);
          default:
            throw Error("未知调用：" + method);
        }
      };
    },
    { names, flags },
  );
  // 与应用相同的页面，测试桥只注入独立浏览器上下文，不进入发行包。
  await p.route("**/vendor/lucide.js", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: runtime + ";\n" + fs.readFileSync("ui/vendor/lucide.js", "utf8"),
    }),
  );
  await p.goto(pathToFileURL(path.resolve("ui/index.html")).href);
  return p;
}
const ready = (p, n) =>
  p.waitForFunction(
    (count) =>
      sessions.size === count &&
      all().every((x) => x.integrated && !x.starting),
    n,
  );
test("设置写入尚未完成时终端已收包，手动自检不向工作区写入内容", async (t) => {
  const p = await workspace(t, { delaySave: true });
  await ready(p, 1);
  await p.evaluate(() => sim.save());
  await p.locator("#top").getByText("终端", { exact: true }).click();
  await p.locator("#menu").getByText("本机自检…").click();
  assert.equal(await p.evaluate(() => sim.checks), 0);
  await p.getByText("开始自检", { exact: true }).click();
  await p.getByText("输入、输出与退出正常", { exact: true }).waitFor();
  await p.getByText("复制结果", { exact: true }).click();
  const info = await p.evaluate(() => ({
    summary: sim.copied,
    checks: sim.checks,
    writes: sim.writes,
    panes: sim.opened.length,
  }));
  assert.equal(info.checks, 1);
  assert.equal(info.panes, 1);
  assert.deepEqual(info.writes, []);
  assert.ok(
    info.summary.includes(
      require("../package.json").version.replace("-rc.", " RC"),
    ),
  );
  assert.doesNotMatch(info.summary, /Users|Local|\\/);
});
test("本机自检超时不会误报通过，也不关闭已有会话", async (t) => {
  const p = await workspace(t, { result: "timeout" });
  await ready(p, 1);
  await p.keyboard.press("Control+p");
  await p.locator("dialog input").fill("本机自检");
  await p.keyboard.press("Enter");
  await p.getByText("开始自检", { exact: true }).click();
  await p.getByText("等待响应超时").waitFor();
  await p.keyboard.press("Escape");
  assert.deepEqual(
    await p.evaluate(() => [
      sim.closed.length,
      sim.writes.length,
      active().el.contains(document.activeElement),
    ]),
    [0, 0, true],
  );
});
test("失效目录换目录重启只替换目标，保留另一窗格草稿和手调比例", async (t) => {
  const p = await workspace(t, { failFirst: true });
  await p.waitForSelector(".recovery");
  await p.keyboard.press("Control+d");
  await p.waitForFunction(() => sessions.size === 2 && active().integrated);
  await p.keyboard.type("draft");
  const before = await p.evaluate(async () => {
    current.tree.ratio = 0.38;
    layout();
    await active().queue;
    return [active().id, sim.writes.length];
  });
  await p.locator(".recovery").getByText("换目录", { exact: true }).click();
  await p.locator("dialog .actions").getByText("启动", { exact: true }).click();
  await ready(p, 2);
  const after = await p.evaluate(() => [
    active().id,
    sim.writes.length,
    active().input,
    all()[0].dir,
    current.tree.ratio,
    sim.opened.length,
    sim.closed.length,
  ]);
  assert.deepEqual(after, [...before, "draft", "D:\\New", 0.38, 3, 0]);
});
test("远程断开不会自动重连，取消不重试，明确确认后使用独立新终端", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  await p.evaluate(() => {
    newTab({ shell: "ssh", host: "demo.invalid", port: 2200 });
  });
  await ready(p, 2);
  await p.evaluate(() => {
    sim.queue.push({ ID: active().id, Kind: "exit", Text: "1" });
  });
  await p.waitForSelector(".recovery");
  await p.getByText("重新连接", { exact: true }).click();
  await p.getByText("取消", { exact: true }).click();
  assert.equal(await p.evaluate(() => sim.opened.length), 2);
  await p.getByText("重新连接", { exact: true }).click();
  await p.getByText("连接", { exact: true }).click();
  await ready(p, 2);
  const state = await p.evaluate(() => [
    sim.opened.length,
    sim.opened[1].ID !== sim.opened[2].ID,
    active().host,
    active().port,
    sim.writes.length,
    sim.closed.length,
  ]);
  assert.deepEqual(state, [3, true, "demo.invalid", 2200, 0, 1]);
});
test("等待粘贴时输入、进入中文组合状态或收到控制字符均不追加旧剪贴板内容", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  for (const action of ["type", "composition", "control"]) {
    await p.keyboard.press("Control+v");
    await p.waitForFunction(() => !!sim.clip);
    if (action === "type") await p.keyboard.type("hello");
    await p.evaluate((action) => {
      if (action === "composition")
        active().view.dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true }),
        );
      sim.clip({ Text: action === "control" ? "bad\u001b[0m" : "old_text" });
      sim.clip = null;
    }, action);
    if (action === "composition")
      await p.evaluate(() =>
        active().view.dispatchEvent(
          new CompositionEvent("compositionend", { bubbles: true }),
        ),
      );
  }
  const values = await p.evaluate(async () => {
    await active().queue;
    return sim.writes.map((x) => x[1]).join("");
  });
  assert.equal(values, "hello");
});
test("拖放后焦点切换，迟到的路径不能发给新窗格", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  await p.keyboard.press("Control+d");
  await ready(p, 2);
  await p.evaluate(() => {
    const target = active().view,
      rect = target.getBoundingClientRect();
    const dt = new DataTransfer();
    dt.items.add(new File(["x"], "test.txt"));
    const x = Math.ceil(rect.left + 10),
      y = Math.ceil(rect.top + 20);
    target.dispatchEvent(
      new DragEvent("drop", {
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      }),
    );
    setFocus(current, all()[0]);
    window.wails.EventsNotify(
      JSON.stringify({
        name: "wails:file-drop",
        data: [x, y, ["C:\\test.txt"]],
      }),
    );
  });
  await p
    .getByText("拖放目标或文件列表已变化，请重新拖入", { exact: true })
    .waitFor();
  assert.deepEqual(await p.evaluate(() => sim.writes), []);
});
test("不透明度实时更新、持久保存、恢复默认；原生失败时回退", async (t) => {
  const p = await workspace(t, {
    state: { version: 1, settings: { opacity: 80 } },
  });
  await ready(p, 1);
  await p.waitForFunction(() => sim.alpha?.at(-1) === 80);
  await p.keyboard.press("Control+,");
  const control = p.locator("#pref-opacity");
  assert.equal(await control.inputValue(), "80");
  await control.press("Home");
  await p.waitForFunction(
    () => sim.alpha.at(-1) === 55 && sim.saved.settings.opacity === 55,
  );
  assert.equal(
    await control.evaluate((el) => el.previousElementSibling.textContent),
    "55%",
  );
  await control.dblclick();
  await p.waitForFunction(
    () => sim.alpha.at(-1) === 100 && sim.saved.settings.opacity === 100,
  );
  const other = await workspace(t, { opacityError: true });
  await ready(other, 1);
  await other.keyboard.press("Control+,");
  await other.locator("#pref-opacity").press("Home");
  await other.waitForFunction(
    () =>
      document.querySelector("#pref-opacity").value === "100" &&
      cfg.opacity === 100 &&
      sim.alpha.length === 1,
  );
});
test("Shift 启动跳过布局但保留暂存，查找导航、单独改名和复制路径不写入终端", async (t) => {
  const tree = { num: 1, name: "跳过", dir: "D:\\test", shell: "powershell" };
  const p = await workspace(t, {
    skip: true,
    state: {
      version: 1,
      clean: true,
      settings: { restore: true },
      layout: {
        active: 0,
        tabs: [{ name: "原布局", group: "", focus: 0, tree }],
      },
    },
  });
  await ready(p, 1);
  await p.waitForFunction(
    () => sim.saved?.deferredLayout?.tabs[0].name === "原布局",
  );
  await p.keyboard.press("Control+Alt+r");
  await p.locator("dialog input").fill("新窗格");
  await p.keyboard.press("Enter");
  await p.keyboard.press("Control+Alt+c");
  await p.waitForFunction(() => sim.copied === active().dir);
  await p.evaluate(
    () =>
      new Promise((r) => active().term.write("alpha\r\nbeta\r\nalpha\r\n", r)),
  );
  await p.keyboard.press("Control+f");
  await p.locator("#find input").fill("alpha");
  const selected = () =>
    p.evaluate(() => active().term.getSelectionPosition()?.start.y);
  const first = await selected();
  assert.notEqual(first, undefined);
  await p.keyboard.press("F3");
  assert.notEqual(await selected(), first);
  await p.keyboard.press("Shift+F3");
  assert.equal(await selected(), first);
  assert.deepEqual(await p.evaluate(() => [active().name, sim.writes]), [
    "新窗格",
    [],
  ]);
});
async function deliverText(p, value) {
  await p.keyboard.press("Control+v");
  await p.waitForFunction(() => !!sim.clip);
  await p.evaluate((value) => {
    const reply = sim.clip;
    sim.clip = null;
    reply({ Text: value });
  }, value);
}
test("智能粘贴：取消不会授权，记住后可跨重启免确认，再从设置恢复", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  await deliverText(p, "first");
  await p.waitForFunction(() => sim.writes.length === 1);
  await deliverText(p, "a\nb");
  await p.locator("#remember-paste").check();
  await p.getByText("取消", { exact: true }).click();
  assert.deepEqual(await p.evaluate(() => [cfg.pasteMode, sim.writes.length]), [
    "smart",
    1,
  ]);
  await deliverText(p, "a\nb");
  await p.locator("#remember-paste").check();
  await p.getByText("继续粘贴", { exact: true }).click();
  await p.waitForFunction(
    () => sim.saved.settings.pasteMode === "direct" && sim.writes.length === 2,
  );
  const state = await p.evaluate(() => sim.saved);
  assert.ok(!JSON.stringify(state).includes("first"));
  const again = await workspace(t, { state });
  await ready(again, 1);
  await deliverText(again, "echo 1\necho 2");
  await again.waitForFunction(() => sim.writes.length === 1);
  assert.equal(await again.locator("dialog[open]").count(), 0);
  assert.equal(await again.evaluate(() => sim.writes[0][1]), "echo 1\recho 2");
  await again.keyboard.press("Control+,");
  await again.locator("dialog .segments").getByText("交互").click();
  await again.locator("#pref-pasteMode").selectOption("smart");
  await again.keyboard.press("Escape");
  await deliverText(again, "alpha\nbeta");
  await again.locator("#remember-paste").waitFor();
  await again.keyboard.press("Escape");
  assert.equal(await again.evaluate(() => sim.writes.length), 1);
});
test("每次确认的旧设置可迁移；只确认一次不改偏好，文件路径仍免确认；导出不携带授权", async (t) => {
  const p = await workspace(t, {
    state: { version: 1, settings: { pasteConfirm: true } },
    imported: {
      format: "toshell-win-1",
      settings: { pasteMode: "direct", opacity: 75 },
    },
  });
  await ready(p, 1);
  await deliverText(p, "hello");
  await p.getByText("继续粘贴", { exact: true }).click();
  await p.waitForFunction(() => sim.writes.length === 1);
  await deliverText(p, "world");
  await p.locator("#remember-paste").waitFor();
  await p.keyboard.press("Escape");
  await p.evaluate(() => paste(active(), ["C:\\中文 目录\\test.txt"]));
  await p.waitForFunction(() => sim.writes.length === 2);
  assert.equal(
    await p.evaluate(() => sim.writes.at(-1)[1]),
    "'C:\\中文 目录\\test.txt'",
  );
  await p.keyboard.press("Control+,");
  await p.getByText("导入设置", { exact: true }).click();
  await p.waitForFunction(() => cfg.opacity === 75);
  assert.equal(await p.evaluate(() => cfg.pasteMode), "always");
  await p.getByText("导出设置", { exact: true }).click();
  await p.waitForFunction(() => !!sim.exported);
  assert.equal(
    await p.evaluate(() => Object.hasOwn(sim.exported.settings, "pasteMode")),
    false,
  );
});
test("待确认粘贴时命令状态改变不写入、不授予，直接模式照样拒绝控制字符", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  await deliverText(p, "a\nb");
  await p.locator("#remember-paste").check();
  await p.evaluate(() => event(active(), "busy", ""));
  await p.getByText("继续粘贴", { exact: true }).click();
  assert.deepEqual(await p.evaluate(() => [cfg.pasteMode, sim.writes]), [
    "smart",
    [],
  ]);
  await p.evaluate(() => {
    event(active(), "end", "0");
    cfg.pasteMode = "direct";
  });
  await deliverText(p, "abc\u001b[0m");
  await p.locator("#toast").waitFor();
  assert.deepEqual(await p.evaluate(() => sim.writes), []);
});
test("鼠标拖选后右键复制不丢焦点，右键粘贴只写到点中的分屏", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  await p.keyboard.press("Control+d");
  await ready(p, 2);
  await p.evaluate(
    () => new Promise((done) => active().term.write("hello world!\r\n", done)),
  );
  const [left, right] = await p.evaluate(() =>
    all().map((pane) => {
      const r = pane.view
        .querySelector(".xterm-screen")
        .getBoundingClientRect();
      return {
        id: pane.id,
        x: r.x + 1,
        y: r.y + 6,
        dx: r.width / pane.term.cols,
      };
    }),
  );
  await p.mouse.move(right.x, right.y);
  await p.mouse.down();
  await p.mouse.move(right.x + 5 * right.dx, right.y, { steps: 10 });
  await p.mouse.up();
  assert.equal(await p.evaluate(() => active().term.getSelection()), "hello");
  await p.mouse.click(right.x + 2 * right.dx, right.y, { button: "right" });
  await p.locator("#menu").getByText("复制", { exact: true }).click();
  assert.deepEqual(
    await p.evaluate(() => [
      sim.copied,
      document.activeElement === active().term.textarea,
    ]),
    ["hello", true],
  );
  await p.keyboard.type("z");
  await p.mouse.click(left.x + 2 * left.dx, left.y, { button: "right" });
  await p.locator("#menu").getByText("粘贴", { exact: true }).click();
  await p.waitForFunction(() => !!sim.clip);
  await p.evaluate(() => sim.clip({ Text: sim.copied + " 中文" }));
  await p.waitForFunction(() => sim.writes.length === 2);
  assert.deepEqual(await p.evaluate(() => sim.writes), [
    [right.id, "z"],
    [left.id, "hello 中文"],
  ]);
});
test("全屏工具接管鼠标时右键仍可粘贴，右键不会同时传入程序，Alt+右键可透传", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  await p.evaluate(
    () =>
      new Promise((done) =>
        active().term.write("\x1b[?1049h\x1b[?1000h\x1b[?1006h", done),
      ),
  );
  const screen = p.locator(".xterm-screen");
  await screen.click({ button: "right", position: { x: 45, y: 15 } });
  await p.locator("#menu").getByText("粘贴", { exact: true }).click();
  await p.waitForFunction(() => !!sim.clip);
  await p.evaluate(() => sim.clip({ Files: ["C:\\项目 1\\test.txt"] }));
  await p.waitForFunction(() => sim.writes.length >= 1);
  assert.deepEqual(await p.evaluate(() => sim.writes.map((v) => v[1])), [
    "'C:\\项目 1\\test.txt'",
  ]);
  await screen.click({
    button: "right",
    modifiers: ["Alt"],
    position: { x: 45, y: 15 },
  });
  await p.waitForFunction(() => sim.writes.length === 3);
  assert.equal(await p.locator("#menu").isVisible(), false);
  assert.match(await p.evaluate(() => sim.writes[1][1]), /^\x1b\[</);
});
test("Windows 复制为路径、仅粘贴路径与文件列表走同一条输入通道且不附加回车", async (t) => {
  const p = await workspace(t, {
    state: { version: 1, settings: { pasteMode: "always" } },
  });
  await ready(p, 1);
  await deliverText(p, '"D:\\项目 1\\测试.txt"\r\n"C:\\b.txt"\r\n');
  await p.waitForFunction(() => sim.writes.length === 1);
  await p.keyboard.press("Control+Alt+v");
  await p.waitForFunction(() => !!sim.clip);
  await p.evaluate(() => {
    sim.clip({ Text: "relative.txt" });
    sim.clip = null;
  });
  await p.keyboard.press("Control+Alt+v");
  await p.waitForFunction(() => !!sim.clip);
  await p.evaluate(() => {
    sim.clip({ Files: ["C:\\数据\\一.txt"], Text: "一.txt" });
    sim.clip = null;
  });
  await p.waitForFunction(() => sim.writes.length === 2);
  assert.deepEqual(await p.evaluate(() => sim.writes.map((x) => x[1])), [
    "'D:\\项目 1\\测试.txt' 'C:\\b.txt'",
    "'C:\\数据\\一.txt'",
  ]);
  assert.equal(await p.locator("dialog[open]").count(), 0);
});
test("已回车、前台运行及全屏模式都可粘贴和拖入路径，保留终端的括号粘贴模式", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  const id = await p.evaluate(() => active().id);
  await p.keyboard.press("Enter");
  assert.equal(await p.evaluate(() => active().sent), true);
  await deliverText(p, '"C:\\项目 A\\说明.txt"');
  await p.waitForFunction(() => sim.writes.length === 2);
  await p.evaluate(() => event(active(), "busy", ""));
  await p.keyboard.press("Control+Alt+v");
  await p.waitForFunction(() => !!sim.clip);
  await p.evaluate(() => {
    sim.clip({ Files: ["D:\\资料\\a.txt", "D:\\b.txt"] });
    sim.clip = null;
  });
  await p.waitForFunction(() => sim.writes.length === 3);
  await p.evaluate(() => {
    event(active(), "end", "0");
    return new Promise((done) =>
      active().term.write("\x1b[?1049h\x1b[?2004h", done),
    );
  });
  assert.equal(
    await p.evaluate(() => active().term.buffer.active.type),
    "alternate",
  );
  await p.evaluate(() => {
    const r = active().view.getBoundingClientRect();
    window.wails.EventsNotify(
      JSON.stringify({
        name: "wails:file-drop",
        data: [Math.ceil(r.left + 10), Math.ceil(r.top + 10), ["D:\\全屏.txt"]],
      }),
    );
  });
  await p.waitForFunction(() => sim.writes.length === 4);
  assert.deepEqual(await p.evaluate(() => sim.writes), [
    [id, "\r"],
    [id, "'C:\\项目 A\\说明.txt'"],
    [id, "'D:\\资料\\a.txt' 'D:\\b.txt'"],
    [id, "\x1b[200~'D:\\全屏.txt'\x1b[201~"],
  ]);
});
test("普通粘贴带参数的绝对路径命令保留原文，路径专用键仍接受带空格的真实文件", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  const cmds = [
    "C:\\Tools\\demo.exe --help",
    '"C:\\Program Files\\Demo\\demo.exe" --help',
    "D:\\目录\\runner.cmd file.txt",
  ];
  for (const cmd of cmds) await deliverText(p, cmd);
  await p.keyboard.press("Control+Alt+v");
  await p.waitForFunction(() => !!sim.clip);
  await p.evaluate(() => sim.clip({ Text: "D:\\归档 -2026.txt" }));
  await p.waitForFunction(() => sim.writes.length === 4);
  assert.deepEqual(await p.evaluate(() => sim.writes.map((x) => x[1])), [
    ...cmds,
    "'D:\\归档 -2026.txt'",
  ]);
});
test("手动填入历史：精准补后缀，非匹配不清空输入，忙碌、无集成和暂停记录都可用", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  await p.evaluate(() => {
    stars = ["echo demo"];
    active().term.input("ec");
  });
  const fill = async () => {
    await p.evaluate(() => journal("stars"));
    await p.getByText("填入终端", { exact: true }).click();
    await p.evaluate(() => active().queue);
  };
  await fill();
  await p.evaluate(() => active().term.input(" + "));
  await fill();
  await p.evaluate(() => event(active(), "busy", ""));
  await fill();
  await p.evaluate(() => {
    event(active(), "end", "0");
    active().integrated = false;
  });
  await fill();
  await p.evaluate(() => pause());
  await fill();
  assert.deepEqual(await p.evaluate(() => sim.writes.map((x) => x[1])), [
    "ec",
    "ho demo",
    " + ",
    "echo demo",
    "echo demo",
    "echo demo",
    "echo demo",
  ]);
  assert.deepEqual(
    await p.evaluate(() => [
      paused,
      active().input,
      active().noRecord,
      historyRows.length,
    ]),
    [true, "", true, 0],
  );
});
test("远程窗格仅接收明确粘贴的路径文字，不上传、不附加回车", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  await p.evaluate(() => {
    newTab({ shell: "ssh", host: "demo.invalid" });
  });
  await ready(p, 2);
  const id = await p.evaluate(() => active().id);
  await deliverText(p, '"C:\\资料 1\\新建.txt"');
  await p.waitForFunction(() => sim.writes.length === 1);
  assert.deepEqual(await p.evaluate(() => sim.writes), [
    [id, "'C:\\资料 1\\新建.txt'"],
  ]);
});
test("整段输入法提交与语音编辑栏不读剪贴板、不自动执行，切窗保留各自的草稿", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  await p.keyboard.press("Control+d");
  await ready(p, 2);
  const id = await p.evaluate(() => {
    const a = active();
    a.term.focus();
    a.term.textarea.dispatchEvent(
      new InputEvent("beforeinput", {
        data: "语音转写\n第二句",
        inputType: "insertReplacementText",
        bubbles: true,
        cancelable: true,
      }),
    );
    return a.id;
  });
  await p.waitForFunction(() => sim.writes.length === 1);
  await p.keyboard.press("Control+Shift+m");
  await p.locator("#speech input").fill("可以编辑的语音内容");
  await p.locator(".child").first().click();
  await p.locator('footer [title^="语音输入栏"]').click();
  assert.equal(await p.locator("#speech input").inputValue(), "");
  await p.locator("#speech input").press("Escape");
  await p.locator(".child").last().click();
  await p.keyboard.press("Control+Shift+m");
  assert.equal(
    await p.locator("#speech input").inputValue(),
    "可以编辑的语音内容",
  );
  await p.keyboard.press("Enter");
  await p.waitForFunction(() => sim.writes.length === 2);
  assert.deepEqual(await p.evaluate(() => [sim.writes, !!sim.clip]), [
    [
      [id, "语音转写 第二句"],
      [id, "可以编辑的语音内容"],
    ],
    false,
  ]);
});
test("空闲确认：勾选后取消不生效、确认后记住，有草稿或任务仍询问", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  const start = () =>
    p.evaluate(() => {
      window.answer = canClose([active()], true);
    });
  await start();
  await p.locator("#remember-skipIdleClose").check();
  await p.locator("dialog .actions").getByText("取消").click();
  assert.equal(await p.evaluate(() => window.answer), false);
  await start();
  await p.locator("#remember-skipIdleClose").check();
  await p.locator("dialog .actions .danger").click();
  assert.equal(await p.evaluate(() => window.answer), true);
  assert.equal(await p.evaluate(() => canClose([active()], true)), true);
  await p.keyboard.type("draft");
  await start();
  await p.getByText(/有尚未发送的输入/).waitFor();
  assert.equal(await p.locator("#remember-skipIdleClose").count(), 0);
  await p.keyboard.press("Escape");
  await p.evaluate(() => event(active(), "busy", ""));
  await start();
  await p.getByText(/可能有任务仍在运行/).waitFor();
  await p.keyboard.press("Escape");
  await p.keyboard.press("Control+,");
  await p.locator("dialog .segments").getByText("工作区").click();
  await p.locator("#pref-confirm").check();
  assert.equal(await p.locator("#pref-skipIdleClose").isChecked(), false);
});
test("追加小型项目可记住，跨重启不弹；超过 12 个仍确认，切换选项可恢复", async (t) => {
  const p = await workspace(t);
  await ready(p, 1);
  await p.evaluate(() => {
    window.chosen = { name: "测试项目", state: snapshot() };
    loadProject(window.chosen);
  });
  await p.locator("#remember-skipLocalOpen").check();
  await p.locator("dialog .actions .primary").click();
  await ready(p, 2);
  const prefs = await p.evaluate(async () => {
    await flush();
    return sim.saved;
  });
  const next = await workspace(t, { state: prefs });
  await ready(next, 1);
  await next.evaluate(() =>
    loadProject({ name: "测试项目", state: snapshot() }),
  );
  await ready(next, 2);
  await next.evaluate(() => {
    const s = snapshot();
    s.tabs = Array(13).fill(s.tabs[0]);
    loadProject({ name: "大型项目", state: s });
  });
  await next.locator("dialog[open]").waitFor();
  assert.equal(await next.locator("#remember-skipLocalOpen").count(), 0);
  await next.keyboard.press("Escape");
  await next.keyboard.press("Control+,");
  await next.locator("dialog .segments").getByText("工作区").click();
  await next.locator("#pref-skipLocalOpen").uncheck();
  await next.keyboard.press("Escape");
  await next.evaluate(() => {
    loadProject({ name: "小项目", state: snapshot() });
  });
  await next.locator("#remember-skipLocalOpen").waitFor();
  assert.equal(await next.evaluate(() => sim.opened.length), 2);
});
