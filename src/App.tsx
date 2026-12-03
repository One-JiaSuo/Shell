import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import TerminalView from "./components/TerminalView";
import SettingsPanel from "./components/SettingsPanel";
import HistoryPalette from "./components/HistoryPalette";
import AIPanel from "./components/AIPanel";
import DrivePanel from "./components/DrivePanel";
import HelpPanel from "./components/HelpPanel";
import FeedbackHost from "./components/FeedbackHost";
import ConfirmDialog from "./components/ConfirmDialog";
import { confirmAction, isConfirmOpen } from "./lib/confirm";
import { pushFeedback } from "./lib/feedback";
import { deferDestroy } from "./lib/defer";
import { CHROME_BG, THEMES, useSettings } from "./lib/settings";
import { dropScrollback } from "./lib/scrollback";
import {
  getPaneRun,
  isPaneBusy,
  isPaneRunning,
  subscribeActivity,
} from "./lib/activity";
import { ptyDropSession, ptyPruneSessions } from "./lib/pty";
import { hasMod, isRecordingMode, matchAction } from "./lib/keybindings";
import {
  collectPanes,
  findPane,
  insertSplit,
  mapPanes,
  nodeAtPath,
  removePane,
  sanitizeSizes,
  setSizesAt,
  type LayoutNode,
  type PaneNode,
  type SplitNode,
} from "./lib/layout";
import "./App.css";

// 关闭后 5s 撤销窗口内待回收的窗格。放模块级：App 重挂载时启动 prune
// 要跳过它们，否则撤销窗口里的会话会被当成孤儿清掉
const pendingReapPanes = new Set<string>();

// 背景透明：把当前主题的帧色换算成 rgba，alpha 只保留一层，逐层嵌套会叠成近似不透明

