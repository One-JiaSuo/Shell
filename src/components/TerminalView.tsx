import { useEffect, useRef, useState } from "react";
import { Terminal, type IMarker } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import "@xterm/xterm/css/xterm.css";
import { THEMES, themeWithTextColor, useSettings } from "../lib/settings";
import { formatKeys, resolveKeys, type ActionId } from "../lib/keybindings";
import { useFocusTrap } from "../lib/useFocusTrap";
import { pushFeedback } from "../lib/feedback";
import { loadScrollback, saveScrollback } from "../lib/scrollback";
import { startPane, stopPane, dropPane, setPaneScreen } from "../lib/activity";
import {
  spawnPty,
  writePty,
  resizePty,
  killPty,
  getPtyCwd,
  getClipboardFilePaths,
  openExternal,
  onPtyOutput,
  onPtyExit,
  ptyGuardInfo,
  ptyReattachHistory,
  b64ToBytes,
} from "../lib/pty";

const IS_MAC = navigator.userAgent.includes("Mac");

// 块输出超过上限时只保留最近 500 行，复制/分享必须带上这句，避免当成完整输出
const TRUNC_NOTE = "…（输出已截断，仅保留最近 500 行）";
function withTruncNote(b: { output: string; truncated: boolean }): string {
  return b.truncated ? `${b.output}\n\n${TRUNC_NOTE}` : b.output;
}

