# shell zsh 集成
# 功能：frecency 灰字补全、目录加权、命令块精确标记（OSC 133/7/7790）、
#       历史落盘（⌘R 面板数据源）、首词可执行性高亮、可选 vim 键位。

[[ -o interactive ]] || return 0
[[ -n $__WARPKIT_ZSH_LOADED ]] && return 0
typeset -g __WARPKIT_ZSH_LOADED=1

autoload -Uz add-zle-hook-widget add-zsh-hook
zmodload zsh/parameter 2>/dev/null

typeset -g  __WK_SUGGEST=""
typeset -gi __WK_POS=0
typeset -g  __WK_LASTBUF="__wk_init__"
typeset -g  __WK_STYLE="fg=#5a5a66"
typeset -g  __WK_OK_STYLE="fg=#7fd37f"
typeset -g  __WK_BAD_STYLE="fg=#ff8272"
typeset -gA __WK_FREQ=()     # 命令 -> 出现次数
typeset -gA __WK_RECENT=()   # 命令 -> 最后出现序号（越大越新）

# 目录感知：记录「在某目录执行过某命令」，让同目录习惯优先于全局高频
typeset -g  __WK_STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/warpkit"
typeset -g  __WK_CWD_FILE="$__WK_STATE_DIR/cwd-history.tsv"
typeset -g  __WK_CMD_LOG="$__WK_STATE_DIR/history.tsv"
typeset -g  __WK_CWD_FOR=""   # 已载入命中的目录，PWD 变化时重载
typeset -gA __WK_CWDHIT=()    # 当前目录下：命令 -> 次数
typeset -gi __WK_USE_CWD=1    # 0 可关掉目录加权
typeset -gi __WK_CMD_ACTIVE=0 # preexec 已触发、等待 precmd 收尾

# 权重分层：目录命中 >> 频率 >> 新近度，避免高 freq 全局命令压掉同目录习惯
typeset -gi __WK_W_CWD=1000000000000
typeset -gi __WK_W_FREQ=1000000

__wk_state_ready() {
  [[ -d $__WK_STATE_DIR ]] || mkdir -p -- "$__WK_STATE_DIR" 2>/dev/null
}

# 日志超过 5 万行时按 (目录,命令) 聚合重写，保留累计次数在第三列
__wk_compact_cwdlog() {
  [[ -f $__WK_CWD_FILE ]] || return 0
  local n
  n=$(wc -l < "$__WK_CWD_FILE" 2>/dev/null) || return 0
  (( ${n:-0} > 50000 )) || return 0
  local tmp="$__WK_CWD_FILE.tmp"
  awk -F'\t' -v OFS='\t' '
    { c=$1; m=$2; if (m=="") next; k=($3==""?1:$3); tot[c SUBSEP m]+=k }
    END { for (x in tot) { split(x,a,SUBSEP); print a[1], a[2], tot[x] } }
  ' "$__WK_CWD_FILE" > "$tmp" 2>/dev/null && mv -f -- "$tmp" "$__WK_CWD_FILE"
}

# ⌘R 面板用的原始命令流水（目录、时间、命令），超过 2 万行截半
__wk_trim_cmdlog() {
  local n
  n=$(wc -l < "$__WK_CMD_LOG" 2>/dev/null) || return 0
  (( ${n:-0} > 20000 )) || return 0
  tail -n 10000 "$__WK_CMD_LOG" > "$__WK_CMD_LOG.tmp" 2>/dev/null &&
    mv -f -- "$__WK_CMD_LOG.tmp" "$__WK_CMD_LOG"
}

