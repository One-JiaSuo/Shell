// 在首帧前预置主题，避免浅色主题启动时先闪一下黑窗。
// 由 index.html 同步引入；严格 CSP 下外链脚本不触发内联限制。
(function () {
  var t;
  try {
    var raw = localStorage.getItem("warpkit.settings.v1");
    t = raw ? JSON.parse(raw).theme : null;
  } catch {}
  var ok = ["warp", "graphite", "midnight", "daylight"];
  document.documentElement.dataset.theme = ok.indexOf(t) >= 0 ? t : "warp";
})();
