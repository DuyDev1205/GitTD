import type {
  AppMode,
  AuditLogResponse,
  AuthBootstrapResponse,
  BlameResponse,
  BrowseResponse,
  CiCheck,
  CommitActionResponse,
  CommitDetailResponse,
  CommitNode,
  CompareResponse,
  ConflictFileResponse,
  DeviceCodePollResult,
  DeviceCodeStart,
  DiffResponse,
  FileHistoryResponse,
  GpgKeyItem,
  GraphResponse,
  HealthResponse,
  IssueItem,
  PickFolderResponse,
  PkceStart,
  ProviderAccount,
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
  RepoSummary,
  ReposResponse,
  SecretFinding,
  SecurityStatusResponse,
  SshKeyItem,
  StatusResponse,
  UpdateApplyResponse,
  UpdateCheckResponse,
} from '../types/api';
import { scanTextForSecrets } from '../utils/crypto';
import { demoBackend } from './demoBackend';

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

class GitTdApiClient {
  private token: string | null = null;
  private mode: AppMode = 'demo';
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

    const isStaticHosted =
      typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io');

    if (!isStaticHosted) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 1400);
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
        // No Rust server reachable -> Standalone Web + Demo mode
      }
    }

    this.serverAvailable = false;
    this.mode = 'demo';
    const health = demoBackend.health();
    this.healthInfo = health;
    return { mode: 'demo', health };
  }

  switchToDemoMode(): void {
    this.mode = 'demo';
  }

  switchToServerMode(): void {
    if (this.serverAvailable) {
      this.mode = this.healthInfo?.mode === 'web' ? 'web' : 'desktop';
    }
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const resp = await fetch(path, { ...init, headers });
    const text = await resp.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { message: text };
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
    if (this.mode === 'demo') return demoBackend.repos();
    const raw = await this.request<{ recent: Array<RepoSummary | string>; active_path: string | null }>('/api/v1/repos');
    const recent: RepoSummary[] = (raw.recent ?? []).map((item) =>
      typeof item === 'string'
        ? { path: item, name: item.split(/[\\/]/).filter(Boolean).pop() || item }
        : item,
    );
    return { recent, active_path: raw.active_path };
  }

  async openRepo(path: string): Promise<ReposResponse> {
    if (this.mode === 'demo') return demoBackend.openRepo(path);
    await this.request('/api/v1/repos/open', { method: 'POST', body: JSON.stringify({ path }) });
    return this.listRepos();
  }

  async initRepo(path: string, default_branch = 'main'): Promise<ReposResponse> {
    if (this.mode === 'demo') return demoBackend.openRepo(path);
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
    if (this.mode === 'demo') return demoBackend.openRepo(req.destination);
    await this.request('/api/v1/repos/clone', { method: 'POST', body: JSON.stringify(req) });
    return this.listRepos();
  }

  async browseFs(path?: string): Promise<BrowseResponse> {
    if (this.mode === 'demo') return demoBackend.browse(path);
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
    if (this.mode === 'demo' || !this.serverAvailable) {
      return { cancelled: false, path: 'demo://DuyDev1205/GitTD' };
    }
    return this.request<PickFolderResponse>('/api/v1/repos/pick-folder', {
      method: 'POST',
      body: JSON.stringify({ initial_path }),
    });
  }

  async closeRepo(path: string): Promise<ReposResponse> {
    if (this.mode === 'demo') return demoBackend.closeRepo(path);
    const raw = await this.request<{ recent: Array<RepoSummary | string>; active_path: string | null }>(
      '/api/v1/repos/close',
      { method: 'POST', body: JSON.stringify({ path }) },
    );
    const recent: RepoSummary[] = (raw.recent ?? []).map((item) =>
      typeof item === 'string'
        ? { path: item, name: item.split(/[\\/]/).filter(Boolean).pop() || item }
        : item,
    );
    return { recent, active_path: raw.active_path };
  }

  async setRepoAlias(
    path: string,
    alias: string | null,
    color: string | null,
  ): Promise<ReposResponse> {
    if (this.mode === 'demo') return demoBackend.setRepoAlias(path, alias, color);
    const raw = await this.request<{ recent: Array<RepoSummary | string>; active_path: string | null }>(
      '/api/v1/repos/alias',
      { method: 'POST', body: JSON.stringify({ path, alias, color }) },
    );
    const recent: RepoSummary[] = (raw.recent ?? []).map((item) =>
      typeof item === 'string'
        ? { path: item, name: item.split(/[\\/]/).filter(Boolean).pop() || item }
        : item,
    );
    return { recent, active_path: raw.active_path };
  }

  // --- Auto-Updater ---

  async checkForUpdates(): Promise<UpdateCheckResponse> {
    const currentVersion =
      (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.2.0').replace(/^v/, '');

    if (this.mode !== 'demo' && this.serverAvailable) {
      return this.request<UpdateCheckResponse>('/api/v1/update/check');
    }

    const resp = await fetch('https://api.github.com/repos/DuyDev1205/GitTD/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!resp.ok) {
      throw new ApiError(`Release check failed (${resp.status})`, resp.status);
    }
    const rel = (await resp.json()) as {
      tag_name: string;
      name?: string;
      body?: string;
      html_url?: string;
      published_at?: string;
      assets?: Array<{ name: string; browser_download_url: string; size: number }>;
    };

    const latestVersion = (rel.tag_name || currentVersion).replace(/^v/, '');
    const ua = navigator.userAgent.toLowerCase();
    const platform = ua.includes('mac') ? 'macos' : ua.includes('win') ? 'windows' : 'web';
    const assets = rel.assets ?? [];
    const preferred =
      assets.find((a) =>
        platform === 'macos'
          ? a.name.endsWith('.dmg')
          : platform === 'windows'
            ? a.name.endsWith('-windows-x64.exe')
            : a.name.startsWith('gittd-web-'),
      ) ?? assets.find((a) => a.name.startsWith('gittd-web-'));
    const shaAsset = assets.find((a) => a.name === 'SHA256SUMS.txt');

    return {
      current_version: currentVersion,
      latest_version: latestVersion,
      update_available: compareSemver(latestVersion, currentVersion) > 0,
      release_name: rel.name || rel.tag_name,
      release_notes: rel.body || '',
      release_url: rel.html_url || 'https://github.com/DuyDev1205/GitTD/releases',
      published_at: rel.published_at,
      asset_name: preferred?.name,
      asset_url: preferred?.browser_download_url,
      asset_size: preferred?.size,
      sha256_url: shaAsset?.browser_download_url,
      can_self_update: false,
      platform,
    };
  }

  async applyUpdate(req: {
    asset_url: string;
    asset_name: string;
    sha256_url?: string;
  }): Promise<UpdateApplyResponse> {
    if (this.mode === 'demo' || !this.serverAvailable) {
      throw new ApiError('Self-update is only available in Desktop/Server mode.', 400);
    }
    return this.request<UpdateApplyResponse>('/api/v1/update/apply', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  // --- Git Graph, Status, Refs ---

  async getGraph(
    repo: string,
    opts: { limit?: number; skip?: number; search?: string; branch?: string } = {},
  ): Promise<GraphResponse> {
    if (this.mode === 'demo') return demoBackend.graph(opts);
    const qs = new URLSearchParams({
      repo,
      limit: String(opts.limit ?? 300),
      skip: String(opts.skip ?? 0),
    });
    if (opts.search) qs.set('search', opts.search);
    if (opts.branch) qs.set('branch', opts.branch);
    const res = await this.request<GraphResponse>(`/api/v1/git/graph?${qs.toString()}`);
    // Normalize string refs into RefBadge objects if backend sends string[]
    res.nodes = (res.nodes ?? []).map((n) => normalizeCommitNode(n, res.head_branch));
    return res;
  }

  async getStatus(repo: string): Promise<StatusResponse> {
    if (this.mode === 'demo') return demoBackend.status();
    return this.request<StatusResponse>(`/api/v1/git/status?repo=${encodeURIComponent(repo)}`);
  }

  async getRefs(repo: string): Promise<RefsResponse> {
    if (this.mode === 'demo') return demoBackend.refs();
    return this.request<RefsResponse>(`/api/v1/git/refs?repo=${encodeURIComponent(repo)}`);
  }

  async getCommitDetail(repo: string, sha: string): Promise<CommitDetailResponse> {
    if (this.mode === 'demo') return demoBackend.commitDetail(sha);
    const res = await this.request<CommitDetailResponse>(
      `/api/v1/git/commit/${encodeURIComponent(sha)}?repo=${encodeURIComponent(repo)}`,
    );
    res.commit = normalizeCommitNode(res.commit);
    return res;
  }

  async getDiff(repo: string, path: string, staged = false, commit?: string): Promise<DiffResponse> {
    if (this.mode === 'demo') return demoBackend.diff(path, staged, commit);
    const qs = new URLSearchParams({ repo, path, staged: String(staged) });
    if (commit) qs.set('commit', commit);
    return this.request<DiffResponse>(`/api/v1/git/diff?${qs.toString()}`);
  }

  async getBlame(repo: string, path: string, rev = 'HEAD'): Promise<BlameResponse> {
    if (this.mode === 'demo') return demoBackend.blame(path, rev);
    const qs = new URLSearchParams({ repo, path, rev });
    return this.request<BlameResponse>(`/api/v1/git/blame?${qs.toString()}`);
  }

  async getReflog(repo: string, limit = 100): Promise<ReflogResponse> {
    if (this.mode === 'demo') return demoBackend.reflog();
    return this.request<ReflogResponse>(
      `/api/v1/git/reflog?repo=${encodeURIComponent(repo)}&limit=${limit}`,
    );
  }

  async getConflicts(repo: string, path: string): Promise<ConflictFileResponse> {
    if (this.mode === 'demo') return demoBackend.conflicts(path);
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
    if (this.mode === 'demo') {
      demoBackend.resolveConflict(path, resolved_content, mark_staged);
      return;
    }
    await this.request('/api/v1/git/conflicts/resolve', {
      method: 'POST',
      body: JSON.stringify({ repo, path, resolved_content, mark_staged }),
    });
  }

  // --- Staging, Commit, Undo/Redo ---

  async stage(repo: string, opts: { paths?: string[]; all?: boolean; patch?: string }): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.stage(opts);
      return;
    }
    await this.request('/api/v1/git/stage', {
      method: 'POST',
      body: JSON.stringify({ repo, ...opts }),
    });
  }

  async unstage(repo: string, opts: { paths?: string[]; all?: boolean; patch?: string }): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.unstage(opts);
      return;
    }
    await this.request('/api/v1/git/unstage', {
      method: 'POST',
      body: JSON.stringify({ repo, ...opts }),
    });
  }

  async discard(repo: string, opts: { paths?: string[]; all?: boolean; include_untracked?: boolean }): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.discard(opts);
      return;
    }
    await this.request('/api/v1/git/discard', {
      method: 'POST',
      body: JSON.stringify({ repo, ...opts }),
    });
  }

  async commit(
    repo: string,
    opts: { summary: string; description?: string; amend?: boolean; sign?: boolean; allow_secrets?: boolean },
  ): Promise<CommitActionResponse> {
    if (this.mode === 'demo') return demoBackend.commit(opts);
    return this.request<CommitActionResponse>('/api/v1/git/commit', {
      method: 'POST',
      body: JSON.stringify({ repo, ...opts }),
    });
  }

  async undo(repo: string): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.undo();
      return;
    }
    await this.request('/api/v1/git/undo', { method: 'POST', body: JSON.stringify({ repo }) });
  }

  async redo(repo: string): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.redo();
      return;
    }
    await this.request('/api/v1/git/redo', { method: 'POST', body: JSON.stringify({ repo }) });
  }

  async restoreFileFromCommit(repo: string, sha: string, path: string): Promise<void> {
    if (this.mode === 'demo') {
      await demoBackend.restoreFileFromCommit(sha, path);
      return;
    }
    await this.request('/api/v1/git/file/restore', {
      method: 'POST',
      body: JSON.stringify({ repo, sha, path }),
    });
  }

  async compareRevisions(repo: string, base: string, head: string): Promise<CompareResponse> {
    if (this.mode === 'demo') {
      return demoBackend.compareRevisions(base, head);
    }
    const qs = new URLSearchParams({ repo, base, head });
    return this.request<CompareResponse>(`/api/v1/git/compare?${qs.toString()}`);
  }

  async getFileHistory(repo: string, path: string, limit = 100): Promise<FileHistoryResponse> {
    if (this.mode === 'demo') {
      return demoBackend.getFileHistory(path, limit);
    }
    const qs = new URLSearchParams({ repo, path, limit: String(limit) });
    const res = await this.request<FileHistoryResponse>(`/api/v1/git/file-history?${qs.toString()}`);
    res.commits = (res.commits ?? []).map((c) => normalizeCommitNode(c));
    return res;
  }

  // --- Branches, Merges, Tags, Stashes, Remotes ---

  async createBranch(repo: string, name: string, start_point?: string, checkout = true): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.createBranch(name, start_point, checkout);
      return;
    }
    await this.request('/api/v1/git/branch/create', {
      method: 'POST',
      body: JSON.stringify({ repo, name, start_point, checkout }),
    });
  }

  async checkout(repo: string, target: string, create_tracking?: string): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.checkoutBranch(target);
      return;
    }
    await this.request('/api/v1/git/branch/checkout', {
      method: 'POST',
      body: JSON.stringify({ repo, name: target, target, create_tracking }),
    });
  }

  async deleteBranch(repo: string, name: string, force = false): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.deleteBranch(name);
      return;
    }
    await this.request('/api/v1/git/branch/delete', {
      method: 'POST',
      body: JSON.stringify({ repo, name, force }),
    });
  }

  async renameBranch(repo: string, old_name: string, new_name: string): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.renameBranch(old_name, new_name);
      return;
    }
    await this.request('/api/v1/git/branch/rename', {
      method: 'POST',
      body: JSON.stringify({ repo, old_name, new_name }),
    });
  }

  async merge(repo: string, branch: string, opts: { no_ff?: boolean; squash?: boolean; abort?: boolean } = {}): Promise<void> {
    if (this.mode === 'demo') {
      await demoBackend.appendAudit('git.merge', 'user', branch, 'success', `Merged ${branch}`);
      return;
    }
    await this.request('/api/v1/git/merge', {
      method: 'POST',
      body: JSON.stringify({ repo, branch, ...opts }),
    });
  }

  async rebase(repo: string, onto: string, opts: { abort?: boolean; continue_rebase?: boolean } = {}): Promise<void> {
    if (this.mode === 'demo') {
      await demoBackend.appendAudit('git.rebase', 'user', onto, 'success', `Rebased onto ${onto}`);
      return;
    }
    await this.request('/api/v1/git/rebase', {
      method: 'POST',
      body: JSON.stringify({ repo, onto, ...opts }),
    });
  }

  async cherryPick(repo: string, sha: string): Promise<void> {
    if (this.mode === 'demo') {
      await demoBackend.appendAudit('git.cherry-pick', 'user', sha.slice(0, 7), 'success', `Cherry-picked ${sha.slice(0, 7)}`);
      return;
    }
    await this.request('/api/v1/git/cherry-pick', {
      method: 'POST',
      body: JSON.stringify({ repo, sha }),
    });
  }

  async revert(repo: string, sha: string): Promise<void> {
    if (this.mode === 'demo') {
      await demoBackend.appendAudit('git.revert', 'user', sha.slice(0, 7), 'success', `Reverted ${sha.slice(0, 7)}`);
      return;
    }
    await this.request('/api/v1/git/revert', {
      method: 'POST',
      body: JSON.stringify({ repo, sha }),
    });
  }

  async reset(repo: string, target: string, mode: 'soft' | 'mixed' | 'hard'): Promise<void> {
    if (this.mode === 'demo') {
      await demoBackend.appendAudit('git.reset', 'user', target.slice(0, 7), 'success', `Reset (${mode}) to ${target.slice(0, 7)}`);
      return;
    }
    await this.request('/api/v1/git/reset', {
      method: 'POST',
      body: JSON.stringify({ repo, target, mode }),
    });
  }

  async createTag(repo: string, name: string, target?: string, message?: string): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.createTag(name, target, message);
      return;
    }
    await this.request('/api/v1/git/tag/create', {
      method: 'POST',
      body: JSON.stringify({ repo, name, target, message }),
    });
  }

  async deleteTag(repo: string, name: string): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.deleteTag(name);
      return;
    }
    await this.request('/api/v1/git/tag/delete', {
      method: 'POST',
      body: JSON.stringify({ repo, name }),
    });
  }

  async stashSave(repo: string, message?: string, include_untracked = false): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.stashSave(message);
      return;
    }
    await this.request('/api/v1/git/stash/save', {
      method: 'POST',
      body: JSON.stringify({ repo, message, include_untracked }),
    });
  }

  async stashApply(repo: string, index: number, pop = false): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.stashApply(index, pop);
      return;
    }
    await this.request('/api/v1/git/stash/apply', {
      method: 'POST',
      body: JSON.stringify({ repo, index, pop }),
    });
  }

  async stashDrop(repo: string, index: number): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.stashDrop(index);
      return;
    }
    await this.request('/api/v1/git/stash/drop', {
      method: 'POST',
      body: JSON.stringify({ repo, index }),
    });
  }

  async remoteFetch(repo: string, remote?: string, account_id?: string): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.behind = 0;
      await demoBackend.appendAudit('remote.fetch', 'user', remote || 'all', 'success', 'Fetched remote refs');
      return;
    }
    await this.request('/api/v1/git/remote/fetch', {
      method: 'POST',
      body: JSON.stringify({ repo, remote, account_id }),
    });
  }

  async remotePull(
    repo: string,
    opts: { remote?: string; branch?: string; mode?: PullMode; account_id?: string } = {},
  ): Promise<PullActionResponse> {
    if (this.mode === 'demo') {
      return demoBackend.pull(opts.mode ?? 'fast_forward_if_possible', opts.remote || 'origin');
    }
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
    if (this.mode === 'demo') {
      try {
        await demoBackend.push(opts);
        return;
      } catch (e) {
        const err = e as Error & { status?: number; code?: string; push_rejected?: PushRejectedInfo };
        throw new ApiError(err.message, err.status ?? 409, undefined, err.code, err.push_rejected);
      }
    }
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
    if (this.mode === 'demo') {
      return demoBackend.pullAndPush(
        opts.mode ?? 'fast_forward_if_possible',
        opts.remote || 'origin',
        opts.branch,
      );
    }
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
    if (this.mode === 'demo') {
      demoBackend.remotes.push({ name, fetch_url: url, push_url: url, provider: 'generic' });
      return;
    }
    await this.request('/api/v1/git/remote/add', {
      method: 'POST',
      body: JSON.stringify({ repo, name, url }),
    });
  }

  async remoteRemove(repo: string, name: string): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.remotes = demoBackend.remotes.filter((r) => r.name !== name);
      return;
    }
    await this.request('/api/v1/git/remote/remove', {
      method: 'POST',
      body: JSON.stringify({ repo, name }),
    });
  }

  // --- Security Center ---

  async getSecurityStatus(): Promise<SecurityStatusResponse> {
    if (this.mode === 'demo') return demoBackend.securityStatus();
    return this.request<SecurityStatusResponse>('/api/v1/security/status');
  }

  async initVault(master_password: string, use_os_keyring = true): Promise<SecurityStatusResponse> {
    if (this.mode === 'demo') return demoBackend.initVault(master_password);
    return this.request<SecurityStatusResponse>('/api/v1/security/vault/init', {
      method: 'POST',
      body: JSON.stringify({ master_password, password: master_password, use_os_keyring }),
    });
  }

  async unlockVault(master_password: string): Promise<SecurityStatusResponse> {
    if (this.mode === 'demo') return demoBackend.unlockVault(master_password);
    return this.request<SecurityStatusResponse>('/api/v1/security/vault/unlock', {
      method: 'POST',
      body: JSON.stringify({ master_password, password: master_password }),
    });
  }

  async lockVault(): Promise<SecurityStatusResponse> {
    if (this.mode === 'demo') return demoBackend.lockVault();
    return this.request<SecurityStatusResponse>('/api/v1/security/vault/lock', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async scanStaged(repo: string): Promise<SecretFinding[]> {
    if (this.mode === 'demo') return demoBackend.scanStaged();
    const res = await this.request<{ findings: SecretFinding[] } | SecretFinding[]>(
      '/api/v1/security/scan-staged',
      { method: 'POST', body: JSON.stringify({ repo }) },
    );
    return Array.isArray(res) ? res : res.findings ?? [];
  }

  async scanText(text: string): Promise<SecretFinding[]> {
    if (this.mode === 'demo') return scanTextForSecrets(text, 'inline-input');
    const res = await this.request<{ findings: SecretFinding[] } | SecretFinding[]>(
      '/api/v1/security/scan-text',
      { method: 'POST', body: JSON.stringify({ text }) },
    );
    return Array.isArray(res) ? res : res.findings ?? [];
  }

  async listSshKeys(): Promise<SshKeyItem[]> {
    if (this.mode === 'demo') return demoBackend.sshKeys;
    const res = await this.request<{ keys: SshKeyItem[] } | SshKeyItem[]>('/api/v1/security/ssh/keys');
    return Array.isArray(res) ? res : res.keys ?? [];
  }

  async generateSshKey(name: string, comment: string, passphrase?: string): Promise<SshKeyItem> {
    if (this.mode === 'demo') return demoBackend.generateSshKey(name, comment);
    return this.request<SshKeyItem>('/api/v1/security/ssh/generate', {
      method: 'POST',
      body: JSON.stringify({ name, comment, passphrase }),
    });
  }

  async testSshHost(host: string): Promise<{ success: boolean; output: string }> {
    if (this.mode === 'demo') {
      return {
        success: true,
        output: `Hi DuyDev1205! You've successfully authenticated against ${host}, but GitHub/GitLab does not provide shell access.`,
      };
    }
    return this.request<{ success: boolean; output: string }>('/api/v1/security/ssh/test', {
      method: 'POST',
      body: JSON.stringify({ host }),
    });
  }

  async listGpgKeys(): Promise<GpgKeyItem[]> {
    if (this.mode === 'demo') return demoBackend.gpgKeys;
    const res = await this.request<{ keys: GpgKeyItem[] } | GpgKeyItem[]>('/api/v1/security/gpg/keys');
    return Array.isArray(res) ? res : res.keys ?? [];
  }

  async configureGpg(repo: string, key_id: string, enabled: boolean, global = false): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.gpgKeyId = key_id;
      demoBackend.gpgSigningEnabled = enabled;
      return;
    }
    await this.request('/api/v1/security/gpg/configure', {
      method: 'POST',
      body: JSON.stringify({ repo, key_id, enabled, global }),
    });
  }

  async getAuditLog(limit = 100): Promise<AuditLogResponse> {
    if (this.mode === 'demo') return demoBackend.auditLog();
    return this.request<AuditLogResponse>(`/api/v1/security/audit?limit=${limit}`);
  }

  // --- Providers Hub ---

  async listAccounts(): Promise<ProviderAccount[]> {
    if (this.mode === 'demo') return demoBackend.accounts;
    const res = await this.request<{ accounts: ProviderAccount[] } | ProviderAccount[]>(
      '/api/v1/providers/accounts',
    );
    return Array.isArray(res) ? res : res.accounts ?? [];
  }

  async connectPat(req: {
    kind: ProviderKind;
    token: string;
    label?: string;
    base_url?: string;
  }): Promise<ProviderAccount> {
    if (this.mode === 'demo') return demoBackend.connectPat(req);
    return this.request<ProviderAccount>('/api/v1/providers/connect/pat', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async startGithubDeviceFlow(client_id: string, base_url?: string): Promise<DeviceCodeStart> {
    if (this.mode === 'demo') {
      return {
        device_code: 'demo_device_code',
        user_code: 'GTTD-9420',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      };
    }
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
    if (this.mode === 'demo') {
      return { status: 'authorized', account: demoBackend.accounts[0] };
    }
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
    if (this.mode === 'demo') {
      return {
        authorize_url: `${base_url || 'https://gitlab.com'}/oauth/authorize?client_id=${encodeURIComponent(client_id)}&response_type=code`,
        state: 'demo_pkce_state',
        redirect_uri,
      };
    }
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
    if (this.mode === 'demo') return demoBackend.accounts[1];
    return this.request<ProviderAccount>('/api/v1/providers/connect/gitlab-pkce/exchange', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async disconnectAccount(accountId: string): Promise<void> {
    if (this.mode === 'demo') {
      demoBackend.accounts = demoBackend.accounts.filter((a) => a.id !== accountId);
      return;
    }
    await this.request(`/api/v1/providers/accounts/${encodeURIComponent(accountId)}`, {
      method: 'DELETE',
    });
  }

  async listRemoteRepos(accountId: string, search?: string): Promise<RemoteRepo[]> {
    if (this.mode === 'demo') return demoBackend.listRepos(accountId, search);
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    const res = await this.request<{ repos: RemoteRepo[] } | RemoteRepo[]>(
      `/api/v1/providers/${encodeURIComponent(accountId)}/repos${qs}`,
    );
    return Array.isArray(res) ? res : res.repos ?? [];
  }

  async listPullRequests(accountId: string, repoFullName: string): Promise<PullRequest[]> {
    if (this.mode === 'demo') return demoBackend.listPulls(accountId);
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
    if (this.mode === 'demo') {
      const pr: PullRequest = {
        id: Date.now(),
        number: demoBackend.demoPullRequests.length + 43,
        title: req.title,
        body: req.body,
        state: 'open',
        author: 'DuyDev1205',
        source_branch: req.head,
        target_branch: req.base,
        repo_full_name: req.repo,
        html_url: `https://github.com/${req.repo}/pull/43`,
        created_at: new Date().toISOString(),
        ci_status: 'pending',
        draft: req.draft,
      };
      demoBackend.demoPullRequests.unshift(pr);
      return pr;
    }
    return this.request<PullRequest>(`/api/v1/providers/${encodeURIComponent(accountId)}/pulls`, {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async mergePullRequest(
    accountId: string,
    req: { repo: string; number: number; method: 'merge' | 'squash' | 'rebase' },
  ): Promise<void> {
    if (this.mode === 'demo') {
      const pr = demoBackend.demoPullRequests.find((p) => p.number === req.number);
      if (pr) pr.state = 'merged';
      return;
    }
    await this.request(`/api/v1/providers/${encodeURIComponent(accountId)}/pulls/merge`, {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async listIssues(accountId: string, repoFullName: string): Promise<IssueItem[]> {
    if (this.mode === 'demo') return demoBackend.listIssues();
    const res = await this.request<{ issues: IssueItem[] } | IssueItem[]>(
      `/api/v1/providers/${encodeURIComponent(accountId)}/issues?repo=${encodeURIComponent(repoFullName)}`,
    );
    return Array.isArray(res) ? res : res.issues ?? [];
  }

  async listCiChecks(accountId: string, repoFullName: string, gitRef: string): Promise<CiCheck[]> {
    if (this.mode === 'demo') return demoBackend.listCi();
    const qs = new URLSearchParams({ repo: repoFullName, ref: gitRef });
    const res = await this.request<{ checks: CiCheck[] } | CiCheck[]>(
      `/api/v1/providers/${encodeURIComponent(accountId)}/ci?${qs.toString()}`,
    );
    return Array.isArray(res) ? res : res.checks ?? [];
  }

  async uploadSshKey(accountId: string, title: string, key: string): Promise<void> {
    if (this.mode === 'demo') {
      await demoBackend.appendAudit('provider.ssh_upload', 'user', title, 'success', 'Uploaded SSH key in demo mode');
      return;
    }
    await this.request(`/api/v1/providers/${encodeURIComponent(accountId)}/ssh-keys`, {
      method: 'POST',
      body: JSON.stringify({ title, key }),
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

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n.replace(/[^0-9].*$/, ''), 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n.replace(/[^0-9].*$/, ''), 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}
