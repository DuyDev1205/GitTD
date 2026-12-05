pub mod bitbucket;
pub mod detect;
pub mod github;
pub mod gitlab;
mod http;
pub mod models;

pub use bitbucket::BitbucketClient;
pub use detect::{
    detect_provider_from_host, parse_remote_url, parse_remote_url_with_policy,
    validate_api_base_url, validate_remote_url, DetectedProvider, ParsedRemote, RemoteScheme,
};
pub use github::GitHubClient;
pub use gitlab::{compute_pkce_s256_challenge, generate_pkce_pair, GitLabAuthMode, GitLabClient};
pub use models::{
    redact_error_text, CiCheck, CreatePullRequest, DeviceCodePollResult, DeviceCodeStart,
    IssueItem, MergeMethod, MergePullRequestResult, PkceStart, PkceTokenResult, ProviderAccount,
    ProviderError, ProviderKind, PullRequest, RemoteRepo, SecretToken, SshKeyRecord,
};
