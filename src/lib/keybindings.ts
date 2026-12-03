// 全局快捷键绑定。存储格式统一为 "mod+shift+t"：mod 在 macOS 是 ⌘、
// Windows 是 Ctrl，其余修饰键（shift/alt/ctrl/meta）按字面存；键名小写。
// 裸键只允许 F1–F12，避免一个字母键把终端输入吞掉。

export const IS_MAC = !navigator.userAgent.includes("Windows");

export type ActionId =
  | "newTab"
  | "closeTab"
  | "renameTab"
  | "closePane"
  | "splitRight"
  | "splitDown"
  | "history"
  | "ai"
  | "drive"
  | "settings"
  | "help"
  | "search"
  | "find"
  | "findNext"
  | "findPrev"
  | "clear";

export type ActionDef = { id: ActionId; label: string; group: string };

export const ACTIONS: ActionDef[] = [
  { id: "newTab", label: "新建标签页", group: "标签" },
  { id: "closeTab", label: "关闭标签页", group: "标签" },
  { id: "renameTab", label: "重命名标签页", group: "标签" },
  { id: "closePane", label: "关闭窗格", group: "窗格" },
  { id: "splitRight", label: "左右分屏", group: "窗格" },
  { id: "splitDown", label: "上下分屏", group: "窗格" },
  { id: "history", label: "历史命令", group: "面板" },
  { id: "ai", label: "AI 助手", group: "面板" },
  { id: "drive", label: "工作区", group: "面板" },
  { id: "settings", label: "设置", group: "面板" },
  { id: "help", label: "快捷键帮助", group: "面板" },
  { id: "search", label: "搜索终端", group: "终端" },
  { id: "find", label: "终端内查找", group: "终端" },
  { id: "findNext", label: "查找下一个", group: "终端" },
  { id: "findPrev", label: "查找上一个", group: "终端" },
  { id: "clear", label: "清屏", group: "终端" },
];

export const DEFAULT_KEYS: Record<ActionId, string> = {
  newTab: "mod+t",
  closeTab: "mod+w",
  renameTab: "f2",
  closePane: "mod+shift+w",
  splitRight: "mod+d",
  splitDown: "mod+shift+d",
  history: "mod+r",
  ai: "mod+i",
  drive: "mod+j",
  settings: "mod+,",
  help: "mod+/",
  search: "mod+k",
  find: "mod+f",
  findNext: "mod+g",
  findPrev: "mod+shift+g",
  clear: "mod+l",
};

const MODS = new Set(["mod", "ctrl", "alt", "shift", "meta"]);

const KEY_NAMES: Record<string, string> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Escape: "escape",
  Enter: "return",
  Backspace: "backspace",
  Tab: "tab",
  " ": "space",
  Delete: "delete",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  "+": "plus",
};

const F_KEY_RE = /^f\d{1,2}$/;

function normKey(e: KeyboardEvent): string | null {
  const k = e.key;
  if (!k || k === "Meta" || k === "Control" || k === "Alt" || k === "Shift") return null;
  if (KEY_NAMES[k]) return KEY_NAMES[k];
  if (F_KEY_RE.test(k.toLowerCase())) return k.toLowerCase();
  return k.toLowerCase();
}

export function hasMod(e: KeyboardEvent): boolean {
  return IS_MAC ? e.metaKey : e.ctrlKey;
}

// 生成 "mod+shift+t" 形式；返回 null 表示这个组合不可绑定（裸可打印键等）
export function eventToBinding(e: KeyboardEvent): string | null {
  const key = normKey(e);
  if (!key) return null;
  const parts: string[] = [];
  const mod = hasMod(e);
  if (mod) parts.push("mod");
  else if (IS_MAC ? e.ctrlKey : e.metaKey) parts.push(IS_MAC ? "ctrl" : "meta");
  if (e.altKey) parts.push("alt");
  if (e.shiftKey) parts.push("shift");
  if (parts.length === 0 && !F_KEY_RE.test(key)) return null;
  parts.push(key);
  return parts.join("+");
}

export function isValidBinding(s: unknown): s is string {
  if (typeof s !== "string" || !s) return false;
  const parts = s.split("+");
  if (parts.length === 0) return false;
  for (const m of parts.slice(0, -1)) if (!MODS.has(m)) return false;
  const key = parts[parts.length - 1];
  if (!key) return false;
  if (parts.length === 1 && !F_KEY_RE.test(key)) return false;
  return true;
}

// 空串表示显式解绑；null 即该动作没有快捷键
export function resolveKeys(
  overrides: Record<string, string> | undefined,
): Record<ActionId, string | null> {
  const out: Record<ActionId, string | null> = { ...DEFAULT_KEYS };
  if (overrides) {
    for (const id of Object.keys(out) as ActionId[]) {
      const v = overrides[id];
      if (v === "") out[id] = null;
      else if (typeof v === "string" && isValidBinding(v)) out[id] = v;
    }
  }
  return out;
}

// 录制绑定期间，全局分发要让路，否则按 ⌘W 就直接关标签了
let recording = false;
export function setRecordingMode(on: boolean) {
  recording = on;
}
export function isRecordingMode(): boolean {
  return recording;
}

export function matchAction(
  e: KeyboardEvent,
  overrides: Record<string, string> | undefined,
): ActionId | null {
  const b = eventToBinding(e);
  if (!b) return null;
  const keys = resolveKeys(overrides);
  for (const a of ACTIONS) if (keys[a.id] === b) return a.id;
  return null;
}

const SPECIAL_LABELS: Record<string, string> = {
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  escape: "Esc",
  return: "↵",
  backspace: "⌫",
  tab: "Tab",
  space: "空格",
  delete: "Del",
  home: "Home",
  end: "End",
  pageup: "PgUp",
  pagedown: "PgDn",
  plus: "+",
};

export function formatKeys(binding: string): string[] {
  const parts = binding.split("+");
  const key = parts.pop() ?? "";
  const out: string[] = [];
  for (const m of parts) {
    if (m === "mod") out.push(IS_MAC ? "⌘" : "Ctrl");
    else if (m === "shift") out.push(IS_MAC ? "⇧" : "Shift");
    else if (m === "alt") out.push(IS_MAC ? "⌥" : "Alt");
    else if (m === "ctrl") out.push(IS_MAC ? "⌃" : "Ctrl");
    else if (m === "meta") out.push(IS_MAC ? "⌘" : "Win");
  }
  if (F_KEY_RE.test(key)) out.push(key.toUpperCase());
  else if (SPECIAL_LABELS[key]) out.push(SPECIAL_LABELS[key]);
  else if (key.length === 1) out.push(key.toUpperCase());
  else out.push(key);
  return out;
}
