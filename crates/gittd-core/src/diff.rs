use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffLineKind {
    Context,
    Add,
    Del,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub old_line: Option<usize>,
    pub new_line: Option<usize>,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffHunk {
    pub header: String,
    pub old_start: usize,
    pub old_lines: usize,
    pub new_start: usize,
    pub new_lines: usize,
    pub patch: String,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    pub is_binary: bool,
    pub additions: usize,
    pub deletions: usize,
    pub hunks: Vec<DiffHunk>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary_note: Option<String>,
}

/// Parses raw `git diff` unified diff text into structured per-file diffs and hunks.
pub fn parse_diff_output(raw: &str) -> Vec<FileDiff> {
    let mut files: Vec<FileDiff> = Vec::new();
    let lines: Vec<&str> = raw.lines().collect();
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i];
        if !line.starts_with("diff --git ") {
            i += 1;
            continue;
        }

        let (mut path, mut old_path) = parse_diff_git_header(line);
        let mut is_binary = false;
        let mut additions = 0usize;
        let mut deletions = 0usize;
        let mut hunks = Vec::new();
        let mut header_lines = vec![line.to_string()];
        let mut minus_line: Option<String> = None;
        let mut plus_line: Option<String> = None;
        let mut is_renamed = false;
        let mut is_new_file = false;
        let mut is_deleted_file = false;
        let mut old_mode: Option<String> = None;
        let mut new_mode: Option<String> = None;

        i += 1;

        // Parse extended file headers until next `diff --git` or first `@@`
        while i < lines.len() && !lines[i].starts_with("diff --git ") && !lines[i].starts_with("@@ ") {
            let hline = lines[i];
            if let Some(rest) = hline.strip_prefix("rename from ") {
                old_path = Some(rest.to_string());
                is_renamed = true;
                header_lines.push(hline.to_string());
            } else if let Some(rest) = hline.strip_prefix("rename to ") {
                path = rest.to_string();
                is_renamed = true;
                header_lines.push(hline.to_string());
            } else if let Some(rest) = hline.strip_prefix("copy from ") {
                old_path = Some(rest.to_string());
                header_lines.push(hline.to_string());
            } else if let Some(rest) = hline.strip_prefix("copy to ") {
                path = rest.to_string();
                header_lines.push(hline.to_string());
            } else if hline.starts_with("--- ") {
                let p = hline.trim_start_matches("--- ").trim();
                if p != "/dev/null" {
                    let stripped = p.strip_prefix("a/").unwrap_or(p);
                    if old_path.is_none() && stripped != path {
                        old_path = Some(stripped.to_string());
                    }
                }
                minus_line = Some(hline.to_string());
            } else if hline.starts_with("+++ ") {
                let p = hline.trim_start_matches("+++ ").trim();
                if p != "/dev/null" {
                    let stripped = p.strip_prefix("b/").unwrap_or(p);
                    path = stripped.to_string();
                }
                plus_line = Some(hline.to_string());
            } else if hline.starts_with("Binary files ") || hline == "GIT binary patch" {
                is_binary = true;
            } else if hline.starts_with("new file mode ") {
                is_new_file = true;
                header_lines.push(hline.to_string());
            } else if hline.starts_with("deleted file mode ") {
                is_deleted_file = true;
                header_lines.push(hline.to_string());
            } else if let Some(rest) = hline.strip_prefix("old mode ") {
                old_mode = Some(rest.trim().to_string());
                header_lines.push(hline.to_string());
            } else if let Some(rest) = hline.strip_prefix("new mode ") {
                new_mode = Some(rest.trim().to_string());
                header_lines.push(hline.to_string());
            }
            i += 1;
        }

        // Build clean patch header prefix for single-hunk `git apply`
        let mut patch_prefix = String::new();
        for hl in &header_lines {
            patch_prefix.push_str(hl);
            patch_prefix.push('\n');
        }
        let m_line = minus_line.unwrap_or_else(|| {
            format!("--- a/{}", old_path.as_deref().unwrap_or(&path))
        });
        let p_line = plus_line.unwrap_or_else(|| format!("+++ b/{path}"));
        patch_prefix.push_str(&m_line);
        patch_prefix.push('\n');
        patch_prefix.push_str(&p_line);
        patch_prefix.push('\n');

        // Parse hunks for this file
        while i < lines.len() && !lines[i].starts_with("diff --git ") {
            let hline = lines[i];
            if hline.starts_with("@@ ") {
                if let Some((old_start, old_lines, new_start, new_lines)) = parse_hunk_header(hline) {
                    let hunk_header = hline.to_string();
                    let mut hunk_lines = Vec::new();
                    let mut raw_hunk_body = Vec::new();
                    let mut cur_old = old_start;
                    let mut cur_new = new_start;

                    i += 1;
                    while i < lines.len()
                        && !lines[i].starts_with("diff --git ")
                        && !lines[i].starts_with("@@ ")
                    {
                        let body_line = lines[i];
                        if body_line.starts_with('\\') {
                            // `\ No newline at end of file`
                            raw_hunk_body.push(body_line.to_string());
                        } else if let Some(rest) = body_line.strip_prefix('+') {
                            additions += 1;
                            hunk_lines.push(DiffLine {
                                kind: DiffLineKind::Add,
                                old_line: None,
                                new_line: Some(cur_new),
                                content: rest.to_string(),
                            });
                            cur_new += 1;
                            raw_hunk_body.push(body_line.to_string());
                        } else if let Some(rest) = body_line.strip_prefix('-') {
                            deletions += 1;
                            hunk_lines.push(DiffLine {
                                kind: DiffLineKind::Del,
                                old_line: Some(cur_old),
                                new_line: None,
                                content: rest.to_string(),
                            });
                            cur_old += 1;
                            raw_hunk_body.push(body_line.to_string());
                        } else {
                            let content = body_line.strip_prefix(' ').unwrap_or(body_line);
                            hunk_lines.push(DiffLine {
                                kind: DiffLineKind::Context,
                                old_line: Some(cur_old),
                                new_line: Some(cur_new),
                                content: content.to_string(),
                            });
                            cur_old += 1;
                            cur_new += 1;
                            if body_line.starts_with(' ') {
                                raw_hunk_body.push(body_line.to_string());
                            } else {
                                raw_hunk_body.push(format!(" {body_line}"));
                            }
                        }
                        i += 1;
                    }

                    let mut patch = patch_prefix.clone();
                    patch.push_str(&hunk_header);
                    patch.push('\n');
                    for bl in &raw_hunk_body {
                        patch.push_str(bl);
                        patch.push('\n');
                    }

                    hunks.push(DiffHunk {
                        header: hunk_header,
                        old_start,
                        old_lines,
                        new_start,
                        new_lines,
                        patch,
                        lines: hunk_lines,
                    });
                    continue;
                }
            }
            i += 1;
        }

        let summary_note = if hunks.is_empty() && !is_binary {
            if is_renamed {
                Some(format!(
                    "Renamed from {} with no content changes",
                    old_path.as_deref().unwrap_or(&path)
                ))
            } else if let (Some(om), Some(nm)) = (old_mode.as_deref(), new_mode.as_deref()) {
                Some(format!("File mode changed ({om} -> {nm})"))
            } else if is_new_file {
                Some("Empty file added".to_string())
            } else if is_deleted_file {
                Some("Empty file deleted".to_string())
            } else {
                None
            }
        } else {
            None
        };

        files.push(FileDiff {
            path,
            old_path,
            is_binary,
            additions,
            deletions,
            hunks,
            summary_note,
        });
    }

    files
}