function withAlpha(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

type Tab = {
  id: string;
  shell: string | null;
  name: string | null;
  layout: LayoutNode;
  activePane: string;
};

type Panel = null | "settings" | "history" | "ai" | "drive" | "help";

const IS_WIN = navigator.userAgent.includes("Windows");
const MOD = IS_WIN ? "Ctrl" : "⌘";
// fish 走 PATH 查找（Intel/Apple Silicon 安装位置不同）；Windows 下只列 powershell
const SHELLS: { label: string; value: string | null }[] = IS_WIN
  ? [
      { label: "默认", value: null },
      { label: "PowerShell", value: "powershell.exe" },
      { label: "pwsh", value: "pwsh.exe" },
    ]
  : [
      { label: "默认", value: null },
      { label: "zsh", value: "/bin/zsh" },
      { label: "bash", value: "/bin/bash" },
      { label: "fish", value: "fish" },
    ];

function shellLabel(shell: string | null): string {
  return SHELLS.find((s) => s.value === shell)?.label ?? "默认";
}

function abbrev(p: string, home: string | null): string {
  if (!home) return p;
  const h = home.replace(/\/+$/, "");
  if (p === h) return "~";
  if (p.startsWith(h + "/")) return "~" + p.slice(h.length);
  return p;
}

function baseName(p: string): string {
  const s = p.replace(/\/+$/, "");
  const i = s.lastIndexOf("/");
  const b = i >= 0 ? s.slice(i + 1) : s;
  return b || "/";
}

// HMR 重载会重置模块级计数器，改用随机 id 避免与旧 tab 冲突
function newId(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function newPane(cwd: string | null = null): PaneNode {
  return { kind: "pane", id: newId(), cwd };
}

function newTab(shell: string | null): Tab {
  const p = newPane();
  return { id: newId(), shell, name: null, layout: p, activePane: p.id };
}

type DropHint = { id: string; after: boolean };

// 侧栏标签指针拖拽：HTML5 DnD 会被 Tauri WKWebView 的原生拖放通道吞掉
//（终端拖文件插路径依赖该通道，不能关），所以全部由指针事件自绘。
// 含 4px 阈值、跟手拖影、列表边缘自动滚动、Esc 取消；
// ghost 水平夹紧在侧栏内，落位/让位走 FLIP，松手后 ghost 飞向最终槽位。

const DRAG_EASE = "cubic-bezier(.2,.7,.3,1)";
const FLIP_MS = 170;

function prefersReduced(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// 跨拖动的 ghost 飞行句柄：新一轮拖动入口先清掉上一轮，
// 150ms 内二次拖动不得交叉串扰
type GhostFlight = {
  el: HTMLElement;
  anim: Animation | null;
  raf: number;
  timer: number;
  settle: () => void;
};
let ghostFlight: GhostFlight | null = null;

function stopGhostFlight(settle: boolean): void {
  const f = ghostFlight;
  if (!f) return;
  ghostFlight = null;
  if (f.raf) cancelAnimationFrame(f.raf);
  if (f.timer) clearTimeout(f.timer);
  f.anim?.cancel();
  f.el.remove();
  if (settle) f.settle();
}

function startTabDrag(opts: {
  row: HTMLElement;
  tabId: string;
  startX: number;
  startY: number;
  visible: Tab[];
  listEl: HTMLElement | null;
  justDragged: { current: boolean };
  setDragTab: (id: string | null) => void;
  setDropHint: (h: DropHint | null) => void;
  snapshotFlip: (skipDragging?: boolean) => void;
  cancelFlip: () => void;
  reorder: (srcId: string, targetId: string, after: boolean) => void;
}): void {
  const {
    row, tabId, startX, startY, visible, listEl, justDragged,
    setDragTab, setDropHint, snapshotFlip, cancelFlip, reorder,
  } = opts;
  // 上一轮遗留一律先清：飞行中的 ghost、FLIP、残留暗影
  stopGhostFlight(true);
  cancelFlip();
  const origin = row.getBoundingClientRect();
  let moved = false;
  let done = false;
  let hint: DropHint | null = null;
  let ghost: HTMLElement | null = null;
  let listRect: DOMRect | null = null;
  let scrollRaf = 0;
  let moveRaf = 0;
  let px = startX;
  let py = startY;
  let latestX = startX;
  let latestY = startY;

  const sameHint = (a: DropHint | null, b: DropHint | null) =>
    a === b || (!!a && !!b && a.id === b.id && a.after === b.after);

  // 行的 DOM 顺序即 visible 的渲染顺序，下标对齐取目标标签；ghost 需 pointer-events: none
  const computeHint = (x: number, y: number): DropHint | null => {
    const el = document.elementFromPoint(x, y);
    const rowEl = el instanceof Element ? el.closest<HTMLElement>(".session") : null;
    if (rowEl) {
      const rows = [...document.querySelectorAll<HTMLElement>(".session")];
      const target = visible[rows.indexOf(rowEl)];
      if (!target || target.id === tabId) return hint;
      const r = rowEl.getBoundingClientRect();
      return { id: target.id, after: y > r.top + r.height / 2 };
    }
    // 指针落进让位空槽/行间隙时不命中行，保留当前落点防空槽闪烁；
    // 拖出侧栏列表才清空
    return listEl && el && listEl.contains(el as Node) ? hint : null;
  };

  // 落点真变化才取 FLIP 快照并提交状态，相同就完全不动
  const applyHint = (next: DropHint | null) => {
    if (sameHint(hint, next)) return;
    hint = next;
    snapshotFlip();
    setDropHint(next);
  };

  const edgeScroll = () => {
    scrollRaf = 0;
    if (!listEl || done) return;
    const lr = listEl.getBoundingClientRect();
    const EDGE = 28;
    let dy = 0;
    if (py < lr.top + EDGE) dy = -Math.ceil((lr.top + EDGE - py) / 3);
    else if (py > lr.bottom - EDGE) dy = Math.ceil((py - (lr.bottom - EDGE)) / 3);
    if (dy === 0) return;
    const before = listEl.scrollTop;
    listEl.scrollTop += Math.max(-14, Math.min(14, dy));
    if (listEl.scrollTop === before) return;
    // 指针静止时行位置随滚动变化，重算落点
    applyHint(computeHint(px, py));
    scrollRaf = requestAnimationFrame(edgeScroll);
  };

  const begin = () => {
    moved = true;
    setDragTab(tabId);
    document.body.classList.add("tab-dragging");
    // 落点空槽高度 = 行高 + 列表 gap，目标行靠 margin 让位
    const slotH = Math.round(origin.height) + 2;
    listEl?.style.setProperty("--drag-slot-h", `${slotH}px`);
    listRect = listEl ? listEl.getBoundingClientRect() : null;
    ghost = row.cloneNode(true) as HTMLElement;
    ghost.classList.remove("active", "dragging", "drop-before", "drop-after");
    ghost.classList.add("drag-ghost");
    ghost.style.width = `${origin.width}px`;
    ghost.style.left = `${origin.left}px`;
    ghost.style.top = `${origin.top}px`;
    document.body.appendChild(ghost);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
  };

  // ghost 水平夹紧在侧栏内（不回弹不隐藏），竖直留在视口内
  const moveGhost = () => {
    if (!ghost) return;
    let gx = origin.left + (px - startX);
    const gy0 = origin.top + (py - startY);
    if (listRect) {
      const gw = origin.width * 1.02;
      gx = Math.max(listRect.left + 4, Math.min(gx, listRect.right - gw - 4));
    }
    const gy = Math.max(4, Math.min(gy0, window.innerHeight - origin.height - 4));
    ghost.style.transform = `translate(${gx - origin.left}px, ${gy - origin.top}px) scale(1.02)`;
  };

  const cleanup = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onBlur);
    if (scrollRaf) cancelAnimationFrame(scrollRaf);
    if (moveRaf) cancelAnimationFrame(moveRaf);
    scrollRaf = 0;
    moveRaf = 0;
  };

  const finish = (commit: boolean) => {
    if (done) return;
    done = true;
    cleanup();
    // 上一轮（150ms 内可能仍有）的飞行与 FLIP 一并清理
    stopGhostFlight(true);
    cancelFlip();
    const drop = commit ? hint : null;
    const hadHint = hint != null;
    hint = null;
    // 松手提交前必须补快照，且要早于收槽：此刻空槽仍在，采到的是让位后布局，
    // 只受空槽影响的行动画才不会在收槽瞬间瞬跳
    if (hadHint) snapshotFlip(true);
    listEl?.style.removeProperty("--drag-slot-h");
    if (!moved) return;
    justDragged.current = true;
    document.body.classList.remove("tab-dragging");
    if (hadHint) setDropHint(null);
    if (drop) reorder(tabId, drop.id, drop.after);
    const g = ghost;
    ghost = null;
    if (!g || prefersReduced()) {
      g?.remove();
      setDragTab(null);
      return;
    }
    const flight: GhostFlight = {
      el: g,
      anim: null,
      raf: 0,
      timer: 0,
      settle: () => {
        if (!document.body.classList.contains("tab-dragging")) setDragTab(null);
      },
    };
    ghostFlight = flight;
    if (drop) {
      // 等 React 提交重排后再量目标行最终位置，避免几何推算漂移；
      // 拖拽行被 FLIP 跳过（skipDragging），量到的是稳定终位
      flight.raf = requestAnimationFrame(() => {
        if (ghostFlight !== flight) return;
        flight.raf = 0;
        const target = listEl?.querySelector<HTMLElement>(
          `.session[data-tab-id="${tabId}"]`,
        );
        if (!target) {
          stopGhostFlight(true);
          return;
        }
        const to = target.getBoundingClientRect();
        const dx = to.left - origin.left;
        const dy = to.top - origin.top;
        const anim = g.animate(
          [
            { transform: g.style.transform || "translate(0px, 0px) scale(1.02)", opacity: 0.95, offset: 0 },
            { transform: `translate(${dx}px, ${dy}px) scale(1)`, opacity: 0.95, offset: 0.7 },
            { transform: `translate(${dx}px, ${dy}px) scale(1)`, opacity: 0, offset: 1 },
          ],
          { duration: 150, easing: DRAG_EASE, fill: "forwards" },
        );
        flight.anim = anim;
        anim.onfinish = () => stopGhostFlight(true);
        flight.timer = window.setTimeout(() => stopGhostFlight(true), 150 + 120);
      });
    } else {
      // 取消或落点在列表外：原地淡出
      const anim = g.animate([{ opacity: 0.95 }, { opacity: 0 }], {
        duration: 120,
        easing: "ease-out",
        fill: "forwards",
      });
      flight.anim = anim;
      anim.onfinish = () => stopGhostFlight(true);
      flight.timer = window.setTimeout(() => stopGhostFlight(true), 120 + 120);
    }
  };

  // pointermove 合帧：一帧最多一次落点计算与 ghost 定位；
  // edgeScroll 的连续 rAF 自循环保持原样，指针停边缘仍持续滚动
  const applyMove = () => {
    moveRaf = 0;
    if (done) return;
    px = latestX;
    py = latestY;
    if (!moved) {
      if (Math.hypot(px - startX, py - startY) < 4) return;
      begin();
    }
    moveGhost();
    applyHint(computeHint(px, py));
    if (!scrollRaf) scrollRaf = requestAnimationFrame(edgeScroll);
  };
  const onMove = (ev: PointerEvent) => {
    latestX = ev.clientX;
    latestY = ev.clientY;
    if (!moveRaf) moveRaf = requestAnimationFrame(applyMove);
  };
  const onUp = (ev: PointerEvent) => {
    latestX = ev.clientX;
    latestY = ev.clientY;
    if (moveRaf) {
      cancelAnimationFrame(moveRaf);
      moveRaf = 0;
    }
    if (!done && moved) {
      // 补最后一次指针位置，快速甩动时落点不滞后
      px = latestX;
      py = latestY;
      moveGhost();
      applyHint(computeHint(px, py));
    }
    finish(true);
  };
  const onCancel = () => finish(false);
  const onBlur = () => finish(false);
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    finish(false);
  };

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
}

const TABS_KEY = "warpkit.tabs.v3";
const TABS_KEY_V2 = "warpkit.tabs.v2";

type SavedNode =
  | { kind: "pane"; cwd: string | null; id?: string }
  | { kind: "split"; dir: "row" | "col"; sizes?: number[]; children: SavedNode[] };
type SavedTab = {
  name: string | null;
  shell: string | null;
  activePane: number;
  layout: SavedNode;
};

