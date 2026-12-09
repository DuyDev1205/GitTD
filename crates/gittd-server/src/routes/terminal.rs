use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Path as AxumPath, Query, State};
use axum::response::Response;
use axum::Json;
use gittd_security::verify_bearer_token;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::error::ApiError;
use crate::pty::{PtyEvent, PtySession};
use crate::routes::validate_terminal_dir;
use crate::state::{generate_session_token, AppState};

const MAX_INITIAL_BUFFER_BYTES: usize = 64 * 1024;
const TICKET_TTL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone)]
pub enum TerminalEvent {
    Output(Vec<u8>),
    Exit(i32),
}

struct TicketRecord {
    secret: String,
    issued_at: Instant,
}

pub struct TerminalSessionEntry {
    pub session_id: String,
    pub title: String,
    pub shell: String,
    pub cwd: String,
    pub pty: Arc<PtySession>,
    ticket: Mutex<Option<TicketRecord>>,
    initial_buffer: Mutex<Vec<u8>>,
    exited_code: Mutex<Option<i32>>,
    events_tx: broadcast::Sender<TerminalEvent>,
}

impl TerminalSessionEntry {
    pub fn consume_ticket(&self, provided: &str) -> bool {
        let mut guard = self.ticket.lock().expect("terminal ticket lock");
        let Some(rec) = guard.as_ref() else {
            return false;
        };
        if rec.issued_at.elapsed() > TICKET_TTL {
            *guard = None;
            return false;
        }
        if verify_bearer_token(&rec.secret, provided.trim()) {
            *guard = None;
            true
        } else {
            false
        }
    }

