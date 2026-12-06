import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  KeyRound,
  Keyboard,
  Lock,
  Palette,
  Plug,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  DeviceCodeStart,
  GitConfigResponse,
  GitConfigScope,
  PkceStart,
  ProviderAccount,
  ProviderKind,
  PullMode,
  RepoSummary,
  RepoSwitchModifier,
  SecurityStatusResponse,
  ShortcutPrefs,
  SshKeyItem,
  ThemeName,
  UpdateCheckResponse,
} from '../types/api';
import { ProviderGlyph } from './Logo';

export type SettingsTab = 'general' | 'gitconfig' | 'connect' | 'shortcuts' | 'security';

interface SettingsModalProps {
  initialTab?: SettingsTab;
  theme: ThemeName;
  onChangeTheme: (theme: ThemeName) => void;
  pullMode: PullMode;
  onChangePullMode: (mode: PullMode) => void;
  defaultCloneDir: string;
  onChangeDefaultCloneDir: (dir: string) => void;
  autoCheckUpdates: boolean;
  onChangeAutoCheckUpdates: (enabled: boolean) => void;
  shortcutPrefs: ShortcutPrefs;
  onChangeShortcutPrefs: (prefs: ShortcutPrefs) => void;
  repos: RepoSummary[];
  activeRepo: string | null;
  onReorderRepos: (paths: string[]) => Promise<void>;
  accounts: ProviderAccount[];
  sshKeys: SshKeyItem[];
  securityStatus: SecurityStatusResponse | null;
  secretFindingsCount: number;
  appVersion: string;
  updateInfo: UpdateCheckResponse | null;
  checkingUpdates: boolean;
  onAccountsChanged: () => Promise<void>;
  onSecurityChanged: () => Promise<void>;
  onOpenIntegrations: (tab: 'accounts' | 'repos' | 'pulls' | 'ci') => void;
  onOpenSecurityCenter: () => void;
  onOpenUpdater: () => void;
  onNotify: (kind: 'success' | 'error' | 'info', message: string) => void;
  onClose: () => void;
}

type ProviderPreset = 'github' | 'github_enterprise' | 'gitlab' | 'gitlab_self_hosted' | 'bitbucket';

function presetToProviderKind(preset: ProviderPreset): ProviderKind {
  if (preset === 'github_enterprise') return 'github';
  if (preset === 'gitlab_self_hosted') return 'gitlab';
  return preset;
}

const THEME_CARDS: Array<{
  id: ThemeName;
  name: string;
  desc: string;
  swatches: [string, string, string];
}> = [
  {
    id: 'studio-dark',
    name: 'Studio Dark',
    desc: 'Linear-inspired cool graphite',
    swatches: ['#111216', '#17191e', '#5e6ad2'],
  },
  {
    id: 'zed-obsidian',
    name: 'Zed Obsidian',
    desc: 'Deep pitch-black OLED contrast',
    swatches: ['#090a0d', '#101218', '#38bdf8'],
  },
  {
    id: 'studio-light',
    name: 'Studio Light',
    desc: 'Crisp alabaster & hairline borders',
    swatches: ['#f9fafb', '#ffffff', '#4f46e5'],
  },
];

const MODIFIER_OPTIONS: Array<{ id: RepoSwitchModifier; label: string; example: string }> = [
  { id: 'ctrl', label: 'Ctrl + 1..9', example: 'Ctrl+1 (⌘1 on macOS)' },
  { id: 'alt', label: 'Alt + 1..9', example: 'Alt+1 .. Alt+9' },
  { id: 'ctrl+shift', label: 'Ctrl + Shift + 1..9', example: 'Ctrl+Shift+1 .. 9' },
];

