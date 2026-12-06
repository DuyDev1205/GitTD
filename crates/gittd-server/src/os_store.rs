use std::path::Path;

#[cfg(windows)]
use std::fs;
#[cfg(windows)]
use std::path::PathBuf;
#[cfg(windows)]
use std::ptr;

#[cfg(windows)]
use sha2::{Digest, Sha256};

#[cfg(target_os = "macos")]
const KEYCHAIN_SERVICE: &str = "com.gittd.desktop";

#[cfg(windows)]
fn token_file_path(data_dir: &Path, account_id: &str) -> PathBuf {
    let digest = hex::encode(Sha256::digest(account_id.as_bytes()));
    data_dir.join("tokens").join(format!("{digest}.dpapi"))
}

#[cfg(windows)]
mod win_dpapi {
    use core::ffi::c_void;
    use std::ptr;

    #[repr(C)]
    struct CryptDataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const CryptDataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const CryptDataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut CryptDataBlob,
        ) -> i32;

        fn CryptUnprotectData(
            p_data_in: *const CryptDataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const CryptDataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut CryptDataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    struct LocalMemGuard(*mut c_void);

    impl Drop for LocalMemGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    LocalFree(self.0);
                }
            }
        }
    }

    pub fn protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
        let mut input = plaintext.to_vec();
        let in_blob = CryptDataBlob {
            cb_data: u32::try_from(input.len())
                .map_err(|_| "token exceeds DPAPI maximum size".to_string())?,
            pb_data: input.as_mut_ptr(),
        };
        let mut out_blob = CryptDataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };

        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 {
            return Err(format!(
                "CryptProtectData failed: {}",
                std::io::Error::last_os_error()
            ));
        }

        let _guard = LocalMemGuard(out_blob.pb_data.cast());
        if out_blob.pb_data.is_null() || out_blob.cb_data == 0 {
            return Err("CryptProtectData returned empty buffer".to_string());
        }
        let slice =
            unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize) };
        Ok(slice.to_vec())
    }

    pub fn unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        let mut input = ciphertext.to_vec();
        let in_blob = CryptDataBlob {
            cb_data: u32::try_from(input.len())
                .map_err(|_| "encrypted blob exceeds DPAPI maximum size".to_string())?,
            pb_data: input.as_mut_ptr(),
        };
        let mut out_blob = CryptDataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };

        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 {
            return Err(format!(
                "CryptUnprotectData failed: {}",
                std::io::Error::last_os_error()
            ));
        }

        let _guard = LocalMemGuard(out_blob.pb_data.cast());
        if out_blob.pb_data.is_null() {
            return Err("CryptUnprotectData returned null buffer".to_string());
        }
        let slice =
            unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize) };
        Ok(slice.to_vec())
    }
}

/// Saves a provider token encrypted/protected by the current OS user session.
pub fn save_os_token(data_dir: &Path, account_id: &str, token: &str) -> Result<(), String> {
    if account_id.trim().is_empty() || token.is_empty() {
        return Ok(());
    }

    #[cfg(windows)]
    {
        let path = token_file_path(data_dir, account_id);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create token store directory: {e}"))?;
        }
        let protected = win_dpapi::protect(token.as_bytes())?;
        let tmp_path = path.with_extension(format!("dpapi.tmp.{}", std::process::id()));
        fs::write(&tmp_path, &protected)
            .map_err(|e| format!("failed to write temporary protected token: {e}"))?;
        if let Err(err) = fs::rename(&tmp_path, &path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("failed to commit protected token: {err}"));
        }
        let _ = ptr::NonNull::<u8>::dangling();
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        let _ = data_dir;
        let out = std::process::Command::new("/usr/bin/security")
            .args([
                "add-generic-password",
                "-U",
                "-s",
                KEYCHAIN_SERVICE,
                "-a",
                account_id,
                "-w",
                token,
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .output()
            .map_err(|e| format!("failed to invoke macOS Keychain utility: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "macOS Keychain save failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        Ok(())
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (data_dir, account_id, token);
        Ok(())
    }
}

/// Loads a provider token previously protected via `save_os_token`.
pub fn load_os_token(data_dir: &Path, account_id: &str) -> Option<String> {
    if account_id.trim().is_empty() {
        return None;
    }

    #[cfg(windows)]
    {
        let path = token_file_path(data_dir, account_id);
        let bytes = fs::read(&path).ok()?;
        let plain = win_dpapi::unprotect(&bytes).ok()?;
        String::from_utf8(plain).ok().filter(|s| !s.is_empty())
    }

    #[cfg(target_os = "macos")]
    {
        let _ = data_dir;
        let out = std::process::Command::new("/usr/bin/security")
            .args([
                "find-generic-password",
                "-s",
                KEYCHAIN_SERVICE,
                "-a",
                account_id,
                "-w",
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let val = String::from_utf8_lossy(&out.stdout)
            .trim_end_matches(['\r', '\n'])
            .to_string();
        if val.is_empty() {
            None
        } else {
            Some(val)
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (data_dir, account_id);
        None
    }
}

/// Removes any OS-protected token stored for `account_id`.
pub fn delete_os_token(data_dir: &Path, account_id: &str) {
    if account_id.trim().is_empty() {
        return;
    }

    #[cfg(windows)]
    {
        let _ = fs::remove_file(token_file_path(data_dir, account_id));
    }

    #[cfg(target_os = "macos")]
    {
        let _ = data_dir;
        let _ = std::process::Command::new("/usr/bin/security")
            .args([
                "delete-generic-password",
                "-s",
                KEYCHAIN_SERVICE,
                "-a",
                account_id,
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (data_dir, account_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn os_store_roundtrip_protects_and_deletes_token() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let account_id = "github:github.com:duydev1205";
        let secret = "gho_super_secret_token_value_12345";

        save_os_token(tmp.path(), account_id, secret).expect("save_os_token should succeed");

        #[cfg(windows)]
        {
            let file_path = token_file_path(tmp.path(), account_id);
            assert!(file_path.exists(), "DPAPI blob should exist on disk");
            let raw_bytes = fs::read(&file_path).expect("read DPAPI file");
            assert!(
                !raw_bytes.windows(secret.len()).any(|w| w == secret.as_bytes()),
                "raw .dpapi file must never contain plaintext token"
            );
            assert_eq!(load_os_token(tmp.path(), account_id).as_deref(), Some(secret));
        }

        delete_os_token(tmp.path(), account_id);
        assert_eq!(load_os_token(tmp.path(), account_id), None);

        #[cfg(windows)]
        assert!(!token_file_path(tmp.path(), account_id).exists());
    }
}
