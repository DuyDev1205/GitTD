import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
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
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Terminal,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  DeviceCodeStart,
  GitConfigResponse,
  GitConfigScope,
  GraphNodeStyle,
  PkceStart,
  ProviderAccount,
  ProviderHostStatusResponse,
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
import { AuthorAvatar } from './AuthorAvatar';
import { ProviderGlyph } from './Logo';

export type SettingsTab = 'general' | 'gitconfig' | 'connect' | 'shortcuts' | 'security';

interface SettingsModalProps {
  initialTab?: SettingsTab;
  theme: ThemeName;
  onChangeTheme: (theme: ThemeName) => void;
  nodeStyle: GraphNodeStyle;
  onChangeNodeStyle: (style: GraphNodeStyle) => void;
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

interface ProviderCardSpec {
  kind: ProviderKind;
  title: string;
  host: string;
  tokenUrl: string;
  tokenHint: string;
  scopesLabel: string;
  cliLabel: string;
  supportsSshTest: boolean;
}

const PROVIDER_CARDS: ProviderCardSpec[] = [
  {
    kind: 'github',
    title: 'GitHub',
    host: 'github.com',
    tokenUrl: 'https://github.com/settings/tokens/new?description=Git%20TD&scopes=repo,read:user,user:email',
    tokenHint: 'Generate classic token with repo, read:user, user:email',
    scopesLabel: 'repo · read:user · user:email',
    cliLabel: 'gh CLI / Git Cred',
    supportsSshTest: true,
  },
  {
    kind: 'gitlab',
    title: 'GitLab',
    host: 'gitlab.com',
    tokenUrl:
      'https://gitlab.com/-/user_settings/personal_access_tokens?name=Git%20TD&scopes=api,read_user,read_repository,write_repository',
    tokenHint: 'Pre-filled name "Git TD" & api/read_user/repository scopes',
    scopesLabel: 'api · read_user · read/write_repository',
    cliLabel: 'glab CLI / Git Cred',
    supportsSshTest: true,
  },
  {
    kind: 'bitbucket',
    title: 'Bitbucket',
    host: 'bitbucket.org',
    tokenUrl: 'https://bitbucket.org/account/settings/app-passwords/new',
    tokenHint: 'Create an App Password with Repositories Read/Write & Account Read',
    scopesLabel: 'repository:write · account:read',
    cliLabel: 'Git Credential Mgr',
    supportsSshTest: false,
  },
];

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
  nodeStyle,
  onChangeNodeStyle,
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
  const [hostStatus, setHostStatus] = useState<ProviderHostStatusResponse | null>(null);
  const [expandedCard, setExpandedCard] = useState<ProviderKind | null>(null);
  const [showOAuthOnCard, setShowOAuthOnCard] = useState<ProviderKind | null>(null);
  const [cardTokens, setCardTokens] = useState<Record<ProviderKind, string>>({
    github: '',
    gitlab: '',
    bitbucket: '',
  });
  const [cardLabels, setCardLabels] = useState<Record<ProviderKind, string>>({
    github: '',
    gitlab: '',
    bitbucket: '',
  });
  const [bitbucketUser, setBitbucketUser] = useState('');
  const [cardBusy, setCardBusy] = useState<string | null>(null);
  const [cardErrors, setCardErrors] = useState<Partial<Record<ProviderKind, string>>>({});
  const [sshBadges, setSshBadges] = useState<Record<string, { success: boolean; output: string }>>({});
  const [sshTestingHost, setSshTestingHost] = useState<string | null>(null);

  // OAuth Device / PKCE on card
  const [oauthClientId, setOauthClientId] = useState('');
  const [deviceStart, setDeviceStart] = useState<DeviceCodeStart | null>(null);
  const [pkceStart, setPkceStart] = useState<PkceStart | null>(null);
  const [pkceCode, setPkceCode] = useState('');