export function SettingsModal({
  initialTab = 'general',
  theme,
  onChangeTheme,
  pullMode,
  onChangePullMode,
  defaultCloneDir,
  onChangeDefaultCloneDir,
  autoCheckUpdates,
  onChangeAutoCheckUpdates,
  shortcutPrefs,
  onChangeShortcutPrefs,
  repos,
  activeRepo,
  onReorderRepos,
  accounts,
  sshKeys,
  securityStatus,
  secretFindingsCount,
  appVersion,
  updateInfo,
  checkingUpdates,
  onAccountsChanged,
  onSecurityChanged,
  onOpenIntegrations,
  onOpenSecurityCenter,
  onOpenUpdater,
  onNotify,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  // --- Git Config State ---
  const [configScope, setConfigScope] = useState<GitConfigScope>(activeRepo ? 'local' : 'global');
  const [gitConfig, setGitConfig] = useState<GitConfigResponse | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [configFilter, setConfigFilter] = useState('');

  // Editable Git Config form fields
  const [userName, setUserName] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [defaultBranch, setDefaultBranch] = useState('');
  const [pullFf, setPullFf] = useState('');
  const [pullRebase, setPullRebase] = useState('');
  const [fetchPrune, setFetchPrune] = useState('');
  const [pushAutoSetupRemote, setPushAutoSetupRemote] = useState('');
  const [coreAutocrlf, setCoreAutocrlf] = useState('');
  const [mergeConflictStyle, setMergeConflictStyle] = useState('');
  const [commitGpgsign, setCommitGpgsign] = useState('');
  const [userSigningkey, setUserSigningkey] = useState('');

  // --- Connect State ---
  const [providerPreset, setProviderPreset] = useState<ProviderPreset>('github');
  const [authMode, setAuthMode] = useState<'pat' | 'device' | 'pkce'>('pat');
  const [connLabel, setConnLabel] = useState('');
  const [connBaseUrl, setConnBaseUrl] = useState('');
  const [connToken, setConnToken] = useState('');
  const [connClientId, setConnClientId] = useState('');
  const [deviceStart, setDeviceStart] = useState<DeviceCodeStart | null>(null);
  const [pkceStart, setPkceStart] = useState<PkceStart | null>(null);
  const [pkceCode, setPkceCode] = useState('');
  const [connBusy, setConnBusy] = useState(false);
  const [connError, setConnError] = useState<string | null>(null);
  const [auditChainValid, setAuditChainValid] = useState<boolean | null>(null);

  // Quick SSH state
  const [sshName, setSshName] = useState('id_ed25519_gittd');
  const [sshComment, setSshComment] = useState('');
  const [sshTestingHost, setSshTestingHost] = useState<string | null>(null);
  const [sshTestResult, setSshTestResult] = useState<{ success: boolean; output: string } | null>(null);
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);

  // Reorder busy state
  const [reordering, setReordering] = useState(false);

  const loadGitConfig = useCallback(
    async (scope: GitConfigScope) => {
      if (scope === 'local' && !activeRepo) return;
      setLoadingConfig(true);
      setConfigError(null);
      try {
        const res = await api.getGitConfig(scope, scope === 'local' ? activeRepo ?? undefined : undefined);
        setGitConfig(res);
        setUserName(res.user_name ?? '');
        setUserEmail(res.user_email ?? '');
        setDefaultBranch(res.default_branch ?? '');
        setPullFf(res.pull_ff ?? '');
        setPullRebase(res.pull_rebase ?? '');
        setFetchPrune(res.fetch_prune ?? '');
        setPushAutoSetupRemote(res.push_auto_setup_remote ?? '');
        setCoreAutocrlf(res.core_autocrlf ?? '');
        setMergeConflictStyle(res.merge_conflict_style ?? '');
        setCommitGpgsign(res.commit_gpgsign ?? '');
        setUserSigningkey(res.user_signingkey ?? '');
      } catch (e) {
        setConfigError(e instanceof Error ? e.message : 'Failed to load git config');
      } finally {
        setLoadingConfig(false);
      }
    },
    [activeRepo],
  );

  useEffect(() => {
    if (tab === 'gitconfig') {
      if (configScope === 'local' && !activeRepo) {
        setConfigScope('global');
      } else {
        loadGitConfig(configScope);
      }
    } else if (tab === 'security') {
      api
        .getAuditLog(1)
        .then((res) => setAuditChainValid(res.chain_valid))
        .catch(() => setAuditChainValid(null));
    }
  }, [tab, configScope, activeRepo, loadGitConfig]);

  const handleSaveConfigKeys = async (updates: Array<[string, string]>, label: string) => {
    setSavingConfig(true);
    setConfigError(null);
    try {
      for (const [key, val] of updates) {
        await api.setGitConfig({
          scope: configScope,
          repo: configScope === 'local' ? activeRepo ?? undefined : undefined,
          key,
          value: val.trim() ? val.trim() : null,
        });
      }
      await loadGitConfig(configScope);
      onNotify('success', `Saved ${label} (${configScope})`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to save git config';
      setConfigError(msg);
      onNotify('error', msg);
    } finally {
      setSavingConfig(false);
    }
  };

  const filteredEntries = useMemo(() => {
    const entries = gitConfig?.entries ?? [];
    const q = configFilter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (entry) =>
        entry.key.toLowerCase().includes(q) || entry.value.toLowerCase().includes(q),
    );
  }, [gitConfig, configFilter]);

  const handlePickDefaultCloneDir = async () => {
    try {
      const picked = await api.pickFolder(defaultCloneDir || undefined);
      if (!picked.cancelled && picked.path) {
        onChangeDefaultCloneDir(picked.path);
        onNotify('success', `Default clone folder set to ${picked.path}`);
      }
    } catch (e) {
      onNotify('error', e instanceof Error ? e.message : 'Folder picker failed');
    }
  };

  const handleMoveRepoSlot = async (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= repos.length || reordering) return;
    const next = [...repos];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    setReordering(true);
    try {
      await onReorderRepos(next.map((r) => r.path));
    } finally {
      setReordering(false);
    }
  };

  const handleConnectPat = async () => {
    if (!connToken.trim()) return;
    setConnBusy(true);
    setConnError(null);
    const kind = presetToProviderKind(providerPreset);
    try {
      await api.connectPat({
        kind,
        token: connToken.trim(),
        label: connLabel.trim() || undefined,
        base_url: connBaseUrl.trim() || undefined,
      });
      setConnToken('');
      setConnLabel('');
      await onAccountsChanged();
      onNotify('success', `Connected ${kind} account`);
    } catch (e) {
      setConnError(e instanceof Error ? e.message : 'Connection failed');
    } finally {
      setConnBusy(false);
    }
  };

  const handleStartDeviceFlow = async () => {
    setConnBusy(true);
    setConnError(null);
    try {
      const res = await api.startGithubDeviceFlow(
        connClientId.trim() || 'Iv1.gittd_oauth',
        connBaseUrl.trim() || undefined,
      );
      setDeviceStart(res);
    } catch (e) {
      setConnError(e instanceof Error ? e.message : 'Failed to start device flow');
    } finally {
      setConnBusy(false);
    }
  };

  const handlePollDeviceFlow = async () => {
    if (!deviceStart) return;
    setConnBusy(true);
    setConnError(null);
    try {
      const res = await api.pollGithubDeviceFlow(
        connClientId.trim() || 'Iv1.gittd_oauth',
        deviceStart.device_code,
        connBaseUrl.trim() || undefined,
        connLabel.trim() || undefined,
      );
      if (res.status === 'authorized') {
        setDeviceStart(null);
        await onAccountsChanged();
        onNotify('success', 'Authorized GitHub account via OAuth Device Flow');
      } else {
        setConnError(`Status: ${res.status}`);
      }
    } catch (e) {
      setConnError(e instanceof Error ? e.message : 'Device polling failed');
    } finally {
      setConnBusy(false);
    }
  };

  const handleStartPkce = async () => {
    setConnError(null);
    try {
      const redirect = `${window.location.origin}/oauth/callback`;
      const res = await api.startGitlabPkce(
        connClientId.trim() || 'gittd-gitlab-client',
        redirect,
        connBaseUrl.trim() || undefined,
      );
      setPkceStart(res);
    } catch (e) {
      setConnError(e instanceof Error ? e.message : 'Failed to start GitLab PKCE');
    }
  };

  const handleExchangePkce = async () => {
    if (!pkceStart || !pkceCode.trim()) return;
    setConnBusy(true);
    setConnError(null);
    try {
      await api.exchangeGitlabPkce({
        client_id: connClientId.trim() || 'gittd-gitlab-client',
        code: pkceCode.trim(),
        state: pkceStart.state,
        redirect_uri: pkceStart.redirect_uri || `${window.location.origin}/oauth/callback`,
        base_url: connBaseUrl.trim() || undefined,
        label: connLabel.trim() || undefined,
      });
      setPkceStart(null);
      setPkceCode('');
      await onAccountsChanged();
      onNotify('success', 'Connected GitLab account via PKCE');
    } catch (e) {
      setConnError(e instanceof Error ? e.message : 'PKCE exchange failed');
    } finally {
      setConnBusy(false);
    }
  };

  const activeModLabel =
    shortcutPrefs.repoSwitchModifier === 'alt'
      ? 'Alt'
      : shortcutPrefs.repoSwitchModifier === 'ctrl+shift'
        ? 'Ctrl+Shift'
        : 'Ctrl';

  const navItems: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'general', label: 'General & Theme', icon: <Palette className="w-4 h-4" /> },
    { id: 'gitconfig', label: 'Git Config', icon: <Sliders className="w-4 h-4" /> },
    { id: 'connect', label: 'Connect', icon: <Plug className="w-4 h-4" /> },
    { id: 'shortcuts', label: 'Shortcuts & Tabs', icon: <Keyboard className="w-4 h-4" /> },
    { id: 'security', label: 'Security & Updates', icon: <ShieldCheck className="w-4 h-4" /> },
  ];

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        data-testid="settings-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[82vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden animate-modal-pop"
      >
        {/* Header */}
        <div className="h-12 px-4 bg-card border-b border-subtle flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Settings className="w-4 h-4 text-indigo-400" />
            <span className="font-semibold text-sm text-primary">Settings &amp; Preferences</span>
            <kbd className="px-1.5 py-0.5 rounded bg-canvas border border-subtle font-mono text-[10px] text-muted">
              Ctrl+,
            </kbd>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded hover:bg-hover text-secondary hover:text-primary cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 2-Pane Body */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Navigation */}
          <nav className="w-52 bg-panel border-r border-subtle p-2.5 space-y-1 shrink-0 overflow-y-auto">
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`settings-tab-${item.id}`}
                  onClick={() => setTab(item.id)}
                  className={`w-full px-3 py-2 rounded-lg flex items-center gap-2.5 text-xs font-medium transition cursor-pointer ${
                    active
                      ? 'bg-selected text-primary border border-strong'
                      : 'text-secondary hover:bg-hover hover:text-primary border border-transparent'
                  }`}
                >
                  <span className={active ? 'text-indigo-400' : 'text-muted'}>{item.icon}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Content Pane */}
          <div className="flex-1 bg-canvas overflow-y-auto p-6 space-y-6">
            {/* TAB 1: GENERAL & APPEARANCE */}
            {tab === 'general' && (
              <div className="space-y-6 max-w-2xl">
                <div>
                  <h2 className="text-sm font-semibold text-primary">Theme &amp; Appearance</h2>
                  <p className="text-xs text-muted mt-0.5">
                    Select your preferred studio canvas and border contrast.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
                    {THEME_CARDS.map((card) => {
                      const active = theme === card.id;
                      return (
                        <button
                          key={card.id}
                          type="button"
                          onClick={() => onChangeTheme(card.id)}
                          className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                            active
                              ? 'bg-card border-indigo-400/60 ring-1 ring-indigo-400/30'
                              : 'bg-panel border-subtle hover:border-strong'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-1">
                              {card.swatches.map((hex) => (
                                <span
                                  key={hex}
                                  style={{ backgroundColor: hex }}
                                  className="w-4 h-4 rounded-full border border-subtle"
                                />
                              ))}
                            </div>
                            {active && <Check className="w-3.5 h-3.5 text-indigo-400" />}
                          </div>
                          <div className="text-xs font-semibold text-primary">{card.name}</div>
                          <div className="text-[11px] text-muted mt-0.5">{card.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="pt-4 border-t border-subtle space-y-3">
                  <h3 className="text-sm font-semibold text-primary">Default Pull Behavior</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(
                      [
                        ['fast_forward_if_possible', 'Fast-Forward If Possible', '--ff (Recommended)'],
                        ['fast_forward_only', 'Fast-Forward Only', '--ff-only'],
                        ['rebase', 'Pull with Rebase', '--rebase'],
                      ] as const
                    ).map(([modeId, title, sub]) => (
                      <button
                        key={modeId}
                        type="button"
                        onClick={() => onChangePullMode(modeId)}
                        className={`p-2.5 rounded-lg border text-left transition cursor-pointer ${
                          pullMode === modeId
                            ? 'bg-card border-emerald-500/50 text-primary'
                            : 'bg-panel border-subtle text-secondary hover:border-strong'
                        }`}
                      >
                        <div className="text-xs font-medium">{title}</div>
                        <div className="text-[10.5px] font-mono text-muted mt-0.5">{sub}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pt-4 border-t border-subtle space-y-2.5">
                  <h3 className="text-sm font-semibold text-primary">Default Clone Folder</h3>
                  <p className="text-xs text-muted">
                    Pre-fills destination directory when cloning repositories.
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={defaultCloneDir}
                      onChange={(e) => onChangeDefaultCloneDir(e.target.value)}
                      placeholder="e.g. D:\GitLab or ~/Projects"
                      className="flex-1 px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary focus:border-strong focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handlePickDefaultCloneDir}
                      className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong text-xs font-medium text-primary flex items-center gap-1.5 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
                      Choose Folder...
                    </button>
                  </div>
                </div>

                <div className="pt-4 border-t border-subtle">
                  <label className="flex items-center justify-between p-3 rounded-xl bg-panel border border-subtle cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-primary">
                        Auto-check for Desktop updates on startup
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        Checks GitHub Releases silently when Git TD launches.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autoCheckUpdates}
                      onChange={(e) => onChangeAutoCheckUpdates(e.target.checked)}
                      className="accent-emerald-500 w-4 h-4 cursor-pointer"
                    />
                  </label>
                </div>
              </div>
            )}

            {/* TAB 2: GIT CONFIG */}
            {tab === 'gitconfig' && (
              <div className="space-y-5 max-w-3xl">
                <div className="flex items-center justify-between flex-wrap gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-primary">Git Configuration</h2>
                    <p className="text-xs text-muted mt-0.5">
                      Read and update Global (<span className="font-mono">~/.gitconfig</span>) or active repository settings.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="flex rounded-lg bg-panel border border-subtle p-0.5 text-xs">
                      <button
                        type="button"
                        data-testid="gitconfig-scope-global"
                        onClick={() => setConfigScope('global')}
                        className={`px-3 py-1 rounded-md font-medium transition cursor-pointer ${
                          configScope === 'global'
                            ? 'bg-card text-primary shadow-xs'
                            : 'text-secondary hover:text-primary'
                        }`}
                      >
                        Global (~/.gitconfig)
                      </button>
                      <button
                        type="button"
                        data-testid="gitconfig-scope-local"
                        disabled={!activeRepo}
                        onClick={() => setConfigScope('local')}
                        className={`px-3 py-1 rounded-md font-medium transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                          configScope === 'local'
                            ? 'bg-card text-emerald-300 shadow-xs'
                            : 'text-secondary hover:text-primary'
                        }`}
                      >
                        Repository (.git/config)
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => loadGitConfig(configScope)}
                      title="Reload git config"
                      className="p-1.5 rounded-lg bg-panel border border-subtle hover:border-strong text-secondary hover:text-primary cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingConfig ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                </div>

                {configScope === 'local' && activeRepo && (
                  <div className="px-3 py-1.5 rounded-lg bg-panel border border-subtle text-[11px] font-mono text-secondary truncate">
                    Repository: {activeRepo}
                  </div>
                )}

                {configError && (
                  <div className="px-3 py-2 rounded-lg bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">
                    {configError}
                  </div>
                )}

                {/* Identity Section */}
                <div className="p-4 rounded-xl bg-panel border border-subtle space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-secondary">
                      Author Identity
                    </h3>
                    <button
                      type="button"
                      data-testid="gitconfig-save-identity"
                      disabled={savingConfig || loadingConfig}
                      onClick={() =>
                        handleSaveConfigKeys(
                          [
                            ['user.name', userName],
                            ['user.email', userEmail],
                          ],
                          'identity',
                        )
                      }
                      className="px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
                    >
                      Save Identity
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">user.name</span>
                      <input
                        type="text"
                        data-testid="gitconfig-user-name"
                        value={userName}
                        onChange={(e) => setUserName(e.target.value)}
                        placeholder="Your Name"
                        className="w-full px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary focus:border-strong focus:outline-none"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">user.email</span>
                      <input
                        type="email"
                        data-testid="gitconfig-user-email"
                        value={userEmail}
                        onChange={(e) => setUserEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="w-full px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary focus:border-strong focus:outline-none"
                      />
                    </label>
                  </div>
                </div>

                {/* Workflow & Signing Settings */}
                <div className="p-4 rounded-xl bg-panel border border-subtle space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-secondary">
                      Workflow, Line Endings &amp; Signing
                    </h3>
                    <button
                      type="button"
                      data-testid="gitconfig-save-workflow"
                      disabled={savingConfig || loadingConfig}
                      onClick={() =>
                        handleSaveConfigKeys(
                          [
                            ['init.defaultBranch', defaultBranch],
                            ['pull.ff', pullFf],
                            ['pull.rebase', pullRebase],
                            ['fetch.prune', fetchPrune],
                            ['push.autoSetupRemote', pushAutoSetupRemote],
                            ['core.autocrlf', coreAutocrlf],
                            ['merge.conflictStyle', mergeConflictStyle],
                            ['commit.gpgsign', commitGpgsign],
                            ['user.signingkey', userSigningkey],
                          ],
                          'workflow config',
                        )
                      }
                      className="px-3 py-1 rounded-md bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 text-white font-semibold text-xs cursor-pointer"
                    >
                      Save Workflow Config
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">init.defaultBranch</span>
                      <input
                        type="text"
                        value={defaultBranch}
                        onChange={(e) => setDefaultBranch(e.target.value)}
                        placeholder="main"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-primary"
                      />
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">pull.ff</span>
                      <select
                        value={pullFf}
                        onChange={(e) => setPullFf(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-primary"
                      >
                        <option value="">(unset)</option>
                        <option value="true">true</option>
                        <option value="only">only</option>
                        <option value="false">false</option>
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">pull.rebase</span>
                      <select
                        value={pullRebase}
                        onChange={(e) => setPullRebase(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-primary"
                      >
                        <option value="">(unset)</option>
                        <option value="false">false</option>
                        <option value="true">true</option>
                        <option value="merges">merges</option>
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">fetch.prune</span>
                      <select
                        value={fetchPrune}
                        onChange={(e) => setFetchPrune(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-primary"
                      >
                        <option value="">(unset)</option>
                        <option value="true">true</option>
                        <option value="false">false</option>
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">push.autoSetupRemote</span>
                      <select
                        value={pushAutoSetupRemote}
                        onChange={(e) => setPushAutoSetupRemote(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-primary"
                      >
                        <option value="">(unset)</option>
                        <option value="true">true</option>
                        <option value="false">false</option>
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">core.autocrlf</span>
                      <select
                        value={coreAutocrlf}
                        onChange={(e) => setCoreAutocrlf(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-primary"
                      >
                        <option value="">(unset)</option>
                        <option value="true">true</option>
                        <option value="input">input</option>
                        <option value="false">false</option>
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">merge.conflictStyle</span>
                      <select
                        value={mergeConflictStyle}
                        onChange={(e) => setMergeConflictStyle(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-primary"
                      >
                        <option value="">(unset)</option>
                        <option value="merge">merge</option>
                        <option value="zdiff3">zdiff3</option>
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">commit.gpgsign</span>
                      <select
                        value={commitGpgsign}
                        onChange={(e) => setCommitGpgsign(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-primary"
                      >
                        <option value="">(unset)</option>
                        <option value="true">true</option>
                        <option value="false">false</option>
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] font-mono text-muted">user.signingkey</span>
                      <input
                        type="text"
                        value={userSigningkey}
                        onChange={(e) => setUserSigningkey(e.target.value)}
                        placeholder="Key ID / fingerprint"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-primary"
                      />
                    </label>
                  </div>
                </div>

                {/* All Config Entries Table */}
                <div className="rounded-xl bg-panel border border-subtle overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-subtle flex items-center justify-between gap-3">
                    <span className="text-xs font-semibold text-primary">
                      All Config Entries ({filteredEntries.length})
                    </span>
                    <div className="relative w-60">
                      <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={configFilter}
                        onChange={(e) => setConfigFilter(e.target.value)}
                        placeholder="Filter keys or values..."
                        className="w-full pl-8 pr-2.5 py-1 rounded-md bg-input border border-subtle text-xs text-primary"
                      />
                    </div>
                  </div>
                  <div className="max-h-56 overflow-y-auto divide-y divide-subtle">
                    {filteredEntries.length === 0 ? (
                      <div className="py-6 text-center text-xs text-muted">
                        No config entries found in {configScope} scope.
                      </div>
                    ) : (
                      filteredEntries.map((entry, idx) => (
                        <div
                          key={`${entry.key}-${idx}`}
                          className="px-4 py-1.5 flex items-center justify-between gap-4 text-xs font-mono"
                        >
                          <span className="text-cyan-300 truncate">{entry.key}</span>
                          <span className="text-secondary truncate max-w-[55%] text-right">
                            {entry.value}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: CONNECT (GitHub, GitLab, Bitbucket & SSH) */}
            {tab === 'connect' && (
              <div className="space-y-6 max-w-3xl">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-primary">
                      Git Hosts &amp; Accounts
                    </h2>
                    <p className="text-xs text-muted mt-0.5">
                      Connect GitHub, GitLab, Bitbucket, or self-hosted instances to browse repos, PRs/MRs, and CI.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenIntegrations('repos');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong text-xs font-medium text-cyan-300 flex items-center gap-1.5 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Browse Repos &amp; PRs
                  </button>
                </div>

                {/* Connected Accounts List */}
                <div className="rounded-xl bg-panel border border-subtle overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-subtle text-xs font-semibold text-primary">
                    Connected Accounts ({accounts.length})
                  </div>
                  {accounts.length === 0 ? (
                    <div className="p-5 text-center text-xs text-muted">
                      No accounts connected yet. Add GitHub, GitLab, or Bitbucket below.
                    </div>
                  ) : (
                    <div className="divide-y divide-subtle">
                      {accounts.map((acc) => (
                        <div
                          key={acc.id}
                          className="px-4 py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <ProviderGlyph kind={acc.kind} className="w-4 h-4 shrink-0" />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-primary truncate">
                                {acc.label}
                              </div>
                              <div className="text-[11px] font-mono text-muted truncate">
                                @{acc.username} · {acc.base_url || acc.kind}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenIntegrations('repos');
                              }}
                              className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-[11px] text-secondary hover:text-primary cursor-pointer"
                            >
                              Repos / PRs
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await api.disconnectAccount(acc.id);
                                await onAccountsChanged();
                                onNotify('info', `Disconnected ${acc.label}`);
                              }}
                              title="Disconnect account"
                              className="p-1.5 rounded-md hover:bg-hover text-muted hover:text-rose-400 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Add Account Card */}
                <div className="p-4 rounded-xl bg-panel border border-subtle space-y-3">
                  <div className="text-xs font-semibold text-primary">Add Provider Connection</div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                    {(
                      [
                        ['github', 'GitHub'],
                        ['github_enterprise', 'GitHub Ent.'],
                        ['gitlab', 'GitLab'],
                        ['gitlab_self_hosted', 'GitLab Self'],
                        ['bitbucket', 'Bitbucket'],
                      ] as const
                    ).map(([k, title]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => {
                            setProviderPreset(k);
                            setAuthMode('pat');
                            setConnError(null);
                          }}
                          className={`px-2 py-1.5 rounded-lg border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
                            providerPreset === k
                              ? 'bg-card border-cyan-500/50 text-cyan-300'
                              : 'bg-canvas border-subtle text-secondary hover:text-primary'
                          }`}
                        >
                          <ProviderGlyph kind={presetToProviderKind(k)} className="w-3.5 h-3.5" />
                          <span>{title}</span>
                        </button>
                      ))}
                  </div>

                  {/* Auth Flow Tabs */}
                  <div className="flex items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setAuthMode('pat')}
                      className={`px-2.5 py-1 rounded-md cursor-pointer ${
                        authMode === 'pat'
                          ? 'bg-card text-primary font-medium'
                          : 'text-muted hover:text-primary'
                      }`}
                    >
                      Personal Access Token
                    </button>
                    {(providerPreset === 'github' || providerPreset === 'github_enterprise') && (
                      <button
                        type="button"
                        onClick={() => setAuthMode('device')}
                        className={`px-2.5 py-1 rounded-md cursor-pointer ${
                          authMode === 'device'
                            ? 'bg-card text-primary font-medium'
                            : 'text-muted hover:text-primary'
                        }`}
                      >
                        OAuth Device Flow
                      </button>
                    )}
                    {(providerPreset === 'gitlab' || providerPreset === 'gitlab_self_hosted') && (
                      <button
                        type="button"
                        onClick={() => setAuthMode('pkce')}
                        className={`px-2.5 py-1 rounded-md cursor-pointer ${
                          authMode === 'pkce'
                            ? 'bg-card text-primary font-medium'
                            : 'text-muted hover:text-primary'
                        }`}
                      >
                        OAuth PKCE
                      </button>
                    )}
                  </div>

                  {connError && (
                    <div className="px-3 py-1.5 rounded bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">
                      {connError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={connLabel}
                      onChange={(e) => setConnLabel(e.target.value)}
                      placeholder="Account label (e.g. Work, Personal)"
                      className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
                    />
                    {(providerPreset === 'github_enterprise' || providerPreset === 'gitlab_self_hosted') && (
                      <input
                        type="url"
                        value={connBaseUrl}
                        onChange={(e) => setConnBaseUrl(e.target.value)}
                        placeholder="https://git.company.com"
                        className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
                      />
                    )}
                  </div>

                  {authMode === 'pat' && (
                    <div className="flex gap-2">
                      <input
                        type="password"
                        value={connToken}
                        onChange={(e) => setConnToken(e.target.value)}
                        placeholder={
                          providerPreset === 'bitbucket'
                            ? 'Bitbucket App Password / Token'
                            : 'Personal Access Token (stored encrypted in Argon2id Vault)'
                        }
                        className="flex-1 px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
                      />
                      <button
                        type="button"
                        disabled={connBusy || !connToken.trim()}
                        onClick={handleConnectPat}
                        className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
                      >
                        Connect
                      </button>
                    </div>
                  )}

                  {authMode === 'device' && (
                    <div className="space-y-2">
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={connClientId}
                          onChange={(e) => setConnClientId(e.target.value)}
                          placeholder="GitHub OAuth App Client ID"
                          className="flex-1 px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
                        />
                        <button
                          type="button"
                          disabled={connBusy}
                          onClick={handleStartDeviceFlow}
                          className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs cursor-pointer"
                        >
                          Start Device Flow
                        </button>
                      </div>
                      {deviceStart && (
                        <div className="p-2.5 rounded-lg bg-card border border-subtle flex items-center justify-between gap-3 text-xs">
                          <div>
                            Code: <span className="font-mono font-bold text-emerald-300">{deviceStart.user_code}</span>{' '}
                            at{' '}
                            <a
                              href={deviceStart.verification_uri}
                              target="_blank"
                              rel="noreferrer"
                              className="text-cyan-300 underline"
                            >
                              {deviceStart.verification_uri}
                            </a>
                          </div>
                          <button
                            type="button"
                            disabled={connBusy}
                            onClick={handlePollDeviceFlow}
                            className="px-3 py-1 rounded bg-emerald-500 text-slate-950 font-semibold cursor-pointer"
                          >
                            Verify Authorization
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {authMode === 'pkce' && (
                    <div className="space-y-2">
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={connClientId}
                          onChange={(e) => setConnClientId(e.target.value)}
                          placeholder="GitLab OAuth Application Client ID"
                          className="flex-1 px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
                        />
                        <button
                          type="button"
                          onClick={handleStartPkce}
                          className="px-3 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 font-semibold text-xs cursor-pointer"
                        >
                          Generate Auth URL
                        </button>
                      </div>
                      {pkceStart && (
                        <div className="p-2.5 rounded-lg bg-card border border-subtle space-y-2 text-xs">
                          <a
                            href={pkceStart.authorize_url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-cyan-300 underline break-all block"
                          >
                            Open GitLab Authorize URL →
                          </a>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={pkceCode}
                              onChange={(e) => setPkceCode(e.target.value)}
                              placeholder="Paste ?code=... here"
                              className="flex-1 px-2.5 py-1 rounded bg-input border border-subtle font-mono text-primary"
                            />
                            <button
                              type="button"
                              disabled={connBusy || !pkceCode.trim()}
                              onClick={handleExchangePkce}
                              className="px-3 py-1 rounded bg-emerald-500 text-slate-950 font-semibold cursor-pointer"
                            >
                              Exchange
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Quick SSH Keys Card */}
                <div className="p-4 rounded-xl bg-panel border border-subtle space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-cyan-400" />
                      <span className="text-xs font-semibold text-primary">
                        SSH Keys ({sshKeys.length})
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(['github.com', 'gitlab.com'] as const).map((host) => (
                        <button
                          key={host}
                          type="button"
                          disabled={sshTestingHost !== null}
                          onClick={async () => {
                            setSshTestingHost(host);
                            setSshTestResult(null);
                            try {
                              const res = await api.testSshHost(host);
                              setSshTestResult(res);
                            } catch (e) {
                              setSshTestResult({
                                success: false,
                                output: e instanceof Error ? e.message : 'SSH test failed',
                              });
                            } finally {
                              setSshTestingHost(null);
                            }
                          }}
                          className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-[11px] font-mono text-secondary hover:text-primary cursor-pointer"
                        >
                          {sshTestingHost === host ? `Testing ${host}...` : `ssh -T ${host}`}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenSecurityCenter();
                        }}
                        className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-[11px] text-cyan-300 cursor-pointer"
                      >
                        Security Center
                      </button>
                    </div>
                  </div>

                  {sshTestResult && (
                    <div
                      className={`px-3 py-1.5 rounded-lg border text-xs font-mono ${
                        sshTestResult.success
                          ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                          : 'bg-amber-950/50 border-amber-500/40 text-amber-200'
                      }`}
                    >
                      {sshTestResult.output}
                    </div>
                  )}

                  {sshKeys.length > 0 && (
                    <div className="divide-y divide-subtle border border-subtle rounded-lg overflow-hidden">
                      {sshKeys.map((k) => (
                        <div
                          key={k.name}
                          className="px-3 py-2 flex items-center justify-between gap-2 bg-canvas text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-primary truncate">{k.name}</div>
                            <div className="text-[10.5px] font-mono text-muted truncate">
                              {k.fingerprint}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(k.public_key);
                              setCopiedKeyId(k.name);
                              setTimeout(() => setCopiedKeyId(null), 1500);
                            }}
                            className="px-2 py-1 rounded bg-card border border-subtle text-[11px] text-secondary hover:text-primary flex items-center gap-1 shrink-0 cursor-pointer"
                          >
                            {copiedKeyId === k.name ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            Copy .pub
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={sshName}
                      onChange={(e) => setSshName(e.target.value)}
                      placeholder="Key filename (e.g. id_ed25519_work)"
                      className="w-48 px-2.5 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
                    />
                    <input
                      type="text"
                      value={sshComment}
                      onChange={(e) => setSshComment(e.target.value)}
                      placeholder="Comment (e.g. you@company.com)"
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
                    />
                    <button
                      type="button"
                      disabled={!sshName.trim()}
                      onClick={async () => {
                        try {
                          await api.generateSshKey(
                            sshName.trim(),
                            sshComment.trim() || 'gittd@desktop',
                          );
                          await onSecurityChanged();
                          onNotify('success', `Generated Ed25519 key ${sshName.trim()}`);
                        } catch (e) {
                          onNotify('error', e instanceof Error ? e.message : 'Key generation failed');
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold text-xs shrink-0 cursor-pointer"
                    >
                      Generate Ed25519
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: SHORTCUTS & TABS */}
            {tab === 'shortcuts' && (
              <div className="space-y-6 max-w-3xl">
                <div>
                  <h2 className="text-sm font-semibold text-primary">
                    Quick Repo Tab Switching (1–9)
                  </h2>
                  <p className="text-xs text-muted mt-0.5">
                    Jump instantly between your open repository tabs with configurable keyboard shortcuts.
                  </p>
                </div>

                <div className="space-y-3">
                  <label className="flex items-center justify-between p-3 rounded-xl bg-panel border border-subtle cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-primary">
                        Enable Repo Tab Number Shortcuts
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        Switch to repositories 1–9 from anywhere in Git TD.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      data-testid="shortcut-enable-toggle"
                      checked={shortcutPrefs.enableRepoNumberShortcuts}
                      onChange={(e) =>
                        onChangeShortcutPrefs({
                          ...shortcutPrefs,
                          enableRepoNumberShortcuts: e.target.checked,
                        })
                      }
                      className="accent-emerald-500 w-4 h-4 cursor-pointer"
                    />
                  </label>

                  <div className="p-3.5 rounded-xl bg-panel border border-subtle space-y-2.5">
                    <div className="text-xs font-semibold text-primary">Shortcut Modifier</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {MODIFIER_OPTIONS.map((opt) => {
                        const active = shortcutPrefs.repoSwitchModifier === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid={`shortcut-mod-${opt.id}`}
                            onClick={() =>
                              onChangeShortcutPrefs({
                                ...shortcutPrefs,
                                repoSwitchModifier: opt.id,
                              })
                            }
                            className={`p-2.5 rounded-lg border text-left transition cursor-pointer ${
                              active
                                ? 'bg-card border-indigo-400/60 text-primary'
                                : 'bg-canvas border-subtle text-secondary hover:border-strong'
                            }`}
                          >
                            <div className="text-xs font-mono font-semibold">{opt.label}</div>
                            <div className="text-[11px] text-muted mt-0.5">{opt.example}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <label className="flex items-center justify-between p-3 rounded-xl bg-panel border border-subtle cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-primary">
                        Show slot numbers (1–9) on repo tabs
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        Displays subtle index badges next to each open repository tab.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={shortcutPrefs.showTabNumbers}
                      onChange={(e) =>
                        onChangeShortcutPrefs({
                          ...shortcutPrefs,
                          showTabNumbers: e.target.checked,
                        })
                      }
                      className="accent-emerald-500 w-4 h-4 cursor-pointer"
                    />
                  </label>
                </div>

                {/* Repo Tab Order / Slot Assignment */}
                <div className="rounded-xl bg-panel border border-subtle overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-subtle flex items-center justify-between">
                    <span className="text-xs font-semibold text-primary">
                      Repo Tab Order &amp; Slot Assignment ({repos.length})
                    </span>
                    <span className="text-[11px] text-muted">
                      Top 9 tabs bind to {activeModLabel}+1..9
                    </span>
                  </div>
                  {repos.length === 0 ? (
                    <div className="p-5 text-center text-xs text-muted">
                      Open repositories to assign slot shortcuts.
                    </div>
                  ) : (
                    <div className="divide-y divide-subtle">
                      {repos.map((repo, idx) => (
                        <div
                          key={repo.path}
                          data-testid={`slot-row-${idx}`}
                          className="px-4 py-2 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <kbd
                              className={`px-2 py-0.5 rounded font-mono text-[11px] shrink-0 border ${
                                idx < 9 && shortcutPrefs.enableRepoNumberShortcuts
                                  ? 'bg-indigo-500/15 border-indigo-400/35 text-indigo-300'
                                  : 'bg-card border-subtle text-muted'
                              }`}
                            >
                              {idx < 9 ? `${activeModLabel}+${idx + 1}` : `#${idx + 1}`}
                            </kbd>
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-primary truncate flex items-center gap-1.5">
                                {repo.color && (
                                  <span
                                    style={{ backgroundColor: repo.color }}
                                    className="w-2 h-2 rounded-full shrink-0"
                                  />
                                )}
                                <span>{repo.alias || repo.name}</span>
                              </div>
                              <div className="text-[11px] font-mono text-muted truncate">
                                {repo.path}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0 || reordering}
                              onClick={() => handleMoveRepoSlot(idx, -1)}
                              title="Move Up"
                              className="p-1.5 rounded-md bg-card border border-subtle hover:border-strong disabled:opacity-30 text-secondary hover:text-primary cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === repos.length - 1 || reordering}
                              onClick={() => handleMoveRepoSlot(idx, 1)}
                              title="Move Down"
                              className="p-1.5 rounded-md bg-card border border-subtle hover:border-strong disabled:opacity-30 text-secondary hover:text-primary cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Full Keyboard Shortcuts Table */}
                <div className="rounded-xl bg-panel border border-subtle overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-subtle text-xs font-semibold text-primary">
                    All Keyboard Shortcuts
                  </div>
                  <div className="divide-y divide-subtle px-4">
                    {[
                      [`${activeModLabel} + 1..9`, 'Switch directly to Repository Tab 1–9'],
                      ['Ctrl + , / ⌘,', 'Open Settings, Git Config & Shortcuts'],
                      ['Ctrl + K / ⌘K', 'Open Command Palette'],
                      ['Ctrl + B', 'Toggle Left Refs Sidebar'],
                      ['Ctrl + J', 'Toggle Right Commit / WIP Inspector'],
                      ['Ctrl + Z', 'Undo last Git action'],
                      ['Ctrl + Shift + Z', 'Redo last Git action'],
                      ['?', 'Show Shortcuts Cheatsheet'],
                      ['Esc', 'Close active modal or popover'],
                    ].map(([keys, desc]) => (
                      <div
                        key={keys}
                        className="py-2 flex items-center justify-between gap-3 text-xs"
                      >
                        <span className="text-secondary">{desc}</span>
                        <kbd className="px-2 py-0.5 rounded bg-card border border-subtle font-mono text-[11px] text-primary">
                          {keys}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 5: SECURITY & UPDATES */}
            {tab === 'security' && (
              <div className="space-y-5 max-w-2xl">
                <div>
                  <h2 className="text-sm font-semibold text-primary">Security &amp; Desktop Updates</h2>
                  <p className="text-xs text-muted mt-0.5">
                    Argon2id Master Vault, Pre-Commit Secret Guard, Audit Chain &amp; Desktop Updater.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-4 rounded-xl bg-panel border border-subtle space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-primary">Master Vault</span>
                      {securityStatus?.vault_unlocked ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300 font-medium">
                          <Unlock className="w-3.5 h-3.5" /> Unlocked
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-300 font-medium">
                          <Lock className="w-3.5 h-3.5" /> Locked
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-muted">
                      OS Keychain: {securityStatus?.os_keyring_enabled ? 'Enabled' : 'Passphrase mode'}
                    </p>
                  </div>

                  <div className="p-4 rounded-xl bg-panel border border-subtle space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-primary">Pre-Commit Secret Guard</span>
                      {secretFindingsCount > 0 ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-rose-300 font-medium">
                          <ShieldAlert className="w-3.5 h-3.5" /> {secretFindingsCount} staged alert
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300 font-medium">
                          <ShieldCheck className="w-3.5 h-3.5" /> Clean
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-muted">
                      Scans staged diffs automatically before commit.
                    </p>
                  </div>

                  <div className="p-4 rounded-xl bg-panel border border-subtle space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-primary">Audit Hash Chain</span>
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />{' '}
                        {auditChainValid === false ? 'Warning' : 'Verified'}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted">
                      Tamper-evident SHA-256 log of Git &amp; credential actions.
                    </p>
                  </div>

                  <div className="p-4 rounded-xl bg-panel border border-subtle space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-primary">Desktop App Version</span>
                      <span className="font-mono text-[11px] text-indigo-300">v{appVersion}</span>
                    </div>
                    <p className="text-[11px] text-muted">
                      {updateInfo?.update_available
                        ? `Update available: v${updateInfo.latest_version}`
                        : 'Up to date with latest GitHub Release'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSecurityCenter();
                    }}
                    className="px-3.5 py-2 rounded-lg bg-card border border-subtle hover:border-strong text-xs font-semibold text-primary flex items-center gap-1.5 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    Open Full Security Center
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenUpdater();
                    }}
                    className="px-3.5 py-2 rounded-lg bg-indigo-500/20 border border-indigo-400/40 hover:bg-indigo-500/30 text-xs font-semibold text-indigo-300 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {checkingUpdates ? 'Checking Updates...' : 'Check for Desktop Updates'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
