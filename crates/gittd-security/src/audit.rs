use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::SecurityError;

/// Genesis `prev_hash` for the first entry in an audit chain (64 zero hex digits).
pub const GENESIS_PREV_HASH: &str =
    "0000000000000000000000000000000000000000000000000000000000000000";

/// A single entry in the append-only, SHA-256 hash-chained security audit log.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AuditEntry {
    pub id: u64,
    pub timestamp: DateTime<Utc>,
    pub action: String,
    pub actor: String,
    pub target: String,
    pub outcome: String,
    pub details: String,
    pub prev_hash: String,
    pub hash: String,
}

/// Result of verifying the integrity of an audit log chain.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AuditVerifyResult {
    pub chain_valid: bool,
    pub total_entries: usize,
    pub broken_at_id: Option<u64>,
    pub error_reason: Option<String>,
    pub entries: Vec<AuditEntry>,
}

/// Thread-safe, append-only SHA-256 hash-chained audit log persisted as JSON Lines.
#[derive(Debug)]
pub struct AuditLog {
    path: PathBuf,
    write_lock: Mutex<()>,
}

impl AuditLog {
    /// Open or prepare an audit log backed by `path`.
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            write_lock: Mutex::new(()),
        }
    }

    /// Return the underlying audit log file path.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Append a new entry to the hash chain and flush it to disk.
    pub fn append(
        &self,
        action: impl Into<String>,
        actor: impl Into<String>,
        target: impl Into<String>,
        outcome: impl Into<String>,
        details: impl Into<String>,
    ) -> Result<AuditEntry, SecurityError> {
        let _guard = self.write_lock.lock().map_err(|_| {
            SecurityError::Io(std::io::Error::other("audit log mutex poisoned"))
        })?;

        if let Some(parent) = self.path.parent().filter(|p| !p.as_os_str().is_empty()) {
            if !parent.exists() {
                fs::create_dir_all(parent)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
                }
            }
        }

        let (next_id, prev_hash) = self.read_chain_tail_locked()?;
        let timestamp = Utc::now();
        let action = action.into();
        let actor = actor.into();
        let target = target.into();
        let outcome = outcome.into();
        let details = details.into();

        let hash = compute_entry_hash(
            next_id,
            &timestamp,
            &action,
            &actor,
            &target,
            &outcome,
            &details,
            &prev_hash,
        );

        let entry = AuditEntry {
            id: next_id,
            timestamp,
            action,
            actor,
            target,
            outcome,
            details,
            prev_hash,
            hash,
        };

        let mut line = serde_json::to_string(&entry)?;
        line.push('\n');

        let mut opts = OpenOptions::new();
        opts.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&self.path)?;
        file.write_all(line.as_bytes())?;
        file.sync_all()?;

        Ok(entry)
    }

    /// Verify the entire hash chain from genesis to tip and return all parsed entries.
    pub fn verify_chain(&self) -> Result<AuditVerifyResult, SecurityError> {
        let _guard = self.write_lock.lock().map_err(|_| {
            SecurityError::Io(std::io::Error::other("audit log mutex poisoned"))
        })?;
        self.verify_chain_locked(None)
    }

    /// Verify the entire hash chain, returning at most the most recent `limit` entries.
    pub fn verify_and_tail(&self, limit: usize) -> Result<AuditVerifyResult, SecurityError> {
        let _guard = self.write_lock.lock().map_err(|_| {
            SecurityError::Io(std::io::Error::other("audit log mutex poisoned"))
        })?;
        self.verify_chain_locked(Some(limit))
    }

    fn read_chain_tail_locked(&self) -> Result<(u64, String), SecurityError> {
        if !self.path.exists() {
            return Ok((1, GENESIS_PREV_HASH.to_string()));
        }
        let report = self.verify_chain_locked(None)?;
        if !report.chain_valid {
            return Err(SecurityError::AuditTampered {
                index: report.broken_at_id.unwrap_or(1) as usize,
                reason: report
                    .error_reason
                    .unwrap_or_else(|| "existing audit chain failed verification".to_string()),
            });
        }
        match report.entries.last() {
            Some(last) => Ok((last.id + 1, last.hash.clone())),
            None => Ok((1, GENESIS_PREV_HASH.to_string())),
        }
    }

    fn verify_chain_locked(
        &self,
        tail_limit: Option<usize>,
    ) -> Result<AuditVerifyResult, SecurityError> {
        if !self.path.exists() {
            return Ok(AuditVerifyResult {
                chain_valid: true,
                total_entries: 0,
                broken_at_id: None,
                error_reason: None,
                entries: Vec::new(),
            });
        }

        let file = fs::File::open(&self.path)?;
        let reader = BufReader::new(file);

        let mut entries = Vec::new();
        let mut expected_id: u64 = 1;
        let mut expected_prev_hash = GENESIS_PREV_HASH.to_string();
        let mut chain_valid = true;
        let mut broken_at_id: Option<u64> = None;
        let mut error_reason: Option<String> = None;

        for (line_idx, line_res) in reader.lines().enumerate() {
            let line = line_res?;
            if line.trim().is_empty() {
                continue;
            }
            let entry: AuditEntry = match serde_json::from_str(&line) {
                Ok(e) => e,
                Err(e) => {
                    chain_valid = false;
                    broken_at_id = Some(expected_id);
                    error_reason = Some(format!("line {} JSON parse error: {e}", line_idx + 1));
                    break;
                }
            };

            if entry.id != expected_id {
                chain_valid = false;
                broken_at_id = Some(entry.id);
                error_reason = Some(format!(
                    "expected entry id {expected_id}, found {}",
                    entry.id
                ));
                entries.push(entry);
                break;
            }

            if entry.prev_hash != expected_prev_hash {
                chain_valid = false;
                broken_at_id = Some(entry.id);
                error_reason = Some(format!(
                    "prev_hash mismatch at entry {}: expected {}, found {}",
                    entry.id, expected_prev_hash, entry.prev_hash
                ));
                entries.push(entry);
                break;
            }

            let recomputed = compute_entry_hash(
                entry.id,
                &entry.timestamp,
                &entry.action,
                &entry.actor,
                &entry.target,
                &entry.outcome,
                &entry.details,
                &entry.prev_hash,
            );

            if entry.hash != recomputed {
                chain_valid = false;
                broken_at_id = Some(entry.id);
                error_reason = Some(format!(
                    "SHA-256 hash mismatch at entry {} (tampering detected)",
                    entry.id
                ));
                entries.push(entry);
                break;
            }

            expected_prev_hash = entry.hash.clone();
            expected_id += 1;
            entries.push(entry);
        }

        let total_entries = entries.len();
        if let Some(limit) = tail_limit {
            if entries.len() > limit {
                let start = entries.len() - limit;
                entries = entries.split_off(start);
            }
        }

        Ok(AuditVerifyResult {
            chain_valid,
            total_entries,
            broken_at_id,
            error_reason,
            entries,
        })
    }
}

