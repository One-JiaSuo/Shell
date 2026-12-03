export type Deferred = {
  // 窗口内调用返回 true 并取消执行；已执行或已撤销过则返回 false
  undo: () => boolean;
};

// 延迟执行不可逆回收，给撤销留窗口
export function deferDestroy(fn: () => void, ms: number): Deferred {
  let settled = false;
  const timer = window.setTimeout(() => {
    settled = true;
    fn();
  }, ms);
  return {
    undo() {
      if (settled) return false;
      settled = true;
      window.clearTimeout(timer);
      return true;
    },
  };
}