// 窗格 id 跨重启复用，滚屏文件才能按 id 对上；非法/重复则回落新 id
const PANE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function restoreNode(raw: unknown, seen: Set<string>): LayoutNode | null {
  if (!raw || typeof raw !== "object") return null;
  const n = raw as Record<string, unknown>;
  if (n.kind === "split" && Array.isArray(n.children)) {
    const kids: LayoutNode[] = [];
    for (const c of n.children) {
      const kid = restoreNode(c, seen);
      if (kid) kids.push(kid);
    }
    if (kids.length === 0) return null;
    if (kids.length === 1) return kids[0];
    return {
      kind: "split",
      dir: n.dir === "col" ? "col" : "row",
      sizes: sanitizeSizes(n.sizes, kids.length),
      children: kids,
    };
  }
  const cwd = typeof n.cwd === "string" && n.cwd ? n.cwd : null;
  if (typeof n.id === "string" && PANE_ID_RE.test(n.id) && !seen.has(n.id)) {
    seen.add(n.id);
    return { kind: "pane", id: n.id, cwd };
  }
  const p = newPane(cwd);
  seen.add(p.id);
  return p;
}

function restoreTabsV3(raw: string): Tab[] | null {
  const saved = JSON.parse(raw) as SavedTab[];
  if (!Array.isArray(saved) || saved.length === 0) return null;
  const out: Tab[] = [];
  const seen = new Set<string>();
  for (const s of saved) {
    const layout = restoreNode(s?.layout, seen);
    if (!layout) continue;
    const panes = collectPanes(layout);
    const idx = Math.min(Math.max(0, s.activePane ?? 0), panes.length - 1);
    out.push({
      id: newId(),
      shell: typeof s.shell === "string" ? s.shell : null,
      name: typeof s.name === "string" ? s.name : null,
      layout,
      activePane: panes[idx].id,
    });
  }
  return out.length ? out : null;
}

// v2 是单排格式（panes + split + sizes），升级时折成一个分组
function restoreTabsV2(raw: string): Tab[] | null {
  const saved = JSON.parse(raw) as Record<string, unknown>[];
  if (!Array.isArray(saved) || saved.length === 0) return null;
  const out: Tab[] = [];
  for (const s of saved) {
    const rawPanes = Array.isArray(s?.panes) ? s.panes : [];
    const panes = (rawPanes.length ? rawPanes : [{ cwd: null }]).map((p) =>
      newPane(
        typeof (p as Record<string, unknown>)?.cwd === "string" &&
          (p as Record<string, unknown>).cwd
          ? ((p as Record<string, unknown>).cwd as string)
          : null,
      ),
    );
    const layout: LayoutNode =
      panes.length === 1
        ? panes[0]
        : {
            kind: "split",
            dir: s.split === "col" ? "col" : "row",
            sizes: sanitizeSizes(s.sizes, panes.length),
            children: panes,
          };
    const idx = Math.min(Math.max(0, (s.active as number) ?? 0), panes.length - 1);
    out.push({
      id: newId(),
      shell: typeof s.shell === "string" ? s.shell : null,
      name: typeof s.name === "string" ? s.name : null,
      layout,
      activePane: panes[idx].id,
    });
  }
  return out.length ? out : null;
}

function restoreTabs(): Tab[] | null {
  try {
    const v3 = localStorage.getItem(TABS_KEY);
    if (v3) {
      const restored = restoreTabsV3(v3);
      if (restored) return restored;
    }
    const v2 = localStorage.getItem(TABS_KEY_V2);
    if (v2) {
      const migrated = restoreTabsV2(v2);
      if (migrated) {
        saveTabs(migrated);
        return migrated;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function saveNode(node: LayoutNode): SavedNode {
  if (node.kind === "pane") return { kind: "pane", cwd: node.cwd, id: node.id };
  return { kind: "split", dir: node.dir, sizes: node.sizes, children: node.children.map(saveNode) };
}

function saveTabs(tabs: Tab[]) {
  try {
    const out: SavedTab[] = tabs.map((t) => ({
      name: t.name,
      shell: t.shell,
      activePane: Math.max(
        0,
        collectPanes(t.layout).findIndex((p) => p.id === t.activePane),
      ),
      layout: saveNode(t.layout),
    }));
    localStorage.setItem(TABS_KEY, JSON.stringify(out));
  } catch {
    // 忽略
  }
}

function paneCountOf(t: Tab): number {
  return collectPanes(t.layout).length;
}

function paneCwd(t: Tab): string | null {
  const pid = t.activePane || collectPanes(t.layout)[0]?.id;
  return (pid && findPane(t.layout, pid)?.cwd) || null;
}

function tabTitle(t: Tab, home: string | null): string {
  if (t.name) return t.name;
  const cwd = paneCwd(t);
  if (!cwd) return shellLabel(t.shell);
  if (home && cwd === home.replace(/\/+$/, "")) return "~";
  return baseName(cwd);
}

function subLabel(t: Tab, home: string | null): string {
  const cwd = paneCwd(t);
  if (!cwd) return "—";
  const sub = abbrev(cwd, home);
  return sub !== tabTitle(t, home) ? sub : shellLabel(t.shell);
}

// 运行时长：一分钟内只给秒数，之后 m:ss
function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

function FolderIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
      <path
        d="M2 5.2c0-.8.6-1.4 1.4-1.4h2.4l1.3 1.4h5.5c.8 0 1.4.6 1.4 1.4v5.2c0 .8-.6 1.4-1.4 1.4H3.4c-.8 0-1.4-.6-1.4-1.4z"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function TermIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
      <path d="M3.5 5.5l3 2.5-3 2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8.5 11h4" strokeLinecap="round" />
    </svg>
  );
}

function BlocksIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
      <circle cx="3.6" cy="4.6" r="1" fill="currentColor" stroke="none" />
      <path d="M6.5 4.6h6" strokeLinecap="round" />
      <circle cx="3.6" cy="8" r="1" fill="currentColor" stroke="none" />
      <path d="M6.5 8h6" strokeLinecap="round" />
      <circle cx="3.6" cy="11.4" r="1" fill="currentColor" stroke="none" />
      <path d="M6.5 11.4h6" strokeLinecap="round" />
    </svg>
  );
}

type PaneCtx = {
  tabId: string;
  tabActive: boolean;
  activePane: string;
  paneCount: number;
  shell: string | null;
  showBlocks: boolean;
  envs: Record<string, string>;
  navSuppress: boolean;
  onFocusPane: (paneId: string) => void;
  onCwd: (paneId: string, cwd: string) => void;
  onSplit: (dir: "row" | "col") => void;
  onClosePane: (paneId: string) => void;
  onSplitterDown: (
    e: React.PointerEvent<HTMLDivElement>,
    path: number[],
    index: number,
  ) => void;
  onSplitterKey: (e: React.KeyboardEvent<HTMLDivElement>, path: number[], index: number) => void;
  onResetSizes: (path: number[]) => void;
  onHideBlocks: () => void;
};

function CloseGlyph() {
  return (
    <svg
      viewBox="0 0 12 12"
      width="10"
      height="10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    >
      <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
    </svg>
  );
}

