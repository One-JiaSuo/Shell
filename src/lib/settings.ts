import { useEffect, useState } from "react";
import { isValidBinding } from "./keybindings";

export type ThemeId = "warp" | "graphite" | "midnight" | "daylight";
export type RightClickAction = "menu" | "paste" | "copy";
export type RendererId = "webgl" | "dom";

export type Settings = {
  theme: ThemeId;
  bgOpacity: number;
  fontSize: number;
  fontFamily: string;
  cursorStyle: "bar" | "block" | "underline";
  cursorBlink: boolean;
  lineHeight: number;
  scrollback: number;
  keymap: "emacs" | "vim";
  confirmMultilinePaste: boolean;
  trimCopy: boolean;
  copyOnSelect: boolean;
  rightClick: RightClickAction;
  modifierLinks: boolean;
  textColor: string;
  // WebGL 走 GPU 加速但图集跨终端共享，个别显卡驱动下会出现字形串页；
  // dom 牺牲一点滚动性能换绝对稳定的绘制
  renderer: RendererId;
  // 会话守护：窗格后端跑在 tmux 里，应用重启/改代码后 shell 与运行中的命令都活着
  sessionGuard: boolean;
  // 只存用户改过的动作；缺省即默认绑定
  keybindings: Record<string, string>;
};

type XtermTheme = Record<string, string>;

export const THEMES: Record<ThemeId, { name: string; theme: XtermTheme }> = {
  warp: {
    name: "Warp 黑",
    theme: {
      background: "#000000",
      foreground: "#e6e6e6",
      cursor: "#e6e6e6",
      selectionBackground: "#2e2e2e",
      black: "#616161",
      red: "#ff8272",
      green: "#b4fa72",
      yellow: "#fefdc2",
      blue: "#a5d5fe",
      magenta: "#ff8ffd",
      cyan: "#d0d1fe",
      white: "#f1f1f1",
      brightBlack: "#8e8e8e",
      brightRed: "#ffc4bd",
      brightGreen: "#d6fcb9",
      brightYellow: "#fefdd5",
      brightBlue: "#c1e3fe",
      brightMagenta: "#ffb1fe",
      brightCyan: "#e5e6fe",
      brightWhite: "#feffff",
    },
  },
  graphite: {
    name: "石墨",
    theme: {
      background: "#121417",
      foreground: "#d9dde3",
      cursor: "#d9dde3",
      selectionBackground: "#2b3138",
      black: "#5a616b",
      red: "#f28b82",
      green: "#a3d98b",
      yellow: "#f3df9a",
      blue: "#8ec2f2",
      magenta: "#d99bf0",
      cyan: "#8fd8d6",
      white: "#e8eaee",
      brightBlack: "#88909a",
      brightRed: "#ffb3ab",
      brightGreen: "#c3edb1",
      brightYellow: "#f8ecc2",
      brightBlue: "#b4d8fa",
      brightMagenta: "#e9bdf7",
      brightCyan: "#b6e8e6",
      brightWhite: "#ffffff",
    },
  },
  midnight: {
    name: "午夜",
    theme: {
      background: "#0b0f1a",
      foreground: "#cfd6e6",
      cursor: "#cfd6e6",
      selectionBackground: "#1f2a44",
      black: "#4e5a75",
      red: "#ff7a90",
      green: "#7ee2a8",
      yellow: "#f0dd8a",
      blue: "#7fb4ff",
      magenta: "#c79bff",
      cyan: "#7fd8e8",
      white: "#dde3f0",
      brightBlack: "#77839e",
      brightRed: "#ffa3b3",
      brightGreen: "#a7f0c7",
      brightYellow: "#f7eab5",
      brightBlue: "#aacbff",
      brightMagenta: "#dcbfff",
      brightCyan: "#adeaf3",
      brightWhite: "#ffffff",
    },
  },
  daylight: {
    name: "日光（浅色终端）",
    theme: {
      background: "#fafafa",
      foreground: "#24292f",
      cursor: "#24292f",
      selectionBackground: "#d6e4f5",
      black: "#57606a",
      red: "#cf222e",
      green: "#116329",
      yellow: "#8a6d00",
      blue: "#0a58ca",
      magenta: "#8250df",
      cyan: "#0f6f77",
      white: "#24292f",
      brightBlack: "#6e7781",
      brightRed: "#d1242f",
      brightGreen: "#1a7f37",
      brightYellow: "#9a7b00",
      brightBlue: "#1f6feb",
      brightMagenta: "#9a5cf4",
      brightCyan: "#14838c",
      brightWhite: "#0b0f14",
    },
  },
};

