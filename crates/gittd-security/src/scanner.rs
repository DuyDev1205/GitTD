use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Command;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::error::SecurityError;

/// Severity level of a detected secret finding.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Low,
    Medium,
    High,
    Critical,
}

/// Structured finding produced by the secret leak guard.
///
/// The `preview` field always redacts the middle of the matched secret
/// so full secret values are never stored or returned.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SecretFinding {
    pub rule_id: String,
    pub description: String,
    pub severity: Severity,
    pub file: Option<String>,
    pub line: usize,
    pub column: Option<usize>,
    pub entropy: Option<f64>,
    pub preview: String,
}

/// Aggregate result of scanning text or staged changes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScanReport {
    pub has_secrets: bool,
    pub scanned_lines: usize,
    pub findings: Vec<SecretFinding>,
}

struct SecretRule {
    id: &'static str,
    description: &'static str,
    severity: Severity,
    regex: Regex,
    /// Optional capture group containing the secret value (defaults to group 0).
    secret_group: usize,
}

fn compiled_rules() -> &'static Vec<SecretRule> {
    static RULES: OnceLock<Vec<SecretRule>> = OnceLock::new();
    RULES.get_or_init(|| {
        let defs: &[(&str, &str, Severity, &str, usize)] = &[
            (
                "github-pat-classic",
                "GitHub Classic Personal Access Token",
                Severity::Critical,
                r"\bghp_[A-Za-z0-9]{36}\b",
                0,
            ),
            (
                "github-pat-fine-grained",
                "GitHub Fine-Grained Personal Access Token",
                Severity::Critical,
                r"\bgithub_pat_[A-Za-z0-9_]{22,}\b",
                0,
            ),
            (
                "github-oauth-token",
                "GitHub OAuth Access Token",
                Severity::Critical,
                r"\bgho_[A-Za-z0-9]{36}\b",
                0,
            ),
            (
                "github-user-token",
                "GitHub User-to-Server Token",
                Severity::Critical,
                r"\bghu_[A-Za-z0-9]{36}\b",
                0,
            ),
            (
                "github-server-token",
                "GitHub Server-to-Server Token",
                Severity::Critical,
                r"\bghs_[A-Za-z0-9]{36}\b",
                0,
            ),
            (
                "github-refresh-token",
                "GitHub Refresh Token",
                Severity::Critical,
                r"\bghr_[A-Za-z0-9]{36}\b",
                0,
            ),
            (
                "gitlab-pat",
                "GitLab Personal Access Token",
                Severity::Critical,
                r"\bglpat-[A-Za-z0-9\-_]{20,}\b",
                0,
            ),
            (
                "gitlab-runner-token",
                "GitLab Runner Authentication Token",
                Severity::High,
                r"\bglrt-[A-Za-z0-9\-_]{20,}\b",
                0,
            ),
            (
                "gitlab-deploy-token",
                "GitLab Deploy Token",
                Severity::High,
                r"\bgldt-[A-Za-z0-9\-_]{20,}\b",
                0,
            ),
            (
                "aws-access-key-id",
                "AWS Access Key ID",
                Severity::Critical,
                r"\b(?:A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}\b",
                0,
            ),
            (
                "aws-secret-access-key",
                "AWS Secret Access Key",
                Severity::Critical,
                r#"(?i)(?:aws_secret_access_key|aws_secret_key|secret_access_key)\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})["']?"#,
                1,
            ),
            (
                "private-key-pem",
                "PEM Private Key Header",
                Severity::Critical,
                r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----",
                0,
            ),
            (
                "slack-token",
                "Slack API Token",
                Severity::Critical,
                r"\bxox[baprs]-[0-9A-Za-z\-]{10,}\b",
                0,
            ),
            (
                "slack-webhook",
                "Slack Incoming Webhook URL",
                Severity::High,
                r"https://hooks\.slack\.com/services/T[A-Z0-9]{8,}/B[A-Z0-9]{8,}/[A-Za-z0-9]{16,}",
                0,
            ),
            (
                "stripe-live-secret",
                "Stripe Live Secret Key",
                Severity::Critical,
                r"\bsk_live_[0-9a-zA-Z]{24,}\b",
                0,
            ),
            (
                "stripe-live-restricted",
                "Stripe Live Restricted Key",
                Severity::High,
                r"\brk_live_[0-9a-zA-Z]{24,}\b",
                0,
            ),
            (
                "anthropic-api-key",
                "Anthropic API Key",
                Severity::Critical,
                r"\bsk-ant-(?:api\d{2}-)?[A-Za-z0-9\-_]{32,}\b",
                0,
            ),
            (
                "openai-api-key",
                "OpenAI API Key",
                Severity::Critical,
                r"\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9\-_]{20,}\b",
                0,
            ),
            (
                "google-api-key",
                "Google / Gemini API Key",
                Severity::Critical,
                r"\bAIza[0-9A-Za-z\-_]{35}\b",
                0,
            ),
            (
                "sendgrid-api-key",
                "SendGrid API Key",
                Severity::Critical,
                r"\bSG\.[A-Za-z0-9\-_]{16,}\.[A-Za-z0-9\-_]{16,}\b",
                0,
            ),
            (
                "twilio-api-key",
                "Twilio API Key / Auth Token",
                Severity::High,
                r#"(?i)twilio[^\r\n]{0,40}\b(SK[0-9a-f]{32}|[0-9a-f]{32})\b"#,
                1,
            ),
            (
                "discord-bot-token",
                "Discord Bot Token",
                Severity::High,
                r"\b[MN][A-Za-z0-9]{23,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b",
                0,
            ),
            (
                "discord-webhook",
                "Discord Webhook URL",
                Severity::High,
                r"https://discord(?:app)?\.com/api/webhooks/\d{16,}/[A-Za-z0-9_-]{32,}",
                0,
            ),
            (
                "npm-access-token",
                "npm Access Token",
                Severity::Critical,
                r"\bnpm_[A-Za-z0-9]{36}\b",
                0,
            ),
            (
                "pypi-api-token",
                "PyPI API Token",
                Severity::Critical,
                r"\bpypi-(?:AgEIcHlwaS5vcmc)?[A-Za-z0-9\-_]{32,}\b",
                0,
            ),
            (
                "jwt-token",
                "JSON Web Token (JWT)",
                Severity::Medium,
                r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b",
                0,
            ),
            (
                "database-url-password",
                "Database Connection URL with Embedded Password",
                Severity::High,
                r#"\b(?:postgres|postgresql|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps)://[^:\s/@]+:([^@\s/]{3,})@[^\s/"']+"#,
                1,
            ),
            (
                "huggingface-token",
                "Hugging Face Access Token",
                Severity::High,
                r"\bhf_[A-Za-z0-9]{30,}\b",
                0,
            ),
        ];

        defs.iter()
            .map(|(id, desc, sev, pat, grp)| SecretRule {
                id,
                description: desc,
                severity: *sev,
                regex: Regex::new(pat).expect("built-in secret scanner regex must compile"),
                secret_group: *grp,
            })
            .collect()
    })
}

