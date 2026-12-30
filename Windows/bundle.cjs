const fs = require("node:fs"),
  path = require("node:path");
fs.mkdirSync("ui/vendor", { recursive: true });
for (const [folder, filename] of [
  ["xterm", "xterm"],
  ["addon-fit", "addon-fit"],
  ["addon-search", "addon-search"],
  ["addon-web-links", "addon-web-links"],
]) {
  const root = "node_modules/@xterm/" + folder;
  fs.copyFileSync(
    root + "/lib/" + filename + ".js",
    "ui/vendor/" + filename + ".js",
  );
  fs.copyFileSync(root + "/LICENSE", "ui/vendor/" + folder + ".LICENSE.txt");
}
fs.copyFileSync(
  "node_modules/@xterm/xterm/css/xterm.css",
  "ui/vendor/xterm.css",
);
fs.copyFileSync(
  "node_modules/lucide/dist/umd/lucide.min.js",
  "ui/vendor/lucide.js",
);
fs.copyFileSync("node_modules/lucide/LICENSE", "ui/vendor/lucide.LICENSE.txt");
for (const f of [
  "Hack-Regular.ttf",
  "Hack-Bold.ttf",
  "Hack-Italic.ttf",
  "Hack-BoldItalic.ttf",
])
  fs.copyFileSync("../Resources/Fonts/" + f, "ui/vendor/" + f);
fs.copyFileSync("build/Hack.txt", "ui/vendor/Hack.LICENSE.txt");
const sizes = [16, 32, 64, 128, 256],
  images = sizes.map((n) =>
    fs.readFileSync(
      "build/icon.iconset/" +
        (n === 64 ? "icon_32x32@2x.png" : "icon_" + n + "x" + n + ".png"),
    ),
  );
const hdr = Buffer.alloc(6 + sizes.length * 16);
hdr.writeUInt16LE(1, 2);
hdr.writeUInt16LE(sizes.length, 4);
let off = hdr.length;
for (const [i, n] of sizes.entries()) {
  let p = 6 + i * 16;
  hdr[p] = hdr[p + 1] = n % 256;
  hdr.writeUInt16LE(1, p + 4);
  hdr.writeUInt16LE(32, p + 6);
  hdr.writeUInt32LE(images[i].length, p + 8);
  hdr.writeUInt32LE(off, p + 12);
  off += images[i].length;
}
fs.writeFileSync("build/toshell.ico", Buffer.concat([hdr, ...images]));
