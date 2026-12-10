export type ThemeName = 'studio-dark' | 'zed-obsidian' | 'studio-light';

export type AppMode = 'desktop' | 'web' | 'desktop-required';

export interface HealthResponse {
  status: string;
  version: string;
  mode: string;
  git_version: string;
  os: string;
  arch: string;
}

export interface AuthBootstrapResponse {
  token: string;
  mode: string;
  version: string;
}

export interface RepoSummary {
  path: string;
  name: string;
  branch?: string;
  last_opened?: string;
  is_demo?: boolean;
  alias?: string | null;
  color?: string | null;
}

export interface ReposResponse {
  recent: RepoSummary[];
  active_path: string | null;
}

export interface BrowseEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_git_repo: boolean;
}

export interface QuickPath {
  name: string;
  path: string;
}

export interface BrowseResponse {
  current: string;
  parent: string | null;
  is_current_git_repo: boolean;
  drives: string[];
  quick_paths: QuickPath[];
  entries: BrowseEntry[];
}

export interface PickFolderResponse {
  cancelled: boolean;
  path: string | null;
}

export type EdgeType = 'straight' | 'merge' | 'branch';

export interface GraphEdge {
  from_lane: number;
  to_lane: number;
  to_sha: string;
  color_index: number;
  edge_type: EdgeType;
}

export interface RefBadge {
  name: string;
  kind: 'head' | 'local' | 'remote' | 'tag' | 'stash';
  is_head?: boolean;
  remote?: string;
}

export type GpgStatus = 'good' | 'bad' | 'unknown' | 'expired' | 'none' | 'G' | 'B' | 'U' | 'E' | 'N';

export interface CommitNode {
  sha: string;
  short_sha: string;
  parents: string[];
  summary: string;
  body?: string;
  author_name: string;
  author_email: string;
  author_date: string;
  committer_date?: string;
  gpg_status?: GpgStatus;
  gpg_signer?: string;
  refs: RefBadge[];
  lane: number;
  color_index: number;
  edges: GraphEdge[];
  ci_status?: 'success' | 'pending' | 'failure' | null;
}

export type RepoState = 'clean' | 'merging' | 'rebasing' | 'cherry-picking' | 'reverting' | string;

export interface GraphResponse {
  nodes: CommitNode[];
  max_lanes: number;
  has_more: boolean;
  head_branch: string | null;
  head_sha: string | null;
  is_detached: boolean;
  repo_state: RepoState;
}

export type FileStatusCode = 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?';

export interface StatusFileEntry {
  path: string;
  old_path?: string;
  status: FileStatusCode;
  additions?: number;
  deletions?: number;
}

export interface StatusResponse {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: StatusFileEntry[];
  unstaged: StatusFileEntry[];
  untracked: StatusFileEntry[];
  conflicted: StatusFileEntry[];
  repo_state: RepoState;
  head_oid?: string | null;
}

export interface BranchRef {
  name: string;
  sha: string;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  is_head?: boolean;
  remote?: string;
}

export interface RemoteInfo {
  name: string;
  fetch_url: string;
  push_url?: string;
  provider?: 'github' | 'gitlab' | 'bitbucket' | 'generic';
}

export interface TagRef {
  name: string;
  sha: string;
  message?: string;
  tagger?: string;
  date?: string;
}

export interface StashRef {
  index: number;
  ref_name: string;
  sha: string;
  branch?: string;
  message: string;
  date?: string;
}

export interface WorktreeRef {
  path: string;
  sha: string;
  branch?: string;
  is_main?: boolean;
  locked?: boolean;
}

export interface SubmoduleRef {
  name: string;
  path: string;
  sha: string;
  url?: string;
  status?: string;
}

export interface RefsResponse {
  local_branches: BranchRef[];
  remote_branches: BranchRef[];
  remotes: RemoteInfo[];
  tags: TagRef[];
  stashes: StashRef[];
  worktrees: WorktreeRef[];
  submodules: SubmoduleRef[];
}

export interface RepoSnapshotResponse {
  graph: GraphResponse;
  refs: RefsResponse;
  status?: StatusResponse | null;
}

export interface CommitFileChange {
  path: string;
  old_path?: string;
  status: FileStatusCode;
  additions: number;
  deletions: number;
}

export interface CommitDetailResponse {
  commit: CommitNode;
  files: CommitFileChange[];
  raw_gpg_output?: string | null;
}

export interface DiffLine {
  kind: 'context' | 'add' | 'del';
  old_line: number | null;
  new_line: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  patch: string;
  lines: DiffLine[];
}

export interface DiffResponse {
  path: string;
  old_path?: string | null;
  is_binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  summary_note?: string | null;
}

export interface BlameLine {
  line_no: number;
  sha: string;
  short_sha: string;
  author: string;
  date: string;
  summary?: string;
  content: string;
}

export interface BlameResponse {
  path: string;
  rev: string;
  lines: BlameLine[];
}

