import { useEffect, useId, useRef, useState } from "react";
import {
  getPendingConfirm,
  resolveConfirm,
  subscribeConfirm,
  type ConfirmOptions,
} from "../lib/confirm";

export default function ConfirmDialog() {
  const [opts, setOpts] = useState<ConfirmOptions | null>(getPendingConfirm);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => subscribeConfirm(() => setOpts(getPendingConfirm())), []);

  useEffect(() => {
    if (opts) cancelRef.current?.focus();
  }, [opts]);

  // Enter 与 Esc 一律取消，危险动作只认鼠标点击，防手滑回车杀进程
  useEffect(() => {
    if (!opts) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" && e.key !== "Enter") return;
      e.preventDefault();
      e.stopPropagation();
      resolveConfirm(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [opts]);

  if (!opts) return null;
  return (
    <div className="modal-mask confirm-mask">
      <div
        className="modal confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <h3 className="confirm-title" id={titleId}>
          {opts.title}
        </h3>
        {opts.lines && opts.lines.length > 0 && (
          <div className="confirm-lines">
            {opts.lines.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>
        )}
        {opts.detail && <pre className="confirm-detail">{opts.detail}</pre>}
        <div className="confirm-actions">
          <button
            ref={cancelRef}
            className="btn-ghost"
            onClick={() => resolveConfirm(false)}
          >
            {opts.cancelLabel ?? "取消"}
          </button>
          <button className="btn-danger" onClick={() => resolveConfirm(true)}>
            {opts.dangerLabel ?? "确定"}
          </button>
        </div>
      </div>
    </div>
  );
}