  // Self-hosted state
  const [showSelfHosted, setShowSelfHosted] = useState(false);
  const [selfKind, setSelfKind] = useState<'gitlab' | 'github'>('gitlab');
  const [selfBaseUrl, setSelfBaseUrl] = useState('');
  const [selfLabel, setSelfLabel] = useState('');
  const [selfToken, setSelfToken] = useState('');
  const [selfError, setSelfError] = useState<string | null>(null);

  // Quick SSH state
  const [sshName, setSshName] = useState('id_ed25519_gittd');
  const [sshComment, setSshComment] = useState('');
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);

  // Security Audit Chain
  const [auditChainValid, setAuditChainValid] = useState<boolean | null>(null);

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
    } else if (tab === 'connect') {
      api
        .getProviderHostStatus(activeRepo ?? undefined)
        .then(setHostStatus)
        .catch(() => {});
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

  // --- Connect Handlers ---

  const handleOpenOneClickTokenBrowser = async (spec: ProviderCardSpec) => {
    setExpandedCard(spec.kind);
    setCardErrors((prev) => ({ ...prev, [spec.kind]: undefined }));
    try {
      await api.openExternalUrl(spec.tokenUrl);
      onNotify('info', `Opened ${spec.title} token page — copy token & click Paste & Connect`);
    } catch {
      window.open(spec.tokenUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handleCardConnectToken = async (kind: ProviderKind, tokenOverride?: string) => {
    const tokenVal = (tokenOverride ?? cardTokens[kind] ?? '').trim();
    if (!tokenVal) {
      setCardErrors((prev) => ({ ...prev, [kind]: 'Please paste a personal access token first.' }));
      return;
    }
    setCardBusy(`pat-${kind}`);
    setCardErrors((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const acc = await api.connectPat({
        kind,
        token: tokenVal,
        username: kind === 'bitbucket' && bitbucketUser.trim() ? bitbucketUser.trim() : undefined,
        label: cardLabels[kind].trim() || undefined,
      });
      setCardTokens((prev) => ({ ...prev, [kind]: '' }));
      setCardLabels((prev) => ({ ...prev, [kind]: '' }));
      setExpandedCard(null);
      await onAccountsChanged();
      onNotify('success', `Connected ${acc.label} (@${acc.username})`);
    } catch (e) {
      setCardErrors((prev) => ({
        ...prev,
        [kind]: e instanceof Error ? e.message : 'Connection failed',
      }));
    } finally {
      setCardBusy(null);
    }
  };

  const handlePasteAndConnect = async (kind: ProviderKind) => {
    setCardErrors((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (!clip) {
        setCardErrors((prev) => ({
          ...prev,
          [kind]: 'Clipboard is empty — copy your token from the browser first.',
        }));
        return;
      }
      setCardTokens((prev) => ({ ...prev, [kind]: clip }));
      await handleCardConnectToken(kind, clip);
    } catch {
      setCardErrors((prev) => ({
        ...prev,
        [kind]: 'Clipboard access blocked — paste your token manually into the input below.',
      }));
    }
  };

  const handleImportLocal = async (kind: ProviderKind, baseUrl?: string, customLabel?: string) => {
    setCardBusy(`import-${kind}`);
    setCardErrors((prev) => ({ ...prev, [kind]: undefined }));
    setSelfError(null);
    try {
      const res = await api.importLocalProvider({
        kind,
        base_url: baseUrl?.trim() || undefined,
        label: customLabel?.trim() || undefined,
      });
      setExpandedCard(null);
      await onAccountsChanged();
      onNotify('success', `Imported @${res.account.username} from ${res.source}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'No valid local credential found';
      if (baseUrl) setSelfError(msg);
      else setCardErrors((prev) => ({ ...prev, [kind]: msg }));
    } finally {
      setCardBusy(null);
    }
  };

  const handleTestCardSsh = async (host: string) => {
    setSshTestingHost(host);
    try {
      const res = await api.testSshHost(host);
      setSshBadges((prev) => ({ ...prev, [host]: res }));
      if (res.success) onNotify('success', `SSH verified for ${host}`);
      else onNotify('info', res.output || `SSH test for ${host} returned non-zero`);
    } catch (e) {
      setSshBadges((prev) => ({
        ...prev,
        [host]: { success: false, output: e instanceof Error ? e.message : 'SSH test failed' },
      }));
    } finally {
      setSshTestingHost(null);
    }
  };

  const handleStartDeviceFlow = async (kind: ProviderKind) => {
    setCardBusy(`oauth-${kind}`);
    setCardErrors((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const res = await api.startGithubDeviceFlow(oauthClientId.trim() || 'Iv1.gittd_oauth');
      setDeviceStart(res);
    } catch (e) {
      setCardErrors((prev) => ({
        ...prev,
        [kind]: e instanceof Error ? e.message : 'Failed to start device flow',
      }));
    } finally {
      setCardBusy(null);
    }
  };

  const handlePollDeviceFlow = async () => {
    if (!deviceStart) return;
    setCardBusy('oauth-github');
    try {
      const res = await api.pollGithubDeviceFlow(
        oauthClientId.trim() || 'Iv1.gittd_oauth',
        deviceStart.device_code,
        undefined,
        cardLabels.github.trim() || undefined,
      );
      if (res.status === 'authorized') {
        setDeviceStart(null);
        setShowOAuthOnCard(null);
        setExpandedCard(null);
        await onAccountsChanged();
        onNotify('success', 'Authorized GitHub via OAuth Device Flow');
      } else {
        setCardErrors((prev) => ({ ...prev, github: `OAuth status: ${res.status}` }));
      }
    } catch (e) {
      setCardErrors((prev) => ({
        ...prev,
        github: e instanceof Error ? e.message : 'Device polling failed',
      }));
    } finally {
      setCardBusy(null);
    }
  };

  const handleStartPkce = async () => {
    setCardErrors((prev) => ({ ...prev, gitlab: undefined }));
    try {
      const redirect = `${window.location.origin}/oauth/callback`;
      const res = await api.startGitlabPkce(
        oauthClientId.trim() || 'gittd-gitlab-client',
        redirect,
      );
      setPkceStart(res);
    } catch (e) {
      setCardErrors((prev) => ({
        ...prev,
        gitlab: e instanceof Error ? e.message : 'Failed to start GitLab PKCE',
      }));
    }
  };

  const handleExchangePkce = async () => {
    if (!pkceStart || !pkceCode.trim()) return;
    setCardBusy('oauth-gitlab');
    try {
      await api.exchangeGitlabPkce({
        client_id: oauthClientId.trim() || 'gittd-gitlab-client',
        code: pkceCode.trim(),
        state: pkceStart.state,
        redirect_uri: pkceStart.redirect_uri || `${window.location.origin}/oauth/callback`,
        label: cardLabels.gitlab.trim() || undefined,
      });
      setPkceStart(null);
      setPkceCode('');
      setShowOAuthOnCard(null);
      setExpandedCard(null);
      await onAccountsChanged();
      onNotify('success', 'Connected GitLab via OAuth PKCE');
    } catch (e) {
      setCardErrors((prev) => ({
        ...prev,
        gitlab: e instanceof Error ? e.message : 'PKCE exchange failed',
      }));
    } finally {
      setCardBusy(null);
    }
  };

  const selfHostedTokenUrl = useMemo(() => {
    const clean = selfBaseUrl.trim().replace(/\/+$/, '');
    if (!clean || !clean.startsWith('https://')) return null;
    return selfKind === 'gitlab'
      ? `${clean}/-/user_settings/personal_access_tokens?name=Git%20TD&scopes=api,read_user,read_repository,write_repository`
      : `${clean}/settings/tokens/new?description=Git%20TD&scopes=repo,read:user,user:email`;
  }, [selfBaseUrl, selfKind]);

  const activeModLabel =
    shortcutPrefs.repoSwitchModifier === 'alt'
      ? 'Alt'
      : shortcutPrefs.repoSwitchModifier === 'ctrl+shift'
        ? 'Ctrl+Shift'
        : 'Ctrl';

  const navItems: Array<{
    id: SettingsTab;
    label: string;
    icon: React.ReactNode;
    badge?: React.ReactNode;
  }> = [
    { id: 'general', label: 'General & Theme', icon: <Palette className="w-4 h-4" /> },
    { id: 'gitconfig', label: 'Git Config', icon: <Sliders className="w-4 h-4" /> },
    {
      id: 'connect',
      label: 'Connect',
      icon: <Plug className="w-4 h-4" />,
      badge:
        accounts.length > 0 ? (
          <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 font-mono text-[10px] leading-none">
            {accounts.length}
          </span>
        ) : (
          <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-amber-300 text-[9.5px] leading-none">
            None
          </span>
        ),
    },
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
        className="w-full max-w-4xl h-[84vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden animate-modal-pop"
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
          <nav className="w-56 bg-panel border-r border-subtle p-2.5 space-y-1 shrink-0 overflow-y-auto">
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`settings-tab-${item.id}`}
                  onClick={() => setTab(item.id)}
                  className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-xs font-medium transition cursor-pointer ${
                    active
                      ? 'bg-selected text-primary border border-strong shadow-xs'
                      : 'text-secondary hover:bg-hover hover:text-primary border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span className={active ? 'text-indigo-400' : 'text-muted'}>{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge}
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

                {/* Graph Node Style (synced with Columns popover) */}
                <div className="pt-4 border-t border-subtle space-y-2.5">
                  <div>
                    <h3 className="text-sm font-semibold text-primary">Commit Graph Nodes</h3>
                    <p className="text-xs text-muted mt-0.5">
                      Choose between GitKraken-style circular author avatars or classic rail dots.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(
                      [
                        ['avatars', 'Author Avatars', 'Avatars on commits, jewel dots on merges'],
                        ['avatars-all', 'All Avatars', 'Circular author avatars on every commit'],
                        ['dots', 'Classic Dots', 'Minimalist colored rail dots'],
                      ] as const
                    ).map(([styleId, title, desc]) => {
                      const active = nodeStyle === styleId;
                      return (
                        <button
                          key={styleId}
                          type="button"
                          onClick={() => onChangeNodeStyle(styleId)}
                          className={`p-2.5 rounded-lg border text-left transition cursor-pointer ${
                            active
                              ? 'bg-card border-indigo-400/60 text-primary'
                              : 'bg-panel border-subtle text-secondary hover:border-strong'
                          }`}
                        >
                          <div className="text-xs font-semibold">{title}</div>
                          <div className="text-[10.5px] text-muted mt-0.5 leading-snug">{desc}</div>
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

            {/* TAB 3: CONNECT (REDESIGNED AT-A-GLANCE + 1-CLICK CONNECT) */}
            {tab === 'connect' && (
              <div data-testid="settings-connect-panel" className="space-y-5 max-w-3xl">
                {/* Header + Top At-a-Glance Provider Status Bar */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-primary">
                        Git Providers &amp; Quick Connect
                      </h2>
                      <p className="text-xs text-muted mt-0.5">
                        See your connection status at a glance and link GitHub, GitLab, or Bitbucket in one click.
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
                      Integrations Hub
                    </button>
                  </div>

                  {/* At-a-Glance Provider Status Bar */}
                  <div
                    data-testid="provider-status-summary"
                    className="p-2.5 rounded-xl bg-panel border border-subtle flex items-center justify-between flex-wrap gap-2"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      {PROVIDER_CARDS.map((spec) => {
                        const kindAccounts = accounts.filter((a) => a.kind === spec.kind);
                        const isConn = kindAccounts.length > 0;
                        return (
                          <button
                            key={spec.kind}
                            type="button"
                            data-testid={`status-pill-${spec.kind}`}
                            onClick={() => {
                              if (!isConn) setExpandedCard(spec.kind);
                            }}
                            className={`px-2.5 py-1 rounded-full border text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
                              isConn
                                ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-300'
                                : 'bg-card border-subtle text-muted hover:text-primary hover:border-strong'
                            }`}
                          >
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                isConn ? 'bg-emerald-400' : 'bg-amber-400/75'
                              }`}
                            />
                            <ProviderGlyph kind={spec.kind} className="w-3.5 h-3.5" />
                            <span>{spec.title}</span>
                            <span className="text-[10.5px] opacity-85">
                              {isConn ? `Connected (${kindAccounts.length})` : 'Not connected'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {hostStatus && hostStatus.active_repo_hosts.length > 0 && (
                      <span className="text-[11px] font-mono text-cyan-300">
                        Active remote: {hostStatus.active_repo_hosts[0].host}
                      </span>
                    )}
                  </div>
                </div>

                {/* 3 Dedicated First-Class Provider Cards */}
                <div className="space-y-3">
                  {PROVIDER_CARDS.map((spec) => {
                    const kindAccounts = accounts.filter((a) => a.kind === spec.kind);
                    const isConnected = kindAccounts.length > 0;
                    const isExpanded = expandedCard === spec.kind;
                    const isUsedByActiveRepo = Boolean(
                      hostStatus?.active_repo_hosts.some(
                        (h) => h.provider === spec.kind || h.host.toLowerCase().includes(spec.host),
                      ),
                    );
                    const sshInfo = sshBadges[spec.host];
                    const err = cardErrors[spec.kind];

                    return (
                      <div
                        key={spec.kind}
                        data-testid={`provider-card-${spec.kind}`}
                        className={`rounded-xl border transition overflow-hidden ${
                          isConnected
                            ? 'bg-panel border-emerald-500/35'
                            : isUsedByActiveRepo
                              ? 'bg-panel border-cyan-500/45'
                              : 'bg-panel border-subtle'
                        }`}
                      >
                        {/* Card Header */}
                        <div className="p-4 flex items-center justify-between flex-wrap gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-10 h-10 rounded-xl bg-card border border-subtle flex items-center justify-center shrink-0">
                              <ProviderGlyph kind={spec.kind} className="w-5 h-5" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-semibold text-primary">
                                  {spec.title}
                                </span>
                                <span className="text-[11px] font-mono text-muted">
                                  {spec.host}
                                </span>
                                {isUsedByActiveRepo && (
                                  <span
                                    data-testid={`active-repo-badge-${spec.kind}`}
                                    className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-400/40 text-[10.5px] font-medium text-cyan-300"
                                  >
                                    Used by active repo
                                  </span>
                                )}
                                {sshInfo?.success && (
                                  <span
                                    data-testid={`ssh-ok-${spec.kind}`}
                                    title={sshInfo.output}
                                    className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-[10.5px] font-mono text-emerald-300"
                                  >
                                    SSH ✓
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-muted mt-0.5">
                                {spec.scopesLabel}
                              </div>
                            </div>
                          </div>

                          {/* Status Pill + Primary Action */}
                          <div className="flex items-center gap-2 flex-wrap shrink-0">
                            {isConnected ? (
                              <span
                                data-testid={`card-status-${spec.kind}`}
                                className="px-2.5 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-xs font-semibold text-emerald-300 flex items-center gap-1.5"
                              >
                                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                                Connected
                              </span>
                            ) : (
                              <span
                                data-testid={`card-status-${spec.kind}`}
                                className="px-2.5 py-1 rounded-full bg-amber-500/12 border border-amber-400/35 text-xs font-medium text-amber-300 flex items-center gap-1.5"
                              >
                                <span className="w-2 h-2 rounded-full bg-amber-400/80" />
                                Not Connected
                              </span>
                            )}

                            {spec.supportsSshTest && (
                              <button
                                type="button"
                                disabled={sshTestingHost === spec.host}
                                onClick={() => handleTestCardSsh(spec.host)}
                                className="px-2.5 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong text-[11px] font-mono text-secondary hover:text-primary cursor-pointer"
                              >
                                {sshTestingHost === spec.host ? 'Testing...' : 'Test SSH'}
                              </button>
                            )}

                            {isConnected && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedCard((curr) =>
                                    curr === spec.kind ? null : spec.kind,
                                  )
                                }
                                className="px-2.5 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong text-xs font-medium text-secondary hover:text-primary cursor-pointer"
                              >
                                {isExpanded ? 'Close' : 'Add Another'}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Connected Account Rows */}
                        {isConnected && (
                          <div className="border-t border-subtle bg-canvas/50 divide-y divide-subtle">
                            {kindAccounts.map((acc) => (
                              <div
                                key={acc.id}
                                className="px-4 py-2.5 flex items-center justify-between gap-3"
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <AuthorAvatar
                                    name={acc.username || acc.label}
                                    email={acc.email}
                                    size={24}
                                  />
                                  <div className="min-w-0">
                                    <div className="text-xs font-semibold text-primary truncate">
                                      {acc.label}
                                    </div>
                                    <div className="text-[11px] font-mono text-muted truncate">
                                      @{acc.username} · {acc.host} · {acc.auth_method.toUpperCase()}
                                    </div>
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onClose();
                                      onOpenIntegrations('repos');
                                    }}
                                    className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-[11px] font-medium text-cyan-300 cursor-pointer"
                                  >
                                    Browse Repos
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await api.disconnectAccount(acc.id);
                                      await onAccountsChanged();
                                      onNotify('info', `Disconnected ${acc.label}`);
                                    }}
                                    title="Disconnect account"
                                    className="px-2 py-1 rounded-md bg-card border border-subtle hover:border-rose-500/40 text-[11px] text-muted hover:text-rose-300 flex items-center gap-1 cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    Disconnect
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Not Connected Action Bar (visible directly on card!) */}
                        {!isConnected && (
                          <div className="px-4 pb-3.5 flex items-center justify-between flex-wrap gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <button
                                type="button"
                                data-testid={`connect-1click-${spec.kind}`}
                                onClick={() => handleOpenOneClickTokenBrowser(spec)}
                                className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 transition cursor-pointer"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                Connect {spec.title} →
                              </button>

                              <button
                                type="button"
                                data-testid={`import-local-${spec.kind}`}
                                disabled={cardBusy === `import-${spec.kind}`}
                                onClick={() => handleImportLocal(spec.kind)}
                                className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-cyan-400/50 text-xs font-medium text-primary flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                              >
                                <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                                {cardBusy === `import-${spec.kind}`
                                  ? 'Importing...'
                                  : `Import Local Git / CLI`}
                              </button>
                            </div>

                            <button
                              type="button"
                              onClick={() =>
                                setExpandedCard((curr) => (curr === spec.kind ? null : spec.kind))
                              }
                              className="text-[11px] text-secondary hover:text-primary underline cursor-pointer"
                            >
                              {isExpanded ? 'Hide token input' : 'Paste token manually'}
                            </button>
                          </div>
                        )}

                        {/* SSH failure info */}
                        {sshInfo && !sshInfo.success && (
                          <div className="mx-4 mb-3 px-3 py-1.5 rounded-lg bg-amber-950/50 border border-amber-500/35 text-[11px] font-mono text-amber-200">
                            {sshInfo.output}
                          </div>
                        )}

                        {/* Inline Quick Finish Strip */}
                        {isExpanded && (
                          <div
                            data-testid={`quick-finish-${spec.kind}`}
                            className="border-t border-subtle bg-canvas/70 p-4 space-y-3"
                          >
                            <div className="flex items-center justify-between flex-wrap gap-2">
                              <div className="text-xs text-secondary">
                                <span className="font-semibold text-primary">Quick Finish:</span>{' '}
                                1. Create token ({spec.tokenHint}) → 2. Copy → 3. Click{' '}
                                <span className="text-emerald-300 font-medium">Paste &amp; Connect</span>
                              </div>
                              {(spec.kind === 'github' || spec.kind === 'gitlab') && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setShowOAuthOnCard((curr) =>
                                      curr === spec.kind ? null : spec.kind,
                                    )
                                  }
                                  className="text-[11px] text-cyan-300 hover:underline cursor-pointer"
                                >
                                  {showOAuthOnCard === spec.kind
                                    ? 'Use Token Instead'
                                    : spec.kind === 'github'
                                      ? 'Or OAuth Device Flow'
                                      : 'Or OAuth PKCE'}
                                </button>
                              )}
                            </div>

                            {err && (
                              <div className="px-3 py-1.5 rounded-lg bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">
                                {err}
                              </div>
                            )}

                            {showOAuthOnCard === spec.kind ? (
                              spec.kind === 'github' ? (
                                <div className="space-y-2">
                                  <div className="flex gap-2">
                                    <input
                                      type="text"
                                      value={oauthClientId}
                                      onChange={(e) => setOauthClientId(e.target.value)}
                                      placeholder="GitHub OAuth App Client ID"
                                      className="flex-1 px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
                                    />
                                    <button
                                      type="button"
                                      disabled={cardBusy === 'oauth-github'}
                                      onClick={() => handleStartDeviceFlow('github')}
                                      className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs cursor-pointer"
                                    >
                                      Start Device Flow
                                    </button>
                                  </div>
                                  {deviceStart && (
                                    <div className="p-2.5 rounded-lg bg-card border border-subtle flex items-center justify-between gap-3 text-xs">
                                      <div>
                                        Code:{' '}
                                        <span className="font-mono font-bold text-emerald-300">
                                          {deviceStart.user_code}
                                        </span>{' '}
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
                                        disabled={cardBusy === 'oauth-github'}
                                        onClick={handlePollDeviceFlow}
                                        className="px-3 py-1 rounded bg-emerald-500 text-slate-950 font-semibold cursor-pointer"
                                      >
                                        Verify Authorization
                                      </button>
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <div className="space-y-2">
                                  <div className="flex gap-2">
                                    <input
                                      type="text"
                                      value={oauthClientId}
                                      onChange={(e) => setOauthClientId(e.target.value)}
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
                                          disabled={cardBusy === 'oauth-gitlab' || !pkceCode.trim()}
                                          onClick={handleExchangePkce}
                                          className="px-3 py-1 rounded bg-emerald-500 text-slate-950 font-semibold cursor-pointer"
                                        >
                                          Exchange
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )
                            ) : (
                              <div className="space-y-2">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  <input
                                    type="text"
                                    value={cardLabels[spec.kind]}
                                    onChange={(e) =>
                                      setCardLabels((prev) => ({
                                        ...prev,
                                        [spec.kind]: e.target.value,
                                      }))
                                    }
                                    placeholder={`Label (e.g. ${spec.title} Work)`}
                                    className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
                                  />
                                  {spec.kind === 'bitbucket' && (
                                    <input
                                      type="text"
                                      value={bitbucketUser}
                                      onChange={(e) => setBitbucketUser(e.target.value)}
                                      placeholder="Bitbucket username (for App Password)"
                                      className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
                                    />
                                  )}
                                </div>
                                <div className="flex gap-2 flex-wrap sm:flex-nowrap">
                                  <input
                                    type="password"
                                    data-testid={`token-input-${spec.kind}`}
                                    value={cardTokens[spec.kind]}
                                    onChange={(e) =>
                                      setCardTokens((prev) => ({
                                        ...prev,
                                        [spec.kind]: e.target.value,
                                      }))
                                    }
                                    placeholder={`Paste ${spec.title} token here...`}
                                    className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary focus:border-strong focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    data-testid={`paste-connect-${spec.kind}`}
                                    disabled={cardBusy === `pat-${spec.kind}`}
                                    onClick={() => handlePasteAndConnect(spec.kind)}
                                    className="px-3 py-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/45 hover:bg-cyan-500/30 text-cyan-200 font-semibold text-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
                                  >
                                    <ClipboardPaste className="w-3.5 h-3.5" />
                                    Paste &amp; Connect
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`submit-token-${spec.kind}`}
                                    disabled={
                                      cardBusy === `pat-${spec.kind}` || !cardTokens[spec.kind].trim()
                                    }
                                    onClick={() => handleCardConnectToken(spec.kind)}
                                    className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs shrink-0 cursor-pointer"
                                  >
                                    {cardBusy === `pat-${spec.kind}` ? 'Connecting...' : 'Connect'}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Expandable Self-Hosted Card */}
                <div className="rounded-xl bg-panel border border-subtle overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowSelfHosted((v) => !v)}
                    className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-hover transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <Server className="w-4 h-4 text-indigo-400" />
                      <div>
                        <div className="text-xs font-semibold text-primary">
                          Self-Hosted GitLab / GitHub Enterprise
                        </div>
                        <div className="text-[11px] text-muted">
                          Connect company instances with custom HTTPS base URLs
                        </div>
                      </div>
                    </div>
                    {showSelfHosted ? (
                      <ChevronDown className="w-4 h-4 text-muted" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-muted" />
                    )}
                  </button>

                  {showSelfHosted && (
                    <div className="border-t border-subtle p-4 space-y-3 bg-canvas/50">
                      <div className="flex items-center gap-2">
                        {(
                          [
                            ['gitlab', 'GitLab Self-Hosted'],
                            ['github', 'GitHub Enterprise'],
                          ] as const
                        ).map(([k, title]) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setSelfKind(k)}
                            className={`px-3 py-1 rounded-md border text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                              selfKind === k
                                ? 'bg-card border-indigo-400/50 text-primary'
                                : 'bg-panel border-subtle text-secondary'
                            }`}
                          >
                            <ProviderGlyph kind={k} className="w-3.5 h-3.5" />
                            {title}
                          </button>
                        ))}
                      </div>

                      {selfError && (
                        <div className="px-3 py-1.5 rounded bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">
                          {selfError}
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="url"
                          value={selfBaseUrl}
                          onChange={(e) => setSelfBaseUrl(e.target.value)}
                          placeholder="https://git.company.com"
                          className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
                        />
                        <input
                          type="text"
                          value={selfLabel}
                          onChange={(e) => setSelfLabel(e.target.value)}
                          placeholder="Label (e.g. Company GitLab)"
                          className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
                        />
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          disabled={!selfHostedTokenUrl}
                          onClick={async () => {
                            if (!selfHostedTokenUrl) return;
                            try {
                              await api.openExternalUrl(selfHostedTokenUrl);
                            } catch {
                              window.open(selfHostedTokenUrl, '_blank', 'noopener,noreferrer');
                            }
                          }}
                          className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Open Instance Token Page →
                        </button>
                        <button
                          type="button"
                          disabled={!selfBaseUrl.trim() || cardBusy === `import-${selfKind}`}
                          onClick={() => handleImportLocal(selfKind, selfBaseUrl, selfLabel)}
                          className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong disabled:opacity-40 text-xs text-primary flex items-center gap-1.5 cursor-pointer"
                        >
                          <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                          Import Local CLI
                        </button>
                      </div>

                      <div className="flex gap-2">
                        <input
                          type="password"
                          value={selfToken}
                          onChange={(e) => setSelfToken(e.target.value)}
                          placeholder="Paste instance personal access token..."
                          className="flex-1 px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
                        />
                        <button
                          type="button"
                          disabled={!selfBaseUrl.trim() || !selfToken.trim() || cardBusy === 'self-pat'}
                          onClick={async () => {
                            setCardBusy('self-pat');
                            setSelfError(null);
                            try {
                              const acc = await api.connectPat({
                                kind: selfKind,
                                token: selfToken.trim(),
                                base_url: selfBaseUrl.trim(),
                                label: selfLabel.trim() || undefined,
                              });
                              setSelfToken('');
                              await onAccountsChanged();
                              onNotify('success', `Connected ${acc.label} (@${acc.username})`);
                            } catch (e) {
                              setSelfError(e instanceof Error ? e.message : 'Connection failed');
                            } finally {
                              setCardBusy(null);
                            }
                          }}
                          className="px-3.5 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 text-white font-semibold text-xs cursor-pointer"
                        >
                          Connect
                        </button>
                      </div>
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
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenSecurityCenter();
                      }}
                      className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-[11px] text-cyan-300 cursor-pointer"
                    >
                      Open Security Center
                    </button>
                  </div>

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