__wk_load_cwd() {
  (( __WK_USE_CWD )) || return 0
  # 统一物理路径，避免 /tmp 与 /private/tmp 这类符号链接导致 key 不一致
  local cur=${PWD:P}
  [[ $cur == $__WK_CWD_FOR ]] && return 0
  __WK_CWD_FOR=$cur
  __WK_CWDHIT=()
  [[ -f $__WK_CWD_FILE ]] || return 0
  local cwd cmd cnt
  while IFS=$'\t' read -r cwd cmd cnt; do
    [[ $cwd == "$cur" ]] || continue
    [[ -n $cmd ]] || continue
    # 下标记账一律走显式参数展开：(( arr[$x]++ )) 会把键文本当算术式再次求值，
    # 历史里带 $()/反引号的命令会被直接执行（RCE），必须避免
    cnt=${cnt//[^0-9]/}
    __WK_CWDHIT[$cmd]=$(( ${__WK_CWDHIT[$cmd]:-0} + ${cnt:-1} ))
  done < "$__WK_CWD_FILE"
}

__wk_record_cwd() {
  (( __WK_USE_CWD )) || return 0
  local cmd=${1%$'\n'}
  [[ -n $cmd && $cmd != *$'\t'* && $cmd != *$'\n'* ]] || return 0
  __wk_state_ready || return 0
  print -r -- "${PWD:P}"$'\t'"$cmd" >> "$__WK_CWD_FILE" 2>/dev/null
  __WK_CWD_FOR=""   # 失效缓存，下次补全重扫
}

__wk_build() {
  __wk_compact_cwdlog
  local i=0 cmd
  for cmd in "${history[@]}"; do
    (( i++ ))
    [[ -z $cmd || $cmd == *$'\n'* ]] && continue
    (( ${#cmd} < 2 )) && continue
    __WK_FREQ[$cmd]=$(( ${__WK_FREQ[$cmd]:-0} + 1 ))
    __WK_RECENT[$cmd]=$i
  done
  __WK_POS=$i
  __WK_LASTBUF="__wk_init__"
}

__wk_clear_hl() {
  region_highlight=(${region_highlight:#*${__WK_STYLE}})
  region_highlight=(${region_highlight:#*${__WK_OK_STYLE}})
  region_highlight=(${region_highlight:#*${__WK_BAD_STYLE}})
}

__wk_clear() {
  __WK_SUGGEST=""
  POSTDISPLAY=""
  __wk_clear_hl
}

# 首词可执行性高亮：存在的命令绿、不存在红
__wk_hl_first_word() {
  local buf=$BUFFER
  local w=${buf%%[[:space:]]*}
  (( ${#w} < 1 )) && return 0
  local style=""
  if [[ $w == */* ]]; then
    [[ -x ${~w} ]] && style=$__WK_OK_STYLE || style=$__WK_BAD_STYLE
  else
    whence -p -- "$w" >/dev/null 2>&1 && style=$__WK_OK_STYLE || style=$__WK_BAD_STYLE
  fi
  region_highlight+=("0 ${#w} $style")
}

__wk_update() {
  __wk_clear_hl
  __wk_hl_first_word

  local buf=$BUFFER
  [[ $buf == $__WK_LASTBUF ]] && return
  __WK_LASTBUF=$buf

  if (( ${#buf} < 2 )) || [[ $buf == ' '* || $buf == *$'\n'* ]] || (( ${#buf} > 200 )); then
    __WK_SUGGEST=""
    POSTDISPLAY=""
    return
  fi

  __wk_load_cwd
  local cmd best="" bestscore=-1 freq rec score cwdh
  for cmd in ${(k)__WK_FREQ}; do
    [[ $cmd == "$buf"* ]] || continue
    [[ $cmd == "$buf" ]] && continue
    freq=${__WK_FREQ[$cmd]}
    rec=${__WK_RECENT[$cmd]}
    cwdh=0
    (( __WK_USE_CWD )) && cwdh=${__WK_CWDHIT[$cmd]:-0}
    score=$(( cwdh * __WK_W_CWD + freq * __WK_W_FREQ + rec ))
    if (( score > bestscore )); then
      bestscore=$score
      best=$cmd
    fi
  done

  if [[ -n $best ]]; then
    __WK_SUGGEST=$best
    local rest=${best[${#buf}+1,-1]}
    POSTDISPLAY=$rest
    region_highlight+=("${#buf} $(( ${#buf} + ${#rest} )) $__WK_STYLE")
  else
    __WK_SUGGEST=""
    POSTDISPLAY=""
  fi
}

__wk_pre_redraw() { __wk_update }
zle -N __wk_pre_redraw
add-zle-hook-widget line-pre-redraw __wk_pre_redraw

# OSC 透传：tmux 默认吞掉 OSC（命令块/星标/cwd/命令原文都靠它），
# 在 DCS 里把 ESC 双写包一层；allow-passthrough 已在会话里开启
__wk_osc() {
  if [[ -n $TMUX ]]; then
    printf '\ePtmux;\e\e]%s\a\e\\' "$1"
  else
    printf '\e]%s\e\\' "$1"
  fi
}

# 命令结束：$? 必须第一时间捕获；输出 D;code + 提示符 A 标记
__wk_precmd() {
  local code=$?
  if (( __WK_CMD_ACTIVE )); then
    __WK_CMD_ACTIVE=0
    __wk_osc "133;D;$code"
    __wk_trim_cmdlog &!
  fi
  # cwd 可能被命令改变（cd 等），提示符前上报
  __wk_osc "7;file://${HOST:-localhost}${PWD:P}"
  __wk_osc "133;A"
  (( __WK_POS )) || __wk_build
}
precmd_functions=(__wk_precmd $precmd_functions)

# 命令开始：C 标记 + 原样携带命令文本（base64 走自定义 OSC 7790），
# 比屏幕抓取可靠，多行命令也能精确还原
__wk_preexec() {
  __WK_CMD_ACTIVE=1
  local cmd=${1:-}
  local b64
  b64=$(printf '%s' "$cmd" | base64 2>/dev/null | tr -d '\r\n')
  __wk_osc "7790;cmd;$b64"
  __wk_osc "133;C"
}
preexec_functions=(__wk_preexec $preexec_functions)

# 每条新命令立即计入索引，不必等下一次启动；同时落盘给 ⌘R
__wk_addhist() {
  # zshaddhistory 传入的 $1 带尾随换行，先剥掉再判多行
  local cmd=${1%$'\n'}
  [[ -z $cmd || $cmd == *$'\n'* ]] && return 0
  (( ${#cmd} < 2 )) && return 0
  __WK_FREQ[$cmd]=$(( ${__WK_FREQ[$cmd]:-0} + 1 ))
  (( __WK_POS++ ))
  __WK_RECENT[$cmd]=$__WK_POS
  __wk_record_cwd "$cmd"
  if [[ $cmd != *$'\t'* ]]; then
    __wk_state_ready
    print -r -- "${PWD:P}"$'\t'"${EPOCHSECONDS:-0}"$'\t'"$cmd" >> "$__WK_CMD_LOG" 2>/dev/null
  fi
  return 0
}
add-zsh-hook zshaddhistory __wk_addhist

__wk_accept() {
  if [[ -n $__WK_SUGGEST && $CURSOR -eq ${#BUFFER} ]]; then
    BUFFER=$__WK_SUGGEST
    CURSOR=${#BUFFER}
    __WK_LASTBUF="__wk_init__"
    __wk_clear
  else
    zle forward-char
  fi
}
zle -N __wk_accept

if [[ $WARPKIT_KEYMAP == vim ]]; then
  # vi 命令行编辑；插入模式下补全接受键与 emacs 一致
  bindkey -v
  bindkey -M viins '^[[C' __wk_accept
  bindkey -M viins '^[OC' __wk_accept
  bindkey -M viins '^[[F' __wk_accept
  bindkey -M viins '^[OF' __wk_accept
else
  bindkey '^[[C' __wk_accept   # → (normal)
  bindkey '^[OC' __wk_accept   # → (application cursor mode)
  bindkey '^[[F' __wk_accept   # End
  bindkey '^[OF' __wk_accept   # End (application cursor mode)
fi
