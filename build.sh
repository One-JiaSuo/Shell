#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")"
CONFIG="${1:-release}"
[[ "$CONFIG" == release || "$CONFIG" == debug ]] || { echo '用法：./build.sh [release|debug]' >&2; exit 2; }
mkdir -p dist .build/backups
STAGE=$(mktemp -d "$PWD/.build/package.XXXXXX")
APP="$STAGE/toshell.app"
RES="$APP/Contents/Resources"
BIN="$APP/Contents/MacOS/toshell"
mkdir -p "$RES/Fonts" "$RES/Licenses" "$APP/Contents/MacOS"
if [[ "$CONFIG" == release ]]; then
    bins=()
    for cpu in arm64 x86_64; do
        target="$cpu-apple-macosx13.0"
        swift build --disable-automatic-resolution -c release --product toshell --triple "$target"
        output=$(swift build --show-bin-path -c release --triple "$target")
        bins+=("$output/toshell")
    done
    lipo -create "${bins[@]}" -output "$BIN"
    lipo "$BIN" -verify_arch arm64 x86_64
else
    swift build --disable-automatic-resolution --product toshell
    cp "$(swift build --show-bin-path)/toshell" "$BIN"
fi
cp Resources/Info.plist "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist"
cp Resources/Fonts/*.ttf "$RES/Fonts/"
mkdir -p "$RES/Shell"
cp Resources/Shell/.zshenv "$RES/Shell/"
cp .build/checkouts/SwiftTerm/LICENSE "$RES/Licenses/SwiftTerm.txt"
swift Scripts/FontLicense.swift "$RES/Licenses/Hack.txt"
swift Scripts/MakeIcon.swift "$STAGE/AppIcon.iconset"
iconutil -c icns "$STAGE/AppIcon.iconset" -o "$RES/AppIcon.icns"
cp README.md "$RES/使用说明.md"
codesign --force --sign - "$APP"
codesign --verify --strict --verbose=2 "$APP"
if [[ "$CONFIG" == release ]]; then
    VERSION=$(plutil -extract CFBundleShortVersionString raw "$APP/Contents/Info.plist")
    NAME="toshell-${VERSION}-universal.zip"
    ditto -c -k --keepParent --norsrc "$APP" "$STAGE/$NAME"
    ditto -x -k "$STAGE/$NAME" "$STAGE/verify"
    codesign --verify --strict --verbose=2 "$STAGE/verify/toshell.app"
    cmp Resources/Shell/.zshenv "$STAGE/verify/toshell.app/Contents/Resources/Shell/.zshenv"
    cmp README.md "$STAGE/verify/toshell.app/Contents/Resources/使用说明.md"
    lipo "$STAGE/verify/toshell.app/Contents/MacOS/toshell" -verify_arch arm64 x86_64
    unzip -tq "$STAGE/$NAME"
    mv "$STAGE/$NAME" "dist/$NAME"
fi
DEST=dist/toshell.app
if [[ "$CONFIG" == release && "$#" -gt 1 && "$2" == --side-by-side ]]; then
    mkdir -p "dist/$VERSION"
    DEST="dist/$VERSION/toshell.app"
fi
if [[ -e "$DEST" ]]; then
    previous=$(mktemp -d "$PWD/.build/backups/previous.XXXXXX")
    mv "$DEST" "$previous/toshell.app"
fi
mv "$APP" "$DEST"
echo "完成：$DEST"
