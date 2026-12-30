"use strict";
const $ = (s) => document.querySelector(s),
  elem = (tag, cls = "", txt) => {
    const a = document.createElement(tag);
    if (cls) a.className = cls;
    if (txt !== undefined) a.textContent = txt;
    return a;
  };
const icon = (name) =>
  lucide.createElement(lucide.icons[name] || lucide.icons.Circle);
const text = (t, c = "") => elem("span", c, t),
  gap = () => elem("div", "spacer"),
  sep = () => elem("div", "sep");
function button(name, title, fn, label = "", cls = "") {
  let b = elem("button", cls);
  b.title = title;
  b.setAttribute("aria-label", title);
  if (name) b.append(icon(name));
  if (label) b.append(text(label));
  b.onclick = (e) => {
    e.stopPropagation();
    Promise.resolve(fn(e)).catch(report);
  };
  return b;
}
const btn = (label, fn, cls = "") => button(null, label, fn, label, cls),
  S = $("#surface"),
  D = $("#modal"),
  Q = $("#filter"),
  M = $("#menu"),
  G = $("#suggest");
let native,
  rt,
  home = "",
  tabs = [],
  current = null,
  closed = [],
  sessions = new Map(),
  historyRows = [],
  stars = [],
  projects = [],
  hosts = [],
  paused = false,
  quitting = false,
  loading = true,
  forceSide = null,
  restoreOK = true;
const newID = () =>
    crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join(""),
  active = () => current?.focus,
  leaves = Core.leaves,
  all = () => tabs.flatMap((t) => leaves(t.tree)),
  remote = (p) => ["ssh", "sftp"].includes(p.shell),
  paneName = (p) => p.name || "终端 " + p.num;
const shellName = (s) =>
  ({
    powershell: "Windows PowerShell",
    pwsh: "PowerShell 7",
    cmd: "命令提示符",
    ssh: "SSH",
    sftp: "SFTP",
  })[s] || "PowerShell";
const tabName = (t) =>
  t.name || (!t.tree.axis ? t.focus.name : "") || shellName(t.focus.shell);
const shortPath = (dir) =>
  !cfg.fullPaths && home && (dir === home || dir.startsWith(home + "\\"))
    ? "~" + dir.slice(home.length)
    : dir;
const defaultCfg = {
  theme: "warp",
  opacity: 100,
  font: "Hack",
  size: 14,
  pad: 9,
  line: 1,
  cursor: "block",
  blink: false,
  scroll: 2000,
  rail: 222,
  fullPaths: false,
  compact: false,
  autoHide: true,
  sidebar: true,
  inherit: true,
  restore: false,
  confirm: false,
  skipIdleClose: false,
  skipLocalOpen: false,
  skipRetry: false,
  copySelect: false,
  pasteMode: "smart",
  links: true,
  doubleLinks: true,
  altMeta: true,
  space: false,
  split: "x",
  keep: false,
  homeSplit: false,
  dim: 88,
  titles: true,
  shell: "powershell",
  inline: true,
  integrate: true,
  suggest: true,
  remember: false,
  notice: true,
  command: "Ctrl+P",
};
let cfg = { ...defaultCfg },
  noticeTimer,
  saveTimer,
  saveQueue = Promise.resolve(),
  lastGood = null,
  deferredLayout = null,
  targetRevision = 0,
  privacyRevision = 0,
  pausePending = false,
  clean = false,
  questionResolve = null;
function toast(msg) {
  const n = $("#toast");
  n.textContent = msg;
  n.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (n.hidden = true), 3200);
}
function report(e) {
  console.error(e);
  if (D.open) {
    let old = D.querySelector(".error");
    if (!old) {
      old = elem("p", "error danger");
      D.append(old);
    }
    old.textContent = String(e);
  } else toast(String(e));
}
window.addEventListener("unhandledrejection", (e) => report(e.reason));
function focus() {
  if (
    !D.open &&
    active() &&
    M.hidden &&
    !["INPUT", "SELECT"].includes(document.activeElement.tagName)
  )
    active().term.focus();
}
function dismiss() {
  if (D.open) D.close();
  if (questionResolve) {
    const resolve = questionResolve;
    questionResolve = null;
    resolve(null);
  }
  D.replaceChildren();
  active()?.term.focus();
}
function open(title, wide = false) {
  targetRevision++;
  hideFloat();
  D.className = wide ? "wide" : "";
  const h = elem("h3");
  h.append(text(title), gap(), button("X", "关闭", dismiss));
  D.replaceChildren(h);
  if (!D.open) D.showModal();
  return D;
}
D.oncancel = (e) => {
  e.preventDefault();
  dismiss();
};
D.onclick = (e) => {
  if (e.target === D && !questionResolve) {
    const r = D.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      dismiss();
  }
};
function ask(title, note, fields = [], yes = "确认", danger = false) {
  if (questionResolve) return Promise.resolve(null);
  const d = open(title),
    boxes = [];
  if (note) d.append(elem("p", "", note));
  for (const [label, value = ""] of fields) {
    const row = elem("label", "setting"),
      input = elem("input");
    input.value = value;
    input.placeholder = label;
    input.maxLength = 255;
    row.append(text(label), input);
    d.append(row);
    boxes.push(input);
  }
  const actions = elem("div", "actions");
  const ok = () => {
    const r = questionResolve;
    questionResolve = null;
    let values = boxes.map((i) => i.value.trim());
    dismiss();
    r?.(values);
  };
  const cancel = btn("取消", dismiss);
  actions.append(cancel, btn(yes, ok, danger ? "danger on" : "primary"));
  d.append(actions);
  if (boxes.length) {
    boxes[0].focus();
    boxes[0].select();
    for (const box of boxes)
      box.onkeydown = (e) => {
        if (e.key === "Enter" && !e.isComposing) ok();
      };
  } else cancel.focus();
  return new Promise((r) => (questionResolve = r));
}
async function askRemember(key, label, title, note, yes, danger = false) {
  if (questionResolve) return false;
  if (key && cfg[key]) {
    if (D.open) dismiss();
    return true;
  }
  const approval = ask(title, note, [], yes, danger);
  const box = elem("input");
  if (key) {
    const option = elem("label", "remember-paste");
    box.type = "checkbox";
    box.id = "remember-" + key;
    option.append(box, text("记住选择，" + label));
    D.querySelector(".actions").before(option);
  }
  if (!(await approval)) return false;
  if (key && box.checked) {
    cfg[key] = true;
    if (key === "skipIdleClose") cfg.confirm = false;
    if (restoreOK) flush().catch(() => toast("偏好保存失败，仅本次运行生效"));
    else toast("配置文件不可用，仅本次运行生效");
  }
  return true;
}
function hideFloat() {
  M.hidden = true;
  G.hidden = true;
  acceptCandidate = null;
  G.replaceChildren();
  clearTimeout(completionTimer);
  completionSeq++;
}
function place(box, x, y) {
  box.hidden = false;
  box.style.left =
    Math.max(3, Math.min(x, innerWidth - box.offsetWidth - 5)) + "px";
  box.style.top =
    Math.max(3, Math.min(y, innerHeight - box.offsetHeight - 5)) + "px";
}
function menu(e, list) {
  hideFloat();
  M.replaceChildren();
  for (const entry of list) {
    if (!entry) {
      M.append(elem("hr"));
      continue;
    }
    const [label, action, hint = ""] = entry;
    const b = btn(label, () => {
      M.hidden = true;
      return action();
    });
    if (hint) b.append(elem("small", "", hint));
    M.append(b);
  }
  const r = e.currentTarget?.getBoundingClientRect();
  const atPointer = e.type === "contextmenu" || e.type === "mouseup";
  place(
    M,
    atPointer ? e.clientX : (r?.left ?? 15),
    atPointer ? e.clientY : (r?.bottom ?? 42),
  );
}
// 不让菜单按钮抢走终端的键盘焦点和选区。
M.addEventListener("mousedown", (e) => {
  if (e.target.closest("button")) e.preventDefault();
});
document.addEventListener(
  "pointerdown",
  (e) => {
    if (!M.contains(e.target) && !G.contains(e.target)) hideFloat();
  },
  true,
);
function snapshot() {
  const local = tabs.filter((t) => !remote(t.focus));
  const tree = (t) =>
    t.axis
      ? { axis: t.axis, ratio: t.ratio, a: tree(t.a), b: tree(t.b) }
      : { num: t.num, name: t.name, shell: t.shell, dir: t.dir };
  return {
    active: Math.max(0, local.indexOf(current)),
    tabs: local.map((t) => ({
      name: t.name,
      pin: t.pin,
      group: t.group,
      color: t.color,
      fold: t.fold,
      wasSplit: !!t.wasSplit,
      tree: tree(t.tree),
      focus: leaves(t.tree).indexOf(t.focus),
    })),
  };
}
function state() {
  if (cfg.restore) {
    const next = snapshot();
    if (!next.tabs.length) lastGood = null;
    else if (Core.safeLayout(next)) lastGood = next;
  } else lastGood = null;
  return {
    version: 1,
    clean,
    settings: cfg,
    layout: lastGood,
    deferredLayout: cfg.restore ? deferredLayout : null,
    projects,
    hosts,
    stars,
    history: cfg.remember
      ? historyRows.slice(0, 200).map(({ cmd, dir, time, code, elapsed }) => ({
          cmd,
          dir,
          time,
          code,
          elapsed,
        }))
      : [],
  };
}
function flush() {
  clearTimeout(saveTimer);
  if (!restoreOK || loading) return Promise.resolve();
  const data = JSON.stringify(state());
  saveQueue = saveQueue.catch(() => {}).then(() => native.Save(data));
  return saveQueue;
}
function schedule() {
  if (!loading && !quitting) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => flush().catch(report), 400);
  }
}
function fonts() {
  return '"' + cfg.font + '",Consolas,"Microsoft YaHei UI",monospace';
}
function colors() {
  const light = document.documentElement.dataset.theme === "light";
  return {
    background: getComputedStyle(document.documentElement)
      .getPropertyValue("--bg")
      .trim(),
    foreground: light ? "#202330" : "#dde6f3",
    cursor: light ? "#24262f" : "#e6e9f0",
    selectionBackground: light ? "#c4d5e9" : "#3c506d",
    black: "#22252e",
    blue: "#7da9ef",
    green: "#80d6aa",
    yellow: "#f1ca85",
    red: "#f58686",
    cyan: "#6ed5cf",
    magenta: "#cf9bef",
  };
}
let appliedOpacity = 100,
  applyingOpacity = false;
