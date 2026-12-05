use crate::error::{GitError, Result};
use crate::git::{ensure_within_repo, run_git_in_repo, validate_repo_dir, validate_text_no_nul};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConflictBlock {
    pub id: usize,
    pub start_line: usize,
    pub end_line: usize,
    pub ours_label: String,
    pub theirs_label: String,
    pub base_label: Option<String>,
    pub ours: String,
    pub theirs: String,
    pub base: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConflictFile {
    pub path: String,
    pub conflicts: Vec<ConflictBlock>,
    pub full_content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ParseSection {
    Ours,
    Base,
    Theirs,
}

/// Parses standard 2-marker and diff3 3-marker merge conflict blocks from file content.
pub fn parse_conflicts(path: &str, content: &str) -> ConflictFile {
    let mut conflicts = Vec::new();
    let lines: Vec<&str> = content.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();

    let mut active_start: Option<usize> = None;
    let mut section = ParseSection::Ours;
    let mut ours_label = String::new();
    let mut theirs_label = String::new();
    let mut base_label: Option<String> = None;
    let mut ours_lines: Vec<&str> = Vec::new();
    let mut base_lines: Vec<&str> = Vec::new();
    let mut theirs_lines: Vec<&str> = Vec::new();
    let mut saw_base = false;

    for (idx, line) in lines.iter().enumerate() {
        let line_no = idx + 1;
        if active_start.is_none() {
            if let Some(rest) = line.strip_prefix("<<<<<<<") {
                active_start = Some(line_no);
                section = ParseSection::Ours;
                ours_label = rest.trim().to_string();
                theirs_label.clear();
                base_label = None;
                ours_lines.clear();
                base_lines.clear();
                theirs_lines.clear();
                saw_base = false;
            }
            continue;
        }

        if let Some(rest) = line.strip_prefix("|||||||") {
            if section == ParseSection::Ours {
                section = ParseSection::Base;
                saw_base = true;
                let lbl = rest.trim();
                base_label = if lbl.is_empty() {
                    None
                } else {
                    Some(lbl.to_string())
                };
                continue;
            }
        }

        if line.starts_with("=======") && (section == ParseSection::Ours || section == ParseSection::Base) {
            section = ParseSection::Theirs;
            continue;
        }

        if let Some(rest) = line.strip_prefix(">>>>>>>") {
            if section == ParseSection::Theirs {
                theirs_label = rest.trim().to_string();
                let start_line = active_start.take().unwrap_or(line_no);
                let id = conflicts.len();
                conflicts.push(ConflictBlock {
                    id,
                    start_line,
                    end_line: line_no,
                    ours_label: ours_label.clone(),
                    theirs_label: theirs_label.clone(),
                    base_label: base_label.clone(),
                    ours: ours_lines.join("\n"),
                    theirs: theirs_lines.join("\n"),
                    base: if saw_base {
                        Some(base_lines.join("\n"))
                    } else {
                        None
                    },
                });
                continue;
            }
        }

        match section {
            ParseSection::Ours => ours_lines.push(line),
            ParseSection::Base => base_lines.push(line),
            ParseSection::Theirs => theirs_lines.push(line),
        }
    }

    ConflictFile {
        path: path.to_string(),
        conflicts,
        full_content: content.to_string(),
    }
}

/// Reads a conflicted file inside `repo` and parses all conflict blocks.
pub async fn get_file_conflicts(repo: &Path, rel_path: &str) -> Result<ConflictFile> {
    let canonical_repo = validate_repo_dir(repo).await?;
    let target = ensure_within_repo(&canonical_repo, rel_path)?;
    let bytes = tokio::fs::read(&target).await?;
    let content = String::from_utf8_lossy(&bytes).into_owned();
    Ok(parse_conflicts(rel_path, &content))
}

/// Safely writes resolved conflict content inside `repo` and optionally runs `git add -- <path>`.
pub async fn resolve_conflict(
    repo: &Path,
    rel_path: &str,
    resolved_content: &str,
    mark_staged: bool,
) -> Result<()> {
    validate_text_no_nul(resolved_content, "resolved_content")?;
    let canonical_repo = validate_repo_dir(repo).await?;
    let target = ensure_within_repo(&canonical_repo, rel_path)?;

    if let Some(parent) = target.parent() {
        if !parent.exists() {
            return Err(GitError::PathTraversal(rel_path.to_string()));
        }
    }

    tokio::fs::write(&target, resolved_content.as_bytes()).await?;

    if mark_staged {
        run_git_in_repo(&canonical_repo, &["add", "--", rel_path], None, None).await?;
    }

    Ok(())
}
