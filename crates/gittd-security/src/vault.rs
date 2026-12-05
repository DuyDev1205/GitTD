use std::collections::BTreeMap;
use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration as StdDuration;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chrono::{DateTime, Duration, Utc};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::error::SecurityError;

/// Argon2id memory cost in KiB (64 MiB).
pub const ARGON2_M_COST_KIB: u32 = 65_536;
/// Argon2id time cost (iterations).
pub const ARGON2_T_COST: u32 = 3;
/// Argon2id parallelism.
pub const ARGON2_P_COST: u32 = 1;
/// Default vault auto-lock timeout in seconds (15 minutes).
pub const DEFAULT_AUTO_LOCK_SECS: u64 = 900;

const VAULT_FORMAT_VERSION: u32 = 1;
const KEYRING_SERVICE: &str = "com.gittd.vault";
const AAD_WRAP_PASSPHRASE: &[u8] = b"gittd-vault-v1-dek-passphrase";
const AAD_WRAP_KEYRING: &[u8] = b"gittd-vault-v1-dek-keyring";
const AAD_PAYLOAD: &[u8] = b"gittd-vault-v1-payload";

/// A secret string whose memory is zeroized on drop and redacted in `Debug`.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct SecretString {
    inner: String,
}

impl SecretString {
    /// Wrap a string as a zeroize-on-drop `SecretString`.
    pub fn new(value: impl Into<String>) -> Self {
        Self {
            inner: value.into(),
        }
    }

    /// Expose the underlying secret slice for immediate use.
    pub fn expose_secret(&self) -> &str {
        &self.inner
    }

    /// Returns `true` if the secret is empty.
    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }

    /// Returns the byte length of the secret.
    pub fn len(&self) -> usize {
        self.inner.len()
    }
}

impl From<String> for SecretString {
    fn from(value: String) -> Self {
        Self::new(value)
    }
}

impl From<&str> for SecretString {
    fn from(value: &str) -> Self {
        Self::new(value)
    }
}

impl fmt::Debug for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecretString([REDACTED])")
    }
}