export interface ReflogEntry {
  index: number;
  sha: string;
  short_sha: string;
  selector: string;
  action: string;
  message: string;
  date: string;
}

export interface ReflogResponse {
  entries: ReflogEntry[];
}

export interface ConflictBlock {
  id: string;
  start_line: number;
  end_line: number;
  ours_label: string;
  theirs_label: string;
  ours: string;
  theirs: string;
  base?: string | null;
}

export interface ConflictFileResponse {
  path: string;
  full_content: string;
  blocks: ConflictBlock[];
}

export interface CommitActionResponse {
  sha: string;
  secret_warnings?: SecretFinding[];
}

export interface SecurityStatusResponse {
  vault_initialized: boolean;
  vault_unlocked: boolean;
  os_keyring_enabled: boolean;
  auto_lock_at: string | null;
  entry_count: number;
  secret_guard_enabled?: boolean;
  gpg_signing_enabled?: boolean;
  gpg_key_id?: string | null;
}

export interface SecretFinding {
  rule_id: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | string;
  path?: string;
  line: number;
  preview: string;
  description?: string;
}

export interface SshKeyItem {
  name: string;
  path: string;
  public_key: string;
  key_type: string;
  fingerprint: string;
}

export interface GpgKeyItem {
  key_id: string;
  fingerprint: string;
  user_id: string;
  created_at?: string;
  expires_at?: string | null;
  secret_available?: boolean;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  action: string;
  actor: string;
  target: string;
  outcome: string;
  details: string;
  prev_hash: string;
  hash: string;
}

export interface AuditLogResponse {
  chain_valid: boolean;
  entries: AuditEntry[];
}

export type ProviderKind = 'github' | 'gitlab' | 'bitbucket';

export interface ProviderAccount {
  id: string;
  kind: ProviderKind;
  label: string;
  username: string;
  email?: string;
  avatar_url?: string;
  host: string;
  base_url?: string;
  auth_method: string;
  scopes?: string[];
  created_at?: string;
}

export interface ActiveRepoHost {
  host: string;
  provider?: ProviderKind | null;
  remote_name: string;
}

export interface ProviderHostStatusResponse {
  active_repo_hosts: ActiveRepoHost[];
  cli_available: {
    gh: boolean;
    glab: boolean;
    git_credential: boolean;
  };
}

export interface ImportLocalProviderResponse {
  account: ProviderAccount;
  source: string;
}

export interface BrowserOAuthStartResponse {
  session_id: string;
  status: 'pending' | 'authorized' | 'error' | 'cancelled' | string;
  mode: 'pkce_callback' | 'gcm_browser' | string;
  authorize_url?: string | null;
  message?: string | null;
  account?: ProviderAccount | null;
  error?: string | null;
}

export interface BrowserOAuthStatusResponse {
  session_id: string;
  status: 'pending' | 'authorized' | 'error' | 'cancelled' | string;
  mode: string;
  message?: string | null;
  authorize_url?: string | null;
  account?: ProviderAccount | null;
  error?: string | null;
}

export interface RemoteRepo {
  id: string;
  name: string;
  full_name: string;
  description?: string;
  private: boolean;
  clone_url: string;
  ssh_url: string;
  html_url: string;
  default_branch: string;
  stars?: number;
  updated_at?: string;
  language?: string;
}

export interface PullRequest {
  id: string | number;
  number: number;
  title: string;
  body?: string;
  state: 'open' | 'closed' | 'merged' | 'opened' | string;
  author: string;
  source_branch: string;
  target_branch: string;
  repo_full_name?: string;
  html_url: string;
  created_at: string;
  ci_status?: 'success' | 'pending' | 'failure' | null;
  draft?: boolean;
}

export interface IssueItem {
  id: string | number;
  number: number;
  title: string;
  state: string;
  author: string;
  labels: string[];
  html_url: string;
  created_at: string;
}

export interface CiCheck {
  id: string | number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url?: string;
  started_at?: string;
  completed_at?: string;
}

