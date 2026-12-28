// Nexum desktop: the Nexum website in its own window, plus what a browser
// can't do. EVE's Local chat log moves you on the map the moment you jump,
// probe-scanner results copied in EVE paste themselves in (opt-in), system
// notifications, always-on-top, a tray menu and a global show/hide shortcut.
//
// The window loads the configured Nexum server as a normal website, so the web
// app, its login and its data are exactly what a browser gets. Only that
// server's pages may talk to the app, and only through the few commands below.

mod combat;
mod eve_logs;
mod intel;
mod menus;
mod overlay;
mod foreground;
mod scan_clip;
mod cache;
mod settings;
mod updater;

use settings::Settings;
use std::sync::Mutex;
use tauri::ipc::CapabilityBuilder;
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

pub struct AppState {
    pub settings: Mutex<Settings>,
    /// A newer version found by the update check, waiting to be installed.
    pub update_version: Mutex<Option<String>>,
    /// Which log each intel channel is following, for the settings window.
    pub intel_status: Mutex<Vec<intel::ChannelStatus>>,
    /// Recent intel lines, for the Nexum window's intel feed.
    pub intel_history: Mutex<std::collections::VecDeque<intel::IntelLine>>,
}

/// Show/hide Nexum from anywhere, the EVE client included.
const TOGGLE_SHORTCUT: &str = "Alt+Shift+N";
/// Passed by the system when it starts Nexum at login: start hidden in the tray.
const START_HIDDEN_ARG: &str = "--minimised";
/// The Microsoft Store build (`--features store`): the Store installs updates,
/// so the app's own updater is left out, and so is "Start at login" (a packaged
/// app can't use the registry entry the plugin writes).
pub(crate) const STORE: bool = cfg!(feature = "store");
/// EVE's login. The only other site the window may navigate to.
const EVE_SSO_HOST: &str = "login.eveonline.com";
/// EVE's login offers "Log in with Steam", which signs in on Steam's login
/// page and comes back to EVE's login. That page has to stay in the app's
/// window: handed to the system browser, the login finished there, without the
/// app's session, and failed. EVE now uses Steam's OAuth login
/// (/oauth/login, then /oauth/loginform/); /login/ is Steam's own sign-in,
/// which the form can fall back to; the OpenID one is kept in case.
const STEAM_LOGIN_HOST: &str = "steamcommunity.com";
const STEAM_LOGIN_PATHS: [&str; 3] = ["/oauth/", "/login/", "/openid/"];

// ── Commands the Nexum site may call ──────────────────────────────────────

#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// The intel feed for the Nexum window: the pilot's channels and recent lines.
#[tauri::command]
fn intel_feed(state: tauri::State<AppState>) -> serde_json::Value {
    let channels = state.settings.lock().unwrap().intel_channels.clone();
    let lines: Vec<intel::IntelLine> = state.intel_history.lock().unwrap().iter().cloned().collect();
    serde_json::json!({ "channels": channels, "lines": lines })
}

/// Draw the pilot's eye to Nexum when it's in the background: the taskbar
/// button flashes (Windows) or the Dock icon bounces (macOS). Nothing when
/// the window already has focus.
#[tauri::command]
fn attention(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if !w.is_focused().unwrap_or(false) {
            let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }
}