/// Public status summary for the credential vault.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VaultStatus {
    pub initialized: bool,
    pub unlocked: bool,
    pub os_keyring_enabled: bool,
    pub auto_lock_at: Option<DateTime<Utc>>,
    pub entry_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct KdfParams {
    algorithm: String,
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
    salt_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct EncryptedBlob {
    nonce_b64: String,
    ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VaultFile {
    version: u32,
    vault_id: String,
    kdf: KdfParams,
    os_keyring_enabled: bool,
    wrapped_dek_passphrase: EncryptedBlob,
    wrapped_dek_keyring: Option<EncryptedBlob>,
    payload: EncryptedBlob,
    entry_count: usize,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct VaultPayload {
    secrets: BTreeMap<String, String>,
}

impl Zeroize for VaultPayload {
    fn zeroize(&mut self) {
        for value in self.secrets.values_mut() {
            value.zeroize();
        }
        self.secrets.clear();
    }
}

impl Drop for VaultPayload {
    fn drop(&mut self) {
        self.zeroize();
    }
}

/// Encrypted credential vault backed by Argon2id + AES-256-GCM and optional OS keyring wrapping.
pub struct Vault {
    path: PathBuf,
    auto_lock_secs: u64,
    dek: Option<Zeroizing<Vec<u8>>>,
    payload: Option<VaultPayload>,
    auto_lock_at: Option<DateTime<Utc>>,
    os_keyring_enabled: bool,
    entry_count: usize,
}

impl fmt::Debug for Vault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Vault")
            .field("path", &self.path)
            .field("unlocked", &self.dek.is_some())
            .field("os_keyring_enabled", &self.os_keyring_enabled)
            .field("auto_lock_at", &self.auto_lock_at)
            .field("entry_count", &self.entry_count)
            .finish()
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        self.clear_memory();
    }
}

impl Vault {
    /// Create a vault handle pointing at `path` with the default 15-minute auto-lock timeout.
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            auto_lock_secs: DEFAULT_AUTO_LOCK_SECS,
            dek: None,
            payload: None,
            auto_lock_at: None,
            os_keyring_enabled: false,
            entry_count: 0,
        }
    }

    /// Create a vault handle with a custom auto-lock timeout (`0` disables auto-lock).
    pub fn with_auto_lock(path: impl Into<PathBuf>, auto_lock_duration: StdDuration) -> Self {
        let mut vault = Self::new(path);
        vault.auto_lock_secs = auto_lock_duration.as_secs();
        vault
    }

    /// Return the vault file path.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Update the auto-lock timeout in seconds (`0` disables automatic expiration).
    pub fn set_auto_lock_seconds(&mut self, seconds: u64) {
        self.auto_lock_secs = seconds;
        if self.dek.is_some() {
            self.refresh_auto_lock();
        }
    }

    /// Returns `true` if the current build supports native OS keyring integration.
    pub fn os_keyring_supported() -> bool {
        cfg!(any(windows, target_os = "macos"))
    }

    /// Initialize a brand-new vault protected by `passphrase` and optional OS keyring wrapping.
    pub fn init(
        &mut self,
        passphrase: &str,
        use_os_keyring: bool,
    ) -> Result<VaultStatus, SecurityError> {
        if self.path.exists() {
            return Err(SecurityError::VaultAlreadyInitialized);
        }
        if passphrase.is_empty() {
            return Err(SecurityError::InvalidInput(
                "passphrase cannot be empty".to_string(),
            ));
        }

        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);

        let mut vault_id_bytes = [0u8; 16];
        OsRng.fill_bytes(&mut vault_id_bytes);
        let vault_id = hex::encode(vault_id_bytes);

        let mut dek = Zeroizing::new(vec![0u8; 32]);
        OsRng.fill_bytes(&mut dek);

        let kek = derive_argon2id_key(passphrase.as_bytes(), &salt)?;
        let wrapped_dek_passphrase = encrypt_blob(&kek, &dek, AAD_WRAP_PASSPHRASE)?;

        let (os_keyring_enabled, wrapped_dek_keyring) = if use_os_keyring {
            match store_keyring_wrapping_key(&vault_id) {
                Ok(kr_key) => {
                    let wrapped = encrypt_blob(&kr_key, &dek, AAD_WRAP_KEYRING)?;
                    (true, Some(wrapped))
                }
                Err(_) if !Self::os_keyring_supported() => (false, None),
                Err(e) => return Err(e),
            }
        } else {
            (false, None)
        };

        let empty_payload = VaultPayload::default();
        let payload_bytes = Zeroizing::new(serde_json::to_vec(&empty_payload)?);
        let payload_blob = encrypt_blob(&dek, &payload_bytes, AAD_PAYLOAD)?;

        let vault_file = VaultFile {
            version: VAULT_FORMAT_VERSION,
            vault_id,
            kdf: KdfParams {
                algorithm: "argon2id".to_string(),
                m_cost: ARGON2_M_COST_KIB,
                t_cost: ARGON2_T_COST,
                p_cost: ARGON2_P_COST,
                salt_b64: B64.encode(salt),
            },
            os_keyring_enabled,
            wrapped_dek_passphrase,
            wrapped_dek_keyring,
            payload: payload_blob,
            entry_count: 0,
            updated_at: Utc::now(),
        };

        atomic_write_restricted(&self.path, &serde_json::to_vec_pretty(&vault_file)?)?;

        self.dek = Some(dek);
        self.payload = Some(empty_payload);
        self.os_keyring_enabled = os_keyring_enabled;
        self.entry_count = 0;
        self.refresh_auto_lock();

        Ok(self.build_status())
    }

    /// Unlock an existing vault using the master passphrase.
    pub fn unlock(&mut self, passphrase: &str) -> Result<VaultStatus, SecurityError> {
        let ttl = if self.auto_lock_secs > 0 {
            Some(StdDuration::from_secs(self.auto_lock_secs))
        } else {
            None
        };
        self.unlock_internal(passphrase, ttl)
    }

    /// Unlock an existing vault with an explicit auto-lock TTL (useful for short-lived sessions/tests).
    pub fn unlock_with_ttl(
        &mut self,
        passphrase: &str,
        ttl: StdDuration,
    ) -> Result<VaultStatus, SecurityError> {
        self.unlock_internal(passphrase, Some(ttl))
    }

    fn unlock_internal(
        &mut self,
        passphrase: &str,
        ttl: Option<StdDuration>,
    ) -> Result<VaultStatus, SecurityError> {
        let vault_file = self.read_vault_file()?;
        validate_kdf_params(&vault_file.kdf)?;

        let salt = B64
            .decode(&vault_file.kdf.salt_b64)
            .map_err(|e| SecurityError::VaultCorrupted(format!("invalid KDF salt: {e}")))?;

        let kek = derive_argon2id_key_with_params(
            passphrase.as_bytes(),
            &salt,
            vault_file.kdf.m_cost,
            vault_file.kdf.t_cost,
            vault_file.kdf.p_cost,
        )?;

        let dek = decrypt_blob(
            &kek,
            &vault_file.wrapped_dek_passphrase,
            AAD_WRAP_PASSPHRASE,
        )
        .map_err(|_| SecurityError::InvalidPassphrase)?;

        self.finish_unlock(vault_file, dek, ttl)
    }

    /// Unlock an existing vault using the OS keyring wrapping key (Windows/macOS).
    pub fn unlock_with_keyring(&mut self) -> Result<VaultStatus, SecurityError> {
        let vault_file = self.read_vault_file()?;
        if !vault_file.os_keyring_enabled {
            return Err(SecurityError::Keyring(
                "OS keyring wrapping is not enabled for this vault".to_string(),
            ));
        }
        let wrapped = vault_file.wrapped_dek_keyring.as_ref().ok_or_else(|| {
            SecurityError::VaultCorrupted("missing keyring-wrapped DEK".to_string())
        })?;

        let kr_key = load_keyring_wrapping_key(&vault_file.vault_id)?;
        let dek = decrypt_blob(&kr_key, wrapped, AAD_WRAP_KEYRING).map_err(|_| {
            SecurityError::Keyring("failed to unwrap DEK with OS keyring key".to_string())
        })?;

        let ttl = if self.auto_lock_secs > 0 {
            Some(StdDuration::from_secs(self.auto_lock_secs))
        } else {
            None
        };
        self.finish_unlock(vault_file, dek, ttl)
    }

    fn finish_unlock(
        &mut self,
        vault_file: VaultFile,
        dek: Zeroizing<Vec<u8>>,
        ttl: Option<StdDuration>,
    ) -> Result<VaultStatus, SecurityError> {
        let payload_bytes = decrypt_blob(&dek, &vault_file.payload, AAD_PAYLOAD).map_err(|e| {
            SecurityError::VaultCorrupted(format!("vault payload failed authentication: {e}"))
        })?;

        let payload: VaultPayload = serde_json::from_slice(&payload_bytes).map_err(|e| {
            SecurityError::VaultCorrupted(format!("vault payload JSON invalid: {e}"))
        })?;

        self.entry_count = payload.secrets.len();
        self.os_keyring_enabled = vault_file.os_keyring_enabled;
        self.dek = Some(dek);
        self.payload = Some(payload);
        self.auto_lock_at = ttl.and_then(|d| Duration::from_std(d).ok().map(|dt| Utc::now() + dt));

        Ok(self.build_status())
    }

    /// Lock the vault immediately and zeroize all in-memory key material and secrets.
    pub fn lock(&mut self) -> VaultStatus {
        self.clear_memory();
        self.sync_metadata_from_disk();
        self.build_status()
    }

    /// Return current vault status, enforcing auto-lock expiration first.
    pub fn status(&mut self) -> VaultStatus {
        self.check_auto_lock();
        if self.dek.is_none() {
            self.sync_metadata_from_disk();
        }
        self.build_status()
    }

    /// Store or update a secret in the unlocked vault and persist atomically.
    pub fn set_secret(&mut self, key: &str, value: &str) -> Result<(), SecurityError> {
        if key.trim().is_empty() {
            return Err(SecurityError::InvalidInput(
                "secret key cannot be empty".to_string(),
            ));
        }
        self.ensure_unlocked()?;
        if let Some(payload) = self.payload.as_mut() {
            payload.secrets.insert(key.to_string(), value.to_string());
        }
        self.persist_payload()?;
        self.refresh_auto_lock();
        Ok(())
    }

    /// Retrieve a secret from the unlocked vault as a `SecretString`.
    pub fn get_secret(&mut self, key: &str) -> Result<Option<SecretString>, SecurityError> {
        self.ensure_unlocked()?;
        let val = self
            .payload
            .as_ref()
            .and_then(|p| p.secrets.get(key))
            .map(|s| SecretString::new(s.clone()));
        self.refresh_auto_lock();
        Ok(val)
    }

    /// Delete a secret from the unlocked vault, returning `true` if the key existed.
    pub fn delete_secret(&mut self, key: &str) -> Result<bool, SecurityError> {
        self.ensure_unlocked()?;
        let removed = self
            .payload
            .as_mut()
            .map(|p| p.secrets.remove(key).is_some())
            .unwrap_or(false);
        if removed {
            self.persist_payload()?;
        }
        self.refresh_auto_lock();
        Ok(removed)
    }

    /// List all secret key names stored in the unlocked vault.
    pub fn list_keys(&mut self) -> Result<Vec<String>, SecurityError> {
        self.ensure_unlocked()?;
        let keys = self
            .payload
            .as_ref()
            .map(|p| p.secrets.keys().cloned().collect())
            .unwrap_or_default();
        self.refresh_auto_lock();
        Ok(keys)
    }

    fn check_auto_lock(&mut self) {
        if self.dek.is_some() {
            if let Some(deadline) = self.auto_lock_at {
                if Utc::now() >= deadline {
                    self.clear_memory();
                }
            }
        }
    }

    fn ensure_unlocked(&mut self) -> Result<(), SecurityError> {
        if !self.path.exists() {
            return Err(SecurityError::VaultNotInitialized);
        }
        self.check_auto_lock();
        if self.dek.is_none() || self.payload.is_none() {
            return Err(SecurityError::VaultLocked);
        }
        Ok(())
    }

    fn refresh_auto_lock(&mut self) {
        if self.auto_lock_secs > 0 {
            self.auto_lock_at = Some(Utc::now() + Duration::seconds(self.auto_lock_secs as i64));
        } else {
            self.auto_lock_at = None;
        }
    }

    fn clear_memory(&mut self) {
        if let Some(mut payload) = self.payload.take() {
            payload.zeroize();
        }
        if let Some(mut dek) = self.dek.take() {
            dek.zeroize();
        }
        self.auto_lock_at = None;
    }

    fn sync_metadata_from_disk(&mut self) {
        if let Ok(file) = self.read_vault_file() {
            self.os_keyring_enabled = file.os_keyring_enabled;
            self.entry_count = file.entry_count;
        } else {
            self.os_keyring_enabled = false;
            self.entry_count = 0;
        }
    }

    fn build_status(&self) -> VaultStatus {
        let initialized = self.path.exists();
        let unlocked = initialized && self.dek.is_some() && self.payload.is_some();
        VaultStatus {
            initialized,
            unlocked,
            os_keyring_enabled: if initialized {
                self.os_keyring_enabled
            } else {
                false
            },
            auto_lock_at: if unlocked { self.auto_lock_at } else { None },
            entry_count: if initialized { self.entry_count } else { 0 },
        }
    }

    fn read_vault_file(&self) -> Result<VaultFile, SecurityError> {
        if !self.path.exists() {
            return Err(SecurityError::VaultNotInitialized);
        }
        let data = fs::read(&self.path)?;
        let file: VaultFile = serde_json::from_slice(&data)
            .map_err(|e| SecurityError::VaultCorrupted(format!("invalid vault file JSON: {e}")))?;
        if file.version != VAULT_FORMAT_VERSION {
            return Err(SecurityError::VaultCorrupted(format!(
                "unsupported vault version {}",
                file.version
            )));
        }
        Ok(file)
    }

    fn persist_payload(&mut self) -> Result<(), SecurityError> {
        let mut vault_file = self.read_vault_file()?;
        let dek = self.dek.as_ref().ok_or(SecurityError::VaultLocked)?;
        let payload = self.payload.as_ref().ok_or(SecurityError::VaultLocked)?;

        let payload_bytes = Zeroizing::new(serde_json::to_vec(payload)?);
        let encrypted = encrypt_blob(dek, &payload_bytes, AAD_PAYLOAD)?;

        vault_file.payload = encrypted;
        vault_file.entry_count = payload.secrets.len();
        vault_file.updated_at = Utc::now();

        self.entry_count = vault_file.entry_count;
        atomic_write_restricted(&self.path, &serde_json::to_vec_pretty(&vault_file)?)?;
        Ok(())
    }
}

