// Settings > Clear cache: the main window's cached files (the HTTP disk and
// memory caches, and the page's Cache Storage), then a reload. Cookies, the
// page's local storage and the login stay, so the pilot stays signed in and
// keeps their settings. Tauri only offers "clear everything" (which signs
// them out), so this asks each platform's webview directly.

use tauri::{AppHandle, Manager};

/// Reload the main window, once its webview has finished clearing.
fn reload(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.reload();
    }
}

#[tauri::command]
pub fn clear_cache(app: AppHandle) -> Result<(), String> {
    let w = app.get_webview_window("main").ok_or("no main window")?;
    let app2 = app.clone();
    w.with_webview(move |pv| clear(pv, app2)).map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
fn clear(pv: tauri::webview::PlatformWebview, app: AppHandle) {
    use webkit2gtk::{WebViewExt, WebsiteDataManagerExtManual, WebsiteDataTypes};
    let Some(mgr) = pv.inner().website_data_manager() else { return reload(&app) };
    let types = WebsiteDataTypes::DISK_CACHE
        | WebsiteDataTypes::MEMORY_CACHE
        | WebsiteDataTypes::OFFLINE_APPLICATION_CACHE;
    // A timespan of 0 is "from the beginning".
    mgr.clear(types, webkit2gtk::glib::TimeSpan::from_seconds(0), None::<&webkit2gtk::gio::Cancellable>, move |_| {
        reload(&app);
    });
}

#[cfg(windows)]
fn clear(pv: tauri::webview::PlatformWebview, app: AppHandle) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile2, ICoreWebView2_13, COREWEBVIEW2_BROWSING_DATA_KINDS,
        COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE, COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE,
    };
    use windows_core::Interface;
    let profile = unsafe {
        pv.controller()
            .CoreWebView2()
            .and_then(|c| c.cast::<ICoreWebView2_13>())
            .and_then(|c| c.Profile())
            .and_then(|p| p.cast::<ICoreWebView2Profile2>())
    };
    let Ok(profile) = profile else { return reload(&app) };
    let kinds = COREWEBVIEW2_BROWSING_DATA_KINDS(
        COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE.0 | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE.0,
    );
    let done = app.clone();
    let handler = webview2_com::ClearBrowsingDataCompletedHandler::create(Box::new(move |_| {
        reload(&done);
        Ok(())
    }));
    if unsafe { profile.ClearBrowsingData(kinds, &handler) }.is_err() {
        reload(&app);
    }
}

#[cfg(target_os = "macos")]
fn clear(pv: tauri::webview::PlatformWebview, app: AppHandle) {
    use objc2_foundation::{NSDate, NSSet, NSString};
    use objc2_web_kit::{
        WKWebView, WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeFetchCache, WKWebsiteDataTypeMemoryCache,
    };
    unsafe {
        let view: &WKWebView = &*pv.inner().cast();
        let store = view.configuration().websiteDataStore();
        let types: [&NSString; 3] =
            [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache, WKWebsiteDataTypeFetchCache];
        let set = NSSet::from_slice(&types);
        let since = NSDate::distantPast();
        let block = block2::RcBlock::new(move || reload(&app));
        store.removeDataOfTypes_modifiedSince_completionHandler(&set, &since, &block);
    }
}

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
fn clear(_pv: tauri::webview::PlatformWebview, app: AppHandle) {
    reload(&app);
}
