# 只引导本窗口启动的交互式 zsh。后续所有启动文件均由 zsh 在原目录中加载。
if [[ -n $TOSHELL_CHANNEL ]]; then
  typeset -g _toshell_channel=$TOSHELL_CHANNEL
  typeset -g _toshell_pause=$TOSHELL_PAUSE_PATH
  typeset -g _toshell_skip=0
  if (( $+TOSHELL_ORIGINAL_ZDOTDIR )); then
    export ZDOTDIR=$TOSHELL_ORIGINAL_ZDOTDIR
  else
    unset ZDOTDIR
  fi
  unset TOSHELL_CHANNEL TOSHELL_ORIGINAL_ZDOTDIR TOSHELL_PAUSE_PATH
  [[ ! -r ${ZDOTDIR-$HOME}/.zshenv ]] || builtin source "${ZDOTDIR-$HOME}/.zshenv"
  if [[ -o interactive && -o zle ]]; then
    _toshell_before() {
      emulate -L zsh
      _toshell_editing=0
      [[ -t 2 ]] || return 0
      builtin printf '\033]777;%s;X\007' "$_toshell_channel" >&2
      [[ -d $_toshell_pause || $_toshell_skip == 1 ]] && return 0
      [[ -n $1 && $1 != ' '* && $1 != *[[:cntrl:]]* && $PWD != *[[:cntrl:]]* && ${#1} -le 4096 ]] || return 0
      builtin printf '\033]777;%s;B%s\t%s\007' "$_toshell_channel" "$PWD" "$1" >&2
    }
    _toshell_prompt() {
      local result=$?
      emulate -L zsh
      _toshell_editing=1
      _toshell_skip=0
      [[ -t 2 ]] || return 0
      [[ -d $_toshell_pause ]] && return 0
      builtin printf '\033]777;%s;D%d\007' "$_toshell_channel" "$result" >&2
    }
    _toshell_line() {
      emulate -L zsh
      [[ -t 2 ]] || return 0
      # 暂停期间只发非空状态。若恢复时已有输入，整条命令都跳过，直到清空或下一次提示符。
      if [[ -z $BUFFER && $CONTEXT == start ]]; then
        _toshell_skip=0
      elif [[ -d $_toshell_pause ]]; then
        _toshell_skip=1
      fi
      if [[ $_toshell_skip == 1 ]]; then
        builtin printf '\033]777;%s;Y\007' "$_toshell_channel" >&2
        return 0
      fi
      if [[ $_toshell_editing == 1 && $CONTEXT == start && -z $RBUFFER && $BUFFER != ' '* && $BUFFER != *[[:cntrl:]]* && ${#BUFFER} -le 1024 && $KEYMAP != vicmd ]]; then
        builtin printf '\033]777;%s;L%s\007' "$_toshell_channel" "$BUFFER" >&2
      elif [[ -n $BUFFER || $CONTEXT == cont ]]; then
        builtin printf '\033]777;%s;Y\007' "$_toshell_channel" >&2
      else
        builtin printf '\033]777;%s;X\007' "$_toshell_channel" >&2
      fi
    }
    _toshell_finish() {
      [[ -t 2 ]] || return 0
      builtin printf '\033]777;%s;X\007' "$_toshell_channel" >&2
    }
    _toshell_init() {
      emulate -L zsh
      precmd_functions=( _toshell_prompt ${precmd_functions:#_toshell_init} )
      preexec_functions+=( _toshell_before )
      autoload -Uz add-zle-hook-widget
      add-zle-hook-widget line-init _toshell_line
      add-zle-hook-widget line-pre-redraw _toshell_line
      add-zle-hook-widget line-finish _toshell_finish
      _toshell_prompt
    }
    typeset -ga precmd_functions
    precmd_functions+=( _toshell_init )
  fi
fi