fn validate_kdf_params(kdf: &KdfParams) -> Result<(), SecurityError> {
    if kdf.algorithm != "argon2id" {
        return Err(SecurityError::VaultCorrupted(format!(
            "unsupported KDF algorithm: {}",
            kdf.algorithm
        )));
    }
    if kdf.m_cost < 8192 || kdf.t_cost < 1 || kdf.p_cost < 1 {
        return Err(SecurityError::VaultCorrupted(
            "KDF parameters below minimum threshold".to_string(),
        ));
    }
    Ok(())
}

fn derive_argon2id_key(passphrase: &[u8], salt: &[u8]) -> Result<Zeroizing<Vec<u8>>, SecurityError> {
    derive_argon2id_key_with_params(
        passphrase,
        salt,
        ARGON2_M_COST_KIB,
        ARGON2_T_COST,
        ARGON2_P_COST,
    )
}

fn derive_argon2id_key_with_params(
    passphrase: &[u8],
    salt: &[u8],
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
) -> Result<Zeroizing<Vec<u8>>, SecurityError> {
    let params = Params::new(m_cost, t_cost, p_cost, Some(32))
        .map_err(|e| SecurityError::Crypto(format!("invalid Argon2id params: {e}")))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = Zeroizing::new(vec![0u8; 32]);
    argon2
        .hash_password_into(passphrase, salt, &mut out)
        .map_err(|e| SecurityError::Crypto(format!("Argon2id key derivation failed: {e}")))?;
    Ok(out)
}