fn generic_assignment_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?i)\b(?:secret|token|password|passwd|api_?key|client_?secret|access_?token|auth_?token|private_?key|bearer)\b\s*[:=]\s*["']([^"'\r\n]{20,})["']"#,
        )
        .expect("generic entropy regex must compile")
    })
}

/// Compute Shannon entropy (bits per byte/character) of `input`.
pub fn shannon_entropy(input: &str) -> f64 {
    if input.is_empty() {
        return 0.0;
    }
    let mut counts: HashMap<u8, usize> = HashMap::new();
    let bytes = input.as_bytes();
    for &b in bytes {
        *counts.entry(b).or_insert(0) += 1;
    }
    let len = bytes.len() as f64;
    counts.values().fold(0.0, |acc, &count| {
        let p = count as f64 / len;
        acc - p * p.log2()
    })
}

/// Redact the middle of a secret so the full value is never exposed.
pub fn redact_secret(secret: &str) -> String {
    let chars: Vec<char> = secret.chars().collect();
    let len = chars.len();
    if len == 0 {
        return String::new();
    }
    if len <= 8 {
        return "*".repeat(len.max(4));
    }
    if len <= 14 {
        let head: String = chars[..2].iter().collect();
        let tail: String = chars[len - 2..].iter().collect();
        return format!("{head}...{tail}");
    }
    let head_len = 6.min(len / 4);
    let tail_len = 4.min(len / 5);
    let head: String = chars[..head_len].iter().collect();
    let tail: String = chars[len - tail_len..].iter().collect();
    format!("{head}...{tail}")
}

