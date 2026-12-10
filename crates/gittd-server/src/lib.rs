pub mod assets;
pub mod changelog;
pub mod dto;
pub mod error;
pub mod launcher;
pub mod os_store;
pub mod pty;
pub mod routes;
pub mod security_mw;
pub mod state;
pub mod updater;

use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use tokio::net::TcpListener;

pub use routes::build_router;
pub use state::{default_data_dir, generate_session_token, AppState, ServerMode};

#[allow(unused_variables, dead_code)]
pub(crate) fn hide_std_console_window(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

#[allow(unused_variables, dead_code)]
pub(crate) fn hide_tokio_console_window(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub mode: ServerMode,
    pub port: u16,
    pub no_open: bool,
    pub data_dir: PathBuf,
    pub initial_repo: Option<PathBuf>,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            mode: ServerMode::Desktop,
            port: 0,
            no_open: false,
            data_dir: default_data_dir(),
            initial_repo: None,
        }
    }
}

pub struct EmbeddedServerHandle {
    pub port: u16,
    pub token: String,
    pub state: Arc<AppState>,
    pub join_handle: tokio::task::JoinHandle<()>,
}

async fn bind_loopback_with_fallback(requested_port: u16) -> Result<TcpListener, std::io::Error> {
    if requested_port != 0 {
        return TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, requested_port))).await;
    }
    for candidate in 47831..=47839 {
        if let Ok(listener) =
            TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, candidate))).await
        {
            return Ok(listener);
        }
    }
    TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).await
}

/// Starts an embedded loopback Git TD server (preferring `127.0.0.1:47831..=47839` for stable origin persistence, falling back to `:0`).
pub async fn spawn_embedded_server() -> Result<EmbeddedServerHandle, std::io::Error> {
    let token = generate_session_token();
    let state = AppState::new(ServerMode::Desktop, default_data_dir(), token.clone()).await;
    let router = build_router(state.clone());
    let listener = bind_loopback_with_fallback(0).await?;
    let port = listener.local_addr()?.port();
    state.server_port.store(port, Ordering::Relaxed);

    let join_handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    Ok(EmbeddedServerHandle {
        port,
        token,
        state,
        join_handle,
    })
}

/// Runs the Git TD server CLI lifecycle (binds strictly to `127.0.0.1`, optionally launches UI, waits for Ctrl+C).
pub async fn run_server(cfg: ServerConfig) -> Result<(), Box<dyn std::error::Error>> {
    let token = generate_session_token();
    let state = AppState::new(cfg.mode, cfg.data_dir.clone(), token.clone()).await;

    if let Some(ref repo_path) = cfg.initial_repo {
        if let Ok(info) = gittd_core::open_repo(repo_path).await {
            state
                .remember_repo(info.path, info.name, info.head_branch)
                .await;
        }
    }

    let router = build_router(state.clone());
    let listener = bind_loopback_with_fallback(cfg.port).await?;
    let actual_port = listener.local_addr()?.port();
    state.server_port.store(actual_port, Ordering::Relaxed);

    let base_url = format!("http://127.0.0.1:{actual_port}");
    let auth_url = format!("{base_url}/?token={token}");

    println!("Git TD v{} ({} mode)", state.version, state.mode.as_str());
    println!("Listening on {base_url}");
    if cfg.no_open {
        println!("Session URL: {auth_url}");
    }

    if !cfg.no_open {
        launcher::launch_ui(&auth_url, cfg.mode, &cfg.data_dir);
    }

    axum::serve(listener, router)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;

    Ok(())
}
