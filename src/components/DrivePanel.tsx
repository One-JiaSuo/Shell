import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useFocusTrap } from "../lib/useFocusTrap";
import { useMaskDismiss } from "../lib/useMaskDismiss";

type EnvVar = { id: string; key: string; value: string; on: boolean };
type Workflow = { id: string; name: string; cmd: string };
type DriveData = { envs: EnvVar[]; workflows: Workflow[] };

const DRIVE_KEY = "warpkit.drive.v1";
const EMPTY: DriveData = { envs: [], workflows: [] };
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

// 列表项稳定 key：删除中间项时输入框与开关状态不会串位；旧数据无 id 时补发
function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function sanitizeDrive(raw: unknown): DriveData {
  const d = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const envs = Array.isArray(d.envs)
    ? d.envs
        .filter((e): e is Record<string, unknown> => !!e && typeof e === "object")
        .map((e) => ({
          id: str(e.id) || uid(),
          key: str(e.key),
          value: str(e.value),
          on: e.on !== false,
        }))
        .filter((e) => e.key !== "")
    : [];
  const workflows = Array.isArray(d.workflows)
    ? d.workflows
        .filter((w): w is Record<string, unknown> => !!w && typeof w === "object")
        .map((w) => ({ id: str(w.id), name: str(w.name), cmd: str(w.cmd) }))
        .filter((w) => w.id !== "" && w.name !== "" && w.cmd !== "")
    : [];
  return { envs, workflows };
}

function loadLocal(): DriveData {
  try {
    const raw = localStorage.getItem(DRIVE_KEY);
    if (!raw) return EMPTY;
    return sanitizeDrive(JSON.parse(raw));
  } catch {
    return EMPTY;
  }
}