fn encrypt_blob(
    key: &[u8],
    plaintext: &[u8],
    aad: &[u8],
) -> Result<EncryptedBlob, SecurityError> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| SecurityError::Crypto(format!("invalid AES-256-GCM key: {e}")))?;
    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|e| SecurityError::Crypto(format!("AES-256-GCM encryption failed: {e}")))?;

    Ok(EncryptedBlob {
        nonce_b64: B64.encode(nonce_bytes),
        ciphertext_b64: B64.encode(ciphertext),
    })
}

fn decrypt_blob(
    key: &[u8],
    blob: &EncryptedBlob,
    aad: &[u8],
) -> Result<Zeroizing<Vec<u8>>, SecurityError> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| SecurityError::Crypto(format!("invalid AES-256-GCM key: {e}")))?;
    let nonce_bytes = B64
        .decode(&blob.nonce_b64)
        .map_err(|e| SecurityError::VaultCorrupted(format!("invalid nonce base64: {e}")))?;
    if nonce_bytes.len() != 12 {
        return Err(SecurityError::VaultCorrupted(
            "invalid AES-GCM nonce length".to_string(),
        ));
    }
    let ciphertext = B64
        .decode(&blob.ciphertext_b64)
        .map_err(|e| SecurityError::VaultCorrupted(format!("invalid ciphertext base64: {e}")))?;

    let nonce = Nonce::from_slice(&nonce_bytes);
    let plaintext = cipher
        .decrypt(
            nonce,
            Payload {
                msg: &ciphertext,
                aad,
            },
        )
        .map_err(|_| SecurityError::Crypto("AES-GCM authentication failed".to_string()))?;

    Ok(Zeroizing::new(plaintext))
}

