import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { useFocusTrap } from "../lib/useFocusTrap";
import { useMaskDismiss } from "../lib/useMaskDismiss";
import { pushFeedback } from "../lib/feedback";

type Msg = { role: "system" | "user" | "assistant"; content: string };
type AIConfig = { endpoint: string; key: string; model: string };
type BlockInfo = {
  cmd: string;
  exitCode: number | null;
  output: string;
  paneId?: string;
};

const CFG_KEY = "warpkit.ai.v1";
const msgsKey = (paneId: string) => `warpkit.ai.msgs.${paneId}`;

// 关闭面板再打开不该丢对话：按窗格存 sessionStorage，重启即清
function loadMsgs(paneId: string): Msg[] {
  try {
    const raw = sessionStorage.getItem(msgsKey(paneId));
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(
        (m): m is Msg =>
          !!m &&
          typeof m === "object" &&
          ((m as Msg).role === "user" || (m as Msg).role === "assistant") &&
          typeof (m as Msg).content === "string",
      )
      .slice(-40);
  } catch {
    return [];
  }
}
const DEFAULT_CFG: AIConfig = {
  endpoint: "https://api.deepseek.com/v1",
  key: "",
  model: "deepseek-chat",
};

const PRESETS = [
  { id: "deepseek", name: "DeepSeek", endpoint: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { id: "openai", name: "OpenAI", endpoint: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "custom", name: "自定义", endpoint: "", model: "" },
] as const;

function matchPreset(cfg: AIConfig): string {
  const hit = PRESETS.find(
    (p) => p.id !== "custom" && p.endpoint === cfg.endpoint.trim() && p.model === cfg.model.trim(),
  );
  return hit ? hit.id : "custom";
}

function loadCfg(): AIConfig {
  try {
    const raw = localStorage.getItem(CFG_KEY);
    if (!raw) return DEFAULT_CFG;
    const d = JSON.parse(raw) as Record<string, unknown>;
    const pick = (v: unknown, fallback: string) =>
      typeof v === "string" && v.trim() ? v : fallback;
    return {
      endpoint: pick(d.endpoint, DEFAULT_CFG.endpoint),
      key: typeof d.key === "string" ? d.key : "",
      model: pick(d.model, DEFAULT_CFG.model),
    };
  } catch {
    return DEFAULT_CFG;
  }
}

// Tauri invoke 的错误可能是字符串、Error 或结构化对象；直接 String() 会得到 [object Object]
function errorToText(e: unknown): string {
  if (e == null) return "";
  if (typeof e === "string") return e.trim();
  if (e instanceof Error) return (e.message || "").trim();
  try {
    const s = JSON.stringify(e);
    return s && s !== "{}" ? s : String(e).trim();
  } catch {
    return String(e).trim();
  }
}

// 后端错误多为英文/技术态，转成能直接行动的一句话
function humanizeError(e: unknown): string {
  const raw = errorToText(e);
  if (!raw) return "出错了，请重试";
  if (/未配置 API Key/.test(raw)) return raw;
  if (/HTTP 401|HTTP 403|invalid[_ ]?api[_ ]?key|incorrect api key|unauthorized/i.test(raw))
    return "API Key 无效或没有权限（401/403），检查「配置」里的 Key";
  if (/HTTP 404|model.*not.*(found|exist)|no such model/i.test(raw))
    return "接口地址或模型名不对（404），检查「配置」里的 Endpoint 与模型";
  if (/HTTP 429|rate limit/i.test(raw)) return "请求太频繁或额度用尽（429），稍后再试";
  if (/HTTP 5\d\d|internal server error/i.test(raw)) return "服务端出错（5xx），稍后再试";
  if (/timeout|timed out|超时/i.test(raw)) return "连接超时，检查网络或接口地址";
  if (/certificate|tls|ssl/i.test(raw)) return "TLS 证书校验失败，检查接口地址或网络代理";
  if (/ECONNREFUSED/i.test(raw)) return "服务端拒绝连接，检查接口地址与端口";
  if (/error sending request|connect|dns|network/i.test(raw)) return "无法连接服务端，检查网络与接口地址";
  return raw.slice(0, 400);
}

const SYS = `你是终端助手。用户在用 macOS/Linux 终端（zsh）。
- 需要命令时用 \`\`\`sh 代码块输出，命令必须可直接执行、单条主命令；
- 简短说明放在代码块外，不要啰嗦；
- 回答用中文。`;

function splitBlocks(text: string): { kind: "text" | "code"; body: string }[] {
  const out: { kind: "text" | "code"; body: string }[] = [];
  const re = /```(?:sh|bash|zsh|shell)?\n([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ kind: "text", body: text.slice(last, m.index) });
    out.push({ kind: "code", body: m[1].trim() });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", body: text.slice(last) });
  return out;
}

export default function AIPanel({
  onClose,
  paneId,
  cwd,
}: {
  onClose: () => void;
  paneId: string;
  cwd: string | null;
}) {
  const [cfg, setCfg] = useState<AIConfig>(loadCfg);
  const [showCfg, setShowCfg] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>(() => loadMsgs(paneId));
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [agent, setAgent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  // Agent 逐步确认：待批命令 + 本会话自动运行；awaiting 与 ref 双写供按钮三态渲染
  const [pendingStep, setPendingStep] = useState<string | null>(null);
  const [awaiting, setAwaiting] = useState(false);
  const [autoRun, setAutoRun] = useState(false);
  const lastBlock = useRef<BlockInfo | null>(null);
  const agentSteps = useRef(0);
  const dlgRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dlgRef);
  const maskDismiss = useMaskDismiss(onClose);
  const awaitingBlock = useRef(false);
  const awaitTimer = useRef<number | null>(null);
  const msgsRef = useRef<Msg[]>([]);
  const cfgRef = useRef(cfg);
  // generation 令牌：停止/新提问即自增，迟到的流式 delta 与回包一律作废
  const genRef = useRef(0);
  const agentRef = useRef(agent);
  const autoRunRef = useRef(false);
  // 分屏时事件跨窗格到达：记住当前/派发命令的窗格，只认自己那格的块
  const paneIdRef = useRef(paneId);
  const dispatchedPane = useRef<string | null>(null);
  useEffect(() => {
    msgsRef.current = msgs;
    cfgRef.current = cfg;
    agentRef.current = agent;
    paneIdRef.current = paneId;
  });
  const listRef = useRef<HTMLDivElement>(null);

  const clearAwait = () => {
    awaitingBlock.current = false;
    setAwaiting(false);
    if (awaitTimer.current) {
      window.clearTimeout(awaitTimer.current);
      awaitTimer.current = null;
    }
  };
  useEffect(() => clearAwait, []);

  useEffect(() => {
    try {
      localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    } catch {
      // ignore
    }
  }, [cfg]);

  useEffect(() => {
    try {
      sessionStorage.setItem(msgsKey(paneId), JSON.stringify(msgs.slice(-40)));
    } catch {
      // ignore
    }
  }, [msgs, paneId]);

  useEffect(() => {
    const onBlock = (ev: Event) => {
      const d = (ev as CustomEvent).detail as BlockInfo | null;
      if (!d) return;
      if (agent && awaitingBlock.current) {
        // 只认派发命令的那一格，别的分屏窗格完成命令不能顶替结果
        if (d.paneId && dispatchedPane.current && d.paneId !== dispatchedPane.current) return;
        clearAwait();
        lastBlock.current = d;
        const result = `命令：${d.cmd}\n退出码：${d.exitCode ?? "未知"}\n输出：\n\`\`\`\n${d.output.slice(-1500) || "(无输出)"}\n\`\`\``;
        void sendRaw([
          { role: "system", content: SYS },
          ...msgsRef.current,
          { role: "user", content: `执行结果如下，继续下一步；如果任务已达成，直接说明完成，不要再给命令。\n${result}` },
        ]);
        return;
      }
      // 非 Agent 路径：「解释上一条」只看当前窗格的块
      if (d.paneId && d.paneId !== paneIdRef.current) return;
      lastBlock.current = d;
    };
    window.addEventListener("warpkit:block", onBlock);
    return () => window.removeEventListener("warpkit:block", onBlock);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent]);

  useEffect(() => {
    if (!agent) clearAwait();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent]);

  // 流式输出时只在用户贴近底部时跟随，避免打断向上翻阅
  const stickRef = useRef(true);
  useEffect(() => {
    if (!stickRef.current) return;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs, busy]);

  const runCmd = (text: string) => {
    dispatchedPane.current = paneId;
    window.dispatchEvent(
      new CustomEvent("warpkit:cmd", { detail: { paneId, text, run: true } }),
    );
  };
  const insertCmd = (text: string) => {
    window.dispatchEvent(
      new CustomEvent("warpkit:cmd", { detail: { paneId, text, run: false } }),
    );
  };

  const patchCfg = (next: Partial<AIConfig>) => {
    setCfg({ ...cfg, ...next });
    setTestResult(null);
  };

  const callAI = async (
    history: Msg[],
    onDelta?: (delta: string) => void,
  ): Promise<string> => {
    const c = cfgRef.current;
    if (!c.key) throw new Error("未配置 API Key：点右上角「配置」填入即可，终端功能不受影响");
    const onEvent = new Channel<{ delta: string }>();
    onEvent.onmessage = (chunk) => onDelta?.(chunk.delta);
    return invoke<string>("ai_chat", {
      endpoint: c.endpoint,
      key: c.key,
      model: c.model,
      messages: history,
      onEvent,
    });
  };

  const testConn = async () => {
    if (testing) return;
    if (!cfg.key) {
      setTestResult({ ok: false, text: "先填入 API Key" });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      await invoke<string>("ai_chat", {
        endpoint: cfg.endpoint,
        key: cfg.key,
        model: cfg.model,
        messages: [{ role: "user", content: "ping" }],
        onEvent: new Channel<{ delta: string }>(),
      });
      setTestResult({ ok: true, text: "连接正常" });
    } catch (e) {
      setTestResult({ ok: false, text: humanizeError(e).slice(0, 240) });
    } finally {
      setTesting(false);
    }
  };

  // 执行一步 Agent 命令：只有走到这里才计步、才起 45s 等待计时
  function executeStep(cmd: string) {
    setPendingStep(null);
    agentSteps.current += 1;
    awaitingBlock.current = true;
    setAwaiting(true);
    if (awaitTimer.current) window.clearTimeout(awaitTimer.current);
    awaitTimer.current = window.setTimeout(() => {
      awaitingBlock.current = false;
      setAwaiting(false);
      awaitTimer.current = null;
      setErr("等待命令结果超时，Agent 已停止");
      setAgent(false);
    }, 45000);
    runCmd(cmd);
  }

  // 停止：作废当前 generation，迟到的 delta 与回包不再落 UI；Agent 链一并失效
  const stop = () => {
    // 「停止 Agent」只在等待命令结果时出现，此时按 Agent 口径提示
    const stoppedAgent = awaiting;
    genRef.current += 1;
    clearAwait();
    setPendingStep(null);
    setBusy(false);
    setMsgs((prev) => {
      const last = prev[prev.length - 1];
      if (last?.role === "assistant" && !last.content) return prev.slice(0, -1);
      return prev;
    });
    pushFeedback({
      msg: stoppedAgent ? "Agent 已停止" : "已停止生成",
      severity: "info",
    });
  };

  async function sendRaw(history: Msg[], baseMsgs?: Msg[]) {
    const gen = ++genRef.current;
    setBusy(true);
    setErr(null);
    const base = baseMsgs ?? history.filter((m) => m.role !== "system");
    // 先放一条空占位，delta 逐段追加到它上面
    setMsgs([...base, { role: "assistant", content: "" }]);
    stickRef.current = true;
    try {
      const reply = await callAI(history, (delta) => {
        if (gen !== genRef.current) return;
        setMsgs((prev) => {
          const last = prev[prev.length - 1];
          if (!last || last.role !== "assistant") return prev;
          return [...prev.slice(0, -1), { role: "assistant", content: last.content + delta }];
        });
      });
      if (gen !== genRef.current) return;
      setMsgs([...base, { role: "assistant", content: reply }]);
      if (agentRef.current) {
        const blocks = splitBlocks(reply).filter((b) => b.kind === "code");
        if (blocks.length === 0) {
          setAgent(false);
          return;
        }
        if (agentSteps.current >= 6) {
          setAgent(false);
          setErr(`已连续执行 ${agentSteps.current} 步，Agent 自动停止`);
          return;
        }
        // 默认逐步确认；勾了「本会话自动运行」才直接执行
        if (autoRunRef.current) executeStep(blocks[0].body);
        else setPendingStep(blocks[0].body);
      }
    } catch (e) {
      if (gen !== genRef.current) return;
      setMsgs((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === "assistant" && !last.content) return prev.slice(0, -1);
        return prev;
      });
      setErr(humanizeError(e));
      setAgent(false);
    } finally {
      // 被停止或被新提问顶替时，busy 归新流程管，不在这里清
      if (gen === genRef.current) setBusy(false);
    }
  }

  // 输入框提交（无 extra）才清空草稿；快捷动作不清空，别吞用户正在写的字
  const send = (extra?: string, opts?: { clear?: boolean }) => {
    const text = (extra ?? input).trim();
    if (!text || busy) return;
    const ctx = cwd ? `（当前目录：${cwd}）\n` : "";
    const history: Msg[] = [
      { role: "system", content: SYS },
      ...msgs,
      { role: "user", content: ctx + text },
    ];
    // history 里已含本条用户消息（带目录上下文），UI 只保留一份纯文本
    const nextMsgs = [...msgs, { role: "user" as const, content: text }];
    setMsgs(nextMsgs);
    if (opts?.clear ?? extra === undefined) setInput("");
    agentSteps.current = 0;
    // 新提问作废旧链：等待中的命令结果回来也不再续跑，待批命令一并清掉
    clearAwait();
    setPendingStep(null);
    void sendRaw(history, nextMsgs);
  };

  const explainLast = () => {
    const b = lastBlock.current;
    if (!b) {
      setErr("还没有捕获到命令输出");
      return;
    }
    send(
      `解释这条命令的结果：\n命令：${b.cmd}\n退出码：${b.exitCode ?? "未知"}\n输出：\n\`\`\`\n${b.output.slice(-1500)}\n\`\`\`\n如果失败给出修复命令。`,
    );
  };

  // 空内容的 assistant 是流式占位，不渲染成空气泡
  const visible = msgs.filter(
    (m) => m.role !== "system" && !(m.role === "assistant" && !m.content),
  );
  const waiting = busy && visible[visible.length - 1]?.role !== "assistant";

  return (
    <div className="modal-mask" {...maskDismiss}>
      <div
        ref={dlgRef}
        className="modal drawer ai-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="AI 助手"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <span>AI 助手</span>
          <span className="drawer-head-right">
            {msgs.length > 0 && (
              <button
                className="link-btn"
                onClick={() => {
                  setMsgs([]);
                  lastBlock.current = null;
                  setErr(null);
                }}
              >
                清空
              </button>
            )}
            <button
              className="link-btn"
              aria-expanded={showCfg}
              aria-controls="ai-cfg"
              onClick={() => setShowCfg((v) => !v)}
            >
              {showCfg ? "收起配置" : "配置"}
            </button>
            <button className="modal-close" onClick={onClose} title="关闭">
              ×
            </button>
          </span>
        </div>

        {!cfg.key && !showCfg && (
          <div className="ai-hint">
            <span>AI 可选 · 未配置模型</span>
            <button className="link-btn" onClick={() => setShowCfg(true)}>
              去配置
            </button>
          </div>
        )}

        {showCfg && (
          <div className="ai-cfg" id="ai-cfg">
            <label>
              <span>服务商</span>
              <select
                value={matchPreset(cfg)}
                onChange={(e) => {
                  const p = PRESETS.find((x) => x.id === e.target.value);
                  if (p) patchCfg({ endpoint: p.endpoint, model: p.model });
                }}
              >
                {PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>接口地址</span>
              <input
                value={cfg.endpoint}
                spellCheck={false}
                onChange={(e) => patchCfg({ endpoint: e.target.value })}
                placeholder="https://api.deepseek.com/v1"
              />
            </label>
            <label>
              <span>模型</span>
              <input
                value={cfg.model}
                spellCheck={false}
                onChange={(e) => patchCfg({ model: e.target.value })}
              />
            </label>
            <label>
              <span>API Key</span>
              <input
                type="password"
                value={cfg.key}
                onChange={(e) => patchCfg({ key: e.target.value })}
                placeholder="sk-…"
              />
            </label>
            <div className="ai-cfg-actions">
              <button className="btn-ghost sm" disabled={testing} onClick={testConn}>
                {testing ? "测试中…" : "测试连接"}
              </button>
              {testResult && (
                <span className={"ai-test " + (testResult.ok ? "ok" : "bad")}>
                  {testResult.text}
                </span>
              )}
            </div>
          </div>
        )}

        <div
          className="ai-list"
          ref={listRef}
          role="log"
          aria-live="polite"
          aria-label="对话记录"
          onScroll={(e) => {
            const el = e.currentTarget;
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
        >
          {visible.length === 0 && (
            <div className="ai-empty">
              问一句话，或者让它解释上一条命令
            </div>
          )}
          {visible.map((m, i) => (
              <div key={i} className={"ai-msg " + m.role}>
                {m.role === "assistant" ? (
                  splitBlocks(m.content).map((p, j) =>
                    p.kind === "code" ? (
                      <div className="ai-code" key={j}>
                        <pre>{p.body}</pre>
                        <div className="ai-code-actions">
                          <button
                            className="btn-primary sm"
                            aria-label={`运行 ${p.body.split("\n")[0].slice(0, 40)}`}
                            onClick={() => runCmd(p.body)}
                          >
                            运行
                          </button>
                          <button
                            className="btn-ghost sm"
                            aria-label={`插入 ${p.body.split("\n")[0].slice(0, 40)}`}
                            onClick={() => insertCmd(p.body)}
                          >
                            插入
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="ai-text" key={j}>
                        {p.body}
                      </div>
                    ),
                  )
                ) : (
                  <div className="ai-text">{m.content}</div>
                )}
              </div>
            ))}
          {waiting && <div className="ai-busy">思考中…</div>}
          {awaiting && <div className="ai-busy">命令已派发，等待结果…</div>}
          {err && (
            <div className="ai-err" role="alert">
              {err}
            </div>
          )}
        </div>

        {pendingStep && (
          <div className="ai-step" role="group" aria-label="Agent 待执行命令">
            <div className="ai-step-head">
              <span>Agent 准备执行</span>
              <label className="ai-step-auto">
                <input
                  type="checkbox"
                  checked={autoRun}
                  onChange={(e) => {
                    setAutoRun(e.target.checked);
                    autoRunRef.current = e.target.checked;
                  }}
                />
                本会话自动运行
              </label>
            </div>
            <pre>{pendingStep}</pre>
            <div className="ai-step-actions">
              <button
                className="btn-ghost sm"
                onClick={() => {
                  setPendingStep(null);
                  setAgent(false);
                  pushFeedback({ msg: "已跳过，Agent 已停止", severity: "info" });
                }}
              >
                跳过并停止
              </button>
              <button className="btn-primary sm" onClick={() => executeStep(pendingStep)}>
                执行
              </button>
            </div>
          </div>
        )}

        <div className="ai-input-wrap">
          <div className="ai-quick">
            <button
              disabled={busy}
              onClick={() =>
                send(
                  "生成一条命令完成：" + (input || "列出当前目录下最大的 5 个文件"),
                  { clear: true },
                )
              }
            >
              生成命令
            </button>
            <button disabled={busy} onClick={explainLast}>
              解释上一条
            </button>
            <button
              className="ai-agent"
              role="switch"
              aria-checked={agent}
              title="开启后执行 AI 给出的命令并把结果回传，默认每步确认，最多 6 步"
              onClick={() => {
                const next = !agent;
                setAgent(next);
                // 关掉 Agent 即停止后续步骤：等待结果与待批命令都作废
                if (!next) {
                  clearAwait();
                  setPendingStep(null);
                }
              }}
            >
              <span className={"switch sm" + (agent ? " on" : "")}>
                <span className="knob" />
              </span>
              Agent
            </button>
          </div>
          <textarea
            className="ai-input"
            rows={3}
            value={input}
            aria-label="向 AI 提问"
            placeholder="描述你想做的事，例如：找出占用 8080 端口的进程并结束它"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="ai-send-row">
            <span className="set-hint">↵ 发送 · ⇧↵ 换行</span>
            {busy ? (
              <button className="btn-danger" onClick={stop}>
                停止
              </button>
            ) : awaiting ? (
              <button className="btn-ghost" onClick={stop}>
                停止 Agent
              </button>
            ) : (
              <button className="btn-primary" onClick={() => send()}>
                发送
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
