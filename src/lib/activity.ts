// 窗格"命令运行中"状态：侧栏状态点呼吸，副行展示命令原文与耗时
export type PaneRun = { cmd: string; startedAt: number };

// 极短命令也至少展示这么久，避免副行闪一下就消失
const MIN_VISIBLE_MS = 250;

const runs = new Map<string, PaneRun>();
const stopTimers = new Map<string, number>();
// 全屏程序（vim/ssh/top）：OSC133 看不到命令边界，靠 alt-screen 兜底
const altScreens = new Set<string>();
const subs = new Set<() => void>();

function notify() {
  subs.forEach((fn) => fn());
}

function clearStop(paneId: string) {
  const t = stopTimers.get(paneId);
  if (t != null) {
    window.clearTimeout(t);
    stopTimers.delete(paneId);
  }
}

export function isPaneRunning(paneId: string): boolean {
  return runs.has(paneId);
}

// 全屏程序在跑：与 isPaneRunning 任一为真即视为"有东西在跑"
export function isPaneFullscreen(paneId: string): boolean {
  return altScreens.has(paneId);
}

// 合并判据：命令运行中或全屏程序，任一为真即视为"有东西在跑"
export function isPaneBusy(paneId: string): boolean {
  return runs.has(paneId) || altScreens.has(paneId);
}

export function setPaneScreen(paneId: string, alt: boolean) {
  const had = altScreens.has(paneId);
  if (alt === had) return;
  if (alt) altScreens.add(paneId);
  else altScreens.delete(paneId);
  notify();
}

export function getPaneRun(paneId: string): PaneRun | null {
  return runs.get(paneId) ?? null;
}

// 开始：取消待定收尾；同一命令块重复调用不重置起始时刻
export function startPane(paneId: string, cmd: string) {
  const wasStopping = stopTimers.has(paneId);
  clearStop(paneId);
  const prev = runs.get(paneId);
  if (prev && !wasStopping) {
    if (prev.cmd === cmd) return;
    runs.set(paneId, { cmd, startedAt: Date.now() });
    notify();
    return;
  }
  runs.set(paneId, { cmd, startedAt: Date.now() });
  notify();
}

// 结束：短命令延迟到最短展示时长后再消失
export function stopPane(paneId: string) {
  const run = runs.get(paneId);
  if (!run || stopTimers.has(paneId)) return;
  const wait = MIN_VISIBLE_MS - (Date.now() - run.startedAt);
  if (wait <= 0) {
    runs.delete(paneId);
    notify();
    return;
  }
  stopTimers.set(
    paneId,
    window.setTimeout(() => {
      stopTimers.delete(paneId);
      if (runs.delete(paneId)) notify();
    }, wait),
  );
}

// 窗格卸载：立即清掉，不等最短展示
export function dropPane(paneId: string) {
  clearStop(paneId);
  const hadRun = runs.delete(paneId);
  const hadAlt = altScreens.delete(paneId);
  if (hadRun || hadAlt) notify();
}

export function subscribeActivity(fn: () => void): () => void {
  subs.add(fn);
  return () => subs.delete(fn);
}
