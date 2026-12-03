fn main() {
  tauri_build::build();

  // dev 模式直接跑裸二进制，没有 .app 包装，macOS 会把应用当英文应用，
  // 导致系统自动注入的菜单项（听写/表情符号/AutoFill 等）显示英文。
  // 把 Info.plist 嵌入 __TEXT,__info_plist 让二进制自带本地化声明。
  #[cfg(target_os = "macos")]
  {
    let plist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("Info.plist");
    println!("cargo:rerun-if-changed=Info.plist");
    println!(
      "cargo:rustc-link-arg-bin=warpkit=-Wl,-sectcreate,__TEXT,__info_plist,{}",
      plist.display()
    );
  }
}
