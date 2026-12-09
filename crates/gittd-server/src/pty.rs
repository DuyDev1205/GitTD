use tokio::sync::mpsc;

#[derive(Debug, Clone)]
pub enum PtyEvent {
    Output(Vec<u8>),
    Exit(i32),
}

pub struct PtySpawned {
    pub session: PtySession,
    pub events: mpsc::UnboundedReceiver<PtyEvent>,
    pub shell_label: String,
    pub title: String,
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex, OnceLock};

    use tokio::sync::mpsc;

    use super::{PtyEvent, PtySpawned};

    type WinHandle = *mut c_void;
    type Hpcon = *mut c_void;
    type WinBool = i32;
    type WinDword = u32;
    type WinHresult = i32;

    const PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE: usize = 0x0002_0016;
    // Required with null std handles so a parent with redirected stdio pipes (Tauri / cargo test)
    // does not leak its own pipes into the ConPTY child instead of wiring CONIN$/CONOUT$.
    const STARTF_USESTDHANDLES: WinDword = 0x0000_0100;
    const EXTENDED_STARTUPINFO_PRESENT: WinDword = 0x0008_0000;
    const INFINITE: WinDword = 0xFFFF_FFFF;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Coord {
        x: i16,
        y: i16,
    }

    #[repr(C)]
    struct SecurityAttributes {
        n_length: WinDword,
        lp_security_descriptor: *mut c_void,
        b_inherit_handle: WinBool,
    }

    #[repr(C)]
    struct StartupInfoW {
        cb: WinDword,
        lp_reserved: *mut u16,
        lp_desktop: *mut u16,
        lp_title: *mut u16,
        dw_x: WinDword,
        dw_y: WinDword,
        dw_x_size: WinDword,
        dw_y_size: WinDword,
        dw_x_count_chars: WinDword,
        dw_y_count_chars: WinDword,
        dw_fill_attribute: WinDword,
        dw_flags: WinDword,
        w_show_window: u16,
        cb_reserved2: u16,
        lp_reserved2: *mut u8,
        h_std_input: WinHandle,
        h_std_output: WinHandle,
        h_std_error: WinHandle,
    }

    #[repr(C)]
    struct StartupInfoExW {
        startup_info: StartupInfoW,
        lp_attribute_list: *mut c_void,
    }

    #[repr(C)]
    struct ProcessInformation {
        h_process: WinHandle,
        h_thread: WinHandle,
        dw_process_id: WinDword,
        dw_thread_id: WinDword,
    }

    type CreatePseudoConsoleFn =
        unsafe extern "system" fn(Coord, WinHandle, WinHandle, WinDword, *mut Hpcon) -> WinHresult;
    type ResizePseudoConsoleFn = unsafe extern "system" fn(Hpcon, Coord) -> WinHresult;
    type ClosePseudoConsoleFn = unsafe extern "system" fn(Hpcon);

    struct ConPtyApi {
        create_pseudo_console: CreatePseudoConsoleFn,
        resize_pseudo_console: ResizePseudoConsoleFn,
        close_pseudo_console: ClosePseudoConsoleFn,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleA(lp_module_name: *const core::ffi::c_char) -> *mut c_void;
        fn GetProcAddress(
            h_module: *mut c_void,
            lp_proc_name: *const core::ffi::c_char,
        ) -> *const c_void;
        fn CreatePipe(
            h_read_pipe: *mut WinHandle,
            h_write_pipe: *mut WinHandle,
            lp_pipe_attributes: *const SecurityAttributes,
            n_size: WinDword,
        ) -> WinBool;
        fn InitializeProcThreadAttributeList(
            lp_attribute_list: *mut c_void,
            dw_attribute_count: WinDword,
            dw_flags: WinDword,
            lp_size: *mut usize,
        ) -> WinBool;
        fn UpdateProcThreadAttribute(
            lp_attribute_list: *mut c_void,
            dw_flags: WinDword,
            attribute: usize,
            lp_value: *mut c_void,
            cb_size: usize,
            lp_previous_value: *mut c_void,
            lp_return_size: *mut usize,
        ) -> WinBool;
        fn DeleteProcThreadAttributeList(lp_attribute_list: *mut c_void);
        fn CreateProcessW(
            lp_application_name: *const u16,
            lp_command_line: *mut u16,
            lp_process_attributes: *const SecurityAttributes,
            lp_thread_attributes: *const SecurityAttributes,
            b_inherit_handles: WinBool,
            dw_creation_flags: WinDword,
            lp_environment: *mut c_void,
            lp_current_directory: *const u16,
            lp_startup_info: *const StartupInfoExW,
            lp_process_information: *mut ProcessInformation,
        ) -> WinBool;
        fn ReadFile(
            h_file: WinHandle,
            lp_buffer: *mut u8,
            n_number_of_bytes_to_read: WinDword,
            lp_number_of_bytes_read: *mut WinDword,
            lp_overlapped: *mut c_void,
        ) -> WinBool;
        fn WriteFile(
            h_file: WinHandle,
            lp_buffer: *const u8,
            n_number_of_bytes_to_write: WinDword,
            lp_number_of_bytes_written: *mut WinDword,
            lp_overlapped: *mut c_void,
        ) -> WinBool;
        fn WaitForSingleObject(h_handle: WinHandle, dw_milliseconds: WinDword) -> WinDword;
        fn GetExitCodeProcess(h_process: WinHandle, lp_exit_code: *mut WinDword) -> WinBool;
        fn TerminateProcess(h_process: WinHandle, u_exit_code: u32) -> WinBool;
        fn CloseHandle(h_object: WinHandle) -> WinBool;
        fn GetLastError() -> WinDword;
    }

    fn conpty_api() -> Result<&'static ConPtyApi, String> {
        static API: OnceLock<Result<ConPtyApi, String>> = OnceLock::new();
        API.get_or_init(|| unsafe {
            let kernel32 = GetModuleHandleA(c"kernel32.dll".as_ptr());
            if kernel32.is_null() {
                return Err("failed to resolve kernel32.dll module handle".to_string());
            }
            let p_create = GetProcAddress(kernel32, c"CreatePseudoConsole".as_ptr());
            let p_resize = GetProcAddress(kernel32, c"ResizePseudoConsole".as_ptr());
            let p_close = GetProcAddress(kernel32, c"ClosePseudoConsole".as_ptr());
            if p_create.is_null() || p_resize.is_null() || p_close.is_null() {
                return Err(
                    "Windows ConPTY APIs (CreatePseudoConsole) require Windows 10 1809+".to_string(),
                );
            }
            let create_pseudo_console: CreatePseudoConsoleFn = std::mem::transmute(p_create);
            let resize_pseudo_console: ResizePseudoConsoleFn = std::mem::transmute(p_resize);
            let close_pseudo_console: ClosePseudoConsoleFn = std::mem::transmute(p_close);
            Ok(ConPtyApi {
                create_pseudo_console,
                resize_pseudo_console,
                close_pseudo_console,
            })
        })
        .as_ref()
        .map_err(Clone::clone)
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(Some(0))
            .collect()
    }

    fn path_in_env(exe_name: &str) -> Option<PathBuf> {
        let path_var = std::env::var_os("PATH")?;
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        None
    }

    fn find_git_unix_shell(exe_name: &str) -> Option<PathBuf> {
        let mut exec_cmd = std::process::Command::new("git");
        exec_cmd.arg("--exec-path");
        crate::hide_std_console_window(&mut exec_cmd);
        if let Ok(out) = exec_cmd.output() {
            if out.status.success() {
                let exec_path = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !exec_path.is_empty() {
                    let mut cur = PathBuf::from(exec_path);
                    for _ in 0..4 {
                        for rel in [format!("bin\\{exe_name}"), format!("usr\\bin\\{exe_name}")] {
                            let cand = cur.join(rel);
                            if cand.is_file() {
                                return Some(cand);
                            }
                        }
                        if !cur.pop() {
                            break;
                        }
                    }
                }
            }
        }

        let mut static_roots = vec![
            PathBuf::from(r"C:\Program Files\Git"),
            PathBuf::from(r"C:\Program Files (x86)\Git"),
        ];
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            static_roots.push(PathBuf::from(local_app_data).join("Programs").join("Git"));
        }
        for root in static_roots {
            for rel in [format!("bin\\{exe_name}"), format!("usr\\bin\\{exe_name}")] {
                let cand = root.join(rel);
                if cand.is_file() {
                    return Some(cand);
                }
            }
        }
        None
    }

    pub(super) fn resolve_windows_command_line(
        shell: &str,
    ) -> Result<(String, String, String), String> {
        match shell {
            "auto" | "terminal" => {
                if let Some(bash) = find_git_unix_shell("bash.exe") {
                    Ok((
                        format!("\"{}\" --login -i", bash.display()),
                        "git-bash".to_string(),
                        "git-bash".to_string(),
                    ))
                } else if path_in_env("pwsh.exe").is_some() {
                    Ok((
                        "pwsh.exe -NoLogo".to_string(),
                        "pwsh".to_string(),
                        "pwsh".to_string(),
                    ))
                } else if path_in_env("powershell.exe").is_some() {
                    Ok((
                        "powershell.exe -NoLogo".to_string(),
                        "powershell".to_string(),
                        "powershell.exe".to_string(),
                    ))
                } else {
                    Ok(("cmd.exe".to_string(), "cmd".to_string(), "cmd.exe".to_string()))
                }
            }
            "powershell" | "pwsh" => {
                if path_in_env("pwsh.exe").is_some() {
                    Ok((
                        "pwsh.exe -NoLogo".to_string(),
                        "pwsh".to_string(),
                        "pwsh".to_string(),
                    ))
                } else {
                    Ok((
                        "powershell.exe -NoLogo".to_string(),
                        "powershell".to_string(),
                        "powershell.exe".to_string(),
                    ))
                }
            }
            "git-bash" | "bash" => {
                let bash = find_git_unix_shell("bash.exe").ok_or_else(|| {
                    "Git Bash (bin\\bash.exe) could not be located on this system".to_string()
                })?;
                Ok((
                    format!("\"{}\" --login -i", bash.display()),
                    "git-bash".to_string(),
                    "git-bash".to_string(),
                ))
            }
            "sh" => {
                let sh_exe = find_git_unix_shell("sh.exe")
                    .or_else(|| find_git_unix_shell("bash.exe"))
                    .ok_or_else(|| "POSIX sh.exe could not be located on this system".to_string())?;
                Ok((
                    format!("\"{}\" --login -i", sh_exe.display()),
                    "sh".to_string(),
                    "sh".to_string(),
                ))
            }
            "cmd" => Ok(("cmd.exe".to_string(), "cmd".to_string(), "cmd.exe".to_string())),
            "zsh" => {
                let zsh = path_in_env("zsh.exe")
                    .or_else(|| find_git_unix_shell("zsh.exe"))
                    .ok_or_else(|| "zsh.exe could not be located on this system".to_string())?;
                Ok((
                    format!("\"{}\" -i", zsh.display()),
                    "zsh".to_string(),
                    "zsh".to_string(),
                ))
            }
            other => Err(format!("unsupported shell '{other}'")),
        }
    }

    struct WinPtyInner {
        hpc: Mutex<Option<usize>>,
        h_process: usize,
        in_write: Mutex<Option<usize>>,
        killed: AtomicBool,
        api: &'static ConPtyApi,
    }

    // SAFETY: Windows HANDLE / HPCON values stored as usize are kernel handle tokens safe to synchronize across threads via Mutex/AtomicBool.
    unsafe impl Send for WinPtyInner {}
    unsafe impl Sync for WinPtyInner {}

    impl WinPtyInner {
        fn close_hpc_and_input(&self) {
            if let Some(in_h) = self.in_write.lock().expect("in_write lock").take() {
                unsafe {
                    CloseHandle(in_h as WinHandle);
                }
            }
            if let Some(hpc_val) = self.hpc.lock().expect("hpc lock").take() {
                unsafe {
                    (self.api.close_pseudo_console)(hpc_val as Hpcon);
                }
            }
        }

        fn kill_process_and_console(&self) {
            self.killed.store(true, Ordering::SeqCst);
            if self.h_process != 0 {
                unsafe {
                    TerminateProcess(self.h_process as WinHandle, 0);
                }
            }
            self.close_hpc_and_input();
        }
    }

    impl Drop for WinPtyInner {
        fn drop(&mut self) {
            self.close_hpc_and_input();
            if self.h_process != 0 {
                unsafe {
                    CloseHandle(self.h_process as WinHandle);
                }
            }
        }
    }

    pub struct PtySession {
        inner: Arc<WinPtyInner>,
    }

    impl PtySession {
        pub fn spawn(cwd: &Path, shell: &str, cols: u16, rows: u16) -> Result<PtySpawned, String> {
            let api = conpty_api()?;
            let (cmdline, shell_label, title) = resolve_windows_command_line(shell)?;

            let mut pty_in_read: WinHandle = null_mut();
            let mut pty_in_write: WinHandle = null_mut();
            let mut pty_out_read: WinHandle = null_mut();
            let mut pty_out_write: WinHandle = null_mut();

            let sa = SecurityAttributes {
                n_length: std::mem::size_of::<SecurityAttributes>() as WinDword,
                lp_security_descriptor: null_mut(),
                b_inherit_handle: 0,
            };

            unsafe {
                if CreatePipe(&mut pty_in_read, &mut pty_in_write, &sa, 0) == 0 {
                    return Err(format!("CreatePipe(in) failed: {}", GetLastError()));
                }
                if CreatePipe(&mut pty_out_read, &mut pty_out_write, &sa, 0) == 0 {
                    CloseHandle(pty_in_read);
                    CloseHandle(pty_in_write);
                    return Err(format!("CreatePipe(out) failed: {}", GetLastError()));
                }
            }

            let size = Coord {
                x: cols.clamp(20, 400) as i16,
                y: rows.clamp(5, 160) as i16,
            };
            let mut hpc: Hpcon = null_mut();
            let hr = unsafe {
                (api.create_pseudo_console)(size, pty_in_read, pty_out_write, 0, &mut hpc)
            };
            if hr != 0 || hpc.is_null() {
                unsafe {
                    CloseHandle(pty_in_read);
                    CloseHandle(pty_in_write);
                    CloseHandle(pty_out_read);
                    CloseHandle(pty_out_write);
                }
                return Err(format!("CreatePseudoConsole failed with HRESULT {hr:#x}"));
            }

            let mut attr_size: usize = 0;
            unsafe {
                InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut attr_size);
            }
            if attr_size == 0 {
                unsafe {
                    (api.close_pseudo_console)(hpc);
                    CloseHandle(pty_in_read);
                    CloseHandle(pty_in_write);
                    CloseHandle(pty_out_read);
                    CloseHandle(pty_out_write);
                }
                return Err("InitializeProcThreadAttributeList returned zero size".to_string());
            }

            let word_len = attr_size.div_ceil(std::mem::size_of::<u64>());
            let mut attr_buf = vec![0u64; word_len];
            let attr_ptr: *mut c_void = attr_buf.as_mut_ptr().cast();

            let mut si_ex: StartupInfoExW = unsafe { std::mem::zeroed() };
            si_ex.startup_info.cb = std::mem::size_of::<StartupInfoExW>() as WinDword;
            si_ex.startup_info.dw_flags = STARTF_USESTDHANDLES;
            si_ex.lp_attribute_list = attr_ptr;

            let init_ok = unsafe { InitializeProcThreadAttributeList(attr_ptr, 1, 0, &mut attr_size) };
            if init_ok == 0 {
                unsafe {
                    (api.close_pseudo_console)(hpc);
                    CloseHandle(pty_in_read);
                    CloseHandle(pty_in_write);
                    CloseHandle(pty_out_read);
                    CloseHandle(pty_out_write);
                }
                return Err(format!(
                    "InitializeProcThreadAttributeList failed: {}",
                    unsafe { GetLastError() }
                ));
            }

            let upd_ok = unsafe {
                UpdateProcThreadAttribute(
                    attr_ptr,
                    0,
                    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
                    hpc,
                    std::mem::size_of::<Hpcon>(),
                    null_mut(),
                    null_mut(),
                )
            };
            if upd_ok == 0 {
                unsafe {
                    DeleteProcThreadAttributeList(attr_ptr);
                    (api.close_pseudo_console)(hpc);
                    CloseHandle(pty_in_read);
                    CloseHandle(pty_in_write);
                    CloseHandle(pty_out_read);
                    CloseHandle(pty_out_write);
                }
                return Err(format!("UpdateProcThreadAttribute failed: {}", unsafe {
                    GetLastError()
                }));
            }

            let mut cmd_wide = to_wide_null(&cmdline);
            let cwd_clean = gittd_core::clean_display_path(cwd);
            let cwd_wide = to_wide_null(&cwd_clean);
            let mut pi: ProcessInformation = unsafe { std::mem::zeroed() };

            let create_ok = unsafe {
                CreateProcessW(
                    null(),
                    cmd_wide.as_mut_ptr(),
                    null(),
                    null(),
                    0,
                    EXTENDED_STARTUPINFO_PRESENT,
                    null_mut(),
                    cwd_wide.as_ptr(),
                    &si_ex,
                    &mut pi,
                )
            };

            unsafe {
                DeleteProcThreadAttributeList(attr_ptr);
                // Parent MUST close child pipe ends immediately so ReadFile gets clean EOF on exit.
                CloseHandle(pty_in_read);
                CloseHandle(pty_out_write);
            }

            if create_ok == 0 {
                let err = unsafe { GetLastError() };
                unsafe {
                    (api.close_pseudo_console)(hpc);
                    CloseHandle(pty_in_write);
                    CloseHandle(pty_out_read);
                }
                return Err(format!("CreateProcessW failed for '{cmdline}': error {err}"));
            }

            unsafe {
                CloseHandle(pi.h_thread);
            }

            let inner = Arc::new(WinPtyInner {
                hpc: Mutex::new(Some(hpc as usize)),
                h_process: pi.h_process as usize,
                in_write: Mutex::new(Some(pty_in_write as usize)),
                killed: AtomicBool::new(false),
                api,
            });

            let (tx, rx) = mpsc::unbounded_channel();
            let reader_inner = Arc::clone(&inner);
            let out_read_usize = pty_out_read as usize;

            // Watcher thread closes ConPTY once child exits so ReadFile unblocks cleanly with EOF.
            let watcher_inner = Arc::clone(&inner);
            std::thread::Builder::new()
                .name("gittd-pty-wait".to_string())
                .spawn(move || {
                    unsafe {
                        WaitForSingleObject(watcher_inner.h_process as WinHandle, INFINITE);
                    }
                    watcher_inner.close_hpc_and_input();
                })
                .map_err(|e| format!("failed to spawn PTY wait thread: {e}"))?;

            std::thread::Builder::new()
                .name("gittd-pty-read".to_string())
                .spawn(move || {
                    let out_read = out_read_usize as WinHandle;
                    let mut buf = vec![0u8; 8192];
                    loop {
                        let mut read_bytes: WinDword = 0;
                        let ok = unsafe {
                            ReadFile(
                                out_read,
                                buf.as_mut_ptr(),
                                buf.len() as WinDword,
                                &mut read_bytes,
                                null_mut(),
                            )
                        };
                        if ok == 0 || read_bytes == 0 {
                            break;
                        }
                        if tx
                            .send(PtyEvent::Output(buf[..read_bytes as usize].to_vec()))
                            .is_err()
                        {
                            break;
                        }
                    }

                    unsafe {
                        CloseHandle(out_read);
                    }

                    let mut exit_code: WinDword = 0;
                    unsafe {
                        WaitForSingleObject(reader_inner.h_process as WinHandle, 500);
                        GetExitCodeProcess(reader_inner.h_process as WinHandle, &mut exit_code);
                    }
                    let _ = tx.send(PtyEvent::Exit(exit_code as i32));
                })
                .map_err(|e| format!("failed to spawn PTY reader thread: {e}"))?;

            Ok(PtySpawned {
                session: PtySession { inner },
                events: rx,
                shell_label,
                title,
            })
        }

        pub fn write_input(&self, bytes: &[u8]) -> Result<(), String> {
            if bytes.is_empty() || self.inner.killed.load(Ordering::SeqCst) {
                return Ok(());
            }
            let guard = self.inner.in_write.lock().expect("in_write lock");
            let Some(h_val) = *guard else {
                return Err("terminal input pipe is closed".to_string());
            };
            let handle = h_val as WinHandle;
            let mut offset = 0usize;
            while offset < bytes.len() {
                let mut written: WinDword = 0;
                let chunk = &bytes[offset..];
                let len = chunk.len().min(u32::MAX as usize) as WinDword;
                let ok = unsafe { WriteFile(handle, chunk.as_ptr(), len, &mut written, null_mut()) };
                if ok == 0 {
                    return Err(format!("WriteFile to PTY failed: {}", unsafe {
                        GetLastError()
                    }));
                }
                if written == 0 {
                    break;
                }
                offset += written as usize;
            }
            Ok(())
        }

        pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
            let guard = self.inner.hpc.lock().expect("hpc lock");
            let Some(hpc_val) = *guard else {
                return Ok(());
            };
            let coord = Coord {
                x: cols.clamp(20, 400) as i16,
                y: rows.clamp(5, 160) as i16,
            };
            let hr = unsafe { (self.inner.api.resize_pseudo_console)(hpc_val as Hpcon, coord) };
            if hr != 0 {
                return Err(format!("ResizePseudoConsole failed: {hr:#x}"));
            }
            Ok(())
        }

        pub fn kill(&self) {
            self.inner.kill_process_and_console();
        }
    }

    impl Drop for PtySession {
        fn drop(&mut self) {
            self.inner.kill_process_and_console();
        }
    }
}