fn is_likely_placeholder(candidate: &str) -> bool {
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("${")
        || lower.starts_with("{{")
        || (lower.starts_with('<') && lower.ends_with('>'))
        || lower.contains("your_")
        || lower.contains("replace_me")
        || lower.contains("changeme")
        || lower.contains("change_me")
        || lower.contains("placeholder")
        || lower.contains("insert_")
        || lower.contains("<token>")
        || lower.contains("<secret>")
        || lower.contains("<password>")
    {
        return true;
    }

    // Check if the body after an optional prefix (e.g. "ghp_") is a single repeated char like xxxxx or 00000.
    let body = trimmed
        .split_once('_')
        .or_else(|| trimmed.split_once('-'))
        .map(|(_, rest)| rest)
        .unwrap_or(trimmed);
    let unique: HashSet<char> = body.chars().collect();
    body.len() >= 8 && unique.len() <= 2
}

/// Scan raw text and return structured findings plus line count.
pub fn scan_text(text: &str) -> ScanReport {
    let mut findings = Vec::new();
    let mut scanned_lines = 0usize;
    for (idx, line) in text.lines().enumerate() {
        scanned_lines = idx + 1;
        scan_line(None, idx + 1, line, &mut findings);
    }
    ScanReport {
        has_secrets: !findings.is_empty(),
        scanned_lines,
        findings,
    }
}

/// Scan the contents of a named file.
pub fn scan_file_content(path: &str, text: &str) -> Vec<SecretFinding> {
    let mut findings = Vec::new();
    for (idx, line) in text.lines().enumerate() {
        scan_line(Some(path), idx + 1, line, &mut findings);
    }
    findings
}

/// Scan a unified git diff (e.g. `git diff --cached --unified=0`) examining only added lines.
pub fn scan_unified_diff(diff_text: &str) -> ScanReport {
    let mut findings = Vec::new();
    let mut current_file: Option<String> = None;
    let mut new_line_num: usize = 0;
    let mut scanned_lines: usize = 0;

    for raw_line in diff_text.lines() {
        if let Some(rest) = raw_line.strip_prefix("+++ b/") {
            current_file = Some(rest.to_string());
            continue;
        }
        if raw_line == "+++ /dev/null" {
            current_file = None;
            continue;
        }
        if let Some(hunk_rest) = raw_line.strip_prefix("@@ ") {
            if let Some(plus_part) = hunk_rest.split(" +").nth(1) {
                let start_str = plus_part
                    .split([',', ' '])
                    .next()
                    .unwrap_or("1");
                new_line_num = start_str.parse::<usize>().unwrap_or(1);
            }
            continue;
        }
        if raw_line.starts_with('+') && !raw_line.starts_with("+++") {
            let added_content = &raw_line[1..];
            scanned_lines += 1;
            let line_no = new_line_num.max(1);
            scan_line(
                current_file.as_deref(),
                line_no,
                added_content,
                &mut findings,
            );
            new_line_num += 1;
        } else if !raw_line.starts_with('-')
            && !raw_line.starts_with("diff ")
            && !raw_line.starts_with("index ")
            && new_line_num > 0
        {
            new_line_num += 1;
        }
    }

    ScanReport {
        has_secrets: !findings.is_empty(),
        scanned_lines,
        findings,
    }
}

