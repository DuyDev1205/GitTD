import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  GitPullRequest,
  Key,
  Lock,
  Plus,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  CiCheck,
  DeviceCodeStart,
  IssueItem,
  PkceStart,
  ProviderAccount,
  ProviderKind,
  PullRequest,
  RemoteRepo,
  SshKeyItem,
} from '../types/api';
import { ProviderGlyph } from './Logo';

interface IntegrationsHubProps {
  accounts: ProviderAccount[];
  localBranches: string[];
  headBranch: string | null;
  sshKeys: SshKeyItem[];
  initialTab?: 'accounts' | 'repos' | 'pulls' | 'ci';
  onClose: () => void;
  onAccountsChanged: () => Promise<void>;
  onPullsChanged: (pulls: PullRequest[]) => void;
  onCloneRequest: (url: string, accountId: string, name: string) => void;
}

export function IntegrationsHub({
  accounts,
  localBranches,
  headBranch,
  sshKeys,
  initialTab = 'accounts',
  onClose,
  onAccountsChanged,
  onPullsChanged,
  onCloneRequest,
}: IntegrationsHubProps) {
  const [tab, setTab] = useState<'accounts' | 'repos' | 'pulls' | 'ci'>(initialTab);
  const [selectedAccountId, setSelectedAccountId] = useState<string>(accounts[0]?.id ?? '');

  // Connect form
  const [kind, setKind] = useState<ProviderKind>('github');
  const [authMode, setAuthMode] = useState<'pat' | 'device' | 'pkce'>('pat');
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [token, setToken] = useState('');
  const [clientId, setClientId] = useState('');
  const [deviceStart, setDeviceStart] = useState<DeviceCodeStart | null>(null);
  const [pkceStart, setPkceStart] = useState<PkceStart | null>(null);
  const [pkceCode, setPkceCode] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Remote data
  const [repoSearch, setRepoSearch] = useState('');
  const [repos, setRepos] = useState<RemoteRepo[]>([]);
  const [activeRepoName, setActiveRepoName] = useState('DuyDev1205/GitTD');
  const [pulls, setPulls] = useState<PullRequest[]>([]);
  const [issues, setIssues] = useState<IssueItem[]>([]);
  const [ciChecks, setCiChecks] = useState<CiCheck[]>([]);
  const [loadingRemote, setLoadingRemote] = useState(false);

  // Create PR modal inline
  const [showCreatePr, setShowCreatePr] = useState(false);
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [prHead, setPrHead] = useState(headBranch || localBranches[0] || 'feat/svg-commit-graph');
  const [prBase, setPrBase] = useState('main');

  // Upload SSH key
  const [sshUploadMsg, setSshUploadMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedAccountId && accounts[0]) {
      setSelectedAccountId(accounts[0].id);
    }
  }, [accounts, selectedAccountId]);

  const loadAccountData = async (accId: string) => {
    if (!accId) return;
    setLoadingRemote(true);
    try {
      const [r, p, iss, ci] = await Promise.all([
        api.listRemoteRepos(accId, repoSearch),
        api.listPullRequests(accId, activeRepoName),
        api.listIssues(accId, activeRepoName),
        api.listCiChecks(accId, activeRepoName, headBranch || 'main'),
      ]);
      setRepos(r);
      setPulls(p);
      onPullsChanged(p);
      setIssues(iss);
      setCiChecks(ci);
    } catch {
      // ignore offline/rate errors gracefully
    } finally {
      setLoadingRemote(false);
    }
  };

  useEffect(() => {
    if (selectedAccountId && tab !== 'accounts') {
      loadAccountData(selectedAccountId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAccountId, tab]);

  const handleConnectPat = async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const acc = await api.connectPat({
        kind,
        token,
        label: label.trim() || undefined,
        base_url: baseUrl.trim() || undefined,
      });
      setToken('');
      setLabel('');
      await onAccountsChanged();
      setSelectedAccountId(acc.id);
      setTab('repos');
    } catch (e) {
      setAuthError(e instanceof Error ? e.message : 'Connection failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleStartDevice = async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await api.startGithubDeviceFlow(clientId.trim() || 'Iv1.gittd_demo', baseUrl.trim() || undefined);
      setDeviceStart(res);
    } catch (e) {
      setAuthError(e instanceof Error ? e.message : 'Device flow failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handlePollDevice = async () => {
    if (!deviceStart) return;
    setAuthBusy(true);
    try {
      const res = await api.pollGithubDeviceFlow(
        clientId.trim() || 'Iv1.gittd_demo',
        deviceStart.device_code,
        baseUrl.trim() || undefined,
        label.trim() || undefined,
      );
      if (res.status === 'authorized') {
        setDeviceStart(null);
        await onAccountsChanged();
      } else {
        setAuthError(`OAuth status: ${res.status}`);
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleStartPkce = async () => {
    setAuthError(null);
    const redirect = `${window.location.origin}/oauth/callback`;
    const res = await api.startGitlabPkce(clientId.trim() || 'gittd-gitlab-client', redirect, baseUrl.trim() || undefined);
    setPkceStart(res);
  };

  const handleExchangePkce = async () => {
    if (!pkceStart || !pkceCode.trim()) return;
    setAuthBusy(true);
    try {
      await api.exchangeGitlabPkce({
        client_id: clientId.trim() || 'gittd-gitlab-client',
        code: pkceCode.trim(),
        state: pkceStart.state,
        redirect_uri: pkceStart.redirect_uri || `${window.location.origin}/oauth/callback`,
        base_url: baseUrl.trim() || undefined,
        label: label.trim() || undefined,
      });
      setPkceStart(null);
      setPkceCode('');
      await onAccountsChanged();
    } catch (e) {
      setAuthError(e instanceof Error ? e.message : 'PKCE exchange failed');
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[85vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden">
        {/* Header */}
        <div className="h-12 px-4 bg-card border-b border-subtle flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <span className="font-bold text-sm text-primary">Integrations Hub</span>
            <div className="flex items-center gap-1 bg-canvas border border-subtle rounded-lg p-0.5 text-xs">
              {(
                [
                  ['accounts', `Accounts (${accounts.length})`],
                  ['repos', 'Repositories'],
                  ['pulls', `Pull / Merge Requests (${pulls.length})`],
                  ['ci', 'Issues & CI'],
                ] as const
              ).map(([id, title]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                    tab === id ? 'bg-card text-cyan-300' : 'text-secondary hover:text-primary'
                  }`}
                >
                  {title}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {accounts.length > 0 && (
              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="px-2.5 py-1 rounded-md bg-input border border-subtle text-xs text-primary"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.label} (@{acc.username})
                  </option>
                ))}
              </select>
            )}
            <button type="button" onClick={onClose} className="p-1.5 rounded hover:bg-hover text-secondary cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 bg-canvas">
          {tab === 'accounts' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Connected Accounts */}
              <div className="rounded-xl bg-panel border border-subtle p-4 space-y-3">
                <div className="text-xs font-bold uppercase tracking-wider text-secondary">
                  Connected Git Providers
                </div>
                {accounts.length === 0 ? (
                  <div className="p-6 text-center text-xs text-muted border border-dashed border-subtle rounded-lg">
                    No accounts connected yet. Connect GitHub, GitLab, or Bitbucket on the right.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {accounts.map((acc) => (
                      <div
                        key={acc.id}
                        className="p-3 rounded-lg bg-card border border-subtle flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-panel border border-subtle flex items-center justify-center shrink-0">
                            <ProviderGlyph kind={acc.kind} className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-primary truncate">{acc.label}</div>
                            <div className="text-[11px] text-muted font-mono truncate">
                              @{acc.username} • {acc.host} • {acc.auth_method.toUpperCase()}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {sshKeys[0] && (
                            <button
                              type="button"
                              onClick={async () => {
                                await api.uploadSshKey(acc.id, sshKeys[0].name, sshKeys[0].public_key);
                                setSshUploadMsg(`Uploaded ${sshKeys[0].name} to ${acc.host}`);
                              }}
                              title="Upload Ed25519 SSH key to provider"
                              className="px-2 py-1 rounded bg-panel border border-subtle hover:border-cyan-500/50 text-[11px] text-cyan-300 flex items-center gap-1 cursor-pointer"
                            >
                              <Key className="w-3 h-3" />
                              Push SSH
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={async () => {
                              await api.disconnectAccount(acc.id);
                              await onAccountsChanged();
                            }}
                            className="p-1.5 rounded hover:bg-rose-500/15 text-muted hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {sshUploadMsg && (
                  <div className="p-2 rounded bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-300">
                    {sshUploadMsg}
                  </div>
                )}
              </div>

              {/* Add New Account */}
              <div className="rounded-xl bg-panel border border-subtle p-4 space-y-3">
                <div className="text-xs font-bold uppercase tracking-wider text-secondary">
                  Connect New Account
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  {(['github', 'gitlab', 'bitbucket'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => {
                        setKind(p);
                        setAuthMode('pat');
                      }}
                      className={`py-2 px-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 capitalize cursor-pointer ${
                        kind === p
                          ? 'bg-card border-cyan-500 text-primary'
                          : 'bg-input border-subtle text-secondary hover:text-primary'
                      }`}
                    >
                      <ProviderGlyph kind={p} className="w-3.5 h-3.5" />
                      {p}
                    </button>
                  ))}
                </div>

                <div className="flex gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setAuthMode('pat')}
                    className={`px-2.5 py-1 rounded border cursor-pointer ${
                      authMode === 'pat'
                        ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                        : 'bg-card border-subtle text-secondary'
                    }`}
                  >
                    Personal Access Token
                  </button>
                  {kind === 'github' && (
                    <button
                      type="button"
                      onClick={() => setAuthMode('device')}
                      className={`px-2.5 py-1 rounded border cursor-pointer ${
                        authMode === 'device'
                          ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
                          : 'bg-card border-subtle text-secondary'
                      }`}
                    >
                      OAuth Device Flow
                    </button>
                  )}
                  {kind === 'gitlab' && (
                    <button
                      type="button"
                      onClick={() => setAuthMode('pkce')}
                      className={`px-2.5 py-1 rounded border cursor-pointer ${
                        authMode === 'pkce'
                          ? 'bg-violet-500/15 border-violet-500/50 text-violet-300'
                          : 'bg-card border-subtle text-secondary'
                      }`}
                    >
                      OAuth PKCE S256
                    </button>
                  )}
                </div>

                <div className="space-y-2">
                  <input
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="Account label (e.g. Work GitHub Enterprise)"
                    className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs text-primary"
                  />
                  <input
                    type="text"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder={
                      kind === 'github'
                        ? 'Custom API Base URL (optional, for GH Enterprise)'
                        : kind === 'gitlab'
                          ? 'Self-hosted GitLab URL (optional, default https://gitlab.com)'
                          : 'Bitbucket API Base URL (optional)'
                    }
                    className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs text-primary font-mono"
                  />

                  {authMode === 'pat' && (
                    <>
                      <input
                        type="password"
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        placeholder={`Paste ${kind} Personal Access Token (stored encrypted in Vault)`}
                        className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs text-primary font-mono"
                      />
                      <button
                        type="button"
                        disabled={authBusy || !token.trim()}
                        onClick={handleConnectPat}
                        className="w-full py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-bold text-xs cursor-pointer"
                      >
                        {authBusy ? 'Verifying Token...' : 'Verify & Connect Account'}
                      </button>
                    </>
                  )}

                  {authMode === 'device' && (
                    <div className="space-y-2 p-3 rounded-lg bg-card border border-subtle">
                      <input
                        type="text"
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                        placeholder="GitHub OAuth App Client ID"
                        className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
                      />
                      {!deviceStart ? (
                        <button
                          type="button"
                          onClick={handleStartDevice}
                          className="w-full py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs cursor-pointer"
                        >
                          Start GitHub Device Flow
                        </button>
                      ) : (
                        <div className="space-y-2 text-xs">
                          <div className="p-2 rounded bg-input border border-cyan-500/40 text-center">
                            <div className="text-muted text-[11px]">Enter code at {deviceStart.verification_uri}</div>
                            <div className="text-lg font-mono font-bold text-cyan-300 tracking-widest mt-1">
                              {deviceStart.user_code}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={handlePollDevice}
                            className="w-full py-1.5 rounded bg-emerald-500 text-slate-950 font-bold cursor-pointer"
                          >
                            Complete Device Authorization
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {authMode === 'pkce' && (
                    <div className="space-y-2 p-3 rounded-lg bg-card border border-subtle">
                      <input
                        type="text"
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                        placeholder="GitLab OAuth Application ID"
                        className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
                      />
                      {!pkceStart ? (
                        <button
                          type="button"
                          onClick={handleStartPkce}
                          className="w-full py-2 rounded-md bg-violet-500 hover:bg-violet-400 text-white font-bold text-xs cursor-pointer"
                        >
                          Generate PKCE S256 Authorize Link
                        </button>
                      ) : (
                        <div className="space-y-2 text-xs">
                          <a
                            href={pkceStart.authorize_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                          >
                            Open GitLab Authorize URL <ExternalLink className="w-3 h-3" />
                          </a>
                          <input
                            type="text"
                            value={pkceCode}
                            onChange={(e) => setPkceCode(e.target.value)}
                            placeholder="Paste returned authorization code"
                            className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
                          />
                          <button
                            type="button"
                            onClick={handleExchangePkce}
                            className="w-full py-1.5 rounded bg-emerald-500 text-slate-950 font-bold cursor-pointer"
                          >
                            Exchange Code for Token
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {authError && (
                    <div className="p-2 rounded bg-rose-500/15 border border-rose-500/40 text-xs text-rose-300">
                      {authError}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'repos' && (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={repoSearch}
                    onChange={(e) => setRepoSearch(e.target.value)}
                    placeholder="Search remote repositories..."
                    className="w-full pl-9 pr-3 py-1.5 rounded-md bg-input border border-subtle text-xs text-primary"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => loadAccountData(selectedAccountId)}
                  className="px-3 py-1.5 rounded-md bg-card border border-subtle hover:border-cyan-500/50 text-xs text-primary cursor-pointer"
                >
                  Refresh
                </button>
              </div>

              {loadingRemote ? (
                <div className="py-12 text-center text-xs text-muted">Loading repositories...</div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {repos.map((repo) => (
                    <div
                      key={repo.id}
                      className="p-3.5 rounded-xl bg-panel border border-subtle hover:border-strong flex flex-col justify-between gap-3"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-sm text-primary truncate flex items-center gap-1.5">
                            {repo.private && <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
                            {repo.full_name}
                          </span>
                          {repo.language && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-card border border-subtle text-cyan-300">
                              {repo.language}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-secondary mt-1 line-clamp-2">
                          {repo.description || 'No description'}
                        </p>
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-subtle">
                        <span className="text-[11px] font-mono text-muted">
                          branch: {repo.default_branch}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveRepoName(repo.full_name);
                              setTab('pulls');
                            }}
                            className="px-2.5 py-1 rounded bg-card border border-subtle hover:border-violet-500/50 text-[11px] text-violet-300 cursor-pointer"
                          >
                            PRs
                          </button>
                          <button
                            type="button"
                            onClick={() => onCloneRequest(repo.clone_url, selectedAccountId, repo.name)}
                            className="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            1-Click Clone
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'pulls' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <input
                  type="text"
                  value={activeRepoName}
                  onChange={(e) => setActiveRepoName(e.target.value)}
                  placeholder="owner/repo"
                  className="px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary w-64"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => loadAccountData(selectedAccountId)}
                    className="px-3 py-1.5 rounded-md bg-card border border-subtle text-xs text-secondary hover:text-primary cursor-pointer"
                  >
                    Reload
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreatePr((v) => !v)}
                    className="px-3 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    New PR / MR
                  </button>
                </div>
              </div>

              {showCreatePr && (
                <div className="p-4 rounded-xl bg-panel border border-emerald-500/40 space-y-2.5">
                  <div className="text-xs font-bold text-emerald-300">Create Pull / Merge Request</div>
                  <input
                    type="text"
                    value={prTitle}
                    onChange={(e) => setPrTitle(e.target.value)}
                    placeholder="PR / MR Title"
                    className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs text-primary"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={prHead}
                      onChange={(e) => setPrHead(e.target.value)}
                      placeholder="Source branch"
                      className="px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
                    />
                    <input
                      type="text"
                      value={prBase}
                      onChange={(e) => setPrBase(e.target.value)}
                      placeholder="Target branch"
                      className="px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
                    />
                  </div>
                  <textarea
                    value={prBody}
                    onChange={(e) => setPrBody(e.target.value)}
                    rows={2}
                    placeholder="Description..."
                    className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs text-primary"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCreatePr(false)}
                      className="px-3 py-1 rounded bg-card border border-subtle text-xs text-secondary cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!prTitle.trim()}
                      onClick={async () => {
                        await api.createPullRequest(selectedAccountId, {
                          repo: activeRepoName,
                          title: prTitle,
                          body: prBody,
                          head: prHead,
                          base: prBase,
                        });
                        setPrTitle('');
                        setPrBody('');
                        setShowCreatePr(false);
                        await loadAccountData(selectedAccountId);
                      }}
                      className="px-3 py-1 rounded bg-emerald-500 text-slate-950 font-bold text-xs cursor-pointer"
                    >
                      Submit PR
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {pulls.map((pr) => (
                  <div
                    key={pr.id}
                    className="p-3.5 rounded-xl bg-panel border border-subtle flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <GitPullRequest className="w-4 h-4 text-violet-400 shrink-0" />
                        <span className="font-mono text-xs text-violet-300">#{pr.number}</span>
                        <span className="font-semibold text-sm text-primary truncate">{pr.title}</span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded uppercase font-bold ${
                            pr.state === 'merged'
                              ? 'bg-violet-500/20 text-violet-300'
                              : 'bg-emerald-500/20 text-emerald-300'
                          }`}
                        >
                          {pr.state}
                        </span>
                      </div>
                      <div className="text-[11px] text-muted font-mono">
                        {pr.source_branch} → {pr.target_branch} • by {pr.author}
                      </div>
                    </div>
                    {pr.state !== 'merged' && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            await api.mergePullRequest(selectedAccountId, {
                              repo: activeRepoName,
                              number: pr.number,
                              method: 'squash',
                            });
                            await loadAccountData(selectedAccountId);
                          }}
                          className="px-2.5 py-1 rounded bg-violet-500/20 border border-violet-500/40 text-violet-200 hover:bg-violet-500/30 text-xs font-semibold cursor-pointer"
                        >
                          Squash & Merge
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'ci' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-xl bg-panel border border-subtle p-4 space-y-2.5">
                <div className="text-xs font-bold uppercase tracking-wider text-secondary">
                  CI Pipelines & Check Runs
                </div>
                {ciChecks.map((check) => (
                  <div key={check.id} className="p-2.5 rounded-lg bg-card border border-subtle flex items-center justify-between">
                    <div className="flex items-center gap-2 min-w-0">
                      {check.conclusion === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : check.conclusion === 'failure' ? (
                        <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                      ) : (
                        <Clock className="w-4 h-4 text-amber-400 animate-pulse shrink-0" />
                      )}
                      <span className="text-xs font-medium text-primary truncate">{check.name}</span>
                    </div>
                    <span className="text-[10px] font-mono text-muted uppercase">
                      {check.conclusion || check.status}
                    </span>
                  </div>
                ))}
              </div>

              <div className="rounded-xl bg-panel border border-subtle p-4 space-y-2.5">
                <div className="text-xs font-bold uppercase tracking-wider text-secondary">
                  Repository Issues ({issues.length})
                </div>
                {issues.map((issue) => (
                  <div key={issue.id} className="p-2.5 rounded-lg bg-card border border-subtle space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-primary truncate">
                        #{issue.number} {issue.title}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 uppercase">
                        {issue.state}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {issue.labels.map((lbl) => (
                        <span key={lbl} className="text-[10px] px-1.5 py-0.2 rounded bg-panel border border-subtle text-cyan-300">
                          {lbl}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