#[cfg(unix)]
mod imp {
    use std::ffi::{CStr, CString};
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    use tokio::sync::mpsc;

    use super::{PtyEvent, PtySpawned};

    fn is_executable_file(path: &Path) -> bool {
        if !path.is_file() {
            return false;
        }
        let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) else {
            return false;
        };
        unsafe { libc::access(c_path.as_ptr(), libc::X_OK) == 0 }
    }

    fn resolve_unix_shell(shell: &str) -> Result<(String, Vec<String>, String, String), String> {
        let pick_exec = |candidates: &[&str]| -> Option<String> {
            candidates
                .iter()
                .find(|p| is_executable_file(Path::new(p)))
                .map(|p| (*p).to_string())
        };

        match shell {
            "zsh" => {
                let exe = pick_exec(&["/bin/zsh", "/usr/bin/zsh", "/usr/local/bin/zsh"])
                    .ok_or_else(|| "zsh executable not found".to_string())?;
                Ok((
                    exe.clone(),
                    vec![exe, "-i".to_string()],
                    "zsh".to_string(),
                    "zsh".to_string(),
                ))
            }
            "bash" | "git-bash" => {
                let exe = pick_exec(&["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"])
                    .ok_or_else(|| "bash executable not found".to_string())?;
                Ok((
                    exe.clone(),
                    vec![exe, "-i".to_string()],
                    "bash".to_string(),
                    "bash".to_string(),
                ))
            }
            "sh" => {
                let exe = pick_exec(&["/bin/sh", "/usr/bin/sh"])
                    .ok_or_else(|| "sh executable not found".to_string())?;
                Ok((
                    exe.clone(),
                    vec![exe, "-i".to_string()],
                    "sh".to_string(),
                    "sh".to_string(),
                ))
            }
            "auto" | "terminal" => {
                if let Ok(env_shell) = std::env::var("SHELL") {
                    let trimmed = env_shell.trim();
                    if !trimmed.is_empty() && is_executable_file(Path::new(trimmed)) {
                        let name = Path::new(trimmed)
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("shell")
                            .to_string();
                        return Ok((
                            trimmed.to_string(),
                            vec![trimmed.to_string(), "-i".to_string()],
                            name.clone(),
                            name,
                        ));
                    }
                }
                #[cfg(target_os = "macos")]
                let fallback = pick_exec(&["/bin/zsh", "/bin/bash", "/bin/sh"]);
                #[cfg(not(target_os = "macos"))]
                let fallback = pick_exec(&["/bin/bash", "/bin/zsh", "/bin/sh"]);

                let exe = fallback.ok_or_else(|| "no POSIX shell executable found".to_string())?;
                let name = PathBuf::from(&exe)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("sh")
                    .to_string();
                Ok((
                    exe.clone(),
                    vec![exe, "-i".to_string()],
                    name.clone(),
                    name,
                ))
            }
            other => Err(format!("unsupported shell '{other}'")),
        }
    }

    struct UnixPtyInner {
        master_fd: libc::c_int,
        child_pid: libc::pid_t,
        closed: AtomicBool,
        write_lock: Mutex<()>,
    }

    impl UnixPtyInner {
        fn terminate_child(&self) {
            if self.closed.swap(true, Ordering::SeqCst) {
                return;
            }
            if self.child_pid > 0 {
                unsafe {
                    libc::kill(-self.child_pid, libc::SIGKILL);
                    libc::kill(self.child_pid, libc::SIGKILL);
                    let mut status: libc::c_int = 0;
                    libc::waitpid(self.child_pid, &mut status, libc::WNOHANG);
                }
            }
        }
    }

    impl Drop for UnixPtyInner {
        fn drop(&mut self) {
            self.terminate_child();
            if self.master_fd >= 0 {
                unsafe {
                    libc::close(self.master_fd);
                }
                self.master_fd = -1;
            }
        }
    }

    pub struct PtySession {
        inner: Arc<UnixPtyInner>,
    }

    impl PtySession {
        pub fn spawn(cwd: &Path, shell: &str, cols: u16, rows: u16) -> Result<PtySpawned, String> {
            let (prog, argv_strs, shell_label, title) = resolve_unix_shell(shell)?;
            let cwd_cstr = CString::new(cwd.as_os_str().as_bytes())
                .map_err(|_| "working directory contains NUL byte".to_string())?;
            let prog_cstr =
                CString::new(prog.as_bytes()).map_err(|_| "shell contains NUL byte".to_string())?;
            let mut arg_cstrs = Vec::with_capacity(argv_strs.len());
            for a in argv_strs {
                arg_cstrs.push(
                    CString::new(a.as_bytes()).map_err(|_| "arg contains NUL byte".to_string())?,
                );
            }
            let mut argv_ptrs: Vec<*const libc::c_char> =
                arg_cstrs.iter().map(|s| s.as_ptr()).collect();
            argv_ptrs.push(std::ptr::null());

            let term_key = CString::new("TERM").unwrap();
            let term_val = CString::new("xterm-256color").unwrap();
            let colorterm_key = CString::new("COLORTERM").unwrap();
            let colorterm_val = CString::new("truecolor").unwrap();

            let master_fd = unsafe { libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY) };
            if master_fd < 0 {
                return Err(format!(
                    "posix_openpt failed: {}",
                    std::io::Error::last_os_error()
                ));
            }
            if unsafe { libc::grantpt(master_fd) } != 0 || unsafe { libc::unlockpt(master_fd) } != 0
            {
                let err = std::io::Error::last_os_error();
                unsafe { libc::close(master_fd) };
                return Err(format!("grantpt/unlockpt failed: {err}"));
            }

            let slave_name_ptr = unsafe { libc::ptsname(master_fd) };
            if slave_name_ptr.is_null() {
                let err = std::io::Error::last_os_error();
                unsafe { libc::close(master_fd) };
                return Err(format!("ptsname failed: {err}"));
            }
            let slave_name = unsafe { CStr::from_ptr(slave_name_ptr) }.to_owned();

            let ws = libc::winsize {
                ws_row: rows.clamp(5, 160),
                ws_col: cols.clamp(20, 400),
                ws_xpixel: 0,
                ws_ypixel: 0,
            };
            unsafe {
                libc::ioctl(master_fd, libc::TIOCSWINSZ as _, &ws);
            }

            let pid = unsafe { libc::fork() };
            if pid < 0 {
                let err = std::io::Error::last_os_error();
                unsafe { libc::close(master_fd) };
                return Err(format!("fork failed: {err}"));
            }

            if pid == 0 {
                unsafe {
                    libc::close(master_fd);
                    if libc::setsid() < 0 {
                        libc::_exit(126);
                    }
                    let slave_fd = libc::open(slave_name.as_ptr(), libc::O_RDWR);
                    if slave_fd < 0 {
                        libc::_exit(126);
                    }
                    libc::ioctl(slave_fd, libc::TIOCSCTTY as _, 0);
                    libc::ioctl(slave_fd, libc::TIOCSWINSZ as _, &ws);
                    libc::dup2(slave_fd, libc::STDIN_FILENO);
                    libc::dup2(slave_fd, libc::STDOUT_FILENO);
                    libc::dup2(slave_fd, libc::STDERR_FILENO);
                    if slave_fd > libc::STDERR_FILENO {
                        libc::close(slave_fd);
                    }
                    if libc::chdir(cwd_cstr.as_ptr()) != 0 {
                        libc::_exit(126);
                    }
                    libc::setenv(term_key.as_ptr(), term_val.as_ptr(), 1);
                    libc::setenv(colorterm_key.as_ptr(), colorterm_val.as_ptr(), 1);
                    libc::execvp(prog_cstr.as_ptr(), argv_ptrs.as_ptr());
                    libc::_exit(127);
                }
            }

            let inner = Arc::new(UnixPtyInner {
                master_fd,
                child_pid: pid,
                closed: AtomicBool::new(false),
                write_lock: Mutex::new(()),
            });

            let (tx, rx) = mpsc::unbounded_channel();
            let reader_inner = Arc::clone(&inner);
            std::thread::Builder::new()
                .name("gittd-pty-read".to_string())
                .spawn(move || {
                    let mut buf = vec![0u8; 8192];
                    loop {
                        let n = unsafe {
                            libc::read(
                                reader_inner.master_fd,
                                buf.as_mut_ptr().cast(),
                                buf.len(),
                            )
                        };
                        if n < 0 {
                            let err = std::io::Error::last_os_error();
                            if err.kind() == std::io::ErrorKind::Interrupted {
                                continue;
                            }
                            break;
                        }
                        if n == 0 {
                            break;
                        }
                        if tx
                            .send(PtyEvent::Output(buf[..n as usize].to_vec()))
                            .is_err()
                        {
                            break;
                        }
                    }

                    let mut status: libc::c_int = 0;
                    let code = unsafe {
                        if libc::waitpid(reader_inner.child_pid, &mut status, 0) > 0 {
                            if libc::WIFEXITED(status) {
                                libc::WEXITSTATUS(status)
                            } else if libc::WIFSIGNALED(status) {
                                128 + libc::WTERMSIG(status)
                            } else {
                                0
                            }
                        } else {
                            0
                        }
                    };
                    let _ = tx.send(PtyEvent::Exit(code));
                })
                .map_err(|e| format!("failed to spawn PTY reader thread: {e}"))?;

            Ok(PtySpawned {
                session: PtySession { inner },
                events: rx,
                shell_label,
                title,
            })
        }

        pub fn write_input(&self, bytes: &[u8]) -> Result<(), String> {
            if bytes.is_empty() || self.inner.closed.load(Ordering::SeqCst) {
                return Ok(());
            }
            let _guard = self.inner.write_lock.lock().expect("pty write lock");
            if self.inner.closed.load(Ordering::SeqCst) {
                return Ok(());
            }
            let mut offset = 0usize;
            while offset < bytes.len() {
                let n = unsafe {
                    libc::write(
                        self.inner.master_fd,
                        bytes[offset..].as_ptr().cast(),
                        bytes.len() - offset,
                    )
                };
                if n < 0 {
                    let err = std::io::Error::last_os_error();
                    if err.kind() == std::io::ErrorKind::Interrupted {
                        continue;
                    }
                    return Err(format!("write to PTY failed: {err}"));
                }
                if n == 0 {
                    break;
                }
                offset += n as usize;
            }
            Ok(())
        }

        pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
            if self.inner.closed.load(Ordering::SeqCst) {
                return Ok(());
            }
            let ws = libc::winsize {
                ws_row: rows.clamp(5, 160),
                ws_col: cols.clamp(20, 400),
                ws_xpixel: 0,
                ws_ypixel: 0,
            };
            let rc = unsafe { libc::ioctl(self.inner.master_fd, libc::TIOCSWINSZ as _, &ws) };
            if rc != 0 {
                return Err(format!(
                    "ioctl(TIOCSWINSZ) failed: {}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok(())
        }

        pub fn kill(&self) {
            self.inner.terminate_child();
        }
    }

    impl Drop for PtySession {
        fn drop(&mut self) {
            self.inner.terminate_child();
        }
    }
}

pub use imp::PtySession;

#[cfg(all(test, windows))]
mod tests {
    use super::imp::resolve_windows_command_line;

    #[test]
    fn windows_auto_prefers_git_bash_when_installed() {
        let (cmd_ps, label_ps, _) = resolve_windows_command_line("powershell").unwrap();
        assert!(label_ps == "powershell" || label_ps == "pwsh");
        assert!(cmd_ps.contains("-NoLogo"));

        let (cmd_cmd, label_cmd, _) = resolve_windows_command_line("cmd").unwrap();
        assert_eq!(label_cmd, "cmd");
        assert_eq!(cmd_cmd, "cmd.exe");

        let (cmd_auto, label_auto, title_auto) = resolve_windows_command_line("auto").unwrap();
        if resolve_windows_command_line("git-bash").is_ok() {
            assert_eq!(label_auto, "git-bash");
            assert_eq!(title_auto, "git-bash");
            assert!(cmd_auto.contains("bash.exe") && cmd_auto.contains("--login -i"));
        } else {
            assert!(matches!(
                label_auto.as_str(),
                "pwsh" | "powershell" | "cmd"
            ));
        }
    }
}
