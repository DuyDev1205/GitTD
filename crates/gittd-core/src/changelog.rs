use crate::diff::parse_diff_output;
use crate::error::Result;
use crate::git::{ensure_within_repo, run_git_raw_readonly, validate_ref_or_rev, validate_repo_dir};
use crate::repo::{get_status, read_head_info};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;

const EMPTY_TREE_SHA: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_FILE_EXCERPT_BYTES: usize = 3500;
const DEFAULT_MAX_DIFF_BYTES: usize = 36_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChangelogScope {
    Wip,
    Today {
        #[serde(default)]
        include_wip: bool,
    },
    SinceCommit {
        base: String,
        #[serde(default)]
        include_wip: bool,
    },
    LastNCommits {
        count: usize,
        #[serde(default)]
        include_wip: bool,
    },
    Range {
        base: String,
        head: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChangelogFileDigest {
    pub path: String,
    pub status: String,
    pub module: String,
    pub additions: usize,
    pub deletions: usize,
    pub symbols: Vec<String>,
    pub patch_excerpt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub omitted_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChangelogDigest {
    pub repo_path: String,
    pub repo_name: String,
    pub branch: Option<String>,
    pub head_sha: Option<String>,
    pub base_sha: Option<String>,
    pub scope_label: String,
    pub commit_count: usize,
    pub commit_subjects: Vec<String>,
    pub total_files: usize,
    pub included_files: usize,
    pub omitted_files: usize,
    pub total_additions: usize,
    pub total_deletions: usize,
    pub modules: Vec<String>,
    pub files: Vec<ChangelogFileDigest>,
}

/// Returns true if `path` is a lockfile, self-referential/meta doc, build artifact, minified bundle, binary/media, or matches `extra_ignores`.
pub fn is_noisy_changelog_file(path: &str, extra_ignores: &[String]) -> bool {
    let norm = path.replace('\\', "/").to_ascii_lowercase();
    let file_name = norm.rsplit('/').next().unwrap_or(norm.as_str());

    const LOCKFILES: &[&str] = &[
        "package-lock.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "cargo.lock",
        "pipfile.lock",
        "poetry.lock",
        "composer.lock",
    ];
    if LOCKFILES.contains(&file_name) {
        return true;
    }

    const META_DOCS: &[&str] = &[
        "changelog.md",
        "agents.md",
        "claude.md",
        "ui_standards.md",
    ];
    if META_DOCS.contains(&file_name) {
        return true;
    }

    if norm.ends_with(".min.js") || norm.ends_with(".min.css") || norm.ends_with(".map") {
        return true;
    }

    const NOISY_DIRS: &[&str] = &["dist/", "build/", ".next/", "target/", "node_modules/"];
    for dir in NOISY_DIRS {
        if norm.starts_with(dir) || norm.contains(&format!("/{dir}")) {
            return true;
        }
    }

    const BINARY_EXTS: &[&str] = &[
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svg", ".pdf", ".xlsx", ".docx",
        ".zip", ".exe", ".dll", ".wasm", ".woff", ".woff2", ".ttf",
    ];
    if BINARY_EXTS.iter().any(|ext| norm.ends_with(ext)) {
        return true;
    }

    for pat in extra_ignores {
        let p = pat.trim().to_ascii_lowercase();
        if p.is_empty() {
            continue;
        }
        let stripped = p.trim_start_matches('*');
        if stripped.is_empty() {
            continue;
        }
        if norm.contains(stripped) || norm.ends_with(stripped) {
            return true;
        }
    }

    false
}

/// Returns true if `path` is a developer/meta/infrastructure file that end users should not see in user-facing changelogs.
pub fn is_dev_infra_file(path: &str) -> bool {
    let norm = path.replace('\\', "/").to_ascii_lowercase();
    let norm_trimmed = norm.trim_start_matches("./").trim_start_matches('/');
    let file_name = norm_trimmed.rsplit('/').next().unwrap_or(norm_trimmed);

    const INFRA_DIRS: &[&str] = &[".github/", "scripts/", "tests/", "__tests__/", "postman/"];
    for dir in INFRA_DIRS {
        if norm_trimmed.starts_with(dir) || norm_trimmed.contains(&format!("/{dir}")) {
            return true;
        }
    }

    const INFRA_FILENAMES: &[&str] = &[
        "readme.md",
        "security.md",
        "license",
        "license.md",
        "cargo.toml",
        "package.json",
        "tsconfig.json",
        "tsconfig.app.json",
        "tsconfig.node.json",
        "tsconfig.tsbuildinfo",
        "vite.config.ts",
        "vite.config.js",
        "dockerfile",
        "docker-compose.yml",
        "nginx.conf",
        ".gitignore",
        ".dockerignore",
        "pipfile",
        "tauri.conf.json",
        "info.plist",
    ];
    if INFRA_FILENAMES.contains(&file_name)
        || file_name.starts_with(".eslintrc")
        || file_name.starts_with(".prettierrc")
    {
        return true;
    }

    const INFRA_EXTS: &[&str] = &[".sh", ".ps1", ".bat", ".cmd"];
    if INFRA_EXTS.iter().any(|ext| norm_trimmed.ends_with(ext)) {
        return true;
    }

    const TEST_SUFFIXES: &[&str] = &[
        "_test.rs",
        "_tests.rs",
        ".test.ts",
        ".test.tsx",
        ".spec.ts",
        ".spec.tsx",
    ];
    TEST_SUFFIXES.iter().any(|suf| file_name.ends_with(suf))
}

/// Strips generic source/folder prefixes to infer a human-meaningful module or screen name.
pub fn infer_module_name(path: &str) -> String {
    let norm = path.replace('\\', "/");
    let mut rest = norm.trim_start_matches('/');

    const PREFIXES: &[&str] = &[
        "reactjs_webapp/src/",
        "web/src/",
        "flask_apiapp/",
        "crates/",
        "src/",
        "pages/",
        "components/",
        "routes/",
    ];

    loop {
        let mut matched = false;
        let lower = rest.to_ascii_lowercase();
        for prefix in PREFIXES {
            if lower.starts_with(prefix) {
                rest = &rest[prefix.len()..];
                matched = true;
                break;
            }
        }
        if !matched {
            break;
        }
    }

    if let Some((first_dir, _)) = rest.split_once('/') {
        if !first_dir.is_empty() {
            return first_dir.to_string();
        }
    }

    let file = rest.rsplit('/').next().unwrap_or(rest);
    if file.is_empty() {
        return "general".to_string();
    }
    if let Some((stem, _ext)) = file.rsplit_once('.') {
        if !stem.is_empty() {
            return stem.to_string();
        }
    }
    file.to_string()
}

fn truncate_utf8_safe(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    let mut out = s[..end].to_string();
    out.push_str("\n... [truncated]");
    out
}

#[derive(Debug, Clone)]
struct RawFileChange {
    path: String,
    status: String,
    is_binary: bool,
    additions: usize,
    deletions: usize,
    symbols: Vec<String>,
    patch_excerpt: String,
}

fn extract_symbols_from_hunk_header(header: &str) -> Option<String> {
    let after_prefix = header.strip_prefix("@@ ")?;
    let (_, ctx) = after_prefix.split_once(" @@")?;
    let trimmed = ctx.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn parse_raw_diff_to_changes(raw_diff: &str, default_status_map: &HashMap<String, String>) -> Vec<RawFileChange> {
    let parsed = parse_diff_output(raw_diff);
    let mut out = Vec::with_capacity(parsed.len());

    for f in parsed {
        let status = default_status_map
            .get(&f.path)
            .cloned()
            .unwrap_or_else(|| {
                if f.old_path.is_some() {
                    "R".to_string()
                } else {
                    "M".to_string()
                }
            });

        let mut symbols = Vec::new();
        let mut seen_syms = HashSet::new();
        let mut excerpt = String::new();

        for hunk in &f.hunks {
            if let Some(sym) = extract_symbols_from_hunk_header(&hunk.header) {
                if seen_syms.insert(sym.clone()) {
                    symbols.push(sym);
                }
            }
            excerpt.push_str(&hunk.header);
            excerpt.push('\n');
            for line in &hunk.lines {
                let prefix = match line.kind {
                    crate::diff::DiffLineKind::Add => '+',
                    crate::diff::DiffLineKind::Del => '-',
                    crate::diff::DiffLineKind::Context => ' ',
                };
                excerpt.push(prefix);
                excerpt.push_str(&line.content);
                excerpt.push('\n');
            }
        }

        out.push(RawFileChange {
            path: f.path,
            status,
            is_binary: f.is_binary,
            additions: f.additions,
            deletions: f.deletions,
            symbols,
            patch_excerpt: excerpt,
        });
    }

    out
}

async fn read_name_status_map(canonical: &Path, args: &[&str]) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(out) = run_git_raw_readonly(Some(canonical), args).await else {
        return map;
    };
    let text = out.stdout_lossy();
    let tokens: Vec<&str> = text.split('\0').collect();
    let mut i = 0;
    while i < tokens.len() {
        let st_tok = tokens[i];
        i += 1;
        if st_tok.is_empty() {
            continue;
        }
        let st = st_tok.chars().next().unwrap_or('M').to_string();
        if (st_tok.starts_with('R') || st_tok.starts_with('C')) && i + 1 < tokens.len() {
            let new_p = tokens[i + 1].to_string();
            i += 2;
            map.insert(new_p, st);
        } else if i < tokens.len() {
            let p = tokens[i].to_string();
            i += 1;
            map.insert(p, st);
        }
    }
    map
}

async fn collect_wip_changes(canonical: &Path) -> Result<Vec<RawFileChange>> {
    let (staged_out, unstaged_out, staged_ns, unstaged_ns, status_res) = tokio::join!(
        run_git_raw_readonly(Some(canonical), &["diff", "--cached", "-U2", "-M"]),
        run_git_raw_readonly(Some(canonical), &["diff", "-U2", "-M"]),
        read_name_status_map(canonical, &["diff", "--cached", "--name-status", "-z", "-M"]),
        read_name_status_map(canonical, &["diff", "--name-status", "-z", "-M"]),
        get_status(canonical),
    );

    let staged_changes = parse_raw_diff_to_changes(&staged_out?.stdout_lossy(), &staged_ns);
    let unstaged_changes = parse_raw_diff_to_changes(&unstaged_out?.stdout_lossy(), &unstaged_ns);

    let mut by_path: HashMap<String, RawFileChange> = HashMap::new();
    let mut order: Vec<String> = Vec::new();

    for ch in staged_changes.into_iter().chain(unstaged_changes) {
        if let Some(existing) = by_path.get_mut(&ch.path) {
            existing.additions += ch.additions;
            existing.deletions += ch.deletions;
            existing.is_binary = existing.is_binary || ch.is_binary;
            for s in ch.symbols {
                if !existing.symbols.contains(&s) {
                    existing.symbols.push(s);
                }
            }
            if !ch.patch_excerpt.is_empty() {
                if !existing.patch_excerpt.is_empty() {
                    existing.patch_excerpt.push('\n');
                }
                existing.patch_excerpt.push_str(&ch.patch_excerpt);
            }
        } else {
            order.push(ch.path.clone());
            by_path.insert(ch.path.clone(), ch);
        }
    }

    if let Ok(st) = status_res {
        for entry in st.untracked {
            if by_path.contains_key(&entry.path) {
                continue;
            }
            let Ok(full_path) = ensure_within_repo(canonical, &entry.path) else {
                continue;
            };
            let Ok(bytes) = tokio::fs::read(&full_path).await else {
                continue;
            };
            let probe_len = bytes.len().min(8192);
            let is_binary = bytes[..probe_len].contains(&0);
            let mut excerpt = String::new();
            let mut additions = 0usize;
            if !is_binary {
                let preview_bytes = &bytes[..bytes.len().min(2048)];
                let preview_text = String::from_utf8_lossy(preview_bytes);
                let line_cnt = preview_text.lines().count();
                additions = line_cnt;
                excerpt.push_str(&format!("@@ -0,0 +1,{line_cnt} @@\n"));
                for line in preview_text.lines() {
                    excerpt.push('+');
                    excerpt.push_str(line);
                    excerpt.push('\n');
                }
            }
            order.push(entry.path.clone());
            by_path.insert(
                entry.path.clone(),
                RawFileChange {
                    path: entry.path,
                    status: "?".to_string(),
                    is_binary,
                    additions,
                    deletions: 0,
                    symbols: Vec::new(),
                    patch_excerpt: excerpt,
                },
            );
        }
    }

    Ok(order.into_iter().filter_map(|p| by_path.remove(&p)).collect())
}

async fn collect_commit_range_diff(
    canonical: &Path,
    base: &str,
    head: &str,
) -> Result<Vec<RawFileChange>> {
    let diff_args = ["diff", "-U2", "-M", base, head, "--"];
    let ns_args = ["diff", "--name-status", "-z", "-M", base, head, "--"];
    let (diff_res, ns_map) = tokio::join!(
        run_git_raw_readonly(Some(canonical), &diff_args),
        read_name_status_map(canonical, &ns_args),
    );
    let raw = diff_res?.stdout_lossy();
    Ok(parse_raw_diff_to_changes(&raw, &ns_map))
}

async fn read_log_commits(canonical: &Path, log_args: &[&str]) -> Vec<(String, String)> {
    let Ok(out) = run_git_raw_readonly(Some(canonical), log_args).await else {
        return Vec::new();
    };
    let mut commits = Vec::new();
    for line in out.stdout_lossy().lines() {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.is_empty() {
            continue;
        }
        if let Some((sha, subj)) = trimmed.split_once('\0') {
            commits.push((sha.trim().to_string(), subj.trim().to_string()));
        }
    }
    commits
}

async fn resolve_parent_or_empty_tree(canonical: &Path, oldest_sha: &str) -> String {
    let parent_expr = format!("{oldest_sha}^");
    match run_git_raw_readonly(Some(canonical), &["rev-parse", "--verify", &parent_expr]).await {
        Ok(out) => {
            let s = out.stdout_lossy().trim().to_string();
            if s.is_empty() {
                EMPTY_TREE_SHA.to_string()
            } else {
                s
            }
        }
        Err(_) => EMPTY_TREE_SHA.to_string(),
    }
}

fn merge_raw_changes(base_changes: Vec<RawFileChange>, extra_changes: Vec<RawFileChange>) -> Vec<RawFileChange> {
    let mut by_path: HashMap<String, RawFileChange> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for ch in base_changes.into_iter().chain(extra_changes) {
        if let Some(existing) = by_path.get_mut(&ch.path) {
            existing.additions += ch.additions;
            existing.deletions += ch.deletions;
            existing.is_binary = existing.is_binary || ch.is_binary;
            for s in ch.symbols {
                if !existing.symbols.contains(&s) {
                    existing.symbols.push(s);
                }
            }
            if !ch.patch_excerpt.is_empty() {
                if !existing.patch_excerpt.is_empty() {
                    existing.patch_excerpt.push('\n');
                }
                existing.patch_excerpt.push_str(&ch.patch_excerpt);
            }
        } else {
            order.push(ch.path.clone());
            by_path.insert(ch.path.clone(), ch);
        }
    }
    order.into_iter().filter_map(|p| by_path.remove(&p)).collect()
}

/// Extracts a bounded, noise-filtered diff digest for the requested scope (working tree, today, since commit, last N, or range).
pub async fn extract_changelog_digest(
    repo: &Path,
    scope: &ChangelogScope,
    extra_ignores: &[String],
    max_diff_bytes: usize,
) -> Result<ChangelogDigest> {
    let canonical = validate_repo_dir(repo).await?;
    let repo_name = canonical
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| canonical.to_string_lossy().into_owned());
    let repo_path = canonical.to_string_lossy().into_owned();
    let (head_branch, head_sha, _) = read_head_info(&canonical).await;
    let budget = if max_diff_bytes == 0 {
        DEFAULT_MAX_DIFF_BYTES
    } else {
        max_diff_bytes
    };

    let mut base_sha: Option<String> = None;
    let mut commit_subjects: Vec<String> = Vec::new();
    let mut commit_count: usize = 0;
    let scope_label: String;
    let mut raw_changes: Vec<RawFileChange> = Vec::new();

    match scope {
        ChangelogScope::Wip => {
            scope_label = "Working Tree (WIP)".to_string();
            raw_changes = collect_wip_changes(&canonical).await?;
        }
        ChangelogScope::Today { include_wip } => {
            scope_label = "Today".to_string();
            if head_sha.is_some() {
                let commits = read_log_commits(
                    &canonical,
                    &["log", "--since=00:00:00", "--format=%H%x00%s"],
                )
                .await;
                commit_count = commits.len();
                commit_subjects = commits.iter().map(|(_, s)| s.clone()).collect();
                if let Some((oldest_sha, _)) = commits.last() {
                    let base = resolve_parent_or_empty_tree(&canonical, oldest_sha).await;
                    raw_changes = collect_commit_range_diff(&canonical, &base, "HEAD").await?;
                    base_sha = Some(base);
                }
            }
            if *include_wip {
                let wip = collect_wip_changes(&canonical).await?;
                raw_changes = merge_raw_changes(raw_changes, wip);
            }
        }
        ChangelogScope::LastNCommits { count, include_wip } => {
            let n = (*count).clamp(1, 50);
            scope_label = format!("Last {n} commits");
            if head_sha.is_some() {
                let n_str = n.to_string();
                let commits = read_log_commits(
                    &canonical,
                    &["log", "-n", &n_str, "--format=%H%x00%s"],
                )
                .await;
                commit_count = commits.len();
                commit_subjects = commits.iter().map(|(_, s)| s.clone()).collect();
                if let Some((oldest_sha, _)) = commits.last() {
                    let base = resolve_parent_or_empty_tree(&canonical, oldest_sha).await;
                    raw_changes = collect_commit_range_diff(&canonical, &base, "HEAD").await?;
                    base_sha = Some(base);
                }
            }
            if *include_wip {
                let wip = collect_wip_changes(&canonical).await?;
                raw_changes = merge_raw_changes(raw_changes, wip);
            }
        }
        ChangelogScope::SinceCommit { base, include_wip } => {
            validate_ref_or_rev(base, "base")?;
            let short: String = base.chars().take(7).collect();
            scope_label = format!("Since {short}");
            if head_sha.is_some() {
                let range_spec = format!("{base}..HEAD");
                let commits = read_log_commits(
                    &canonical,
                    &["log", &range_spec, "--format=%H%x00%s"],
                )
                .await;
                commit_count = commits.len();
                commit_subjects = commits.iter().map(|(_, s)| s.clone()).collect();
                raw_changes = collect_commit_range_diff(&canonical, base, "HEAD").await?;
                base_sha = Some(base.clone());
            }
            if *include_wip {
                let wip = collect_wip_changes(&canonical).await?;
                raw_changes = merge_raw_changes(raw_changes, wip);
            }
        }
        ChangelogScope::Range { base, head } => {
            validate_ref_or_rev(base, "base")?;
            validate_ref_or_rev(head, "head")?;
            let b_short: String = base.chars().take(7).collect();
            let h_short: String = head.chars().take(7).collect();
            scope_label = format!("{b_short}..{h_short}");
            let range_spec = format!("{base}..{head}");
            let commits = read_log_commits(
                &canonical,
                &["log", &range_spec, "--format=%H%x00%s"],
            )
            .await;
            commit_count = commits.len();
            commit_subjects = commits.iter().map(|(_, s)| s.clone()).collect();
            raw_changes = collect_commit_range_diff(&canonical, base, head).await?;
            base_sha = Some(base.clone());
        }
    }

    Ok(build_digest(
        repo_path,
        repo_name,
        head_branch,
        head_sha,
        base_sha,
        scope_label,
        commit_count,
        commit_subjects,
        raw_changes,
        extra_ignores,
        budget,
    ))
}

/// Extracts staged diff digest, falling back to full WIP when nothing is staged.
pub async fn extract_commit_message_digest(
    repo: &Path,
    max_diff_bytes: usize,
) -> Result<ChangelogDigest> {
    let canonical = validate_repo_dir(repo).await?;
    let repo_name = canonical
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| canonical.to_string_lossy().into_owned());
    let repo_path = canonical.to_string_lossy().into_owned();
    let (head_branch, head_sha, _) = read_head_info(&canonical).await;
    let budget = if max_diff_bytes == 0 {
        DEFAULT_MAX_DIFF_BYTES
    } else {
        max_diff_bytes
    };

    let (staged_out, staged_ns) = tokio::join!(
        run_git_raw_readonly(Some(&canonical), &["diff", "--cached", "-U2", "-M"]),
        read_name_status_map(&canonical, &["diff", "--cached", "--name-status", "-z", "-M"]),
    );
    let staged_changes = parse_raw_diff_to_changes(&staged_out?.stdout_lossy(), &staged_ns);
    if !staged_changes.is_empty() {
        return Ok(build_digest(
            repo_path,
            repo_name,
            head_branch,
            head_sha,
            None,
            "Staged Changes".to_string(),
            0,
            Vec::new(),
            staged_changes,
            &[],
            budget,
        ));
    }

    extract_changelog_digest(repo, &ChangelogScope::Wip, &[], budget).await
}

#[allow(clippy::too_many_arguments)]
fn build_digest(
    repo_path: String,
    repo_name: String,
    branch: Option<String>,
    head_sha: Option<String>,
    base_sha: Option<String>,
    scope_label: String,
    commit_count: usize,
    commit_subjects: Vec<String>,
    raw_changes: Vec<RawFileChange>,
    extra_ignores: &[String],
    budget: usize,
) -> ChangelogDigest {
    let total_files = raw_changes.len();
    let mut included_files = 0usize;
    let mut omitted_files = 0usize;
    let mut total_additions = 0usize;
    let mut total_deletions = 0usize;
    let mut modules_set: BTreeSet<String> = BTreeSet::new();
    let mut remaining_budget = budget;
    let mut files = Vec::with_capacity(total_files);

    for ch in raw_changes {
        let module = infer_module_name(&ch.path);
        total_additions += ch.additions;
        total_deletions += ch.deletions;

        if is_noisy_changelog_file(&ch.path, extra_ignores) {
            omitted_files += 1;
            files.push(ChangelogFileDigest {
                path: ch.path,
                status: ch.status,
                module,
                additions: ch.additions,
                deletions: ch.deletions,
                symbols: ch.symbols,
                patch_excerpt: String::new(),
                omitted_reason: Some("ignored/noisy file".to_string()),
            });
            continue;
        }

        if ch.is_binary {
            omitted_files += 1;
            files.push(ChangelogFileDigest {
                path: ch.path,
                status: ch.status,
                module,
                additions: ch.additions,
                deletions: ch.deletions,
                symbols: ch.symbols,
                patch_excerpt: String::new(),
                omitted_reason: Some("binary file".to_string()),
            });
            continue;
        }

        if remaining_budget < 64 && !ch.patch_excerpt.is_empty() {
            omitted_files += 1;
            files.push(ChangelogFileDigest {
                path: ch.path,
                status: ch.status,
                module,
                additions: ch.additions,
                deletions: ch.deletions,
                symbols: ch.symbols,
                patch_excerpt: String::new(),
                omitted_reason: Some("diff budget exceeded".to_string()),
            });
            continue;
        }

        let per_file_cap = MAX_FILE_EXCERPT_BYTES.min(remaining_budget);
        let excerpt = truncate_utf8_safe(&ch.patch_excerpt, per_file_cap);
        remaining_budget = remaining_budget.saturating_sub(excerpt.len());
        included_files += 1;
        modules_set.insert(module.clone());

        files.push(ChangelogFileDigest {
            path: ch.path,
            status: ch.status,
            module,
            additions: ch.additions,
            deletions: ch.deletions,
            symbols: ch.symbols,
            patch_excerpt: excerpt,
            omitted_reason: None,
        });
    }

    ChangelogDigest {
        repo_path,
        repo_name,
        branch,
        head_sha,
        base_sha,
        scope_label,
        commit_count,
        commit_subjects,
        total_files,
        included_files,
        omitted_files,
        total_additions,
        total_deletions,
        modules: modules_set.into_iter().collect(),
        files,
    }
}

#[derive(Default)]
struct ModuleGroup<'a> {
    files: Vec<&'a ChangelogFileDigest>,
}