#[allow(clippy::too_many_arguments)]
fn compute_entry_hash(
    id: u64,
    timestamp: &DateTime<Utc>,
    action: &str,
    actor: &str,
    target: &str,
    outcome: &str,
    details: &str,
    prev_hash: &str,
) -> String {
    let mut hasher = Sha256::new();
    hash_field(&mut hasher, &id.to_string());
    hash_field(
        &mut hasher,
        &timestamp.to_rfc3339_opts(SecondsFormat::Nanos, true),
    );
    hash_field(&mut hasher, action);
    hash_field(&mut hasher, actor);
    hash_field(&mut hasher, target);
    hash_field(&mut hasher, outcome);
    hash_field(&mut hasher, details);
    hash_field(&mut hasher, prev_hash);
    hex::encode(hasher.finalize())
}

fn hash_field(hasher: &mut Sha256, field: &str) {
    let bytes = field.as_bytes();
    hasher.update((bytes.len() as u64).to_be_bytes());
    hasher.update(bytes);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_util::TestDir;

    #[test]
    fn audit_append_and_verify_chain_succeeds() {
        let tmp = TestDir::new();
        let log = AuditLog::new(tmp.path().join("audit.jsonl"));

        let empty = log.verify_chain().unwrap();
        assert!(empty.chain_valid);
        assert_eq!(empty.total_entries, 0);

        let e1 = log
            .append("vault.init", "local-user", "vault.json", "success", "argon2id")
            .unwrap();
        assert_eq!(e1.id, 1);
        assert_eq!(e1.prev_hash, GENESIS_PREV_HASH);

        let e2 = log
            .append(
                "secret.scan",
                "pre-commit",
                "repo",
                "blocked",
                "1 finding",
            )
            .unwrap();
        assert_eq!(e2.id, 2);
        assert_eq!(e2.prev_hash, e1.hash);

        let e3 = log
            .append("git.push", "local-user", "origin/main", "success", "ok")
            .unwrap();
        assert_eq!(e3.id, 3);
        assert_eq!(e3.prev_hash, e2.hash);

        let report = log.verify_chain().unwrap();
        assert!(report.chain_valid);
        assert_eq!(report.total_entries, 3);
        assert_eq!(report.entries.len(), 3);

        let tail = log.verify_and_tail(2).unwrap();
        assert!(tail.chain_valid);
        assert_eq!(tail.total_entries, 3);
        assert_eq!(tail.entries.len(), 2);
        assert_eq!(tail.entries[0].id, 2);
        assert_eq!(tail.entries[1].id, 3);
    }

    #[test]
    fn audit_detects_tampering_and_refuses_further_appends() {
        let tmp = TestDir::new();
        let path = tmp.path().join("audit.jsonl");
        let log = AuditLog::new(&path);

        log.append("vault.init", "user", "vault", "success", "")
            .unwrap();
        log.append("auth.login", "user", "server", "success", "127.0.0.1")
            .unwrap();
        log.append("git.commit", "user", "HEAD", "success", "abc123")
            .unwrap();

        // Tamper with entry #2's outcome in the file.
        let contents = fs::read_to_string(&path).unwrap();
        let tampered = contents.replacen("\"127.0.0.1\"", "\"evil.host\"", 1);
        fs::write(&path, tampered).unwrap();

        let report = log.verify_chain().unwrap();
        assert!(!report.chain_valid);
        assert_eq!(report.broken_at_id, Some(2));
        assert!(report
            .error_reason
            .as_deref()
            .unwrap_or("")
            .contains("tampering"));

        // Appending after tampering must fail rather than extending a corrupted chain.
        let err = log
            .append("vault.lock", "user", "vault", "success", "")
            .unwrap_err();
        assert!(matches!(err, SecurityError::AuditTampered { index: 2, .. }));
    }

    #[test]
    fn audit_detects_deleted_middle_entry() {
        let tmp = TestDir::new();
        let path = tmp.path().join("audit.jsonl");
        let log = AuditLog::new(&path);

        log.append("e1", "u", "t", "ok", "").unwrap();
        log.append("e2", "u", "t", "ok", "").unwrap();
        log.append("e3", "u", "t", "ok", "").unwrap();

        let lines: Vec<String> = fs::read_to_string(&path)
            .unwrap()
            .lines()
            .map(str::to_string)
            .collect();
        // Drop line 2 (entry id 2)
        fs::write(&path, format!("{}\n{}\n", lines[0], lines[2])).unwrap();

        let report = log.verify_chain().unwrap();
        assert!(!report.chain_valid);
        assert_eq!(report.broken_at_id, Some(3));
    }
}
