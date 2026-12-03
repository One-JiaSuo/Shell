import { invoke } from "@tauri-apps/api/core";

// 滚屏持久化是尽力而为：任何失败都不影响终端本身
export function loadScrollback(paneId: string): Promise<string | null> {
  return invoke<string | null>("scrollback_load", { id: paneId }).catch(() => null);
}

export function saveScrollback(paneId: string, data: string): Promise<void> {
  return invoke<void>("scrollback_save", { id: paneId, data }).catch(() => {});
}

export function dropScrollback(paneId: string): Promise<void> {
  return invoke<void>("scrollback_drop", { id: paneId }).catch(() => {});
}