export interface DeviceCodeStart {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

export interface DeviceCodePollResult {
  status: 'pending' | 'slow_down' | 'authorized' | 'expired' | 'error';
  account?: ProviderAccount;
  error?: string;
}

export interface PkceStart {
  authorize_url: string;
  state: string;
  code_verifier?: string;
  redirect_uri?: string;
}

export type PullMode = 'fast_forward_if_possible' | 'fast_forward_only' | 'rebase';

export interface PushRejectedInfo {
  local_ref: string;
  remote_ref: string;
  remote: string;
  branch: string;
  ahead: number;
  behind: number;
  can_fast_forward: boolean;
}

export interface PullActionResponse {
  ok: boolean;
  fast_forwarded: boolean;
  updated: boolean;
  summary: string;
}

export interface PullAndPushResponse {
  ok: boolean;
  fast_forwarded: boolean;
  updated: boolean;
  pushed: boolean;
  summary: string;
}

export interface UpdateCheckResponse {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_name?: string;
  release_notes?: string;
  release_url?: string;
  published_at?: string;
  asset_name?: string;
  asset_url?: string;
  asset_size?: number;
  sha256_url?: string;
  can_self_update: boolean;
  platform?: string;
}

export interface UpdateApplyResponse {
  ok: boolean;
  status: string;
  downloaded_path?: string;
  verified_sha256?: string;
  message: string;
}

export interface CompareResponse {
  base: string;
  head: string;
  files: CommitFileChange[];
  total_additions: number;
  total_deletions: number;
}

export interface FileHistoryResponse {
  path: string;
  commits: CommitNode[];
}

export type GraphNodeStyle = 'avatars' | 'avatars-all' | 'dots';

export interface GraphPrefs {
  showGraph: boolean;
  showRefs: boolean;
  refsPlacement: 'inline' | 'column';
  showAuthor: boolean;
  showDate: boolean;
  dateFormat: 'relative' | 'absolute';
  showSha: boolean;
  showGpgCi: boolean;
  animations: boolean;
  avatarNodes: boolean;
  nodeStyle?: GraphNodeStyle;
  density: 'compact' | 'standard' | 'relaxed';
}

export type GitConfigScope = 'global' | 'local';

export interface GitConfigEntry {
  key: string;
  value: string;
}

export interface GitConfigResponse {
  scope: GitConfigScope;
  user_name: string | null;
  user_email: string | null;
  default_branch: string | null;
  pull_rebase: string | null;
  pull_ff: string | null;
  fetch_prune: string | null;
  core_autocrlf: string | null;
  push_auto_setup_remote: string | null;
  merge_conflict_style: string | null;
  commit_gpgsign: string | null;
  user_signingkey: string | null;
  entries: GitConfigEntry[];
}

export type RepoSwitchModifier = 'ctrl' | 'alt' | 'ctrl+shift';

export interface ShortcutPrefs {
  enableRepoNumberShortcuts: boolean;
  repoSwitchModifier: RepoSwitchModifier;
  showTabNumbers: boolean;
}

export type TerminalShell =
  | 'auto'
  | 'wt'
  | 'powershell'
  | 'pwsh'
  | 'git-bash'
  | 'cmd'
  | 'terminal'
  | 'iterm'
  | 'zsh'
  | 'bash'
  | 'sh'
  | 'explorer'
  | 'finder'
  | 'folder';

export interface OpenTerminalResponse {
  ok: boolean;
  shell: string;
  path: string;
}

export interface TerminalSessionInfo {
  session_id: string;
  title: string;
  shell: string;
  cwd: string;
  ticket: string;
}

export interface TerminalTicketResponse {
  session_id: string;
  ticket: string;
  exited: boolean;
  exit_code?: number | null;
}

export const UI_SCALE_OPTIONS = [0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.25] as const;
export type UiScale = (typeof UI_SCALE_OPTIONS)[number];

export type ChangelogScope =
  | { kind: 'wip' }
  | { kind: 'today'; include_wip?: boolean }
  | { kind: 'since_commit'; base: string; include_wip?: boolean }
  | { kind: 'last_n_commits'; count: number; include_wip?: boolean }
  | { kind: 'range'; base: string; head: string };

export type ChangelogPreset =
  | 'fairvalue'
  | 'team_update'
  | 'keep_a_changelog'
  | 'pr_description';

export type ChangelogLanguage = 'vi' | 'en';
export type ChangelogEngine = 'auto' | 'gemini' | 'offline';

export interface GeminiProviderConfig {
  enabled: boolean;
  model: string;
  has_api_key: boolean;
  masked_key?: string | null;
}

export interface GeminiTestResponse {
  ok: boolean;
  models: string[];
  error?: string | null;
}

export interface RepoChangelogConfig {
  enabled: boolean;
  auto_on_commit: boolean;
  auto_on_push: boolean;
  preset: ChangelogPreset;
  language: ChangelogLanguage;
  target_file: string;
  merge_same_day: boolean;
  auto_write_file: boolean;
  extra_repos: string[];
  ignore_patterns: string[];
  custom_instructions: string;
  last_checkpoint_sha?: string | null;
}

export interface ChangelogEntry {
  id: string;
  created_at: string;
  repo_path: string;
  extra_repos: string[];
  scope_label: string;
  engine: string;
  preset: string;
  language: string;
  title: string;
  markdown: string;
  redacted_secrets: number;
  files_changed: number;
  additions: number;
  deletions: number;
  base_sha?: string | null;
  head_sha?: string | null;
  exported_to?: string | null;
}

export interface ChangelogGenerateResponse {
  entry: ChangelogEntry;
  fallback_reason?: string | null;
  exported_path?: string | null;
}

export interface ChangelogExportResponse {
  ok: boolean;
  target_file: string;
  full_path: string;
  merged_same_day: boolean;
  bytes_written: number;
}

export interface CommitMessageSuggestionResponse {
  summary: string;
  description: string;
  engine_used: string;
  redacted_secrets: number;
  fallback_reason?: string | null;
}