#[cfg(any(windows, target_os = "macos"))]
fn store_keyring_wrapping_key(vault_id: &str) -> Result<Zeroizing<Vec<u8>>, SecurityError> {
    let mut key = Zeroizing::new(vec![0u8; 32]);
    OsRng.fill_bytes(&mut key);
    let encoded = Zeroizing::new(B64.encode(&*key));
    let account = format!("vault-{vault_id}");
    let entry = keyring::Entry::new(KEYRING_SERVICE, &account)
        .map_err(|e| SecurityError::Keyring(format!("failed to create keyring entry: {e}")))?;
    entry
        .set_password(&encoded)
        .map_err(|e| SecurityError::Keyring(format!("failed to store keyring secret: {e}")))?;
    Ok(key)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn store_keyring_wrapping_key(_vault_id: &str) -> Result<Zeroizing<Vec<u8>>, SecurityError> {
    Err(SecurityError::Keyring(
        "OS keyring is only available on Windows and macOS; encrypted-file fallback active"
            .to_string(),
    ))
}

#[cfg(any(windows, target_os = "macos"))]
fn load_keyring_wrapping_key(vault_id: &str) -> Result<Zeroizing<Vec<u8>>, SecurityError> {
    let account = format!("vault-{vault_id}");
    let entry = keyring::Entry::new(KEYRING_SERVICE, &account)
        .map_err(|e| SecurityError::Keyring(format!("failed to open keyring entry: {e}")))?;
    let encoded = Zeroizing::new(
        entry
            .get_password()
            .map_err(|e| SecurityError::Keyring(format!("failed to read keyring secret: {e}")))?,
    );
    let key = Zeroizing::new(
        B64.decode(encoded.as_bytes())
            .map_err(|e| SecurityError::Keyring(format!("corrupted keyring key material: {e}")))?,
    );
    if key.len() != 32 {
        return Err(SecurityError::Keyring(
            "invalid keyring key length".to_string(),
        ));
    }
    Ok(key)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn load_keyring_wrapping_key(_vault_id: &str) -> Result<Zeroizing<Vec<u8>>, SecurityError> {
    Err(SecurityError::Keyring(
        "OS keyring is not available on this platform".to_string(),
    ))
}

fn atomic_write_restricted(path: &Path, data: &[u8]) -> Result<(), SecurityError> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    if !parent.exists() {
        fs::create_dir_all(parent)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
        }
    }

    let mut rand_suffix = [0u8; 8];
    OsRng.fill_bytes(&mut rand_suffix);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("vault.json");
    let tmp_path = parent.join(format!(
        ".{file_name}.tmp.{}.{}",
        std::process::id(),
        hex::encode(rand_suffix)
    ));

    let write_res = (|| -> Result<(), SecurityError> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp_path)?;
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600))?;
        }

        fs::rename(&tmp_path, path)?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_util::TestDir;

    #[test]
    fn vault_init_unlock_crud_lock_and_persistence() {
        let tmp = TestDir::new();
        let vault_path = tmp.path().join("nested").join("vault.json");

        let mut vault = Vault::new(&vault_path);
        assert!(!vault.status().initialized);
        assert!(!vault.status().unlocked);

        let st = vault.init("correct-horse-battery-staple", false).unwrap();
        assert!(st.initialized);
        assert!(st.unlocked);
        assert!(!st.os_keyring_enabled);
        assert_eq!(st.entry_count, 0);

        vault.set_secret("github:work", "ghp_secret123").unwrap();
        vault.set_secret("gitlab:oss", "glpat-secret456").unwrap();

        assert_eq!(
            vault.get_secret("github:work").unwrap().unwrap().expose_secret(),
            "ghp_secret123"
        );
        assert_eq!(
            vault.list_keys().unwrap(),
            vec!["github:work".to_string(), "gitlab:oss".to_string()]
        );

        let locked = vault.lock();
        assert!(locked.initialized);
        assert!(!locked.unlocked);
        assert_eq!(locked.entry_count, 2);
        assert!(matches!(
            vault.get_secret("github:work"),
            Err(SecurityError::VaultLocked)
        ));

        // Re-open from disk with new Vault instance
        let mut vault2 = Vault::new(&vault_path);
        let unlocked = vault2.unlock("correct-horse-battery-staple").unwrap();
        assert!(unlocked.unlocked);
        assert_eq!(unlocked.entry_count, 2);
        assert_eq!(
            vault2.get_secret("gitlab:oss").unwrap().unwrap().expose_secret(),
            "glpat-secret456"
        );

        assert!(vault2.delete_secret("github:work").unwrap());
        assert!(!vault2.delete_secret("nonexistent").unwrap());
        assert_eq!(vault2.list_keys().unwrap(), vec!["gitlab:oss".to_string()]);
    }

    #[test]
    fn vault_wrong_passphrase_rejected() {
        let tmp = TestDir::new();
        let vault_path = tmp.path().join("vault.json");
        let mut vault = Vault::new(&vault_path);
        vault.init("real-passphrase", false).unwrap();
        vault.set_secret("token", "abc").unwrap();
        vault.lock();

        let mut vault2 = Vault::new(&vault_path);
        let err = vault2.unlock("wrong-passphrase").unwrap_err();
        assert!(matches!(err, SecurityError::InvalidPassphrase));
        assert!(!vault2.status().unlocked);
    }

    #[test]
    fn vault_tamper_detection_on_payload_and_kdf() {
        let tmp = TestDir::new();
        let vault_path = tmp.path().join("vault.json");
        let mut vault = Vault::new(&vault_path);
        vault.init("my-pass", false).unwrap();
        vault.set_secret("k", "v").unwrap();
        vault.lock();

        // Tamper with ciphertext byte
        let raw = fs::read_to_string(&vault_path).unwrap();
        let mut parsed: VaultFile = serde_json::from_str(&raw).unwrap();
        let mut ct = B64.decode(&parsed.payload.ciphertext_b64).unwrap();
        ct[0] ^= 0xFF;
        parsed.payload.ciphertext_b64 = B64.encode(ct);
        fs::write(&vault_path, serde_json::to_vec(&parsed).unwrap()).unwrap();

        let mut vault2 = Vault::new(&vault_path);
        let err = vault2.unlock("my-pass").unwrap_err();
        assert!(matches!(err, SecurityError::VaultCorrupted(_)));
    }

    #[test]
    fn vault_auto_lock_expiration() {
        let tmp = TestDir::new();
        let vault_path = tmp.path().join("vault.json");
        let mut vault = Vault::new(&vault_path);
        vault.init("pass", false).unwrap();
        vault.set_secret("k", "v").unwrap();
        vault.lock();

        vault
            .unlock_with_ttl("pass", StdDuration::from_millis(1))
            .unwrap();
        std::thread::sleep(StdDuration::from_millis(25));
        assert!(!vault.status().unlocked);
        assert!(matches!(vault.get_secret("k"), Err(SecurityError::VaultLocked)));
    }

    #[test]
    fn secret_string_redacts_debug() {
        let secret = SecretString::new("super-secret-token");
        assert_eq!(format!("{secret:?}"), "SecretString([REDACTED])");
        assert_eq!(secret.expose_secret(), "super-secret-token");
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn vault_os_keyring_wrapping_and_cleanup() {
        let tmp = TestDir::new();
        let vault_path = tmp.path().join("vault-kr.json");
        let mut vault = Vault::new(&vault_path);

        let st = vault.init("kr-passphrase", true).unwrap();
        assert!(st.os_keyring_enabled);
        vault.set_secret("provider:github", "ghp_kr_test_123").unwrap();
        let vault_id = vault.read_vault_file().unwrap().vault_id;
        vault.lock();

        let mut vault2 = Vault::new(&vault_path);
        let st2 = vault2.unlock_with_keyring().unwrap();
        assert!(st2.unlocked);
        assert_eq!(
            vault2
                .get_secret("provider:github")
                .unwrap()
                .unwrap()
                .expose_secret(),
            "ghp_kr_test_123"
        );

        // Clean up test entry from OS keyring
        let account = format!("vault-{vault_id}");
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, &account) {
            let _ = entry.delete_credential();
        }
    }
}
