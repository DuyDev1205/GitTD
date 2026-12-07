use chrono::{DateTime, Utc};
use gittd_core::{
    BlameResponse, BranchInfo, CommitDetail, CommitFileChange, CommitNode, ConflictFile,
    FileHistoryResponse, GraphEdge, GraphRef, GraphResponse, RefType, ReflogEntry, RefsResponse,
    RemoteBranchInfo, RemoteInfo, RepoSnapshotResponse, RepoState, StashInfo, StatusResponse,
    SubmoduleInfo, TagInfo, WorktreeInfo,
};
use gittd_providers::{DetectedProvider, DeviceCodePollResult, ProviderAccount, ProviderKind};
use serde::Serialize;

use crate::state::StoredAccount;

#[derive(Debug, Clone, Serialize)]
pub struct RefBadgeDto {
    pub name: String,
    pub kind: &'static str,
    pub is_head: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote: Option<String>,
}

impl From<GraphRef> for RefBadgeDto {
    fn from(r: GraphRef) -> Self {
        let kind = match r.ref_type {
            RefType::Head => "head",
            RefType::Local => "local",
            RefType::Remote => "remote",
            RefType::Tag => "tag",
            RefType::Stash => "stash",
        };
        let remote = if r.ref_type == RefType::Remote {
            r.name.split('/').next().map(ToString::to_string)
        } else {
            None
        };
        Self {
            name: r.name,
            kind,
            is_head: r.is_head,
            remote,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitNodeDto {
    pub sha: String,
    pub short_sha: String,
    pub parents: Vec<String>,
    pub summary: String,
    pub body: String,
    pub author_name: String,
    pub author_email: String,
    pub author_date: String,
    pub committer_date: String,
    pub gpg_status: &'static str,
    pub gpg_signer: Option<String>,
    pub refs: Vec<RefBadgeDto>,
    pub lane: usize,
    pub color_index: usize,
    pub edges: Vec<GraphEdge>,
}

impl From<CommitNode> for CommitNodeDto {
    fn from(n: CommitNode) -> Self {
        let gpg_status = match n.gpg_status {
            gittd_core::GpgStatus::Good => "good",
            gittd_core::GpgStatus::Bad | gittd_core::GpgStatus::Revoked => "bad",
            gittd_core::GpgStatus::Expired | gittd_core::GpgStatus::ExpiredKey => "expired",
            gittd_core::GpgStatus::Untrusted | gittd_core::GpgStatus::Error => "unknown",
            gittd_core::GpgStatus::NoKey | gittd_core::GpgStatus::None => "none",
        };
        Self {
            sha: n.sha,
            short_sha: n.short_sha,
            parents: n.parents,
            summary: n.summary,
            body: n.body,
            author_name: n.author_name,
            author_email: n.author_email,
            author_date: n.author_date,
            committer_date: n.committer_date,
            gpg_status,
            gpg_signer: n.gpg_signer,
            refs: n.refs.into_iter().map(RefBadgeDto::from).collect(),
            lane: n.lane,
            color_index: n.color_index,
            edges: n.edges,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct GraphResponseDto {
    pub nodes: Vec<CommitNodeDto>,
    pub max_lanes: usize,
    pub has_more: bool,
    pub head_branch: Option<String>,
    pub head_sha: Option<String>,
    pub is_detached: bool,
    pub repo_state: RepoState,
}

impl From<GraphResponse> for GraphResponseDto {
    fn from(g: GraphResponse) -> Self {
        Self {
            nodes: g.nodes.into_iter().map(CommitNodeDto::from).collect(),
            max_lanes: g.max_lanes,
            has_more: g.has_more,
            head_branch: g.head_branch,
            head_sha: g.head_sha,
            is_detached: g.is_detached,
            repo_state: g.repo_state,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitDetailDto {
    pub commit: CommitNodeDto,
    pub files: Vec<CommitFileChange>,
    pub raw_gpg_output: Option<String>,
}

impl From<CommitDetail> for CommitDetailDto {
    fn from(d: CommitDetail) -> Self {
        Self {
            commit: CommitNodeDto::from(d.commit),
            files: d.files,
            raw_gpg_output: d.raw_gpg_output,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct FileHistoryResponseDto {
    pub path: String,
    pub commits: Vec<CommitNodeDto>,
}

impl From<FileHistoryResponse> for FileHistoryResponseDto {
    fn from(f: FileHistoryResponse) -> Self {
        Self {
            path: f.path,
            commits: f.commits.into_iter().map(CommitNodeDto::from).collect(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct RemoteBranchDto {
    pub name: String,
    pub remote: String,
    pub short_name: String,
    pub sha: String,
    pub is_head: bool,
}

impl From<RemoteBranchInfo> for RemoteBranchDto {
    fn from(r: RemoteBranchInfo) -> Self {
        Self {
            name: r.name,
            remote: r.remote,
            short_name: r.short_name,
            sha: r.sha,
            is_head: false,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct RemoteInfoDto {
    pub name: String,
    pub fetch_url: String,
    pub push_url: String,
    pub provider: &'static str,
}

impl From<RemoteInfo> for RemoteInfoDto {
    fn from(r: RemoteInfo) -> Self {
        let provider = match gittd_providers::parse_remote_url_with_policy(&r.fetch_url, true) {
            Ok(parsed) => match parsed.provider {
                DetectedProvider::GitHub => "github",
                DetectedProvider::GitLab => "gitlab",
                DetectedProvider::Bitbucket => "bitbucket",
                DetectedProvider::Generic => "generic",
            },
            Err(_) => "generic",
        };
        Self {
            name: r.name,
            fetch_url: r.fetch_url,
            push_url: r.push_url,
            provider,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct StashRefDto {
    pub index: usize,
    pub ref_name: String,
    pub sha: String,
    pub message: String,
    pub branch: Option<String>,
    pub date: String,
}

impl From<StashInfo> for StashRefDto {
    fn from(s: StashInfo) -> Self {
        Self {
            ref_name: format!("stash@{{{}}}", s.index),
            index: s.index,
            sha: s.sha,
            message: s.message,
            branch: s.branch,
            date: s.date,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct WorktreeRefDto {
    pub path: String,
    pub sha: String,
    pub branch: Option<String>,
    pub is_bare: bool,
    pub is_main: bool,
}

impl From<WorktreeInfo> for WorktreeRefDto {
    fn from(w: WorktreeInfo) -> Self {
        Self {
            path: w.path,
            sha: w.head_sha.unwrap_or_default(),
            branch: w.branch,
            is_bare: w.is_bare,
            is_main: w.is_main,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct RefsResponseDto {
    pub local_branches: Vec<BranchInfo>,
    pub remote_branches: Vec<RemoteBranchDto>,
    pub remotes: Vec<RemoteInfoDto>,
    pub tags: Vec<TagInfo>,
    pub stashes: Vec<StashRefDto>,
    pub worktrees: Vec<WorktreeRefDto>,
    pub submodules: Vec<SubmoduleInfo>,
}

impl From<RefsResponse> for RefsResponseDto {
    fn from(r: RefsResponse) -> Self {
        Self {
            local_branches: r.local_branches,
            remote_branches: r.remote_branches.into_iter().map(RemoteBranchDto::from).collect(),
            remotes: r.remotes.into_iter().map(RemoteInfoDto::from).collect(),
            tags: r.tags,
            stashes: r.stashes.into_iter().map(StashRefDto::from).collect(),
            worktrees: r.worktrees.into_iter().map(WorktreeRefDto::from).collect(),
            submodules: r.submodules,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct BlameLineDto {
    pub line_no: usize,
    pub sha: String,
    pub short_sha: String,
    pub author: String,
    pub date: String,
    pub summary: String,
    pub content: String,
}

#[derive(Debug, Serialize)]
pub struct BlameResponseDto {
    pub path: String,
    pub rev: String,
    pub lines: Vec<BlameLineDto>,
}

impl From<BlameResponse> for BlameResponseDto {
    fn from(b: BlameResponse) -> Self {
        let lines = b
            .lines
            .into_iter()
            .map(|l| {
                let short_sha = l.sha.chars().take(7).collect();
                let date = DateTime::<Utc>::from_timestamp(l.author_time, 0)
                    .map(|dt| dt.to_rfc3339())
                    .unwrap_or_else(|| l.author_time.to_string());
                BlameLineDto {
                    line_no: l.line_number,
                    sha: l.sha,
                    short_sha,
                    author: l.author,
                    date,
                    summary: l.summary,
                    content: l.content,
                }
            })
            .collect();
        Self {
            path: b.path,
            rev: b.rev,
            lines,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ReflogEntryDto {
    pub index: usize,
    pub sha: String,
    pub short_sha: String,
    pub selector: String,
    pub action: String,
    pub message: String,
    pub date: String,
}

#[derive(Debug, Serialize)]
pub struct ReflogResponseDto {
    pub entries: Vec<ReflogEntryDto>,
}

impl From<Vec<ReflogEntry>> for ReflogResponseDto {
    fn from(entries: Vec<ReflogEntry>) -> Self {
        Self {
            entries: entries
                .into_iter()
                .enumerate()
                .map(|(index, e)| ReflogEntryDto {
                    index,
                    sha: e.sha,
                    short_sha: e.short_sha,
                    selector: e.selector,
                    action: e.action.clone(),
                    message: e.action,
                    date: e.date,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ConflictBlockDto {
    pub id: String,
    pub start_line: usize,
    pub end_line: usize,
    pub ours_label: String,
    pub theirs_label: String,
    pub ours: String,
    pub theirs: String,
    pub base: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ConflictFileResponseDto {
    pub path: String,
    pub full_content: String,
    pub blocks: Vec<ConflictBlockDto>,
}

impl From<ConflictFile> for ConflictFileResponseDto {
    fn from(cf: ConflictFile) -> Self {
        Self {
            path: cf.path,
            full_content: cf.full_content,
            blocks: cf
                .conflicts
                .into_iter()
                .map(|b| ConflictBlockDto {
                    id: b.id.to_string(),
                    start_line: b.start_line,
                    end_line: b.end_line,
                    ours_label: b.ours_label,
                    theirs_label: b.theirs_label,
                    ours: b.ours,
                    theirs: b.theirs,
                    base: b.base,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderAccountDto {
    pub id: String,
    pub kind: ProviderKind,
    pub label: String,
    pub username: String,
    pub email: Option<String>,
    pub avatar_url: Option<String>,
    pub host: String,
    pub base_url: String,
    pub auth_method: String,
    pub scopes: Vec<String>,
    pub created_at: String,
}

impl From<&StoredAccount> for ProviderAccountDto {
    fn from(a: &StoredAccount) -> Self {
        let m: &ProviderAccount = &a.metadata;
        Self {
            id: m.id.clone(),
            kind: m.provider,
            label: a.label.clone(),
            username: m.username.clone(),
            email: m.email.clone(),
            avatar_url: m.avatar_url.clone(),
            host: a.host.clone(),
            base_url: m.base_url.clone(),
            auth_method: m.auth_method.clone(),
            scopes: m.scopes.clone(),
            created_at: a.created_at.clone(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct RepoSnapshotDto {
    pub graph: GraphResponseDto,
    pub refs: RefsResponseDto,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<StatusResponse>,
}

impl From<RepoSnapshotResponse> for RepoSnapshotDto {
    fn from(s: RepoSnapshotResponse) -> Self {
        Self {
            graph: GraphResponseDto::from(s.graph),
            refs: RefsResponseDto::from(s.refs),
            status: s.status,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct DeviceCodePollDto {
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<ProviderAccountDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl DeviceCodePollDto {
    pub fn from_non_auth(res: &DeviceCodePollResult) -> Self {
        match res {
            DeviceCodePollResult::Pending => Self {
                status: "pending",
                account: None,
                error: None,
            },
            DeviceCodePollResult::SlowDown { .. } => Self {
                status: "slow_down",
                account: None,
                error: None,
            },
            DeviceCodePollResult::Expired => Self {
                status: "expired",
                account: None,
                error: Some("Device authorization code expired".to_string()),
            },
            DeviceCodePollResult::AccessDenied => Self {
                status: "error",
                account: None,
                error: Some("Access denied by user".to_string()),
            },
            DeviceCodePollResult::Authorized { .. } => Self {
                status: "authorized",
                account: None,
                error: None,
            },
        }
    }
}