/// From the Nexum page: save a file it made (a map export, an admin CSV)
/// where the pilot chooses. The page's own download link does nothing in the
/// Linux webview (a blob: address is never let into the window), so the page
/// sends the bytes here instead. Only the name is suggested: the pilot picks
/// the place in the system's save dialog, and nothing is written without it.
/// Answers the path written, so the page can say where the file went;
/// Ok(None) when they cancel. Apps before 0.1.15 answered true / false.
#[tauri::command]
async fn save_file(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    // Raw bytes normally. When the page's CSP blocks Tauri's IPC channel it
    // falls back to postMessage, which sends them as a JSON list of numbers.
    let bytes: Vec<u8> = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        tauri::ipc::InvokeBody::Json(v) => {
            serde_json::from_value(v.clone()).map_err(|_| "expected file bytes".to_string())?
        }
    };
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|v| percent_decode(v))
        .unwrap_or_default();
    if bytes.len() > MAX_SAVE_BYTES {
        return Err("file too large".into());
    }
    let name = safe_file_name(&name);
    // Only the kinds of file the site exports: a page that went wrong (or a
    // server that did) must not get the app's own save dialog to offer an
    // .exe, .command or .desktop file.
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    if !SAVE_TYPES.contains(&ext.as_str()) {
        return Err("file type not allowed".into());
    }
    let dialog = app.dialog().file().set_file_name(&name).add_filter(ext.to_uppercase(), &[ext.as_str()]);
    let dialog = match app.get_webview_window("main") {
        Some(w) => dialog.set_parent(&w),
        None => dialog,
    };
    let (tx, rx) = std::sync::mpsc::channel();
    dialog.save_file(move |p| {
        let _ = tx.send(p);
    });
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = rx.recv().ok().flatten() else { return Ok(None) };
        let path = path.into_path().map_err(|e| e.to_string())?;
        std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What save_file writes: the site's exports (map JSON, settings JSON, map
/// picture, admin CSVs) and plain text.
const SAVE_TYPES: [&str; 4] = ["json", "csv", "png", "txt"];
const MAX_SAVE_BYTES: usize = 64 * 1024 * 1024;

/// "%20"-style escapes, as the page's encodeURIComponent sends the name.
fn percent_decode(s: &str) -> String {
    url::form_urlencoded::parse(format!("n={}", s.replace('+', "%2B")).as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default()
}

/// A plain file name to suggest: no folders, no control characters, not
/// hidden, not too long.
fn safe_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .take(120)
        .collect();
    let clean = clean.trim().trim_start_matches('.').to_string();
    if clean.is_empty() { "nexum-export".into() } else { clean }
}

// Linux: WebKitGTK runs the page in its own process. When that process dies
// (out of memory, a graphics driver fault) the window just goes blank and
// only a restart brought it back. Load the page again instead, at most a few
// times a minute so a page that crashes on load doesn't spin.
#[cfg(target_os = "linux")]
fn reload_on_crash(w: &tauri::WebviewWindow) {
    use std::cell::RefCell;
    use std::time::{Duration, Instant};
    use webkit2gtk::WebViewExt;
    let label = w.label().to_string();
    let _ = w.with_webview(move |pv| {
        let recent: RefCell<Vec<Instant>> = RefCell::new(Vec::new());
        pv.inner().connect_web_process_terminated(move |view, reason| {
            let now = Instant::now();
            let mut r = recent.borrow_mut();
            r.retain(|t| now.duration_since(*t) < Duration::from_secs(60));
            if r.len() >= 3 {
                eprintln!("[nexum] {label}: web process ended ({reason:?}) again; not reloading");
                return;
            }
            r.push(now);
            eprintln!("[nexum] {label}: web process ended ({reason:?}); reloading");
            view.reload();
        });
    });
}

#[cfg(not(target_os = "linux"))]
fn reload_on_crash(_w: &tauri::WebviewWindow) {}

/// A web link the page wants opened outside the app: the system browser, for
/// http(s) only. Nothing else (file:, custom app schemes) is handed to the OS.
pub(crate) fn open_outside(app: &AppHandle, url: &url::Url) {
    if matches!(url.scheme(), "http" | "https") {
        os_open(app, url.as_str());
    }
}

