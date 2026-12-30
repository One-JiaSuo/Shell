const test = require("node:test"),
  assert = require("node:assert/strict"),
  c = require("../ui/core.js"),
  { chromium } = require("playwright-core"),
  { pathToFileURL } = require("node:url"),
  path = require("node:path");
test("嵌套横竖同向均分，并保留其他方向手调比例", () => {
  let t = { id: 1 };
  for (let id = 2; id <= 4; id++) t = c.change(t, id - 1, { id }, "x");
  assert.equal(c.tracks(t, "x"), 4);
  assert.equal(c.fraction(t, 815), 200 / 810);
  t = c.change(t, 2, null);
  assert.deepEqual(
    c.leaves(t).map((p) => p.id),
    [1, 3, 4],
  );
  assert.equal(c.fraction(t, 610), 200 / 605);
  t.ratio = 0.38;
  t = c.change(t, 1, { id: 5 }, "y");
  assert.equal(t.ratio, 0.38);
  c.even(t);
  assert.equal(t.ratio, 0);
  assert.equal(c.tracks(t, "x"), 3);
});
test("PowerShell 完整路径、UNC 顺序及非法项整批拒绝", () => {
  const paths = ["C:\\数据 文件\\O'Brien.txt", "\\\\server\\team\\成本 $1.txt"];
  assert.equal(
    c.fileText(paths, "powershell"),
    "'C:\\数据 文件\\O''Brien.txt' '\\\\server\\team\\成本 $1.txt'",
  );
  assert.equal(c.fileText([...paths, "only.txt"], "pwsh"), null);
  assert.equal(c.fileText(["C:\\a\nb"], "powershell"), null);
  assert.equal(c.fileText(paths, "ssh"), null);
  assert.equal(c.fileText(["C:\\%temp%"], "cmd"), null);
});
test("本地布局禁止还原远程进程或超限布局", () => {
  const p = { name: "构建", dir: "C:\\work", num: 1, shell: "powershell" },
    t = { name: "项目", group: "", tree: p, focus: 0 };
  assert.ok(c.safeLayout({ tabs: Array(64).fill(t), active: 0 }));
  assert.ok(!c.safeLayout({ tabs: Array(65).fill(t), active: 0 }));
  p.shell = "ssh";
  assert.ok(!c.safeLayout({ tabs: [t], active: 0 }));
});
test("优先匹配历史、项目脚本，本地过滤私密输入", async () => {
  const hit = await c.candidates(
    "npm run ",
    "D:\\demo",
    [{ cmd: "npm run custom" }],
    async () => ["test:ui"],
  );
  assert.deepEqual(
    hit.map((v) => v[0]),
    ["npm run custom", "npm run test:ui"],
  );
  assert.deepEqual(await c.candidates(" token=", "", [], async () => []), []);
});
test("独立 Chromium 中操作真实终端前端：分屏、焦点、草稿、命令块、恢复和设置（模拟系统桥）", async () => {
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROME ||
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  try {
    const page = await browser.newPage({
        viewport: { width: 1180, height: 770 },
      }),
      errors = [];
    page.setDefaultTimeout(4000);
    page.on("pageerror", (err) => {
      errors.push(err.message);
      console.error(err.message);
    });
    page.on("console", (m) => {
      if (m.type() === "error") console.error(m.text().slice(0, 320));
    });
    await page.addInitScript(() => {
      const log = (window.testData = {
        writes: [],
        closed: [],
        queue: [],
        callbacks: {},
      });
      window.runtime = {
        EventsOn: (k, f) => (log.callbacks[k] = f),
        OnFileDrop: (f) => (log.drop = f),
        WindowToggleMaximise() {},
        WindowMinimise() {},
      };
      window.go = {
        main: {
          Host: {
            Home: async () => "C:\\Users\\Demo",
            Load: async () => "{}",
            Save: async (s) => (log.state = JSON.parse(s)),
            Start: async (r) => {
              log.queue.push(
                { Kind: "data", ID: r.ID, Text: btoa("PS " + r.Dir + "> ") },
                { Kind: "end", ID: r.ID, Text: "0" },
              );
              return r.Dir;
            },
            Pull: async () => log.queue.splice(0),
            Write: async (id, s) => log.writes.push([id, s]),
            Resize: async () => {},
            Pause: async () => {},
            Close: async (id) => log.closed.push(id),
            Candidates: async () => [],
            Clipboard: async () => ({
              Files: ["C:\\Projects\\前端 UI\\build.txt"],
            }),
          },
        },
      };
    });
    await page.goto(pathToFileURL(path.resolve("ui/index.html")).href);
    await page.waitForFunction(
      () => window.testData.state && document.querySelector(".pane .xterm"),
    );
    const press = (k) => page.keyboard.press(k);
    const waitReady = () =>
      page.waitForFunction(() =>
        all().every((p) => p.integrated && !p.starting),
      );
    await waitReady();
    await press("Control+d");
    await press("Control+d");
    await press("Control+d");
    await waitReady();
    assert.equal(await page.locator(".child").count(), 4);
    const widths = await page
      .locator(".pane:visible")
      .evaluateAll((a) => a.map((e) => e.clientWidth));
    assert.ok(Math.max(...widths) - Math.min(...widths) <= 1);
    await page.locator(".child").nth(1).hover();
    await page.locator(".child").nth(1).locator("button").click();
    assert.equal(await page.locator(".child").count(), 3);
    await press("Control+w");
    await press("Control+w");
    await page.waitForFunction(() => !document.querySelector(".child"));
    assert.equal(await page.locator(".pane").count(), 1);
    await press("Control+w");
    await page.waitForSelector("dialog[open]");
    await page.getByText("取消", { exact: true }).click();
    assert.equal(await page.locator(".pane").count(), 1);
    await press("Control+Shift+d");
    await waitReady();
    let h = await page
      .locator(".pane:visible")
      .evaluateAll((a) => a.map((e) => e.clientHeight));
    assert.equal(h.length, 2);
    assert.ok(Math.abs(h[0] - h[1]) <= 1);
    await page.locator(".pane").first().click();
    await page.keyboard.type("git ch");
    await page.waitForSelector("#suggest:not([hidden])");
    await press("ArrowRight");
    await page.waitForFunction(() =>
      testData.writes.some((e) => e[1] === "eckout"),
    );
    assert.equal(
      await page.evaluate(() => new Set(testData.writes.map((r) => r[0])).size),
      1,
    );
    await press("Control+w");
    await page.waitForSelector("dialog[open]");
    assert.match(await page.locator("dialog").innerText(), /尚未发送/);
    await page.getByText("取消", { exact: true }).click();
    assert.equal(await page.locator(".pane").count(), 2);
    await page.evaluate(() => {
      let ID = active().id;
      testData.queue.push(
        { ID, Kind: "start", Text: "git checkout demo" },
        { ID, Kind: "data", Text: btoa("Switched to branch demo\r\n") },
        { ID, Kind: "end", Text: "0" },
      );
    });
    await page.waitForSelector("#inline:not([hidden])");
    await press("Control+b");
    await page.waitForSelector("dialog[open] pre");
    assert.match(await page.locator("dialog pre").innerText(), /Switched/);
    await press("Escape");
    await press("Control+v");
    await page.waitForFunction(() =>
      testData.writes.some((e) => e[1].includes("前端 UI")),
    );
    await press("Control+Shift+s");
    await page.locator("dialog input").fill("前端开发");
    await page.getByText("保存", { exact: true }).click();
    await page.waitForFunction(() => testData.state.projects.length === 1);
    await page.evaluate(() => append(testData.state.projects[0].state));
    await waitReady();
    assert.equal(await page.locator(".card").count(), 2);
    assert.equal(await page.locator(".pane:visible").count(), 2);
    await press("Control+,");
    for (let title of ["终端", "工作区", "分屏", "交互", "命令", "外观"]) {
      await page
        .locator("dialog .segments")
        .getByText(title, { exact: true })
        .click();
      assert.ok((await page.locator(".setting").count()) >= 3);
    }
    await press("Escape");
    await page.setViewportSize({ width: 800, height: 480 });
    await page.waitForFunction(() => document.querySelector("aside").hidden);
    assert.ok(
      await page.evaluate(
        () => document.querySelector("#top").scrollWidth <= innerWidth,
      ),
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
