mod ai;
mod clipboard;
mod drive;
mod history;
mod opener;
mod pty;
mod scrollback;

use tauri::menu::{
    AboutMetadataBuilder, Menu, MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder,
};
use tauri::{Emitter, Manager, RunEvent};

// 中文原生菜单：macOS 下替换 Tauri 默认的 File/Edit/View/Window/Help
fn build_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let about = PredefinedMenuItem::about(
        app,
        Some("关于 Shell"),
        Some(
            AboutMetadataBuilder::new()
                .name(Some("Shell"))
                .version(Some(env!("CARGO_PKG_VERSION")))
                .build(),
        ),
    )?;

    let app_menu = SubmenuBuilder::new(app, "Shell")
        .item(&about)
        .separator()
        .item(&PredefinedMenuItem::hide(app, Some("隐藏 Shell"))?)
        .item(&PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?)
        .item(&PredefinedMenuItem::show_all(app, Some("显示全部"))?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, Some("退出 Shell"))?)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "编辑")
        .item(&PredefinedMenuItem::undo(app, Some("撤销"))?)
        .item(&PredefinedMenuItem::redo(app, Some("重做"))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some("剪切"))?)
        .item(&PredefinedMenuItem::copy(app, Some("复制"))?)
        .item(&PredefinedMenuItem::paste(app, Some("粘贴"))?)
        .item(&PredefinedMenuItem::select_all(app, Some("全选"))?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "视图")
        .item(&PredefinedMenuItem::fullscreen(app, Some("切换全屏"))?)
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "窗口")
        .item(&PredefinedMenuItem::minimize(app, Some("最小化"))?)
        .item(&PredefinedMenuItem::maximize(app, Some("缩放"))?)
        .separator()
        .item(&PredefinedMenuItem::close_window(app, Some("关闭窗口"))?)
        .build()?;

    let shortcuts = MenuItem::with_id(
        app,
        "help-shortcuts",
        "快捷键与帮助",
        true,
        Some("CmdOrCtrl+/"),
    )?;
    let help_menu = SubmenuBuilder::new(app, "帮助").item(&shortcuts).build()?;

    MenuBuilder::new(app)
        .items(&[&app_menu, &edit_menu, &view_menu, &window_menu, &help_menu])
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // single-instance 必须第一个注册：再次启动时唤醒已有主窗，而不是开第二个进程
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }));
        // 记忆窗口尺寸/位置/最大化，下次启动回到原处
        builder = builder.plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        );
    }

    let app = builder
        .menu(build_menu)
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "help-shortcuts" {
                let _ = app.emit("warpkit:help", ());
            }
        })
        .manage(pty::PtyState::default())
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::pty_list,
            pty::pty_cwd,
            pty::pty_guard_info,
            pty::pty_reattach_history,
            pty::pty_drop_session,
            pty::pty_prune_sessions,
            pty::home_dir,
            clipboard::clipboard_file_paths,
            opener::open_url,
            history::read_history,
            ai::ai_chat,
            drive::drive_load,
            drive::drive_save,
            scrollback::scrollback_load,
            scrollback::scrollback_save,
            scrollback::scrollback_drop
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // 退出时收掉所有子 shell 与临时 ZDOTDIR，避免孤儿进程与 /tmp 垃圾
    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            app_handle.state::<pty::PtyState>().kill_all();
            pty::cleanup_zdotdir();
        }
    });
}