async function updateOpacity() {
  if (applyingOpacity) return;
  applyingOpacity = true;
  try {
    while (cfg.opacity !== appliedOpacity) {
      const requested = cfg.opacity;
      try {
        await native.SetOpacity(requested);
        appliedOpacity = requested;
      } catch (err) {
        if (cfg.opacity !== requested) continue;
        cfg.opacity = appliedOpacity;
        const slider = $("#pref-opacity");
        if (slider) {
          slider.value = appliedOpacity;
          slider.previousElementSibling.textContent = appliedOpacity + "%";
        }
        toast(String(err));
        if (slider) {
          let note = D.querySelector(".notes");
          if (note) note.textContent = String(err);
        }
      }
    }
  } finally {
    applyingOpacity = false;
    schedule();
  }
}
function appearance() {
  if (cfg.opacity !== appliedOpacity) updateOpacity();
  let el = document.documentElement;
  el.dataset.theme =
    cfg.theme === "system"
      ? matchMedia("(prefers-color-scheme:light)").matches
        ? "light"
        : "warp"
      : cfg.theme;
  el.style.setProperty("--pad", cfg.pad + "px");
  el.style.setProperty("--rail", cfg.rail + "px");
  el.style.setProperty("--dim", cfg.dim / 100);
  $("aside").hidden =
    !cfg.sidebar || (cfg.autoHide && innerWidth < 880 && !forceSide);
  for (const p of sessions.values())
    p.term.options = {
      theme: colors(),
      fontSize: cfg.size,
      fontFamily: fonts(),
      lineHeight: cfg.line,
      cursorStyle: cfg.cursor,
      cursorBlink: cfg.blink,
    };
  if (current) render();
}
function header() {
  const top = $("#top");
  const brand = elem("div", "brand");
  brand.append(icon("SquareTerminal"), text("toshell"));
  const title = text("", "cut bar-title");
  title.id = "winTitle";
  top.replaceChildren(
    brand,
    button("PanelLeft", "侧栏 · Ctrl+Shift+L", toggleSide),
    button("Search", "搜索命令与会话 · " + cfg.command, palette),
    sep(),
    btn("项目", projectMenu),
    btn("服务器", hostMenu),
    btn("终端", actionsMenu),
    title,
    gap(),
    button("Plus", "新建会话 · Ctrl+T", () => newTab()),
    button("Layers", "命令块 · Ctrl+B", () => journal("blocks")),
    button("History", "历史与收藏 · Ctrl+R", () => journal("history")),
    button("TextSearch", "查找输出 · Ctrl+F", find),
    sep(),
    button("Columns2", "向右分屏 · Ctrl+D", () => split("x")),
    button("Rows2", "向下分屏 · Ctrl+Shift+D", () => split("y")),
    button("Maximize", "放大或还原窗格 · Ctrl+Shift+Enter", zoom),
    button("Settings2", "设置 · Ctrl+,", () => settings()),
    sep(),
    button("Minus", "最小化", () => rt.WindowMinimise(), "", "sys"),
    button(
      "Square",
      "最大化或还原",
      () => rt.WindowToggleMaximise(),
      "",
      "sys",
    ),
    button("X", "关闭窗口", exitApp, "", "sys"),
  );
  $("#lens").replaceChildren(icon("Search"));
  $("#bottom").replaceChildren(
    button("FolderOpen", "选择文件夹新建", openDir),
    button("LayoutTemplate", "保存项目布局", saveProject),
    gap(),
    button("CircleHelp", "快捷键", guide),
    button("Settings", "偏好设置", () => settings()),
  );
}
function toggleSide() {
  cfg.sidebar = $("aside").hidden;
  forceSide = cfg.sidebar;
  if (!cfg.sidebar) Q.value = "";
  appearance();
  active()?.term.focus();
  schedule();
}
function setFocus(t, p = t.focus, clear = true) {
  if (!tabs.includes(t) || sessions.get(p.id) !== p) return;
  hideFloat();
  if (current !== t || p !== active()) {
    targetRevision++;
    resetFind();
    if (t.focus !== p) t.zoom = false;
  }
  if (clear) Q.value = "";
  current = t;
  t.focus = p;
  render();
  if (!D.open) p.term.focus();
  schedule();
}
function matchPanes(t) {
  return leaves(t.tree).filter((p) =>
    Core.matches(
      Q.value,
      tabName(t),
      t.group,
      paneName(p),
      "终端 " + p.num,
      p.dir,
      shortPath(p.dir),
    ),
  );
}
function renderSide() {
  const wrap = $("#tabs");
  if (!current) return;
  const y = wrap.scrollTop;
  const nodes = [];
  let visible = 0,
    count = 0,
    prior = "";
  for (const t of tabs) {
    const hit = matchPanes(t);
    if (!hit.length) continue;
    visible++;
    count += hit.length;
    if (t.group && prior !== t.group)
      nodes.push(elem("div", "group cut", t.group));
    prior = t.group;
    const key = JSON.stringify([
      t.name,
      t.group,
      t.pin,
      t.fold,
      t.color,
      cfg.compact,
      !!Q.value,
      !!t.tree.axis,
      hit.map((p) => [p.id, p.name]),
    ]);
    if (t.card && t.key === key) {
      t.card.classList.toggle("active", t === current);
      const label = t.card.querySelector(".name");
      const title = (t.pin ? "◆  " : "") + tabName(t);
      if (label.firstChild.textContent !== title)
        label.firstChild.textContent = title;
      label.title = tabName(t) + "\n" + t.focus.dir;
      if (!cfg.compact) label.lastChild.textContent = shortPath(t.focus.dir);
      const symbol = t.card.querySelector(".symbol");
      if (symbol) symbol.style.color = t.focus.busy ? "var(--ok)" : "";
      t.card.querySelectorAll(".child").forEach((el, i) => {
        el.classList.toggle("selected", hit[i] === active());
        el.classList.toggle("busy", hit[i].busy);
      });
      nodes.push(t.card);
      continue;
    }
    const card = elem(
      "section",
      "card" + (t === current ? " active" : "") + (t.color ? " marker" : ""),
    );
    if (t.color) card.style.setProperty("--mark", t.color);
    card.draggable = true;
    card.ondragstart = (e) =>
      e.dataTransfer.setData("application/x-toshell-tab", t.id);
    card.ondragover = (e) => {
      if (e.dataTransfer.types.includes("application/x-toshell-tab"))
        e.preventDefault();
    };
    card.ondrop = (e) => {
      const a = tabs.find(
        (i) => i.id === e.dataTransfer.getData("application/x-toshell-tab"),
      );
      if (!a || a === t || a.pin !== t.pin) return;
      e.preventDefault();
      let idx = tabs.indexOf(t);
      tabs.splice(tabs.indexOf(a), 1);
      tabs.splice(idx, 0, a);
      renderSide();
      schedule();
    };
    const row = elem("div", "row"),
      multi = !!t.tree.axis;
    const entry = elem("div", "name cut");
    entry.append(text((t.pin ? "◆  " : "") + tabName(t)));
    if (!cfg.compact)
      entry.append(elem("span", "sub cut", shortPath(t.focus.dir)));
    entry.title = tabName(t) + "\n" + t.focus.dir;
    if (multi)
      row.append(
        button(
          t.fold && !Q.value ? "ChevronRight" : "ChevronDown",
          "展开或折叠",
          () => {
            t.fold = !t.fold;
            renderSide();
            schedule();
          },
        ),
      );
    else {
      const symbol = elem("span", "symbol");
      symbol.append(icon(remote(t.focus) ? "Server" : "Terminal"));
      if (t.focus.busy) symbol.style.color = "var(--ok)";
      row.append(symbol);
    }
    row.append(entry);
    if (!remote(t.focus))
      row.append(button("Plus", "在此会话中分屏", () => split(cfg.split, t)));
    row.append(button("Ellipsis", "管理会话", (e) => tabMenu(e, t)));
    row.onclick = () => setFocus(t, Q.value ? hit[0] : t.focus);
    row.ondblclick = (e) => {
      if (!e.target.closest("button")) rename(t);
    };
    row.oncontextmenu = (e) => {
      e.preventDefault();
      tabMenu(e, t);
    };
    card.append(row);
    if (multi && (!t.fold || Q.value))
      for (const p of hit) {
        let child = elem(
          "div",
          "child" +
            (p === active() ? " selected" : "") +
            (p.busy ? " busy" : ""),
        );
        child.append(
          elem("i", "dot"),
          text(paneName(p), "cut"),
          gap(),
          button("X", "只关闭此终端", () => closePane(t, p)),
        );
        child.onclick = () => setFocus(t, p);
        child.ondblclick = () => rename(p);
        child.oncontextmenu = (e) => {
          e.preventDefault();
          menu(e, [
            ["重命名终端", () => rename(p)],
            [
              "定位并放大",
              () => {
                setFocus(t, p);
                zoom();
              },
            ],
            ["只关闭此终端", () => closePane(t, p)],
          ]);
        };
        card.append(child);
      }
    t.card = card;
    t.key = key;
    nodes.push(card);
  }
  if (!visible) nodes.push(elem("div", "empty", "没有匹配的终端"));
  const wanted = new Set(nodes);
  for (const node of [...wrap.children]) if (!wanted.has(node)) node.remove();
  nodes.forEach((node, i) => {
    if (wrap.children[i] !== node)
      wrap.insertBefore(node, wrap.children[i] || null);
  });
  wrap.scrollTop = y;
  $("#rail").replaceChildren(
    text("会话 " + visible + "  ·  终端 " + count),
    gap(),
    button("Plus", "新建会话", () => newTab()),
  );
  $("#cancelFilter").hidden = !Q.value;
  $("#winTitle").textContent = tabName(current);
}
function tabMenu(e, t) {
  menu(e, [
    ["重命名会话", () => rename(t)],
    ["重命名当前终端", () => rename(t.focus)],
    [
      t.pin ? "取消置顶" : "置顶会话",
      () => {
        t.pin = !t.pin;
        sortTabs();
      },
    ],
    [
      "设置分组",
      async () => {
        const a = await ask(
          "设置分组",
          "留空可移出分组。",
          [["分组名", t.group]],
          "保存",
        );
        if (a) {
          t.group = a[0];
          sortTabs();
        }
      },
    ],
    ["颜色标记", () => colorsMenu(t)],
    null,
    ["复制完整路径", () => copy(t.focus.dir)],
    ["关闭整个会话", () => closeTab(t)],
  ]);
}
function colorsMenu(t) {
  const d = open("颜色标记");
  for (const [name, value] of [
    ["默认", ""],
    ["橙色", "#e3a464"],
    ["绿色", "#82cda6"],
    ["紫色", "#c29be9"],
    ["粉色", "#ed94bb"],
  ]) {
    let b = btn(name, () => {
      t.color = value;
      dismiss();
      renderSide();
      schedule();
    });
    b.style.color = value;
    d.append(b);
  }
}
function sortTabs() {
  tabs.sort(
    (a, b) => Number(b.pin) - Number(a.pin) || a.group.localeCompare(b.group),
  );
  renderSide();
  schedule();
}
async function rename(item) {
  const answer = await ask(
    item.tree ? "重命名会话" : "重命名终端",
    "留空可恢复默认名称。",
    [["名称", item.name]],
    "保存",
  );
  if (answer) {
    item.name = answer[0].slice(0, 64);
    render();
    schedule();
  }
}
function inline() {
  const box = $("#inline"),
    p = active();
  let records = historyRows.filter((e) => e.id === p.id);
  const item = records[p.index || 0];
  box.replaceChildren();
  box.hidden = !cfg.inline || paused || !item;
  if (box.hidden) return;
  let bar = elem("div", "stream");
  const shift = (n) => {
    p.index = Math.max(0, Math.min(records.length - 1, (p.index || 0) + n));
    inline();
  };
  bar.append(
    button("ChevronLeft", "上一条命令", () => shift(1)),
    button("ChevronRight", "下一条命令", () => shift(-1)),
    button(p.expand ? "ChevronDown" : "ChevronUp", "展开或收起", () => {
      p.expand = !p.expand;
      inline();
      p.term.focus();
    }),
    text("$ " + item.cmd, "cut"),
    text(status(item), item.code ? "danger" : "ok"),
    button("Terminal", "复制命令", () => copy(item.cmd)),
    button("Copy", "复制输出", () => copy(item.output)),
    button("X", "隐藏命令块", toggleInline),
  );
  box.append(bar);
  if (p.expand) box.append(elem("pre", "", item.output || "（无输出）"));
}
let speechOwner = null;
function speechLine(value) {
  const line = value.replace(/\r\n|[\r\n\t\u2028\u2029]/g, " ");
  return line.trim() &&
    Core.safe(line) &&
    new TextEncoder().encode(line).length <= 16384
    ? line
    : null;
}
function closeSpeech(restore = false) {
  if (!speechOwner) return;
  const p = speechOwner;
  speechOwner = null;
  p.speechDraft = p.speechInput.value;
  p.speechInput = null;
  $("#speech")?.remove();
  if (restore && p === active()) p.term.focus();
}
function toggleSpeech() {
  const p = active();
  if (!p || D.open) return;
  if (speechOwner) {
    closeSpeech(true);
    return;
  }
  if (p.exited || p.failed || p.starting) return toast("终端尚未就绪");
  resetFind();
  hideFloat();
  targetRevision++;
  const bar = elem("div", "speech"),
    input = elem("input");
  bar.id = "speech";
  speechOwner = p;
  p.speechInput = input;
  input.value = p.speechDraft || "";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = "使用微信输入法的语音键说话，回车只填入";
  input.setAttribute("aria-label", "语音转写草稿");
  let composing = false;
  input.oncompositionstart = () => {
    composing = true;
  };
  input.oncompositionend = () => {
    composing = false;
  };
  function apply() {
    if (
      composing ||
      p !== active() ||
      D.open ||
      !sessions.has(p.id) ||
      p.exited ||
      p.failed ||
      p.speechInput !== input ||
      quitting
    )
      return;
    const line = speechLine(input.value);
    if (!line) return toast("请输入有效的单行转写文本");
    closeSpeech(true);
    p.speechDraft = "";
    p.term.paste(line);
  }
  input.onkeydown = (e) => {
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      apply();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      closeSpeech(true);
    }
  };
  bar.append(
    icon("Mic"),
    input,
    btn("填入", apply, "primary"),
    button("X", "收起并保留草稿", () => closeSpeech(true)),
  );
  $("footer").before(bar);
  input.focus();
}
function footer() {
  const p = active();
  if (speechOwner && (speechOwner !== p || p?.exited)) closeSpeech();
  if (!p) return;
  const state = paused
    ? "记录已暂停"
    : p.starting
      ? "启动中"
      : p.failed
        ? "启动失败"
        : p.exited
          ? "已断开"
          : p.busy
            ? "运行中"
            : "就绪";
  const note = current.zoom
    ? "已放大"
    : leaves(current.tree).length + " 个窗格";
  let dir = btn(
    shortPath(p.dir),
    () => (remote(p) ? copy(p.dir) : native.ShowFolder(p.dir)),
    "cut",
  );
  dir.title = (remote(p) ? "复制本地路径：" : "在资源管理器中打开：") + p.dir;
  dir.style.display = "block";
  $("footer").replaceChildren(
    text("●", p.failed || p.exited ? "danger" : paused ? "warn" : "ok"),
    button(
      paused ? "CirclePlay" : "CirclePause",
      paused ? "恢复记录与补全" : "暂停记录与补全",
      pause,
      state,
      paused ? "warn" : "",
    ),
    sep(),
    dir,
    button("Copy", "复制当前路径 · Ctrl+Alt+C", () => copy(p.dir)),
    button("Mic", "语音输入栏 · Ctrl+Shift+M", toggleSpeech),
    gap(),
    text(current.tree.axis ? paneName(p) + " · " + note : note, "cut"),
    sep(),
    text(p.term.cols + " × " + p.term.rows),
    sep(),
    text(cfg.size + " px"),
  );
}
let statusFrame;
function refreshStatus() {
  if (statusFrame) return;
  statusFrame = requestAnimationFrame(() => {
    statusFrame = 0;
    if (!current) return;
    renderSide();
    footer();
  });
}
function layout() {
  if (!current) return;
  S.querySelectorAll(".divider").forEach((x) => x.remove());
  const show = new Set(current.zoom ? [active()] : leaves(current.tree));
  for (const p of sessions.values()) p.el.hidden = !show.has(p);
  function rect(t, x, y, w, h) {
    if (!t.axis) {
      const p = t;
      p.el.classList.toggle("focused", p === active());
      p.cap.hidden = !current.tree.axis || !cfg.titles;
      p.caption.textContent = paneName(p) + "  ·  " + shortPath(p.dir);
      Object.assign(p.el.style, {
        left: x + "px",
        top: y + "px",
        width: w + "px",
        height: h + "px",
      });
      return;
    }
    const horizontal = t.axis === "x",
      len = horizontal ? w : h,
      gap = Math.min(5, Math.floor(len / Math.max(1, Core.tracks(t, t.axis)))),
      free = len - gap,
      minSize = horizontal ? 72 : 54,
      left = Core.tracks(t.a, t.axis),
      right = Core.tracks(t.b, t.axis),
      minLeft = left * minSize + (left - 1) * gap,
      minRight = right * minSize + (right - 1) * gap,
      preferred = Math.round(free * Core.fraction(t, len, gap)),
      first =
        free >= minLeft + minRight
          ? Math.max(minLeft, Math.min(free - minRight, preferred))
          : Math.round(
              ((free - (left + right - 2) * gap) * left) / (left + right) +
                (left - 1) * gap,
            ),
      second = free - first;
    rect(t.a, x, y, horizontal ? first : w, horizontal ? h : first);
    rect(
      t.b,
      horizontal ? x + first + gap : x,
      horizontal ? y : y + first + gap,
      horizontal ? second : w,
      horizontal ? h : second,
    );
    const bar = elem("div", "divider " + t.axis);
    Object.assign(bar.style, {
      left: (horizontal ? x + first : x) + "px",
      top: (horizontal ? y : y + first) + "px",
      width: (horizontal ? gap : w) + "px",
      height: (horizontal ? h : gap) + "px",
    });
    bar.ondblclick = () => balance();
    bar.onpointerdown = (e) => {
      e.preventDefault();
      const start = horizontal ? e.clientX : e.clientY;
      drag((ev) => {
        t.ratio = Math.min(
          0.91,
          Math.max(
            0.09,
            (first + (horizontal ? ev.clientX : ev.clientY) - start) /
              Math.max(1, free),
          ),
        );
        layout();
      });
    };
    S.append(bar);
  }
  rect(
    current.zoom ? active() : current.tree,
    0,
    0,
    S.clientWidth,
    S.clientHeight,
  );
  // 先按新尺寸适配，再允许下一包输出写入，避免缩放后提示符仍按旧列数折行。
  for (const p of show) {
    if (
      p.el.isConnected &&
      !p.el.hidden &&
      p.el.clientWidth > 32 &&
      p.el.clientHeight > 32
    )
      p.fit.fit();
  }
  footer();
}
function drag(fn) {
  document.addEventListener("pointermove", fn);
  const done = () => {
    document.removeEventListener("pointermove", fn);
    document.removeEventListener("pointerup", done);
    window.removeEventListener("blur", done);
    schedule();
  };
  window.addEventListener("blur", done);
  document.addEventListener("pointerup", done);
}
function render() {
  renderSide();
  inline();
  layout();
}
function balance() {
  current.zoom = false;
  Core.even(current.tree);
  layout();
  schedule();
  active().term.focus();
}
function zoom() {
  if (!current.tree.axis) return;
  current.zoom = !current.zoom;
  layout();
  active().term.focus();
}
function adjacent(dx, dy) {
  if (current.zoom) return;
  const a = active().el.getBoundingClientRect();
  let best = Infinity,
    chosen;
  for (const p of leaves(current.tree)) {
    if (p === active()) continue;
    const b = p.el.getBoundingClientRect(),
      distance =
        dx > 0
          ? b.left - a.right
          : dx < 0
            ? a.left - b.right
            : dy > 0
              ? b.top - a.bottom
              : a.top - b.bottom,
      overlap = dx
        ? Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
        : Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const cost = dx
      ? Math.abs(a.top + a.bottom - b.top - b.bottom)
      : Math.abs(a.left + a.right - b.left - b.right);
    if (distance >= 0 && distance <= 6 && overlap > 0 && cost < best) {
      best = cost;
      chosen = p;
    }
  }
  if (chosen) setFocus(current, chosen);
}
function resolveTarget(group) {
  if (group && !tabs.includes(group)) return null;
  let hits = Q.value.trim()
    ? (group ? [group] : tabs).flatMap(matchPanes)
    : [group?.focus || active()];
  if (hits.length !== 1) {
    toast(hits.length ? "请先选中一个终端" : "没有匹配的终端");
    return null;
  }
  let p = hits[0];
  if (!p || sessions.get(p.id) !== p) return null;
  if (p !== active() || Q.value) setFocus(p.tab, p);
  return p;
}
function split(axis, group) {
  let p = resolveTarget(group);
  if (!p) return;
  if (remote(p)) return toast("远程连接使用独立会话");
  if (sessions.size >= 64) return toast("最多 64 个终端");
  let t = current;
  t.zoom = false;
  t.fold = false;
  t.wasSplit = true;
  let newPane = makePane(t, {
    dir: cfg.homeSplit ? home : p.dir,
    num: Math.max(...leaves(t.tree).map((x) => x.num)) + 1,
    shell: p.shell,
  });
  t.tree = Core.change(t.tree, p.id, newPane, axis);
  setFocus(t, cfg.keep ? p : newPane);
  start(newPane);
}
function newTab(descriptor = {}) {
  if (sessions.size >= 64) return toast("最多 64 个终端");
  const t = {
    id: newID(),
    name: descriptor.title || "",
    group: descriptor.group || "",
    pin: !!descriptor.pin,
    color: descriptor.color || "",
    zoom: false,
    fold: false,
  };
  t.tree = t.focus = makePane(t, {
    dir: cfg.inherit && !remote(active() || {}) ? active()?.dir || home : home,
    ...descriptor,
  });
  tabs.push(t);
  setFocus(t);
  if (t.pin) sortTabs();
  start(t.focus);
  return t;
}
function removePane(p) {
  if (speechOwner === p) closeSpeech();
  if (p === active()) {
    resetFind();
    hideFloat();
    targetRevision++;
  }
  queuedBytes -= p.backlog;
  p.backlog = 0;
  sessions.delete(p.id);
  p.el.remove();
  p.term.dispose();
  if (!p.starting && !p.exited && !p.failed) native.Close(p.id).catch(report);
  historyRows.forEach((e) => {
    if (e.id === p.id) delete e.output;
  });
  p.capture = null;
}
async function closePane(t, p, ended = false) {
  if (quitting || !sessions.has(p.id) || !tabs.includes(t)) return;
  if (!t.tree.axis) return closeTab(t, ended);
  if (!ended && !(await canClose([p]))) return;
  if (quitting || !sessions.has(p.id) || !tabs.includes(t)) return;
  const target = Core.path(t.tree, p.id)?.at(-2);
  if (!target) return;
  const sibling = leaves(target.a === p ? target.b : target.a)[0];
  t.tree = Core.change(t.tree, p.id, null);
  removePane(p);
  if (t.focus === p) t.focus = sibling;
  if (!t.tree.axis) t.zoom = false;
  if (!t.tree.axis) t.fold = false;
  if (
    Q.value &&
    document.activeElement !== Q &&
    !tabs.some((tab) => matchPanes(tab).length)
  )
    Q.value = "";
  if (t === current) {
    render();
    focus();
  } else renderSide();
  schedule();
}
async function canClose(ps, force = false) {
  let drafts = ps.some(
      (p) =>
        p.draft ||
        p.input ||
        p.composing ||
        (p.speechInput?.value ?? p.speechDraft),
    ),
    busy = ps.some(
      (p) =>
        !p.failed &&
        !p.exited &&
        (p.busy ||
          p.sent ||
          p.starting ||
          p.writing ||
          remote(p) ||
          !p.integrated ||
          p.term.buffer.active.type === "alternate"),
    );
  if (!force && !cfg.confirm && !busy && !drafts && ps.length === 1)
    return true;
  const idle =
    ps.length === 1 &&
    !drafts &&
    !busy &&
    !remote(ps[0]) &&
    (ps[0].known || ps[0].failed || ps[0].exited);
  return askRemember(
    idle ? "skipIdleClose" : null,
    "以后单个空闲终端直接关闭",
    "确认关闭 " + ps.length + " 个终端？",
    (drafts ? "有尚未发送的输入，关闭后无法恢复。\n" : "") +
      (busy ? "可能有任务仍在运行。" : "") +
      "关闭将结束这些进程。",
    "关闭",
    true,
  );
}
async function closeTab(t, ended = false) {
  if (quitting || !tabs.includes(t)) return;
  let ps = leaves(t.tree);
  if (
    !ended &&
    !(await canClose(ps, tabs.length === 1 || t.focus.num > 1 || t.wasSplit))
  )
    return;
  if (
    quitting ||
    !tabs.includes(t) ||
    leaves(t.tree).length !== ps.length ||
    ps.some((p) => !sessions.has(p.id))
  )
    return;
  if (!ended && !remote(t.focus)) {
    closed.unshift(
      snapshot().tabs[tabs.filter((tab) => !remote(tab.focus)).indexOf(t)],
    );
    closed = closed.slice(0, 10);
  }
  let idx = tabs.indexOf(t);
  tabs.splice(idx, 1);
  ps.forEach(removePane);
  if (!tabs.length) {
    current = null;
    return exitApp(true);
  }
  if (t === current) {
    const next = tabs[Math.min(idx, tabs.length - 1)];
    if (ended && document.activeElement === Q) {
      current = next;
      render();
    } else setFocus(next);
  } else renderSide();
  schedule();
}
function reopen() {
  const desc = closed[0];
  if (!desc) return toast("没有可重开的会话");
  if (sessions.size + leaves(desc.tree).length > 64)
    return toast("超过 64 个终端，未重开会话");
  if (append({ tabs: [desc], active: 0 })) closed.shift();
}
async function exitApp(already = false) {
  if (quitting) return;
  if (questionResolve) return;
  if (already !== true && sessions.size && !(await canClose(all(), true)))
    return;
  quitting = true;
  clean = true;
  try {
    await flush();
  } catch (e) {
    if (!(await ask("保存失败，仍退出？", String(e), [], "仍然退出", true))) {
      quitting = false;
      clean = false;
      if (!current) newTab();
      pump();
      return;
    }
  }
  await native.Exit();
}
let completionTimer,
  completionSeq = 0,
  candidateIndex = 0,
  acceptCandidate = null;