/// Parses a single-file diff, falling back to an empty `FileDiff` with `fallback_path` if empty.
pub fn parse_single_file_diff(raw: &str, fallback_path: &str) -> FileDiff {
    parse_diff_output(raw).into_iter().next().unwrap_or(FileDiff {
        path: fallback_path.to_string(),
        old_path: None,
        is_binary: false,
        additions: 0,
        deletions: 0,
        hunks: Vec::new(),
        summary_note: None,
    })
}

/// Synthesizes a `FileDiff` for an untracked file on disk.
pub fn synthesize_untracked_diff(path: &str, bytes: &[u8]) -> FileDiff {
    // Heuristic binary check: NUL byte in first 8KB
    let probe_len = bytes.len().min(8192);
    if bytes[..probe_len].contains(&0) {
        return FileDiff {
            path: path.to_string(),
            old_path: None,
            is_binary: true,
            additions: 0,
            deletions: 0,
            hunks: Vec::new(),
            summary_note: None,
        };
    }

    let text = String::from_utf8_lossy(bytes);
    let text_lines: Vec<&str> = text.lines().collect();
    if text_lines.is_empty() {
        return FileDiff {
            path: path.to_string(),
            old_path: None,
            is_binary: false,
            additions: 0,
            deletions: 0,
            hunks: Vec::new(),
            summary_note: Some("Empty file added".to_string()),
        };
    }

    let line_count = text_lines.len();
    let header = format!("@@ -0,0 +1,{line_count} @@");
    let mut patch = format!("diff --git a/{path} b/{path}\nnew file mode 100644\n--- /dev/null\n+++ b/{path}\n{header}\n");

    let mut diff_lines = Vec::with_capacity(line_count);
    for (idx, line) in text_lines.iter().enumerate() {
        diff_lines.push(DiffLine {
            kind: DiffLineKind::Add,
            old_line: None,
            new_line: Some(idx + 1),
            content: (*line).to_string(),
        });
        patch.push('+');
        patch.push_str(line);
        patch.push('\n');
    }

    if !text.ends_with('\n') {
        patch.push_str("\\ No newline at end of file\n");
    }

    FileDiff {
        path: path.to_string(),
        old_path: None,
        is_binary: false,
        additions: line_count,
        deletions: 0,
        hunks: vec![DiffHunk {
            header,
            old_start: 0,
            old_lines: 0,
            new_start: 1,
            new_lines: line_count,
            patch,
            lines: diff_lines,
        }],
        summary_note: None,
    }
}

