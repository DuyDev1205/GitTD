use std::path::{Path, PathBuf};
use std::process::Command;

use crate::state::ServerMode;

pub fn launch_ui(url: &str, mode: ServerMode, data_dir: &Path) {
    match mode {
        ServerMode::Desktop => {
            if try_launch_chromeless_app(url, data_dir) {
                return;
            }
            open_in_default_browser(url);
        }
        ServerMode::Web => {
            open_in_default_browser(url);
        }
    }
}

fn try_launch_chromeless_app(url: &str, data_dir: &Path) -> bool {
    let webview_dir = data_dir.join("webview");
    let _ = std::fs::create_dir_all(&webview_dir);

    for browser in candidate_browsers() {
        if !browser.exists() {
            continue;
        }
        let mut cmd = Command::new(&browser);
        cmd.arg(format!("--app={url}"))
            .arg(format!("--user-data-dir={}", webview_dir.display()))
            .arg("--window-size=1440,900")
            .arg("--class=GitTD")
            .arg("--no-first-run")
            .arg("--disable-default-apps");

        if cmd.spawn().is_ok() {
            return true;
        }
    }
    false
}

fn candidate_browsers() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    #[cfg(windows)]
    {
        if let Some(pf86) = std::env::var_os("ProgramFiles(x86)") {
            paths.push(PathBuf::from(&pf86).join("Microsoft/Edge/Application/msedge.exe"));
            paths.push(PathBuf::from(&pf86).join("Google/Chrome/Application/chrome.exe"));
        }
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            paths.push(PathBuf::from(&pf).join("Microsoft/Edge/Application/msedge.exe"));
            paths.push(PathBuf::from(&pf).join("Google/Chrome/Application/chrome.exe"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            paths.push(PathBuf::from(&local).join("Microsoft/Edge/Application/msedge.exe"));
            paths.push(PathBuf::from(&local).join("Google/Chrome/Application/chrome.exe"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        paths.push(PathBuf::from(
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ));
        paths.push(PathBuf::from(
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ));
        paths.push(PathBuf::from(
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for bin in ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"] {
            if let Some(found) = find_in_path(bin) {
                paths.push(found);
            }
        }
    }
    paths
}

#[cfg(all(unix, not(target_os = "macos")))]
fn find_in_path(bin: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn open_in_default_browser(url: &str) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", url]);
        crate::hide_std_console_window(&mut cmd);
        let _ = cmd.spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
}
