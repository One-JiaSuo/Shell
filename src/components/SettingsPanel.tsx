import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import {
  DEFAULT_SETTINGS,
  FONT_CHOICES,
  HEX_COLOR_RE,
  TEXT_COLORS,
  THEMES,
  getSettings,
  setSettings,
  useSettings,
  type Settings,
  type ThemeId,
} from "../lib/settings";
import {
  ACTIONS,
  DEFAULT_KEYS,
  eventToBinding,
  formatKeys,
  resolveKeys,
  setRecordingMode,
  type ActionDef,
  type ActionId,
} from "../lib/keybindings";
import { pushFeedback } from "../lib/feedback";
import { confirmAction } from "../lib/confirm";
import { useFocusTrap } from "../lib/useFocusTrap";
import { useMaskDismiss } from "../lib/useMaskDismiss";

const THEME_ORDER: ThemeId[] = ["warp", "graphite", "midnight", "daylight"];

// 搜索设置项时匹配的关键词；键名与各 section 一一对应
const SEARCH_KEYS = {
  theme: ["主题", "外观", "配色", "theme"],
  bgOpacity: ["透明度", "背景", "透明", "opacity"],
  fontSize: ["字号", "字体大小", "fontsize"],
  lineHeight: ["行高", "行距", "lineheight"],
  fontFamily: ["字体", "fontfamily"],
  renderer: ["渲染", "渲染器", "gpu", "webgl", "兼容", "renderer"],
  textColor: ["文字颜色", "字体颜色", "前景色", "颜色", "color"],
  cursor: ["光标", "cursor", "竖线", "方块", "下划线", "闪烁", "blink"],
  scrollback: ["回看", "历史", "scrollback", "行数"],
  sessionGuard: ["会话", "守护", "重连", "恢复", "tmux", "guard"],
  keymap: ["键位", "keymap", "emacs", "vi"],
  keybindings: ["快捷键", "绑定", "组合键", "冲突", "keybinding", "shortcut"],
  rightClick: ["右键", "菜单", "粘贴", "复制", "rightclick"],
  copyOnSelect: ["选中即复制", "划选", "copyonselect"],
  trimCopy: ["复制", "行尾", "空白", "trim"],
  modifierLinks: ["链接", "link", "command"],
  pasteConfirm: ["粘贴", "多行", "paste", "确认"],
  about: ["关于", "版本", "about", "version"],
} as const;

type SearchKey = keyof typeof SEARCH_KEYS;

// 等宽字体宽度相同，测宽分不出装没装；用单字体名的像素比对：
// 缺失字体整体回退 sans-serif，渲染结果一致即未安装
function detectFonts(families: string[]): Record<string, boolean> {
  const text = "Shell 代码 0123 @#$%";
  const render = (font: string): string => {
    const c = document.createElement("canvas");
    c.width = 360;
    c.height = 64;
    const ctx = c.getContext("2d");
    if (!ctx) return "";
    ctx.font = `40px ${font}`;
    ctx.textBaseline = "top";
    ctx.fillStyle = "#fff";
    ctx.fillText(text, 4, 4);
    return c.toDataURL();
  };
  const base = render("sans-serif");
  const out: Record<string, boolean> = {};
  for (const f of families) out[f] = render(`"${f}"`) !== base;
  return out;
}

type Hsv = { h: number; s: number; v: number };

// HSV→hex 的紧凑写法：k 为色相分段，f(5)/f(3)/f(1) 依次是 R/G/B
function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number): string => {
    const k = (n + h / 60) % 6;
    const x = v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    return Math.round(x * 255).toString(16).padStart(2, "0");
  };
  return "#" + f(5) + f(3) + f(1);
}

function hexToHsv(hex: string): Hsv {
  let hx = hex.replace("#", "");
  if (hx.length === 3) hx = hx.split("").map((c) => c + c).join("");
  if (hx.length !== 6) return { h: 0, s: 0, v: 1 };
  const r = Number.parseInt(hx.slice(0, 2), 16) / 255;
  const g = Number.parseInt(hx.slice(2, 4), 16) / 255;
  const b = Number.parseInt(hx.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return { h: 0, s: 0, v: max };
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s: d / max, v: max };
}