    pub fn issue_ticket(&self) -> (Option<String>, Option<i32>) {
        if let Some(code) = *self.exited_code.lock().expect("exited_code lock") {
            return (None, Some(code));
        }
        let ticket = generate_session_token();
        let mut guard = self.ticket.lock().expect("terminal ticket lock");
        *guard = Some(TicketRecord {
            secret: ticket.clone(),
            issued_at: Instant::now(),
        });
        (Some(ticket), None)
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateTerminalSessionRequest {
    pub path: String,
    pub shell: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

#[derive(Debug, Serialize)]
pub struct CreateTerminalSessionResponse {
    pub session_id: String,
    pub title: String,
    pub shell: String,
    pub cwd: String,
    pub ticket: String,
}

#[derive(Debug, Serialize)]
pub struct TerminalTicketResponse {
    pub session_id: String,
    pub ticket: String,
    pub exited: bool,
    pub exit_code: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct TerminalWsQuery {
    pub session_id: String,
    pub ticket: String,
    #[serde(default)]
    pub replay: Option<String>,
}

impl TerminalWsQuery {
    pub fn replay_enabled(&self) -> bool {
        !matches!(
            self.replay
                .as_deref()
                .map(str::trim)
                .map(str::to_ascii_lowercase)
                .as_deref(),
            Some("0" | "false" | "no" | "off")
        )
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ClientWsFrame {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
}

pub fn normalize_integrated_shell(raw: Option<&str>) -> Result<&'static str, ApiError> {
    match raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        None | Some("auto") => Ok("auto"),
        Some("powershell") => Ok("powershell"),
        Some("pwsh") => Ok("pwsh"),
        Some("git-bash") => Ok("git-bash"),
        Some("cmd") => Ok("cmd"),
        Some("zsh") => Ok("zsh"),
        Some("bash") => Ok("bash"),
        Some("sh") => Ok("sh"),
        Some("terminal") => Ok("terminal"),
        Some(other) => Err(ApiError::bad_request(format!(
            "unsupported integrated terminal shell '{other}'"
        ))),
    }
}

fn generate_session_id() -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

pub async fn create_terminal_session_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CreateTerminalSessionRequest>,
) -> Result<Json<CreateTerminalSessionResponse>, ApiError> {
    let dir = validate_terminal_dir(&req.path)?;
    let shell_req = normalize_integrated_shell(req.shell.as_deref())?;
    let cols = req.cols.unwrap_or(100).clamp(20, 400);
    let rows = req.rows.unwrap_or(28).clamp(5, 160);

    let cwd_str = dir.to_string_lossy().to_string();
    let dir_clone = dir.clone();
    let spawned = tokio::task::spawn_blocking(move || {
        PtySession::spawn(&dir_clone, shell_req, cols, rows)
    })
    .await
    .map_err(|e| ApiError::internal(format!("terminal spawn task failed: {e}")))?
    .map_err(ApiError::internal)?;

    let session_id = generate_session_id();
    let ticket = generate_session_token();
    let (events_tx, _) = broadcast::channel::<TerminalEvent>(1024);

    let entry = Arc::new(TerminalSessionEntry {
        session_id: session_id.clone(),
        title: spawned.title.clone(),
        shell: spawned.shell_label.clone(),
        cwd: cwd_str.clone(),
        pty: Arc::new(spawned.session),
        ticket: Mutex::new(Some(TicketRecord {
            secret: ticket.clone(),
            issued_at: Instant::now(),
        })),
        initial_buffer: Mutex::new(Vec::new()),
        exited_code: Mutex::new(None),
        events_tx,
    });

    {
        let mut sessions = state.terminal_sessions.lock().await;
        sessions.insert(session_id.clone(), Arc::clone(&entry));
    }

    let pump_entry = Arc::clone(&entry);
    let mut rx = spawned.events;
    tokio::spawn(async move {
        while let Some(ev) = rx.recv().await {
            match ev {
                PtyEvent::Output(bytes) => {
                    {
                        let mut buf = pump_entry
                            .initial_buffer
                            .lock()
                            .expect("initial_buffer lock");
                        buf.extend_from_slice(&bytes);
                        if buf.len() > MAX_INITIAL_BUFFER_BYTES {
                            let excess = buf.len() - MAX_INITIAL_BUFFER_BYTES;
                            buf.drain(0..excess);
                        }
                    }
                    let _ = pump_entry.events_tx.send(TerminalEvent::Output(bytes));
                }
                PtyEvent::Exit(code) => {
                    {
                        let mut exited = pump_entry.exited_code.lock().expect("exited_code lock");
                        *exited = Some(code);
                    }
                    let _ = pump_entry.events_tx.send(TerminalEvent::Exit(code));
                    break;
                }
            }
        }
    });

    state.record_audit(
        "terminal.session_create",
        "user",
        &cwd_str,
        "success",
        &format!("Created integrated PTY session ({})", spawned.shell_label),
    );

    Ok(Json(CreateTerminalSessionResponse {
        session_id,
        title: spawned.title,
        shell: spawned.shell_label,
        cwd: cwd_str,
        ticket,
    }))
}

pub async fn issue_terminal_ticket_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(session_id): AxumPath<String>,
) -> Result<Json<TerminalTicketResponse>, ApiError> {
    let entry = {
        let sessions = state.terminal_sessions.lock().await;
        sessions.get(&session_id).cloned()
    }
    .ok_or_else(|| ApiError::not_found("terminal session not found"))?;

    let (ticket, exit_code) = entry.issue_ticket();
    let exited = exit_code.is_some();
    Ok(Json(TerminalTicketResponse {
        session_id: entry.session_id.clone(),
        ticket: ticket.unwrap_or_default(),
        exited,
        exit_code,
    }))
}

pub async fn terminal_ws_handler(
    State(state): State<Arc<AppState>>,
    Query(q): Query<TerminalWsQuery>,
    req: axum::extract::Request,
) -> Result<Response, ApiError> {
    let entry = {
        let sessions = state.terminal_sessions.lock().await;
        sessions.get(&q.session_id).cloned()
    }
    .ok_or_else(|| ApiError::unauthorized("invalid or expired terminal session"))?;

    if !entry.consume_ticket(&q.ticket) {
        return Err(ApiError::unauthorized(
            "invalid, expired, or already-used terminal session ticket",
        ));
    }

    let replay = q.replay_enabled();
    let (mut parts, _body) = req.into_parts();
    let ws = WebSocketUpgrade::from_request_parts(&mut parts, &state)
        .await
        .map_err(|e| ApiError::bad_request(format!("websocket upgrade required: {e}")))?;

    Ok(ws.on_upgrade(move |socket| handle_terminal_socket(socket, entry, replay)))
}

async fn handle_terminal_socket(
    mut socket: WebSocket,
    entry: Arc<TerminalSessionEntry>,
    replay: bool,
) {
    let (init_bytes, mut rx, already_exited) = {
        let buf = entry.initial_buffer.lock().expect("initial_buffer lock");
        let rx = entry.events_tx.subscribe();
        let exited = *entry.exited_code.lock().expect("exited_code lock");
        (buf.clone(), rx, exited)
    };

    if replay && !init_bytes.is_empty() && socket.send(Message::Binary(init_bytes)).await.is_err() {
        return;
    }

    if let Some(code) = already_exited {
        let exit_json = serde_json::json!({ "type": "exit", "code": code }).to_string();
        let _ = socket.send(Message::Text(exit_json)).await;
        return;
    }

    let ping_start = tokio::time::Instant::now() + Duration::from_secs(20);
    let mut ping_interval = tokio::time::interval_at(ping_start, Duration::from_secs(20));
    ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            ev = rx.recv() => {
                match ev {
                    Ok(TerminalEvent::Output(bytes)) => {
                        if socket.send(Message::Binary(bytes)).await.is_err() {
                            break;
                        }
                    }
                    Ok(TerminalEvent::Exit(code)) => {
                        let exit_json = serde_json::json!({ "type": "exit", "code": code }).to_string();
                        let _ = socket.send(Message::Text(exit_json)).await;
                        break;
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            _ = ping_interval.tick() => {
                if socket.send(Message::Ping(Vec::new())).await.is_err() {
                    break;
                }
            }
            msg = socket.recv() => {
                match msg {
                    Some(Ok(Message::Text(txt))) => {
                        if let Ok(frame) = serde_json::from_str::<ClientWsFrame>(&txt) {
                            match frame {
                                ClientWsFrame::Input { data } => {
                                    let _ = entry.pty.write_input(data.as_bytes());
                                }
                                ClientWsFrame::Resize { cols, rows } => {
                                    let _ = entry.pty.resize(cols.clamp(20, 400), rows.clamp(5, 160));
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Binary(bytes))) => {
                        let _ = entry.pty.write_input(&bytes);
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => {}
                }
            }
        }
    }
}

pub async fn close_terminal_session_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(session_id): AxumPath<String>,
) -> Json<serde_json::Value> {
    let removed = {
        let mut sessions = state.terminal_sessions.lock().await;
        sessions.remove(&session_id)
    };
    if let Some(entry) = removed {
        let pty = Arc::clone(&entry.pty);
        let _ = tokio::task::spawn_blocking(move || pty.kill()).await;
        state.record_audit(
            "terminal.session_close",
            "user",
            &entry.cwd,
            "success",
            &format!("Closed integrated PTY session {}", entry.session_id),
        );
    }
    Json(serde_json::json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn integrated_shell_allowlist_checks() {
        assert_eq!(normalize_integrated_shell(None).unwrap(), "auto");
        for allowed in [
            "auto",
            "powershell",
            "pwsh",
            "git-bash",
            "cmd",
            "zsh",
            "bash",
            "sh",
            "terminal",
            " PowerShell ",
        ] {
            assert!(
                normalize_integrated_shell(Some(allowed)).is_ok(),
                "expected '{allowed}' to be accepted"
            );
        }
        for bad in ["explorer", "finder", "calc.exe", "bash -c id"] {
            assert!(
                normalize_integrated_shell(Some(bad)).is_err(),
                "expected '{bad}' to be rejected"
            );
        }
    }

    #[tokio::test]
    async fn live_pty_roundtrip_echo_and_kill() {
        let tmp = TempDir::new().expect("create temp dir");
        #[cfg(windows)]
        let shell = "cmd";
        #[cfg(unix)]
        let shell = "sh";

        let mut spawned =
            PtySession::spawn(tmp.path(), shell, 100, 28).expect("spawn live PTY");
        spawned
            .session
            .write_input(b"echo GITTD_PTY_ALIVE\r\n")
            .expect("write echo command");

        let mut captured = Vec::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        let mut found = false;

        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_millis(250), spawned.events.recv()).await {
                Ok(Some(PtyEvent::Output(chunk))) => {
                    captured.extend_from_slice(&chunk);
                    if String::from_utf8_lossy(&captured).contains("GITTD_PTY_ALIVE") {
                        found = true;
                        break;
                    }
                }
                Ok(Some(PtyEvent::Exit(_))) | Ok(None) => break,
                Err(_) => {}
            }
        }

        spawned.session.kill();
        assert!(
            found,
            "expected GITTD_PTY_ALIVE in PTY output, got: {}",
            String::from_utf8_lossy(&captured)
        );
    }

    #[test]
    fn issue_ticket_reissues_single_use_tickets_and_respects_exit() {
        let tmp = TempDir::new().expect("create temp dir");
        #[cfg(windows)]
        let shell = "cmd";
        #[cfg(unix)]
        let shell = "sh";

        let spawned = PtySession::spawn(tmp.path(), shell, 100, 28).expect("spawn live PTY");
        let (events_tx, _) = broadcast::channel::<TerminalEvent>(16);
        let entry = TerminalSessionEntry {
            session_id: "sess-test".to_string(),
            title: spawned.title,
            shell: spawned.shell_label,
            cwd: tmp.path().to_string_lossy().to_string(),
            pty: Arc::new(spawned.session),
            ticket: Mutex::new(None),
            initial_buffer: Mutex::new(Vec::new()),
            exited_code: Mutex::new(None),
            events_tx,
        };

        let (t1, code1) = entry.issue_ticket();
        let t1 = t1.expect("live session issues ticket");
        assert!(code1.is_none());
        assert!(entry.consume_ticket(&t1));
        assert!(!entry.consume_ticket(&t1));

        let (t2, code2) = entry.issue_ticket();
        let t2 = t2.expect("live session re-issues ticket");
        assert!(code2.is_none());
        assert_ne!(t1, t2);
        assert!(entry.consume_ticket(&t2));
        assert!(!entry.consume_ticket(&t2));

        *entry.exited_code.lock().unwrap() = Some(42);
        let (t3, code3) = entry.issue_ticket();
        assert!(t3.is_none());
        assert_eq!(code3, Some(42));

        entry.pty.kill();
    }

    #[test]
    fn terminal_ws_query_replay_flag_parses_strings_and_defaults() {
        let mk = |replay: Option<&str>| TerminalWsQuery {
            session_id: "s".to_string(),
            ticket: "t".to_string(),
            replay: replay.map(str::to_string),
        };
        assert!(mk(None).replay_enabled());
        assert!(mk(Some("1")).replay_enabled());
        assert!(mk(Some("true")).replay_enabled());
        assert!(!mk(Some("0")).replay_enabled());
        assert!(!mk(Some("false")).replay_enabled());
        assert!(!mk(Some("no")).replay_enabled());
    }
}
