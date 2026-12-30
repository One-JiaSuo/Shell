#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
swift build --disable-automatic-resolution --product toshell
T=$(mktemp -d "$PWD/.build/stability.XXXXXX")
BIN="$T/toshell-check-$(uuidgen)"
cp "$(swift build --show-bin-path)/toshell" "$BIN"
env TOSHELL_NO_ACTIVATE=1 TOSHELL_STABILITY_TEST=1 SHELL=/bin/zsh ZDOTDIR="$T" HISTFILE=/dev/null TMPDIR="$T/" \
    "$BIN" -copyOnSelect NO -commandIntegration YES -confirmEveryClose NO -splitFocus 0 -restoreLayout NO