// 「恢复默认」前把真正会变的项列出来，避免一键重置后不知道改了什么
function showFont(family: string): string {
  if (!family) return "系统默认";
  const hit = FONT_CHOICES.find((f) => f.family === family || f.stack === family);
  if (hit) return hit.family ? hit.label : "系统默认";
  return family.split(",")[0].replace(/["']/g, "").trim();
}

const onOff = (v: boolean) => (v ? "开" : "关");
const CURSOR_LABEL: Record<Settings["cursorStyle"], string> = {
  bar: "竖线",
  block: "方块",
  underline: "下划线",
};
const RIGHT_CLICK_LABEL: Record<Settings["rightClick"], string> = {
  menu: "菜单",
  paste: "粘贴",
  copy: "复制",
};

function describeChanges(s: Settings): string[] {
  const d = DEFAULT_SETTINGS;
  const rows: [string, string, string][] = [
    ["主题", THEMES[s.theme].name, THEMES[d.theme].name],
    ["窗口不透明度", `${Math.round(s.bgOpacity * 100)}%`, `${Math.round(d.bgOpacity * 100)}%`],
    ["字号", `${s.fontSize}px`, `${d.fontSize}px`],
    ["字体", showFont(s.fontFamily), showFont(d.fontFamily)],
    [
      "渲染器",
      s.renderer === "webgl" ? "WebGL" : "DOM",
      d.renderer === "webgl" ? "WebGL" : "DOM",
    ],
    ["文字颜色", s.textColor || "跟随主题", d.textColor || "跟随主题"],
    ["光标形状", CURSOR_LABEL[s.cursorStyle], CURSOR_LABEL[d.cursorStyle]],
    ["光标闪烁", onOff(s.cursorBlink), onOff(d.cursorBlink)],
    ["行高", String(s.lineHeight), String(d.lineHeight)],
    ["回看行数", String(s.scrollback), String(d.scrollback)],
    ["键位习惯", s.keymap, d.keymap],
    ["右键行为", RIGHT_CLICK_LABEL[s.rightClick], RIGHT_CLICK_LABEL[d.rightClick]],
    ["选中即复制", onOff(s.copyOnSelect), onOff(d.copyOnSelect)],
    ["复制时去掉行尾空白", onOff(s.trimCopy), onOff(d.trimCopy)],
    ["链接需按住 ⌘", onOff(s.modifierLinks), onOff(d.modifierLinks)],
    ["多行粘贴确认", onOff(s.confirmMultilinePaste), onOff(d.confirmMultilinePaste)],
    ["会话守护", onOff(s.sessionGuard), onOff(d.sessionGuard)],
  ];
  const out = rows
    .filter(([, cur, def]) => cur !== def)
    .map(([label, cur, def]) => `${label}：${cur} → ${def}`);
  const customKeys = Object.entries(s.keybindings).filter(
    ([id, value]) => value !== DEFAULT_KEYS[id as ActionId],
  ).length;
  if (customKeys > 0) out.push(`快捷键：${customKeys} 项自定义 → 系统默认`);
  return out;
}

export default function SettingsPanel({ onClose }: { onClose: () => void }) {
  const s = useSettings();
  // hex 输入框用本地草稿，允许输到一半（#ab 不合法但别回弹）；失焦后回读设置值
  const [hexEdit, setHexEdit] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState("0.1.0");
  // 一键重置后给个「已恢复」回执：否则除了主题外其余设置变化不明显，像没生效
  const [restored, setRestored] = useState(false);
  const restoreTimer = useRef<number | null>(null);
  // 有差异才允许点「恢复默认」，并按实际差异列清单
  const changes = useMemo(() => describeChanges(s), [s]);
  const dlgRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dlgRef);
  const maskDismiss = useMaskDismiss(onClose);

  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);

  useEffect(
    () => () => {
      if (restoreTimer.current) window.clearTimeout(restoreTimer.current);
    },
    [],
  );

  const restoreDefaults = async () => {
    // 用点击瞬间的最新快照，避免渲染期间的其他改动漏进清单
    const changed = describeChanges(getSettings());
    if (changed.length === 0) return;
    const shown = changed.slice(0, 6);
    const more = changed.length - shown.length;
    const ok = await confirmAction({
      title: "恢复默认设置？",
      lines: [
        `将重置 ${changed.length} 项：`,
        ...shown,
        ...(more > 0 ? [`…另有 ${more} 项`] : []),
      ],
      dangerLabel: "恢复默认",
    });
    if (!ok) return;
    setSettings(DEFAULT_SETTINGS);
    setRestored(true);
    if (restoreTimer.current) window.clearTimeout(restoreTimer.current);
    restoreTimer.current = window.setTimeout(() => {
      restoreTimer.current = null;
      setRestored(false);
    }, 1400);
  };

  const [recording, setRecording] = useState<ActionId | null>(null);
  const [recErr, setRecErr] = useState<string | null>(null);
  const keys = resolveKeys(s.keybindings);

  // 批量写入绑定：等于默认值就从 overrides 中删除；空串表示显式解绑
  const applyBindings = useCallback((pairs: [ActionId, string][]) => {
    // 从 store 取最新值，避免连续操作拿着同一份旧快照互相覆盖
    const next = { ...getSettings().keybindings };
    for (const [id, value] of pairs) {
      // 空串是「显式解绑」，必须落盘；只有回到默认值才删覆盖项
      if (value === DEFAULT_KEYS[id]) delete next[id];
      else next[id] = value;
    }
    setSettings({ keybindings: next });
    setRecErr(null);
  }, []);

  const setBinding = useCallback(
    (id: ActionId, value: string) => applyBindings([[id, value]]),
    [applyBindings],
  );

  // 录制时接管 window 捕获阶段；全局分发靠 setRecordingMode 让路
  useEffect(() => {
    if (recording === null) return;
    setRecordingMode(true);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecording(null);
        setRecErr(null);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        setBinding(recording, "");
        setRecording(null);
        return;
      }
      const b = eventToBinding(e);
      if (!b) {
        setRecErr("需配合 ⌘ / Ctrl / ⌥ 等修饰键（F1–F12 除外）");
        return;
      }
      if (/^mod\+[1-9]$/.test(b)) {
        setRecErr("⌘1–9 固定用于切换标签，请换一组");
        return;
      }
      // 已占用则把旧绑定换给对方，避免两个动作并存同一组合键
      const cur = resolveKeys(getSettings().keybindings);
      const holder = ACTIONS.find((a) => a.id !== recording && cur[a.id] === b);
      if (holder) {
        const prev = cur[recording] === b ? "" : (cur[recording] ?? "");
        applyBindings([
          [holder.id, prev],
          [recording, b],
        ]);
        pushFeedback({
          msg: prev
            ? `已与「${holder.label}」互换快捷键`
            : `「${holder.label}」已解绑，快捷键转给本动作`,
        });
      } else {
        applyBindings([[recording, b]]);
      }
      setRecording(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      setRecordingMode(false);
    };
  }, [recording, applyBindings, setBinding]);

  // 同一组合键被多个动作占用时行内标红提示（按动作表顺序先者生效）
  const holders = new Map<string, ActionId[]>();
  for (const a of ACTIONS) {
    const b = keys[a.id];
    if (!b) continue;
    const arr = holders.get(b) ?? [];
    arr.push(a.id);
    holders.set(b, arr);
  }
  const conflictOf = (id: ActionId): ActionDef | null => {
    const b = keys[id];
    if (!b) return null;
    const others = (holders.get(b) ?? []).filter((x) => x !== id);
    if (!others.length) return null;
    return ACTIONS.find((a) => a.id === others[0]) ?? null;
  };

  const fontOk = useMemo(
    () => detectFonts(FONT_CHOICES.filter((f) => f.family).map((f) => f.family)),
    [],
  );

  const themeFg = THEMES[s.theme].theme.foreground;
  const activeText = s.textColor.toLowerCase();

  // 色域盘内部状态；拖动时保留色相，避免拉到纯白/纯黑后色相丢失
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(s.textColor || themeFg));
  const svRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<"sv" | "hue" | null>(null);
  const currentHex = hsvToHex(hsv);

  const applySv = (clientX: number, clientY: number) => {
    const el = svRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const ns = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    const nv = 1 - Math.min(1, Math.max(0, (clientY - r.top) / r.height));
    const next = { h: hsv.h, s: ns, v: nv };
    setHsv(next);
    setSettings({ textColor: hsvToHex(next) });
  };

  const applyHue = (clientY: number) => {
    const el = hueRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const nh = Math.min(0.999, Math.max(0, (clientY - r.top) / r.height)) * 360;
    const next = { ...hsv, h: nh };
    setHsv(next);
    setSettings({ textColor: hsvToHex(next) });
  };

  // 色板/hex/跟随主题统一走这里，同步色域盘位置；空值回落到主题前景色
  const pickColor = (value: string) => {
    setSettings({ textColor: value });
    setHsv(hexToHsv(value || themeFg));
  };

  const q = query.trim().toLowerCase();
  const vis = (k: SearchKey) => !q || SEARCH_KEYS[k].some((s) => s.includes(q));
  const anyVis = (Object.keys(SEARCH_KEYS) as SearchKey[]).some(vis);

  return (
    <div className="modal-mask" {...maskDismiss}>
      <div
        ref={dlgRef}
        className="modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <span>设置</span>
          <button className="modal-close" onClick={onClose} title="关闭">
            ×
          </button>
        </div>

        <div className="set-search">
          <input
            className="set-input"
            placeholder="搜索设置项…"
            aria-label="搜索设置项"
            value={query}
            spellCheck={false}
            autoFocus
            data-esc-consumer={query ? "" : undefined}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
          />
        </div>

        <div className="modal-body">
          {!anyVis && <div className="set-empty">没有匹配的设置项</div>}
          {vis("theme") && (
          <section className="set-sec">
            <div className="set-label">主题</div>
            <div className="theme-grid">
              {THEME_ORDER.map((id) => (
                <button
                  key={id}
                  className={"theme-card" + (s.theme === id ? " active" : "")}
                  aria-pressed={s.theme === id}
                  onClick={() => {
                    setSettings({ theme: id });
                    // 文字颜色跟随主题时，色域盘同步到新主题前景色
                    if (s.textColor === "") setHsv(hexToHsv(THEMES[id].theme.foreground));
                  }}
                >
                  <span
                    className="theme-swatch"
                    style={{
                      background: THEMES[id].theme.background,
                      color: THEMES[id].theme.foreground,
                      borderColor: THEMES[id].theme.selectionBackground,
                    }}
                  >
                    <span style={{ color: THEMES[id].theme.green }}>$</span> ls
                  </span>
                  <span className="theme-name">{THEMES[id].name}</span>
                </button>
              ))}
            </div>
          </section>
          )}

          {vis("bgOpacity") && (
          <section className="set-sec">
            <div className="set-label">背景透明度</div>
            <div className="set-row">
              <input
                type="range"
                min={70}
                max={100}
                step={1}
                value={Math.round(s.bgOpacity * 100)}
                aria-label="背景透明度"
                onChange={(e) => setSettings({ bgOpacity: Number(e.target.value) / 100 })}
              />
              <span className="set-value">{Math.round(s.bgOpacity * 100)}%</span>
            </div>
            <div className="set-hint">低于 100% 时窗口透出桌面；终端底色跟随主题</div>
          </section>
          )}

          {vis("fontSize") && (
          <section className="set-sec">
            <div className="set-label">字号</div>
            <div className="set-row">
              <input
                type="range"
                min={10}
                max={22}
                step={1}
                value={s.fontSize}
                aria-label="字号"
                onChange={(e) => setSettings({ fontSize: Number(e.target.value) })}
              />
              <span className="set-value">{s.fontSize}px</span>
            </div>
          </section>
          )}

          {vis("lineHeight") && (
          <section className="set-sec">
            <div className="set-label">行高</div>
            <div className="set-row">
              <input
                type="range"
                min={1}
                max={1.6}
                step={0.05}
                value={s.lineHeight}
                aria-label="行高"
                onChange={(e) => setSettings({ lineHeight: Number(e.target.value) })}
              />
              <span className="set-value">{Math.round(s.lineHeight * 100)}%</span>
            </div>
          </section>
          )}

          {vis("fontFamily") && (
          <section className="set-sec">
            <div className="set-label">字体</div>
            <div className="font-grid">
              {FONT_CHOICES.map((f) => {
                const active = s.fontFamily === f.stack;
                const missing = f.family !== "" && !fontOk[f.family];
                return (
                  <button
                    key={f.label}
                    className={"font-card" + (active ? " active" : "")}
                    aria-pressed={active}
                    onClick={() => setSettings({ fontFamily: f.stack })}
                  >
                    <span className="font-sample" style={{ fontFamily: f.stack }}>
                      Aa 代码 0123
                    </span>
                    <span className="font-name">
                      {f.label}
                      {missing && <span className="font-missing"> · 未安装</span>}
                    </span>
                  </button>
                );
              })}
            </div>
            <input
              className="set-input"
              value={s.fontFamily}
              spellCheck={false}
              aria-label="终端字体栈"
              onChange={(e) => setSettings({ fontFamily: e.target.value })}
            />
            <div className="set-hint">
              点选预设，或在输入框直接填写字体栈（逗号分隔，从前往后退回）
            </div>
          </section>
          )}

          {vis("renderer") && (
          <section className="set-sec">
            <div className="set-label">渲染引擎</div>
            <div className="seg">
              {(
                [
                  ["webgl", "GPU 加速"],
                  ["dom", "兼容渲染"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  className={"seg-btn" + (s.renderer === v ? " active" : "")}
                  aria-pressed={s.renderer === v}
                  onClick={() => setSettings({ renderer: v })}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="set-hint">
              GPU 加速更流畅；若字符出现错位、重影或残影，切到兼容渲染
            </div>
          </section>
          )}

          {vis("textColor") && (
          <section className="set-sec">
            <div className="set-label">文字颜色</div>
            <div className="swatch-row">
              <button
                className={"swatch swatch-auto" + (s.textColor === "" ? " active" : "")}
                aria-pressed={s.textColor === ""}
                onClick={() => pickColor("")}
                title={"跟随主题（" + themeFg + "）"}
              >
                跟随主题
              </button>
              {TEXT_COLORS.map((c) => (
                <button
                  key={c.value}
                  className={"swatch" + (activeText === c.value ? " active" : "")}
                  style={{ background: c.value }}
                  aria-pressed={activeText === c.value}
                  aria-label={c.label}
                  title={c.label + " " + c.value}
                  onClick={() => pickColor(c.value)}
                />
              ))}
            </div>
            <div className="picker">
              <div
                ref={svRef}
                className="sv-plane"
                role="slider"
                aria-label="饱和度与亮度"
                aria-valuetext={currentHex}
                style={{
                  background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, rgba(255,255,255,0)), hsl(${hsv.h}, 100%, 50%)`,
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  dragRef.current = "sv";
                  applySv(e.clientX, e.clientY);
                }}
                onPointerMove={(e) => {
                  if (dragRef.current === "sv") applySv(e.clientX, e.clientY);
                }}
                onPointerUp={(e) => {
                  dragRef.current = null;
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }}
                onPointerCancel={() => {
                  dragRef.current = null;
                }}
              >
                <span
                  className="sv-thumb"
                  style={{
                    left: `${hsv.s * 100}%`,
                    top: `${(1 - hsv.v) * 100}%`,
                    background: currentHex,
                  }}
                />
              </div>
              <div
                ref={hueRef}
                className="hue-bar"
                role="slider"
                aria-label="色相"
                aria-valuemin={0}
                aria-valuemax={360}
                aria-valuenow={Math.round(hsv.h)}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  dragRef.current = "hue";
                  applyHue(e.clientY);
                }}
                onPointerMove={(e) => {
                  if (dragRef.current === "hue") applyHue(e.clientY);
                }}
                onPointerUp={(e) => {
                  dragRef.current = null;
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }}
                onPointerCancel={() => {
                  dragRef.current = null;
                }}
              >
                <span className="hue-thumb" style={{ top: `${(hsv.h / 360) * 100}%` }} />
              </div>
            </div>
            <div className="set-row">
              <span
                className="color-preview"
                style={{ background: currentHex }}
                aria-hidden="true"
              />
              <input
                className="set-input"
                value={hexEdit ?? s.textColor}
                spellCheck={false}
                placeholder={themeFg + "（跟随主题）"}
                aria-label="文字颜色 hex"
                onChange={(e) => {
                  const v = e.target.value.trim();
                  setHexEdit(e.target.value);
                  if (v === "") pickColor("");
                  else if (HEX_COLOR_RE.test(v)) pickColor(v);
                }}
                onBlur={() => setHexEdit(null)}
              />
            </div>
            <div className="set-hint">默认跟随主题；拖色域方块调饱和度/亮度，拖右侧色相条换色，也可输入 hex</div>
          </section>
          )}

          {vis("cursor") && (
          <section className="set-sec">
            <div className="set-label">光标</div>
            <div className="seg">
              {(
                [
                  ["bar", "竖线"],
                  ["block", "方块"],
                  ["underline", "下划线"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  className={"seg-btn" + (s.cursorStyle === v ? " active" : "")}
                  aria-pressed={s.cursorStyle === v}
                  onClick={() => setSettings({ cursorStyle: v })}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="set-row between">
              <div className="set-label">光标闪烁</div>
              <button
                className={"switch" + (s.cursorBlink ? " on" : "")}
                role="switch"
                aria-checked={s.cursorBlink}
                aria-label="光标闪烁"
                onClick={() => setSettings({ cursorBlink: !s.cursorBlink })}
                title={s.cursorBlink ? "已开启" : "已关闭"}
              >
                <span className="knob" />
              </button>
            </div>
          </section>
          )}

          {vis("scrollback") && (
          <section className="set-sec">
            <div className="set-label">回看行数</div>
            <div className="seg">
              {(
                [
                  [1000, "1 千"],
                  [5000, "5 千"],
                  [10000, "1 万"],
                  [50000, "5 万"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  className={"seg-btn" + (s.scrollback === v ? " active" : "")}
                  aria-pressed={s.scrollback === v}
                  onClick={() => setSettings({ scrollback: v })}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="set-hint">可向上滚动的历史行数，越大越占内存</div>
          </section>
          )}

          {vis("sessionGuard") && (
          <section className="set-sec">
            <div className="set-row between">
              <div>
                <div className="set-label">会话守护</div>
                <div className="set-hint">应用重启或改代码后，窗格里的命令还活着</div>
                <div className="set-hint">改动对之后新建的窗格生效</div>
              </div>
              <button
                className={"switch" + (s.sessionGuard ? " on" : "")}
                role="switch"
                aria-checked={s.sessionGuard}
                aria-label="会话守护"
                onClick={() => setSettings({ sessionGuard: !s.sessionGuard })}
                title={s.sessionGuard ? "已开启" : "已关闭"}
              >
                <span className="knob" />
              </button>
            </div>
          </section>
          )}

          {vis("keymap") && (
          <section className="set-sec">
            <div className="set-label">键位</div>
            <div className="seg">
              {(
                [
                  ["emacs", "Emacs"],
                  ["vim", "Vi"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  className={"seg-btn" + (s.keymap === v ? " active" : "")}
                  aria-pressed={s.keymap === v}
                  onClick={() => setSettings({ keymap: v })}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="set-hint">键位在新开的终端生效</div>
          </section>
          )}

          {vis("keybindings") && (
          <section className="set-sec">
            <div className="set-label">快捷键</div>
            <div className="kb-grid">
              {ACTIONS.map((a) => {
                const b = keys[a.id];
                const isRec = recording === a.id;
                const changed = s.keybindings[a.id] !== undefined;
                const dup = conflictOf(a.id);
                return (
                  <div className="kb-row" key={a.id}>
                    <span className="kb-label">{a.label}</span>
                    <span className="kb-side">
                      <button
                        className={
                          "kb-chip" +
                          (isRec ? " recording" : "") +
                          (dup ? " conflict" : "")
                        }
                        aria-label={`修改 ${a.label} 的快捷键`}
                        title={
                          isRec
                            ? "按下组合键；Backspace 解绑，Esc 取消"
                            : dup
                              ? `与「${dup.label}」冲突，点击重新录制`
                              : "点击重新录制"
                        }
                        onClick={() => {
                          setRecErr(null);
                          setRecording(isRec ? null : a.id);
                        }}
                      >
                        {isRec ? (
                          <span className="kb-rec">按下按键…</span>
                        ) : b ? (
                          formatKeys(b).map((k, i) => (
                            <kbd className="kbd" key={i}>
                              {k}
                            </kbd>
                          ))
                        ) : (
                          <span className="kb-empty">未绑定</span>
                        )}
                      </button>
                      {changed && (
                        <button
                          className="link-btn kb-reset"
                          title="恢复默认"
                          aria-label={`恢复 ${a.label} 的默认快捷键`}
                          onClick={() => setBinding(a.id, DEFAULT_KEYS[a.id])}
                        >
                          ↺
                        </button>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
            {recErr && <div className="set-hint kb-err">{recErr}</div>}
            <div className="set-hint">
              点击按键重新录制，录制时 Backspace 解绑；录制到已占用的组合键会与对方互换；⌘1–9 切换标签固定保留
            </div>
          </section>
          )}

          {vis("rightClick") && (
          <section className="set-sec">
            <div className="set-label">右键</div>
            <div className="seg">
              {(
                [
                  ["menu", "菜单"],
                  ["paste", "粘贴"],
                  ["copy", "复制"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  className={"seg-btn" + (s.rightClick === v ? " active" : "")}
                  aria-pressed={s.rightClick === v}
                  onClick={() => setSettings({ rightClick: v })}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="set-hint">选「粘贴」或「复制」后右键直接执行，不再弹菜单</div>
          </section>
          )}

          {vis("copyOnSelect") && (
          <section className="set-sec">
            <div className="set-row between">
              <div>
                <div className="set-label">选中即复制</div>
                <div className="set-hint">划选文字松开鼠标就写入剪贴板</div>
              </div>
              <button
                className={"switch" + (s.copyOnSelect ? " on" : "")}
                role="switch"
                aria-checked={s.copyOnSelect}
                aria-label="选中即复制"
                onClick={() => setSettings({ copyOnSelect: !s.copyOnSelect })}
                title={s.copyOnSelect ? "已开启" : "已关闭"}
              >
                <span className="knob" />
              </button>
            </div>
          </section>
          )}

          {vis("trimCopy") && (
          <section className="set-sec">
            <div className="set-row between">
              <div>
                <div className="set-label">复制时去掉行尾空白</div>
                <div className="set-hint">终端输出常带对齐用的尾随空格，复制时清理</div>
              </div>
              <button
                className={"switch" + (s.trimCopy ? " on" : "")}
                role="switch"
                aria-checked={s.trimCopy}
                aria-label="复制时去掉行尾空白"
                onClick={() => setSettings({ trimCopy: !s.trimCopy })}
                title={s.trimCopy ? "已开启" : "已关闭"}
              >
                <span className="knob" />
              </button>
            </div>
          </section>
          )}

          {vis("modifierLinks") && (
          <section className="set-sec">
            <div className="set-row between">
              <div>
                <div className="set-label">链接需按住 ⌘</div>
                <div className="set-hint">按住 ⌘ 单击才用浏览器打开，平时点一下不会误跳</div>
              </div>
              <button
                className={"switch" + (s.modifierLinks ? " on" : "")}
                role="switch"
                aria-checked={s.modifierLinks}
                aria-label="链接需按住 Command"
                onClick={() => setSettings({ modifierLinks: !s.modifierLinks })}
                title={s.modifierLinks ? "已开启" : "已关闭"}
              >
                <span className="knob" />
              </button>
            </div>
          </section>
          )}

          {vis("pasteConfirm") && (
          <section className="set-sec">
            <div className="set-row between">
              <div>
                <div className="set-label">多行粘贴确认</div>
                <div className="set-hint">粘贴含换行的内容时先确认</div>
              </div>
              <button
                className={"switch" + (s.confirmMultilinePaste ? " on" : "")}
                role="switch"
                aria-checked={s.confirmMultilinePaste}
                aria-label="多行粘贴确认"
                onClick={() => setSettings({ confirmMultilinePaste: !s.confirmMultilinePaste })}
                title={s.confirmMultilinePaste ? "已开启" : "已关闭"}
              >
                <span className="knob" />
              </button>
            </div>
          </section>
          )}

          {vis("about") && (
          <section className="set-sec set-about">
            <div className="set-label">关于</div>
            <div className="set-about-line">Shell v{version} · MIT 开源 · 无账户 · 无遥测</div>
            <div className="set-hint">命令历史存于 ~/.local/state/warpkit/，其余配置仅在本机</div>
          </section>
          )}
        </div>

        <div className="modal-foot">
          <button
            className="btn-ghost"
            disabled={restored || changes.length === 0}
            onClick={restoreDefaults}
            title={changes.length === 0 ? "当前已是默认设置" : undefined}
          >
            {restored ? "已恢复" : "恢复默认"}
          </button>
          <button className="btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