function PaneView({ pane, ctx }: { pane: PaneNode; ctx: PaneCtx }) {
  const active = ctx.tabActive && pane.id === ctx.activePane;
  return (
    <div
      className={"pane" + (active ? " active" : "")}
      onMouseDown={() => ctx.onFocusPane(pane.id)}
    >
      <TerminalView
        active={active}
        autoFocus={!ctx.navSuppress}
        tabId={ctx.tabId}
        paneId={pane.id}
        shell={ctx.shell}
        cwd={pane.cwd}
        envs={ctx.envs}
        showBlocks={ctx.showBlocks}
        onHideBlocks={ctx.onHideBlocks}
        onCwd={(c) => ctx.onCwd(pane.id, c)}
        onSplit={ctx.onSplit}
        onClosePane={ctx.paneCount > 1 ? () => ctx.onClosePane(pane.id) : undefined}
      />
      {ctx.paneCount > 1 && (
        <button
          className="pane-close"
          title="关闭窗格（⌘⇧W）"
          aria-label="关闭窗格"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            ctx.onClosePane(pane.id);
          }}
        >
          <CloseGlyph />
        </button>
      )}
    </div>
  );
}

function SplitterHandle({
  split,
  path,
  index,
  ctx,
}: {
  split: SplitNode;
  path: number[];
  index: number;
  ctx: PaneCtx;
}) {
  const wa = split.sizes[index] ?? 1;
  const wb = split.sizes[index + 1] ?? 1;
  const pct = Math.round((wa / (wa + wb)) * 100);
  return (
    <div
      className={"pane-splitter " + split.dir}
      role="separator"
      aria-orientation={split.dir === "row" ? "vertical" : "horizontal"}
      aria-label="调整窗格大小"
      aria-valuemin={10}
      aria-valuemax={90}
      aria-valuenow={pct}
      aria-valuetext={`${pct}%`}
      tabIndex={0}
      onPointerDown={(e) => ctx.onSplitterDown(e, path, index)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          ctx.onResetSizes(path);
        } else {
          ctx.onSplitterKey(e, path, index);
        }
      }}
      onDoubleClick={() => ctx.onResetSizes(path)}
    />
  );
}

