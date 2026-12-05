use thiserror::Error;

/// Errors returned by `gittd-security` operations.
///
/// Error messages are constructed to never include raw secret material,
/// passphrases, or bearer tokens.
#[derive(Debug, Error)]
pub enum SecurityError {
    #[error("vault is not initialized")]
    VaultNotInitialized,

    #[error("vault is already initialized")]
    VaultAlreadyInitialized,

    #[error("vault is locked")]
    VaultLocked,

    #[error("invalid passphrase or corrupted vault key material")]
    InvalidPassphrase,

    #[error("vault data is corrupted: {0}")]
    VaultCorrupted(String),

    #[error("invalid input: {0}")]
    InvalidInput(String),

    #[error("path traversal rejected: {0}")]
    PathTraversal(String),

    #[error("cryptographic operation failed: {0}")]
    Crypto(String),

    #[error("OS keyring error: {0}")]
    Keyring(String),

    #[error("external tool execution failed: {0}")]
    ProcessFailed(String),

    #[error("audit log integrity violation at entry {index}: {reason}")]
    AuditTampered { index: usize, reason: String },

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("serialization error: {0}")]
    Serialization(#[from] serde_json::Error),
}
