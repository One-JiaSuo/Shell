const test = require("node:test"),
  assert = require("node:assert/strict");
const { chromium } = require("playwright-core"),
  { pathToFileURL } = require("node:url"),
  path = require("node:path");
const core = require("../ui/core.js");
const leaf = (n) => ({
  num: n,
  shell: "powershell",
  dir: "C:\\测试目录",
  name: "窗格" + n,
});
const layout = {
  active: 0,
  tabs: [
    {
      name: "工作区",
      fold: true,
      focus: 1,
      group: "开发",
      color: "#82cda6",
      tree: { axis: "x", ratio: 0.39, a: leaf(1), b: leaf(2) },
    },
  ],
};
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
async function openWorkspace(t, data = {}) {
  const page = await browser.newPage({
    viewport: { width: 1180, height: 740 },
    deviceScaleFactor: 1.5,
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.addInitScript((saved) => {
    const log = (window.sim = {
      writes: [],
      closed: [],
      events: [],
      states: [],
      pauses: [],
    });
    window.runtime = {
      EventsOn: (n, f) => {
        log[n] = f;
      },
      OnFileDrop: (f) => {
        log.drop = f;
      },
    };
    window.go = {
      main: {
        Host: {
          Home: async () => "C:\\Users\\Demo",
          Load: async () => JSON.stringify(saved),
          Save: async (raw) => log.states.push(JSON.parse(raw)),
          Start: async (r) => {
            log.events.push({ ID: r.ID, Kind: "end", Text: "0" });
            return r.Dir;
          },
          Pull: async () => log.events.splice(0),
          Resize: async () => {},
          Pause: async (b, ids) => log.pauses.push([b, ids]),
          Write: async (id, s) => log.writes.push({ id, s }),
          Close: async (id) => log.closed.push(id),
          Candidates: async () => [],
          Clipboard: () =>
            new Promise((resolve) => (log.resolveClip = resolve)),
          Exit: async () => {
            log.exit = true;
          },
        },
      },
    };
  }, data);
  await page.goto(pathToFileURL(path.resolve("ui/index.html")).href);
  return page;
}
const ready = (p, n) =>
  p.waitForFunction(
    (count) =>
      sessions.size === count &&
      all().every((x) => x.integrated && !x.starting),
    n,
  );
test("异常布局、退化比例、不完整路径及超长文件列表不会被部分接受", () => {
  assert.equal(core.safeLayout(layout), true);
  for (const field of [
    { ratio: 1 },
    { ratio: -1 },
    { b: { ...leaf(2), dir: "partial" } },
  ]) {
    const bad = structuredClone(layout);
    Object.assign(bad.tabs[0].tree, field);
    assert.equal(core.safeLayout(bad), false);
  }
  assert.equal(core.fileText(Array(513).fill("D:\\test"), "powershell"), null);
  assert.equal(core.fileText(["C:\\" + "a".repeat(8191)], "cmd"), null);
});
test("双击重命名、切换终端后撤回未决粘贴、高 DPI 拖放只写命中窗格", async (t) => {
  const p = await openWorkspace(t);
  await ready(p, 1);
  await p.keyboard.press("Control+d");
  await ready(p, 2);
  await p.locator(".child").first().dblclick();
  await p.locator("dialog input").fill("构建");
  await p.keyboard.press("Enter");
  assert.match(await p.locator(".child").first().innerText(), /构建/);
  await p.keyboard.press("Control+v");
  await p.waitForFunction(() => !!sim.resolveClip);
  await p.locator(".child").last().click();
  await p.locator(".child").first().click();
  await p.evaluate(() => sim.resolveClip({ Text: "不应发送" }));
  const dest = await p.evaluate(() => {
    const last = all()[1],
      r = last.view.getBoundingClientRect();
    sim.drop(r.left + 20, r.top + 20, [
      "D:\\中文 目录\\O'Brien.txt",
      "C:\\a$1.md",
    ]);
    return last.id;
  });
  await p.waitForFunction(() => sim.writes.length > 0);
  assert.deepEqual(await p.evaluate(() => sim.writes), [
    { id: dest, s: "'D:\\中文 目录\\O''Brien.txt' 'C:\\a$1.md'" },
  ]);
  await p.keyboard.press("Control+f");
  await p.keyboard.press("Control+w");
  assert.equal(await p.locator("#find").isVisible(), false);
  assert.equal(await p.locator(".pane").count(), 2);
});
test("暂停清空进行中缓存、跨暂停草稿不补记，后续命令正常且输出不落盘", async (t) => {
  const p = await openWorkspace(t);
  await ready(p, 1);
  const result = await p.evaluate(async () => {
    const term = active();
    cfg.remember = true;
    event(term, "start", "before");
    event(term, "data", btoa("before"));
    await pause();
    const dropped = !term.capture;
    event(term, "end", "0");
    term.term.input("private_line");
    await term.queue;
    await pause();
    const hidden = !term.known && term.input === "";
    event(term, "start", "private_line");
    event(term, "data", btoa("private_output"));
    event(term, "end", "0");
    event(term, "start", "visible");
    event(term, "data", btoa("ok"));
    event(term, "end", "0");
    await flush();
    return {
      dropped,
      hidden,
      history: historyRows.map((e) => e.cmd),
      markers: sim.pauses,
      expected: term.id,
      stored: sim.states.at(-1),
    };
  });
  assert.ok(result.dropped && result.hidden);
  assert.deepEqual(result.history, ["visible"]);
  assert.deepEqual(result.markers, [
    [true, []],
    [false, [result.expected]],
  ]);
  assert.ok(!JSON.stringify(result.stored).includes("private_"));
  assert.ok(!("output" in result.stored.history[0]));
});
test("跨包 UTF-8、256 KiB 命令输出上限、下一条命令和末包退出顺序", async (t) => {
  const p = await openWorkspace(t);
  await ready(p, 1);
  const result = await p.evaluate(() => {
    const a = active();
    event(a, "start", "cmd1");
    const bytes = new TextEncoder().encode("中文");
    for (let b of bytes) event(a, "data", btoa(String.fromCharCode(b)));
    event(a, "end", "0");
    event(a, "start", "cmd2");
    let packet = btoa("a".repeat(16384));
    for (let i = 0; i < 18; i++) event(a, "data", packet);
    event(a, "end", "0");
    event(a, "start", "cmd3");
    event(a, "data", btoa("last_line"));
    event(a, "end", "0");
    event(a, "exit", "9");
    return [
      historyRows[2].output,
      historyRows[1].bytes,
      historyRows[1].truncated,
      historyRows[0].output,
      !!a.retired,
    ];
  });
  assert.deepEqual(result, ["中文", 262144, true, "last_line", false]);
  await p.waitForFunction(() => active().retired && queuedBytes === 0);
});
test("关闭确认期间其他进程退出，取消后输入焦点、草稿和单卡片正确", async (t) => {
  const p = await openWorkspace(t);
  await ready(p, 1);
  await p.keyboard.press("Control+d");
  await ready(p, 2);
  await p.keyboard.type("draft");
  await p.keyboard.press("Control+w");
  await p.waitForSelector("dialog[open]");
  await p.evaluate(() => event(all()[0], "exit", "0"));
  await p.keyboard.press("Escape");
  assert.ok(
    await p.evaluate(
      () =>
        active().input === "draft" &&
        active().el.contains(document.activeElement) &&
        sessions.size === 2,
    ),
  );
  await p.locator(".child").first().hover();
  await p.locator(".child").first().locator("button").click();
  await ready(p, 1);
  assert.equal(await p.locator(".child").count(), 0);
  assert.equal(await p.evaluate(() => active().input), "draft");
  await p.evaluate(() =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "w",
        ctrlKey: true,
        repeat: true,
        bubbles: true,
      }),
    ),
  );
  assert.equal(await p.locator("dialog[open]").count(), 0);
});
test("重开完整会话还原目录、比例、选中窗格、折叠状态且不重放输入", async (t) => {
  const p = await openWorkspace(t, {
    version: 1,
    settings: { restore: true },
    clean: true,
    layout,
  });
  await ready(p, 2);
  await p.keyboard.press("Control+t");
  await ready(p, 3);
  await p.locator(".card").first().locator('[title="管理会话"]').click();
  await p.getByText("关闭整个会话", { exact: true }).click();
  await p.locator("dialog .actions .danger").click();
  await ready(p, 1);
  await p.keyboard.press("Control+Shift+t");
  await ready(p, 3);
  const snapshot = await p.evaluate(() => [
    current.tree.ratio,
    current.fold,
    current.name,
    current.group,
    active().name,
    active().dir,
    sim.writes.length,
  ]);
  assert.deepEqual(snapshot, [
    0.39,
    true,
    "工作区",
    "开发",
    "窗格2",
    "C:\\测试目录",
    0,
  ]);
});
test("异常退出后可稍后恢复，损坏的布局不覆盖原文件", async (t) => {
  const p = await openWorkspace(t, {
    version: 1,
    settings: { restore: true },
    clean: false,
    layout,
  });
  await p.locator("dialog .actions").getByText("取消").click();
  await ready(p, 1);
  await p.waitForFunction(
    () => sim.states.at(-1)?.deferredLayout?.tabs?.length === 1,
  );
  await p.locator("#top").getByText("项目", { exact: true }).click();
  await p.getByText("恢复暂存的工作区…", { exact: true }).click();
  await p.locator("dialog .actions").getByText("恢复", { exact: true }).click();
  await ready(p, 3);
  const bad = await openWorkspace(t, {
    version: 1,
    settings: { restore: true },
    layout: { tabs: [] },
  });
  await ready(bad, 1);
  assert.deepEqual(
    await bad.evaluate(async () => {
      await flush();
      return sim.states;
    }),
    [],
  );
});
test("窄窗口边界约束与侧栏状态更新不打断重命名", async (t) => {
  const p = await openWorkspace(t);
  await ready(p, 1);
  await p.keyboard.press("Control+d");
  await ready(p, 2);
  await p.setViewportSize({ width: 780, height: 450 });
  const widths = await p.evaluate(() => {
    current.tree.ratio = 0.999;
    layout();
    return all().map((x) => x.el.clientWidth);
  });
  assert.ok(widths.every((n) => n >= 72));
  await p.setViewportSize({ width: 1180, height: 740 });
  await p.waitForSelector(".card");
  await p.locator(".card .row").dblclick();
  await p.waitForSelector("dialog[open] input");
  await p.evaluate(() => {
    event(active(), "cwd", "C:\\工作区");
    event(active(), "end", "0");
  });
  await p.locator("dialog input").fill("开发环境");
  await p.keyboard.press("Enter");
  assert.equal(await p.evaluate(() => current.name), "开发环境");
  assert.deepEqual(await p.evaluate(() => sim.writes), []);
  await p.evaluate(() => balance());
  assert.ok(await p.evaluate(() => all().every((x) => x.term.cols > 35)));
  if (process.env.TOSHELL_PREVIEW) {
    await p.evaluate(() => {
      balance();
      for (const [i, p] of all().entries()) {
        p.dir = "C:\\Projects\\toshell";
        p.name = i ? "测试" : "构建";
        p.term.writeln(
          "PS " + p.dir + "> " + (i ? "go test ./..." : "npm run build"),
        );
        p.term.writeln(i ? "ok  toshell/windows" : "Build complete.");
        p.term.write("PS " + p.dir + "> ");
      }
      render();
    });
    await p.screenshot({ path: process.env.TOSHELL_PREVIEW, scale: "css" });
  }
});
test("回车选择历史、筛选和命令面板不传入终端，真实终端回车仍有效", async (t) => {
  const p = await openWorkspace(t);
  await ready(p, 1);
  await p.evaluate(() => {
    event(active(), "start", "echo hello");
    event(active(), "end", "0");
  });
  await p.keyboard.press("Control+r");
  await p.locator("dialog input").press("Enter");
  await p.keyboard.press("Control+Shift+f");
  await p.locator("#filter").press("Enter");
  await p.keyboard.press("Control+p");
  await p.locator("dialog input").fill("均分窗格");
  await p.keyboard.press("Enter");
  assert.deepEqual(
    await p.evaluate(async () => {
      await active().queue;
      return sim.writes.map((x) => x.s);
    }),
    ["echo hello"],
  );
  await p.keyboard.press("Enter");
  await p.waitForFunction(() => sim.writes.length > 1);
  assert.deepEqual(await p.evaluate(() => sim.writes.map((x) => x.s)), [
    "echo hello",
    "\r",
  ]);
});
