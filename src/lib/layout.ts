// 嵌套分屏树：叶是终端窗格，枝是水平/垂直分割组。
// 同一层方向固定（row 或 col），左右与上下通过嵌套混排。

export type PaneNode = { kind: "pane"; id: string; cwd: string | null };
export type SplitNode = {
  kind: "split";
  dir: "row" | "col";
  sizes: number[];
  children: LayoutNode[];
};
export type LayoutNode = PaneNode | SplitNode;

// flex-grow 总和小于 1 时浏览器只分配对应比例的剩余空间（Flexbox 规范 §9.7），
// 分屏再关掉部分窗格会留下大片空白，所以权重统一归一到总和 1
export function normalizeSizes(sizes: number[]): number[] {
  const sum = sizes.reduce((a, b) => a + b, 0);
  return sum > 0 ? sizes.map((s) => s / sum) : sizes.map(() => 1);
}

export function sanitizeSizes(raw: unknown, n: number): number[] {
  const out: number[] = [];
  if (Array.isArray(raw)) {
    for (const v of raw) {
      out.push(typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 1);
    }
  }
  while (out.length < n) out.push(1);
  return normalizeSizes(out.slice(0, n));
}

export function collectPanes(node: LayoutNode): PaneNode[] {
  if (node.kind === "pane") return [node];
  const out: PaneNode[] = [];
  for (const c of node.children) out.push(...collectPanes(c));
  return out;
}

export function findPane(node: LayoutNode, id: string): PaneNode | null {
  if (node.kind === "pane") return node.id === id ? node : null;
  for (const c of node.children) {
    const hit = findPane(c, id);
    if (hit) return hit;
  }
  return null;
}

export function mapPanes(node: LayoutNode, fn: (p: PaneNode) => PaneNode): LayoutNode {
  if (node.kind === "pane") return fn(node);
  let changed = false;
  const children = node.children.map((c) => {
    const next = mapPanes(c, fn);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...node, children } : node;
}

function containsId(node: LayoutNode, id: string): boolean {
  return node.kind === "pane" ? node.id === id : node.children.some((c) => containsId(c, id));
}

// 在 target 所在的可拆层插入新窗格：同方向就在这一层追加并整层均分
// （局部对半会让连续拆分的新窗格越拆越小）；异方向把目标叶换成二分布组
export function insertSplit(
  node: LayoutNode,
  targetId: string,
  pane: PaneNode,
  dir: SplitNode["dir"],
): LayoutNode {
  if (node.kind === "pane") {
    return node.id === targetId
      ? { kind: "split", dir, sizes: [1, 1], children: [node, pane] }
      : node;
  }
  if (node.dir === dir && containsId(node, targetId)) {
    const idx = node.children.findIndex((c) => containsId(c, targetId));
    if (idx < 0) return node;
    const children = [...node.children];
    children.splice(idx + 1, 0, pane);
    return { ...node, children, sizes: children.map(() => 1) };
  }
  let changed = false;
  const children = node.children.map((c) => {
    const next = insertSplit(c, targetId, pane, dir);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...node, children } : node;
}

// 关掉一个叶：只剩一个子节点的分组塌缩成该子节点，其余按原权重重新归一化；
// 返回 null 表示整棵树被关空（调用方据此关闭标签）
export function removePane(node: LayoutNode, id: string): LayoutNode | null {
  if (node.kind === "pane") return node.id === id ? null : node;
  let changed = false;
  const kept: LayoutNode[] = [];
  const keptSizes: number[] = [];
  node.children.forEach((c, i) => {
    const next = removePane(c, id);
    if (next === null) {
      changed = true;
      return;
    }
    if (next !== c) changed = true;
    kept.push(next);
    keptSizes.push(node.sizes[i] ?? 1);
  });
  if (!changed) return node;
  if (kept.length === 0) return null;
  if (kept.length === 1) return kept[0];
  return { ...node, children: kept, sizes: normalizeSizes(keptSizes) };
}

export function nodeAtPath(node: LayoutNode, path: number[]): LayoutNode | null {
  let cur: LayoutNode = node;
  for (const i of path) {
    if (cur.kind !== "split") return null;
    const child = cur.children[i];
    if (!child) return null;
    cur = child;
  }
  return cur;
}

export function setSizesAt(node: LayoutNode, path: number[], sizes: number[]): LayoutNode {
  if (node.kind !== "split") return node;
  if (path.length === 0) return { ...node, sizes };
  const [i, ...rest] = path;
  const child = node.children[i];
  if (!child) return node;
  const next = setSizesAt(child, rest, sizes);
  if (next === child) return node;
  const children = [...node.children];
  children[i] = next;
  return { ...node, children };
}
