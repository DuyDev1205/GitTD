use serde::Serialize;
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

#[derive(Debug, Serialize)]
pub struct DesktopBootstrap {
    pub api_base: String,
    pub token: String,
    pub version: &'static str,
    pub platform: &'static str,
    pub arch: &'static str,
}

#[tauri::command]
fn gittd_desktop_info(state: tauri::State<'_, DesktopState>) -> DesktopBootstrap {
    DesktopBootstrap {
        api_base: state.api_base.clone(),
        token: state.token.clone(),
        version: env!("CARGO_PKG_VERSION"),
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

struct DesktopState {
    api_base: String,
    token: String,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let rt = tokio::runtime::Runtime::new().expect("failed to create tokio runtime");
    let handle = rt.block_on(async {
        gittd_server::spawn_embedded_server()
            .await
            .expect("failed to start embedded Git TD backend server")
    });

    let api_base = format!("http://127.0.0.1:{}", handle.port);
    let token = handle.token.clone();
    let launch_url: Url = format!("http://127.0.0.1:{}/?token={}", handle.port, handle.token)
        .parse()
        .expect("valid loopback launch URL");

    let init_script = format!(
        "window.__GITTD_API_BASE__ = {}; window.__GITTD_TOKEN__ = {};",
        serde_json::to_string(&api_base).unwrap_or_else(|_| "\"\"".to_string()),
        serde_json::to_string(&token).unwrap_or_else(|_| "\"\"".to_string()),
    );

    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .manage(DesktopState { api_base, token })
        .invoke_handler(tauri::generate_handler![gittd_desktop_info])
        .setup(move |app| {
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;

            let mut builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(launch_url.clone()),
            )
            .title("Git TD")
            .inner_size(1440.0, 900.0)
            .min_inner_size(1024.0, 680.0)
            .resizable(true)
            .center()
            .initialization_script(&init_script);

            #[cfg(target_os = "macos")]
            {
                builder = builder
                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                    .hidden_title(true);
            }

            builder.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Git TD desktop application");
}