// 粘贴文件夹路径时按 shell 单引号规则转义，含空格 / 引号的路径仍是一个参数
function shellQuote(p: string): string {
  return "'" + p.replace(/'/g, "'\\''") + "'";
}

// 复制内容去掉每行行尾的空格 / 制表符（终端输出常带 ANSI 排版尾随空白）
function trimTrailingWs(text: string): string {
  return text.replace(/[ \t]+$/gm, "");
}

export type Block = {
  id: number;
  cmd: string;
  exitCode: number | null;
  done: boolean;
  line: number;
  endLine: number | null;
  startedAt: number;
  durationMs: number | null;
  output: string;
  // 输出行数超过 captureOutput 的上限被裁掉，复制/分享时要显式说明
  truncated: boolean;
};

// 命令块的行号会随 scrollback 淘汰整体上移；marker 由 xterm 跟随行移动，
// 存相对 marker 的偏移（marker.line 为 -1 表示该行已滚出缓冲区）
type BlockMark = { m: IMarker; startOff: number; endOff: number | null };

function blockRange(
  marks: Map<number, BlockMark>,
  b: Block,
): { start: number; end: number | null } | null {
  const mk = marks.get(b.id);
  if (!mk) return { start: b.line, end: b.endLine };
  if (mk.m.line < 0) return null;
  return {
    start: mk.m.line + mk.startOff,
    end: mk.endOff == null ? null : mk.m.line + mk.endOff,
  };
}

type Props = {
  active: boolean;
  autoFocus?: boolean;
  tabId: string;
  paneId: string;
  shell?: string | null;
  cwd?: string | null;
  envs?: Record<string, string>;
  showBlocks?: boolean;
  onHideBlocks?: () => void;
  onCwd?: (cwd: string) => void;
  onSplit?: (dir: "row" | "col") => void;
  onClosePane?: () => void;
};

const STARRED_KEY = "warpkit.starred.v1";

// 查找高亮随主题走：深色背景用琥珀点出当前命中，浅色背景用暖黄
function findOptsFor(bg: string): ISearchOptions {
  const m = /^#?([0-9a-f]{6})$/i.exec(bg.trim());
  const n = m ? parseInt(m[1], 16) : 0;
  const lum = m
    ? (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
    : 0;
  if (lum < 0.5) {
    return {
      decorations: {
        matchBackground: "#2e2e2e",
        matchBorder: "#4a4a4a",
        matchOverviewRuler: "#4a4a4a",
        activeMatchBackground: "#5c4a24",
        activeMatchBorder: "#d9b25f",
        activeMatchColorOverviewRuler: "#d9b25f",
      },
    };
  }
  return {
    decorations: {
      matchBackground: "#ffe9a8",
      matchBorder: "#d9b25f",
      matchOverviewRuler: "#d9b25f",
      activeMatchBackground: "#ffd54f",
      activeMatchBorder: "#8a6d1d",
      activeMatchColorOverviewRuler: "#8a6d1d",
    },
  };
}

function loadStarred(): Set<string> {
  try {
    const raw = localStorage.getItem(STARRED_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(
      Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : [],
    );
  } catch {
    return new Set();
  }
}

function saveStarred(s: Set<string>) {
  try {
    localStorage.setItem(STARRED_KEY, JSON.stringify([...s]));
  } catch {
    // ignore
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 回退 execCommand
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    // ignore
  }
  ta.remove();
  return ok;
}

function b64ToText(b64: string): string {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

function firstLine(s: string): string {
  const i = s.indexOf("\n");
  return (i >= 0 ? s.slice(0, i) : s).trimEnd();
}

// 多行粘贴确认条：焦点圈定、Esc 取消、Enter 确认，按键不再漏进终端
function PasteConfirm({
  text,
  onConfirm,
  onCancel,
}: {
  text: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dlgRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dlgRef);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      } else if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        onConfirm();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onConfirm, onCancel]);

  return (
    <div
      ref={dlgRef}
      className="paste-confirm"
      role="alertdialog"
      aria-modal="true"
      aria-label="确认粘贴"
    >
      <div className="paste-confirm-text">
        粘贴 {text.split(/\r?\n/).length} 行内容？
        <div className="paste-confirm-sub">多行粘贴可能被逐行执行</div>
      </div>
      <div className="paste-confirm-actions">
        <button className="btn-primary" onClick={onConfirm}>
          粘贴
        </button>
        <button onClick={onCancel}>取消</button>
      </div>
    </div>
  );
}

function extractCommand(line: string): string {
  const t = line.replace(/\r/g, "").trimEnd();
  if (!t.trim()) return "";
  // 传统提示符 "$ " / "% " / "# "：仅当出现在行首区域时才当作提示符，避免误伤重定向
  for (const ch of ["$", "%", "#"]) {
    const i = t.indexOf(ch + " ");
    if (i >= 0 && i < 60) {
      const tail = t.slice(i + 2).trim();
      if (tail) return tail;
    }
  }
  // 现代提示符：行首符号 + 可选工作目录（如 ➜  ~ / ❯  dir ❯）
  const m = t.match(/^\s*(?:[❯➜λ→]\s+(?:[~/][^\s]*\s+)?)(.*)$/);
  if (m) return m[1].trimEnd();
  return t.trimEnd();
}

export default function TerminalView({
  active,
  autoFocus = true,
  tabId,
  paneId,
  shell,
  cwd,
  envs,
  showBlocks = true,
  onHideBlocks,
  onCwd,
  onSplit,
  onClosePane,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const autoFocusRef = useRef(autoFocus);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);
  // 渲染器热切换入口：addon 的挂载/卸载只能在创建终端的作用域里做
  const attachWebglRef = useRef<() => void>(() => {});
  const detachWebglRef = useRef<() => void>(() => {});
  const ptyIdRef = useRef<number | null>(null);
  const currentBlockRef = useRef<Block | null>(null);
  const oscSeenRef = useRef(false);
  const promptOpenRef = useRef(true);
  const promptLineRef = useRef(0);
  const pendingCmdRef = useRef<string | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const blockSeqRef = useRef(1);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const blocksRef = useRef<Block[]>([]);
  const blockMarksRef = useRef<Map<number, BlockMark>>(new Map());
  useEffect(() => {
    blocksRef.current = blocks;
    // 被 MAX_BLOCKS 裁掉的块顺手释放 marker，别让 xterm 内部链表越堆越长
    const alive = new Set(blocks.map((b) => b.id));
    for (const [id, mk] of blockMarksRef.current) {
      if (!alive.has(id)) {
        mk.m.dispose();
        blockMarksRef.current.delete(id);
      }
    }
  }, [blocks]);
  // 右键钉住的命令块工具条（id + 纵向位置）
  const [hover, setHover] = useState<{ id: number; top: number } | null>(null);
  const [kbHoverSt, setKbHoverSt] = useState<{ id: number; top: number } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  // 复制回执：工具条按钮短暂变「已复制」，否则复制成功毫无反馈
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);
  const doCopy = (key: string, text: string) => {
    void copyText(settingsRef.current.trimCopy ? trimTrailingWs(text) : text);
    setCopiedKey(key);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopiedKey(null), 1200);
  };
  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    },
    [],
  );
  const [pasteText, setPasteText] = useState<string | null>(null);
  // 右键菜单：xterm 本身只在右键选词，没有菜单，这条是终端刚需
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; hasSel: boolean } | null>(
    null,
  );
  const ctxRef = useRef<HTMLDivElement>(null);
  const [ctxErr, setCtxErr] = useState<string | null>(null);
  // 不在底部（用户翻看历史）时显示「跳到最新输出」浮标
  const [atBottom, setAtBottom] = useState(true);
  // 拖拽文件经过本窗格时高亮落点
  const [dragOver, setDragOver] = useState(false);
  const pasteRef = useRef<(text: string) => void>(() => {});
  useEffect(() => {
    if (!ctxMenu) return;
    ctxRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const onDown = (ev: MouseEvent) => {
      if (ctxRef.current && ev.target instanceof Node && ctxRef.current.contains(ev.target)) return;
      setCtxMenu(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        setCtxMenu(null);
        termRef.current?.focus();
        return;
      }
      if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
      const items = [
        ...(ctxRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []),
      ];
      if (!items.length) return;
      ev.preventDefault();
      const cur = items.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        ev.key === "ArrowDown"
          ? items[(cur + 1) % items.length]
          : items[(cur - 1 + items.length) % items.length];
      next?.focus();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [ctxMenu]);
  // 右键唤出的工具条：点别处或按 Esc 收起
  useEffect(() => {
    if (!hover) return;
    const onDown = (ev: MouseEvent) => {
      if (toolbarRef.current && ev.target instanceof Node && toolbarRef.current.contains(ev.target)) {
        return;
      }
      setHover(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      setHover(null);
      termRef.current?.focus();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [hover]);
  const [filter, setFilter] = useState("");
  const [starred, setStarred] = useState<Set<string>>(() => loadStarred());
  const settings = useSettings();
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const searchAddonRef = useRef<SearchAddon | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findResults, setFindResults] = useState({ index: -1, count: 0 });
  const findStateRef = useRef({ open: false, q: "" });
  useEffect(() => {
    findStateRef.current = { open: findOpen, q: findQuery };
  }, [findOpen, findQuery]);
  const activeRef = useRef(active);
  // 可见性切换：可见时立即冲刷积压滚屏并挂回 WebGL；隐藏时先落一次盘再卸 WebGL
  const persistFlushRef = useRef<((force: boolean) => void) | null>(null);
  useEffect(() => {
    activeRef.current = active;
    persistFlushRef.current?.(false);
    if (active) {
      if (settingsRef.current.renderer !== "dom") attachWebglRef.current();
    } else {
      detachWebglRef.current();
    }
  }, [active]);

  const onCwdRef = useRef(onCwd);
  useEffect(() => {
    onCwdRef.current = onCwd;
  }, [onCwd]);

  const refreshCwd = () => {
    const id = ptyIdRef.current;
    if (id == null) return;
    getPtyCwd(id)
      .then((p) => {
        if (p) onCwdRef.current?.(p);
      })
      .catch(() => {});
  };

  const runText = (text: string, run: boolean) => {
    const term = termRef.current;
    const id = ptyIdRef.current;
    if (!term || id == null) return;
    if (run) {
      writePty(id, text.replace(/\r/g, "") + "\r").catch(() => {});
    } else {
      term.paste(text);
    }
    term.focus();
  };

  const ctxCopy = () => {
    const t = termRef.current?.getSelection() ?? "";
    if (t) void copyText(settingsRef.current.trimCopy ? trimTrailingWs(t) : t);
    setCtxMenu(null);
    termRef.current?.focus();
  };
  const ctxPaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setCtxMenu(null);
      if (text) pasteRef.current(text);
      else termRef.current?.focus();
    } catch {
      // 剪贴板读取被拒时菜单留在原地给出提示
      setCtxErr("无法读取剪贴板");
    }
  };
  const ctxClear = () => {
    termRef.current?.clear();
    setCtxMenu(null);
    termRef.current?.focus();
  };
  // 菜单里显示的键位跟随设置实时变化
  const kb = (id: ActionId) => {
    const b = resolveKeys(settings.keybindings)[id];
    return b ? formatKeys(b).join("") : "";
  };
  const ctxSplit = (dir: "row" | "col") => {
    setCtxMenu(null);
    onSplit?.(dir);
  };
  const ctxClosePane = () => {
    setCtxMenu(null);
    onClosePane?.();
  };

  const toggleStar = (cmd: string) => {
    setStarred((prev) => {
      const next = new Set(prev);
      if (next.has(cmd)) next.delete(cmd);
      else next.add(cmd);
      saveStarred(next);
      return next;
    });
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const marks = blockMarksRef.current;

    const s0 = settingsRef.current;
    const transparent0 = s0.bgOpacity < 0.999;
    const term = new Terminal({
      fontFamily: s0.fontFamily,
      fontSize: s0.fontSize,
      lineHeight: s0.lineHeight,
      cursorBlink: s0.cursorBlink,
      cursorStyle: s0.cursorStyle,
      allowProposedApi: true,
      scrollback: s0.scrollback,
      // 透明模式下终端自身完全透出，底色由终端区容器单层提供，避免 alpha 叠乘
      allowTransparency: transparent0,
      theme: transparent0
        ? { ...themeWithTextColor(s0.theme, s0.textColor), background: "rgba(0,0,0,0)" }
        : themeWithTextColor(s0.theme, s0.textColor),
      macOptionIsMeta: true,
    });
    termRef.current = term;

    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    // Tauri 里 window.open 到不了系统浏览器，链接点击走后端 opener
    term.loadAddon(
      new WebLinksAddon((ev, uri) => {
        // 「链接需修饰键」开启时，纯点击不动作，防误触
        if (settingsRef.current.modifierLinks && !(ev.metaKey || ev.ctrlKey)) return;
        ev.preventDefault();
        void openExternal(uri);
      }),
    );
    // Unicode 15 宽度表 + 字素簇：中/日/韩宽字符、emoji 组合字符按两格计。
    // 必须在 WebGL 之前加载，渲染器按此宽度表测量格子
    try {
      term.loadAddon(new UnicodeGraphemesAddon());
    } catch {
      // addon 异常时保持默认宽度表
    }
    const searchAddon = new SearchAddon();
    searchAddonRef.current = searchAddon;
    term.loadAddon(searchAddon);
    const serializeAddon = new SerializeAddon();
    term.loadAddon(serializeAddon);
    const offFindResults = searchAddon.onDidChangeResults((e) => {
      setFindResults({ index: e.resultIndex, count: e.resultCount });
    });
    term.open(host);
    // WebGL 接管前 DOM 渲染器可能已经画过字符（早期 PTY 输出），
    // 图集坐标与 DOM 像素互不相认，不整屏重绘就会留下重影/错字
    const repaint = () => term.refresh(0, Math.max(0, term.rows - 1));
    const attachWebgl = () => {
      if (webglRef.current) return;
      try {
        const webgl = new WebglAddon();
        // 上下文丢失（休眠唤醒/显卡切换/显存回收）时卸载 addon，
        // xterm 会自动退回 DOM 渲染，再整屏重绘保证画面完整
        webgl.onContextLoss(() => {
          webgl.dispose();
          webglRef.current = null;
          repaint();
        });
        term.loadAddon(webgl);
        webglRef.current = webgl;
        repaint();
      } catch {
        // WebGL 不可用时回退 xterm 默认渲染
      }
    };
    const detachWebgl = () => {
      const webgl = webglRef.current;
      if (!webgl) return;
      webglRef.current = null;
      try {
        webgl.dispose();
      } catch {
        // 已释放则忽略
      }
      repaint();
    };
    attachWebglRef.current = attachWebgl;
    detachWebglRef.current = detachWebgl;
    // 隐藏标签先不建 GPU 上下文，等切到可见时再挂
    if (activeRef.current && s0.renderer !== "dom") attachWebgl();
    // 隐藏标签下容器 0 尺寸，fit 会得出 2x2；等可见后由 ResizeObserver 校正
    if (host.clientWidth >= 50 && host.clientHeight >= 40) fit.fit();
    let disposed = false;
    let unlistenOut: (() => void) | null = null;
    let unlistenExit: (() => void) | null = null;
    let ptyId: number | null = null;
    // spawnPty 解析前到达的输出（首个提示符/banner 常在这时到）先攒着，
    // 事件里带 pty id，拿到自己的 id 后再认领；否则会被静默丢掉
    const earlyOut: { id: number; data: string }[] = [];

    // —— 滚屏持久化：只落普通屏，alt screen（vim/chains 等 TUI）回放会花屏，
    // 遇到时跳过保存、保留上一次普通屏内容 ——
    const MAX_PERSIST_BYTES = 10 * 1024 * 1024;
    // 可见标签按 1.5s 节流；隐藏标签拉长到 12s，切回可见时立即冲刷
    const PERSIST_ACTIVE_MS = 1500;
    const PERSIST_HIDDEN_MS = 12000;
    let persistTimer = 0;
    let hasContent = false;
    let persistDirty = false;
    const persistNow = () => {
      if (term.buffer.active.type === "alternate") return;
      try {
        const rows = Math.min(4000, term.options.scrollback ?? 4000);
        const data = serializeAddon.serialize({ scrollback: rows });
        if (data && data.length <= MAX_PERSIST_BYTES) {
          saveScrollback(paneId, data);
          persistDirty = false;
        }
      } catch {
        // 序列化异常不影响终端
      }
    };
    // 前沿节流而非尾随 debounce：窗口可见时保证至少每 1.5s 落一次盘
    const schedulePersist = () => {
      hasContent = true;
      persistDirty = true;
      if (persistTimer) return;
      persistTimer = window.setTimeout(() => {
        persistTimer = 0;
        persistNow();
      }, activeRef.current ? PERSIST_ACTIVE_MS : PERSIST_HIDDEN_MS);
    };
    // force 用于关窗/卸载路径：不管脏标记，有内容就落
    const flushPersist = (force: boolean) => {
      if (!hasContent || (!force && !persistDirty)) return;
      if (persistTimer) {
        window.clearTimeout(persistTimer);
        persistTimer = 0;
      }
      persistNow();
    };
    persistFlushRef.current = flushPersist;

    const activeLine = () => term.buffer.active.baseY + term.buffer.active.cursorY;
    // 只取光标之前的文本，避免把 zsh-autosuggestions 的灰色补全提示当作命令
    const bufferLineText = (y: number, useCursor = true) => {
      const buf = term.buffer.active;
      const line = buf.getLine(y);
      if (!line) return "";
      return useCursor
        ? line.translateToString(true, 0, Math.max(buf.cursorX, 1))
        : line.translateToString(true);
    };

    const captureOutput = (
      startLine: number,
      endLine: number | null,
    ): { text: string; truncated: boolean } => {
      const buf = term.buffer.active;
      const from = startLine + 1;
      const to = Math.min(endLine ?? activeLine(), buf.baseY + buf.cursorY);
      const lines: string[] = [];
      for (let y = from; y <= to; y++) {
        const l = buf.getLine(y);
        if (!l) continue;
        lines.push(l.translateToString(true));
      }
      while (lines.length && !lines[0].trim()) lines.shift();
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      const truncated = lines.length > 500;
      return { text: lines.slice(-500).join("\n"), truncated };
    };

    // 上限 200 条：长时间使用不能无限吃内存，面板也只显示最近这些
    const MAX_BLOCKS = 200;

    const beginBlock = (cmd: string, line: number) => {
      if (currentBlockRef.current) finishBlock(null);
      startPane(paneId, cmd.trim());
      const b: Block = {
        id: blockSeqRef.current++,
        cmd: cmd || "(command)",
        exitCode: null,
        done: false,
        line,
        endLine: null,
        startedAt: Date.now(),
        durationMs: null,
        output: "",
        truncated: false,
      };
      currentBlockRef.current = b;
      const at = activeLine();
      const m = term.registerMarker(0);
      if (m) blockMarksRef.current.set(b.id, { m, startOff: line - at, endOff: null });
      setBlocks((prev) => {
        const next = [...prev, b];
        return next.length > MAX_BLOCKS ? next.slice(next.length - MAX_BLOCKS) : next;
      });
    };

    const finishBlock = (code: number | null) => {
      const b = currentBlockRef.current;
      if (!b) return;
      currentBlockRef.current = null;
      stopPane(paneId);
      const endLine = activeLine();
      const mk = blockMarksRef.current.get(b.id);
      if (mk && mk.m.line >= 0) mk.endOff = endLine - mk.m.line;
      const out = captureOutput(b.line, endLine);
      const done: Block = {
        ...b,
        done: true,
        exitCode: code,
        endLine,
        durationMs: Date.now() - b.startedAt,
        output: out.text,
        truncated: out.truncated,
      };
      setBlocks((prev) => {
        const next = prev.filter((x) => x.id !== b.id);
        next.push(done);
        return next.length > MAX_BLOCKS ? next.slice(next.length - MAX_BLOCKS) : next;
      });
      window.dispatchEvent(
        new CustomEvent("warpkit:block", {
          detail: {
            tabId,
            paneId,
            id: done.id,
            cmd: done.cmd,
            exitCode: done.exitCode,
            durationMs: done.durationMs,
            output: done.output.slice(-2000),
          },
        }),
      );
      // 有 OSC 7 的 shell 每个提示符都会报 cwd，不必再 fork 一次 lsof
      if (!oscSeenRef.current) refreshCwd();
    };

    term.parser.registerOscHandler(7, (data: string) => {
      const m = data.match(/^file:\/\/[^/]*(\/.*)$/);
      if (m) {
        try {
          const p = decodeURIComponent(m[1]);
          if (p) onCwdRef.current?.(p);
        } catch {
          // 非法转义忽略
        }
      }
      return true;
    });

    // 自定义 OSC 7790：predexec 携带的命令原文（base64），比屏幕抓取精确
    term.parser.registerOscHandler(7790, (data: string) => {
      const m = data.match(/^cmd;(.*)$/);
      if (m) pendingCmdRef.current = b64ToText(m[1]);
      return true;
    });

    term.parser.registerOscHandler(133, (data: string) => {
      oscSeenRef.current = true;
      const kind = data.slice(0, 1);
      if (kind === "A") {
        promptOpenRef.current = true;
        promptLineRef.current = activeLine();
      } else if (kind === "C") {
        promptOpenRef.current = false;
        const precise = pendingCmdRef.current;
        pendingCmdRef.current = null;
        const cmd =
          precise ?? extractCommand(bufferLineText(Math.max(0, activeLine() - 1), false));
        beginBlock(cmd, promptLineRef.current);
      } else if (kind === "D") {
        promptOpenRef.current = true;
        const codeStr = data.includes(";") ? data.split(";")[1] : "";
        const code = /^\d+$/.test(codeStr) ? parseInt(codeStr, 10) : null;
        finishBlock(code);
      }
      return true;
    });

    // 无 shell 集成时的降级分块：回车开块，输出静默 600ms 收块
    const bumpIdle = () => {
      if (oscSeenRef.current) return;
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = window.setTimeout(() => {
        if (currentBlockRef.current) finishBlock(null);
      }, 600);
    };

    const onData = term.onData((data: string) => {
      const id = ptyIdRef.current;
      if (id != null) writePty(id, data).catch(() => {});
      if (!oscSeenRef.current && data === "\r") {
        const cmd = extractCommand(bufferLineText(activeLine()));
        if (cmd) beginBlock(cmd, activeLine());
      }
    });

    // 拖拽分隔条要跟手（body.resizing 时逐帧 fit）；拆分/关闭窗格、窗口缩放等
    // 带过渡的布局变化等尺寸稳定后再 fit，避免过渡期间文字逐帧重排跳动
    let roRaf = 0;
    let roTimer = 0;
    let lastCols = -1;
    let lastRows = -1;
    const fitNow = () => {
      if (disposed || !fitRef.current) return;
      // 隐藏标签的容器是 0 尺寸，fit 会算出 2x2 并同步给 PTY/tmux 把会话缩坏
      if (host.clientWidth < 50 || host.clientHeight < 40) return;
      try {
        fitRef.current.fit();
      } catch {
        return;
      }
      const id = ptyIdRef.current;
      if (id == null) return;
      if (term.cols === lastCols && term.rows === lastRows) return;
      lastCols = term.cols;
      lastRows = term.rows;
      resizePty(id, term.cols, term.rows).catch(() => {});
    };
    const ro = new ResizeObserver(() => {
      if (document.body.classList.contains("resizing")) {
        if (roRaf) return;
        roRaf = requestAnimationFrame(() => {
          roRaf = 0;
          fitNow();
        });
        return;
      }
      window.clearTimeout(roTimer);
      roTimer = window.setTimeout(fitNow, 80);
    });
    ro.observe(host);

    // —— 命令块工具条：右键时按点击行匹配命令块 ——
    const cellMetrics = () => {
      const screen = host.querySelector(".xterm-screen") as HTMLElement | null;
      if (!screen) return null;
      const r = screen.getBoundingClientRect();
      return { rect: r, cw: r.width / Math.max(1, term.cols), ch: r.height / Math.max(1, term.rows) };
    };
    const hostRect = () => host.getBoundingClientRect();
    // 点击位置命中的命令块；工具条垂直对齐到点击所在行
    const blockAt = (clientY: number) => {
      const m = cellMetrics();
      if (!m) return null;
      const viewportRow = Math.floor((clientY - m.rect.top) / m.ch);
      if (viewportRow < 0 || viewportRow >= term.rows) return null;
      const absRow = term.buffer.active.viewportY + viewportRow;
      const target = blocksRef.current.find((b) => {
        const r = blockRange(blockMarksRef.current, b);
        return r != null && absRow >= r.start && (r.end == null || absRow <= r.end);
      });
      if (!target) return null;
      const top = m.rect.top - hostRect().top + viewportRow * m.ch + m.ch / 2;
      return { id: target.id, top };
    };

    // —— 跳到最新输出浮标：视口离开底部时显示 ——
    const updateAtBottom = () => {
      const buf = term.buffer.active;
      const v = buf.viewportY >= buf.baseY;
      setAtBottom((prev) => (prev === v ? prev : v));
    };
    // 工具条是钉在视口坐标上的，内容一滚就错位，滚动即收起
    const onTermScroll = () => {
      updateAtBottom();
      setHover(null);
      setKbHoverSt(null);
    };
    const offScroll = term.onScroll(onTermScroll);
    const offWriteParsed = term.onWriteParsed(() => {
      updateAtBottom();
      schedulePersist();
      // 全屏程序（vim/ssh/top）走 alt screen，OSC133 看不到命令边界，用它兜底判忙
      setPaneScreen(paneId, term.buffer.active.type === "alternate");
    });

    // —— 单击定位（仅在提示符输入期、同行、未选中文本时）——
    let downAt: { x: number; y: number; t: number } | null = null;
    const onDown = (ev: MouseEvent) => {
      if (ev.button === 1) {
        // 中键粘贴（X11 习惯）：中键默认会触发滚动/自动滚动，一律接管
        ev.preventDefault();
        navigator.clipboard
          .readText()
          .then((text) => {
            if (text) pasteRef.current(text);
            else term.focus();
          })
          .catch(() => term.focus());
        return;
      }
      downAt = { x: ev.clientX, y: ev.clientY, t: Date.now() };
    };
    const onUp = (ev: MouseEvent) => {
      // 选中即复制：划选完抬手就进剪贴板，不插光标定位动作
      if (ev.button === 0 && settingsRef.current.copyOnSelect && term.hasSelection()) {
        const t = term.getSelection();
        if (t) {
          void copyText(settingsRef.current.trimCopy ? trimTrailingWs(t) : t).then((ok) => {
            // 复制成功给一次状态栏轻闪，否则静默复制用户无从确认
            if (ok) window.dispatchEvent(new CustomEvent("warpkit:copied"));
          });
        }
        downAt = null;
        return;
      }
      const d = downAt;
      downAt = null;
      if (!d || ev.button !== 0) return;
      if (Math.abs(d.x - ev.clientX) > 3 || Math.abs(d.y - ev.clientY) > 3) return;
      if (Date.now() - d.t > 500) return;
      if (!oscSeenRef.current || !promptOpenRef.current) return;
      if (term.hasSelection()) return;
      if (currentBlockRef.current) return;
      const m = cellMetrics();
      if (!m) return;
      const viewportRow = Math.floor((ev.clientY - m.rect.top) / m.ch);
      const col = Math.max(0, Math.floor((ev.clientX - m.rect.left) / m.cw));
      const buf = term.buffer.active;
      const cursorRowViewport = buf.cursorY;
      if (viewportRow !== cursorRowViewport) return;
      const delta = col - buf.cursorX;
      if (delta === 0) return;
      if (delta > 0) {
        // 行尾右侧往往是补全灰字，点过去会误接受补全
        const line = buf.getLine(activeLine());
        const len = line ? line.translateToString(true).length : 0;
        if (col > len) return;
        const id = ptyIdRef.current;
        if (id != null) writePty(id, "\x1b[C".repeat(delta)).catch(() => {});
      } else {
        const id = ptyIdRef.current;
        if (id != null) writePty(id, "\x1b[D".repeat(-delta)).catch(() => {});
      }
      term.focus();
    };
    host.addEventListener("mousedown", onDown);
    host.addEventListener("mouseup", onUp);

    // —— 粘贴：文件/文件夹插入路径，文本走多行确认 ——
    const onPaste = (ev: ClipboardEvent) => {
      const dt = ev.clipboardData;
      // Finder 复制的文件在 Web 层拿不到真实路径，交给后端读系统剪贴板
      if (dt && (dt.files.length > 0 || Array.from(dt.types).includes("Files"))) {
        ev.preventDefault();
        ev.stopPropagation();
        getClipboardFilePaths()
          .then((paths) => {
            if (paths.length > 0) {
              pasteRef.current(paths.map(shellQuote).join(" "));
              return;
            }
            // 图片等无文件 URL 的剪贴板：能取到文本就按普通粘贴
            const text = dt.getData("text/plain");
            if (text) {
              pasteRef.current(text);
              return;
            }
            pushFeedback({ msg: "剪贴板里没有可插入的文件路径或文本", severity: "warn" });
          })
          .catch(() => {
            // 后端读不到系统剪贴板（或浏览器调试环境）：有文本就退回普通粘贴
            const text = dt.getData("text/plain");
            if (text) {
              pasteRef.current(text);
              return;
            }
            pushFeedback({
              msg: "读取剪贴板文件路径失败，请直接复制文本粘贴",
              severity: "warn",
            });
          });
        return;
      }
      const text = dt?.getData("text/plain") ?? "";
      const multi = /\r?\n/.test(text.replace(/\r?\n$/, ""));
      if (multi && settingsRef.current.confirmMultilinePaste) {
        ev.preventDefault();
        ev.stopPropagation();
        setPasteText(text);
      }
    };
    host.addEventListener("paste", onPaste, true);

    // 右键菜单的程序化粘贴也走多行确认
    pasteRef.current = (text: string) => {
      const multi = /\r?\n/.test(text.replace(/\r?\n$/, ""));
      if (multi && settingsRef.current.confirmMultilinePaste) setPasteText(text);
      else term.paste(text);
      term.focus();
    };

    // —— 拖拽文件 / 文件夹插入路径：HTML5 drop 拿不到真实路径，走 Tauri 原生拖放 ——
    // 每窗格都监听，按落点的 CSS 坐标判定是否属于自己
    let unlistenDrag: (() => void) | null = null;
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((ev) => {
          const p = ev.payload;
          const dpr = window.devicePixelRatio || 1;
          const inside = (() => {
            if (p.type === "leave" || !("position" in p) || !p.position) return false;
            const r = host.getBoundingClientRect();
            const x = p.position.x / dpr;
            const y = p.position.y / dpr;
            return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
          })();
          if (p.type === "drop") {
            setDragOver(false);
            if (!inside || !p.paths.length) return;
            pasteRef.current(p.paths.map(shellQuote).join(" "));
            return;
          }
          setDragOver(inside);
        }),
      )
      .then((un) => {
        if (disposed) un();
        else unlistenDrag = un;
      })
      .catch(() => {
        // 浏览器调试环境没有 Tauri 拖放
      });

    // 右键：屏蔽 WebView 默认菜单，在点击处弹出终端菜单
    const onCtx = (ev: MouseEvent) => {
      ev.preventDefault();
      const mode = settingsRef.current.rightClick;
      // 落在命令块上：弹该块的工具条；空白处仍走通用菜单
      if (mode === "menu") {
        const hit = blockAt(ev.clientY);
        if (hit) {
          setCtxMenu(null);
          setHover(hit);
          term.focus();
          return;
        }
      }
      setHover(null);
      // 用户可把右键直接映射为粘贴 / 复制，省掉一次菜单点击
      if (mode === "paste") {
        navigator.clipboard
          .readText()
          .then((text) => {
            if (text) pasteRef.current(text);
            else term.focus();
          })
          .catch(() => term.focus());
        return;
      }
      if (mode === "copy") {
        const t = term.getSelection();
        if (t) void copyText(settingsRef.current.trimCopy ? trimTrailingWs(t) : t);
        term.focus();
        return;
      }
      const r = wrapRef.current?.getBoundingClientRect() ?? host.getBoundingClientRect();
      setCtxErr(null);
      setCtxMenu({
        x: Math.max(4, Math.min(ev.clientX - r.left, r.width - 132)),
        y: Math.max(4, Math.min(ev.clientY - r.top, r.height - 112)),
        hasSel: term.hasSelection(),
      });
    };
    host.addEventListener("contextmenu", onCtx);

    (async () => {
      try {
        unlistenOut = await onPtyOutput((p) => {
          if (ptyId === null) {
            earlyOut.push(p);
            if (earlyOut.length > 256) earlyOut.shift();
            return;
          }
          if (p.id !== ptyId) return;
          term.write(b64ToBytes(p.data));
          bumpIdle();
        });
        unlistenExit = await onPtyExit((p) => {
          if (p.id !== ptyId) return;
          // tmux 守护下 attach 客户端被 detach/kill 不等于命令结束：会话仍存活时
          // 不结束命令块、不打印退出码，只提示已分离，重连即可恢复现场
          void (async () => {
            if (settingsRef.current.sessionGuard) {
              try {
                const info = await ptyGuardInfo(paneId);
                if (disposed) return;
                if (info.available && info.alive) {
                  term.write(
                    "\r\n\x1b[2m[已分离（tmux 会话仍在运行，重连后可恢复）]\x1b[0m\r\n",
                  );
                  return;
                }
              } catch {
                // 探测失败按真实退出处理
              }
            }
            if (disposed) return;
            finishBlock(p.code);
            term.write(
              `\r\n\x1b[2m[进程已退出${p.code != null ? `，退出码 ${p.code}` : ""}]\x1b[0m\r\n`,
            );
          })();
        });
        // 会话守护：tmux 会话还活着就走重连。客户端用 xterm-wk（无备用屏），
        // 有历史行直接垫底；历史为空且可视屏非空行 ≤1 时才回落写快照——
        // 快照后补 term.rows 个空行把内容全部推进滚屏，attach 的 ED2 只清空
        // 视口，不叠字。alt / 出错 / 可视屏有残留一律不回落（宁可不恢复）
        const guard = settingsRef.current.sessionGuard;
        let reattached = false;
        if (guard) {
          try {
            const info = await ptyGuardInfo(paneId);
            if (disposed) {
              unlistenOut?.();
              unlistenExit?.();
              return;
            }
            if (info.available && info.alive) {
              reattached = true;
              const r = await ptyReattachHistory(paneId);
              if (disposed) {
                unlistenOut?.();
                unlistenExit?.();
                return;
              }
              if (r.history) {
                term.write(r.history);
                hasContent = true;
              } else if (
                r.kind === "empty" &&
                r.screenLines !== null &&
                r.screenLines <= 1
              ) {
                const savedScrollback = await loadScrollback(paneId);
                if (disposed) {
                  unlistenOut?.();
                  unlistenExit?.();
                  return;
                }
                if (savedScrollback) {
                  term.write(savedScrollback);
                  // 补齐数用当前 rows（可视标签已 fit，隐藏标签 80×24 兜底）
                  term.write("\r\n".repeat(term.rows));
                  hasContent = true;
                }
              }
            }
          } catch {
            // 守护探测失败（旧版内核等）按新会话处理
          }
        }
        if (!reattached) {
          // 恢复上次滚屏：必须赶在 spawn 之前写入，新提示符才会落在历史下方。
          // 窗格 id 随标签一同持久化，重启后对得上同一份文件
          const savedScrollback = disposed ? null : await loadScrollback(paneId);
          if (disposed) {
            unlistenOut?.();
            unlistenExit?.();
            return;
          }
          if (savedScrollback) {
            term.write(savedScrollback);
            term.write("\r\n");
            hasContent = true;
          }
        }
        // 隐藏标签挂载时还没 fit 出真实尺寸，用常规默认值兜底建会话，
        // 切到该标签后 ResizeObserver 会再校正
        const spawned = await spawnPty({
          shell: shell ?? null,
          cols: term.cols > 10 ? term.cols : 80,
          rows: term.rows > 3 ? term.rows : 24,
          cwd: cwd ?? null,
          envs,
          paneId,
          guard,
        });
        ptyId = spawned.id;
        // 组件在 spawn 期间被卸载：立刻回收这个 shell，别再碰已 dispose 的终端
        if (disposed) {
          killPty(ptyId).catch(() => {});
          return;
        }
        ptyIdRef.current = ptyId;
        // 认领 spawn 之前到的输出（别的 pane 的仍留在各自缓冲区）
        for (const p of earlyOut) {
          if (p.id !== ptyId) continue;
          term.write(b64ToBytes(p.data));
          bumpIdle();
        }
        earlyOut.length = 0;
        window.setTimeout(() => {
          if (!oscSeenRef.current) refreshCwd();
        }, 400);
      } catch (err) {
        term.write(`\r\n\x1b[31m[PTY 启动失败] ${String(err)}\x1b[0m\r\n`);
      }
    })();

    // 外部（AI 面板 / 历史面板）请求本 pane 执行命令
    const onCmd = (ev: Event) => {
      const d = (ev as CustomEvent).detail as {
        paneId?: string;
        text?: string;
        run?: boolean;
      } | null;
      if (!d || d.paneId !== paneId || !d.text) return;
      runText(d.text, d.run !== false);
    };
    window.addEventListener("warpkit:cmd", onCmd);

    // ⌘F：只有活动窗格响应
    const onFind = (ev: Event) => {
      const d = (ev as CustomEvent).detail as { paneId?: string } | null;
      if (d?.paneId !== paneId || !activeRef.current) return;
      setFindOpen(true);
      // 已经开着时再按 ⌘F：把焦点拉回输入框并全选
      findInputRef.current?.focus();
      findInputRef.current?.select();
    };
    // ⌘G / ⇧⌘G：查找栏开着时跳到下一处/上一处
    const onFindNav = (ev: Event) => {
      const d = (ev as CustomEvent).detail as { paneId?: string; prev?: boolean } | null;
      if (d?.paneId !== paneId || !activeRef.current) return;
      const { open, q } = findStateRef.current;
      if (!open || !q) return;
      const opts = findOptsFor(THEMES[settingsRef.current.theme].theme.background);
      if (d?.prev) searchAddonRef.current?.findPrevious(q, opts);
      else searchAddonRef.current?.findNext(q, opts);
    };
    // 侧栏键盘选中会话后回车：把焦点交还窗格（隐藏标签页里的 pane 不参与抢焦）
    const onFocusPane = (ev: Event) => {
      const d = (ev as CustomEvent).detail as { paneId?: string } | null;
      if (d?.paneId !== paneId || !host.offsetParent) return;
      termRef.current?.focus();
    };
    // ⌘L：清屏（只清视口，不动 scrollback 里的命令块）
    const onClear = (ev: Event) => {
      const d = (ev as CustomEvent).detail as { paneId?: string } | null;
      if (d?.paneId !== paneId) return;
      setHover(null);
      term.clear();
      schedulePersist();
    };
    // 关窗冲刷：App 在 pagehide/beforeunload 广播，已排队的节流任务立即执行，
    // 同步序列化 + 即发即忘 IPC（不 await，WebView 极端情况下 IPC 可能来不及完成）
    const onFlushScrollback = () => {
      flushPersist(true);
    };
    window.addEventListener("warpkit:find", onFind);
    window.addEventListener("warpkit:findnav", onFindNav);
    window.addEventListener("warpkit:focus", onFocusPane);
    window.addEventListener("warpkit:clear", onClear);
    window.addEventListener("warpkit:flush-scrollback", onFlushScrollback);

    return () => {
      disposed = true;
      dropPane(paneId);
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      window.removeEventListener("warpkit:cmd", onCmd);
      window.removeEventListener("warpkit:find", onFind);
      window.removeEventListener("warpkit:findnav", onFindNav);
      window.removeEventListener("warpkit:focus", onFocusPane);
      window.removeEventListener("warpkit:clear", onClear);
      window.removeEventListener("warpkit:flush-scrollback", onFlushScrollback);
      host.removeEventListener("mousedown", onDown);
      host.removeEventListener("mouseup", onUp);
      host.removeEventListener("paste", onPaste, true);
      host.removeEventListener("contextmenu", onCtx);
      pasteRef.current = () => {};
      unlistenDrag?.();
      onData.dispose();
      ro.disconnect();
      if (roRaf) cancelAnimationFrame(roRaf);
      window.clearTimeout(roTimer);
      unlistenOut?.();
      unlistenExit?.();
      if (ptyIdRef.current != null) killPty(ptyIdRef.current).catch(() => {});
      ptyIdRef.current = null;
      // 卸载落盘：dispose 之后缓冲区就没了，赶在此刻序列化最后一版
      if (persistTimer) window.clearTimeout(persistTimer);
      if (hasContent) persistNow();
      persistFlushRef.current = null;
      marks.clear();
      webglRef.current = null;
      attachWebglRef.current = () => {};
      detachWebglRef.current = () => {};
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      offFindResults.dispose();
      offScroll.dispose();
      offWriteParsed.dispose();
      searchAddonRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 设置实时应用到终端
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const host = hostRef.current;
    if (!host) return;
    const transparent = settings.bgOpacity < 0.999;
    const baseTheme = themeWithTextColor(settings.theme, settings.textColor);
    term.options.allowTransparency = transparent;
    term.options.theme = transparent
      ? { ...baseTheme, background: "rgba(0,0,0,0)" }
      : baseTheme;
    term.options.fontSize = settings.fontSize;
    term.options.fontFamily = settings.fontFamily;
    term.options.cursorStyle = settings.cursorStyle;
    term.options.cursorBlink = settings.cursorBlink;
    term.options.lineHeight = settings.lineHeight;
    term.options.scrollback = settings.scrollback;
    // 渲染器切换需要挂载/卸载 addon，改 options 无效
    if (settings.renderer === "dom") detachWebglRef.current();
    else if (activeRef.current) attachWebglRef.current();
    requestAnimationFrame(() => {
      const fit = fitRef.current;
      if (!fit) return;
      // 隐藏标签的容器是 0 尺寸，fit 会算出 2x1 并同步给 PTY/tmux 把会话缩坏
      if (host.clientWidth < 50 || host.clientHeight < 40) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      const id = ptyIdRef.current;
      if (id != null) resizePty(id, term.cols, term.rows).catch(() => {});
    });
  }, [settings]);

  // 先于激活效应同步 autoFocus，激活那一帧读到的是本次渲染的意图
  useEffect(() => {
    autoFocusRef.current = autoFocus;
  }, [autoFocus]);

  useEffect(() => {
    if (!active) return;
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;
    const run = () => {
      try {
        fit.fit();
      } catch {
        return;
      }
      const id = ptyIdRef.current;
      if (id != null) resizePty(id, term.cols, term.rows).catch(() => {});
      if (autoFocusRef.current) term.focus();
    };
    // 分屏/关窗格带 130ms 布局过渡：先接管焦点保证输入不丢，等过渡结束再 fit
    if (document.body.classList.contains("pane-moving")) {
      if (autoFocusRef.current) term.focus();
      const timer = window.setTimeout(run, 180);
      return () => window.clearTimeout(timer);
    }
    const raf = requestAnimationFrame(run);
    return () => cancelAnimationFrame(raf);
  }, [active]);

  const closeFind = () => {
    setFindOpen(false);
    setFindResults({ index: -1, count: 0 });
    searchAddonRef.current?.clearDecorations();
    termRef.current?.focus();
  };

  useEffect(() => {
    if (!findOpen) return;
    findInputRef.current?.focus();
    findInputRef.current?.select();
  }, [findOpen]);

  const findOpts = findOptsFor(THEMES[settings.theme].theme.background);

  const jumpTo = (b: Block) => {
    const term = termRef.current;
    if (!term) return;
    const r = blockRange(blockMarksRef.current, b);
    if (!r) return; // 该行已被 scrollback 淘汰
    term.scrollToLine(Math.max(0, r.start));
    term.focus();
  };

  const shareBlock = (b: Block) => {
    const md = [
      "```sh",
      `$ ${b.cmd}`,
      "```",
      "",
      "```",
      b.output || "(无输出)",
      "```",
      "",
      `退出码: ${b.exitCode ?? "未知"} · 耗时 ${b.durationMs != null ? (b.durationMs / 1000).toFixed(1) + "s" : "?"}`,
      ...(b.truncated ? ["", "> 输出已截断，仅保留最近 500 行"] : []),
    ].join("\n");
    doCopy("share", md);
  };

  // 右键钉住的工具条优先；键盘聚焦命令块同样可唤出
  const kbHover = kbHoverSt;
  const effHover = hover ?? kbHover;
  const toolbarBlock = effHover ? blocks.find((b) => b.id === effHover.id) ?? null : null;
  const shown = filter
    ? blocks.filter((b) => b.cmd.toLowerCase().includes(filter.toLowerCase()))
    : blocks;

  // 命令块面板 240px + 边框 1px + 间距 8px：浮层避开它
  const overlayRight = showBlocks ? 249 : 8;

  return (
    <div className="terminal-view" ref={wrapRef}>
      <div className="terminal-host" ref={hostRef} />
      {dragOver && (
        <div className="term-drop" aria-hidden="true">
          松开以插入路径
        </div>
      )}
      {findOpen && (
        <div className="term-find" style={{ right: overlayRight }}>
          <input
            ref={findInputRef}
            className="term-find-input"
            placeholder="查找…"
            aria-label="终端内查找"
            value={findQuery}
            spellCheck={false}
            onChange={(e) => {
              const v = e.target.value;
              setFindQuery(v);
              if (v) {
                searchAddonRef.current?.findNext(v, { ...findOpts, incremental: true });
              } else {
                searchAddonRef.current?.clearDecorations();
                setFindResults({ index: -1, count: 0 });
              }
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                if (!findQuery) return;
                if (e.shiftKey) searchAddonRef.current?.findPrevious(findQuery, findOpts);
                else searchAddonRef.current?.findNext(findQuery, findOpts);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (findQuery) searchAddonRef.current?.findPrevious(findQuery, findOpts);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (findQuery) searchAddonRef.current?.findNext(findQuery, findOpts);
              } else if (e.key === "Escape") {
                e.preventDefault();
                closeFind();
              }
            }}
          />
          {findQuery && (
            <span className="term-find-count" role="status" aria-live="polite" aria-atomic="true">
              {findResults.count > 0
                ? `${Math.max(findResults.index, 0) + 1}/${findResults.count}`
                : "0"}
            </span>
          )}
          <button
            aria-label="上一个"
            title="上一个（⇧↵）"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => findQuery && searchAddonRef.current?.findPrevious(findQuery, findOpts)}
          >
            ↑
          </button>
          <button
            aria-label="下一个"
            title="下一个（↵）"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => findQuery && searchAddonRef.current?.findNext(findQuery, findOpts)}
          >
            ↓
          </button>
          <button
            aria-label="关闭查找"
            title="关闭（Esc）"
            onMouseDown={(e) => e.preventDefault()}
            onClick={closeFind}
          >
            ×
          </button>
        </div>
      )}
      {!atBottom && (
        <button
          className="term-jump-bottom"
          style={{ right: overlayRight + 8 }}
          aria-label="跳到最新输出"
          title="跳到最新输出"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            termRef.current?.scrollToBottom();
            termRef.current?.focus();
          }}
        >
          ↓
        </button>
      )}
      {toolbarBlock && effHover && (
        <div
          ref={toolbarRef}
          className="block-toolbar"
          style={{ top: effHover.top, right: overlayRight }}
          onMouseDown={(e) => e.preventDefault()}
          onContextMenu={(e) => e.preventDefault()}
          onBlur={(e) => {
            const to = e.relatedTarget as Node | null;
            if (to && e.currentTarget.contains(to)) return;
            setKbHoverSt(null);
          }}
        >
          <button
            aria-label="复制命令"
            title="复制命令"
            onClick={() => doCopy("cmd", toolbarBlock.cmd)}
          >
            {copiedKey === "cmd" ? "已复制" : "命令"}
          </button>
          <button
            aria-label="复制输出"
            title={toolbarBlock.truncated ? "复制输出（已截断，仅保留最近 500 行）" : "复制输出"}
            onClick={() => doCopy("out", withTruncNote(toolbarBlock))}
          >
            {copiedKey === "out" ? "已复制" : "输出"}
          </button>
          <button aria-label="重新运行" title="重新运行" onClick={() => runText(toolbarBlock.cmd, true)}>
            重跑
          </button>
          <button
            aria-label={starred.has(toolbarBlock.cmd) ? "取消收藏" : "收藏"}
            aria-pressed={starred.has(toolbarBlock.cmd)}
            title={starred.has(toolbarBlock.cmd) ? "取消收藏" : "收藏"}
            onClick={() => toggleStar(toolbarBlock.cmd)}
          >
            {starred.has(toolbarBlock.cmd) ? "★" : "☆"}
          </button>
          <button aria-label="复制为 Markdown" title="复制为 Markdown" onClick={() => shareBlock(toolbarBlock)}>
            {copiedKey === "share" ? "已复制" : "分享"}
          </button>
        </div>
      )}
      {ctxMenu && (
        <div
          ref={ctxRef}
          className="term-ctx"
          role="menu"
          aria-label="终端菜单"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
        >
          <button role="menuitem" disabled={!ctxMenu.hasSel} onClick={ctxCopy}>
            复制<span className="term-ctx-key">{IS_MAC ? "⌘C" : "Ctrl+C"}</span>
          </button>
          <button role="menuitem" onClick={() => void ctxPaste()}>
            粘贴<span className="term-ctx-key">{IS_MAC ? "⌘V" : "Ctrl+V"}</span>
          </button>
          <button role="menuitem" onClick={ctxClear}>
            清屏
          </button>
          {onSplit && (
            <>
              <div className="term-ctx-sep" role="separator" />
              <button role="menuitem" onClick={() => ctxSplit("row")}>
                左右分屏<span className="term-ctx-key">{kb("splitRight")}</span>
              </button>
              <button role="menuitem" onClick={() => ctxSplit("col")}>
                上下分屏<span className="term-ctx-key">{kb("splitDown")}</span>
              </button>
            </>
          )}
          {onClosePane && (
            <button role="menuitem" onClick={ctxClosePane}>
              关闭窗格<span className="term-ctx-key">{kb("closePane")}</span>
            </button>
          )}
          {ctxErr && (
            <div className="term-ctx-err" role="alert">
              {ctxErr}
            </div>
          )}
        </div>
      )}
      {pasteText != null && (
        <PasteConfirm
          text={pasteText}
          onConfirm={() => {
            termRef.current?.paste(pasteText);
            termRef.current?.focus();
            setPasteText(null);
          }}
          onCancel={() => {
            setPasteText(null);
            termRef.current?.focus();
          }}
        />
      )}
      <aside
        className="blocks-panel"
        style={{ display: showBlocks ? "flex" : "none" }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>(".block-open"),
          );
          if (!items.length) return;
          e.preventDefault();
          // 过滤框不在列表里，cur=-1 时上下都落到首项，正好接住「从搜索框按 ↓ 进列表」
          const cur = items.indexOf(document.activeElement as HTMLElement);
          const next =
            e.key === "ArrowDown"
              ? Math.min(cur + 1, items.length - 1)
              : Math.max(cur - 1, 0);
          items[next]?.focus();
        }}
      >
        <div className="blocks-head">
          <span>命令块</span>
          <span className="blocks-head-right">
            <span className="blocks-count">{blocks.length}</span>
            <button
              className="blocks-hide"
              aria-label="隐藏命令块面板"
              title="隐藏命令块面板"
              onClick={onHideBlocks}
            >
              »
            </button>
          </span>
        </div>
        <div className="blocks-filter">
          <input
            placeholder="过滤命令…"
            aria-label="过滤命令块"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            spellCheck={false}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape" && filter) {
                e.preventDefault();
                setFilter("");
              } else if (e.key === "Enter" && shown[0]) {
                e.preventDefault();
                jumpTo(shown[0]);
              }
            }}
          />
        </div>
        <div className="blocks-list">
          {shown.length === 0 && (
            <div className="blocks-empty">
              {filter ? "无匹配命令" : "暂无命令"}
              <div className="blocks-empty-sub">
                {filter ? "换个关键词试试" : "运行命令后自动出现在这里"}
              </div>
            </div>
          )}
          {shown.map((b) => (
            <div
              key={b.id}
              className="block-item"
              onFocus={(e) => {
                // 只在键盘聚焦（:focus-visible）时联动工具条，鼠标点收藏不弹
                if (!(e.target as HTMLElement).matches(":focus-visible")) return;
                const w = wrapRef.current;
                if (!w) return;
                const r = e.currentTarget.getBoundingClientRect();
                // +8：对齐列表行的纵向中心（工具条已改 translateY(-50%)）
                setKbHoverSt({ id: b.id, top: Math.max(30, r.top - w.getBoundingClientRect().top + 8) });
              }}
              onBlur={(e) => {
                const to = e.relatedTarget as Node | null;
                if (to && (e.currentTarget.contains(to) || toolbarRef.current?.contains(to))) return;
                setKbHoverSt((h) => (h && h.id === b.id ? null : h));
              }}
            >
              <button className="block-open" onClick={() => jumpTo(b)}>
                <span
                  className={
                    "block-dot " +
                    (!b.done
                      ? "running"
                      : b.exitCode === 0
                        ? "ok"
                        : b.exitCode == null
                          ? "unknown"
                          : "fail")
                  }
                  title={
                    !b.done
                      ? "运行中"
                      : b.exitCode == null
                        ? "已结束（退出码未知）"
                        : `exit ${b.exitCode}`
                  }
                />
                <span className="block-cmd" title={b.cmd}>
                  {firstLine(b.cmd)}
                </span>
                {b.durationMs != null && (
                  <span className="block-dur">{(b.durationMs / 1000).toFixed(1)}s</span>
                )}
                {b.done && b.truncated && (
                  <span
                    className="block-trunc"
                    title="输出过长，块里只保留最近 500 行；复制与分享会注明截断"
                  >
                    截断
                  </span>
                )}
              </button>
              <button
                className="block-star"
                aria-label={starred.has(b.cmd) ? "取消收藏" : "收藏"}
                title={starred.has(b.cmd) ? "取消收藏" : "收藏"}
                aria-pressed={starred.has(b.cmd)}
                onClick={() => toggleStar(b.cmd)}
              >
                {starred.has(b.cmd) ? "★" : "☆"}
              </button>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