function NodeView({ node, path, ctx }: { node: LayoutNode; path: number[]; ctx: PaneCtx }) {
  if (node.kind === "pane") return <PaneView pane={node} ctx={ctx} />;
  return (
    <div className={"layout-split " + node.dir}>
      {node.children.map((c, i) => (
        <Fragment key={c.kind === "pane" ? c.id : `${path.join(".")}:${i}`}>
          {i > 0 && <SplitterHandle split={node} path={path} index={i - 1} ctx={ctx} />}
          <div
            className="pane-slot"
            style={{ flexGrow: node.sizes[i] ?? 1, flexBasis: 0 }}
          >
            <NodeView node={c} path={[...path, i]} ctx={ctx} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function TabBody({ tab, active, ctx }: { tab: Tab; active: boolean; ctx: PaneCtx }) {
  const root = tab.layout;
  const style = { display: active ? "flex" : "none" } as const;
  if (root.kind === "pane") {
    return (
      <div
        className={"tab-body" + (ctx.paneCount > 1 ? " multi" : "")}
        data-tab-body={tab.id}
        style={style}
      >
        <div className="pane-slot" style={{ flexGrow: 1, flexBasis: 0 }}>
          <NodeView node={root} path={[]} ctx={ctx} />
        </div>
      </div>
    );
  }
  return (
    <div
      className={"tab-body " + root.dir + (ctx.paneCount > 1 ? " multi" : "")}
      data-tab-body={tab.id}
      style={style}
    >
      {root.children.map((c, i) => (
        <Fragment key={c.kind === "pane" ? c.id : `root:${i}`}>
          {i > 0 && <SplitterHandle split={root} path={[]} index={i - 1} ctx={ctx} />}
          <div className="pane-slot" style={{ flexGrow: root.sizes[i] ?? 1, flexBasis: 0 }}>
            <NodeView node={c} path={[i]} ctx={ctx} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

export default function App() {
  const settings = useSettings();
  // 主题驱动整窗外壳明暗；透明度即时生效，窗口自身的 transparent 只在启动时由 tauri.conf.json 决定
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings.theme;
    // 原生标题栏与控件跟随主题明暗，日光下不再顶一条黑边
    try {
      getCurrentWindow()
        .setTheme(settings.theme === "daylight" ? "light" : "dark")
        .catch(() => {});
    } catch {
      // 浏览器预览环境没有 Tauri 运行时
    }
    const a = settings.bgOpacity;
    const on = a < 0.999;
    root.classList.toggle("translucent", on);
    if (!on) {
      for (const v of ["--bg", "--bg-2", "--bg-3", "--term-bg"]) {
        root.style.removeProperty(v);
      }
      return;
    }
    const c = CHROME_BG[settings.theme];
    root.style.setProperty("--bg", withAlpha(c.bg, a));
    root.style.setProperty("--bg-2", withAlpha(c.bg2, a));
    root.style.setProperty("--bg-3", withAlpha(c.bg3, a));
    root.style.setProperty(
      "--term-bg",
      withAlpha(THEMES[settings.theme].theme.background, a),
    );
  }, [settings.bgOpacity, settings.theme]);
  const [tabs, setTabs] = useState<Tab[]>(() => restoreTabs() ?? [newTab(null)]);
  const [activeId, setActiveId] = useState<string>(() => tabs[0].id);
  const [showBlocks, setShowBlocks] = useState(() => {
    try {
      return localStorage.getItem("warpkit.blocks.v1") !== "0";
    } catch {
      return true;
    }
  });
  const [query, setQuery] = useState("");
  const [home, setHome] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const sideListRef = useRef<HTMLDivElement>(null);
  // 侧栏键盘导航切会话时，短暂抑制终端自动聚焦，别把焦点抢回去
  const [navSuppress, setNavSuppress] = useState(false);

  useEffect(() => {
    invoke<string | null>("home_dir")
      .then((h) => {
        if (h) setHome(h);
      })
      .catch(() => {});
  }, []);

  // 命令块面板开合是个人偏好，跨会话记住
  useEffect(() => {
    try {
      localStorage.setItem("warpkit.blocks.v1", showBlocks ? "1" : "0");
    } catch {
      // 存储满等异常忽略
    }
  }, [showBlocks]);

  // 会话恢复：变更后防抖落盘（cwd 高频变化时不拖慢 UI）
  const hasRestored = useRef(false);
  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);
  useEffect(() => {
    if (!hasRestored.current) {
      hasRestored.current = true;
      return;
    }
    const t = window.setTimeout(() => saveTabs(tabs), 800);
    return () => window.clearTimeout(t);
  }, [tabs]);

  // 关窗不走组件卸载清理，防抖队列里的最后一次变更要同步落盘；
  // 同时广播给各 TerminalView，让它们把最后 ≤1.5s 的滚屏立即序列化落盘
  useEffect(() => {
    const flush = () => {
      saveTabs(tabsRef.current);
      window.dispatchEvent(new CustomEvent("warpkit:flush-scrollback"));
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
    };
  }, []);

  // 启动时清一次孤儿 tmux 会话：只保留当前布局里的窗格（并在撤销窗口内保留待回收的）
  useEffect(() => {
    const ids = tabsRef.current.flatMap((t) => collectPanes(t.layout).map((p) => p.id));
    void ptyPruneSessions([...ids, ...pendingReapPanes]);
  }, []);

  const addTab = useCallback((shell: string | null) => {
    const t = newTab(shell);
    setTabs((prev) => [...prev, t]);
    setActiveId(t.id);
  }, []);

  // 有进程在跑才拦：命令运行中（OSC133）或全屏程序（alt screen）任一为真
  const guardClose = useCallback((panes: PaneNode[]): Promise<boolean> => {
    const busy = panes.filter((p) => isPaneBusy(p.id));
    if (busy.length === 0) return Promise.resolve(true);
    const started = Math.min(
      ...busy.map((p) => getPaneRun(p.id)?.startedAt ?? Date.now()),
    );
    return confirmAction({
      title: "终端仍在运行",
      lines: [
        busy.length === 1 ? "1 个窗格上有进程在运行" : `${busy.length} 个窗格上有进程在运行`,
        `已运行 ${fmtElapsed(Date.now() - started)}`,
      ],
      detail: busy
        .map((p) => {
          const run = getPaneRun(p.id);
          return run ? `$ ${run.cmd}` : "（全屏程序，如 vim / ssh / top）";
        })
        .join("\n"),
      dangerLabel: "仍然关闭",
    });
  }, []);

  // UI 立即移除，回收延迟 5s，窗口内可撤销回到原位置。
  // 守护模式下 tmux 会话还在（视图卸载只做 detach），撤销能连进程一起救回
  const armUndoClose = useCallback(
    (label: string, panes: PaneNode[], restore: () => void) => {
      for (const p of panes) pendingReapPanes.add(p.id);
      const deferred = deferDestroy(() => {
        for (const p of panes) {
          pendingReapPanes.delete(p.id);
          void dropScrollback(p.id);
          void ptyDropSession(p.id);
        }
      }, 5000);
      pushFeedback({
        msg: `已关闭${label}`,
        ms: 5000,
        dedupe: false,
        action: {
          label: "撤销",
          onRun: () => {
            if (!deferred.undo()) {
              pushFeedback({ msg: "已超过撤销窗口", severity: "warn" });
              return;
            }
            for (const p of panes) pendingReapPanes.delete(p.id);
            restore();
          },
        },
      });
    },
    [],
  );

  const closeTab = useCallback(
    async (id: string) => {
      const list = tabsRef.current;
      const t = list.find((x) => x.id === id);
      if (!t) return;
      if (list.length <= 1) {
        pushFeedback({ msg: "至少保留一个终端", severity: "warn" });
        return;
      }
      const panes = collectPanes(t.layout);
      if (!(await guardClose(panes))) return;
      // 确认期间标签列表可能已变（并发关闭），按最新位置决定能否移除
      const idx = tabsRef.current.findIndex((x) => x.id === id);
      if (idx < 0) return;
      setTabs((prev) => prev.filter((x) => x.id !== id));
      armUndoClose(`「${tabTitle(t, home)}」`, panes, () => {
        setTabs((prev) => {
          if (prev.some((x) => x.id === id)) return prev;
          const at = Math.min(idx, prev.length);
          return [...prev.slice(0, at), t, ...prev.slice(at)];
        });
        setActiveId(id);
      });
    },
    [guardClose, armUndoClose, home],
  );

  // 拆分/关闭窗格有 130ms 布局过渡，期间终端要等尺寸稳定后再 fit，
  // 否则每帧重排文字会明显抖动
  const paneMoveTimer = useRef(0);
  const markPaneMoving = useCallback(() => {
    document.body.classList.add("pane-moving");
    window.clearTimeout(paneMoveTimer.current);
    paneMoveTimer.current = window.setTimeout(() => {
      document.body.classList.remove("pane-moving");
    }, 170);
  }, []);
  useEffect(() => () => window.clearTimeout(paneMoveTimer.current), []);

  const splitPane = useCallback(
    (tabId: string, dir: "row" | "col") => {
      markPaneMoving();
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tabId) return t;
          const cur = findPane(t.layout, t.activePane);
          const p = newPane(cur?.cwd ?? null);
          return {
            ...t,
            layout: insertSplit(t.layout, t.activePane, p, dir),
            activePane: p.id,
          };
        }),
      );
    },
    [markPaneMoving],
  );

  const closePane = useCallback(
    async (tabId: string, paneId?: string) => {
      // 关掉的窗格不会回来，滚屏一并清理；最后一个窗格关掉即整标签关闭
      const cur = tabsRef.current.find((x) => x.id === tabId);
      if (!cur) return;
      const panes = collectPanes(cur.layout);
      if (panes.length <= 1) {
        await closeTab(tabId);
        return;
      }
      const target = paneId ?? cur.activePane;
      const gone = findPane(cur.layout, target);
      if (!gone) return;
      if (!(await guardClose([gone]))) return;
      const latest = tabsRef.current.find((x) => x.id === tabId);
      if (!latest) return;
      const next = removePane(latest.layout, target);
      if (!next) return;
      let nextActive = latest.activePane;
      if (target === latest.activePane || !findPane(next, nextActive)) {
        const rest = collectPanes(next);
        const idx = panes.findIndex((p) => p.id === target);
        nextActive = rest[Math.max(0, idx - 1)]?.id ?? rest[0].id;
      }
      markPaneMoving();
      setTabs((prev) =>
        prev.map((x) =>
          x.id === tabId ? { ...x, layout: next, activePane: nextActive } : x,
        ),
      );
      armUndoClose("窗格", [gone], () => {
        // 5s 内整个标签也可能被关了：没有就插回旧标签快照
        setTabs((prev) =>
          prev.some((x) => x.id === tabId)
            ? prev.map((x) => (x.id === tabId ? cur : x))
            : [...prev, cur],
        );
        setActiveId(tabId);
      });
    },
    [guardClose, armUndoClose, closeTab, markPaneMoving],
  );

  const focusPane = useCallback((tabId: string, paneId: string) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId && t.activePane !== paneId ? { ...t, activePane: paneId } : t,
      ),
    );
  }, []);

  // 以真实像素读数为依据，把拖拽增量换算回权重，保证两侧夹紧 80px。
  // 每个分组独立计算：container 是这个分隔条所在的 tab-body / layout-split
  const resizePanes = useCallback(
    (
      tabId: string,
      path: number[],
      index: number,
      dir: SplitNode["dir"],
      container: HTMLElement,
      deltaPx: number,
    ) => {
      const slots = Array.from(
        container.querySelectorAll<HTMLElement>(":scope > .pane-slot"),
      );
      if (index + 1 >= slots.length) return;
      const dims = slots.map((el) => {
        const r = el.getBoundingClientRect();
        return dir === "row" ? r.width : r.height;
      });
      const total = dims.reduce((a, b) => a + b, 0);
      const pa = dims[index];
      const pb = dims[index + 1];
      const pair = pa + pb;
      const MIN = 80;
      if (total < MIN * 2 || pair < MIN * 2 + 1) return;
      const na = Math.max(MIN, Math.min(pair - MIN, pa + deltaPx));
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tabId) return t;
          const node = nodeAtPath(t.layout, path);
          if (!node || node.kind !== "split" || node.children.length !== slots.length) {
            return t;
          }
          const sizes = node.sizes.slice();
          while (sizes.length < node.children.length) sizes.push(1);
          const W = sizes.reduce((x, y) => x + y, 0) || slots.length;
          sizes[index] = (W * na) / total;
          sizes[index + 1] = (W * (pair - na)) / total;
          return { ...t, layout: setSizesAt(t.layout, path, sizes) };
        }),
      );
    },
    [],
  );

  const onSplitterDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, tabId: string, path: number[], index: number) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const node = nodeAtPath(
        tabs.find((x) => x.id === tabId)?.layout ?? ({ kind: "pane", id: "", cwd: null } as const),
        path,
      );
      if (!node || node.kind !== "split") return;
      const container = e.currentTarget.parentElement;
      if (!container) return;
      const horiz = node.dir === "row";
      const dir = node.dir;
      const handle = e.currentTarget;
      let last = horiz ? e.clientX : e.clientY;
      const move = (ev: PointerEvent) => {
        const cur = horiz ? ev.clientX : ev.clientY;
        const d = cur - last;
        if (d === 0) return;
        last = cur;
        resizePanes(tabId, path, index, dir, container, d);
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        handle.removeEventListener("lostpointercapture", up);
        document.body.classList.remove("resizing", "row", "col");
      };
      try {
        handle.setPointerCapture(e.pointerId);
      } catch {
        // 合成事件可能没有有效 pointerId
      }
      handle.addEventListener("lostpointercapture", up);
      document.body.classList.add("resizing", horiz ? "row" : "col");
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    },
    [tabs, resizePanes],
  );

  const onSplitterKey = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>, tabId: string, path: number[], index: number) => {
      const step =
        e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -24
          : e.key === "ArrowRight" || e.key === "ArrowDown"
            ? 24
            : 0;
      if (!step) return;
      e.preventDefault();
      const node = nodeAtPath(
        tabs.find((x) => x.id === tabId)?.layout ?? ({ kind: "pane", id: "", cwd: null } as const),
        path,
      );
      const container = e.currentTarget.parentElement;
      if (!node || node.kind !== "split" || !container) return;
      resizePanes(tabId, path, index, node.dir, container, step);
    },
    [tabs, resizePanes],
  );

  const resetPaneSizes = useCallback((tabId: string, path: number[]) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        const node = nodeAtPath(t.layout, path);
        if (!node || node.kind !== "split") return t;
        return {
          ...t,
          layout: setSizesAt(
            t.layout,
            path,
            node.children.map(() => 1),
          ),
        };
      }),
    );
  }, []);

  // 激活 tab 被关掉后，切到剩下的最后一个（渲染期调整，省掉一轮 effect 提交）
  const [tabSelection, setTabSelection] = useState({ tabs, activeId });
  if (tabSelection.tabs !== tabs || tabSelection.activeId !== activeId) {
    setTabSelection({ tabs, activeId });
    if (!tabs.some((t) => t.id === activeId)) {
      const last = tabs[tabs.length - 1];
      if (last) setActiveId(last.id);
    }
  }

  const setCwd = useCallback((tabId: string, paneId: string, cwd: string) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        const layout = mapPanes(t.layout, (p) =>
          p.id === paneId && p.cwd !== cwd ? { ...p, cwd } : p,
        );
        return layout === t.layout ? t : { ...t, layout };
      }),
    );
  }, []);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  // 侧栏拖拽状态：dragTab 为被拖标签，dropHint 为落点（目标之上/之下）
  const [dragTab, setDragTab] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<DropHint | null>(null);
  const justDragged = useRef(false);

  const dragReorder = useCallback((srcId: string, targetId: string, after: boolean) => {
    if (srcId === targetId) return;
    setTabs((prev) => {
      const from = prev.findIndex((t) => t.id === srcId);
      if (from < 0) return prev;
      const item = prev[from];
      const rest = prev.filter((t) => t.id !== srcId);
      let to = rest.findIndex((t) => t.id === targetId);
      if (to < 0) return prev;
      if (after) to += 1;
      rest.splice(to, 0, item);
      return rest;
    });
  }, []);

  // 拖拽重排的 FLIP：快照只由 startTabDrag 在落点真变化/松手提交时采集，
  // 布局 effect 消费一次后立即清空；用 offsetTop 避免 transform 污染基准
  const flipTopsRef = useRef<{ tops: Map<string, number>; skipDragging: boolean } | null>(null);
  const flipAnimsRef = useRef(new Map<HTMLElement, Animation>());

  const cancelFlip = useCallback(() => {
    flipTopsRef.current = null;
    for (const a of flipAnimsRef.current.values()) a.cancel();
    flipAnimsRef.current.clear();
  }, []);

  const snapshotFlip = useCallback((skipDragging = false) => {
    // 已有未消费的快照则保留更早的基准，避免连续变化丢首帧
    if (flipTopsRef.current) return;
    const root = sideListRef.current;
    if (!root) return;
    const tops = new Map<string, number>();
    root.querySelectorAll<HTMLElement>(".session").forEach((el) => {
      const id = el.dataset.tabId;
      if (id) tops.set(id, el.offsetTop);
    });
    flipTopsRef.current = { tops, skipDragging };
  }, []);

  useLayoutEffect(() => {
    const snap = flipTopsRef.current;
    if (!snap) return;
    flipTopsRef.current = null;
    const root = sideListRef.current;
    if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    root.querySelectorAll<HTMLElement>(".session").forEach((el) => {
      const id = el.dataset.tabId;
      if (!id || (snap.skipDragging && el.classList.contains("dragging"))) return;
      const prev = snap.tops.get(id);
      if (prev == null) return;
      const dy = prev - el.offsetTop;
      if (Math.abs(dy) < 0.5) return;
      flipAnimsRef.current.get(el)?.cancel();
      const anim = el.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0px)" }],
        { duration: FLIP_MS, easing: DRAG_EASE },
      );
      flipAnimsRef.current.set(el, anim);
      anim.onfinish = anim.oncancel = () => {
        if (flipAnimsRef.current.get(el) === anim) flipAnimsRef.current.delete(el);
      };
    });
  });

  const startRename = useCallback(
    (t: Tab) => {
      setEditingId(t.id);
      setDraft(t.name ?? tabTitle(t, home));
    },
    [home],
  );

  const commitRename = useCallback(() => {
    if (editingId != null) {
      const name = draft.trim() || null;
      setTabs((prev) => prev.map((t) => (t.id === editingId ? { ...t, name } : t)));
    }
    setEditingId(null);
  }, [editingId, draft]);

  const cancelRename = useCallback(() => setEditingId(null), []);

  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0];
  const activePaneId = activeTab.activePane;

  // 窗口标题跟随当前标签页（切换/重命名/cd 都会更新）
  useEffect(() => {
    if (!activeTab) return;
    const name = activeTab.name ?? tabTitle(activeTab, home);
    try {
      getCurrentWindow()
        .setTitle(`${name} — Shell`)
        .catch(() => {});
    } catch {
      // 浏览器预览环境没有 Tauri 运行时
    }
  }, [activeTab, home]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editingId !== null) return;
      if (e.isComposing) return;
      if (isRecordingMode()) return;
      // 确认框自己消费 Enter/Esc，别让 Esc 顺手把面板也关了
      if (isConfirmOpen()) return;
      const action = matchAction(e, settings.keybindings);
      if (action) {
        e.preventDefault();
        switch (action) {
          case "newTab":
            addTab(null);
            break;
          case "closeTab":
            // 面板开着时先收面板，不误关终端
            if (panel !== null) setPanel(null);
            else closeTab(activeId);
            break;
          case "renameTab": {
            const t = tabs.find((x) => x.id === activeId);
            if (t) startRename(t);
            break;
          }
          case "closePane":
            closePane(activeId);
            break;
          case "splitRight":
            splitPane(activeId, "row");
            break;
          case "splitDown":
            splitPane(activeId, "col");
            break;
          case "history":
            setPanel((p) => (p === "history" ? null : "history"));
            break;
          case "ai":
            setPanel((p) => (p === "ai" ? null : "ai"));
            break;
          case "drive":
            setPanel((p) => (p === "drive" ? null : "drive"));
            break;
          case "settings":
            setPanel((p) => (p === "settings" ? null : "settings"));
            break;
          case "help":
            setPanel((p) => (p === "help" ? null : "help"));
            break;
          case "search":
            searchRef.current?.focus();
            break;
          case "find":
            // 浮层挡着时先收起，再在终端上开查找
            if (panel !== null) setPanel(null);
            window.dispatchEvent(
              new CustomEvent("warpkit:find", { detail: { paneId: activePaneId } }),
            );
            break;
          case "findNext":
          case "findPrev":
            window.dispatchEvent(
              new CustomEvent("warpkit:findnav", {
                detail: { paneId: activePaneId, prev: action === "findPrev" },
              }),
            );
            break;
          case "clear":
            window.dispatchEvent(
              new CustomEvent("warpkit:clear", { detail: { paneId: activePaneId } }),
            );
            break;
        }
        return;
      }
      if (e.key === "Escape" && panel !== null) {
        // 焦点在声明消费 Esc 的输入框（如设置搜索框有词可清）时，交给它自己处理
        const focused = document.activeElement as HTMLElement | null;
        if (!focused?.closest("[data-esc-consumer]")) {
          e.preventDefault();
          setPanel(null);
        }
      } else if (hasMod(e) && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        // 标签位次固定用 1–9，不进自定义表
        const t = tabs[Number(e.key) - 1];
        if (t) {
          e.preventDefault();
          setActiveId(t.id);
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [addTab, closeTab, closePane, splitPane, activeId, activePaneId, editingId, tabs, startRename, panel, settings.keybindings]);

  // 原生菜单「帮助 → 快捷键与帮助」经由后端事件唤起
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    // 原生菜单加速键在前端 keydown 之外触发；录制快捷键时别把它抢走
    listen("warpkit:help", () => {
      if (isRecordingMode()) return;
      setPanel((p) => (p === "help" ? null : "help"));
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, []);

  // 选中即复制成功后的状态栏轻闪；1.4s 自动熄灭，不打断操作
  const [copiedPing, setCopiedPing] = useState(false);
  const copiedTimer = useRef<number | null>(null);
  useEffect(() => {
    const onCopied = () => {
      setCopiedPing(true);
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopiedPing(false), 1400);
    };
    window.addEventListener("warpkit:copied", onCopied);
    return () => {
      window.removeEventListener("warpkit:copied", onCopied);
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    };
  }, []);

  // 窗格运行状态变化时强制重渲染，让侧栏状态点及时呼吸
  const [actTick, forceActivity] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeActivity(forceActivity), []);

  // 计时每秒推进：只改文本节点，避免整棵侧栏/终端每秒重渲染
  useEffect(() => {
    const anyRunning = tabs.some((t) =>
      collectPanes(t.layout).some((p) => isPaneRunning(p.id)),
    );
    if (!anyRunning) return;
    const tick = () => {
      document
        .querySelectorAll<HTMLElement>(".session-run-time[data-started]")
        .forEach((el) => {
          const started = Number(el.dataset.started);
          if (Number.isFinite(started) && started > 0) {
            el.textContent = fmtElapsed(Date.now() - started);
          }
        });
    };
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [tabs, actTick]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tabs;
    return tabs.filter((t) =>
      `${t.name ?? ""} ${tabTitle(t, home)} ${abbrev(paneCwd(t) ?? "", home)} ${shellLabel(t.shell)}`
        .toLowerCase()
        .includes(q),
    );
  }, [tabs, query, home]);

  const envs = useMemo(() => ({ WARPKIT_KEYMAP: settings.keymap }), [settings.keymap]);
  const activeCwd = paneCwd(activeTab);

  // 键盘切到第 index 个会话：选态、焦点、滚动到可视区，并暂时压住终端抢焦
  const navTo = (index: number) => {
    const t = visible[index];
    if (!t) return;
    setNavSuppress(true);
    setActiveId(t.id);
    const el = sideListRef.current?.querySelectorAll<HTMLElement>(".session")[index];
    el?.focus();
    el?.scrollIntoView({ block: "nearest" });
    requestAnimationFrame(() => setNavSuppress(false));
  };

  // 回车确认选中后，把键盘焦点交还给该会话的活动窗格
  const focusPaneOf = (t: Tab) => {
    const pid = t.activePane || collectPanes(t.layout)[0]?.id;
    if (!pid) return;
    const send = () =>
      window.dispatchEvent(new CustomEvent("warpkit:focus", { detail: { paneId: pid } }));
    send();
    // 切到其它标签时此刻还没渲染，等提交完成再补一次
    window.setTimeout(send, 0);
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="side-top">
          <div className="side-search-wrap">
            <svg
              className="side-search-icon"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
            >
              <circle cx="7" cy="7" r="4.2" />
              <path d="M10.3 10.3L13.6 13.6" strokeLinecap="round" />
            </svg>
            <input
              ref={searchRef}
              className="side-search"
              type="text"
              placeholder="搜索"
              aria-label="搜索终端"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  e.currentTarget.blur();
                  setQuery("");
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  navTo(0);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  const first = visible[0];
                  if (first) {
                    setActiveId(first.id);
                    e.currentTarget.blur();
                    focusPaneOf(first);
                  }
                }
              }}
            />
            {query === "" && <span className="side-kbd">{MOD}K</span>}
          </div>
          <button className="side-add" title={`新建终端 (${MOD}T)`} onClick={() => addTab(null)}>
            +
          </button>
        </div>

        <div
          ref={sideListRef}
          className="side-list"
          role="listbox"
          aria-label="终端列表"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const tag = (e.target as HTMLElement).tagName;
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
            const n = visible.length;
            if (n === 0) return;
            const idx = visible.findIndex((x) => x.id === activeId);
            if (e.key === "Enter") {
              const t = visible[idx >= 0 ? idx : 0];
              if (t) {
                e.preventDefault();
                setActiveId(t.id);
                focusPaneOf(t);
              }
              return;
            }
            let next: number | null = null;
            if (e.key === "ArrowDown") next = Math.min(n - 1, idx + 1);
            else if (e.key === "ArrowUp") next = Math.max(0, idx - 1);
            else if (e.key === "Home") next = 0;
            else if (e.key === "End") next = n - 1;
            if (next === null) return;
            e.preventDefault();
            navTo(next);
          }}
        >
          {visible.map((t) => {
            const runPane = collectPanes(t.layout).find((p) => isPaneRunning(p.id));
            const run = runPane ? getPaneRun(runPane.id) : null;
            return (
            <div
              key={t.id}
              data-tab-id={t.id}
              role="option"
              aria-selected={t.id === activeId}
              tabIndex={t.id === activeId ? 0 : -1}
              className={
                "session" +
                (t.id === activeId ? " active" : "") +
                (dragTab === t.id ? " dragging" : "") +
                (dropHint?.id === t.id ? (dropHint.after ? " drop-after" : " drop-before") : "")
              }
              onPointerDown={(e) => {
                if (e.button !== 0 || query !== "" || editingId === t.id) return;
                if ((e.target as HTMLElement).closest("input, button")) return;
                startTabDrag({
                  row: e.currentTarget,
                  tabId: t.id,
                  startX: e.clientX,
                  startY: e.clientY,
                  visible,
                  listEl: sideListRef.current,
                  justDragged,
                  setDragTab,
                  setDropHint,
                  snapshotFlip,
                  cancelFlip,
                  reorder: dragReorder,
                });
              }}
              onFocus={() => setActiveId(t.id)}
              onClick={() => {
                if (justDragged.current) {
                  justDragged.current = false;
                  return;
                }
                setActiveId(t.id);
              }}
              title={`${shellLabel(t.shell)}${paneCwd(t) ? " · " + abbrev(paneCwd(t)!, home) : ""} · 双击重命名`}
            >
              <span className={"session-dot" + (run ? " run" : "")} />
              <div className="session-info" onDoubleClick={() => startRename(t)}>
                {editingId === t.id ? (
                  <input
                    className="session-rename"
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onFocus={(e) => e.currentTarget.select()}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitRename();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        cancelRename();
                      }
                    }}
                  />
                ) : (
                  <div className="session-title">{tabTitle(t, home)}</div>
                )}
                {run ? (
                  <div className="session-sub session-run" title={run.cmd || "运行中"}>
                    <span className="session-run-cmd">{run.cmd || "运行中"}</span>
                    <span className="session-run-time" data-started={run.startedAt}>
                      {fmtElapsed(Date.now() - run.startedAt)}
                    </span>
                  </div>
                ) : (
                  <div className="session-sub">{subLabel(t, home)}</div>
                )}
              </div>
              {paneCountOf(t) > 1 && (
                <span className="session-badge" title={`${paneCountOf(t)} 个窗格`}>
                  ⧉{paneCountOf(t)}
                </span>
              )}
              <button
                className="session-close"
                title="关闭"
                aria-label={`关闭 ${tabTitle(t, home)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.id);
                }}
              >
                ×
              </button>
            </div>
            );
          })}
          {visible.length === 0 && <div className="side-empty">没有匹配的终端</div>}
        </div>

        <div className="side-foot">
          <select
            className="shell-pick"
            value=""
            aria-label="按类型新建终端"
            onChange={(e) => {
              if (e.target.value) addTab(e.target.value === "default" ? null : e.target.value);
              e.target.value = "";
            }}
          >
            <option value="">按类型新建…</option>
            {SHELLS.map((s) => (
              <option key={s.label} value={s.value ?? "default"}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </aside>

      <div className="main">
        <main className="workspace">
          {tabs.map((t) => {
            const tabActive = t.id === activeId;
            const paneCount = paneCountOf(t);
            const ctx: PaneCtx = {
              tabId: t.id,
              tabActive,
              activePane: t.activePane,
              paneCount,
              shell: t.shell,
              showBlocks: showBlocks && paneCount === 1,
              envs,
              navSuppress,
              onFocusPane: (pid) => focusPane(t.id, pid),
              onCwd: (pid, c) => setCwd(t.id, pid, c),
              onSplit: (dir) => splitPane(t.id, dir),
              onClosePane: (pid) => closePane(t.id, pid),
              onSplitterDown: (e, path, index) => onSplitterDown(e, t.id, path, index),
              onSplitterKey: (e, path, index) => onSplitterKey(e, t.id, path, index),
              onResetSizes: (path) => resetPaneSizes(t.id, path),
              onHideBlocks: () => setShowBlocks(false),
            };
            return <TabBody key={t.id} tab={t} active={tabActive} ctx={ctx} />;
          })}
        </main>

        <footer className="statusbar">
          <div className="status-left">
            <span className="status-shell">{shellLabel(activeTab.shell)}</span>
            {copiedPing && (
              <span className="status-flash" role="status" aria-live="polite">
                已复制
              </span>
            )}
            <span className="status-cwd" title={activeCwd ?? ""}>
              <FolderIcon />
              <span className="path">{activeCwd ? abbrev(activeCwd, home) : "—"}</span>
            </span>
          </div>
          <div className="status-right">
            <span className="status-count" title={`${tabs.length} 个终端`}>
              <TermIcon />
              {tabs.length}
              {paneCountOf(activeTab) > 1 && (
                <span className="status-split">· {paneCountOf(activeTab)} 窗格</span>
              )}
            </span>
            <button
              className={"status-toggle" + (showBlocks && paneCountOf(activeTab) === 1 ? " on" : "")}
              title={
                paneCountOf(activeTab) === 1
                  ? "显示 / 隐藏命令块面板"
                  : "分屏时不显示命令块面板"
              }
              aria-pressed={showBlocks && paneCountOf(activeTab) === 1}
              disabled={paneCountOf(activeTab) > 1}
              onClick={() => setShowBlocks((v) => !v)}
            >
              <BlocksIcon />
              命令块
            </button>
            <button
              className={"status-panel-btn" + (panel === "history" ? " on" : "")}
              title={`历史命令 (${MOD}R)`}
              aria-pressed={panel === "history"}
              onClick={() => setPanel((p) => (p === "history" ? null : "history"))}
            >
              历史
            </button>
            <button
              className={"status-panel-btn" + (panel === "ai" ? " on" : "")}
              title={`AI 助手 (${MOD}I)`}
              aria-pressed={panel === "ai"}
              onClick={() => setPanel((p) => (p === "ai" ? null : "ai"))}
            >
              AI
            </button>
            <button
              className={"status-panel-btn" + (panel === "drive" ? " on" : "")}
              title={`工作区 (${MOD}J)`}
              aria-pressed={panel === "drive"}
              onClick={() => setPanel((p) => (p === "drive" ? null : "drive"))}
            >
              工作区
            </button>
            <button
              className={"status-panel-btn" + (panel === "settings" ? " on" : "")}
              title={`设置 (${MOD},)`}
              aria-pressed={panel === "settings"}
              onClick={() => setPanel((p) => (p === "settings" ? null : "settings"))}
            >
              设置
            </button>
            <button
              className={"status-help" + (panel === "help" ? " on" : "")}
              title={`快捷键 (${MOD}/)`}
              aria-label="快捷键"
              aria-pressed={panel === "help"}
              onClick={() => setPanel((p) => (p === "help" ? null : "help"))}
            >
              ?
            </button>
          </div>
        </footer>
      </div>

      {panel === "settings" && <SettingsPanel onClose={() => setPanel(null)} />}
      {panel === "history" && (
        <HistoryPalette
          onClose={() => setPanel(null)}
          paneId={activePaneId}
          cwd={activeCwd}
        />
      )}
      {panel === "ai" && (
        <AIPanel onClose={() => setPanel(null)} paneId={activePaneId} cwd={activeCwd} />
      )}
      {panel === "drive" && (
        <DrivePanel onClose={() => setPanel(null)} paneId={activePaneId} />
      )}
      {panel === "help" && <HelpPanel onClose={() => setPanel(null)} />}
      <FeedbackHost />
      <ConfirmDialog />
    </div>
  );
}