/// Hand a web address or a folder to the system to open (browser, Explorer,
/// Finder).
///
/// Windows asks the shell directly. The opener plugin starts a hidden
/// PowerShell to do it there, which antivirus or policy can quietly stop:
/// every link in the app then did nothing.
///
/// Linux runs xdg-open itself with the desktop's own environment (host_env):
/// what this app changed for itself stopped the browser opening the link.
pub(crate) fn os_open(app: &AppHandle, target: &str) {
    #[cfg(target_os = "linux")]
    {
        let target = target.to_owned();
        let app = app.clone();
        // xdg-open can wait for the browser: not on the window's thread.
        std::thread::spawn(move || {
            if !linux_open(&target) {
                eprintln!("[nexum] xdg-open and gio could not open {target}; trying the opener");
                if let Err(e) = app.opener().open_url(&target, None::<&str>) {
                    eprintln!("[nexum] could not open {target}: {e}");
                }
            }
        });
    }
    #[cfg(windows)]
    {
        let target = target.to_owned();
        let app = app.clone();
        // Off the window's thread: the shell can take a moment, and this is
        // often called from inside a webview event.
        std::thread::spawn(move || {
            if !shell_open(&target) {
                eprintln!("[nexum] the shell could not open {target}; trying the opener");
                if let Err(e) = app.opener().open_url(&target, None::<&str>) {
                    eprintln!("[nexum] could not open {target}: {e}");
                }
            }
        });
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    if let Err(e) = app.opener().open_url(target, None::<&str>) {
        eprintln!("[nexum] could not open {target}: {e}");
    }
}

/// xdg-open, then gio, with the host's environment. True once one succeeds.
#[cfg(target_os = "linux")]
fn linux_open(target: &str) -> bool {
    use std::process::{Command, Stdio};
    for (prog, args) in [("xdg-open", &[][..]), ("gio", &["open"][..])] {
        let mut cmd = Command::new(prog);
        cmd.args(args).arg(target).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        host_env(&mut cmd);
        if matches!(cmd.status(), Ok(s) if s.success()) {
            return true;
        }
    }
    false
}

/// The environment the desktop gave us, for what we start (the browser):
/// without what linux_env set for this app (GDK_BACKEND=x11 on Wayland made a
/// browser already open under Wayland unreachable, so the link went nowhere),
/// and inside an AppImage ($APPDIR set) without any path entry that points
/// into the image (PATH, LD_LIBRARY_PATH, XDG_DATA_DIRS, GTK/GIO/GStreamer
/// module paths...), dropping the variable when nothing else is left.
#[cfg(target_os = "linux")]
fn host_env(cmd: &mut std::process::Command) {
    for key in OUR_ENV.get().map(|v| v.as_slice()).unwrap_or_default() {
        cmd.env_remove(key);
    }
    let Some(appdir) = std::env::var_os("APPDIR").filter(|d| d.len() > 1) else { return };
    let appdir = appdir.to_string_lossy().trim_end_matches('/').to_owned();
    let inside = |p: &str| p == appdir || p.starts_with(&format!("{appdir}/"));
    for (key, value) in std::env::vars_os() {
        let Some(v) = value.to_str() else { continue };
        if !v.contains(&appdir) {
            continue;
        }
        let kept: Vec<&str> = v.split(':').filter(|p| !p.is_empty() && !inside(p)).collect();
        if kept.is_empty() {
            cmd.env_remove(&key);
        } else {
            cmd.env(&key, kept.join(":"));
        }
    }
    for key in ["APPDIR", "APPIMAGE", "ARGV0", "OWD"] {
        cmd.env_remove(key);
    }
}

#[cfg(windows)]
fn shell_open(target: &str) -> bool {
    use windows_sys::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (verb, file) = (wide("open"), wide(target));
    // The shell wants COM on the calling thread (ShellExecute docs).
    unsafe {
        CoInitializeEx(std::ptr::null(), (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32);
        let r = ShellExecuteW(
            std::ptr::null_mut(), verb.as_ptr(), file.as_ptr(),
            std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL,
        );
        // Above 32 means it worked.
        (r as isize) > 32
    }
}

/// Pop-out windows (a sidebar pane on its own): labelled "popout-<pane>".
const POPOUT_PREFIX: &str = "popout-";

/// Send an event to the Nexum window and its pop-outs (the intel feed shows
/// in both). Jumps, scans and sounds stay with the main window only.
pub(crate) fn emit_to_site_windows<S: serde::Serialize + Clone>(app: &AppHandle, event: &str, payload: S) {
    let _ = app.emit_filter(event, payload, |t| match t {
        tauri::EventTarget::WebviewWindow { label } | tauri::EventTarget::Window { label } | tauri::EventTarget::Webview { label } => {
            label == "main" || label.starts_with(POPOUT_PREFIX)
        }
        _ => false,
    });
}

/// From the Nexum page: open a sidebar pane in a window of its own. The
/// address must be this server's (with ?popout=<pane>); the window gets the
/// same rules as the main one.
///
/// Async on purpose, like every command here that makes a window: on Windows
/// a window built inside a synchronous command deadlocks (a blank window that
/// won't respond or close; Tauri docs, wry#583).
#[tauri::command]
async fn open_popout(app: AppHandle, pane: String, title: String, url: String) -> Result<(), String> {
    if pane.is_empty() || pane.len() > 32 || !pane.chars().all(|c| c.is_ascii_alphabetic()) {
        return Err("bad pane".into());
    }
    let server = url::Url::parse(&app.state::<AppState>().settings.lock().unwrap().server_url)
        .map_err(|e| e.to_string())?;
    let target = url::Url::parse(&url).map_err(|e| e.to_string())?;
    if target.origin() != server.origin() || !target.query_pairs().any(|(k, v)| k == "popout" && v == pane) {
        return Err("not this server's pop-out".into());
    }
    let label = format!("{POPOUT_PREFIX}{pane}");
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.set_focus();
        return Ok(());
    }
    let title: String = title.chars().take(60).collect();
    let nav_app = app.clone();
    let on_top = app.state::<AppState>().settings.lock().unwrap().always_on_top;
    WebviewWindowBuilder::new(&app, label, WebviewUrl::External(target))
        .title(format!("{title} - Nexum"))
        .inner_size(420.0, 680.0)
        .min_inner_size(260.0, 200.0)
        .always_on_top(on_top)
        .on_navigation(move |t| {
            if allowed_in_window(t, &server) {
                return true;
            }
            open_outside(&nav_app, t);
            false
        })
        .on_new_window({
            let app = app.clone();
            move |t, _| {
                open_outside(&app, &t);
                tauri::webview::NewWindowResponse::Deny
            }
        })
        .build()
        .map(|w| {
            reload_on_crash(&w);
            // However it closes (its X, a crash), give the pane back to the
            // sidebar: the page in it may not get the chance to say so.
            let closed_app = app.clone();
            w.on_window_event(move |e| {
                if matches!(e, tauri::WindowEvent::Destroyed) {
                    let _ = closed_app.emit_to("main", "nexum://popout-closed", pane.clone());
                }
            });
        })
        .map_err(|e| e.to_string())
}

/// From the Nexum page: open a web link in the system browser. The page
/// sends its outside links here rather than relying on each webview's own
/// new-window handling. http(s) only, like any other link the app hands out.
#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let u = url::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err("not a web link".into());
    }
    open_outside(&app, &u);
    Ok(())
}