function makePane(t, opt = {}) {
  const p = {
    tab: t,
    id: newID(),
    dir: opt.dir || home,
    num: opt.num || 1,
    name: opt.name || "",
    host: opt.host || "",
    port: opt.port || 0,
    shell: opt.shell || cfg.shell,
    input: "",
    draft: false,
    known: false,
    busy: false,
    starting: true,
    queue: Promise.resolve(),
    writing: 0,
    backlog: 0,
    cycle: 0,
    editRevision: 0,
    pasteID: 0,
    index: 0,
  };
  sessions.set(p.id, p);
  p.el = elem("div", "pane");
  p.el.dataset.id = p.id;
  p.cap = elem("div", "cap");
  p.caption = text("", "cut");
  p.cap.append(
    p.caption,
    button("Maximize2", "放大当前终端", () => {
      setFocus(t, p);
      zoom();
    }),
    button("X", "关闭此终端", () => closePane(t, p), "", "red"),
  );
  p.cap.ondblclick = () => {
    setFocus(t, p);
    zoom();
  };
  p.view = elem("div", "term");
  p.el.append(p.cap, p.view);
  S.append(p.el);
  const term = (p.term = new Terminal({
    fontSize: cfg.size,
    fontFamily: fonts(),
    lineHeight: cfg.line,
    cursorBlink: cfg.blink,
    cursorStyle: cfg.cursor,
    theme: colors(),
    scrollback: cfg.scroll,
    allowProposedApi: false,
    allowTransparency: false,
    windowsPty: { backend: "conpty" },
    rightClickSelectsWord: false,
    screenReaderMode: false,
  }));
  p.fit = new FitAddon.FitAddon();
  p.search = new SearchAddon.SearchAddon();
  term.loadAddon(p.fit);
  term.loadAddon(p.search);
  term.loadAddon(
    new WebLinksAddon.WebLinksAddon((ev, uri) => {
      if (p !== active() || D.open || !sessions.has(p.id) || ev.button !== 0)
        return;
      if (
        ev.ctrlKey
          ? cfg.links && ev.detail < 2
          : cfg.doubleLinks && ev.detail === 2
      )
        native.Link(uri).catch(report);
    }),
  );
  term.open(p.view);
  // 语音输入法可直接提交一整段替换文本，并非每次都触发键盘事件。普通组合输入仍交给 xterm。
  function receiveCommit(e) {
    if (
      e.isComposing ||
      p.composing ||
      p.endingComposition ||
      !e.data ||
      e.target !== term.textarea
    )
      return;
    const replacement = [
      "insertReplacementText",
      "insertFromDictation",
      "insertFromComposition",
    ].includes(e.inputType);
    if (
      !replacement &&
      !(
        e.inputType === "insertText" &&
        e.data.length > 1 &&
        e.type === "beforeinput"
      )
    )
      return;
    if (e.type === "beforeinput" && !e.cancelable) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === "input") e.target.value = "";
    if (
      p !== active() ||
      document.activeElement !== term.textarea ||
      D.open ||
      quitting ||
      !sessions.has(p.id) ||
      p.starting ||
      p.exited ||
      p.failed
    )
      return;
    const line = speechLine(e.data);
    if (line) term.paste(line);
  }
  p.view.addEventListener("beforeinput", receiveCommit, true);
  p.view.addEventListener("input", receiveCommit, true);
  p.view.addEventListener("compositionstart", () => {
    p.editRevision++;
    p.composing = true;
    hideFloat();
  });
  p.view.addEventListener("compositionend", () => {
    p.composing = false;
    p.endingComposition = true;
    setTimeout(() => (p.endingComposition = false), 0);
  });
  term.attachCustomKeyEventHandler((e) => {
    if (
      !cfg.altMeta &&
      e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.isComposing &&
      e.key.length === 1
    )
      return false;
    if (e.type === "keydown" && e.key === "Insert" && e.shiftKey) {
      e.preventDefault();
      paste(p).catch(report);
      return false;
    }
    return true;
  });
  term.onData((s) => {
    if (p !== active() || D.open || quitting || !sessions.has(p.id)) return;
    if (p.starting || p.failed || p.exited) return toast("终端尚未就绪");
    if (
      (p.composing || p.endingComposition) &&
      s.length > 1 &&
      !s.startsWith("\x1b")
    ) {
      s = speechLine(s);
      if (!s) return;
    }
    p.editRevision++;
    trackInput(p, s);
    write(p, s);
  });
  term.onResize(({ cols, rows }) => {
    if (!p.starting && !p.failed && !p.exited) resizePane(p, cols, rows);
  });
  p.el.addEventListener(
    "pointerdown",
    (e) => {
      if (e.target.closest("button")) return;
      if (active() !== p || Q.value) setFocus(t, p);
      if (!p.term.hasSelection()) term.focus();
    },
    true,
  );
  p.el.addEventListener("pointerup", (e) => {
    if (e.button === 0 && cfg.copySelect && term.hasSelection())
      copy(term.getSelection()).catch(report);
  });
  // 在 xterm 把右键编码成鼠标输入之前接管。Alt+右键仍可交给前台程序。
  const passRight = (e) => e.altKey && term.modes.mouseTrackingMode !== "none";
  p.el.addEventListener(
    "mousedown",
    (e) => {
      if (e.button !== 2 || passRight(e)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  p.el.addEventListener(
    "mousemove",
    (e) => {
      if (!M.hidden && !e.buttons) e.stopPropagation();
    },
    true,
  );
  function terminalMenu(e) {
    if (e.type === "mouseup" && e.button !== 2) return;
    e.preventDefault();
    if (passRight(e)) return;
    e.stopPropagation();
    if (!M.hidden || D.open || sessions.get(p.id) !== p) return;
    const selection = term.getSelection();
    if (active() !== p || Q.value) setFocus(t, p);
    else term.focus();
    menu(e, [
      ["复制", () => copy(selection), "Ctrl+Shift+C"],
      ["粘贴", () => paste(p), "Ctrl+V"],
      ["仅粘贴完整路径", () => paste(p, null, true), "Ctrl+Alt+V"],
      ["全选", () => term.selectAll()],
      ["查找输出", find, "Ctrl+F"],
      ["当前命令块", () => journal("blocks"), "Ctrl+B"],
      ["历史与收藏", () => journal("history"), "Ctrl+R"],
      null,
      ["向右分屏", () => split("x")],
      ["向下分屏", () => split("y")],
      [t.zoom ? "还原窗格" : "放大窗格", zoom, "Ctrl+Shift+Enter"],
      ["重命名终端", () => rename(p)],
      ["复制完整路径", () => copy(p.dir)],
      ["关闭此终端", () => closePane(t, p)],
    ]);
  }
  // 部分 WebView2 环境不触发 contextmenu；同一次点击只显示一次菜单。
  p.el.addEventListener("contextmenu", terminalMenu, true);
  p.el.addEventListener("mouseup", terminalMenu, true);
  return p;
}
async function resizePane(p, cols, rows) {
  p.size = [cols, rows];
  if (p.resizing) return;
  p.resizing = true;
  try {
    while (p.size && sessions.has(p.id) && !p.exited) {
      const size = p.size;
      p.size = null;
      await native.Resize(p.id, ...size);
    }
  } catch (e) {
    if (sessions.has(p.id)) report(e);
  } finally {
    p.resizing = false;
  }
}
function showRecovery(p) {
  if (!sessions.has(p.id) || p.recovery) return;
  const bar = (p.recovery = elem("div", "recovery"));
  bar.append(text(p.failed ? "启动失败" : "已断开", "warn"), gap());
  bar.append(
    btn(remote(p) ? "重新连接" : "重试", () => restartPane(p), "primary"),
  );
  if (!remote(p)) {
    if (p.shell === "pwsh")
      bar.append(btn("系统 PowerShell", () => restartPane(p, "system")));
    bar.append(btn("换目录", () => restartPane(p, "directory")));
  }
  bar.append(button("X", "关闭失效窗格", () => closePane(p.tab, p)));
  p.el.append(bar);
  if (p.tab === current) layout();
  refreshStatus();
}
async function restartPane(p, mode = "retry") {
  const t = p.tab;
  if (
    p.restarting ||
    quitting ||
    D.open ||
    !sessions.has(p.id) ||
    !(p.failed || p.retired)
  )
    return;
  p.restarting = true;
  try {
    let dir = p.dir;
    if (mode === "directory") {
      dir = await native.ChooseDir();
      if (!dir || quitting || !sessions.has(p.id) || t !== current || D.open)
        return;
    }
    const shell = mode === "system" ? "powershell" : p.shell;
    const target = remote(p)
      ? shell.toUpperCase() + " · " + p.host + (p.port ? " : " + p.port : "")
      : shellName(shell) + " · " + dir;
    const note =
      target +
      "\n仅替换「" +
      paneName(p) +
      "」的旧画面，启动新进程，不重放命令。";
    if (
      !(await askRemember(
        !remote(p) && p.failed ? "skipRetry" : null,
        "以后直接重试启动失败的本地窗格",
        remote(p) ? "确认重新连接？" : "重新启动此窗格？",
        note,
        remote(p) ? "连接" : "启动",
      ))
    )
      return;
    if (
      quitting ||
      !tabs.includes(t) ||
      sessions.get(p.id) !== p ||
      !Core.path(t.tree, p.id)
    )
      return;
    const next = makePane(t, {
      dir,
      shell,
      num: p.num,
      name: p.name,
      host: p.host,
      port: p.port,
    });
    removePane(p);
    t.tree = Core.replace(t.tree, p, next);
    if (t.focus === p) t.focus = next;
    render();
    focus();
    schedule();
    await start(next);
  } finally {
    p.restarting = false;
  }
}
async function start(p) {
  const dims = {
    ID: p.id,
    Dir: p.dir,
    Shell: p.shell,
    Host: p.host,
    Port: Number(p.port),
    Cols: p.term.cols,
    Rows: p.term.rows,
    Integration: cfg.integrate,
  };
  try {
    const dir = await native.Start(dims);
    p.starting = false;
    if (!sessions.has(p.id)) {
      await native.Close(p.id);
      return;
    }
    if (!p.receivedDir) p.dir = dir;
    resizePane(p, p.term.cols, p.term.rows);
    refreshStatus();
  } catch (e) {
    p.failed = true;
    p.starting = false;
    if (sessions.has(p.id)) {
      p.term.writeln("启动失败：" + String(e));
      showRecovery(p);
    }
  }
}
function write(p, s) {
  if (p.failed || p.exited || p.starting) {
    toast("终端尚未就绪");
    return;
  }
  if (!s) return;
  p.writing++;
  p.queue = p.queue
    .then(() =>
      sessions.has(p.id) && !p.exited ? native.Write(p.id, s) : null,
    )
    .catch((e) => {
      p.known = false;
      p.input = "";
      if (sessions.has(p.id) && !p.exited) report(e);
    })
    .finally(() => p.writing--);
}
function trackInput(p, s) {
  hideFloat();
  if (p.busy || remote(p) || p.term.buffer.active.type === "alternate") return;
  if (paused && s !== "\r" && s !== "\n" && s !== "\x03") p.noRecord = true;
  if (s === "\r" || s === "\n" || s === "\x03") {
    p.input = "";
    p.draft = false;
    p.known = false;
    if (p.integrated && s === "\r") p.sent = true;
    return;
  }
  if (s === "\x15") {
    p.input = "";
    p.known = false;
    return;
  }
  if (s.startsWith("\x1b") || s === "\t" || /[\x00-\x1f]/.test(s)) {
    p.input = "";
    p.known = false;
    if (s !== "\x1b") p.draft = true;
    return;
  }
  if (s === "\x7f") {
    p.input = Array.from(p.input).slice(0, -1).join("");
    if (p.known) p.draft = !!p.input;
  } else {
    p.draft = true;
    if (!p.known || paused) return;
    p.input += s;
  }
  if (Core.sensitive(p.input) || p.input.length > 512) {
    p.input = "";
    p.known = false;
    return;
  }
  complete(p);
}
function complete(p) {
  if (
    !cfg.suggest ||
    !p.integrated ||
    !p.known ||
    paused ||
    p.busy ||
    p.composing ||
    p.exited ||
    p.sent ||
    p.input.length < 2
  )
    return;
  const seq = ++completionSeq,
    query = p.input;
  completionTimer = setTimeout(async () => {
    let recent = [
      ...stars.map((cmd) => ({ cmd, star: true })),
      ...historyRows.filter((e) => e.dir === p.dir),
      ...historyRows,
    ];
    let rows = await Core.candidates(query, p.dir, recent, (...args) =>
      native.Candidates(...args),
    );
    if (
      seq !== completionSeq ||
      p.input !== query ||
      p !== active() ||
      !p.known ||
      p.busy ||
      paused ||
      !rows.length ||
      p.composing ||
      p.exited ||
      p.sent ||
      p.term.buffer.active.type === "alternate" ||
      D.open ||
      !p.el.contains(document.activeElement)
    )
      return;
    G.replaceChildren();
    candidateIndex = 0;
    acceptCandidate = (i) => {
      if (
        seq !== completionSeq ||
        p.input !== query ||
        active() !== p ||
        paused ||
        !p.known ||
        p.composing ||
        p.exited ||
        p.term.buffer.active.type === "alternate" ||
        p.busy
      )
        return;
      hideFloat();
      write(p, rows[i][0].slice(query.length));
      p.input = rows[i][0];
      p.draft = true;
      p.term.focus();
    };
    rows.forEach(([s, n], i) => {
      let b = btn(s, () => acceptCandidate(i), i === 0 ? "chosen" : "");
      b.firstChild.className = "cut";
      b.append(elem("small", "", n));
      b.onmousedown = (e) => e.preventDefault();
      G.append(b);
    });
    G.append(elem("div", "notes", "↑ ↓ 选择　→ 补全　Esc 收起　Tab 交给终端"));
    const screen = p.view
        .querySelector(".xterm-screen")
        .getBoundingClientRect(),
      buf = p.term.buffer.active;
    let y = screen.top + ((buf.cursorY + 1) * screen.height) / p.term.rows;
    place(G, screen.left + (buf.cursorX * screen.width) / p.term.cols, y + 3);
    if (y + G.offsetHeight + 3 > innerHeight)
      place(G, parseFloat(G.style.left), y - G.offsetHeight - 25);
  }, 130);
}
function status(item) {
  return (
    (item.code === 0 ? "成功" : "失败 " + item.code) +
    " · " +
    (item.elapsed < 1000
      ? item.elapsed + " ms"
      : (item.elapsed / 1000).toFixed(2) + " s")
  );
}
let queuedBytes = 0,
  pumpTimer,
  pulling = false;
function finishExit(p) {
  if (p.backlog || !sessions.has(p.id) || !p.exited || p.retired) return;
  p.retired = true;
  if (
    D.open ||
    remote(p) ||
    (!p.integrated && p.shell !== "cmd") ||
    p.exitCode !== "0"
  ) {
    p.term.writeln("\r\n[进程已退出 · " + p.exitCode + "]");
    showRecovery(p);
  } else closePane(p.tab, p, true).catch(report);
}
function event(p, k, value) {
  if (p.exited) return;
  if (k === "data") {
    const b = Uint8Array.fromBase64
      ? Uint8Array.fromBase64(value)
      : Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
    if (!b.length) return;
    p.backlog += b.length;
    queuedBytes += b.length;
    p.term.write(b, () => {
      if (!sessions.has(p.id)) return;
      queuedBytes -= b.length;
      p.backlog -= b.length;
      if (p.exited) finishExit(p);
    });
    const entry = p.capture;
    if (entry && !paused && !entry.truncated) {
      const left = 262144 - entry.bytes;
      const chunk = b.subarray(0, left);
      entry.output += entry.decoder.decode(chunk, { stream: true });
      entry.bytes += chunk.length;
      if (b.length > left) entry.truncated = true;
    }
    return;
  }
  if (k === "exit") {
    p.exited = true;
    p.exitCode = value;
    p.cycle++;
    p.capture = null;
    p.busy = p.draft = p.sent = p.known = false;
    p.input = "";
    if (p === active()) hideFloat();
    native.Close(p.id).catch(report);
    finishExit(p);
    return;
  }
  if (k === "cwd") {
    p.receivedDir = true;
    if (p.dir === value) return;
    p.dir = value;
    p.caption.textContent = paneName(p) + "  ·  " + shortPath(p.dir);
    refreshStatus();
    schedule();
    return;
  }
  if (k === "start" || k === "busy") {
    p.cycle++;
    p.capture = null;
    p.busy = true;
    p.draft = false;
    p.sent = false;
    p.known = false;
    p.input = "";
    if (p === active()) hideFloat();
    if (
      k === "start" &&
      !paused &&
      !p.noRecord &&
      !Core.sensitive(value) &&
      value
    )
      p.capture = {
        id: p.id,
        dir: p.dir,
        time: Date.now(),
        cmd: value,
        output: "",
        decoder: new TextDecoder(),
        bytes: 0,
      };
  }
  if (k === "end") {
    p.cycle++;
    const entry = p.capture;
    p.capture = null;
    p.busy = false;
    if (!p.draft) p.noRecord = false;
    p.sent = false;
    p.integrated = true;
    p.known = !paused && !p.draft;
    p.input = "";
    if (entry && !paused) {
      if (!entry.truncated) entry.output += entry.decoder.decode();
      delete entry.decoder;
      entry.elapsed = Math.max(0, Date.now() - entry.time);
      entry.code = Number(value) || 0;
      entry.output =
        entry.output
          .replace(
            /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g,
            "",
          )
          .replace(/\r\n/g, "\n")
          .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
          .trimEnd() + (entry.truncated ? "\n… 输出已截断" : "");
      historyRows.unshift(entry);
      historyRows.length = Math.min(500, historyRows.length);
      let size = 0;
      for (let e of historyRows) {
        if (e.output) size += e.bytes || 0;
        if (size > 8388608) delete e.output;
      }
      p.index = 0;
      if (p === active()) {
        inline();
        if (cfg.notice && entry.elapsed >= 2500)
          toast("前台任务已结束 · " + status(entry));
      }
      schedule();
    }
  }
  refreshStatus();
}
async function pump() {
  if (pulling) return;
  clearTimeout(pumpTimer);
  if (quitting) return;
  if (queuedBytes >= 1048576) {
    pumpTimer = setTimeout(pump, 8);
    return;
  }
  const epoch = privacyRevision;
  pulling = true;
  let packets;
  try {
    packets = await native.Pull();
    for (let x of packets || []) {
      const p = sessions.get(x.ID);
      if (!p) continue;
      try {
        if (x.Kind === "start" && epoch !== privacyRevision)
          event(p, "busy", "");
        else event(p, x.Kind, x.Text);
      } catch {
        p.capture = null;
        toast("一个终端的数据包无法读取，其余窗格继续运行");
      }
    }
  } catch (e) {
    report(e);
  } finally {
    pulling = false;
    pumpTimer = setTimeout(pump, packets?.length ? 0 : packets ? 10 : 300);
  }
}
async function copy(s) {
  if (!s) return toast("没有可复制的内容");
  await native.Copy(s);
  toast("已复制");
}
async function paste(p, paths = null, pathsOnly = false) {
  if (
    p !== active() ||
    !p ||
    D.open ||
    quitting ||
    p.exited ||
    p.failed ||
    p.composing
  )
    return;
  if (p.starting) return toast("终端启动中，请就绪后再粘贴");
  const revision = targetRevision,
    edit = p.editRevision,
    cycle = p.cycle;
  const pasteID = ++p.pasteID;
  const clip = paths ? { Files: paths } : await native.Clipboard();
  if (
    !clip ||
    active() !== p ||
    targetRevision !== revision ||
    p.editRevision !== edit ||
    p.pasteID !== pasteID ||
    p.composing ||
    p.cycle !== cycle ||
    D.open ||
    !sessions.has(p.id)
  )
    return;
  let content = clip.Text,
    remember = false;
  const files = clip.Files?.length
    ? clip.Files
    : Core.copiedPaths(content, pathsOnly);
  if (files !== null) {
    if (!files.length)
      return toast("没有完整的 Windows 绝对路径，未插入任何内容");
    // 手动粘贴只发送路径文字。SSH 按常见的 POSIX 引号处理，不读取或上传文件。
    const s = Core.fileText(files, p.shell === "ssh" ? "posix" : p.shell);
    if (!s) return toast("无法完整插入这些本地路径，已取消整批操作");
    content = s + (cfg.space ? " " : "");
  } else if (content && /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(content)) {
    return toast("剪贴板包含终端控制字符，已取消粘贴");
  } else if (
    content &&
    (content.length > 1048576 ||
      new TextEncoder().encode(content).length > 1048560)
  ) {
    return toast("文本过长，未发送。请分段粘贴。");
  } else if (
    content &&
    cfg.pasteMode !== "direct" &&
    (cfg.pasteMode === "always" ||
      !Core.safe(content) ||
      new TextEncoder().encode(content).length > 16384)
  ) {
    const approval = ask(
      "确认粘贴到当前终端？",
      "多行文本可能立即执行命令。可以在「设置 → 交互 → 粘贴确认」改回。",
      [],
      "继续粘贴",
      true,
    );
    const option = elem("label", "remember-paste"),
      box = elem("input");
    box.type = "checkbox";
    box.id = "remember-paste";
    option.append(box, text("记住选择，以后直接粘贴（包括多行）"));
    D.querySelector(".actions").before(
      elem(
        "pre",
        "paste-preview",
        content.slice(0, 360) + (content.length > 360 ? "…" : ""),
      ),
      option,
    );
    const confirmation = targetRevision;
    if (!(await approval) || confirmation !== targetRevision) return;
    remember = box.checked;
  }
  if (
    !content ||
    p !== active() ||
    !sessions.has(p.id) ||
    D.open ||
    p.cycle !== cycle ||
    p.editRevision !== edit ||
    p.pasteID !== pasteID ||
    p.composing ||
    p.exited ||
    quitting
  )
    return;
  p.term.focus();
  p.term.paste(content);
  if (remember) {
    cfg.pasteMode = "direct";
    if (!restoreOK) toast("配置文件不可用，本次运行内不再询问");
    else flush().catch(() => toast("设置保存失败，本次运行内不再询问"));
  }
}
function resetFind() {
  const f = $("#find");
  if (f.hidden) return;
  f.hidden = true;
  findStep = null;
  f.replaceChildren();
  active()?.search.clearDecorations();
}
function hideFind() {
  resetFind();
  active()?.term.focus();
}
let findStep = null;
function find() {
  targetRevision++;
  hideFloat();
  const p = resolveTarget();
  if (!p) return;
  const f = $("#find"),
    i = elem("input");
  i.placeholder = "查找当前窗格输出";
  function seek(back = false) {
    if (active() !== p || !sessions.has(p.id)) return;
    if (i.value) {
      const ok = p.search[back ? "findPrevious" : "findNext"](i.value);
      i.style.color = ok ? "" : "var(--danger)";
    }
  }
  i.oninput = () => seek();
  findStep = seek;
  i.onkeydown = (e) => {
    if (!e.isComposing && e.key === "Enter") seek(e.shiftKey);
    if (e.key === "Escape") hideFind();
  };
  f.replaceChildren(
    icon("Search"),
    i,
    button("ChevronUp", "上一项", () => seek(true)),
    button("ChevronDown", "下一项", () => seek()),
    button("X", "关闭查找", hideFind),
  );
  f.hidden = false;
  // 先让终端适配查找栏，避免延迟缩放清掉首次选区，导致 F3 原地重复。
  layout();
  i.focus();
}
function filter() {
  targetRevision++;
  hideFloat();
  forceSide = true;
  cfg.sidebar = true;
  resetFind();
  appearance();
  Q.focus();
  Q.select();
}
function clearFilter() {
  Q.value = "";
  renderSide();
  active()?.term.focus();
}
async function openDir() {
  const dir = await native.ChooseDir();
  if (dir) newTab({ dir });
}
function toggleInline() {
  cfg.inline = !cfg.inline;
  inline();
  schedule();
  active()?.term.focus();
}
async function pause() {
  if (pausePending) return;
  pausePending = true;
  const next = !paused;
  privacyRevision++;
  paused = true;
  hideFloat();
  for (let p of sessions.values()) {
    p.capture = null;
    p.input = "";
    if (p.draft || p.sent) p.noRecord = true;
    p.known = false;
  }
  inline();
  footer();
  try {
    await native.Pause(
      next,
      next
        ? []
        : all()
            .filter((p) => p.noRecord && !p.exited && !remote(p))
            .map((p) => p.id),
    );
    paused = next;
  } catch (e) {
    paused = !next;
    throw e;
  } finally {
    pausePending = false;
    for (const p of sessions.values())
      p.known =
        !paused && !p.draft && !p.sent && p.integrated && !p.busy && !p.exited;
    inline();
    footer();
    focus();
  }
  toast(
    paused
      ? "已暂停应用记录与补全，Shell 自身历史不变"
      : "已恢复应用记录与补全",
  );
}
function historyFill(p, item) {
  if (
    p !== active() ||
    sessions.get(p.id) !== p ||
    quitting ||
    p.composing ||
    p.exited ||
    p.failed ||
    p.starting ||
    Core.sensitive(item.cmd)
  )
    return toast("未填入，请检查目标终端和所选命令");
  // 只有确认光标前的内容时才补后缀；其余情形等同于用户在光标处粘贴。
  const completePrefix =
    p.integrated &&
    p.known &&
    !p.busy &&
    !p.sent &&
    !remote(p) &&
    p.term.buffer.active.type !== "alternate" &&
    item.cmd.startsWith(p.input);
  const content = completePrefix ? item.cmd.slice(p.input.length) : item.cmd;
  dismiss();
  if (content) p.term.paste(content);
}
function journal(mode) {
  const p = active(),
    d = open(paused ? "命令记录 · 已暂停记录新命令" : "命令记录", true),
    tabs = elem("div", "segments"),
    i = elem("input"),
    list = elem("div", "list"),
    preview = elem("pre"),
    actions = elem("div", "actions");
  let idx = 0,
    expanded = mode === "blocks",
    rows = [];
  i.placeholder = "搜索命令、目录或执行状态";
  if (
    mode === "history" &&
    p.input &&
    historyRows.some((x) => x.cmd.startsWith(p.input))
  )
    i.value = p.input;
  function draw() {
    list.replaceChildren();
    let entry = rows[idx];
    if (!entry)
      list.append(
        elem(
          "div",
          "empty",
          "没有匹配的记录。命令块适用于已启用集成的本地 PowerShell。",
        ),
      );
    rows.forEach((v, n) => {
      let b = btn(
          "",
          () => {
            idx = n;
            draw();
          },
          idx === n ? "choice chosen" : "choice",
        ),
        line = elem("span");
      line.append(
        elem("code", "", (stars.includes(v.cmd) ? "★  " : "") + v.cmd),
        elem(
          "small",
          "",
          v.dir
            ? new Date(v.time).toLocaleString() + "   ·   " + shortPath(v.dir)
            : "本机收藏",
        ),
      );
      b.append(line, text(v.dir ? status(v) : "", v.code ? "danger" : "ok"));
      b.ondblclick = () => historyFill(p, v);
      list.append(b);
    });
    preview.hidden = !entry || !expanded;
    preview.textContent = entry
      ? "$ " + entry.cmd + "\n\n" + (entry.output ?? "（未保留输出）")
      : "";
    actions.replaceChildren();
    if (entry) {
      actions.append(
        btn(expanded ? "收起" : "展开", () => {
          expanded = !expanded;
          draw();
        }),
        btn(stars.includes(entry.cmd) ? "取消收藏" : "收藏", () => {
          stars = stars.includes(entry.cmd)
            ? stars.filter((s) => s !== entry.cmd)
            : [entry.cmd, ...stars].slice(0, 200);
          schedule();
          refresh();
        }),
        btn("复制命令", () => copy(entry.cmd)),
        btn("复制输出", () => copy(entry.output)),
        gap(),
        btn("填入终端", () => historyFill(p, entry), "primary"),
      );
    }
    list.children[idx]?.scrollIntoView({ block: "nearest" });
  }
  function refresh() {
    tabs.replaceChildren();
    for (const [m, title] of [
      ["blocks", "当前命令块"],
      ["history", "全部历史"],
      ["stars", "收藏"],
    ])
      tabs.append(
        btn(
          title,
          () => {
            mode = m;
            expanded = m === "blocks";
            i.value = "";
            refresh();
          },
          mode === m ? "on" : "",
        ),
      );
    const source =
      mode === "stars"
        ? stars.map((cmd) => ({ cmd }))
        : historyRows.filter((x) => mode !== "blocks" || x.id === p.id);
    rows = source.filter((x) =>
      Core.matches(i.value, x.cmd, x.dir, x.dir ? status(x) : ""),
    );
    idx = 0;
    draw();
  }
  i.oninput = refresh;
  i.onkeydown = (e) => {
    if (e.isComposing || !rows.length) return;
    if (["ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      idx =
        (idx + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
      draw();
    }
    if (e.key === "Enter") historyFill(p, rows[idx]);
  };
  const tail = elem("div", "actions");
  tail.append(
    text("↑ ↓ 选择　回车只填入，不执行", "faint"),
    gap(),
    btn(
      "清空历史",
      async () => {
        if (
          await ask(
            "清空应用命令历史？",
            "保留收藏，不修改 Shell 自带历史。",
            [],
            "清空",
            true,
          )
        ) {
          historyRows = [];
          for (let s of sessions.values()) s.capture = null;
          inline();
          schedule();
        }
      },
      "danger",
    ),
  );
  d.append(tabs, i, list, preview, actions, tail);
  refresh();
  i.focus();
}
function actionsMenu(e) {
  menu(e, [
    ["新建 PowerShell", () => newTab({ shell: "powershell" })],
    ["新建 PowerShell 7", () => newTab({ shell: "pwsh" })],
    ["新建命令提示符", () => newTab({ shell: "cmd" })],
    ["从目录打开…", openDir, "Ctrl+O"],
    ["重开会话", reopen, "Ctrl+Shift+T"],
    ["语音输入栏", toggleSpeech, "Ctrl+Shift+M"],
    ["仅粘贴完整路径", () => paste(active(), null, true), "Ctrl+Alt+V"],
    ["窗口不透明度…", () => settings("外观", "opacity")],
    null,
    ["均分窗格", balance, "Ctrl+Alt+="],
    [
      cfg.inline ? "隐藏内嵌命令块" : "显示内嵌命令块",
      toggleInline,
      "Ctrl+Shift+B",
    ],
    [paused ? "恢复记录与补全" : "暂停记录与补全", pause],
    [
      "清空屏幕",
      () => {
        active().term.clear();
        focus();
      },
      "Ctrl+Shift+K",
    ],
    ["本机自检…", diagnostics],
    ["快捷键与使用说明", guide],
  ]);
}
async function saveProject() {
  if (!restoreOK) return toast("原状态文件无法读取，未保存项目");
  const snap = snapshot();
  if (!Core.safeLayout(snap)) return toast("请先保留至少一个本地终端");
  const a = await ask(
    "保存项目布局",
    "保存本地目录和分屏布局，不含命令、运行进程或远程连接。",
    [["项目名", current.name]],
    "保存",
  );
  if (!a || !a[0]) return;
  let name = a[0].slice(0, 48);
  if (
    projects.some((p) => p.name === name) &&
    !(await ask("覆盖原有布局？", name, [], "替换", true))
  )
    return;
  if (projects.length >= 32 && !projects.some((p) => p.name === name))
    return toast("最多保存 32 个项目");
  projects = [
    { name, state: snap },
    ...projects.filter((p) => p.name !== name),
  ];
  await flush();
  toast("已保存项目 " + name);
}
function append(state) {
  if (!Core.safeLayout(state)) return toast("布局无效，未打开");
  if (
    state.tabs.reduce((n, t) => n + leaves(t.tree).length, sessions.size) > 64
  )
    return toast("合计超过 64 个终端，未打开项目");
  let added = [];
  for (const desc of state.tabs) {
    const t = {
      id: newID(),
      name: desc.name,
      group: desc.group,
      pin: !!desc.pin,
      fold: !!desc.fold,
      color: desc.color || "",
      zoom: false,
    };
    function restore(node) {
      if (node.axis)
        return {
          axis: node.axis,
          ratio: node.ratio,
          a: restore(node.a),
          b: restore(node.b),
        };
      return makePane(t, {
        name: node.name,
        dir: node.dir,
        num: node.num,
        shell: node.shell,
      });
    }
    t.tree = restore(desc.tree);
    t.focus = leaves(t.tree)[desc.focus];
    t.wasSplit = !!t.tree.axis || !!desc.wasSplit;
    tabs.push(t);
    added.push(t);
  }
  tabs.sort((a, b) => Number(b.pin) - Number(a.pin));
  hideFloat();
  resetFind();
  targetRevision++;
  current = added[state.active];
  Q.value = "";
  render();
  current.focus.term.focus();
  for (let t of added) for (let p of leaves(t.tree)) start(p);
  schedule();
  return true;
}
async function loadProject(p) {
  const count = p.state.tabs.reduce((n, t) => n + leaves(t.tree).length, 0);
  if (count + sessions.size > 64)
    return toast("合计超过 64 个终端，未打开项目");
  if (
    await askRemember(
      count <= 12 ? "skipLocalOpen" : null,
      "以后直接追加小型本地项目（最多 12 个窗格）",
      "追加打开项目「" + p.name + "」？",
      "保留当前会话，新增 " + count + " 个窗格，不重跑命令。",
      "打开",
    )
  )
    append(p.state);
}
function projectMenu(e) {
  menu(e, [
    ["保存当前布局…", saveProject, "Ctrl+Shift+S"],
    ...(deferredLayout
      ? [
          [
            "恢复暂存的工作区…",
            async () => {
              if (
                (await ask(
                  "恢复暂存的工作区？",
                  "将追加本地窗格，现有终端保持不变。",
                  [],
                  "恢复",
                )) &&
                append(deferredLayout)
              ) {
                deferredLayout = null;
                schedule();
              }
            },
          ],
        ]
      : []),
    ...projects.map((p) => [
      "打开「" + p.name + "」",
      () => loadProject(p),
      p.state.tabs.length + " 个会话",
    ]),
    null,
    ["管理项目…", manageProjects],
  ]);
}
function manageProjects() {
  const d = open("已保存的项目");
  if (!projects.length)
    d.append(elem("p", "notes", "暂无项目。使用 Ctrl+Shift+S 保存当前布局。"));
  for (const p of projects) {
    let row = elem("div", "inline-list");
    row.append(
      text(p.name, "cut"),
      btn("打开", () => loadProject(p)),
      btn("移除", async () => {
        if (await ask("移除保存的布局？", p.name, [], "移除", true)) {
          projects = projects.filter((x) => x !== p);
          schedule();
          manageProjects();
        }
      }),
    );
    d.append(row);
  }
  d.append(btn("保存当前布局", saveProject, "primary"));
}
async function editHost(old) {
  const a = await ask(
    "服务器连接",
    "使用 Windows OpenSSH 和系统认证。请勿在这里填写密码。",
    [
      ["名称", old?.name],
      ["用户名@主机或别名", old?.host],
      ["端口（可选）", old?.port || ""],
    ],
    "保存",
  );
  if (!a) return;
  let [name, host, port] = a;
  if (
    !name ||
    !/^(?:[\w][\w.-]*@)?[\w][\w.-]*$/.test(host) ||
    (port && (!/^\d+$/.test(port) || +port < 1 || +port > 65535)) ||
    hosts.some((v) => v !== old && v.name === name)
  )
    return toast("名称重复、地址格式或端口有误");
  hosts = [{ name, host, port: +port }, ...hosts.filter((v) => v !== old)];
  schedule();
  manageHosts();
}
async function connect(item, shell) {
  if (
    await ask(
      "确认连接 " + item.name + "？",
      shell.toUpperCase() +
        " · " +
        item.host +
        (item.port ? " : " + item.port : "") +
        "\n请核对目标主机和首次连接的主机指纹。",
      [],
      "连接",
    )
  )
    newTab({
      title: shell.toUpperCase() + " · " + item.name,
      host: item.host,
      port: item.port,
      shell,
      dir: home,
    });
}
function hostMenu(e) {
  menu(e, [
    ["添加服务器…", () => editHost()],
    ["管理服务器与 SFTP…", manageHosts],
    null,
    ...hosts.map((h) => [h.name, () => connect(h, "ssh"), "SSH"]),
  ]);
}
function manageHosts() {
  const d = open("服务器 · 系统 OpenSSH", true);
  for (const h of hosts) {
    const row = elem("div", "inline-list");
    row.append(
      text(h.name + " · " + h.host, "cut"),
      btn("SSH", () => connect(h, "ssh")),
      btn("SFTP", () => connect(h, "sftp")),
      btn("编辑", () => editHost(h)),
      btn("移除", async () => {
        if (await ask("移除连接配置？", h.name, [], "移除", true)) {
          hosts = hosts.filter((v) => v !== h);
          schedule();
          manageHosts();
        }
      }),
    );
    d.append(row);
  }
  d.append(
    btn("添加服务器", () => editHost(), "primary"),
    elem(
      "p",
      "notes",
      "通过 Windows 可选功能安装 OpenSSH 客户端，SFTP 为交互式命令行。",
    ),
  );
}
const pages = {
  外观: [
    [
      "theme",
      "主题",
      { warp: "深海", black: "纯黑", light: "浅色", system: "跟随系统" },
    ],
    ["opacity", "窗口不透明度", [55, 100]],
    ["rail", "侧栏宽度", [172, 380]],
    ["fullPaths", "主目录显示完整路径"],
    ["compact", "紧凑标签（隐藏路径）"],
    ["autoHide", "窄窗口自动收起侧栏"],
  ],
  终端: [
    [
      "shell",
      "新建会话使用",
      {
        powershell: "Windows PowerShell",
        pwsh: "PowerShell 7",
        cmd: "命令提示符",
      },
    ],
    [
      "font",
      "终端字体",
      { Hack: "Hack", Consolas: "Consolas", "Cascadia Mono": "Cascadia Mono" },
    ],
    ["size", "字号", [9, 32]],
    ["cursor", "光标", { block: "方块", bar: "竖线", underline: "下划线" }],
    ["blink", "闪烁光标"],
    ["line", "行距", [1, 1.5, 0.1]],
    ["pad", "内边距", [4, 22]],
    [
      "scroll",
      "新终端回滚行数",
      {
        500: "500 行",
        2000: "2,000 行",
        5000: "5,000 行",
        10000: "10,000 行",
        50000: "50,000 行",
      },
    ],
  ],
  工作区: [
    [
      "command",
      "命令面板",
      {
        "Ctrl+P": "Ctrl+P",
        "Ctrl+Shift+P": "Ctrl+Shift+P",
        "Ctrl+Alt+P": "Ctrl+Alt+P",
      },
    ],
    ["inherit", "沿用当前工作目录"],
    ["restore", "退出或意外中断后恢复本地布局"],
    ["notice", "前台任务完成提示"],
    ["confirm", "关闭空闲终端也要确认"],
    ["skipIdleClose", "单个空闲终端直接关闭"],
    ["skipLocalOpen", "直接追加小型本地项目（≤12 个窗格）"],
    ["skipRetry", "直接重试启动失败的本地窗格"],
  ],
  分屏: [
    ["split", "会话旁的「＋」", { x: "向右分屏", y: "向下分屏" }],
    ["homeSplit", "从个人主目录启动新窗格"],
    ["keep", "分屏后焦点留在原窗格"],
    ["dim", "非活动窗格亮度", [60, 100]],
    ["titles", "显示窗格名称和路径"],
  ],
  交互: [
    ["altMeta", "将 Alt 字符键用作 Meta 键"],
    ["copySelect", "选中文字自动复制"],
    ["links", "Ctrl+单击网址打开浏览器"],
    ["doubleLinks", "双击网址打开浏览器"],
    [
      "pasteMode",
      "粘贴确认",
      {
        smart: "智能确认（多行、制表符或长文本）",
        always: "每次确认",
        direct: "直接粘贴，不再询问",
      },
    ],
    ["space", "插入完整路径后补一个空格"],
  ],
  命令: [
    ["integrate", "新 PowerShell 终端启用命令集成"],
    ["suggest", "自动显示命令补全候选"],
    ["inline", "在终端底部显示最近的命令块"],
    ["remember", "在本机保留最近 200 条命令和目录"],
  ],
};
const tips = [
  "窗口不透明度越低，越能看到桌面背景。双击滑块可恢复 100%。侧栏宽度也可以拖动侧栏边缘调整。",
  "默认使用系统内置 PowerShell。PowerShell 7 需要单独安装。切换 Shell 和回滚行数仅对新终端生效。",
  "定期保存本地布局，不保存运行中的进程、草稿和远程连接。关闭恢复将删除自动快照，不影响手动项目。",
  "同一排等宽、同一列等高。Ctrl+D 向右，Ctrl+Shift+D 向下。单个终端只显示一张会话卡片。",
  "直接粘贴时，多行文本可能立即执行。随时可改回智能确认。文件只插入完整路径，不附加回车。",
  "收藏保存在本机，输出不落盘。集成依赖 PowerShell 与 PSReadLine，命令提示符、SSH 和 SFTP 沿用原生输入。",
];
const omit = new Set([
  "remember",
  "copySelect",
  "restore",
  "pasteMode",
  "confirm",
  "skipIdleClose",
  "skipLocalOpen",
  "skipRetry",
  "integrate",
  "links",
  "doubleLinks",
]);
function validateCfg(raw, importing = false) {
  let out = { ...defaultCfg };
  if (!importing && raw.pasteConfirm === true) out.pasteMode = "always";
  if (!importing && raw.links === false) out.doubleLinks = false;
  for (const [k, , opts] of [...Object.values(pages).flat(), ["sidebar"]]) {
    if (!Object.hasOwn(raw, k) || (importing && omit.has(k))) continue;
    const val = raw[k];
    if (typeof val !== typeof out[k]) continue;
    if (Array.isArray(opts)) {
      if (
        !Number.isFinite(val) ||
        val < opts[0] ||
        val > opts[1] ||
        (!opts[2] && !Number.isInteger(val))
      )
        continue;
    } else if (opts && !Object.hasOwn(opts, val)) continue;
    out[k] = val;
  }
  if (importing) for (const k of omit) out[k] = cfg[k];
  if (out.confirm) out.skipIdleClose = false;
  return out;
}
function settings(page = "外观", focusKey = null) {
  const d = open("偏好设置"),
    segments = elem("div", "segments"),
    rows = elem("div");
  for (const key of Object.keys(pages))
    segments.append(btn(key, () => settings(key), key === page ? "on" : ""));
  d.append(segments, rows);
  for (const [key, name, opts] of pages[page]) {
    let row = elem("label", "setting"),
      control,
      read;
    row.append(text(name));
    if (!opts) {
      control = elem("input");
      control.type = "checkbox";
      control.checked = cfg[key];
      read = () => control.checked;
    } else if (Array.isArray(opts)) {
      control = elem("input");
      control.type = "range";
      [control.min, control.max] = opts;
      control.step = opts[2] || 1;
      control.value = cfg[key];
      const unit = key === "opacity" || key === "dim" ? "%" : "";
      const displayValue = () =>
        key === "line"
          ? Math.round(control.value * 100) + "%"
          : control.value + unit;
      let value = text(displayValue(), "faint");
      row.append(gap(), value);
      control.oninput = () => {
        value.textContent = displayValue();
        if (key === "opacity") {
          cfg.opacity = Number(control.value);
          updateOpacity();
        }
      };
      if (["opacity", "size", "rail", "line"].includes(key))
        control.ondblclick = () => {
          control.value = defaultCfg[key];
          control.oninput();
          control.onchange();
        };
      read = () => Number(control.value);
    } else {
      control = elem("select");
      for (const [v, title] of Object.entries(opts))
        control.append(new Option(title, v));
      control.value = cfg[key];
      read = () =>
        typeof defaultCfg[key] === "number"
          ? Number(control.value)
          : control.value;
    }
    control.id = "pref-" + key;
    control.setAttribute("aria-label", name);
    control.onchange = () => {
      cfg[key] = read();
      if (key === "opacity") {
        updateOpacity();
        return;
      }
      if (key === "restore" && !cfg.restore) deferredLayout = null;
      if ((key === "confirm" || key === "skipIdleClose") && cfg[key]) {
        const other = key === "confirm" ? "skipIdleClose" : "confirm";
        cfg[other] = false;
        $("#pref-" + other).checked = false;
      }
      header();
      appearance();
      schedule();
    };
    row.append(control);
    rows.append(row);
  }
  if (focusKey) rows.querySelector("#pref-" + focusKey)?.focus();
  const actions = elem("div", "actions");
  actions.append(
    btn("导入设置", async () => {
      const raw = await native.Import();
      if (!raw) return;
      let input = JSON.parse(raw);
      if (
        input.format !== "toshell-win-1" ||
        !input.settings ||
        typeof input.settings !== "object"
      )
        throw Error("不支持的设置文件");
      cfg = validateCfg(input.settings, true);
      appearance();
      header();
      schedule();
      settings(page);
    }),
    btn("导出设置", () =>
      native.Export(
        JSON.stringify(
          {
            format: "toshell-win-1",
            settings: Object.fromEntries(
              Object.entries(cfg).filter(([k]) => !omit.has(k)),
            ),
          },
          null,
          2,
        ),
      ),
    ),
    gap(),
    btn("完成", dismiss, "primary"),
  );
  d.append(
    elem("hr"),
    elem("p", "notes", tips[Object.keys(pages).indexOf(page)]),
    actions,
  );
}
const versionLabel = "toshell · Windows 1.0.3 RC5";
let checkRunning = false;
function diagnostics() {
  const d = open("本机自检"),
    box = elem("div", "checks"),
    actions = elem("div", "actions");
  const info = elem(
    "p",
    "notes",
    "自检会单独启动一次系统 PowerShell，不加载个人配置，不使用当前终端，不连接远程服务器。可选组件只检查标准位置的程序文件。",
  );
  const rows = [];
  function row(title, value, style = "faint") {
    const node = elem("div", "inline-list");
    node.append(text(title), gap(), text(value, style));
    box.append(node);
    rows.push(title + "：" + value);
  }
  const run = btn(
    "开始自检",
    async () => {
      if (checkRunning) return toast("本机自检正在运行");
      run.disabled = checkRunning = true;
      run.textContent = "检查中…";
      rows.length = 0;
      box.replaceChildren();
      actions.replaceChildren(run);
      try {
        const result = await native.CheckTerminal();
        if (!box.isConnected) return;
        const states = {
          ok: "输入、输出与退出正常",
          missing: "未找到系统 PowerShell",
          launch: "无法启动终端",
          write: "未能写入测试输入",
          reply: "响应或退出码不符",
          timeout: "等待响应超时",
          cancelled: "已取消",
        };
        row("桌面通信", "已连接", "ok");
        row(
          "ConPTY 与系统 PowerShell",
          states[result.Result] || "未完成",
          result.Result === "ok" ? "ok" : "danger",
        );
        for (const [name, flag] of [
          ["PowerShell 7", result.PowerShell7],
          ["SSH 客户端", result.SSH],
          ["SFTP 客户端", result.SFTP],
        ])
          row(
            name + "（可选）",
            flag ? "已找到" : "未找到",
            flag ? "ok" : "faint",
          );
        const summary = [versionLabel, ...rows].join("\n");
        const copyResult = btn("复制结果", async () => {
          await native.Copy(summary);
          copyResult.textContent = "已复制";
        });
        actions.prepend(copyResult);
        info.textContent =
          result.Result === "ok"
            ? "基础终端自检通过。可选程序未找到不影响系统 PowerShell。复制结果仅包含版本和检查状态。"
            : "请检查系统 PowerShell 和 WebView2 是否可用，或向管理员确认应用运行策略。现有终端未被修改。";
      } catch {
        if (box.isConnected) row("本机自检", "无法完成，请稍后重试", "danger");
      } finally {
        checkRunning = false;
        run.disabled = false;
        run.textContent = "重新检查";
      }
    },
    "primary",
  );
  actions.append(run);
  d.append(box, info, actions);
}
function guide() {
  const d = open(versionLabel, true);
  const shortcuts = [
    ["新建 / 打开目录 / 重开会话", "Ctrl+T / Ctrl+O / Ctrl+Shift+T"],
    ["向右 / 向下分屏", "Ctrl+D / Ctrl+Shift+D"],
    ["切换窗格 / 均分", "Ctrl+Alt+方向键 / Ctrl+Alt+="],
    ["放大窗格 / 关闭当前窗格", "Ctrl+Shift+Enter / Ctrl+W"],
    ["命令块 / 历史与收藏", "Ctrl+B / Ctrl+R"],
    ["输入补全 / 收起", "↑ ↓ 选择，→ 填入，Esc 收起"],
    ["查找输出 / 筛选会话", "Ctrl+F / Ctrl+Shift+F"],
    ["下一处 / 上一处匹配", "F3 / Shift+F3"],
    ["重命名窗格 / 复制当前路径", "Ctrl+Alt+R / Ctrl+Alt+C"],
    ["清屏 / 显示或隐藏侧栏", "Ctrl+Shift+K / Ctrl+Shift+L"],
    ["复制 / 粘贴", "Ctrl+Shift+C / Ctrl+V"],
    ["仅粘贴完整路径", "Ctrl+Alt+V"],
    ["语音输入栏 · 使用微信输入法的语音键", "Ctrl+Shift+M"],
    ["保存项目 / 设置", "Ctrl+Shift+S / Ctrl+,"],
    ["切换会话 / 命令面板", "Ctrl+1–9 / " + cfg.command],
  ];
  for (let [s, k] of shortcuts) {
    let line = elem("div", "inline-list");
    line.append(text(s), gap(), text(k, "faint"));
    d.append(line);
  }
  d.append(
    elem(
      "p",
      "notes",
      "终端中 Ctrl+C 仍发送中断。内嵌记录不是 Shell 历史，暂停仅对应用记录生效。远程连接使用系统 OpenSSH。",
    ),
  );
}
function palette() {
  const d = open("搜索命令与会话", true),
    i = elem("input"),
    list = elem("div", "list");
  i.placeholder = "输入操作、会话名或路径…";
  d.append(i, list);
  let idx = 0;
  const items = [
    ["新建终端", () => newTab()],
    ["向右分屏", () => split("x")],
    ["向下分屏", () => split("y")],
    ["设置", () => settings()],
    ["调整窗口不透明度", () => settings("外观", "opacity")],
    ["复制当前路径", () => copy(active().dir)],
    ["打开目录", openDir],
    ["均分窗格", balance],
    ["命令块", () => journal("blocks")],
    ["历史与收藏", () => journal("history")],
    ["添加或管理服务器", manageHosts],
    ["保存当前项目", saveProject],
    ["打开或管理项目", manageProjects],
    [paused ? "恢复记录" : "暂停记录与补全", pause],
    ["切换侧栏", toggleSide],
    ["本机自检", diagnostics],
    ["快捷键", guide],
    ...all().map((p) => [
      tabName(p.tab) + " › " + paneName(p),
      () => setFocus(p.tab, p),
      p.dir,
    ]),
    ...projects.map((p) => ["打开项目 · " + p.name, () => loadProject(p)]),
  ];
  function redraw() {
    const visible = items.filter(([s, , dir]) => Core.matches(i.value, s, dir));
    list.replaceChildren();
    if (!visible.length) {
      list.append(elem("div", "empty", "未找到匹配项"));
      return;
    }
    idx = (idx + visible.length) % visible.length;
    visible.forEach(([s, action, dir], n) => {
      let b = btn(
        s,
        () => {
          dismiss();
          return action();
        },
        "choice" + (n === idx ? " chosen" : ""),
      );
      if (dir) b.append(elem("small", "cut", shortPath(dir)));
      list.append(b);
    });
    list.children[idx]?.scrollIntoView({ block: "nearest" });
  }
  i.oninput = () => {
    idx = 0;
    redraw();
  };
  i.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") list.querySelector(".chosen")?.click();
    if (["ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      idx += e.key === "ArrowDown" ? 1 : -1;
      redraw();
    }
  };
  redraw();
  i.focus();
}
function sizing(n) {
  cfg.size = n ? Math.min(32, Math.max(9, cfg.size + n)) : 14;
  appearance();
  schedule();
}
let actionEnter = false;
function shortcuts(e) {
  // 输入框的 keydown 可能立即把焦点交给终端，阻止随后的 keypress 和长按连发进入 Shell。
  if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
    if (e.repeat && actionEnter) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    actionEnter =
      D.open || e.target.tagName === "INPUT" || e.target.tagName === "BUTTON";
    if (e.target.tagName === "INPUT") e.preventDefault();
  }
  if (e.isComposing || e.keyCode === 229 || !current || quitting) return;
  const key = e.key.toLowerCase(),
    ctrl = e.ctrlKey,
    shift = e.shiftKey,
    alt = e.altKey,
    stop = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
  const close = ctrl && key === "w";
  if (speechOwner?.speechInput === e.target) {
    if (close || (ctrl && shift && key === "m")) {
      stop();
      closeSpeech(true);
    }
    return;
  }
  if (ctrl && e.repeat && ["w", "d", "t", "v"].includes(key)) {
    stop();
    return;
  }
  if (active()?.composing && !D.open) return;
  if (D.open) {
    if (close) {
      stop();
      dismiss();
    }
    return;
  }
  if (!M.hidden && (close || key === "escape")) {
    stop();
    hideFloat();
    focus();
    return;
  }
  if (!G.hidden && !ctrl && !alt && !shift) {
    if (key === "escape") {
      stop();
      hideFloat();
      return;
    }
    if (key === "arrowright") {
      stop();
      acceptCandidate(candidateIndex);
      return;
    }
    if (["arrowup", "arrowdown"].includes(key)) {
      stop();
      let opts = G.querySelectorAll("button");
      candidateIndex =
        (candidateIndex + (key === "arrowup" ? -1 : 1) + opts.length) %
        opts.length;
      opts.forEach((b, n) =>
        b.classList.toggle("chosen", n === candidateIndex),
      );
      return;
    }
  }
  if (
    (key === "f3" && !ctrl && !alt) ||
    (ctrl && !alt && key === "g" && findStep)
  ) {
    stop();
    if (findStep) findStep(shift);
    else find();
    return;
  }
  if (!ctrl || e.getModifierState?.("AltGraph")) return;
  const editing = e.target.tagName === "INPUT";
  if (
    close &&
    (document.activeElement === Q || Q.value || !$("#find").hidden)
  ) {
    stop();
    if (document.activeElement === Q || Q.value) clearFilter();
    else hideFind();
    return;
  }
  const id =
    "Ctrl+" + (alt ? "Alt+" : "") + (shift ? "Shift+" : "") + key.toUpperCase();
  if (id === cfg.command) {
    stop();
    palette();
    return;
  }
  if (editing && !["f", "d", "w", "t"].includes(key)) return;
  const keys = {
    "Ctrl+W": () => closePane(current, active()),
    "Ctrl+T": () => newTab(),
    "Ctrl+Shift+T": reopen,
    "Ctrl+D": () => split("x"),
    "Ctrl+Shift+D": () => split("y"),
    "Ctrl+Shift+ENTER": zoom,
    "Ctrl+Alt+=": balance,
    "Ctrl+Alt+ARROWUP": () => adjacent(0, -1),
    "Ctrl+Alt+ARROWDOWN": () => adjacent(0, 1),
    "Ctrl+Alt+ARROWLEFT": () => adjacent(-1, 0),
    "Ctrl+Alt+ARROWRIGHT": () => adjacent(1, 0),
    "Ctrl+F": find,
    "Ctrl+Shift+F": filter,
    "Ctrl+Shift+L": toggleSide,
    "Ctrl+Shift+K": () => {
      active().term.clear();
      focus();
    },
    "Ctrl+Alt+C": () => copy(active().dir),
    "Ctrl+Alt+V": () => paste(active(), null, true),
    "Ctrl+Shift+M": toggleSpeech,
    "Ctrl+Alt+R": () => rename(active()),
    "Ctrl+Shift+S": saveProject,
    "Ctrl+Shift+C": () => copy(active().term.getSelection()),
    "Ctrl+Shift+V": () => paste(active()),
    "Ctrl+V": () => paste(active()),
    "Ctrl+,": () => settings(),
    "Ctrl+O": openDir,
    "Ctrl+B": () => journal("blocks"),
    "Ctrl+Shift+B": toggleInline,
    "Ctrl+R": () => journal("history"),
    "Ctrl+Shift+R": () => rename(current),
    "Ctrl+TAB": () => setFocus(tabs[(tabs.indexOf(current) + 1) % tabs.length]),
    "Ctrl+Shift+TAB": () =>
      setFocus(tabs[(tabs.indexOf(current) - 1 + tabs.length) % tabs.length]),
    "Ctrl+=": () => sizing(1),
    "Ctrl+Shift++": () => sizing(1),
    "Ctrl+-": () => sizing(-1),
    "Ctrl+0": () => sizing(0),
    "Ctrl+/": guide,
  };
  if (
    ["Ctrl+R", "Ctrl+B", "Ctrl+D"].includes(id) &&
    !editing &&
    !Q.value &&
    (remote(active()) ||
      active().busy ||
      active().term.buffer.active.type === "alternate")
  )
    return;
  const fn =
    keys[id] ||
    (!shift && !alt && /^[1-9]$/.test(key) && tabs[+key - 1]
      ? () => setFocus(tabs[+key - 1])
      : null);
  if (fn) {
    stop();
    Promise.resolve(fn()).catch(report);
  }
}
function deadline(promise, ms, message) {
  let token;
  const timer = new Promise((_, reject) => {
    token = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timer]).finally(() => clearTimeout(token));
}
async function boot() {
  $("#top").textContent = "toshell · 正在连接 Windows 终端…";
  const started = performance.now();
  while (
    !window.go?.main?.Host?.Home ||
    !window.runtime?.EventsOn ||
    !window.runtime?.OnFileDrop
  ) {
    if (performance.now() - started > 4500)
      throw Error("桌面组件未就绪，请检查 WebView2 后重试");
    await new Promise((done) => setTimeout(done, 50));
  }
  native = window.go.main.Host;
  rt = window.runtime;
  home = await deadline(native.Home(), 6000, "主目录读取超时");
  let data = {};
  try {
    data = JSON.parse(await deadline(native.Load(), 6000, "配置读取超时"));
    if (
      !data ||
      Array.isArray(data) ||
      typeof data !== "object" ||
      (data.version && data.version !== 1)
    )
      throw Error("设置版本不支持");
    if (data.layout != null && !Core.safeLayout(data.layout))
      throw Error("自动布局已损坏");
    cfg = validateCfg(data.settings || {});
    deferredLayout =
      cfg.restore && Core.safeLayout(data.deferredLayout)
        ? data.deferredLayout
        : null;
    hosts = (data.hosts || []).filter(
      (h) =>
        h &&
        Core.safe(h.name) &&
        Core.safe(h.host) &&
        Number.isInteger(h.port) &&
        h.port >= 0 &&
        h.port <= 65535,
    );
    projects = (data.projects || []).filter(
      (p) => p && Core.safe(p.name) && Core.safeLayout(p.state),
    );
    stars = (data.stars || []).filter((cmd) => !Core.sensitive(cmd));
    historyRows = cfg.remember
      ? (data.history || [])
          .filter(
            (e) =>
              e &&
              !Core.sensitive(e.cmd) &&
              Core.safe(e.dir) &&
              Number.isFinite(e.time) &&
              Number.isFinite(e.elapsed) &&
              Number.isFinite(e.code),
          )
          .slice(0, 200)
          .map(({ cmd, dir, time, elapsed, code }) => ({
            cmd,
            dir,
            time,
            elapsed,
            code,
          }))
      : [];
  } catch {
    restoreOK = false;
    toast("状态文件读取失败，已禁止覆盖原文件");
  }
  header();
  appearance();
  Q.onfocus = () => {
    targetRevision++;
    hideFloat();
  };
  Q.oninput = renderSide;
  Q.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") clearFilter();
    if (e.key === "Enter") {
      const m = all().find((p) => matchPanes(p.tab).includes(p));
      if (m) setFocus(m.tab, m);
    }
  };
  $("#cancelFilter").onclick = clearFilter;
  $("#grip").onpointerdown = (e) => {
    e.preventDefault();
    drag((ev) => {
      cfg.rail = Math.round(Math.max(172, Math.min(380, ev.clientX)));
      document.documentElement.style.setProperty("--rail", cfg.rail + "px");
    });
  };
  $("#grip").ondblclick = () => {
    cfg.rail = 222;
    appearance();
    schedule();
  };
  rt.EventsOn("request-close", () => exitApp());
  // WebView2 返回完整路径时，窗口可能已经切换；只接受与原始落点一致的结果。
  const drops = [];
  window.addEventListener(
    "drop",
    (e) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      const pane = e.target.closest?.(".pane");
      const id = pane?.dataset.id;
      const target = sessions.get(id);
      drops.push({
        x: e.clientX,
        y: e.clientY,
        id,
        revision: targetRevision,
        count: e.dataTransfer.files.length,
        cycle: target?.cycle,
        edit: target?.editRevision,
        at: performance.now(),
      });
      if (drops.length > 32) drops.shift();
    },
    true,
  );
  rt.OnFileDrop((x, y, paths) => {
    const idx = drops.findIndex(
      (e) => Math.abs(e.x - x) <= 1 && Math.abs(e.y - y) <= 1,
    );
    if (idx < 0 && drops.length) return;
    const drop = idx < 0 ? null : drops.splice(idx, 1)[0];
    let p = sessions.get(
      document.elementFromPoint(x, y)?.closest(".pane")?.dataset.id,
    );
    if (!p || D.open || p.el.hidden || !Array.isArray(paths) || !paths.length)
      return;
    if (
      drop &&
      (p.id !== drop.id ||
        drop.revision !== targetRevision ||
        drop.cycle !== p.cycle ||
        drop.edit !== p.editRevision ||
        performance.now() - drop.at > 5000 ||
        drop.count !== paths.length)
    )
      return toast("拖放目标或文件列表已变化，请重新拖入");
    setFocus(p.tab, p);
    paste(p, paths).catch(report);
  }, false);
  window.addEventListener("keydown", shortcuts, true);
  window.addEventListener(
    "keyup",
    (e) => {
      if (e.key === "Enter") actionEnter = false;
    },
    true,
  );
  window.addEventListener("resize", () => {
    forceSide = null;
    hideFloat();
    $("aside").hidden = !cfg.sidebar || (cfg.autoHide && innerWidth < 880);
    layout();
  });
  window.addEventListener("blur", () => {
    targetRevision++;
    hideFloat();
  });
  window.addEventListener(
    "paste",
    (e) => {
      if (D.open || e.target.tagName === "INPUT") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      paste(active()).catch(report);
    },
    true,
  );
  window.addEventListener("drop", (e) => e.preventDefault());
  window.addEventListener("dragover", (e) => e.preventDefault());
  new ResizeObserver(layout).observe(S);
  matchMedia("(prefers-color-scheme:light)").onchange = appearance;
  if (restoreOK && cfg.restore && Core.safeLayout(data.layout)) {
    const skip = await native.SkipRestore?.();
    const n = data.layout.tabs.reduce(
      (total, t) => total + leaves(t.tree).length,
      0,
    );
    if (
      !skip &&
      ((data.clean && n <= 12) ||
        (await ask(
          data.clean ? "恢复上次工作区？" : "上次未正常退出，恢复工作区？",
          "恢复 " +
            n +
            " 个本地窗格，全部启动新进程，不会重跑命令。取消后可在「项目」菜单中恢复。",
          [],
          "恢复",
        )))
    )
      append(data.layout);
    else deferredLayout = data.layout;
  }
  if (!tabs.length) newTab();
  loading = false;
  pump();
  flush().catch(report);
  document.fonts.ready.then(layout);
}
window.addEventListener("load", () =>
  boot().catch((err) => {
    report(err);
    $("#top").textContent = "启动失败：" + String(err);
    if (!sessions.size)
      $("#top").append(
        gap(),
        btn("重新加载", () => location.reload()),
      );
  }),
);
