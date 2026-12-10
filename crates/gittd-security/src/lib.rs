//! `gittd-security`: Pure-Rust security primitives for Git TD.
//!
//! Modules:
//! - [`vault`]: Argon2id + AES-256-GCM encrypted credential vault with memory zeroing & OS keyring wrapping.
//! - [`scanner`]: Pre-commit secret leak guard (25+ patterns + Shannon entropy) with redacted previews.
//! - [`ssh`]: Ed25519 SSH key generation, SHA-256 fingerprints, `~/.ssh` listing, and strict `ssh -T` host test.
//! - [`gpg`]: GPG secret key discovery and `commit.gpgsign` / `user.signingkey` configuration.
//! - [`audit`]: Tamper-evident append-only SHA-256 hash-chained audit log.
//! - [`sanitize`]: Git ref/URL/path/flag-injection validators, constant-time bearer auth, and [`EphemeralAskpass`].

pub mod audit;
pub mod error;
pub mod gpg;
pub mod sanitize;
pub mod scanner;
pub mod ssh;
pub mod vault;

pub use audit::{AuditEntry, AuditLog, AuditVerifyResult, GENESIS_PREV_HASH};
pub use error::SecurityError;
pub use gpg::{
    configure_gpg_signing, get_gpg_signing_config, list_gpg_secret_keys, parse_gpg_colons,
    validate_gpg_key_id, GpgConfigStatus, GpgKeyInfo,
};
pub use sanitize::{
    extract_http_origin, validate_git_ref, validate_no_flag_injection, validate_remote_url,
    validate_repo_path, verify_authorization_header, verify_bearer_token, EphemeralAskpass,
    EphemeralHttpAuth,
};
pub use scanner::{
    redact_secret, redact_secrets_in_text, scan_file_content, scan_staged_git_diff, scan_text,
    scan_unified_diff, shannon_entropy, ScanReport, SecretFinding, Severity,
};
pub use ssh::{
    compute_public_key_fingerprint, default_ssh_dir, fingerprint_via_ssh_keygen,
    generate_ed25519_key, list_ssh_keys, parse_ssh_keygen_fingerprint, test_ssh_connection,
    validate_ssh_host, validate_ssh_key_name, SshKeyInfo, SshTestResult,
};
pub use vault::{
    SecretString, Vault, VaultStatus, ARGON2_M_COST_KIB, ARGON2_P_COST, ARGON2_T_COST,
    DEFAULT_AUTO_LOCK_SECS,
};

#[allow(unused_variables)]
pub(crate) fn hide_console_window(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

#[cfg(test)]
pub(crate) mod test_util {
    use std::fs;
    use std::path::{Path, PathBuf};

    use rand::rngs::OsRng;
    use rand::RngCore;

    pub struct TestDir {
        path: PathBuf,
    }

    impl TestDir {
        pub fn new() -> Self {
            let mut r = [0u8; 8];
            OsRng.fill_bytes(&mut r);
            let path = std::env::temp_dir().join(format!(
                "gittd-sec-test-{}-{}",
                std::process::id(),
                hex::encode(r)
            ));
            fs::create_dir_all(&path).expect("create test temp dir");
            Self { path }
        }

        pub fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}
