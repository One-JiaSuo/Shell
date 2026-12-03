import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useFocusTrap } from "../lib/useFocusTrap";
import { useMaskDismiss } from "../lib/useMaskDismiss";

type Entry = { cwd: string; ts: number; cmd: string };

const ALT = navigator.userAgent.includes("Windows") ? "Alt+" : "⌥";

function shortCwd(p: string): string {
  return p
    .replace(/^\/(?:Users|home)\/[^/]+/, "~")
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, "~");
}

function fuzzyScore(cmd: string, q: string): number {
  if (!q) return 1;
  const lc = cmd.toLowerCase();
  const i = lc.indexOf(q);
  if (i === 0) return 120;
  if (i > 0) return 80;
  // 子序列匹配：按命中密度给分
  let qi = 0;
  let last = -1;
  let span = 0;
  for (let ci = 0; ci < lc.length && qi < q.length; ci++) {
    if (lc[ci] === q[qi]) {
      if (last >= 0) span += ci - last;
      last = ci;
      qi++;
    }
  }
  if (qi < q.length) return -1;
  return Math.max(5, 40 - span);
}

export default function HistoryPalette({
  onClose,
  paneId,
  cwd,
}: {
  onClose: () => void;
  paneId: string;
  cwd: string | null;
}) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const dlgRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dlgRef);
  const maskDismiss = useMaskDismiss(onClose);

  const load = useCallback(() => {
    setEntries(null);
    setLoadErr(null);
    invoke<Entry[]>("read_history", { limit: 4000 })
      .then((list) => {
        setEntries(
          (list ?? []).filter(
            (e) => e && typeof e.cmd === "string" && typeof e.cwd === "string",
          ),
        );
      })
      .catch(() => {
        setLoadErr("读取历史失败");
        setEntries([]);
      });
  }, []);
  useEffect(load, [load]);

  // 去重：同一命令只保留最近一次
  const deduped = useMemo(() => {
    if (!entries) return [];
    const seen = new Set<string>();
    const out: Entry[] = [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (!e.cmd || seen.has(e.cmd)) continue;
      seen.add(e.cmd);
      out.push(e);
    }
    return out;
  }, [entries]);

  const shown = useMemo(() => {
    const query = q.trim().toLowerCase();
    if (!query) return deduped.slice(0, 200);
    const scored: { e: Entry; s: number }[] = [];
    for (const e of deduped) {
      let s = fuzzyScore(e.cmd, query);
      if (s < 0) continue;
      if (cwd && e.cwd === cwd) s += 30;
      else if (cwd && e.cwd && (e.cwd.startsWith(cwd) || cwd.startsWith(e.cwd))) s += 10;
      scored.push({ e, s });
    }
    scored.sort((a, b) => b.s - a.s || b.e.ts - a.e.ts);
    return scored.slice(0, 200).map((x) => x.e);
  }, [deduped, q, cwd]);

  const run = (e: Entry, mode: "run" | "insert") => {
    window.dispatchEvent(
      new CustomEvent("warpkit:cmd", {
        detail: { paneId, text: e.cmd, run: mode === "run" },
      }),
    );
    onClose();
  };

  const onKey = (ev: React.KeyboardEvent) => {
    if (ev.nativeEvent.isComposing) return;
    const last = shown.length - 1;
    const clamp = (v: number) => (last < 0 ? 0 : Math.max(0, Math.min(last, v)));
    if (ev.key === "Escape") {
      ev.preventDefault();
      onClose();
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      setSel((v) => clamp(v + 1));
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      setSel((v) => clamp(v - 1));
    } else if (ev.key === "Home") {
      ev.preventDefault();
      setSel(0);
    } else if (ev.key === "End") {
      ev.preventDefault();
      setSel(clamp(last));
    } else if (ev.key === "PageDown") {
      ev.preventDefault();
      setSel((v) => clamp(v + 10));
    } else if (ev.key === "PageUp") {
      ev.preventDefault();
      setSel((v) => clamp(v - 10));
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      const e = shown[sel];
      if (e) run(e, ev.altKey ? "insert" : "run");
    }
  };

  useEffect(() => {
    const el = listRef.current?.querySelector(".hp-item.sel") as HTMLElement | null;
    el?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  return (
    <div className="modal-mask" {...maskDismiss}>
      <div
        ref={dlgRef}
        className="modal hp"
        role="dialog"
        aria-modal="true"
        aria-label="历史命令"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          className="hp-input"
          autoFocus
          placeholder="搜索历史命令…"
          role="combobox"
          aria-label="搜索历史命令"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls="hp-listbox"
          aria-activedescendant={shown[sel] ? `hp-opt-${sel}` : undefined}
          value={q}
          spellCheck={false}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={onKey}
        />
        <div className="hp-list" ref={listRef} id="hp-listbox" role="listbox" aria-label="历史命令列表">
          {entries == null && <div className="hp-empty">读取中…</div>}
          {loadErr && (
            <div className="hp-error" role="alert">
              <span title={loadErr}>{loadErr}</span>
              <button className="hp-retry" onClick={load}>
                重试
              </button>
            </div>
          )}
          {entries != null && !loadErr && shown.length === 0 && (
            <div className="hp-empty">
              {deduped.length === 0 ? "还没有历史命令记录" : "无匹配命令"}
            </div>
          )}
          {shown.map((e, i) => (
            <div
              key={e.ts + e.cmd}
              id={`hp-opt-${i}`}
              role="option"
              aria-selected={i === sel}
              className={"hp-item" + (i === sel ? " sel" : "")}
              onMouseEnter={() => setSel(i)}
              onClick={() => run(e, "run")}
            >
              <span className="hp-cmd">{e.cmd}</span>
              <span className="hp-meta">
                <span className="hp-cwd" title={e.cwd}>
                  {shortCwd(e.cwd)}
                </span>
                <span className="hp-actions">
                  <button
                    title="插入到终端（不执行）"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      run(e, "insert");
                    }}
                  >
                    插入
                  </button>
                </span>
              </span>
            </div>
          ))}
        </div>
        <div className="hp-foot">
          ↵ 执行 · {ALT}↵ 插入 · ↑↓ 选择 · Home/End 首尾 · PgUp/PgDn 翻页 · Esc 关闭
        </div>
      </div>
    </div>
  );
}