fn format_module_summary(files: &[&ChangelogFileDigest], lang_vi: bool) -> String {
    let mut syms: Vec<String> = Vec::new();
    let mut add_sum = 0usize;
    let mut del_sum = 0usize;
    for f in files {
        add_sum += f.additions;
        del_sum += f.deletions;
        for s in &f.symbols {
            if !syms.contains(s) && syms.len() < 3 {
                syms.push(s.clone());
            }
        }
    }

    let file_names: Vec<&str> = files
        .iter()
        .map(|f| f.path.rsplit('/').next().unwrap_or(f.path.as_str()))
        .take(3)
        .collect();
    let file_part = file_names.join(", ");
    let extra_files = files.len().saturating_sub(3);

    if lang_vi {
        let mut desc = if !syms.is_empty() {
            format!("Cập nhật xử lý tại `{}` ({file_part}", syms.join("`, `"))
        } else {
            format!("Cập nhật `{file_part}`")
        };
        if extra_files > 0 {
            desc.push_str(&format!(" và +{extra_files} tệp khác"));
        }
        if !syms.is_empty() {
            desc.push(')');
        }
        desc.push_str(&format!(" (+{add_sum}/-{del_sum} dòng)."));
        desc
    } else {
        let mut desc = if !syms.is_empty() {
            format!("Updated `{}` in `{file_part}`", syms.join("`, `"))
        } else {
            format!("Updated `{file_part}`")
        };
        if extra_files > 0 {
            desc.push_str(&format!(" and +{extra_files} more"));
        }
        desc.push_str(&format!(" (+{add_sum}/-{del_sum} lines)."));
        desc
    }
}

