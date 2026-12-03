// 全局瞬态提示：非 React 的 DOM 层也要能推，所以走模块级 store + 订阅
export type FeedbackSeverity = "info" | "warn" | "error";

export type FeedbackAction = {
  label: string;
  onRun: () => void;
};

export type FeedbackItem = {
  id: number;
  msg: string;
  severity: FeedbackSeverity;
  ms: number;
  action: FeedbackAction | null;
};

export type FeedbackInput = {
  msg: string;
  severity?: FeedbackSeverity;
  ms?: number;
  action?: FeedbackAction;
  // 默认同文案合并；连续关闭多个同名标签时各条都要留撤销入口，传 false
  dedupe?: boolean;
};

const MAX_VISIBLE = 3;

let seq = 0;
let items: FeedbackItem[] = [];
const subs = new Set<() => void>();

function emit() {
  subs.forEach((fn) => fn());
}

export function pushFeedback(input: FeedbackInput): number {
  const id = ++seq;
  const next: FeedbackItem = {
    id,
    msg: input.msg,
    severity: input.severity ?? "info",
    ms: input.ms ?? 4000,
    action: input.action ?? null,
  };
  // 同文案不叠罗汉：旧的那条换掉并重新计时
  const kept =
    input.dedupe === false ? items : items.filter((it) => it.msg !== input.msg);
  items = [...kept, next].slice(-MAX_VISIBLE);
  emit();
  return id;
}

export function dismissFeedback(id: number) {
  if (!items.some((it) => it.id === id)) return;
  items = items.filter((it) => it.id !== id);
  emit();
}

export function getFeedbacks(): FeedbackItem[] {
  return items;
}

export function subscribeFeedback(fn: () => void): () => void {
  subs.add(fn);
  return () => subs.delete(fn);
}
