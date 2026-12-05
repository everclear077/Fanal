mod collect;

#[cfg(windows)]
mod windowing;

use collect::Collector;
use fanal_core::{
    classify, AgentId, AgentSnapshot, Evidence, Lamp, Language, NotchPosition, Settings, Severity,
};
use serde::Serialize;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewWindow};

const MENU_TOGGLE: &str = "toggle";
const MENU_MUTE: &str = "mute";
const MENU_SETTINGS: &str = "settings";
const MENU_AUTOSTART: &str = "autostart";
const MENU_QUIT: &str = "quit";

fn encode_position(pos: NotchPosition) -> u8 {
    match pos {
        NotchPosition::Left => 0,
        NotchPosition::Center => 1,
        NotchPosition::Right => 2,
    }
}

fn decode_position(raw: u8) -> NotchPosition {
    match raw {
        0 => NotchPosition::Left,
        2 => NotchPosition::Right,
        _ => NotchPosition::Center,
    }
}

struct AppState {
    collector: Mutex<Collector>,
    settings: Mutex<Settings>,
    latest: Mutex<Option<Board>>,
    notch_position: AtomicU8,
}

#[derive(Clone, Serialize, PartialEq, Eq)]
struct Board {
    agents: Vec<AgentSnapshot>,
    severity: Severity,
    settings: Settings,
    autostart: bool,
    installed: Vec<AgentId>,
}

fn autostart_state() -> bool {
    #[cfg(windows)]
    {
        windowing::autostart_enabled()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn compute_board(state: &AppState) -> Board {
    let settings = state.settings.lock().expect("settings").clone();
    let observations = state.collector.lock().expect("collector").observe();
    let installed: Vec<AgentId> = observations
        .iter()
        .filter(|obs| obs.installed)
        .map(|obs| obs.id)
        .collect();
    let agents = classify(
        &observations,
        &settings,
        Evidence {
            now_ms: collect::now_ms(),
            stale_after_ms: Evidence::DEFAULT_STALE_MS,
        },
    );
    let severity = Severity::from_snapshots(&agents);
    let board = Board {
        agents,
        severity,
        settings,
        autostart: autostart_state(),
        installed,
    };
    *state.latest.lock().expect("latest") = Some(board.clone());
    board
}

fn push_board_to_webview(app: &AppHandle, board: &Board) {
    let Ok(json) = serde_json::to_string(board) else {
        return;
    };
    // Escape JS line separators so arbitrary paths never break eval syntax.
    let safe = json
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    let script = format!("window.__fanalBoard && window.__fanalBoard({safe})");
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window("main") {
            let _ = window.eval(&script);
        }
    });
}

#[tauri::command]
async fn snapshot(app: AppHandle) -> Result<Board, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if let Some(cached) = state.latest.lock().expect("latest").clone() {
            return cached;
        }
        compute_board(state.inner())
    })
    .await
    .map_err(|err| err.to_string())
}

#[tauri::command]
async fn save_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        collect::save_settings(&settings).map_err(|err| err.to_string())?;
        let position = settings.notch_position;
        let state = app.state::<AppState>();
        state
            .notch_position
            .store(encode_position(position), Ordering::Relaxed);
        *state.settings.lock().expect("settings") = settings;
        let current = compute_board(state.inner());
        refresh_tray_from_worker(&app, &current);
        push_board_to_webview(&app, &current);

        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(window) = handle.get_webview_window("main") {
                if let (Ok(size), Ok(scale)) = (window.outer_size(), window.scale_factor()) {
                    let logical_w = (size.width as f64) / scale;
                    place(&window, logical_w, position);
                }
            }
        });
        Ok(())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            windowing::set_autostart(enabled)?;
        }
        #[cfg(not(windows))]
        {
            let _ = enabled;
            return Err("autostart is only implemented on Windows".to_string());
        }

        let state = app.state::<AppState>();
        let current = {
            let mut guard = state.latest.lock().expect("latest");
            if let Some(board) = guard.as_mut() {
                board.autostart = autostart_state();
                board.clone()
            } else {
                drop(guard);
                compute_board(state.inner())
            }
        };
        refresh_tray_from_worker(&app, &current);
        push_board_to_webview(&app, &current);
        Ok(())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn set_muted(app: AppHandle, muted: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let updated = {
            let mut settings = state.settings.lock().expect("settings");
            settings.muted = muted;
            settings.clone()
        };
        collect::save_settings(&updated).map_err(|err| err.to_string())?;
        let current = {
            let mut guard = state.latest.lock().expect("latest");
            if let Some(board) = guard.as_mut() {
                board.settings.muted = muted;
                board.clone()
            } else {
                drop(guard);
                compute_board(state.inner())
            }
        };
        refresh_tray_from_worker(&app, &current);
        push_board_to_webview(&app, &current);
        Ok(())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn open_hooks_folder() -> Result<(), String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| windowing::open_folder(&collect::hooks_dir()))
            .await
            .map_err(|err| err.to_string())?
    }
    #[cfg(not(windows))]
    {
        Err("opening folders is only implemented on Windows".to_string())
    }
}

