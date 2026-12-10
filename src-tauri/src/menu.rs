//! 菜单国际化模块
//!
//! 使用 rust-i18n 根据应用设置提供菜单文本

use rust_i18n::t;
use std::fs;
use std::path::PathBuf;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::AppHandle;

/// 获取应用数据目录下的 settings.json 路径
fn get_settings_path() -> Option<PathBuf> {
    let data_dir = dirs::data_dir()?;
    let current = data_dir.join("app.imageexplorer").join("settings.json");
    if current.exists() {
        return Some(current);
    }
    let legacy = data_dir.join("app.hyperexplorer.app").join("settings.json");
    if legacy.exists() {
        return Some(legacy);
    }
    Some(current)
}

/// 从 settings.json 读取语言设置
fn read_language_from_settings() -> Option<String> {
    let path = get_settings_path()?;

    if !path.exists() {
        return None;
    }

    let content = fs::read_to_string(&path).ok()?;
    let json: serde_json::Value = serde_json::from_str(&content).ok()?;

    json.get("language")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

/// 初始化语言设置
/// 优先读取应用设置，如果没有则使用系统语言
pub fn init_locale() {
    // 1. 尝试读取应用设置
    let app_lang = read_language_from_settings();

    // 2. 获取系统语言作为回退
    let system_lang = sys_locale::get_locale().unwrap_or_else(|| "en".to_string());

    // 3. 确定最终语言
    let lang = app_lang.as_deref().unwrap_or(&system_lang);

    // 4. 匹配语言代码到 locale
    let locale = match lang {
        "zh" | "zh-CN" | "zh-Hans" => "zh-CN",
        "en" | "en-US" | "en-GB" => "en",
        "system" => {
            // system 选项：使用系统语言
            if system_lang.starts_with("zh") {
                "zh-CN"
            } else {
                "en"
            }
        }
        _ => {
            // 其他情况：根据系统语言判断
            if system_lang.starts_with("zh") {
                "zh-CN"
            } else {
                "en"
            }
        }
    };

    rust_i18n::set_locale(locale);
    println!(
        "Menu language: app_setting={:?}, system={}, using={}",
        app_lang, system_lang, locale
    );
}

/// 创建应用菜单
pub fn create_menu(handle: &AppHandle) -> Result<Menu<tauri::Wry>, tauri::Error> {
    // 文件菜单
    let new_window = MenuItem::with_id(
        handle,
        "window.new",
        t!("menu.new_window").as_ref(),
        false,
        Some("CmdOrCtrl+N"),
    )?;
    let new_file = MenuItem::with_id(
        handle,
        "file.new-file",
        t!("menu.new_file").as_ref(),
        false,
        Some("CmdOrCtrl+Alt+N"),
    )?;
    let new_folder = MenuItem::with_id(
        handle,
        "file.new-folder",
        t!("menu.new_folder").as_ref(),
        false,
        Some("CmdOrCtrl+Shift+N"),
    )?;
    let new_folder_with_selection = MenuItem::with_id(
        handle,
        "file.new-folder-with-selection",
        t!("menu.new_folder_with_selection").as_ref(),
        false,
        Some("Control+CmdOrCtrl+N"),
    )?;
    let make_alias = MenuItem::with_id(
        handle,
        "file.make-alias",
        t!("menu.make_alias").as_ref(),
        false,
        Some("Control+CmdOrCtrl+A"),
    )?;
    let delete_immediately = MenuItem::with_id(
        handle,
        "file.delete-immediately",
        t!("menu.delete_immediately").as_ref(),
        false,
        Some("CmdOrCtrl+Alt+Backspace"),
    )?;

    let file_menu = Submenu::with_items(
        handle,
        t!("menu.file").as_ref(),
        true,
        &[
            &new_window,
            &PredefinedMenuItem::separator(handle)?,
            &new_file,
            &new_folder,
            &new_folder_with_selection,
            &PredefinedMenuItem::separator(handle)?,
            &make_alias,
            &delete_immediately,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::close_window(handle, Some(t!("menu.close_window").as_ref()))?,
        ],
    )?;

    // 编辑菜单
    let edit_menu = Submenu::with_items(
        handle,
        t!("menu.edit").as_ref(),
        true,
        &[
            &PredefinedMenuItem::undo(handle, Some(t!("menu.undo").as_ref()))?,
            &PredefinedMenuItem::redo(handle, Some(t!("menu.redo").as_ref()))?,
            &PredefinedMenuItem::separator(handle)?,
            &MenuItem::with_id(
                handle,
                "edit.cut",
                t!("menu.cut").as_ref(),
                false,
                Some("CmdOrCtrl+X"),
            )?,
            &MenuItem::with_id(
                handle,
                "edit.copy",
                t!("menu.copy").as_ref(),
                false,
                Some("CmdOrCtrl+C"),
            )?,
            &MenuItem::with_id(
                handle,
                "edit.paste",
                t!("menu.paste").as_ref(),
                false,
                Some("CmdOrCtrl+V"),
            )?,
            &MenuItem::with_id(
                handle,
                "edit.select-all",
                t!("menu.select_all").as_ref(),
                false,
                Some("CmdOrCtrl+A"),
            )?,
        ],
    )?;

    // 显示菜单
    let view_icon = MenuItem::with_id(
        handle,
        "view.icon",
        t!("menu.view_icon").as_ref(),
        true,
        Some("CmdOrCtrl+1"),
    )?;
    let view_list = MenuItem::with_id(
        handle,
        "view.list",
        t!("menu.view_list").as_ref(),
        true,
        Some("CmdOrCtrl+2"),
    )?;
    let view_column = MenuItem::with_id(
        handle,
        "view.column",
        t!("menu.view_column").as_ref(),
        true,
        Some("CmdOrCtrl+3"),
    )?;
    let view_gallery = MenuItem::with_id(
        handle,
        "view.gallery",
        t!("menu.view_gallery").as_ref(),
        true,
        Some("CmdOrCtrl+4"),
    )?;
    let view_toggle_split = MenuItem::with_id(
        handle,
        "view.toggle-split",
        t!("menu.toggle_split").as_ref(),
        true,
        Some("CmdOrCtrl+Backslash"),
    )?;
    let view_toggle_hidden = MenuItem::with_id(
        handle,
        "view.toggle-hidden",
        t!("menu.toggle_hidden").as_ref(),
        true,
        Some("CmdOrCtrl+Shift+Period"),
    )?;

    let view_menu = Submenu::with_items(
        handle,
        t!("menu.view").as_ref(),
        true,
        &[
            &view_icon,
            &view_list,
            &view_column,
            &view_gallery,
            &PredefinedMenuItem::separator(handle)?,
            &view_toggle_split,
            &view_toggle_hidden,
        ],
    )?;

    // 前往菜单
    let go_enclosing = MenuItem::with_id(
        handle,
        "go.enclosing-folder",
        t!("menu.enclosing_folder").as_ref(),
        true,
        Some("CmdOrCtrl+Up"),
    )?;
    let go_folder = MenuItem::with_id(
        handle,
        "go.folder",
        t!("menu.go_to_folder").as_ref(),
        true,
        Some("CmdOrCtrl+Shift+G"),
    )?;
    let go_home = MenuItem::with_id(
        handle,
        "go.home",
        t!("menu.home").as_ref(),
        true,
        Some("CmdOrCtrl+Shift+H"),
    )?;
    let go_desktop = MenuItem::with_id(
        handle,
        "go.desktop",
        t!("menu.desktop").as_ref(),
        true,
        Some("CmdOrCtrl+Shift+D"),
    )?;
    let go_documents = MenuItem::with_id(
        handle,
        "go.documents",
        t!("menu.documents").as_ref(),
        true,
        Some("CmdOrCtrl+Shift+O"),
    )?;
    let go_downloads = MenuItem::with_id(
        handle,
        "go.downloads",
        t!("menu.downloads").as_ref(),
        true,
        Some("CmdOrCtrl+Shift+L"),
    )?;
    let go_applications = MenuItem::with_id(
        handle,
        "go.applications",
        t!("menu.applications").as_ref(),
        true,
        Some("CmdOrCtrl+Shift+A"),
    )?;

    let go_menu = Submenu::with_items(
        handle,
        t!("menu.go").as_ref(),
        true,
        &[
            &go_enclosing,
            &go_folder,
            &PredefinedMenuItem::separator(handle)?,
            &go_home,
            &go_desktop,
            &go_documents,
            &go_downloads,
            &go_applications,
        ],
    )?;

    // 窗口菜单
    let window_menu = Submenu::with_items(
        handle,
        t!("menu.window").as_ref(),
        true,
        &[
            &PredefinedMenuItem::minimize(handle, Some(t!("menu.minimize").as_ref()))?,
            &PredefinedMenuItem::maximize(handle, Some(t!("menu.zoom").as_ref()))?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::fullscreen(handle, Some(t!("menu.fullscreen").as_ref()))?,
        ],
    )?;

    Menu::with_items(
        handle,
        &[&file_menu, &edit_menu, &view_menu, &go_menu, &window_menu],
    )
}