fn group_by_module<'a>(items: &[&'a ChangelogFileDigest]) -> Vec<(String, Vec<&'a ChangelogFileDigest>)> {
    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, ModuleGroup<'a>> = HashMap::new();
    for f in items {
        if !map.contains_key(&f.module) {
            order.push(f.module.clone());
            map.insert(f.module.clone(), ModuleGroup::default());
        }
        if let Some(g) = map.get_mut(&f.module) {
            g.files.push(f);
        }
    }
    order
        .into_iter()
        .filter_map(|m| map.remove(&m).map(|g| (m, g.files)))
        .collect()
}

fn title_case_clean_area(raw: &str, lang_vi: bool) -> String {
    let mut s = raw.trim().to_string();
    loop {
        let lower = s.to_ascii_lowercase();
        let stripped = ["gittd-", "gittd_", "app_", "app-", "flask_", "flask-", "reactjs_", "reactjs-"]
            .iter()
            .find_map(|prefix| {
                if lower.starts_with(prefix) {
                    Some(s[prefix.len()..].to_string())
                } else {
                    None
                }
            });
        match stripped {
            Some(next) if !next.is_empty() => s = next,
            _ => break,
        }
    }

    let cleaned = s.replace(['-', '_'], " ");
    let words: Vec<String> = cleaned
        .split_whitespace()
        .map(|w| {
            let mut chars = w.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .filter(|w| !w.is_empty())
        .collect();

    if words.is_empty()
        || words.eq_ignore_ascii_case_slice(&["general"])
        || words.eq_ignore_ascii_case_slice(&["src"])
        || words.eq_ignore_ascii_case_slice(&["app"])
        || words.eq_ignore_ascii_case_slice(&["root"])
    {
        if lang_vi {
            "Hệ thống".to_string()
        } else {
            "System".to_string()
        }
    } else {
        words.join(" ")
    }
}

trait SliceIgnoreCaseExt {
    fn eq_ignore_ascii_case_slice(&self, other: &[&str]) -> bool;
}

impl SliceIgnoreCaseExt for Vec<String> {
    fn eq_ignore_ascii_case_slice(&self, other: &[&str]) -> bool {
        self.len() == other.len()
            && self
                .iter()
                .zip(other.iter())
                .all(|(a, b)| a.eq_ignore_ascii_case(b))
    }
}

/// Maps technical module/file paths into natural end-user Vietnamese or English screen/feature names.
fn humanize_user_area(file: &ChangelogFileDigest, lang_vi: bool) -> String {
    let hay = format!(
        "{} {}",
        file.path.replace('\\', "/").to_ascii_lowercase(),
        file.module.to_ascii_lowercase()
    );

    const RULES: &[(&[&str], &str, &str)] = &[
        (
            &["hop-dong", "sales_contract", "contract", "thanh_toan", "thanhtoan"],
            "Hợp đồng bán hàng",
            "Sales Contracts",
        ),
        (
            &[
                "asset-compare",
                "asset_compare",
                "chuyen_muc_dich",
                "cong_trinh_xay_dung",
                "so-sanh",
            ],
            "So sánh tài sản",
            "Asset Comparison",
        ),
        (
            &[
                "phong_ke_toan",
                "bank_account",
                "bank_auto",
                "bidv",
                "vtb",
                "tai-khoan-ngan-hang",
            ],
            "Tài khoản ngân hàng",
            "Bank Accounts",
        ),
        (
            &["html_pdf", "chung_thu", "thang_du", "pdf"],
            "Chứng thư & Xuất PDF",
            "Certificates & PDF Export",
        ),
        (
            &["dashboard", "monthly_util", "appraisal"],
            "Bảng tổng quan",
            "Dashboard",
        ),
        (&["customer", "khach-hang"], "Khách hàng", "Customers"),
        (&["partner", "doi-tac"], "Đối tác", "Partners"),
        (&["invoice", "hoa-don"], "Hóa đơn", "Invoices"),
        (&["survey", "khao-sat"], "Khảo sát", "Surveys"),
        (&["report", "bao-cao"], "Báo cáo", "Reports"),
        (&["salary", "luong"], "Quản lý lương", "Payroll"),
        (&["hoa-hong", "commission"], "Hoa hồng", "Commissions"),
        (&["legal", "phap-ly"], "Pháp lý", "Legal"),
        (&["template", "bieu-mau"], "Biểu mẫu", "Templates"),
        (
            &["user", "rbac", "permission", "role"],
            "Người dùng & Phân quyền",
            "Users & Permissions",
        ),
        (&["notification", "thong-bao"], "Thông báo", "Notifications"),
        (&["changelog", "whatsnew"], "Có gì mới", "What's New"),
        (&["terminal"], "Terminal tích hợp", "Integrated Terminal"),
        (&["setting"], "Cài đặt", "Settings"),
    ];

    for (patterns, vi_label, en_label) in RULES {
        if patterns.iter().any(|pat| hay.contains(pat)) {
            return if lang_vi { *vi_label } else { *en_label }.to_string();
        }
    }

    title_case_clean_area(&file.module, lang_vi)
}

fn group_by_user_area<'a>(
    items: &[&'a ChangelogFileDigest],
    lang_vi: bool,
) -> Vec<(String, Vec<&'a ChangelogFileDigest>)> {
    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, ModuleGroup<'a>> = HashMap::new();
    for f in items {
        let area = humanize_user_area(f, lang_vi);
        if !map.contains_key(&area) {
            order.push(area.clone());
            map.insert(area.clone(), ModuleGroup::default());
        }
        if let Some(g) = map.get_mut(&area) {
            g.files.push(f);
        }
    }
    order
        .into_iter()
        .filter_map(|area| map.remove(&area).map(|g| (area, g.files)))
        .collect()
}

fn has_cue_tokens(tokens: &HashSet<&str>, path_lower: &str, patch_lower: &str, words: &[&str], compound_substrings: &[&str]) -> bool {
    words.iter().any(|w| tokens.contains(w))
        || compound_substrings
            .iter()
            .any(|sub| path_lower.contains(sub) || patch_lower.contains(sub))
}

fn format_user_facing_summary(files: &[&ChangelogFileDigest], lang_vi: bool) -> String {
    let mut combined_paths = String::new();
    let mut combined_patches = String::new();
    for f in files {
        combined_paths.push(' ');
        combined_paths.push_str(&f.path.replace('\\', "/").to_ascii_lowercase());
        combined_patches.push(' ');
        combined_patches.push_str(&f.patch_excerpt.to_ascii_lowercase());
    }

    let combined_all = format!("{combined_paths} {combined_patches}");
    let tokens: HashSet<&str> = combined_all
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();

    let is_ui = has_cue_tokens(
        &tokens,
        &combined_paths,
        &combined_patches,
        &["css", "style", "styles", "layout", "theme", "modal", "card", "banner", "responsive"],
        &[],
    );
    let is_form = has_cue_tokens(
        &tokens,
        &combined_paths,
        &combined_patches,
        &["form", "section", "input", "picker", "select", "upload", "formdata"],
        &["useform"],
    );
    let is_filter = has_cue_tokens(
        &tokens,
        &combined_paths,
        &combined_patches,
        &["filter", "filters", "search", "sort", "period", "progress"],
        &["tien_do", "trang_thai"],
    );
    let is_export = has_cue_tokens(
        &tokens,
        &combined_paths,
        &combined_patches,
        &["pdf", "excel", "xlsx", "rowspan", "printable"],
        &["chung_thu", "export_pdf", "export_excel", "export-excel", "export-pdf", "xuat_file", "xuat_excel", "window.print", "@media print"],
    ) || combined_paths.contains("export");
    let is_bank = has_cue_tokens(
        &tokens,
        &combined_paths,
        &combined_patches,
        &["bank", "bidv", "vtb", "sync", "cash", "invoice"],
        &["thanh_toan", "thanhtoan", "bank_account", "bank_auto"],
    );
    let is_stats = has_cue_tokens(
        &tokens,
        &combined_paths,
        &combined_patches,
        &["dashboard", "chart", "charts", "report", "reports", "summary", "monthly", "metric", "metrics", "stats", "statistic", "statistics"],
        &["thong_ke"],
    );
    let is_auth = has_cue_tokens(
        &tokens,
        &combined_paths,
        &combined_patches,
        &["auth", "login", "permission", "permissions", "role", "roles", "rbac", "token"],
        &[],
    );

    let mut matched: Vec<(&str, &str, &str, &str)> = Vec::new();
    // Each tuple: (vi_phrase, en_phrase, vi_single_sentence, en_single_sentence)
    if is_ui {
        matched.push((
            "**giao diện hiển thị**",
            "**visual layout**",
            "cải thiện **giao diện hiển thị** và trải nghiệm thao tác.",
            "improved **visual layout** and user interaction.",
        ));
    }
    if is_form {
        matched.push((
            "**biểu mẫu nhập liệu**",
            "**input forms**",
            "cập nhật **biểu mẫu nhập liệu** và hiển thị thông tin chi tiết.",
            "updated **input forms** and detailed information display.",
        ));
    }
    if is_filter {
        matched.push((
            "**bộ lọc và tìm kiếm**",
            "**filtering and search**",
            "bổ sung và tối ưu **bộ lọc, tìm kiếm dữ liệu**.",
            "added and optimized **data filtering and search**.",
        ));
    }
    if is_export {
        matched.push((
            "**định dạng bảng và xuất file**",
            "**table formatting and file export**",
            "cải thiện **định dạng bảng** và chất lượng xuất file.",
            "improved **table formatting** and file export quality.",
        ));
    }
    if is_bank {
        matched.push((
            "**xử lý thanh toán và đồng bộ ngân hàng**",
            "**payment processing and bank sync**",
            "cập nhật **xử lý thanh toán** và đồng bộ dữ liệu ngân hàng.",
            "updated **payment processing** and bank data sync.",
        ));
    }
    if is_stats {
        matched.push((
            "**số liệu thống kê và báo cáo**",
            "**statistics and overview reporting**",
            "cập nhật **số liệu thống kê** và hiển thị báo cáo tổng quan.",
            "updated **summary statistics** and overview reports.",
        ));
    }
    if is_auth {
        matched.push((
            "**đăng nhập và phân quyền**",
            "**sign-in and permissions**",
            "cải thiện **đăng nhập và phân quyền** sử dụng.",
            "improved **sign-in and access permissions**.",
        ));
    }

    if matched.len() >= 2 {
        if lang_vi {
            return format!("cập nhật {} và {} mượt mà hơn.", matched[0].0, matched[1].0);
        }
        return format!("updated {} and {} for smoother usage.", matched[0].1, matched[1].1);
    }

    if let Some((_, _, vi_single, en_single)) = matched.first() {
        return if lang_vi { *vi_single } else { *en_single }.to_string();
    }

    let all_added = files.iter().all(|f| f.status == "A" || f.status == "?");
    let all_removed = files.iter().all(|f| f.status == "D");
    if all_added {
        if lang_vi {
            "bổ sung **tính năng và giao diện mới** cho mục này.".to_string()
        } else {
            "added **new features and interface** for this area.".to_string()
        }
    } else if all_removed {
        if lang_vi {
            "tinh gọn giao diện và **bỏ các thành phần không còn sử dụng**.".to_string()
        } else {
            "streamlined the interface and **removed unused elements**.".to_string()
        }
    } else if lang_vi {
        "cập nhật **hiển thị và tối ưu tốc độ** xử lý.".to_string()
    } else {
        "updated **display and processing speed**.".to_string()
    }
}

/// Generates an offline heuristic changelog `(title, markdown)` across all presets and languages (`"vi"` / `"en"`).
pub fn summarize_digests_offline(
    digests: &[ChangelogDigest],
    preset: &str,
    language: &str,
    date_str: &str,
) -> (String, String) {
    let lang_vi = !language.eq_ignore_ascii_case("en");
    let active_files: Vec<&ChangelogFileDigest> = digests
        .iter()
        .flat_map(|d| d.files.iter())
        .filter(|f| f.omitted_reason.is_none())
        .collect();

    if active_files.is_empty() {
        let title = if lang_vi {
            "Không có thay đổi mã nguồn đáng kể".to_string()
        } else {
            "No notable code changes".to_string()
        };
        let md = format!("## {date_str} — {title}\n");
        return (title, md);
    }

    let mut added = Vec::new();
    let mut changed = Vec::new();
    let mut removed = Vec::new();
    let mut module_names = Vec::new();

    for f in &active_files {
        if !module_names.contains(&f.module) {
            module_names.push(f.module.clone());
        }
        match f.status.as_str() {
            "A" | "?" => added.push(*f),
            "D" => removed.push(*f),
            _ => changed.push(*f),
        }
    }

    let preview_mods: Vec<&str> = module_names.iter().take(3).map(String::as_str).collect();
    let title = if lang_vi {
        if module_names.len() > 3 {
            format!("Cập nhật {} và {} khu vực khác", preview_mods.join(", "), module_names.len() - 3)
        } else {
            format!("Cập nhật {}", preview_mods.join(", "))
        }
    } else if module_names.len() > 3 {
        format!("Updates to {} and {} more", preview_mods.join(", "), module_names.len() - 3)
    } else {
        format!("Updates to {}", preview_mods.join(", "))
    };

    let mut md = String::new();
    match preset {
        "keep_a_changelog" => {
            md.push_str(&format!("## [{date_str}] — {title}\n\n"));
            let sections = [
                (if lang_vi { "Mới" } else { "Added" }, &added),
                (if lang_vi { "Thay đổi" } else { "Changed" }, &changed),
                (if lang_vi { "Đã xóa" } else { "Removed" }, &removed),
            ];
            for (heading, items) in sections {
                if items.is_empty() {
                    continue;
                }
                md.push_str(&format!("### {heading}\n"));
                for (m, files) in group_by_module(items) {
                    let desc = format_module_summary(&files, lang_vi);
                    md.push_str(&format!("- **{m}:** {desc}\n"));
                }
                md.push('\n');
            }
        }
        "team_update" => {
            md.push_str(&format!("## {date_str} — {title}\n\n"));
            for d in digests {
                let d_files: Vec<&ChangelogFileDigest> = d
                    .files
                    .iter()
                    .filter(|f| f.omitted_reason.is_none())
                    .collect();
                if d_files.is_empty() {
                    continue;
                }
                if digests.len() > 1 {
                    md.push_str(&format!("### {}\n", d.repo_name));
                }
                for (m, files) in group_by_module(&d_files) {
                    let desc = format_module_summary(&files, lang_vi);
                    md.push_str(&format!("- **{m}:** {desc}\n"));
                }
                md.push('\n');
            }
        }
        "pr_description" => {
            if lang_vi {
                md.push_str(&format!("## Tóm tắt\n{title}\n\n## Thay đổi chính\n"));
            } else {
                md.push_str(&format!("## Summary\n{title}\n\n## Key Changes\n"));
            }
            for (m, files) in group_by_module(&active_files) {
                let desc = format_module_summary(&files, lang_vi);
                md.push_str(&format!("- **{m}:** {desc}\n"));
            }
            let total_add: usize = active_files.iter().map(|f| f.additions).sum();
            let total_del: usize = active_files.iter().map(|f| f.deletions).sum();
            if lang_vi {
                md.push_str(&format!(
                    "\n## Tác động & Kiểm thử\n- Phạm vi: {} tệp (+{total_add}/-{total_del} dòng) trên {} module.\n",
                    active_files.len(),
                    module_names.len()
                ));
            } else {
                md.push_str(&format!(
                    "\n## Testing / Impact\n- Scope: {} files (+{total_add}/-{total_del} lines) across {} modules.\n",
                    active_files.len(),
                    module_names.len()
                ));
            }
        }
        _ => {
            // `fairvalue` user-facing preset: exclude dev/infra files and use plain Vietnamese/English screen names.
            let product_files: Vec<&ChangelogFileDigest> = active_files
                .iter()
                .copied()
                .filter(|f| !is_dev_infra_file(&f.path))
                .collect();

            if product_files.is_empty() {
                let maint_title = if lang_vi {
                    "Cập nhật và bảo trì hệ thống".to_string()
                } else {
                    "System maintenance and improvements".to_string()
                };
                let maint_md = if lang_vi {
                    format!(
                        "## {date_str} — {maint_title}\n\n### Cải tiến\n- **Hệ thống:** cập nhật **hiệu năng và độ ổn định** vận hành.\n"
                    )
                } else {
                    format!(
                        "## {date_str} — {maint_title}\n\n### Improved\n- **System:** updated **performance and operational stability**.\n"
                    )
                };
                return (maint_title, maint_md);
            }

            let mut fv_added = Vec::new();
            let mut fv_changed = Vec::new();
            let mut fv_removed = Vec::new();
            let mut area_names = Vec::new();
            for f in &product_files {
                let area = humanize_user_area(f, lang_vi);
                if !area_names.contains(&area) {
                    area_names.push(area);
                }
                match f.status.as_str() {
                    "A" | "?" => fv_added.push(*f),
                    "D" => fv_removed.push(*f),
                    _ => fv_changed.push(*f),
                }
            }

            let preview_areas: Vec<&str> = area_names.iter().take(3).map(String::as_str).collect();
            let fv_title = if lang_vi {
                if area_names.len() > 3 {
                    format!(
                        "Cập nhật {} và {} khu vực khác",
                        preview_areas.join(", "),
                        area_names.len() - 3
                    )
                } else {
                    format!("Cập nhật {}", preview_areas.join(", "))
                }
            } else if area_names.len() > 3 {
                format!(
                    "Updates to {} and {} more",
                    preview_areas.join(", "),
                    area_names.len() - 3
                )
            } else {
                format!("Updates to {}", preview_areas.join(", "))
            };

            md.push_str(&format!("## {date_str} — {fv_title}\n\n"));
            let sections = [
                (if lang_vi { "Mới" } else { "Added" }, &fv_added),
                (if lang_vi { "Cải tiến" } else { "Improved" }, &fv_changed),
                (if lang_vi { "Thay đổi" } else { "Changed" }, &fv_removed),
            ];
            for (heading, items) in sections {
                if items.is_empty() {
                    continue;
                }
                md.push_str(&format!("### {heading}\n"));
                for (area, files) in group_by_user_area(items, lang_vi) {
                    let desc = format_user_facing_summary(&files, lang_vi);
                    md.push_str(&format!("- **{area}:** {desc}\n"));
                }
                md.push('\n');
            }
            return (fv_title, md.trim_end().to_string() + "\n");
        }
    }

    (title, md.trim_end().to_string() + "\n")
}

/// Suggests a concise conventional commit `(summary <= 72 chars, bullet description)` offline from diff digest.
pub fn suggest_commit_message_offline(digest: &ChangelogDigest) -> (String, String) {
    let active: Vec<&ChangelogFileDigest> = digest
        .files
        .iter()
        .filter(|f| f.omitted_reason.is_none())
        .collect();
    if active.is_empty() {
        return (
            "chore: update workspace".to_string(),
            String::new(),
        );
    }

    let all_added = active.iter().all(|f| f.status == "A" || f.status == "?");
    let has_docs = active
        .iter()
        .all(|f| f.path.to_ascii_lowercase().ends_with(".md"));
    let has_fix_hint = active.iter().any(|f| {
        let lower = f.patch_excerpt.to_ascii_lowercase();
        lower.contains("fix") || lower.contains("bug") || lower.contains("error")
    });

    let kind = if has_docs {
        "docs"
    } else if all_added {
        "feat"
    } else if has_fix_hint {
        "fix"
    } else {
        "feat"
    };

    let primary_mod = digest
        .modules
        .first()
        .map(String::as_str)
        .unwrap_or("core");
    let raw_summary = if active.len() == 1 {
        let fname = active[0]
            .path
            .rsplit('/')
            .next()
            .unwrap_or(active[0].path.as_str());
        format!("{kind}({primary_mod}): update {fname}")
    } else {
        format!(
            "{kind}({primary_mod}): update {} files",
            active.len()
        )
    };
    let summary = truncate_commit_summary(&raw_summary, 72);

    let mut desc = String::new();
    for f in active.iter().take(12) {
        desc.push_str(&format!(
            "- {} ({}, +{}/-{})\n",
            f.path, f.status, f.additions, f.deletions
        ));
    }
    if active.len() > 12 {
        desc.push_str(&format!("- ... and {} more files\n", active.len() - 12));
    }

    (summary, desc.trim_end().to_string())
}

fn truncate_commit_summary(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let truncated: String = s.chars().take(max_chars.saturating_sub(3)).collect();
    format!("{truncated}...")
}

fn extract_release_date(heading_line: &str) -> Option<(String, String, String)> {
    let text = heading_line.trim().trim_start_matches('#').trim();
    let bytes = text.as_bytes();
    for start in 0..bytes.len() {
        if start + 10 > bytes.len() {
            break;
        }
        let slice = &bytes[start..start + 10];
        let is_digits = slice[0..4].iter().all(u8::is_ascii_digit)
            && (slice[4] == b'.' || slice[4] == b'-')
            && slice[5..7].iter().all(u8::is_ascii_digit)
            && slice[7] == slice[4]
            && slice[8..10].iter().all(u8::is_ascii_digit);
        if is_digits {
            return Some((
                String::from_utf8_lossy(&slice[0..4]).into_owned(),
                String::from_utf8_lossy(&slice[5..7]).into_owned(),
                String::from_utf8_lossy(&slice[8..10]).into_owned(),
            ));
        }
    }
    None
}

#[derive(Debug, Clone)]
struct ParsedReleaseSection {
    heading: String,
    intro: Vec<String>,
    subsections: Vec<(String, Vec<String>)>,
}

fn parse_release_section(block: &str) -> ParsedReleaseSection {
    let mut lines = block.lines();
    let heading = lines.next().unwrap_or("").trim_end().to_string();
    let mut intro = Vec::new();
    let mut subsections: Vec<(String, Vec<String>)> = Vec::new();
    let mut current_sub: Option<(String, Vec<String>)> = None;

    for line in lines {
        let trimmed = line.trim_end();
        if let Some(sub) = trimmed.strip_prefix("### ") {
            if let Some(prev) = current_sub.take() {
                subsections.push(prev);
            }
            current_sub = Some((sub.trim().to_string(), Vec::new()));
        } else if let Some((_, ref mut items)) = current_sub {
            if !trimmed.is_empty() || !items.is_empty() {
                items.push(trimmed.to_string());
            }
        } else if !trimmed.is_empty() || !intro.is_empty() {
            intro.push(trimmed.to_string());
        }
    }

    if let Some(last) = current_sub {
        subsections.push(last);
    }

    // Trim trailing blank lines in intro & subsections
    while intro.last().is_some_and(String::is_empty) {
        intro.pop();
    }
    for (_, items) in &mut subsections {
        while items.last().is_some_and(String::is_empty) {
            items.pop();
        }
    }

    ParsedReleaseSection {
        heading,
        intro,
        subsections,
    }
}

fn render_release_section(sec: &ParsedReleaseSection) -> String {
    let mut out = String::new();
    out.push_str(&sec.heading);
    out.push('\n');
    if !sec.intro.is_empty() {
        out.push('\n');
        for l in &sec.intro {
            out.push_str(l);
            out.push('\n');
        }
    }
    for (sub_name, items) in &sec.subsections {
        if items.is_empty() {
            continue;
        }
        out.push_str(&format!("\n### {sub_name}\n"));
        for item in items {
            out.push_str(item);
            out.push('\n');
        }
    }
    out.trim_end().to_string()
}

fn find_release_headings(lines: &[&str]) -> Vec<usize> {
    let mut indices = Vec::new();
    let mut in_comment = false;
    for (idx, line) in lines.iter().enumerate() {
        let t = line.trim();
        if !in_comment && t.contains("<!--") && !t.contains("-->") {
            in_comment = true;
            continue;
        }
        if in_comment {
            if t.contains("-->") {
                in_comment = false;
            }
            continue;
        }
        if line.starts_with("## ") {
            indices.push(idx);
        }
    }
    indices
}

/// Merges `new_section` into existing `CHANGELOG.md` content while preserving preamble comments and optionally merging same-day subsections.
pub fn merge_into_changelog_markdown(
    existing: &str,
    new_section: &str,
    merge_same_day: bool,
    preset: &str,
) -> String {
    let norm_new = new_section.replace("\r\n", "\n");
    let new_trimmed = norm_new.trim();
    if new_trimmed.is_empty() {
        return existing.to_string();
    }

    let norm_existing = existing.replace("\r\n", "\n");
    if norm_existing.trim().is_empty() {
        let header = if preset == "fairvalue" {
            "# Có gì mới"
        } else {
            "# Changelog"
        };
        return format!("{header}\n\n{new_trimmed}\n");
    }

    let lines: Vec<&str> = norm_existing.split('\n').collect();
    let headings = find_release_headings(&lines);

    if headings.is_empty() {
        let preamble = norm_existing.trim_end();
        return format!("{preamble}\n\n{new_trimmed}\n");
    }

    let first_idx = headings[0];
    let preamble = lines[..first_idx].join("\n");
    let preamble_trimmed = preamble.trim_end();

    let top_end = headings.get(1).copied().unwrap_or(lines.len());
    let top_block = lines[first_idx..top_end].join("\n");
    let rest_block = if top_end < lines.len() {
        lines[top_end..].join("\n")
    } else {
        String::new()
    };

    let new_date = new_trimmed.lines().next().and_then(extract_release_date);
    let top_date = lines.get(first_idx).and_then(|l| extract_release_date(l));

    if merge_same_day && new_date.is_some() && new_date == top_date {
        let mut parsed_top = parse_release_section(&top_block);
        let parsed_new = parse_release_section(new_trimmed);

        for line in parsed_new.intro {
            if !line.trim().is_empty()
                && !parsed_top
                    .intro
                    .iter()
                    .any(|existing_l| existing_l.trim() == line.trim())
            {
                parsed_top.intro.push(line);
            }
        }

        for (sub_name, new_items) in parsed_new.subsections {
            if let Some((_, existing_items)) = parsed_top
                .subsections
                .iter_mut()
                .find(|(name, _)| name.trim().eq_ignore_ascii_case(sub_name.trim()))
            {
                for item in new_items {
                    if !item.trim().is_empty()
                        && !existing_items
                            .iter()
                            .any(|ex| ex.trim() == item.trim())
                    {
                        existing_items.push(item);
                    }
                }
            } else if !new_items.is_empty() {
                parsed_top.subsections.push((sub_name, new_items));
            }
        }

        let merged_top = render_release_section(&parsed_top);
        let mut result = String::new();
        if !preamble_trimmed.is_empty() {
            result.push_str(preamble_trimmed);
            result.push_str("\n\n");
        }
        result.push_str(&merged_top);
        if !rest_block.trim().is_empty() {
            result.push_str("\n\n");
            result.push_str(rest_block.trim());
        }
        result.push('\n');
        return result;
    }

    let after_preamble = lines[first_idx..].join("\n");
    let mut result = String::new();
    if !preamble_trimmed.is_empty() {
        result.push_str(preamble_trimmed);
        result.push_str("\n\n");
    }
    result.push_str(new_trimmed);
    result.push_str("\n\n");
    result.push_str(after_preamble.trim());
    result.push('\n');
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::run_git_raw;
    use crate::ops::{commit_changes, stage};
    use crate::repo::init_repo;
    use tempfile::TempDir;

    #[test]
    fn test_noise_filter_and_module_inference() {
        assert!(is_noisy_changelog_file("package-lock.json", &[]));
        assert!(is_noisy_changelog_file("web/package-lock.json", &[]));
        assert!(is_noisy_changelog_file("Cargo.lock", &[]));
        assert!(is_noisy_changelog_file("dist/assets/index.min.js", &[]));
        assert!(is_noisy_changelog_file("node_modules/react/index.js", &[]));
        assert!(is_noisy_changelog_file("assets/logo.png", &[]));
        assert!(is_noisy_changelog_file("src/generated/schema.sql", &["*.sql".to_string()]));
        assert!(is_noisy_changelog_file("reactjs_webapp/CHANGELOG.md", &[]));
        assert!(is_noisy_changelog_file("AGENTS.md", &[]));
        assert!(is_noisy_changelog_file("CLAUDE.md", &[]));
        assert!(is_noisy_changelog_file("UI_STANDARDS.md", &[]));
        assert!(!is_noisy_changelog_file("reactjs_webapp/src/pages/hop-dong-ban-hang-management/index.tsx", &[]));
        assert!(!is_noisy_changelog_file("flask_apiapp/phong_ke_toan/bidv_direct.py", &[]));
        assert!(!is_noisy_changelog_file("crates/gittd-core/src/changelog.rs", &[]));

        assert_eq!(
            infer_module_name("reactjs_webapp/src/pages/hop-dong-ban-hang-management/index.tsx"),
            "hop-dong-ban-hang-management"
        );
        assert_eq!(
            infer_module_name("flask_apiapp/phong_ke_toan/bidv_direct.py"),
            "phong_ke_toan"
        );
        assert_eq!(
            infer_module_name("crates/gittd-core/src/changelog.rs"),
            "gittd-core"
        );
    }

    #[tokio::test]
    async fn test_extract_digest_from_uninformative_update_commits_and_offline_fairvalue() {
        let tmp = TempDir::new().unwrap();
        let repo = tmp.path().join("fv-repo");
        init_repo(&repo, Some("main")).await.unwrap();
        run_git_raw(Some(&repo), &["config", "user.name", "Dev"], None, None)
            .await
            .unwrap();
        run_git_raw(Some(&repo), &["config", "user.email", "dev@fv.vn"], None, None)
            .await
            .unwrap();

        std::fs::create_dir_all(repo.join("reactjs_webapp/src/pages/hop-dong-ban-hang-management"))
            .unwrap();
        std::fs::create_dir_all(repo.join("flask_apiapp/phong_ke_toan")).unwrap();

        std::fs::write(
            repo.join("reactjs_webapp/src/pages/hop-dong-ban-hang-management/index.tsx"),
            "export function ContractPage() {\n  return <div>Hợp đồng bán hàng</div>;\n}\n",
        )
        .unwrap();
        std::fs::write(repo.join("package-lock.json"), "{ \"lockfileVersion\": 3 }\n").unwrap();
        stage(&repo, None, true, None).await.unwrap();
        commit_changes(&repo, "update", None, false, Some(false), None)
            .await
            .unwrap();

        std::fs::write(
            repo.join("flask_apiapp/phong_ke_toan/bidv_direct.py"),
            "def sync_bidv_statement():\n    return {'ok': True}\n",
        )
        .unwrap();
        std::fs::write(
            repo.join("reactjs_webapp/src/pages/hop-dong-ban-hang-management/index.tsx"),
            "export function ContractPage() {\n  return <div>Hợp đồng bán hàng · Xuất Excel</div>;\n}\n",
        )
        .unwrap();
        stage(&repo, None, true, None).await.unwrap();
        commit_changes(&repo, "update", None, false, Some(false), None)
            .await
            .unwrap();

        let digest = extract_changelog_digest(
            &repo,
            &ChangelogScope::LastNCommits {
                count: 2,
                include_wip: false,
            },
            &[],
            36_000,
        )
        .await
        .unwrap();

        assert_eq!(digest.commit_count, 2);
        assert_eq!(digest.commit_subjects, vec!["update", "update"]);
        assert_eq!(digest.omitted_files, 1); // package-lock.json filtered
        assert_eq!(digest.included_files, 2);
        assert!(digest
            .modules
            .contains(&"hop-dong-ban-hang-management".to_string()));
        assert!(digest.modules.contains(&"phong_ke_toan".to_string()));
        assert!(digest
            .files
            .iter()
            .any(|f| f.path == "package-lock.json" && f.omitted_reason.is_some()));

        let (title, md) =
            summarize_digests_offline(std::slice::from_ref(&digest), "fairvalue", "vi", "2026.12.10");
        assert!(!title.is_empty());
        assert!(md.starts_with("## 2026.12.10 — "));
        assert!(md.contains("Hợp đồng bán hàng"));
        assert!(md.contains("Tài khoản ngân hàng"));
        assert!(md.contains("### Mới"));
        assert!(md.contains("**Hợp đồng bán hàng:**"));
        assert!(md.contains("**Tài khoản ngân hàng:**"));
        assert!(!md.contains("package-lock.json"));
        assert!(!md.contains(".tsx"));
        assert!(!md.contains(".py"));
        assert!(!md.contains("dòng)"));

        // Also test commit message digest fallback & offline suggestion
        std::fs::write(
            repo.join("flask_apiapp/phong_ke_toan/bidv_direct.py"),
            "def sync_bidv_statement():\n    return {'ok': True, 'v': 2}\n",
        )
        .unwrap();
        let wip_digest = extract_commit_message_digest(&repo, 36_000).await.unwrap();
        let (summary, desc) = suggest_commit_message_offline(&wip_digest);
        assert!(summary.len() <= 72);
        assert!(desc.contains("bidv_direct.py"));
    }

    #[test]
    fn test_is_dev_infra_file_filters_meta_and_test_files() {
        assert!(is_dev_infra_file(".github/workflows/release.yml"));
        assert!(is_dev_infra_file("scripts/build-windows.ps1"));
        assert!(is_dev_infra_file("tests/server_tests.rs"));
        assert!(is_dev_infra_file("web/src/__tests__/App.test.tsx"));
        assert!(is_dev_infra_file("postman/FairValue.postman_collection.json"));
        assert!(is_dev_infra_file("README.md"));
        assert!(is_dev_infra_file("SECURITY.md"));
        assert!(is_dev_infra_file("LICENSE"));
        assert!(is_dev_infra_file("LICENSE.md"));
        assert!(is_dev_infra_file("crates/gittd-server/Cargo.toml"));
        assert!(is_dev_infra_file("web/package.json"));
        assert!(is_dev_infra_file("web/tsconfig.app.json"));
        assert!(is_dev_infra_file("web/vite.config.ts"));
        assert!(is_dev_infra_file("Dockerfile"));
        assert!(is_dev_infra_file("docker-compose.yml"));
        assert!(is_dev_infra_file("nginx.conf"));
        assert!(is_dev_infra_file(".gitignore"));
        assert!(is_dev_infra_file(".eslintrc.cjs"));
        assert!(is_dev_infra_file(".prettierrc.json"));
        assert!(is_dev_infra_file("src-tauri/tauri.conf.json"));
        assert!(is_dev_infra_file("src-tauri/Info.plist"));
        assert!(is_dev_infra_file("scripts/deploy.sh"));
        assert!(is_dev_infra_file("crates/gittd-core/src/changelog_test.rs"));
        assert!(is_dev_infra_file("web/src/App.spec.tsx"));

        assert!(!is_dev_infra_file("reactjs_webapp/src/pages/hop-dong-ban-hang-management/ContractTable.tsx"));
        assert!(!is_dev_infra_file("flask_apiapp/app_dataobj_contract.py"));
        assert!(!is_dev_infra_file("flask_apiapp/html_pdf/chung_thu.py"));
    }

    #[test]
    fn test_fairvalue_offline_summary_is_user_facing_zero_jargon() {
        let digest = ChangelogDigest {
            repo_path: "D:/repo/fairvalue".to_string(),
            repo_name: "fairvalue".to_string(),
            branch: Some("main".to_string()),
            head_sha: Some("abc1234".to_string()),
            base_sha: Some("def5678".to_string()),
            scope_label: "Hôm nay".to_string(),
            commit_count: 3,
            commit_subjects: vec!["update".to_string()],
            total_files: 8,
            included_files: 8,
            omitted_files: 0,
            total_additions: 400,
            total_deletions: 120,
            modules: vec![
                "hop-dong-ban-hang-management".to_string(),
                "app_dataobj_contract.py".to_string(),
                "asset-compare".to_string(),
                "phong_ke_toan".to_string(),
                "html_pdf".to_string(),
            ],
            files: vec![
                ChangelogFileDigest {
                    path: "reactjs_webapp/src/pages/hop-dong-ban-hang-management/ContractTable.tsx".to_string(),
                    status: "M".to_string(),
                    module: "hop-dong-ban-hang-management".to_string(),
                    additions: 45,
                    deletions: 10,
                    symbols: vec!["const ContractTable: React.FC".to_string()],
                    patch_excerpt: "+const progressFilter = useState();\n+return <div>Tiến độ xử lý</div>;".to_string(),
                    omitted_reason: None,
                },
                ChangelogFileDigest {
                    path: "flask_apiapp/app_dataobj_contract.py".to_string(),
                    status: "M".to_string(),
                    module: "app_dataobj_contract".to_string(),
                    additions: 80,
                    deletions: 20,
                    symbols: vec!["def query_contract_summary():".to_string()],
                    patch_excerpt: "+def query_contract_summary():\n+    return monthly_stats".to_string(),
                    omitted_reason: None,
                },
                ChangelogFileDigest {
                    path: "reactjs_webapp/src/pages/asset-compare/AssetCompareForm.tsx".to_string(),
                    status: "M".to_string(),
                    module: "asset-compare".to_string(),
                    additions: 306,
                    deletions: 94,
                    symbols: vec!["const AssetCompareForm: React.FC<Props>".to_string()],
                    patch_excerpt: "+interface Props { value: string }\n+def _hh_exprs():\n+<form><input /></form>".to_string(),
                    omitted_reason: None,
                },
                ChangelogFileDigest {
                    path: "flask_apiapp/phong_ke_toan/bidv_direct.py".to_string(),
                    status: "M".to_string(),
                    module: "phong_ke_toan".to_string(),
                    additions: 25,
                    deletions: 5,
                    symbols: vec!["def sync_bidv_statement():".to_string()],
                    patch_excerpt: "+def sync_bidv_statement():\n+    return bank_sync()".to_string(),
                    omitted_reason: None,
                },
                ChangelogFileDigest {
                    path: "flask_apiapp/html_pdf/chung_thu.py".to_string(),
                    status: "A".to_string(),
                    module: "html_pdf".to_string(),
                    additions: 60,
                    deletions: 0,
                    symbols: vec!["def render_pdf():".to_string()],
                    patch_excerpt: "+<td rowspan='2'>Chứng thư</td>".to_string(),
                    omitted_reason: None,
                },
                ChangelogFileDigest {
                    path: ".github/workflows/release.yml".to_string(),
                    status: "M".to_string(),
                    module: ".github".to_string(),
                    additions: 5,
                    deletions: 2,
                    symbols: vec![],
                    patch_excerpt: "+run: cargo test".to_string(),
                    omitted_reason: None,
                },
                ChangelogFileDigest {
                    path: "README.md".to_string(),
                    status: "M".to_string(),
                    module: "README".to_string(),
                    additions: 4,
                    deletions: 1,
                    symbols: vec![],
                    patch_excerpt: "+## Release v0.5.22".to_string(),
                    omitted_reason: None,
                },
                ChangelogFileDigest {
                    path: "crates/gittd-server/Cargo.toml".to_string(),
                    status: "M".to_string(),
                    module: "gittd-server".to_string(),
                    additions: 1,
                    deletions: 1,
                    symbols: vec![],
                    patch_excerpt: "+version = \"0.5.22\"".to_string(),
                    omitted_reason: None,
                },
            ],
        };

        let (title, md) = summarize_digests_offline(std::slice::from_ref(&digest), "fairvalue", "vi", "2026.12.10");
        assert!(title.contains("Hợp đồng bán hàng"));
        assert!(title.contains("So sánh tài sản"));
        assert!(!title.contains("app_dataobj"));
        assert!(!title.contains("html_pdf"));

        // Zero raw developer jargon or filenames
        for forbidden in [
            ".tsx", ".py", ".rs", ".yml", ".md", ".toml",
            "def ", "const ", "interface ", "React.FC",
            "dòng)", "lines)", "README", "release.yml", "Cargo.toml", "app_dataobj",
        ] {
            assert!(!md.contains(forbidden), "fairvalue output leaked jargon `{forbidden}`:\n{md}");
        }

        // Clean Vietnamese screen names & merged Hợp đồng bán hàng bullet
        assert!(md.contains("**Hợp đồng bán hàng:**"));
        assert_eq!(md.matches("**Hợp đồng bán hàng:**").count(), 1);
        assert!(md.contains("**So sánh tài sản:**"));
        assert!(md.contains("**Tài khoản ngân hàng:**"));
        assert!(md.contains("**Chứng thư & Xuất PDF:**"));

        // English fairvalue mode also stays clean
        let (title_en, md_en) = summarize_digests_offline(&[digest], "fairvalue", "en", "2026.12.10");
        assert!(title_en.contains("Sales Contracts"));
        assert!(md_en.contains("**Sales Contracts:**"));
        assert!(md_en.contains("**Certificates & PDF Export:**"));
        assert!(!md_en.contains(".tsx"));
        assert!(!md_en.contains("README"));
    }

    #[test]
    fn test_merge_into_changelog_preserves_fairvalue_comment_and_merges_same_day() {
        let existing = "\
# Có gì mới

<!--
  Ghi chú định dạng Fair Value:
  - Không xóa comment này
  ## Không parse nhầm dòng trong comment
-->

## 2026.12.10 — Cập nhật hợp đồng

### Mới
- **Hợp đồng:** Thêm bộ lọc trạng thái ký.

### Cải tiến
- **Kế toán:** Tối ưu tốc độ tải bảng kê.

## 2026.12.09 — Phát hành cũ

### Sửa lỗi
- **Đăng nhập:** Khắc phục lỗi hết hạn phiên.
";

        let same_day_new = "\
## 2026.12.10 — Cập nhật BIDV

### Mới
- **Hợp đồng:** Thêm bộ lọc trạng thái ký.
- **BIDV Direct:** Hỗ trợ đồng bộ sao kê tự động.

### Sửa lỗi
- **Xuất Excel:** Sửa lỗi định dạng ngày tháng.
";

        let merged = merge_into_changelog_markdown(existing, same_day_new, true, "fairvalue");
        assert!(merged.contains("<!--\n  Ghi chú định dạng Fair Value:\n  - Không xóa comment này"));
        assert_eq!(merged.matches("## 2026.12.10").count(), 1);
        assert_eq!(merged.matches("Thêm bộ lọc trạng thái ký.").count(), 1);
        assert!(merged.contains("- **BIDV Direct:** Hỗ trợ đồng bộ sao kê tự động."));
        assert!(merged.contains("### Sửa lỗi\n- **Xuất Excel:** Sửa lỗi định dạng ngày tháng."));
        assert!(merged.contains("## 2026.12.09 — Phát hành cũ"));

        // Different day inserts above existing top release
        let next_day = "## 2026.12.11 — Tính năng mới\n\n### Mới\n- **Dashboard:** Thêm biểu đồ.\n";
        let inserted = merge_into_changelog_markdown(&merged, next_day, true, "fairvalue");
        let idx_11 = inserted.find("## 2026.12.11").unwrap();
        let idx_10 = inserted.find("## 2026.12.10").unwrap();
        let idx_comment = inserted.find("<!--").unwrap();
        assert!(idx_comment < idx_11);
        assert!(idx_11 < idx_10);
    }
}