#[tauri::command]
async fn open_agent(app: AppHandle, id: AgentId) -> Result<(), String> {
    let maximize = app.state::<AppState>().settings.lock().expect("settings").maximize_on_open;
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let (own, ancestors) = collect::window_target_pids(id);
            if windowing::focus(&own, &ancestors, maximize) {
                return Ok(());
            }
            // Not running, or running without a window: launch it and poll for
            // the new window (Electron apps hand off from launcher to child PID).
            if let Some(path) = collect::executable_for(id) {
                if let Some(new_pid) = windowing::launch(&path) {
                    for _ in 0..10 {
                        std::thread::sleep(Duration::from_millis(250));
                        let (mut next_own, next_ancestors) = collect::window_target_pids(id);
                        if !next_own.contains(&new_pid) {
                            next_own.push(new_pid);
                        }
                        if windowing::focus(&next_own, &next_ancestors, maximize) {
                            return Ok(());
                        }
                    }
                    return Ok(());
                }
            }
            Err("no_window".to_string())
        })
        .await
        .map_err(|err| err.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (id, maximize);
        Err("opening a window is only implemented on Windows".to_string())
    }
}

/// A 32px lamp icon matching the panel's highest-priority severity colour.
fn lamp_icon(lamp: Lamp, muted: bool) -> Image<'static> {
    const SIZE: usize = 32;
    let (red, green, blue) = if muted && lamp == Lamp::Grey {
        (110, 114, 124)
    } else {
        match lamp {
            Lamp::Green => (48, 209, 88),
            Lamp::Yellow => (255, 159, 10),
            Lamp::Red => (255, 69, 58),
            Lamp::Grey => (139, 142, 152),
        }
    };
    let mut pixels = vec![0u8; SIZE * SIZE * 4];
    let center = (SIZE as f32 - 1.0) / 2.0;
    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = x as f32 - center;
            let dy = y as f32 - center;
            let distance = (dx * dx + dy * dy).sqrt();
            let alpha = if muted && distance < 4.5 {
                // Hollow center when muted so DND state is visible in the tray.
                0
            } else {
                ((11.5 - distance) * 255.0).clamp(0.0, 255.0) as u8
            };
            let index = (y * SIZE + x) * 4;
            pixels[index] = red;
            pixels[index + 1] = green;
            pixels[index + 2] = blue;
            pixels[index + 3] = alpha;
        }
    }
    Image::new_owned(pixels, SIZE as u32, SIZE as u32)
}

fn is_chinese(language: Language) -> bool {
    match language {
        Language::Chinese => true,
        Language::English => false,
        Language::System => std::env::var("LANG")
            .or_else(|_| std::env::var("LC_ALL"))
            .map(|val| val.to_ascii_lowercase().starts_with("zh"))
            .unwrap_or(false),
    }
}

fn tooltip_for(board: &Board) -> String {
    let zh = is_chinese(board.settings.language);
    let base = match (zh, board.severity.lamp) {
        (true, Lamp::Red) => format!("Fanal - {} 个等待确认", board.severity.attention),
        (true, Lamp::Green) => format!("Fanal - {} 个任务运行中", board.severity.running),
        (true, Lamp::Yellow) => format!("Fanal - {} 个空闲", board.severity.idle),
        (true, Lamp::Grey) => "Fanal - 全部已关闭".to_string(),
        (false, Lamp::Red) => format!("Fanal - {} waiting", board.severity.attention),
        (false, Lamp::Green) => format!("Fanal - {} running", board.severity.running),
        (false, Lamp::Yellow) => format!("Fanal - {} idle", board.severity.idle),
        (false, Lamp::Grey) => "Fanal".to_string(),
    };
    if board.settings.muted {
        if zh {
            format!("{base}（勿扰）")
        } else {
            format!("{base} (Muted)")
        }
    } else {
        base
    }
}