fn parse_diff_git_header(line: &str) -> (String, Option<String>) {
    let rest = line.strip_prefix("diff --git ").unwrap_or(line);
    // Typical form: `a/<path> b/<path>`
    if let Some(mid) = rest.find(" b/") {
        let a_part = &rest[..mid];
        let b_part = &rest[mid + 3..];
        let a_clean = a_part.strip_prefix("a/").unwrap_or(a_part).to_string();
        let b_clean = b_part.to_string();
        let old = if a_clean != b_clean {
            Some(a_clean)
        } else {
            None
        };
        return (b_clean, old);
    }

    // Quoted or fallback split
    let parts: Vec<&str> = rest.split_whitespace().collect();
    if parts.len() >= 2 {
        let a = parts[0].trim_matches('"');
        let b = parts[1].trim_matches('"');
        let a_clean = a.strip_prefix("a/").unwrap_or(a).to_string();
        let b_clean = b.strip_prefix("b/").unwrap_or(b).to_string();
        let old = if a_clean != b_clean {
            Some(a_clean)
        } else {
            None
        };
        return (b_clean, old);
    }

    (rest.to_string(), None)
}

/// Parses `@@ -old_start[,old_lines] +new_start[,new_lines] @@...`
pub fn parse_hunk_header(header: &str) -> Option<(usize, usize, usize, usize)> {
    let inner = header.strip_prefix("@@ ")?;
    let end_idx = inner.find(" @@")?;
    let ranges = &inner[..end_idx];
    let mut parts = ranges.split_whitespace();
    let old_part = parts.next()?.strip_prefix('-')?;
    let new_part = parts.next()?.strip_prefix('+')?;

    let (old_start, old_lines) = parse_range_pair(old_part)?;
    let (new_start, new_lines) = parse_range_pair(new_part)?;
    Some((old_start, old_lines, new_start, new_lines))
}

fn parse_range_pair(s: &str) -> Option<(usize, usize)> {
    if let Some((start_s, count_s)) = s.split_once(',') {
        Some((start_s.parse().ok()?, count_s.parse().ok()?))
    } else {
        Some((s.parse().ok()?, 1))
    }
}