// 外壳三档底色：透明模式需具体 RGB 做 alpha 合成，须与 index.css 中
// html[data-theme=...] 的 --bg/--bg-2/--bg-3 保持同值
export const CHROME_BG: Record<ThemeId, { bg: string; bg2: string; bg3: string }> = {
  warp: { bg: "#000000", bg2: "#0d0d0d", bg3: "#171717" },
  graphite: { bg: "#121417", bg2: "#0d0f12", bg3: "#1b1f24" },
  midnight: { bg: "#0b0f1a", bg2: "#080b13", bg3: "#161d2c" },
  daylight: { bg: "#fafafa", bg2: "#f2f3f5", bg3: "#e7e9ec" },
};

const KEY = "warpkit.settings.v1";

export const DEFAULT_SETTINGS: Settings = {
  theme: "warp",
  bgOpacity: 1,
  fontSize: 13,
  fontFamily:
    'Menlo, "SF Mono", "Cascadia Mono", Consolas, "Liberation Mono", monospace',
  cursorStyle: "bar",
  cursorBlink: true,
  lineHeight: 1.2,
  scrollback: 10000,
  keymap: "emacs",
  confirmMultilinePaste: true,
  trimCopy: true,
  copyOnSelect: false,
  rightClick: "menu",
  modifierLinks: false,
  textColor: "",
  renderer: "webgl",
  sessionGuard: true,
  keybindings: {},
};

// 文字颜色预设；空字符串表示跟随当前主题的前景色
export const TEXT_COLORS: { label: string; value: string }[] = [
  { label: "纯白", value: "#ffffff" },
  { label: "暖白", value: "#f5efdf" },
  { label: "浅灰", value: "#cfd4da" },
  { label: "薄荷", value: "#b8e6c8" },
  { label: "杏色", value: "#f0d9b5" },
  { label: "雾蓝", value: "#bcd4f5" },
];

export const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

// 终端主题 + 自定义文字颜色；空值保持主题自带前景色
export function themeWithTextColor(theme: ThemeId, textColor: string): XtermTheme {
  const base = THEMES[theme].theme;
  return textColor ? { ...base, foreground: textColor } : base;
}

// 预设等宽字体；family 为空表示系统默认栈。stack 末尾统一带 monospace 兜底
export const FONT_CHOICES: { label: string; family: string; stack: string }[] = [
  { label: "系统默认", family: "", stack: DEFAULT_SETTINGS.fontFamily },
  { label: "Menlo", family: "Menlo", stack: 'Menlo, Monaco, "Courier New", monospace' },
  { label: "Monaco", family: "Monaco", stack: 'Monaco, Menlo, monospace' },
  { label: "SF Mono", family: "SF Mono", stack: '"SF Mono", Menlo, Monaco, monospace' },
  { label: "JetBrains Mono", family: "JetBrains Mono", stack: '"JetBrains Mono", Menlo, monospace' },
  { label: "Fira Code", family: "Fira Code", stack: '"Fira Code", Menlo, monospace' },
  { label: "Cascadia Code", family: "Cascadia Code", stack: '"Cascadia Code", Consolas, Menlo, monospace' },
  { label: "Consolas", family: "Consolas", stack: 'Consolas, Menlo, monospace' },
];

const THEME_IDS = Object.keys(THEMES) as ThemeId[];
const SCROLLBACK_CHOICES = [1000, 5000, 10000, 50000];

