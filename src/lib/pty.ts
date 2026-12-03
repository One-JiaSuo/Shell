import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type PtyOutput = { id: number; data: string };
export type PtyExit = { id: number; code: number | null };
export type SpawnInfo = { id: number; guarded: boolean; reattached: boolean };
export type GuardInfo = { available: boolean; alive: boolean };
// kind: history 有历史行 / empty 历史空（screenLines 为可视屏非空行数）/
// alt 全屏程序 / unavailable tmux 不可用或出错
export type ReattachInfo = {
  kind: "history" | "empty" | "alt" | "unavailable";
  history: string | null;
  screenLines: number | null;
};

export function spawnPty(opts: {
  shell?: string | null;
  cols: number;
  rows: number;
  cwd?: string | null;
  envs?: Record<string, string>;
  paneId?: string;
  guard?: boolean;
}): Promise<SpawnInfo> {
  return invoke<SpawnInfo>("pty_spawn", {
    shell: opts.shell ?? null,
    cols: opts.cols,
    rows: opts.rows,
    cwd: opts.cwd ?? null,
    envs: opts.envs ?? null,
    paneId: opts.paneId ?? null,
    guard: opts.guard ?? null,
  });
}

// tmux 是否可用、该窗格的守护会话是否还活着（活着就要走重连，跳过滚屏回放）
export function ptyGuardInfo(paneId: string): Promise<GuardInfo> {
  return invoke<GuardInfo>("pty_guard_info", { paneId });
}

// 重连前取 tmux 历史行（已带颜色转义、已换好 CRLF）与回落判定信息
export function ptyReattachHistory(paneId: string): Promise<ReattachInfo> {
  return invoke<ReattachInfo>("pty_reattach_history", { paneId });
}

// 关标签/关窗格：会话不再需要，连同其中的进程一起回收
export function ptyDropSession(paneId: string): Promise<void> {
  return invoke<void>("pty_drop_session", { paneId }).catch(() => {});
}

// 启动时清掉不属于当前布局的孤儿会话
export function ptyPruneSessions(keep: string[]): Promise<number> {
  return invoke<number>("pty_prune_sessions", { keep }).catch(() => 0);
}

export function writePty(id: number, data: string): Promise<void> {
  return invoke("pty_write", { id, data });
}

export function resizePty(id: number, cols: number, rows: number): Promise<void> {
  return invoke("pty_resize", { id, cols, rows });
}

export function killPty(id: number): Promise<void> {
  return invoke("pty_kill", { id });
}

export function getPtyCwd(id: number): Promise<string | null> {
  return invoke<string | null>("pty_cwd", { id });
}

// 剪贴板里的文件 / 文件夹绝对路径；非文件剪贴板或非 Tauri 环境返回空
export function getClipboardFilePaths(): Promise<string[]> {
  return invoke<string[]>("clipboard_file_paths");
}

// 系统默认浏览器打开链接；非 Tauri 环境（浏览器调试）退回 window.open
export async function openExternal(url: string): Promise<void> {
  try {
    await invoke("open_url", { url });
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function onPtyOutput(cb: (p: PtyOutput) => void): Promise<UnlistenFn> {
  return listen<PtyOutput>("pty-output", (e) => cb(e.payload));
}

export function onPtyExit(cb: (p: PtyExit) => void): Promise<UnlistenFn> {
  return listen<PtyExit>("pty-exit", (e) => cb(e.payload));
}

export function b64ToBytes(b64: string): Uint8Array {
  // 畸形 base64 会让 atob 抛异常；丢一小段输出好过整个终端崩溃
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return new Uint8Array(0);
  }
}