/// Close a pane's pop-out window (it was brought back to the sidebar).
#[tauri::command]
async fn close_popout(app: AppHandle, pane: String) {
    if let Some(w) = app.get_webview_window(&format!("{POPOUT_PREFIX}{pane}")) {
        let _ = w.destroy();
    }
}

/// Open the app's settings window (the intel feed's "Intel settings").
#[tauri::command]
async fn open_settings_window(app: AppHandle) {
    open_settings(&app);
}

/// "Preview" next to the intel sound in the settings window: the Nexum page
/// makes the sounds, so ask the main window to play it.
#[tauri::command]
fn preview_intel_sound(app: AppHandle, name: String) {
    if settings::INTEL_SOUNDS.contains(&name.as_str()) {
        let _ = app.emit_to("main", "nexum://intel-sound-preview", name);
    }
}

#[tauri::command]
fn desktop_info(app: AppHandle) -> serde_json::Value {
    serde_json::json!({ "version": app.package_info().version.to_string(), "store": STORE, "os": std::env::consts::OS })
}

// ── Commands for the app's own settings window ────────────────────────────

#[tauri::command]
fn get_settings(state: tauri::State<AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn intel_status(state: tauri::State<AppState>) -> Vec<intel::ChannelStatus> {
    state.intel_status.lock().unwrap().clone()
}

#[tauri::command]
fn default_chatlog_dir() -> Option<String> {
    eve_logs::default_dir().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn save_settings(app: AppHandle, state: tauri::State<AppState>, settings: Settings) -> Result<(), String> {
    let server = settings::normalise_server(&settings.server_url)
        .ok_or("The server must be an https:// address (or http://localhost).")?;
    let mut next = Settings {
        server_url: server,
        chatlog_dir: settings.chatlog_dir.filter(|d| !d.trim().is_empty()),
        intel_channels: {
            let mut seen = std::collections::HashSet::new();
            settings.intel_channels.iter()
                .map(|c| settings::normalise_channel(c))
                .filter(|c| !c.is_empty() && seen.insert(c.to_lowercase()))
                .collect()
        },
        ..settings
    };
    let (server_changed, login_changed) = {
        let mut cur = state.settings.lock().unwrap();
        // Not on the settings form: kept as it is.
        next.zoom = cur.zoom;
        next.linux_dmabuf = cur.linux_dmabuf;
        settings::normalise_pulse(&mut next);
        let changed = (cur.server_url != next.server_url, cur.start_at_login != next.start_at_login);
        *cur = next.clone();
        changed
    };
    if login_changed {
        set_start_at_login(&app, next.start_at_login);
    }
    settings::save(&app, &next)?;
    apply(&app, &next);
    // The intel feed lists the channels: tell it they changed.
    emit_to_site_windows(&app, "nexum://intel-channels", next.intel_channels.clone());
    // The site's permissions are tied to the server it was opened for, so a
    // new server means starting again.
    if server_changed {
        restart(&app);
    }
    Ok(())
}

/// Register (or remove) Nexum with the system's login items. A failure leaves
/// the setting showing what the system really does.
pub(crate) fn set_start_at_login(app: &AppHandle, on: bool) {
    if STORE {
        return;
    }
    let launcher = app.autolaunch();
    let _ = if on { launcher.enable() } else { launcher.disable() };
    let actual = launcher.is_enabled().unwrap_or(false);
    if actual != on {
        update(app, |s| s.start_at_login = actual);
    }
}

/// Apply settings that take effect without a restart.
fn apply(app: &AppHandle, s: &Settings) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_always_on_top(s.always_on_top);
        let _ = w.set_zoom(s.zoom);
    }
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_menu(menus::build_tray(app, s).ok());
    }
    menus::install_bar(app, s);
}