/// Run `git -C <repo> diff --cached --unified=0 --no-color` and scan staged additions for secrets.
pub fn scan_staged_git_diff(repo_path: &Path) -> Result<ScanReport, SecurityError> {
    if !repo_path.is_dir() {
        return Err(SecurityError::InvalidInput(format!(
            "repository path is not a directory: {}",
            repo_path.display()
        )));
    }
    let mut cmd = Command::new("git");
    crate::hide_console_window(&mut cmd);
    let output = cmd
        .arg("-C")
        .arg(repo_path)
        .args(["diff", "--cached", "--unified=0", "--no-color"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(SecurityError::ProcessFailed(format!(
            "git diff --cached failed: {}",
            stderr.trim()
        )));
    }

    let diff_text = String::from_utf8_lossy(&output.stdout);
    Ok(scan_unified_diff(&diff_text))
}

fn scan_line(
    file: Option<&str>,
    line_num: usize,
    line: &str,
    findings: &mut Vec<SecretFinding>,
) {
    if line.trim().is_empty() {
        return;
    }

    let mut matched_ranges: Vec<(usize, usize)> = Vec::new();
    let rules = compiled_rules();

    for rule in rules {
        for caps in rule.regex.captures_iter(line) {
            // Avoid double-reporting `sk-ant-...` as `openai-api-key`.
            if rule.id == "openai-api-key" {
                if let Some(m) = caps.get(0) {
                    if m.as_str().starts_with("sk-ant-") {
                        continue;
                    }
                }
            }

            let target = match caps.get(rule.secret_group) {
                Some(m) => m,
                None => continue,
            };
            let secret_str = target.as_str();
            if is_likely_placeholder(secret_str) {
                continue;
            }

            let full_match = caps.get(0).unwrap_or(target);
            matched_ranges.push((full_match.start(), full_match.end()));

            findings.push(SecretFinding {
                rule_id: rule.id.to_string(),
                description: rule.description.to_string(),
                severity: rule.severity,
                file: file.map(str::to_string),
                line: line_num,
                column: Some(target.start() + 1),
                entropy: Some(round2(shannon_entropy(secret_str))),
                preview: redact_secret(secret_str),
            });
        }
    }

    // Generic high-entropy secret fallback on credential assignments not already matched.
    for caps in generic_assignment_regex().captures_iter(line) {
        let val_match = match caps.get(1) {
            Some(m) => m,
            None => continue,
        };
        let val = val_match.as_str();
        if is_likely_placeholder(val) {
            continue;
        }
        // Skip URLs without embedded credentials or file paths.
        if val.starts_with("https://")
            || val.starts_with("http://")
            || val.starts_with('/')
            || val.contains(' ')
        {
            continue;
        }
        let overlaps = matched_ranges
            .iter()
            .any(|&(s, e)| val_match.start() < e && val_match.end() > s);
        if overlaps {
            continue;
        }

        let entropy = shannon_entropy(val);
        if entropy >= 3.8 {
            findings.push(SecretFinding {
                rule_id: "generic-high-entropy-secret".to_string(),
                description: "High-Entropy Credential Assignment".to_string(),
                severity: Severity::Medium,
                file: file.map(str::to_string),
                line: line_num,
                column: Some(val_match.start() + 1),
                entropy: Some(round2(entropy)),
                preview: redact_secret(val),
            });
        }
    }
}

fn pem_private_key_block_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
        )
        .expect("PEM private key block regex must compile")
    })
}

