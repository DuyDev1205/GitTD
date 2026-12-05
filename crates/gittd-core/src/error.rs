use std::path::PathBuf;
use thiserror::Error;

pub type Result<T> = std::result::Result<T, GitError>;

#[derive(Debug, Error)]
pub enum GitError {
    #[error("Invalid input for {field}: {reason}")]
    InvalidInput { field: String, reason: String },

    #[error("Rejected unsafe git argument for {field}: {reason}")]
    ArgumentInjection { field: String, reason: String },

    #[error("Repository directory does not exist or is not a directory: {0}")]
    RepoNotFound(PathBuf),

    #[error("Directory is not a Git repository: {0}")]
    NotARepo(PathBuf),

    #[error("Path escapes repository root or targets protected .git metadata: {0}")]
    PathTraversal(String),

    #[error("Git command `{command}` failed (exit {code:?}): {stderr}")]
    CommandFailed {
        command: String,
        code: Option<i32>,
        stderr: String,
    },

    #[error("{message}")]
    PushRejectedBehind {
        local_ref: String,
        remote_ref: String,
        remote: String,
        branch: String,
        ahead: u32,
        behind: u32,
        can_fast_forward: bool,
        message: String,
    },

    #[error("Failed to parse git output: {0}")]
    Parse(String),

    #[error("Nothing to undo")]
    NothingToUndo,

    #[error("Nothing to redo")]
    NothingToRedo,

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}
