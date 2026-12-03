import { useMemo, useRef } from "react";
import { useSettings } from "../lib/settings";
import {
  formatKeys,
  resolveKeys,
  type ActionId,
} from "../lib/keybindings";
import { useFocusTrap } from "../lib/useFocusTrap";
import { useMaskDismiss } from "../lib/useMaskDismiss";

type Row = { keys: string[]; desc: string };

const IS_WIN = navigator.userAgent.includes("Windows");
const MOD = IS_WIN ? "Ctrl" : "⌘";

export default function HelpPanel({ onClose }: { onClose: () => void }) {
  const settings = useSettings();
  const dlgRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dlgRef);
  const maskDismiss = useMaskDismiss(onClose);

  // 键位以设置里的当前绑定为准；未绑定的动作显示占位
  const groups = useMemo(() => {
    const keys = resolveKeys(settings.keybindings);
    const kbd = (id: ActionId): string[] => {
      const b = keys[id];
      return b ? formatKeys(b) : [];
    };
    return [
      {
        title: "终端",
        rows: [
          { keys: kbd("newTab"), desc: "新建终端" },
          { keys: kbd("closeTab"), desc: "关闭终端" },
          { keys: kbd("splitRight"), desc: "左右分屏" },
          { keys: kbd("splitDown"), desc: "上下分屏" },
          { keys: kbd("closePane"), desc: "关闭窗格" },
          { keys: ["分隔条"], desc: "拖拽调整 · 方向键微调 · 双击均分" },
          { keys: ["单击"], desc: "定位光标" },
          { keys: [`${MOD}1–9`], desc: "切换终端" },
          { keys: kbd("renameTab"), desc: "重命名终端" },
          { keys: kbd("search"), desc: "搜索终端" },
          { keys: kbd("find"), desc: "终端内查找" },
          { keys: kbd("findNext"), desc: "查找下一处" },
          { keys: kbd("findPrev"), desc: "查找上一处" },
          { keys: kbd("clear"), desc: "清屏" },
          { keys: ["双击"], desc: "重命名终端" },
          { keys: ["右键"], desc: "终端菜单" },
        ] as Row[],
      },
      {
        title: "面板",
        rows: [
          { keys: kbd("history"), desc: "历史命令" },
          { keys: kbd("ai"), desc: "AI 助手" },
          { keys: kbd("drive"), desc: "工作区" },
          { keys: kbd("settings"), desc: "设置" },
          { keys: kbd("help"), desc: "快捷键帮助" },
          { keys: ["Esc"], desc: "关闭浮层" },
        ] as Row[],
      },
    ];
  }, [settings.keybindings]);

  return (
    <div className="modal-mask" {...maskDismiss}>
      <div
        ref={dlgRef}
        className="modal help-modal"
        role="dialog"
        aria-modal="true"
        aria-label="快捷键"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <span>快捷键</span>
          <button className="modal-close" onClick={onClose} title="关闭">
            ×
          </button>
        </div>
        <div className="modal-body">
          <div className="help-grid">
            {groups.map((g) => (
              <section className="help-group" key={g.title}>
                <div className="set-label">{g.title}</div>
                {g.rows.map((r, i) => (
                  <div className="help-row" key={`${g.title}-${i}`}>
                    <span className="help-keys">
                      {r.keys.length ? (
                        r.keys.map((k) => (
                          <kbd className="kbd" key={k}>
                            {k}
                          </kbd>
                        ))
                      ) : (
                        <span className="help-none">未绑定</span>
                      )}
                    </span>
                    <span className="help-desc">{r.desc}</span>
                  </div>
                ))}
              </section>
            ))}
          </div>
        </div>
        <div className="modal-foot">
          <span className="set-hint">
            快捷键可在「设置 → 快捷键」中重新录制，冲突时自动互换
          </span>
          <button className="btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