/// Rebuild the tray menu from the current state (after an update is found).
pub(crate) fn refresh_menu(app: &AppHandle) {
    let s = app.state::<AppState>().settings.lock().unwrap().clone();
    apply(app, &s);
}

pub(crate) fn update(app: &AppHandle, change: impl FnOnce(&mut Settings)) {
    let state = app.state::<AppState>();
    let next = {
        let mut s = state.settings.lock().unwrap();
        change(&mut s);
        s.clone()
    };
    let _ = settings::save(app, &next);
    apply(app, &next);
    // An open settings window shows the change (a menu or tray toggle).
    let _ = app.emit_to("settings", "nexum://settings", next);
}

// ── Windows ───────────────────────────────────────────────────────────────

pub(crate) fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn toggle_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let visible = w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false);
        let focused = w.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = w.hide();
        } else {
            show_main(app);
        }
    }
}

pub(crate) fn open_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title(tr("title"))
        .inner_size(540.0, 880.0)
        .resizable(true)
        .build();
}

/// Where the Nexum window may go: its own server, EVE's login and Steam's
/// login page (for EVE's "Log in with Steam"). Anything
/// else (a zKillboard link, Dotlan, the help pages of another site) opens in
/// the pilot's normal browser instead.
fn allowed_in_window(target: &url::Url, server: &url::Url) -> bool {
    match target.scheme() {
        "http" | "https" => {
            target.origin() == server.origin()
                || (target.scheme() == "https" && target.host_str() == Some(EVE_SSO_HOST))
                || (target.scheme() == "https"
                    && target.host_str() == Some(STEAM_LOGIN_HOST)
                    && STEAM_LOGIN_PATHS.iter().any(|p| target.path().starts_with(p)))
        }
        // about:blank only. data:/blob: pages could pose as Nexum inside
        // the app's own window.
        "about" => target.as_str() == "about:blank",
        _ => false,
    }
}

