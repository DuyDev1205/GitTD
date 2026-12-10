import type {
  AppMode,
  AuditLogResponse,
  AuthBootstrapResponse,
  BlameResponse,
  BrowserOAuthStartResponse,
  BrowserOAuthStatusResponse,
  BrowseResponse,
  ChangelogEngine,
  ChangelogEntry,
  ChangelogExportResponse,
  ChangelogGenerateResponse,
  ChangelogLanguage,
  ChangelogPreset,
  ChangelogScope,
  CiCheck,
  CommitActionResponse,
  CommitDetailResponse,
  CommitMessageSuggestionResponse,
  CommitNode,
  CompareResponse,
  ConflictFileResponse,
  DeviceCodePollResult,
  DeviceCodeStart,
  DiffResponse,
  FileHistoryResponse,
  GeminiProviderConfig,
  GeminiTestResponse,
  GitConfigResponse,
  GitConfigScope,
  GpgKeyItem,
  GraphResponse,
  HealthResponse,
  ImportLocalProviderResponse,
  IssueItem,
  OpenTerminalResponse,
  PickFolderResponse,
  PkceStart,
  ProviderAccount,
  ProviderHostStatusResponse,
  ProviderKind,
  PullActionResponse,
  PullAndPushResponse,
  PullMode,
  PullRequest,
  PushRejectedInfo,
  RefBadge,
  ReflogResponse,
  RefsResponse,
  RemoteRepo,
  RepoChangelogConfig,
  RepoSnapshotResponse,
  RepoSummary,
  ReposResponse,
  SecretFinding,
  SecurityStatusResponse,
  SshKeyItem,
  StatusResponse,
  TerminalSessionInfo,
  TerminalShell,
  TerminalTicketResponse,
  UpdateApplyResponse,
  UpdateCheckResponse,
} from '../types/api';

