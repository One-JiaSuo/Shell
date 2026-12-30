"use strict";
const Core = (() => {
  const leaves = (t) => (t.axis ? [...leaves(t.a), ...leaves(t.b)] : [t]);
  const tracks = (t, dir) =>
    t.axis === dir ? tracks(t.a, dir) + tracks(t.b, dir) : 1;
  function even(t, axis) {
    if (!t.axis || (axis && t.axis !== axis)) return;
    t.ratio = 0;
    even(t.a, axis);
    even(t.b, axis);
  }
  function path(t, id) {
    if (!t.axis) return t.id === id ? [t] : null;
    const tail = path(t.a, id) || path(t.b, id);
    return tail ? [t, ...tail] : null;
  }
  function replace(t, old, value) {
    if (t === old) return value;
    if (t.axis) {
      t.a = replace(t.a, old, value);
      t.b = replace(t.b, old, value);
    }
    return t;
  }
  function change(tree, id, add, axis) {
    const nodes = path(tree, id);
    if (!nodes) return tree;
    const leaf = nodes.pop();
    let group;
    if (add) {
      group = { axis, a: leaf, b: add, ratio: 0 };
      tree = replace(tree, leaf, group);
    } else {
      if (!nodes.length) return null;
      const p = nodes.pop();
      axis = p.axis;
      group = p.a === leaf ? p.b : p.a;
      tree = replace(tree, p, group);
      if (group.axis && group.axis === nodes.at(-1)?.axis) axis = group.axis;
    }
    while (nodes.at(-1)?.axis === axis) group = nodes.pop();
    even(group, axis);
    return tree;
  }
  function fraction(t, length, gap = 5) {
    let left = tracks(t.a, t.axis),
      n = left + tracks(t.b, t.axis);
    return t.ratio > 0
      ? t.ratio
      : length <= (n - 1) * gap
        ? left / n
        : (((length - (n - 1) * gap) * left) / n + (left - 1) * gap) /
          Math.max(1, length - gap);
  }
  const absolute = (f) =>
    safe(f) && /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(f);
  const safe = (s) =>
    typeof s === "string" && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(s);
  function localPath(s) {
    if (!absolute(s) || s.length > 32767 || /["<>|]/.test(s)) return false;
    const path = s.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
    if (!absolute(path) || /^\\\\[.?]\\/.test(path)) return false;
    return !/[:*?]/.test(/^[A-Za-z]:/.test(path) ? path.slice(2) : path);
  }
  // 资源管理器“复制为路径”通常只给 Unicode 文本。null 是普通文本，空数组代表损坏的路径列表。
  function copiedPaths(value, strict = false) {
    if (typeof value !== "string" || !value) return strict ? [] : null;
    const looksLikePath = /^"?(?:[A-Za-z]:[\\/]|\\\\)/;
    if (!strict && !looksLikePath.test(value)) return null;
    if (value.length > 1048560) return [];
    // 普通粘贴时保留命令和参数的原始边界。资源管理器文件列表不走此分支。
    if (
      !strict &&
      safe(value) &&
      (/^"[^"]+" +[^"\s]/.test(value) ||
        /^[^"]+\.(?:exe|com|cmd|bat|ps1|py|js) +\S/i.test(value) ||
        (!value.startsWith('"') && / (?:--?[\w?]|\/[\w?])/.test(value)))
    )
      return null;
    const lines = value.replace(/(?:\r\n|\n|\r)$/u, "").split(/\r\n|\r|\n/);
    const result = [];
    for (const line of lines) {
      if (line.startsWith('"')) {
        const field = /"([^"\r\n]+)"(?:[ \t]+|$)/gy;
        let pos = 0;
        while (pos < line.length) {
          const item = field.exec(line);
          if (!item || !localPath(item[1])) return [];
          result.push(item[1]);
          pos = field.lastIndex;
        }
      } else {
        if (!localPath(line)) return [];
        result.push(line);
      }
      if (result.length > 512) return [];
    }
    return result;
  }
  function fileText(files, shell) {
    if (
      !Array.isArray(files) ||
      !files.length ||
      files.length > 512 ||
      !files.every(localPath)
    )
      return null;
    const ps = ["powershell", "pwsh"].includes(shell);
    if (!ps && !["cmd", "posix", "sftp"].includes(shell)) return null;
    if (shell === "cmd" && files.some((f) => /["%!]/.test(f))) return null;
    const s = files
      .map((f) => {
        if (ps)
          return "'" + f.replace(/['\u2018\u2019\u201a\u201b]/g, "'$&") + "'";
        if (shell === "posix") return "'" + f.replaceAll("'", "'\\''") + "'";
        return '"' + f + '"';
      })
      .join(" ");
    return (shell === "cmd" && s.length > 8190) ||
      new TextEncoder().encode(s).length > 1048560
      ? null
      : s;
  }
  const sensitive = (s) =>
    !safe(s) ||
    s.length > 4096 ||
    /^\s|password|passwd|secret|token|api[_-]?key|authorization:|private[_-]?key|:\/\/[^/\s]+:[^/\s]+@/i.test(
      s,
    );
  const matches = (query, ...values) =>
    query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .every((w) => values.join(" ").toLowerCase().includes(w));
  function safeLayout(state) {
    if (
      !state ||
      !Array.isArray(state.tabs) ||
      !state.tabs.length ||
      state.tabs.length > 64
    )
      return false;
    let n = 0;
    function valid(t, d = 0) {
      if (!t || d > 64) return false;
      if (t.axis)
        return (
          ["x", "y"].includes(t.axis) &&
          valid(t.a, d + 1) &&
          valid(t.b, d + 1) &&
          Number.isFinite(t.ratio) &&
          t.ratio >= 0 &&
          t.ratio < 1
        );
      return (
        ++n <= 64 &&
        ["powershell", "pwsh", "cmd"].includes(t.shell) &&
        absolute(t.dir) &&
        safe(t.name) &&
        Number.isInteger(t.num) &&
        t.num > 0 &&
        t.num < 1e6
      );
    }
    return (
      state.tabs.every(
        (t) =>
          t &&
          valid(t.tree) &&
          safe(t.name) &&
          safe(t.group) &&
          (!t.color || /^#[0-9a-f]{6}$/i.test(t.color)) &&
          Number.isInteger(t.focus) &&
          t.focus >= 0 &&
          t.focus < leaves(t.tree).length,
      ) &&
      Number.isInteger(state.active) &&
      state.active >= 0 &&
      state.active < state.tabs.length
    );
  }
  const folders = [
    "cd ",
    "ls ",
    "cat ",
    "dir ",
    "Get-ChildItem ",
    "Set-Location ",
    "git add ",
  ];
  const common = [
    ["git checkout", "切换分支或还原文件"],
    ["git cherry-pick", "应用指定提交"],
    ["git check-ignore", "检查忽略规则"],
    ["git status", "查看工作区状态"],
    ["git switch", "切换分支"],
    ["git log --oneline", "精简提交记录"],
    ["git diff", "查看修改"],
    ["git branch", "查看本地分支"],
    ["npm install", "安装依赖"],
    ["npm run", "列出项目脚本"],
    ["npm test", "运行测试"],
    ["docker ps", "查看运行中的容器"],
    ["docker compose up", "启动服务"],
    ["Get-ChildItem", "列出目录内容"],
    ["Get-Location", "显示当前目录"],
    ["Get-Command", "查找命令"],
    ["Get-Process", "查看本机进程"],
    ["Set-Location", "切换工作目录"],
  ];
  async function candidates(text, dir, recent, lookup) {
    if (text.length < 2 || sensitive(text)) return [];
    const seen = new Set([text]),
      out = [];
    function add(s, h) {
      if (
        !sensitive(s) &&
        s.startsWith(text) &&
        !seen.has(s) &&
        out.length < 5
      ) {
        seen.add(s);
        out.push([s, h]);
      }
    }
    for (const entry of recent) {
      add(entry.cmd, entry.star ? "收藏" : "历史命令");
      if (out.length >= 2) break;
    }
    const head = [
      ...folders,
      "git checkout ",
      "git switch ",
      "npm run ",
      "pnpm run ",
      "yarn run ",
      "bun run ",
    ].find((h) => text.startsWith(h));
    if (head) {
      const part = text.slice(head.length);
      let type = head.endsWith("run ")
        ? "scripts"
        : head.startsWith("git ") && head !== "git add "
          ? "branch"
          : ["cd ", "Set-Location "].includes(head)
            ? "folders"
            : "files";
      if (!/["'£;&|<>]/.test(part) && !dir.startsWith("\\\\"))
        for (let item of (await lookup(type, dir, part)) || []) {
          if (["files", "folders"].includes(type))
            item = item.replace(
              /[^\p{L}\p{N}_.:\\/\-]/gu,
              (c) => String.fromCharCode(96) + c,
            );
          add(
            head + item,
            {
              scripts: "项目脚本",
              branch: "本地分支",
              files: "路径",
              folders: "文件夹",
            }[type],
          );
        }
    }
    for (const [s, h] of common) add(s, h);
    return out;
  }
  return {
    leaves,
    tracks,
    path,
    replace,
    even,
    change,
    fraction,
    fileText,
    copiedPaths,
    safe,
    sensitive,
    matches,
    safeLayout,
    candidates,
  };
})();
if (typeof module !== "undefined") module.exports = Core;