/// Scrub full PEM private key blocks and all matched secret spans from arbitrary text
/// (for example, git diffs before sending to an external LLM).
///
/// Returns `(redacted_text, redaction_count)` and is safe on arbitrary multi-byte UTF-8 text.
pub fn redact_secrets_in_text(input: &str) -> (String, usize) {
    if input.is_empty() {
        return (String::new(), 0);
    }

    let mut count = 0usize;

    // 1. Scrub complete PEM private key blocks first.
    let pem_re = pem_private_key_block_regex();
    let mut after_pem = String::with_capacity(input.len());
    let mut last = 0usize;
    for m in pem_re.find_iter(input) {
        if input.is_char_boundary(last) && input.is_char_boundary(m.start()) {
            after_pem.push_str(&input[last..m.start()]);
            after_pem.push_str("[REDACTED_PRIVATE_KEY]");
            last = m.end();
            count += 1;
        }
    }
    if last == 0 {
        after_pem.push_str(input);
    } else if input.is_char_boundary(last) {
        after_pem.push_str(&input[last..]);
    }

    // 2. Collect all non-placeholder secret_group spans across compiled_rules().
    let mut spans: Vec<(usize, usize)> = Vec::new();
    for rule in compiled_rules() {
        for caps in rule.regex.captures_iter(&after_pem) {
            if rule.id == "openai-api-key" {
                if let Some(m) = caps.get(0) {
                    if m.as_str().starts_with("sk-ant-") {
                        continue;
                    }
                }
            }
            let Some(target) = caps.get(rule.secret_group) else {
                continue;
            };
            let s = target.start();
            let e = target.end();
            if s >= e
                || !after_pem.is_char_boundary(s)
                || !after_pem.is_char_boundary(e)
                || is_likely_placeholder(target.as_str())
            {
                continue;
            }
            spans.push((s, e));
        }
    }

    if spans.is_empty() {
        return (after_pem, count);
    }

    spans.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut merged: Vec<(usize, usize)> = Vec::with_capacity(spans.len());
    for (s, e) in spans {
        if let Some((_, last_e)) = merged.last_mut() {
            if s < *last_e {
                if e > *last_e {
                    *last_e = e;
                }
                continue;
            }
        }
        merged.push((s, e));
    }

    let mut out = String::with_capacity(after_pem.len());
    let mut cursor = 0usize;
    for (s, e) in merged {
        if after_pem.is_char_boundary(cursor)
            && after_pem.is_char_boundary(s)
            && after_pem.is_char_boundary(e)
        {
            out.push_str(&after_pem[cursor..s]);
            out.push_str("[REDACTED_SECRET]");
            cursor = e;
            count += 1;
        }
    }
    if after_pem.is_char_boundary(cursor) {
        out.push_str(&after_pem[cursor..]);
    }

    (out, count)
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_real_secret_patterns_and_redacts_previews() {
        let gh_classic = concat!("ghp_", "TestSecret1234567890", "abcdefghijklmnop");
        let gh_fg = concat!("github_pat_", "11ABCDEFG0123456789_", "xyzABCDEFGHIJKLMNOP");
        let gl_pat = concat!("glpat-", "AbCdEfGhIjKl", "MnOpQrSt1234");
        let aws_id = concat!("AKIA", "IOSFODNN7EXAMPLE");
        let aws_secret = concat!("wJalrXUtnFEMI/", "K7MDENG/bPxRfiCY", "EXAMPLEKEY");
        let slack = concat!("xoxb-", "123456789012-", "1234567890123-", "AbCdEfGhIjKlMnOpQrStUvWx");
        let stripe = concat!("sk_live_", "51N9xYzAbCdEfGhIjKl", "MnOpQrStUvWxYz");
        let stripe_rk = concat!("rk_live_", "51N9xYzAbCdEfGhIjKl", "MnOpQrStUvWxYz");
        let openai = concat!("sk-proj-", "AbCdEfGhIjKlMnOpQr", "StUvWxYz1234567890");
        let anthropic = concat!("sk-ant-api03-", "AbCdEfGhIjKlMnOpQr", "StUvWxYz0123456789abcdef");
        let google = concat!("AIza", "SyDaGmWKa4JsXZ-HjGw7", "ISLn_3namBGt245");
        let sendgrid = concat!("SG.", "abcdefghijklmnop.", "qrstuvwxyz0123456789");
        let discord = concat!(
            "https://discord.com/api/webhooks/",
            "123456789012345678/",
            "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"
        );
        let npm = concat!("npm_", "1234567890abcdef", "ghijklmnopqrstuvwxyz");
        let pypi = concat!("pypi-", "AgEIcHlwaS5vcmc", "CJGYzZjI5ZTI0LTAxMjMtNDU2Ny04OTBh");
        let jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
        let db_url = "postgres://dbuser:SuperSecretPass99@db.example.com:5432/app";
        let pem = "-----BEGIN RSA PRIVATE KEY-----";
        let high_ent = "api_key = \"q8Z!mP9xK2#vL7nR4wT6yB3cF5hJ1dN0\"";

        let sample = format!(
            "GITHUB={gh_classic}\nFG={gh_fg}\nGL={gl_pat}\nAWS_ID={aws_id}\n\
             aws_secret_access_key={aws_secret}\nSLACK={slack}\nSTRIPE={stripe}\n\
             STRIPE_RK={stripe_rk}\nOPENAI={openai}\nANTHROPIC={anthropic}\n\
             GAPI={google}\nSG={sendgrid}\nDISCORD={discord}\nNPM={npm}\nPYPI={pypi}\n\
             JWT={jwt}\nDB={db_url}\n{pem}\n{high_ent}\n"
        );

        let report = scan_text(&sample);
        assert!(report.has_secrets);
        let ids: Vec<&str> = report.findings.iter().map(|f| f.rule_id.as_str()).collect();
        for expected in [
            "github-pat-classic",
            "github-pat-fine-grained",
            "gitlab-pat",
            "aws-access-key-id",
            "aws-secret-access-key",
            "slack-token",
            "stripe-live-secret",
            "stripe-live-restricted",
            "openai-api-key",
            "anthropic-api-key",
            "google-api-key",
            "sendgrid-api-key",
            "discord-webhook",
            "npm-access-token",
            "pypi-api-token",
            "jwt-token",
            "database-url-password",
            "private-key-pem",
            "generic-high-entropy-secret",
        ] {
            assert!(ids.contains(&expected), "missing rule {expected} in {ids:?}");
        }

        // CRITICAL: ensure NO finding preview exposes the full secret.
        for finding in &report.findings {
            for full in [
                gh_classic,
                gh_fg,
                gl_pat,
                aws_id,
                aws_secret,
                slack,
                stripe,
                stripe_rk,
                openai,
                anthropic,
                google,
                sendgrid,
                discord,
                npm,
                pypi,
                jwt,
                "SuperSecretPass99",
                pem,
                "q8Z!mP9xK2#vL7nR4wT6yB3cF5hJ1dN0",
            ] {
                assert!(
                    !finding.preview.contains(full),
                    "preview leaked full secret for {}: {}",
                    finding.rule_id,
                    finding.preview
                );
            }
            assert!(
                finding.preview.contains("..."),
                "expected redacted middle in {}",
                finding.preview
            );
        }
    }

    #[test]
    fn ignores_safe_placeholders_and_empty_strings() {
        let safe_text = r#"
            GITHUB_TOKEN=""
            API_KEY=''
            PASSWORD="${DB_PASSWORD}"
            SECRET="{{VAULT_SECRET}}"
            TOKEN="<YOUR_GITHUB_TOKEN>"
            DUMMY_KEY="ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
            DATABASE_URL="postgres://localhost:5432/gittd"
            NORMAL_URL="https://github.com/DuyDev1205/GitTD"
            AUTH_HEADER="Bearer REPLACE_ME_WITH_YOUR_TOKEN_VALUE"
        "#;
        let report = scan_text(safe_text);
        assert!(
            !report.has_secrets,
            "unexpected findings on safe input: {:?}",
            report.findings
        );
    }

    #[test]
    fn scans_unified_diff_only_on_added_lines() {
        let old_tok = concat!("ghp_", "OldRemovedSecret1234567890abcdefghij");
        let new_tok = concat!("ghp_", "TestSecret1234567890abcdefghijklmnop");
        let diff = format!(
            "diff --git a/config.env b/config.env\n\
             index 1111111..2222222 100644\n\
             --- a/config.env\n\
             +++ b/config.env\n\
             @@ -1,2 +1,2 @@\n\
             -OLD_TOKEN={old_tok}\n\
             +NEW_TOKEN={new_tok}\n"
        );
        let report = scan_unified_diff(&diff);
        assert!(report.has_secrets);
        assert_eq!(report.findings.len(), 1);
        assert_eq!(report.findings[0].file.as_deref(), Some("config.env"));
        assert_eq!(report.findings[0].line, 1);
        assert!(!report.findings[0].preview.contains(new_tok));
    }

    #[test]
    fn redact_secrets_in_text_scrubs_secrets_and_preserves_vietnamese_and_code() {
        let gh = concat!("ghp_", "TestSecret1234567890", "abcdefghijklmnop");
        let gl = concat!("glpat-", "AbCdEfGhIjKl", "MnOpQrSt1234");
        let gemini = concat!("AIza", "SyDaGmWKa4JsXZ-HjGw7", "ISLn_3namBGt245");
        let db_pass = "SuperSecret";
        let db_url = format!("postgres://admin:{db_pass}@host/db");
        let pem_body = "MIIEowIBAAKCAQEA0123456789abcdef";
        let pem = format!(
            "-----BEGIN RSA PRIVATE KEY-----\n{pem_body}\n-----END RSA PRIVATE KEY-----"
        );
        let vn_line = "Cập nhật màn hình Hợp đồng bán hàng — kiểm tra đối soát & thuế GTGT 10%";
        let code_line = "pub fn compute_tax(amount: i64) -> i64 { amount / 10 }";

        let input = format!(
            "{vn_line}\n\
             GITHUB_TOKEN={gh}\n\
             GITLAB_TOKEN={gl}\n\
             GEMINI_KEY={gemini}\n\
             DATABASE_URL={db_url}\n\
             {pem}\n\
             {code_line}\n"
        );

        let (redacted, count) = redact_secrets_in_text(&input);
        assert_eq!(count, 5);
        assert!(redacted.contains(vn_line));
        assert!(redacted.contains(code_line));
        assert!(redacted.contains("[REDACTED_PRIVATE_KEY]"));
        assert!(redacted.contains("postgres://admin:[REDACTED_SECRET]@host/db"));

        for secret in [gh, gl, gemini, db_pass, pem_body] {
            assert!(
                !redacted.contains(secret),
                "redacted text leaked secret: {secret}"
            );
        }

        let clean_input = format!("{vn_line}\n{code_line}\n");
        let (unchanged, zero) = redact_secrets_in_text(&clean_input);
        assert_eq!(zero, 0);
        assert_eq!(unchanged, clean_input);
    }
}
