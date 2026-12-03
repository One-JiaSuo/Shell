// 危险操作确认：模块级单例，任何模块可 await confirmAction(...)
export type ConfirmOptions = {
  title: string;
  // 摘要行，如「窗格 2 个 · 已运行 01:24」
  lines?: string[];
  // 等宽块，如命令原文
  detail?: string;
  dangerLabel?: string;
  cancelLabel?: string;
};

type Pending = {
  opts: ConfirmOptions;
  resolve: (ok: boolean) => void;
};

let pending: Pending | null = null;
const subs = new Set<() => void>();

function emit() {
  subs.forEach((fn) => fn());
}

export function confirmAction(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    // 同时只允许一个；上一个按取消处理
    if (pending) {
      const prev = pending;
      pending = null;
      prev.resolve(false);
    }
    pending = { opts, resolve };
    emit();
  });
}

export function resolveConfirm(ok: boolean) {
  const p = pending;
  if (!p) return;
  pending = null;
  emit();
  p.resolve(ok);
}

export function getPendingConfirm(): ConfirmOptions | null {
  return pending?.opts ?? null;
}

export function isConfirmOpen(): boolean {
  return pending !== null;
}

export function subscribeConfirm(fn: () => void): () => void {
  subs.add(fn);
  return () => subs.delete(fn);
}