/// The tray's words in the system language, from the same strings file as the
/// settings window (ui/i18n.json), falling back to English.
pub(crate) fn tr(key: &str) -> String {
    static STRINGS: std::sync::OnceLock<serde_json::Value> = std::sync::OnceLock::new();
    let all = STRINGS.get_or_init(|| serde_json::from_str(include_str!("../../ui/i18n.json")).unwrap_or_default());
    let lang = sys_locale::get_locale().unwrap_or_default().chars().take(2).collect::<String>().to_lowercase();
    all.get(&lang).and_then(|l| l.get(key))
        .or_else(|| all.get("en").and_then(|l| l.get(key)))
        .and_then(|v| v.as_str())
        .unwrap_or(key)
        .to_string()
}

/// Linux: settle the windowing setup before GTK starts.
/// - Under Wayland, an app can't keep itself on top or listen for a global
///   shortcut, so run through XWayland (X11) when it's there. NEXUM_WAYLAND=1
///   keeps native Wayland.
/// - GTK's overlay scrollbars float over the page and cover controls at its
///   right edge (the sidebar's switches): use classic scrollbars.
/// - WebKit's DMA-BUF renderer: on some setups (seen on Debian, KDE Wayland,
///   AMD) GTK can't set up GL for it ("GTK failed to initialize GL") and the
///   window later goes white for good, with Reload not bringing it back. The
///   older renderer has neither problem, but pans the map less smoothly on
///   setups where DMA-BUF works, so the pilot can turn it back on
///   (Settings::linux_dmabuf, View menu and tray).
/// A variable the pilot set themselves is left alone.
#[cfg(target_os = "linux")]
fn linux_env() {
    let set = |k: &str| std::env::var_os(k).is_some_and(|v| !v.is_empty());
    let mut ours = Vec::new();
    if set("WAYLAND_DISPLAY") && set("DISPLAY") && !set("GDK_BACKEND") && !set("NEXUM_WAYLAND") {
        std::env::set_var("GDK_BACKEND", "x11");
        ours.push("GDK_BACKEND");
    }
    if !set("GTK_OVERLAY_SCROLLING") {
        std::env::set_var("GTK_OVERLAY_SCROLLING", "0");
        ours.push("GTK_OVERLAY_SCROLLING");
    }
    let own_dmabuf = set("WEBKIT_DISABLE_DMABUF_RENDERER");
    let _ = DMABUF_SET_BY_PILOT.set(own_dmabuf);
    if !own_dmabuf && !settings::read_early().linux_dmabuf {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        ours.push("WEBKIT_DISABLE_DMABUF_RENDERER");
    }
    let _ = OUR_ENV.set(ours);
}