declare global {
  interface Window {
    __GITTD_TOKEN__?: string;
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;
  secret_warnings?: SecretFinding[];
  push_rejected?: PushRejectedInfo;

  constructor(
    message: string,
    status = 500,
    secret_warnings?: SecretFinding[],
    code?: string,
    push_rejected?: PushRejectedInfo,
  ) {
    super(message);
    this.status = status;
    this.secret_warnings = secret_warnings;
    this.code = code;
    this.push_rejected = push_rejected;
  }
}

function normalizeReposResponse(raw: {
  recent: Array<RepoSummary | string>;
  active_path: string | null;
}): ReposResponse {
  const recent: RepoSummary[] = (raw.recent ?? []).map((item) =>
    typeof item === 'string'
      ? { path: item, name: item.split(/[\\/]/).filter(Boolean).pop() || item }
      : item,
  );
  return { recent, active_path: raw.active_path };
}

class GitTdApiClient {
  private token: string | null = null;
  private mode: AppMode = 'desktop-required';
  private serverAvailable = false;
  private healthInfo: HealthResponse | null = null;

  getMode(): AppMode {
    return this.mode;
  }

  isServerAvailable(): boolean {
    return this.serverAvailable;
  }

  getHealth(): HealthResponse | null {
    return this.healthInfo;
  }

  private resolveInjectedToken(): string | null {
    if (window.__GITTD_TOKEN__) return window.__GITTD_TOKEN__;
    const url = new URL(window.location.href);
    const qToken = url.searchParams.get('token');
    if (qToken) {
      sessionStorage.setItem('gittd_bearer_token', qToken);
      url.searchParams.delete('token');
      window.history.replaceState({}, '', url.toString());
      return qToken;
    }
    return sessionStorage.getItem('gittd_bearer_token');
  }

  async bootstrap(): Promise<{ mode: AppMode; health: HealthResponse }> {
    this.token = this.resolveInjectedToken();

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1600);
      const healthResp = await fetch('/api/v1/health', { signal: controller.signal });
      clearTimeout(timeout);

      const contentType = healthResp.headers.get('content-type') ?? '';
      if (healthResp.ok && contentType.includes('application/json')) {
        const health = (await healthResp.json()) as HealthResponse;
        this.healthInfo = health;
        this.serverAvailable = true;

        if (!this.token) {
          const bootResp = await fetch('/api/v1/auth/bootstrap');
          const bootContentType = bootResp.headers.get('content-type') ?? '';
          if (bootResp.ok && bootContentType.includes('application/json')) {
            const boot = (await bootResp.json()) as AuthBootstrapResponse;
            if (boot.token) {
              this.token = boot.token;
              sessionStorage.setItem('gittd_bearer_token', boot.token);
            }
          }
        }

        this.mode = health.mode === 'web' ? 'web' : 'desktop';
        return { mode: this.mode, health };
      }
    } catch {
      // Desktop Rust backend unreachable
    }

    const currentVersion =
      (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.5.0').replace(/^v/, '');
    this.serverAvailable = false;
    this.mode = 'desktop-required';
    const fallbackHealth: HealthResponse = {
      status: 'unavailable',
      version: currentVersion,
      mode: 'desktop-required',
      git_version: '',
      os: '',
      arch: '',
    };
    this.healthInfo = fallbackHealth;
    return { mode: 'desktop-required', health: fallbackHealth };
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!this.serverAvailable) {
      throw new ApiError('Git TD Desktop App backend is not connected.', 503);
    }

    const headers = new Headers(init.headers);
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }

    const resp = await fetch(path, { ...init, headers });
    const text = await resp.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { error: text };
      }
    }

    if (!resp.ok) {
      const msg =
        (parsed.error as string) ||
        (parsed.message as string) ||
        `Request failed (${resp.status})`;
      throw new ApiError(
        msg,
        resp.status,
        parsed.secret_warnings as SecretFinding[] | undefined,
        parsed.code as string | undefined,
        parsed.push_rejected as PushRejectedInfo | undefined,
      );
    }

    return parsed as unknown as T;
  }

  // --- Repositories ---

  async listRepos(): Promise<ReposResponse> {
    const raw = await this.request<{ recent: Array<RepoSummary | string>; active_path: string | null }>(
      '/api/v1/repos',
    );
    return normalizeReposResponse(raw);
  }

  async openRepo(path: string): Promise<ReposResponse> {
    await this.request('/api/v1/repos/open', { method: 'POST', body: JSON.stringify({ path }) });
    return this.listRepos();
  }

  async initRepo(path: string, default_branch = 'main'): Promise<ReposResponse> {
    await this.request('/api/v1/repos/init', {
      method: 'POST',
      body: JSON.stringify({ path, default_branch }),
    });
    return this.listRepos();
  }

  async cloneRepo(req: {
    url: string;
    destination: string;
    account_id?: string;
    depth?: number;
  }): Promise<ReposResponse> {
    await this.request('/api/v1/repos/clone', { method: 'POST', body: JSON.stringify(req) });
    return this.listRepos();
  }

  async browseFs(path?: string): Promise<BrowseResponse> {
    const raw = await this.request<BrowseResponse>('/api/v1/repos/browse', {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
    return {
      ...raw,
      is_current_git_repo: raw.is_current_git_repo ?? false,
      drives: raw.drives ?? [],
      quick_paths: raw.quick_paths ?? [],
    };
  }

  async pickFolder(initial_path?: string): Promise<PickFolderResponse> {
    return this.request<PickFolderResponse>('/api/v1/repos/pick-folder', {
      method: 'POST',
      body: JSON.stringify({ initial_path }),
    });
  }

  async closeRepo(path: string): Promise<ReposResponse> {
    const raw = await this.request<{ recent: Array<RepoSummary | string>; active_path: string | null }>(
      '/api/v1/repos/close',
      { method: 'POST', body: JSON.stringify({ path }) },
    );
    return normalizeReposResponse(raw);
  }

  async setRepoAlias(
    path: string,
    alias: string | null,
    color: string | null,
  ): Promise<ReposResponse> {
    const raw = await this.request<{ recent: Array<RepoSummary | string>; active_path: string | null }>(
      '/api/v1/repos/alias',
      { method: 'POST', body: JSON.stringify({ path, alias, color }) },
    );
    return normalizeReposResponse(raw);
  }

  async reorderRepos(paths: string[]): Promise<ReposResponse> {
    const raw = await this.request<{ recent: Array<RepoSummary | string>; active_path: string | null }>(
      '/api/v1/repos/reorder',
      { method: 'POST', body: JSON.stringify({ paths }) },
    );
    return normalizeReposResponse(raw);
  }

  // --- UI Preferences (Disk-backed) ---

  async getUiPrefs(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('/api/v1/ui/prefs');
  }

  async saveUiPrefs(patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('/api/v1/ui/prefs', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
  }

  async openTerminal(path: string, shell?: TerminalShell): Promise<OpenTerminalResponse> {
    return this.request<OpenTerminalResponse>('/api/v1/system/open-terminal', {
      method: 'POST',
      body: JSON.stringify({ path, shell }),
    });
  }

  async createTerminalSession(path: string, shell?: TerminalShell): Promise<TerminalSessionInfo> {
    return this.request<TerminalSessionInfo>('/api/v1/terminal/sessions', {
      method: 'POST',
      body: JSON.stringify({ path, shell }),
    });
  }

  async closeTerminalSession(sessionId: string): Promise<void> {
    await this.request(`/api/v1/terminal/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  }

  async issueTerminalTicket(sessionId: string): Promise<TerminalTicketResponse> {
    return this.request<TerminalTicketResponse>(
      `/api/v1/terminal/sessions/${encodeURIComponent(sessionId)}/ticket`,
      { method: 'POST' },
    );
  }

  getTerminalWsUrl(sessionId: string, ticket: string, replay = true): string {
    const proto =
      typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = typeof window !== 'undefined' ? window.location.host : '127.0.0.1:47831';
    const replayParam = replay === false ? '&replay=0' : '';
    return `${proto}//${host}/api/v1/terminal/ws?session_id=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(ticket)}${replayParam}`;
  }

  // --- Auto-Updater (Desktop only) ---

  async checkForUpdates(): Promise<UpdateCheckResponse> {
    return this.request<UpdateCheckResponse>('/api/v1/update/check');
  }

  async applyUpdate(req: {
    asset_url: string;
    asset_name: string;
    sha256_url?: string;
  }): Promise<UpdateApplyResponse> {
    return this.request<UpdateApplyResponse>('/api/v1/update/apply', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  // --- Git Config ---

  async getGitConfig(scope: GitConfigScope, repo?: string): Promise<GitConfigResponse> {
    const qs = new URLSearchParams({ scope });
    if (repo) qs.set('repo', repo);
    return this.request<GitConfigResponse>(`/api/v1/git/config?${qs.toString()}`);
  }

  async setGitConfig(req: {
    scope: GitConfigScope;
    repo?: string;
    key: string;
    value?: string | null;
  }): Promise<void> {
    await this.request('/api/v1/git/config', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  // --- Git Graph, Status, Refs ---

  async getGraph(
    repo: string,
    opts: { limit?: number; skip?: number; search?: string; branch?: string } = {},
  ): Promise<GraphResponse> {
    const qs = new URLSearchParams({
      repo,
      limit: String(opts.limit ?? 300),
      skip: String(opts.skip ?? 0),
    });
    if (opts.search) qs.set('search', opts.search);
    if (opts.branch) qs.set('branch', opts.branch);
    const res = await this.request<GraphResponse>(`/api/v1/git/graph?${qs.toString()}`);
    res.nodes = (res.nodes ?? []).map((n) => normalizeCommitNode(n, res.head_branch));
    return res;
  }

  async getStatus(repo: string): Promise<StatusResponse> {
    return this.request<StatusResponse>(`/api/v1/git/status?repo=${encodeURIComponent(repo)}`);
  }

  async getRefs(repo: string): Promise<RefsResponse> {
    return this.request<RefsResponse>(`/api/v1/git/refs?repo=${encodeURIComponent(repo)}`);
  }

  async getRepoSnapshot(
    repo: string,
    opts: {
      limit?: number;
      skip?: number;
      search?: string;
      branch?: string;
      includeStatus?: boolean;
    } = {},
  ): Promise<RepoSnapshotResponse> {
    const qs = new URLSearchParams({
      repo,
      limit: String(opts.limit ?? 300),
      skip: String(opts.skip ?? 0),
      include_status: String(opts.includeStatus ?? true),
    });
    if (opts.search) qs.set('search', opts.search);
    if (opts.branch) qs.set('branch', opts.branch);
    const res = await this.request<RepoSnapshotResponse>(`/api/v1/git/snapshot?${qs.toString()}`);
    if (res.graph) {
      res.graph.nodes = (res.graph.nodes ?? []).map((n) =>
        normalizeCommitNode(n, res.graph.head_branch),
      );
    }
    return res;
  }

  async getCommitDetail(repo: string, sha: string): Promise<CommitDetailResponse> {
    const res = await this.request<CommitDetailResponse>(
      `/api/v1/git/commit/${encodeURIComponent(sha)}?repo=${encodeURIComponent(repo)}`,
    );
    res.commit = normalizeCommitNode(res.commit);
    return res;
  }

  async getDiff(repo: string, path: string, staged = false, commit?: string): Promise<DiffResponse> {
    const qs = new URLSearchParams({ repo, path, staged: String(staged) });
    if (commit) qs.set('commit', commit);
    return this.request<DiffResponse>(`/api/v1/git/diff?${qs.toString()}`);
  }

  async getBlame(repo: string, path: string, rev = 'HEAD'): Promise<BlameResponse> {
    const qs = new URLSearchParams({ repo, path, rev });
    return this.request<BlameResponse>(`/api/v1/git/blame?${qs.toString()}`);
  }

  async getReflog(repo: string, limit = 100): Promise<ReflogResponse> {
    return this.request<ReflogResponse>(
      `/api/v1/git/reflog?repo=${encodeURIComponent(repo)}&limit=${limit}`,
    );
  }

  async getConflicts(repo: string, path: string): Promise<ConflictFileResponse> {
    return this.request<ConflictFileResponse>(
      `/api/v1/git/conflicts?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(path)}`,
    );
  }

  async resolveConflict(
    repo: string,
    path: string,
    resolved_content: string,
    mark_staged = true,
  ): Promise<void> {
    await this.request('/api/v1/git/conflicts/resolve', {
      method: 'POST',
      body: JSON.stringify({ repo, path, resolved_content, mark_staged }),
    });
  }

  // --- Staging, Commit, Undo/Redo ---

  async stage(repo: string, opts: { paths?: string[]; all?: boolean; patch?: string }): Promise<void> {
    await this.request('/api/v1/git/stage', {
      method: 'POST',
      body: JSON.stringify({ repo, ...opts }),
    });
  }

  async unstage(repo: string, opts: { paths?: string[]; all?: boolean; patch?: string }): Promise<void> {
    await this.request('/api/v1/git/unstage', {
      method: 'POST',
      body: JSON.stringify({ repo, ...opts }),
    });
  }

  async discard(repo: string, opts: { paths?: string[]; all?: boolean; include_untracked?: boolean }): Promise<void> {
    await this.request('/api/v1/git/discard', {
      method: 'POST',
      body: JSON.stringify({ repo, ...opts }),
    });
  }

  async commit(
    repo: string,
    opts: { summary: string; description?: string; amend?: boolean; sign?: boolean; allow_secrets?: boolean },
  ): Promise<CommitActionResponse> {
    return this.request<CommitActionResponse>('/api/v1/git/commit', {
      method: 'POST',
      body: JSON.stringify({ repo, ...opts }),
    });
  }

  async undo(repo: string): Promise<void> {
    await this.request('/api/v1/git/undo', { method: 'POST', body: JSON.stringify({ repo }) });
  }

  async redo(repo: string): Promise<void> {
    await this.request('/api/v1/git/redo', { method: 'POST', body: JSON.stringify({ repo }) });
  }

  async restoreFileFromCommit(repo: string, sha: string, path: string): Promise<void> {
    await this.request('/api/v1/git/file/restore', {
      method: 'POST',
      body: JSON.stringify({ repo, sha, path }),
    });
  }

  async compareRevisions(repo: string, base: string, head: string): Promise<CompareResponse> {
    const qs = new URLSearchParams({ repo, base, head });
    return this.request<CompareResponse>(`/api/v1/git/compare?${qs.toString()}`);
  }

  async getFileHistory(repo: string, path: string, limit = 100): Promise<FileHistoryResponse> {
    const qs = new URLSearchParams({ repo, path, limit: String(limit) });
    const res = await this.request<FileHistoryResponse>(`/api/v1/git/file-history?${qs.toString()}`);
    res.commits = (res.commits ?? []).map((c) => normalizeCommitNode(c));
    return res;
  }

  // --- Branches, Merges, Tags, Stashes, Remotes ---

  async createBranch(repo: string, name: string, start_point?: string, checkout = true): Promise<void> {
    await this.request('/api/v1/git/branch/create', {
      method: 'POST',
      body: JSON.stringify({ repo, name, start_point, checkout }),
    });
  }

  async checkout(repo: string, target: string, create_tracking?: string): Promise<void> {
    await this.request('/api/v1/git/branch/checkout', {
      method: 'POST',
      body: JSON.stringify({ repo, name: target, target, create_tracking }),
    });
  }

  async deleteBranch(repo: string, name: string, force = false): Promise<void> {
    await this.request('/api/v1/git/branch/delete', {
      method: 'POST',
      body: JSON.stringify({ repo, name, force }),
    });
  }

  async renameBranch(repo: string, old_name: string, new_name: string): Promise<void> {
    await this.request('/api/v1/git/branch/rename', {
      method: 'POST',
      body: JSON.stringify({ repo, old_name, new_name }),
    });
  }

  async merge(repo: string, branch: string, opts: { no_ff?: boolean; squash?: boolean; abort?: boolean } = {}): Promise<void> {
    await this.request('/api/v1/git/merge', {
      method: 'POST',
      body: JSON.stringify({ repo, branch, ...opts }),
    });
  }

  async rebase(repo: string, onto: string, opts: { abort?: boolean; continue_rebase?: boolean } = {}): Promise<void> {
    await this.request('/api/v1/git/rebase', {
      method: 'POST',
      body: JSON.stringify({ repo, onto, ...opts }),
    });
  }

  async cherryPick(repo: string, sha: string): Promise<void> {
    await this.request('/api/v1/git/cherry-pick', {
      method: 'POST',
      body: JSON.stringify({ repo, sha }),
    });
  }

  async revert(repo: string, sha: string): Promise<void> {
    await this.request('/api/v1/git/revert', {
      method: 'POST',
      body: JSON.stringify({ repo, sha }),
    });
  }

  async reset(repo: string, target: string, mode: 'soft' | 'mixed' | 'hard'): Promise<void> {
    await this.request('/api/v1/git/reset', {
      method: 'POST',
      body: JSON.stringify({ repo, target, mode }),
    });
  }

  async createTag(repo: string, name: string, target?: string, message?: string): Promise<void> {
    await this.request('/api/v1/git/tag/create', {
      method: 'POST',
      body: JSON.stringify({ repo, name, target, message }),
    });
  }

  async deleteTag(repo: string, name: string): Promise<void> {
    await this.request('/api/v1/git/tag/delete', {
      method: 'POST',
      body: JSON.stringify({ repo, name }),
    });
  }

  async stashSave(repo: string, message?: string, include_untracked = false): Promise<void> {
    await this.request('/api/v1/git/stash/save', {
      method: 'POST',
      body: JSON.stringify({ repo, message, include_untracked }),
    });
  }

  async stashApply(repo: string, index: number, pop = false): Promise<void> {
    await this.request('/api/v1/git/stash/apply', {
      method: 'POST',
      body: JSON.stringify({ repo, index, pop }),
    });
  }

  async stashDrop(repo: string, index: number): Promise<void> {
    await this.request('/api/v1/git/stash/drop', {
      method: 'POST',
      body: JSON.stringify({ repo, index }),
    });
  }

  async remoteFetch(repo: string, remote?: string, account_id?: string): Promise<void> {
    await this.request('/api/v1/git/remote/fetch', {
      method: 'POST',
      body: JSON.stringify({ repo, remote, all: !remote, prune: true, account_id }),
    });
  }

  async remotePull(
    repo: string,
    opts: { remote?: string; branch?: string; mode?: PullMode; account_id?: string } = {},
  ): Promise<PullActionResponse> {
    return this.request<PullActionResponse>('/api/v1/git/remote/pull', {
      method: 'POST',
      body: JSON.stringify({
        repo,
        remote: opts.remote,
        branch: opts.branch,
        mode: opts.mode ?? 'fast_forward_if_possible',
        rebase: opts.mode === 'rebase',
        account_id: opts.account_id,
      }),
    });
  }

  async remotePush(
    repo: string,
    opts: { remote?: string; branch?: string; force_with_lease?: boolean; set_upstream?: boolean; tags?: boolean; account_id?: string } = {},
  ): Promise<void> {
    await this.request('/api/v1/git/remote/push', {
      method: 'POST',
      body: JSON.stringify({ repo, ...opts }),
    });
  }

  async remotePullAndPush(
    repo: string,
    opts: {
      remote?: string;
      branch?: string;
      mode?: PullMode;
      set_upstream?: boolean;
      tags?: boolean;
      account_id?: string;
    } = {},
  ): Promise<PullAndPushResponse> {
    return this.request<PullAndPushResponse>('/api/v1/git/remote/pull-and-push', {
      method: 'POST',
      body: JSON.stringify({
        repo,
        mode: opts.mode ?? 'fast_forward_if_possible',
        ...opts,
      }),
    });
  }

  async remoteAdd(repo: string, name: string, url: string): Promise<void> {
    await this.request('/api/v1/git/remote/add', {
      method: 'POST',
      body: JSON.stringify({ repo, name, url }),
    });
  }

  async remoteRemove(repo: string, name: string): Promise<void> {
    await this.request('/api/v1/git/remote/remove', {
      method: 'POST',
      body: JSON.stringify({ repo, name }),
    });
  }

  // --- Security Center ---

  async getSecurityStatus(): Promise<SecurityStatusResponse> {
    return this.request<SecurityStatusResponse>('/api/v1/security/status');
  }

  async initVault(master_password: string, use_os_keyring = true): Promise<SecurityStatusResponse> {
    return this.request<SecurityStatusResponse>('/api/v1/security/vault/init', {
      method: 'POST',
      body: JSON.stringify({ master_password, password: master_password, use_os_keyring }),
    });
  }

  async unlockVault(master_password: string): Promise<SecurityStatusResponse> {
    return this.request<SecurityStatusResponse>('/api/v1/security/vault/unlock', {
      method: 'POST',
      body: JSON.stringify({ master_password, password: master_password }),
    });
  }

  async lockVault(): Promise<SecurityStatusResponse> {
    return this.request<SecurityStatusResponse>('/api/v1/security/vault/lock', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async scanStaged(repo: string): Promise<SecretFinding[]> {
    const res = await this.request<{ findings: SecretFinding[] } | SecretFinding[]>(
      '/api/v1/security/scan-staged',
      { method: 'POST', body: JSON.stringify({ repo }) },
    );
    return Array.isArray(res) ? res : res.findings ?? [];
  }

  async scanText(text: string): Promise<SecretFinding[]> {
    const res = await this.request<{ findings: SecretFinding[] } | SecretFinding[]>(
      '/api/v1/security/scan-text',
      { method: 'POST', body: JSON.stringify({ text }) },
    );
    return Array.isArray(res) ? res : res.findings ?? [];
  }

  async listSshKeys(): Promise<SshKeyItem[]> {
    const res = await this.request<{ keys: SshKeyItem[] } | SshKeyItem[]>('/api/v1/security/ssh/keys');
    return Array.isArray(res) ? res : res.keys ?? [];
  }

  async generateSshKey(name: string, comment: string, passphrase?: string): Promise<SshKeyItem> {
    return this.request<SshKeyItem>('/api/v1/security/ssh/generate', {
      method: 'POST',
      body: JSON.stringify({ name, comment, passphrase }),
    });
  }

  async testSshHost(host: string): Promise<{ success: boolean; output: string }> {
    return this.request<{ success: boolean; output: string }>('/api/v1/security/ssh/test', {
      method: 'POST',
      body: JSON.stringify({ host }),
    });
  }

  async listGpgKeys(): Promise<GpgKeyItem[]> {
    const res = await this.request<{ keys: GpgKeyItem[] } | GpgKeyItem[]>('/api/v1/security/gpg/keys');
    return Array.isArray(res) ? res : res.keys ?? [];
  }

  async configureGpg(repo: string, key_id: string, enabled: boolean, global = false): Promise<void> {
    await this.request('/api/v1/security/gpg/configure', {
      method: 'POST',
      body: JSON.stringify({ repo, key_id, enabled, global }),
    });
  }

  async getAuditLog(limit = 100): Promise<AuditLogResponse> {
    return this.request<AuditLogResponse>(`/api/v1/security/audit?limit=${limit}`);
  }

  // --- Providers Hub ---

  async listAccounts(): Promise<ProviderAccount[]> {
    const res = await this.request<{ accounts: ProviderAccount[] } | ProviderAccount[]>(
      '/api/v1/providers/accounts',
    );
    return Array.isArray(res) ? res : res.accounts ?? [];
  }

  async connectPat(req: {
    kind: ProviderKind;
    token: string;
    username?: string;
    label?: string;
    base_url?: string;
  }): Promise<ProviderAccount> {
    return this.request<ProviderAccount>('/api/v1/providers/connect/pat', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async openExternalUrl(url: string): Promise<void> {
    await this.request('/api/v1/system/open-url', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
  }

  async importLocalProvider(req: {
    kind: ProviderKind;
    base_url?: string;
    label?: string;
  }): Promise<ImportLocalProviderResponse> {
    return this.request<ImportLocalProviderResponse>('/api/v1/providers/import-local', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async getProviderHostStatus(repo?: string): Promise<ProviderHostStatusResponse> {
    const qs = repo ? `?repo=${encodeURIComponent(repo)}` : '';
    return this.request<ProviderHostStatusResponse>(`/api/v1/providers/host-status${qs}`);
  }

  async startBrowserOAuth(req: {
    kind: ProviderKind;
    base_url?: string;
    label?: string;
    client_id?: string;
    force_reauth?: boolean;
  }): Promise<BrowserOAuthStartResponse> {
    return this.request<BrowserOAuthStartResponse>('/api/v1/providers/oauth/browser-login', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async pollBrowserOAuth(sessionId: string): Promise<BrowserOAuthStatusResponse> {
    return this.request<BrowserOAuthStatusResponse>(
      `/api/v1/providers/oauth/status/${encodeURIComponent(sessionId)}`,
    );
  }

  async cancelBrowserOAuth(sessionId: string): Promise<void> {
    await this.request(`/api/v1/providers/oauth/cancel/${encodeURIComponent(sessionId)}`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async startGithubDeviceFlow(client_id: string, base_url?: string): Promise<DeviceCodeStart> {
    return this.request<DeviceCodeStart>('/api/v1/providers/connect/github-device/start', {
      method: 'POST',
      body: JSON.stringify({ client_id, base_url }),
    });
  }

  async pollGithubDeviceFlow(
    client_id: string,
    device_code: string,
    base_url?: string,
    label?: string,
  ): Promise<DeviceCodePollResult> {
    return this.request<DeviceCodePollResult>('/api/v1/providers/connect/github-device/poll', {
      method: 'POST',
      body: JSON.stringify({ client_id, device_code, base_url, label }),
    });
  }

  async startGitlabPkce(
    client_id: string,
    redirect_uri: string,
    base_url?: string,
  ): Promise<PkceStart> {
    return this.request<PkceStart>('/api/v1/providers/connect/gitlab-pkce/start', {
      method: 'POST',
      body: JSON.stringify({ client_id, redirect_uri, base_url }),
    });
  }

  async exchangeGitlabPkce(req: {
    client_id: string;
    code: string;
    state: string;
    redirect_uri: string;
    base_url?: string;
    label?: string;
  }): Promise<ProviderAccount> {
    return this.request<ProviderAccount>('/api/v1/providers/connect/gitlab-pkce/exchange', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async disconnectAccount(accountId: string): Promise<void> {
    await this.request(`/api/v1/providers/accounts/${encodeURIComponent(accountId)}`, {
      method: 'DELETE',
    });
  }

  async listRemoteRepos(accountId: string, search?: string): Promise<RemoteRepo[]> {
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    const res = await this.request<{ repos: RemoteRepo[] } | RemoteRepo[]>(
      `/api/v1/providers/${encodeURIComponent(accountId)}/repos${qs}`,
    );
    return Array.isArray(res) ? res : res.repos ?? [];
  }

  async listPullRequests(accountId: string, repoFullName: string): Promise<PullRequest[]> {
    const qs = `?repo=${encodeURIComponent(repoFullName)}`;
    const res = await this.request<{ pulls: PullRequest[] } | PullRequest[]>(
      `/api/v1/providers/${encodeURIComponent(accountId)}/pulls${qs}`,
    );
    return Array.isArray(res) ? res : res.pulls ?? [];
  }

  async createPullRequest(
    accountId: string,
    req: { repo: string; title: string; body?: string; head: string; base: string; draft?: boolean },
  ): Promise<PullRequest> {
    return this.request<PullRequest>(`/api/v1/providers/${encodeURIComponent(accountId)}/pulls`, {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async mergePullRequest(
    accountId: string,
    req: { repo: string; number: number; method: 'merge' | 'squash' | 'rebase' },
  ): Promise<void> {
    await this.request(`/api/v1/providers/${encodeURIComponent(accountId)}/pulls/merge`, {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async listIssues(accountId: string, repoFullName: string): Promise<IssueItem[]> {
    const res = await this.request<{ issues: IssueItem[] } | IssueItem[]>(
      `/api/v1/providers/${encodeURIComponent(accountId)}/issues?repo=${encodeURIComponent(repoFullName)}`,
    );
    return Array.isArray(res) ? res : res.issues ?? [];
  }

  async listCiChecks(accountId: string, repoFullName: string, gitRef: string): Promise<CiCheck[]> {
    const qs = new URLSearchParams({ repo: repoFullName, ref: gitRef });
    const res = await this.request<{ checks: CiCheck[] } | CiCheck[]>(
      `/api/v1/providers/${encodeURIComponent(accountId)}/ci?${qs.toString()}`,
    );
    return Array.isArray(res) ? res : res.checks ?? [];
  }

  async uploadSshKey(accountId: string, title: string, key: string): Promise<void> {
    await this.request(`/api/v1/providers/${encodeURIComponent(accountId)}/ssh-keys`, {
      method: 'POST',
      body: JSON.stringify({ title, key }),
    });
  }

  // --- Auto Changelog & Gemini AI ---

  async getChangelogProvider(): Promise<GeminiProviderConfig> {
    return this.request<GeminiProviderConfig>('/api/v1/changelog/provider');
  }

  async saveChangelogProvider(req: {
    enabled?: boolean;
    model?: string;
    api_key?: string;
    clear_api_key?: boolean;
  }): Promise<GeminiProviderConfig> {
    return this.request<GeminiProviderConfig>('/api/v1/changelog/provider', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async testChangelogProvider(api_key?: string): Promise<GeminiTestResponse> {
    return this.request<GeminiTestResponse>('/api/v1/changelog/provider/test', {
      method: 'POST',
      body: JSON.stringify({ api_key }),
    });
  }

  async getChangelogConfig(repo: string): Promise<RepoChangelogConfig> {
    return this.request<RepoChangelogConfig>(
      `/api/v1/changelog/config?repo=${encodeURIComponent(repo)}`,
    );
  }

  async saveChangelogConfig(
    repo: string,
    config: RepoChangelogConfig,
  ): Promise<RepoChangelogConfig> {
    return this.request<RepoChangelogConfig>('/api/v1/changelog/config', {
      method: 'POST',
      body: JSON.stringify({ repo, config }),
    });
  }

  async generateChangelog(req: {
    repo: string;
    extra_repos?: string[];
    scope: ChangelogScope;
    preset?: ChangelogPreset;
    language?: ChangelogLanguage;
    engine?: ChangelogEngine;
    save_entry?: boolean;
    update_checkpoint?: boolean;
    custom_instructions?: string;
  }): Promise<ChangelogGenerateResponse> {
    return this.request<ChangelogGenerateResponse>('/api/v1/changelog/generate', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async listChangelogEntries(repo: string): Promise<ChangelogEntry[]> {
    const res = await this.request<{ entries: ChangelogEntry[] } | ChangelogEntry[]>(
      `/api/v1/changelog/entries?repo=${encodeURIComponent(repo)}`,
    );
    return Array.isArray(res) ? res : res.entries ?? [];
  }

  async deleteChangelogEntry(repo: string, id: string): Promise<void> {
    await this.request(
      `/api/v1/changelog/entries/${encodeURIComponent(id)}?repo=${encodeURIComponent(repo)}`,
      { method: 'DELETE' },
    );
  }

  async exportChangelog(req: {
    repo: string;
    markdown: string;
    target_file?: string;
    merge_same_day?: boolean;
    preset?: ChangelogPreset;
    entry_id?: string;
    update_checkpoint?: boolean;
    head_sha?: string;
  }): Promise<ChangelogExportResponse> {
    return this.request<ChangelogExportResponse>('/api/v1/changelog/export', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async generateCommitMessage(req: {
    repo: string;
    language?: ChangelogLanguage;
    engine?: ChangelogEngine;
  }): Promise<CommitMessageSuggestionResponse> {
    return this.request<CommitMessageSuggestionResponse>('/api/v1/changelog/commit-message', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }
}

function normalizeCommitNode(node: CommitNode, headBranch?: string | null): CommitNode {
  const rawRefs = (node.refs ?? []) as Array<RefBadge | string>;
  const refs: RefBadge[] = rawRefs.map((r) => {
    if (typeof r !== 'string') return r;
    const clean = r.trim();
    if (clean.startsWith('HEAD -> ')) {
      const name = clean.replace('HEAD -> ', '').trim();
      return { name, kind: 'local', is_head: true };
    }
    if (clean.startsWith('tag: ')) {
      return { name: clean.replace('tag: ', '').trim(), kind: 'tag' };
    }
    if (clean.includes('/')) {
      return { name: clean, kind: 'remote', remote: clean.split('/')[0] };
    }
    return { name: clean, kind: 'local', is_head: clean === headBranch };
  });
  return { ...node, refs };
}

export const api = new GitTdApiClient();
