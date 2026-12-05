use std::path::PathBuf;

use clap::Parser;
use gittd_server::{default_data_dir, run_server, ServerConfig, ServerMode};

#[derive(Debug, Parser)]
#[command(
    name = "gittd-server",
    version,
    about = "Git TD - Fast, security-first Git client (Desktop & Web server)"
)]
struct Cli {
    /// Run in Web Server mode (default port 3141) instead of Desktop App mode
    #[arg(long)]
    web: bool,

    /// Port to bind on 127.0.0.1 (defaults to 0 in desktop mode, 3141 in --web mode)
    #[arg(long)]
    port: Option<u16>,

    /// Do not automatically launch the desktop window or browser
    #[arg(long)]
    no_open: bool,

    /// Optional repository directory to open on startup
    #[arg(long)]
    repo: Option<PathBuf>,

    /// Optional custom data directory for vault, audit log, and webview profile
    #[arg(long)]
    data_dir: Option<PathBuf>,
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();
    let mode = if cli.web {
        ServerMode::Web
    } else {
        ServerMode::Desktop
    };
    let port = cli.port.unwrap_or(if cli.web { 3141 } else { 0 });
    let cfg = ServerConfig {
        mode,
        port,
        no_open: cli.no_open,
        data_dir: cli.data_dir.unwrap_or_else(default_data_dir),
        initial_repo: cli.repo,
    };

    if let Err(err) = run_server(cfg).await {
        eprintln!("Git TD server error: {err}");
        std::process::exit(1);
    }
}