function shq(v: string): string {
  return "'" + v.replace(/'/g, "'\\''") + "'";
}

export default function DrivePanel({
  onClose,
  paneId,
}: {
  onClose: () => void;
  paneId: string;
}) {
  const [data, setData] = useState<DriveData>(loadLocal);
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");
  const [wfName, setWfName] = useState("");
  const [wfCmd, setWfCmd] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const saveTimer = useRef<number | null>(null);
  const newValRef = useRef<HTMLInputElement>(null);
  const wfCmdRef = useRef<HTMLTextAreaElement>(null);
  const loadedRef = useRef(false);
  const savedRef = useRef<string | null>(null);
  const dataRef = useRef(data);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  const dlgRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dlgRef);
  const maskDismiss = useMaskDismiss(onClose);

  useEffect(() => {
    invoke<string | null>("drive_load")
      .then((raw) => {
        if (!raw) return;
        try {
          const d = sanitizeDrive(JSON.parse(raw));
          savedRef.current = JSON.stringify(d);
          setData(d);
        } catch {
          setErr("工作区文件已损坏，已恢复为空");
        }
      })
      .catch(() => setErr("读取工作区失败，已恢复为空"))
      .finally(() => {
        loadedRef.current = true;
        if (savedRef.current === null) savedRef.current = JSON.stringify(dataRef.current);
      });
    return () => {
      // 卸载时把未落盘的改动补写一次
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      if (loadedRef.current) {
        const snapshot = JSON.stringify(dataRef.current);
        if (snapshot !== savedRef.current) {
          invoke("drive_save", { content: snapshot }).catch(() => {});
        }
      }
    };
  }, []);

  useEffect(() => {
    const snapshot = JSON.stringify(data);
    try {
      localStorage.setItem(DRIVE_KEY, snapshot);
    } catch {
      // ignore
    }
    if (!loadedRef.current || snapshot === savedRef.current) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      savedRef.current = snapshot;
      invoke("drive_save", { content: snapshot })
        .then(() => setErr((e) => (e === "保存工作区失败" ? null : e)))
        .catch(() => setErr("保存工作区失败"));
    }, 600);
  }, [data]);

  const dispatch = (text: string, run: boolean) => {
    window.dispatchEvent(
      new CustomEvent("warpkit:cmd", { detail: { paneId, text, run } }),
    );
  };

  const activeEnvs = data.envs.filter((e) => e.on && e.key.trim());

  const applyEnvs = () => {
    if (activeEnvs.length === 0) {
      setErr("没有启用的环境变量");
      return;
    }
    const bad = activeEnvs.filter((e) => !ENV_KEY_RE.test(e.key.trim()));
    if (bad.length > 0) {
      setErr(`变量名不合法：${bad.map((e) => e.key.trim() || "(空)").join("、")}`);
      return;
    }
    setErr(null);
    dispatch(
      activeEnvs.map((e) => `export ${e.key.trim()}=${shq(e.value)}`).join("; "),
      true,
    );
    onClose();
  };

  const addEnv = () => {
    const k = newKey.trim();
    if (!k) {
      setErr("先填变量名");
      return;
    }
    if (!ENV_KEY_RE.test(k)) {
      setErr("变量名只能包含字母、数字和下划线，且不能以数字开头");
      return;
    }
    if (data.envs.some((e) => e.key.trim() === k)) {
      setErr(`变量 ${k} 已存在`);
      return;
    }
    setErr(null);
    setData({ ...data, envs: [...data.envs, { id: uid(), key: k, value: newVal, on: true }] });
    setNewKey("");
    setNewVal("");
  };

  const addWorkflow = () => {
    const name = wfName.trim();
    const cmd = wfCmd.trim();
    if (!name || !cmd) return;
    setData({
      ...data,
      workflows: [
        ...data.workflows,
        { id: Date.now().toString(36), name, cmd },
      ],
    });
    setWfName("");
    setWfCmd("");
  };

  return (
    <div className="modal-mask" {...maskDismiss}>
      <div
        ref={dlgRef}
        className="modal drawer drive-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="工作区"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <span>工作区</span>
          <button className="modal-close" onClick={onClose} title="关闭">
            ×
          </button>
        </div>

        <div className="modal-body">
          <section className="set-sec">
            <div className="set-label">环境变量</div>
            {data.envs.length === 0 && (
              <div className="set-hint">还没有环境变量</div>
            )}
            {data.envs.map((e, i) => (
              <div className="drive-env" key={e.id}>
                <button
                  className={"switch sm" + (e.on ? " on" : "")}
                  role="switch"
                  aria-checked={e.on}
                  aria-label={`启用 ${e.key || "环境变量"}`}
                  onClick={() =>
                    setData({
                      ...data,
                      envs: data.envs.map((x, j) => (j === i ? { ...x, on: !x.on } : x)),
                    })
                  }
                >
                  <span className="knob" />
                </button>
                <input
                  className={"set-input drive-k" + (e.key.trim() && !ENV_KEY_RE.test(e.key.trim()) ? " invalid" : "")}
                  value={e.key}
                  spellCheck={false}
                  aria-label="变量名"
                  aria-invalid={!!e.key.trim() && !ENV_KEY_RE.test(e.key.trim())}
                  onChange={(ev) =>
                    setData({
                      ...data,
                      envs: data.envs.map((x, j) =>
                        j === i ? { ...x, key: ev.target.value } : x,
                      ),
                    })
                  }
                />
                <input
                  className="set-input drive-v"
                  value={e.value}
                  spellCheck={false}
                  aria-label="变量值"
                  onChange={(ev) =>
                    setData({
                      ...data,
                      envs: data.envs.map((x, j) =>
                        j === i ? { ...x, value: ev.target.value } : x,
                      ),
                    })
                  }
                />
                <button
                  className="link-btn"
                  title="删除"
                  aria-label={`删除变量 ${e.key || ""}`}
                  onClick={() =>
                    setData({ ...data, envs: data.envs.filter((_, j) => j !== i) })
                  }
                >
                  ×
                </button>
              </div>
            ))}
            <div className="drive-add">
              <input
                className="set-input drive-k"
                placeholder="KEY"
                value={newKey}
                spellCheck={false}
                aria-label="新变量名"
                onChange={(e) => setNewKey(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.key !== "Enter") return;
                  e.preventDefault();
                  // 值还没填就先跳过去，别把空值直接存下
                  if (!newVal.trim() && newValRef.current) newValRef.current.focus();
                  else addEnv();
                }}
              />
              <input
                ref={newValRef}
                className="set-input drive-v"
                placeholder="value"
                value={newVal}
                spellCheck={false}
                aria-label="新变量值"
                onChange={(e) => setNewVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.key !== "Enter") return;
                  e.preventDefault();
                  addEnv();
                }}
              />
              <button className="btn-ghost sm" onClick={addEnv}>
                添加
              </button>
            </div>
            <div className="set-row end">
              <button className="btn-primary sm" onClick={applyEnvs}>
                应用到终端
              </button>
            </div>
          </section>

          <section className="set-sec">
            <div className="set-label">工作流</div>
            {data.workflows.length === 0 && (
              <div className="set-hint">把常用命令存成模板，随时插入终端</div>
            )}
            {data.workflows.map((w) => (
              <div className="drive-wf" key={w.id}>
                <div className="drive-wf-main">
                  <span className="drive-wf-name">{w.name}</span>
                  <span className="drive-wf-cmd" title={w.cmd}>
                    {w.cmd}
                  </span>
                </div>
                <span className="drive-wf-actions">
                  <button
                    className="btn-primary sm"
                    title="插入到终端（不执行）"
                    onClick={() => {
                      dispatch(w.cmd, false);
                      onClose();
                    }}
                  >
                    插入
                  </button>
                  <button
                    className="link-btn"
                    title="删除"
                    aria-label={`删除工作流 ${w.name}`}
                    onClick={() =>
                      setData({
                        ...data,
                        workflows: data.workflows.filter((x) => x.id !== w.id),
                      })
                    }
                  >
                    ×
                  </button>
                </span>
              </div>
            ))}
            <div className="drive-add col">
              <input
                className="set-input"
                placeholder="名称，例如：找大文件"
                value={wfName}
                aria-label="工作流名称"
                onChange={(e) => setWfName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.key !== "Enter") return;
                  e.preventDefault();
                  if (!wfCmd.trim() && wfCmdRef.current) wfCmdRef.current.focus();
                  else addWorkflow();
                }}
              />
              <textarea
                ref={wfCmdRef}
                className="set-input drive-wf-input"
                placeholder="命令，例如：find . -type f -size +100M"
                rows={2}
                spellCheck={false}
                value={wfCmd}
                aria-label="工作流命令"
                onChange={(e) => setWfCmd(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.key !== "Enter") return;
                  if (!e.metaKey && !e.ctrlKey) return;
                  e.preventDefault();
                  addWorkflow();
                }}
              />
              <button className="btn-ghost sm" onClick={addWorkflow}>
                保存工作流
              </button>
            </div>
          </section>

          {err && (
            <div className="ai-err" role="alert">
              {err}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