// localStorage 可能被手改/损坏；逐项校验，坏字段回落默认值，
// 否则一个非法 theme 会让 THEMES[...] 取到 undefined 直接白屏
function sanitize(raw: unknown): Settings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    theme: THEME_IDS.includes(r.theme as ThemeId)
      ? (r.theme as ThemeId)
      : DEFAULT_SETTINGS.theme,
    bgOpacity:
      typeof r.bgOpacity === "number" && Number.isFinite(r.bgOpacity)
        ? Math.min(1, Math.max(0.7, Math.round(r.bgOpacity * 100) / 100))
        : DEFAULT_SETTINGS.bgOpacity,
    fontSize:
      typeof r.fontSize === "number" && Number.isFinite(r.fontSize)
        ? Math.min(22, Math.max(10, Math.round(r.fontSize)))
        : DEFAULT_SETTINGS.fontSize,
    fontFamily:
      typeof r.fontFamily === "string" && r.fontFamily.trim()
        ? r.fontFamily
        : DEFAULT_SETTINGS.fontFamily,
    cursorStyle:
      r.cursorStyle === "bar" ||
      r.cursorStyle === "block" ||
      r.cursorStyle === "underline"
        ? r.cursorStyle
        : DEFAULT_SETTINGS.cursorStyle,
    cursorBlink:
      typeof r.cursorBlink === "boolean" ? r.cursorBlink : DEFAULT_SETTINGS.cursorBlink,
    lineHeight:
      typeof r.lineHeight === "number" && Number.isFinite(r.lineHeight)
        ? Math.min(1.6, Math.max(1, Math.round(r.lineHeight * 100) / 100))
        : DEFAULT_SETTINGS.lineHeight,
    scrollback: SCROLLBACK_CHOICES.includes(r.scrollback as number)
      ? (r.scrollback as number)
      : DEFAULT_SETTINGS.scrollback,
    keymap:
      r.keymap === "emacs" || r.keymap === "vim"
        ? r.keymap
        : DEFAULT_SETTINGS.keymap,
    confirmMultilinePaste:
      typeof r.confirmMultilinePaste === "boolean"
        ? r.confirmMultilinePaste
        : DEFAULT_SETTINGS.confirmMultilinePaste,
    trimCopy: typeof r.trimCopy === "boolean" ? r.trimCopy : DEFAULT_SETTINGS.trimCopy,
    copyOnSelect:
      typeof r.copyOnSelect === "boolean" ? r.copyOnSelect : DEFAULT_SETTINGS.copyOnSelect,
    rightClick:
      r.rightClick === "menu" || r.rightClick === "paste" || r.rightClick === "copy"
        ? r.rightClick
        : DEFAULT_SETTINGS.rightClick,
    modifierLinks:
      typeof r.modifierLinks === "boolean"
        ? r.modifierLinks
        : DEFAULT_SETTINGS.modifierLinks,
    textColor:
      typeof r.textColor === "string" && HEX_COLOR_RE.test(r.textColor)
        ? r.textColor.toLowerCase()
        : DEFAULT_SETTINGS.textColor,
    renderer:
      r.renderer === "webgl" || r.renderer === "dom"
        ? r.renderer
        : DEFAULT_SETTINGS.renderer,
    sessionGuard:
      typeof r.sessionGuard === "boolean"
        ? r.sessionGuard
        : DEFAULT_SETTINGS.sessionGuard,
    keybindings: sanitizeKeybindings(r.keybindings),
  };
}

// 坏绑定直接丢弃、回落默认；只接受 "mod+shift+t" 这种规范形式
function sanitizeKeybindings(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    // 空串 = 显式解绑，其余必须是规范组合
    if (v === "" || isValidBinding(v)) out[id] = v;
  }
  return out;
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? sanitize(JSON.parse(raw)) : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let current = load();
const subs = new Set<(s: Settings) => void>();

export function getSettings(): Settings {
  return current;
}

export function setSettings(patch: Partial<Settings>) {
  current = sanitize({ ...current, ...patch });
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // 存储满等异常忽略
  }
  subs.forEach((fn) => fn(current));
}

export function subscribeSettings(fn: (s: Settings) => void): () => void {
  subs.add(fn);
  return () => subs.delete(fn);
}

export function useSettings(): Settings {
  const [s, setS] = useState(current);
  useEffect(() => subscribeSettings(setS), []);
  return s;
}