/// The pilot started Nexum with WEBKIT_DISABLE_DMABUF_RENDERER set: that wins,
/// and the menu's graphics item is greyed out.
#[cfg(target_os = "linux")]
pub(crate) static DMABUF_SET_BY_PILOT: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

/// Is WebKit's DMA-BUF renderer in use in this run (the menu's tick).
#[cfg(target_os = "linux")]
pub(crate) fn dmabuf_on() -> bool {
    std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER").map_or(true, |v| v.is_empty() || v == "0")
}

/// Start again. On Linux, first drop what linux_env set for this run: the new
/// process inherits our environment and would take those values for the
/// pilot's own, so a changed graphics setting would never apply.
pub(crate) fn restart(app: &AppHandle) -> ! {
    #[cfg(target_os = "linux")]
    for key in OUR_ENV.get().map(|v| v.as_slice()).unwrap_or_default() {
        std::env::remove_var(key);
    }
    app.restart()
}

/// What linux_env set for this app alone, to leave out of what it starts.
#[cfg(target_os = "linux")]
static OUR_ENV: std::sync::OnceLock<Vec<&'static str>> = std::sync::OnceLock::new();

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    linux_env();
    let builder = tauri::Builder::default();
    let builder = if STORE { builder } else { builder.plugin(tauri_plugin_updater::Builder::new().build()) };
    builder
        // Menu bar and tray items both land here (menus.rs).
        .on_menu_event(|app, event| menus::handle(app, event.id().as_ref()))
        // A second launch just brings the first window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_clipboard_manager::init())
        // Start at login: the system runs Nexum with START_HIDDEN_ARG.
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![START_HIDDEN_ARG])))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        // The save dialog for save_file. The site gets no dialog permissions
        // of its own: only this app's code opens one.
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_main(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            notify,
            desktop_info,
            get_settings,
            save_settings,
            default_chatlog_dir,
            intel_status,
            preview_intel_sound,
            overlay::overlay_update,
            open_popout,
            close_popout,
            overlay::overlay_state,
            intel_feed,
            save_file,
            open_settings_window,
            attention,
            open_external,
            cache::clear_cache
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let mut s = settings::load(&handle);
            // The pilot may have changed it in the system's own settings since.
            if let Ok(on) = handle.autolaunch().is_enabled() {
                s.start_at_login = on && !STORE;
            }
            // Started by the system at login: stay in the tray until wanted.
            let start_hidden = std::env::args().any(|a| a == START_HIDDEN_ARG);
            app.manage(AppState {
                settings: Mutex::new(s.clone()),
                update_version: Mutex::new(None),
                intel_status: Mutex::new(Vec::new()),
                intel_history: Mutex::new(std::collections::VecDeque::new()),
            });

            let server = url::Url::parse(&s.server_url)?;

            // The Nexum site may listen for the app's events and call its
            // commands, for this server's pages only, in the main window only.
            app.add_capability(
                CapabilityBuilder::new("nexum-site")
                    .remote(format!("{}/*", s.server_url))
                    .window("main")
                    .window("popout-*")
                    .permission("core:event:allow-listen")
                    .permission("core:event:allow-unlisten")
                    .permission("allow-notify")
                    .permission("allow-desktop-info")
                    .permission("allow-intel-feed")
                    .permission("allow-open-settings-window")
                    .permission("allow-attention")
                    .permission("allow-overlay-update")
                    .permission("allow-open-popout")
                    .permission("allow-close-popout")
                    .permission("allow-save-file")
                    .permission("allow-open-external"),
            )?;

            let nav_server = server.clone();
            let nav_app = handle.clone();
            let main_window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(server.clone()))
                .title("Nexum")
                .inner_size(1440.0, 900.0)
                .min_inner_size(900.0, 600.0)
                .always_on_top(s.always_on_top)
                .visible(!start_hidden)
                .on_navigation(move |target| {
                    if allowed_in_window(target, &nav_server) {
                        return true;
                    }
                    // Web links go to the system browser.
                    open_outside(&nav_app, target);
                    false
                })
                // A link that opens a new window (target="_blank": killmails,
                // zKillboard, Dotlan) goes to the system browser too. Without
                // this the webview dropped it and the click did nothing.
                .on_new_window({
                    let app = handle.clone();
                    move |target, _| {
                        open_outside(&app, &target);
                        tauri::webview::NewWindowResponse::Deny
                    }
                })
                .build()?;
            reload_on_crash(&main_window);
            apply(&handle, &s);

            // Some Linux desktops have no tray (GNOME without an extension):
            // carry on without one; the window's menu has the same items.
            let _ = TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().expect("app icon"))
                .tooltip("Nexum")
                .menu(&menus::build_tray(&handle, &s)?)
                .build(app);

            // Taken by another app: carry on without it.
            let _ = handle.global_shortcut().register(TOGGLE_SHORTCUT);

            eve_logs::start(handle.clone());
            combat::start(handle.clone());
            if s.overlay {
                overlay::show(&handle, true);
            }
            scan_clip::start(handle.clone());
            intel::start(handle.clone());
            if !STORE {
                updater::start(handle);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Nexum");
}