fn build_tray_menu(app: &AppHandle, board: &Board) -> tauri::Result<Menu<tauri::Wry>> {
    let zh = is_chinese(board.settings.language);
    let toggle = MenuItemBuilder::with_id(
        MENU_TOGGLE,
        if zh { "展开 / 收起面板" } else { "Show / Hide Panel" },
    )
    .build(app)?;
    let mute = CheckMenuItemBuilder::with_id(
        MENU_MUTE,
        if zh { "勿扰模式（暂停自动弹出）" } else { "Do Not Disturb" },
    )
    .checked(board.settings.muted)
    .build(app)?;
    let settings =
        MenuItemBuilder::with_id(MENU_SETTINGS, if zh { "设置..." } else { "Settings..." })
            .build(app)?;
    let autostart = CheckMenuItemBuilder::with_id(
        MENU_AUTOSTART,
        if zh { "开机自动启动" } else { "Launch at Login" },
    )
    .checked(board.autostart)
    .build(app)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItemBuilder::with_id(MENU_QUIT, if zh { "退出 Fanal" } else { "Quit Fanal" })
        .build(app)?;

    MenuBuilder::new(app)
        .item(&toggle)
        .item(&mute)
        .item(&settings)
        .item(&autostart)
        .item(&sep)
        .item(&quit)
        .build()
}

/// Must ONLY be called from a background worker thread (never from the Win32
/// main thread or inside `run_on_main_thread`), because Tauri 2's `Menu::new`
/// and `TrayIcon::set_menu` synchronously wait on the main event loop.
fn refresh_tray_from_worker(app: &AppHandle, board: &Board) {
    let Some(tray) = app.tray_by_id("fanal") else {
        return;
    };
    let _ = tray.set_icon(Some(lamp_icon(board.severity.lamp, board.settings.muted)));
    let _ = tray.set_tooltip(Some(tooltip_for(board)));
    if let Ok(menu) = build_tray_menu(app, board) {
        let _ = tray.set_menu(Some(menu));
    }
}

#[derive(PartialEq, Eq)]
struct TrayKey {
    lamp: Lamp,
    attention: usize,
    running: usize,
    idle: usize,
    muted: bool,
    language: Language,
    autostart: bool,
}

impl TrayKey {
    fn from_board(board: &Board) -> Self {
        TrayKey {
            lamp: board.severity.lamp,
            attention: board.severity.attention,
            running: board.severity.running,
            idle: board.severity.idle,
            muted: board.settings.muted,
            language: board.settings.language,
            autostart: board.autostart,
        }
    }
}

fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_tray: Option<TrayKey> = None;
        let mut last_board: Option<Board> = None;
        loop {
            let current = {
                let state = app.state::<AppState>();
                compute_board(state.inner())
            };
            let key = TrayKey::from_board(&current);
            if last_tray.as_ref() != Some(&key) {
                refresh_tray_from_worker(&app, &current);
                last_tray = Some(key);
            }
            if last_board.as_ref() != Some(&current) {
                push_board_to_webview(&app, &current);
                last_board = Some(current);
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

/// Anchors the panel along the top edge of the current monitor (left, center, or
/// right). Width is passed in because the just-requested size has not landed yet.
fn place(window: &WebviewWindow, width: f64, position: NotchPosition) {
    if let (Ok(Some(monitor)), Ok(scale)) = (window.current_monitor(), window.scale_factor()) {
        let area = monitor.work_area();
        let wide = (width * scale).round() as i32;
        let margin = (18.0 * scale).round() as i32;
        let x = match position {
            NotchPosition::Left => area.position.x + margin,
            NotchPosition::Center => area.position.x + (area.size.width as i32 - wide) / 2,
            NotchPosition::Right => area.position.x + area.size.width as i32 - wide - margin,
        };
        let _ = window.set_position(tauri::PhysicalPosition::new(x, area.position.y));
    }
}

#[tauri::command]
fn fit_panel(app: AppHandle, window: WebviewWindow, width: f64, height: f64) {
    let position = decode_position(
        app.state::<AppState>()
            .notch_position
            .load(Ordering::Relaxed),
    );
    let max_height = window
        .current_monitor()
        .ok()
        .flatten()
        .and_then(|monitor| {
            let scale = window.scale_factor().ok()?;
            Some((monitor.work_area().size.height as f64 / scale) - 16.0)
        })
        .unwrap_or(720.0);
    let clamped_height = height.clamp(11.0, max_height.max(120.0));
    // The window is exactly the painted panel so the collapsed lip never covers
    // browser tabs underneath.
    place(&window, width, position);
    let _ = window.set_size(tauri::LogicalSize::new(width, clamped_height));
}

pub fn run() {
    #[cfg(windows)]
    if !windowing::acquire_single_instance() {
        return;
    }

    let initial_settings = {
        let mut settings = collect::load_settings();
        settings.reconcile();
        settings
    };
    let initial_position = initial_settings.notch_position;

    let state = AppState {
        collector: Mutex::new(Collector::new()),
        settings: Mutex::new(initial_settings),
        latest: Mutex::new(None),
        notch_position: AtomicU8::new(encode_position(initial_position)),
    };

    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            snapshot,
            save_settings,
            set_autostart,
            set_muted,
            open_hooks_folder,
            open_agent,
            fit_panel
        ])
        .setup(|app| {
            let initial_board = {
                let state = app.state::<AppState>();
                compute_board(state.inner())
            };
            let menu = build_tray_menu(app.handle(), &initial_board)?;
            TrayIconBuilder::with_id("fanal")
                .icon(lamp_icon(
                    initial_board.severity.lamp,
                    initial_board.settings.muted,
                ))
                .tooltip(tooltip_for(&initial_board))
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    MENU_TOGGLE => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.set_focus();
                            let _ = window.eval("window.__fanalToggle && window.__fanalToggle()");
                        }
                    }
                    MENU_SETTINGS => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.set_focus();
                            let _ = window
                                .eval("window.__fanalOpenSettings && window.__fanalOpenSettings()");
                        }
                    }
                    MENU_MUTE => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            let state = handle.state::<AppState>();
                            let updated = {
                                let mut settings = state.settings.lock().expect("settings");
                                settings.muted = !settings.muted;
                                settings.clone()
                            };
                            let _ = collect::save_settings(&updated);
                            let current = {
                                let mut guard = state.latest.lock().expect("latest");
                                if let Some(board) = guard.as_mut() {
                                    board.settings.muted = updated.muted;
                                    board.clone()
                                } else {
                                    drop(guard);
                                    compute_board(state.inner())
                                }
                            };
                            refresh_tray_from_worker(&handle, &current);
                            push_board_to_webview(&handle, &current);
                        });
                    }
                    MENU_AUTOSTART => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            #[cfg(windows)]
                            {
                                let next = !windowing::autostart_enabled();
                                let _ = windowing::set_autostart(next);
                            }
                            let state = handle.state::<AppState>();
                            let current = {
                                let mut guard = state.latest.lock().expect("latest");
                                if let Some(board) = guard.as_mut() {
                                    board.autostart = autostart_state();
                                    board.clone()
                                } else {
                                    drop(guard);
                                    compute_board(state.inner())
                                }
                            };
                            refresh_tray_from_worker(&handle, &current);
                            push_board_to_webview(&handle, &current);
                        });
                    }
                    MENU_QUIT => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(window) = tray.app_handle().get_webview_window("main") {
                            let _ = window.set_focus();
                            let _ = window.eval("window.__fanalToggle && window.__fanalToggle()");
                        }
                    }
                })
                .build(app)?;

            watch(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("fanal failed to start")
        .run(move |app, event| match event {
            tauri::RunEvent::Ready => {
                if let Some(window) = app.get_webview_window("main") {
                    place(&window, 144.0, initial_position);
                    let _ = window.show();
                }
            }
            tauri::RunEvent::WindowEvent {
                event: tauri::WindowEvent::Focused(focused),
                ..
            } => {
                if let Some(window) = app.get_webview_window("main") {
                    let script = if focused {
                        "window.__fanalFocus && window.__fanalFocus(true)"
                    } else {
                        "window.__fanalFocus && window.__fanalFocus(false)"
                    };
                    let _ = window.eval(script);
                }
            }
            _ => {}
        });
}
