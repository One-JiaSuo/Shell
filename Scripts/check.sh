#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
swift run --disable-automatic-resolution CoreChecks
swift build --disable-automatic-resolution --product toshell
T=$(mktemp -d "$PWD/.build/check.XXXXXX")
echo "本轮临时检查目录：$T"
# 独立进程名隔离测试偏好，避免继承或改写日常设置，特别是选中文本自动复制。
BIN="$T/toshell-check-$(uuidgen)"
cp "$(swift build --show-bin-path)/toshell" "$BIN"
export TOSHELL_NO_ACTIVATE=1 SHELL=/bin/zsh ZDOTDIR="$T" HISTFILE=/dev/null TMPDIR="$T/"
TOSHELL_SELFTEST=1 "$BIN" -copyOnSelect NO
grep -q __TOSHELL_SELFTEST_OK__ "$T/toshell-selftest.txt"
TOSHELL_WORKSPACE_TEST=1 "$BIN" -copyOnSelect NO
test -s "$T/compact.png"
test -s "$T/split.png"
test -s "$T/interaction.png"
test -s "$T/command-options.png"
TOSHELL_COMMAND_TEST=1 "$BIN" -copyOnSelect NO -commandIntegration YES -splitDirection 0 -splitFocus 0 -splitDirectory 0
test -s "$T/blocks.png"
test -s "$T/suggestions.png"
TOSHELL_RELEASE_TEST=1 "$BIN" -copyOnSelect NO -commandIntegration YES -splitDirection 0 -splitFocus 0 -splitDirectory 0
test -s "$T/inline.png"
TOSHELL_STABILITY_TEST=1 "$BIN" -copyOnSelect NO -commandIntegration YES -confirmEveryClose NO -splitFocus 0 -restoreLayout NO
TOSHELL_INTERACTION_TEST=1 "$BIN" -sidebarVisible YES -autoCollapse YES -copyOnSelect NO -spaceAfterPaths YES -splitDirection 0 -splitFocus 0 -splitDirectory 0
TOSHELL_LINK_DEMO=1 TOSHELL_LINK_SINK="$T/link.txt" "$BIN"
grep -q 'www.baidu.com' "$T/link.txt"
grep -q 'PAYLOAD=' "$T/toshell-link-style.txt"
TOSHELL_RENAME_DEMO=1 "$BIN"
grep -q 'STEP1 customTitle=my-tab' "$T/toshell-rename-demo.txt"
grep -q 'STEP2 customTitle=nil' "$T/toshell-rename-demo.txt"
grep -q 'STEP3 customTitle=nil' "$T/toshell-rename-demo.txt"
echo '交互回归检查全部通过'
