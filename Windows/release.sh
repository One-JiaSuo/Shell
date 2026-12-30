#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
version=$(node -p 'require("./package.json").version')
[[ "$version" =~ ^([0-9]+\.[0-9]+\.[0-9]+)-rc\.([0-9]+)$ ]] || exit 1
major=${BASH_REMATCH[1]}
rc=${BASH_REMATCH[2]}
label="$major RC$rc"
base="toshell-$major-rc$rc-windows-x64"
setup="$base-setup.exe"
check_output() {
  if [[ -e "../dist/$setup" || -L "../dist/$setup" ]]; then
    echo "发行文件已存在，未覆盖：$setup" >&2
    exit 1
  fi
}
check_output
grep -Fq "$label" README.txt && grep -Fq "$label" ui/app.js || { echo '版本说明与主程序不一致'; exit 1; }
defines=("-DDISPLAY_VERSION=$label" "-DFILE_VERSION=$major.$rc" "-DPACKAGE_BASE=$base")
mkdir -p build/package
(cd .. && swift Scripts/FontLicense.swift Windows/build/Hack.txt && swift Scripts/MakeIcon.swift Windows/build/icon.iconset)
node bundle.cjs
node notices.cjs
"$(go env GOPATH)/bin/go-winres" simply --manifest gui --arch amd64 --icon build/toshell.ico --product-version "$major.$rc" --file-version "$major.$rc" --product-name toshell --file-description "toshell 终端 $label" --original-filename toshell.exe
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -tags 'desktop,production' -trimpath -ldflags '-H windowsgui -s -w' -o build/package/toshell.exe .
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags '-H windowsgui -s -w' -o build/cleanup.exe ./cmd/cleanup
for exe in build/package/toshell.exe build/cleanup.exe; do
  file "$exe" | grep 'PE32+.*x86-64'
done
if [ -x build/nsis/bin/makensis ]; then
  export NSISDIR="$PWD/build/nsis/share/nsis"
  compiler=build/nsis/bin/makensis
else
  compiler=makensis
fi
"$compiler" -WX -V3 "${defines[@]}" installer.nsi | tee build/installer.log
grep -q '^Uninstall code+data:' build/installer.log
7z t "build/$setup"
for name in toshell.exe README.txt NOTICES.txt; do
  test -s "build/package/$name"
  7z x -so "build/$setup" "$name" | cmp - "build/package/$name"
done
file "build/$setup"
mkdir -p ../dist
check_output
mv -n "build/$setup" "../dist/$setup"
test ! -e "build/$setup"
(cd ../dist && shasum -a 256 "$setup" && ls -lh "$setup")