#[cfg(test)]
mod tests {
    use super::{allowed_in_window, percent_decode, safe_file_name};

    #[test]
    fn save_names() {
        assert_eq!(safe_file_name("My_Map.json"), "My_Map.json");
        assert_eq!(safe_file_name("../../.bashrc"), "bashrc");
        assert_eq!(safe_file_name("C:\\Windows\\evil.exe"), "evil.exe");
        assert_eq!(safe_file_name("a\nb:c?.png"), "abc.png");
        assert_eq!(safe_file_name(""), "nexum-export");
        assert_eq!(safe_file_name("..."), "nexum-export");
        assert_eq!(safe_file_name(&"x".repeat(500)).len(), 120);
        assert_eq!(percent_decode("nexum_Home_2026-11-21.png"), "nexum_Home_2026-11-21.png");
        assert_eq!(percent_decode("a%20b%2Bc%26d.csv"), "a b+c&d.csv");
    }

    #[test]
    fn navigation() {
        let server = url::Url::parse("https://eve-nexum.com").unwrap();
        let ok = |u: &str| allowed_in_window(&url::Url::parse(u).unwrap(), &server);
        assert!(ok("https://eve-nexum.com/map"));
        assert!(ok("https://login.eveonline.com/v2/oauth/authorize?x=1"));
        assert!(!ok("http://login.eveonline.com/v2/oauth/authorize?x=1"));
        assert!(!ok("https://zkillboard.com/kill/1/"));
        // EVE's "Log in with Steam": only Steam's login pages stay in the app.
        assert!(ok("https://steamcommunity.com/oauth/login?response_type=code&client_id=x"));
        assert!(ok("https://steamcommunity.com/oauth/loginform/?goto=x"));
        assert!(!ok("http://steamcommunity.com/oauth/login"));
        assert!(ok("https://steamcommunity.com/login/home/?goto=x"));
        assert!(ok("https://steamcommunity.com/openid/login?openid.mode=checkid_setup"));
        assert!(!ok("http://steamcommunity.com/openid/login"));
        assert!(!ok("https://steamcommunity.com/id/someone"));
        assert!(!ok("https://steamcommunity.com.evil.example/openid/login"));
        assert!(!ok("http://eve-nexum.com/"));
        assert!(!ok("https://eve-nexum.com.evil.example/"));
        assert!(!ok("file:///etc/passwd"));
        assert!(!ok("data:text/html,<h1>Log in to Nexum</h1>"));
        assert!(!ok("blob:https://eve-nexum.com/1234"));
        assert!(ok("about:blank"));
    }
}
