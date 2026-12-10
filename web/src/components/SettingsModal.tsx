import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  GripVertical,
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
  Sparkles,
  Terminal,
  Unlock,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import {
  UI_SCALE_OPTIONS,
  type GeminiProviderConfig,
  type GitConfigResponse,
  type GitConfigScope,
  type GraphNodeStyle,
  type ProviderAccount,
  type PullMode,
  type RepoSummary,
  type RepoSwitchModifier,
  type SecurityStatusResponse,
  type ShortcutPrefs,
  type SshKeyItem,
  type TerminalShell,
  type ThemeName,
  type UiScale,
  type UpdateCheckResponse,
} from '../types/api';
import { ProviderConnectCards } from './ProviderConnectCards';
import { usePointerReorder } from '../hooks/usePointerReorder';

export type SettingsTab = 'general' | 'gitconfig' | 'connect' | 'ai' | 'shortcuts' | 'security';

interface SettingsModalProps {
  initialTab?: SettingsTab;
  theme: ThemeName;
  onChangeTheme: (theme: ThemeName) => void;
  nodeStyle: GraphNodeStyle;
  onChangeNodeStyle: (style: GraphNodeStyle) => void;
  uiScale: UiScale;
  onChangeUiScale: (scale: UiScale) => void;
  terminalShell: TerminalShell;
  onChangeTerminalShell: (shell: TerminalShell) => void;
  osName?: string;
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
  onProviderConfigChanged?: (cfg: GeminiProviderConfig) => void;
  onNotify: (kind: 'success' | 'error' | 'info', message: string) => void;
  onClose: () => void;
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
  nodeStyle,
  onChangeNodeStyle,
  uiScale,
  onChangeUiScale,
  terminalShell,
  onChangeTerminalShell,
  osName,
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
  onProviderConfigChanged,
  onNotify,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const isMacOs =
    (osName ?? '').toLowerCase().includes('darwin') ||
    (osName ?? '').toLowerCase().includes('mac') ||
    (typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac'));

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

  // Security Audit Chain
  const [auditChainValid, setAuditChainValid] = useState<boolean | null>(null);

  // AI & Changelog (Gemini)
  const [geminiCfg, setGeminiCfg] = useState<GeminiProviderConfig | null>(null);
  const [geminiEnabled, setGeminiEnabled] = useState(true);
  const [geminiModel, setGeminiModel] = useState('gemini-3.8-flash');
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([
    'gemini-3.8-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
  ]);
  const [testingGemini, setTestingGemini] = useState(false);
  const [savingGemini, setSavingGemini] = useState(false);
  const [geminiTestStatus, setGeminiTestStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    api
      .getChangelogProvider()
      .then((cfg) => {
        if (cancelled) return;
        setGeminiCfg(cfg);
        setGeminiEnabled(cfg.enabled);
        setGeminiModel(cfg.model || 'gemini-3.8-flash');
        onProviderConfigChanged?.(cfg);
        if (cfg.has_api_key) {
          api
            .testChangelogProvider()
            .then((res) => {
              if (!cancelled && res.ok && res.models?.length) {
                setAvailableModels((prev) => Array.from(new Set([...prev, ...res.models])));
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reorder busy state
  const [reordering, setReordering] = useState(false);

  const {
    draggingIndex: draggingSlotIdx,
    dropIndex: slotDropIdx,
    isDragging: isDraggingSlot,
    registerItem: registerSlotRow,
    handlePointerDown: handleSlotPointerDown,
  } = usePointerReorder({
    items: repos,
    getKey: (r) => r.path,
    axis: 'y',
    disabled: reordering,
    onReorder: (orderedPaths) => {
      void onReorderRepos(orderedPaths);
    },
  });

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
    {
      id: 'ai',
      label: 'AI & Changelog',
      icon: <Sparkles className="w-4 h-4" />,
      badge: geminiCfg?.enabled && geminiCfg?.has_api_key ? (
        <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[9.5px] leading-none">
          Ready
        </span>
      ) : (
        <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/35 text-amber-300 text-[9.5px] leading-none">
          Setup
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

                {/* Interface Scale */}
                <div className="pt-4 border-t border-subtle space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-primary">Interface Scale</h3>
                      <p className="text-xs text-muted mt-0.5">
                        Adjust typography, spacing, and commit graph row scale (<span className="font-mono">Ctrl+= / - / 0</span>).
                      </p>
                    </div>
                    <span className="text-xs font-mono text-cyan-300 px-2 py-0.5 rounded bg-panel border border-subtle">
                      {Math.round(uiScale * 100)}%
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {UI_SCALE_OPTIONS.map((opt) => {
                      const active = Math.abs(uiScale - opt) < 0.001;
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => onChangeUiScale(opt)}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-mono font-medium transition cursor-pointer ${
                            active
                              ? 'bg-card border-cyan-500/60 text-cyan-300'
                              : 'bg-panel border-subtle text-secondary hover:border-strong hover:text-primary'
                          }`}
                        >
                          {Math.round(opt * 100)}%
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Default Terminal */}
                <div className="pt-4 border-t border-subtle space-y-2.5">
                  <div>
                    <h3 className="text-sm font-semibold text-primary flex items-center gap-1.5">
                      <Terminal className="w-3.5 h-3.5 text-emerald-400" />
                      Default Terminal
                    </h3>
                    <p className="text-xs text-muted mt-0.5">
                      Shell launched at the active repository folder when pressing <span className="font-mono">Ctrl+`</span> or clicking Terminal.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {(isMacOs
                      ? ([
                          ['auto', 'Auto'],
                          ['terminal', 'Terminal.app'],
                          ['iterm', 'iTerm2'],
                        ] as Array<[TerminalShell, string]>)
                      : ([
                          ['auto', 'Auto (Git Bash)'],
                          ['wt', 'Windows Terminal'],
                          ['git-bash', 'Git Bash'],
                          ['powershell', 'PowerShell'],
                          ['cmd', 'Command Prompt'],
                        ] as Array<[TerminalShell, string]>)
                    ).map(([id, label]) => {
                      const active = terminalShell === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => onChangeTerminalShell(id)}
                          className={`px-2.5 py-2 rounded-lg border text-xs font-medium text-center transition cursor-pointer ${
                            active
                              ? 'bg-card border-emerald-500/55 text-emerald-300'
                              : 'bg-panel border-subtle text-secondary hover:border-strong hover:text-primary'
                          }`}
                        >
                          {label}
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

            {/* TAB 3: CONNECT (1-CLICK BROWSER OAUTH + AT-A-GLANCE STATUS) */}
            {tab === 'connect' && (
              <div data-testid="settings-connect-panel" className="space-y-4 max-w-3xl">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-primary">
                      Git Providers &amp; 1-Click Sign In
                    </h2>
                    <p className="text-xs text-muted mt-0.5">
                      Sign in through your browser with automatic OAuth token capture—zero manual copy-paste.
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

                <ProviderConnectCards
                  accounts={accounts}
                  activeRepo={activeRepo}
                  sshKeys={sshKeys}
                  showSshKeysCard
                  onAccountsChanged={onAccountsChanged}
                  onSecurityChanged={onSecurityChanged}
                  onOpenSecurityCenter={() => {
                    onClose();
                    onOpenSecurityCenter();
                  }}
                  onBrowseRepos={() => {
                    onClose();
                    onOpenIntegrations('repos');
                  }}
                  onNotify={onNotify}
                />
              </div>
            )}

            {/* TAB 4: AI & CHANGELOG (GEMINI) */}
            {tab === 'ai' && (
              <div className="space-y-6 max-w-2xl">
                <div>
                  <h2 className="text-sm font-semibold text-primary">
                    Google Gemini AI — Auto Changelog &amp; Commit Helper
                  </h2>
                  <p className="text-xs text-muted mt-0.5">
                    Analyze real code diffs (even with generic &quot;update&quot; commit messages) to
                    write crisp user-facing changelogs and commit summaries.
                  </p>
                </div>

                <label className="flex items-center justify-between p-3.5 rounded-xl bg-panel border border-subtle cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-primary">Enable Gemini AI</div>
                    <div className="text-[11px] text-muted">
                      Use Google Gemini API when available; automatically falls back to offline
                      diff summarizer if disabled or offline.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={geminiEnabled}
                    onChange={(e) => setGeminiEnabled(e.target.checked)}
                    className="accent-emerald-500 w-4 h-4 cursor-pointer"
                  />
                </label>

                <div className="p-4 rounded-xl bg-panel border border-subtle space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <div className="text-xs font-semibold text-primary">Gemini API Key</div>
                      <div className="text-[11px] text-muted">
                        Stored encrypted in your OS Keychain / vault — never exposed in API responses
                        or logs.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void api.openExternalUrl('https://aistudio.google.com/apikey')
                      }
                      className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-[11px] text-cyan-300 flex items-center gap-1 cursor-pointer"
                    >
                      <ExternalLink className="w-3 h-3" />
                      Get API Key (Google AI Studio)
                    </button>
                  </div>

                  {geminiCfg?.has_api_key && (
                    <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-card border border-subtle text-xs">
                      <span className="text-secondary">
                        Saved Key:{' '}
                        <code className="font-mono text-emerald-300">
                          {geminiCfg.masked_key || 'AIza…saved'}
                        </code>
                      </span>
                      <button
                        type="button"
                        disabled={savingGemini}
                        onClick={async () => {
                          setSavingGemini(true);
                          try {
                            const updated = await api.saveChangelogProvider({
                              clear_api_key: true,
                            });
                            setGeminiCfg(updated);
                            onProviderConfigChanged?.(updated);
                            setGeminiTestStatus(null);
                            onNotify('info', 'Cleared saved Gemini API key');
                          } catch (e) {
                            onNotify(
                              'error',
                              e instanceof Error ? e.message : 'Failed to clear API key',
                            );
                          } finally {
                            setSavingGemini(false);
                          }
                        }}
                        className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] font-medium cursor-pointer"
                      >
                        Clear Key
                      </button>
                    </div>
                  )}

                  <input
                    type="password"
                    data-testid="gemini-api-key-input"
                    value={geminiApiKey}
                    onChange={(e) => setGeminiApiKey(e.target.value)}
                    placeholder={
                      geminiCfg?.has_api_key
                        ? 'Enter new AIza... key to replace existing key'
                        : 'Paste AIza... Gemini API key'
                    }
                    className="w-full px-3 py-2 rounded-lg bg-input border border-subtle font-mono text-xs text-primary placeholder:text-muted"
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <label className="space-y-1">
                      <span className="text-[11px] font-medium text-muted">Model Preset</span>
                      <select
                        value={
                          Array.from(
                            new Set([
                              'gemini-3.8-flash',
                              'gemini-3.5-flash',
                              'gemini-3.5-flash-lite',
                              ...availableModels,
                            ]),
                          ).includes(geminiModel)
                            ? geminiModel
                            : '__custom__'
                        }
                        onChange={(e) => {
                          if (e.target.value !== '__custom__') {
                            setGeminiModel(e.target.value);
                          }
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-xs text-primary"
                      >
                        {Array.from(
                          new Set([
                            'gemini-3.8-flash',
                            'gemini-3.5-flash',
                            'gemini-3.5-flash-lite',
                            ...availableModels,
                          ]),
                        ).map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                        <option value="__custom__">Custom model ID...</option>
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] font-medium text-muted">
                        Model ID (Editable)
                      </span>
                      <input
                        type="text"
                        value={geminiModel}
                        onChange={(e) => setGeminiModel(e.target.value)}
                        placeholder="gemini-3.8-flash"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle font-mono text-xs text-primary"
                      />
                    </label>
                  </div>

                  <p className="text-[11px] text-muted">
                    Automatically retries &amp; fails over to another available Gemini model if
                    Google returns temporary 503 high demand or 404 deprecated model.
                  </p>

                  {geminiTestStatus && (
                    <div
                      className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
                        geminiTestStatus.ok
                          ? 'bg-emerald-500/10 border-emerald-400/35 text-emerald-300'
                          : 'bg-rose-500/10 border-rose-400/35 text-rose-300'
                      }`}
                    >
                      {geminiTestStatus.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{geminiTestStatus.text}</span>
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-1 flex-wrap">
                    <button
                      type="button"
                      data-testid="gemini-test-btn"
                      disabled={testingGemini}
                      onClick={async () => {
                        setTestingGemini(true);
                        setGeminiTestStatus(null);
                        try {
                          const res = await api.testChangelogProvider(
                            geminiApiKey.trim() || undefined,
                          );
                          if (res.ok) {
                            if (res.models?.length) {
                              setAvailableModels((prev) =>
                                Array.from(new Set([...prev, ...res.models])),
                              );
                            }
                            setGeminiTestStatus({
                              ok: true,
                              text: `Connected! Found ${res.models?.length ?? 0} Gemini models.`,
                            });
                          } else {
                            setGeminiTestStatus({
                              ok: false,
                              text: res.error || 'Gemini connection test failed',
                            });
                          }
                        } catch (e) {
                          setGeminiTestStatus({
                            ok: false,
                            text: e instanceof Error ? e.message : 'Test failed',
                          });
                        } finally {
                          setTestingGemini(false);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong text-xs font-medium text-cyan-300 flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${testingGemini ? 'animate-spin' : ''}`} />
                      <span>{testingGemini ? 'Testing...' : 'Test Connection'}</span>
                    </button>

                    <button
                      type="button"
                      data-testid="gemini-save-btn"
                      disabled={savingGemini}
                      onClick={async () => {
                        setSavingGemini(true);
                        try {
                          const updated = await api.saveChangelogProvider({
                            enabled: geminiEnabled,
                            model: geminiModel.trim() || 'gemini-3.8-flash',
                            ...(geminiApiKey.trim() ? { api_key: geminiApiKey.trim() } : {}),
                          });
                          setGeminiCfg(updated);
                          setGeminiApiKey('');
                          onProviderConfigChanged?.(updated);
                          onNotify('success', 'Saved Gemini AI settings');
                        } catch (e) {
                          onNotify(
                            'error',
                            e instanceof Error ? e.message : 'Failed to save Gemini settings',
                          );
                        } finally {
                          setSavingGemini(false);
                        }
                      }}
                      className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{savingGemini ? 'Saving...' : 'Save Gemini Settings'}</span>
                    </button>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-emerald-500/8 border border-emerald-400/25 flex items-start gap-2.5 text-xs">
                  <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5 text-secondary leading-relaxed">
                    <div className="font-semibold text-emerald-300">
                      Automatic Secret Guard Redaction
                    </div>
                    <p className="text-[11px]">
                      Before any git diff or commit text is sent to Google Gemini, Git TD locally
                      scrubs API keys, GitHub/GitLab tokens, database passwords, and PEM private keys
                      with <code className="font-mono">[REDACTED_SECRET]</code>.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 5: SHORTCUTS & TABS */}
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
                      Drag tabs or rows to reorder • Top 9 bind to {activeModLabel}+1..9
                    </span>
                  </div>
                  {repos.length === 0 ? (
                    <div className="p-5 text-center text-xs text-muted">
                      Open repositories to assign slot shortcuts.
                    </div>
                  ) : (
                    <div className="divide-y divide-subtle">
                      {repos.map((repo, idx) => {
                        const isBeingDragged = isDraggingSlot && draggingSlotIdx === idx;
                        const isNoOpDrop =
                          slotDropIdx === null ||
                          draggingSlotIdx === null ||
                          slotDropIdx === draggingSlotIdx ||
                          slotDropIdx === draggingSlotIdx + 1;
                        const showTopDrop = isDraggingSlot && !isNoOpDrop && slotDropIdx === idx;
                        const showBottomDrop =
                          isDraggingSlot &&
                          !isNoOpDrop &&
                          idx === repos.length - 1 &&
                          slotDropIdx === repos.length;
                        return (
                          <div
                            key={repo.path}
                            ref={registerSlotRow(idx)}
                            data-testid={`slot-row-${idx}`}
                            onPointerDown={(e) => handleSlotPointerDown(idx, e)}
                            title="Drag row to reorder"
                            className={`relative px-4 py-2 flex items-center justify-between gap-3 transition ${
                              isBeingDragged
                                ? 'opacity-60 bg-hover/60 ring-1 ring-cyan-400/50 cursor-grabbing'
                                : 'hover:bg-hover/35 cursor-grab'
                            }`}
                          >
                            {showTopDrop && (
                              <span
                                aria-hidden="true"
                                className="absolute left-1 right-1 -top-px h-0.5 bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.85)] rounded-full pointer-events-none z-20"
                              />
                            )}
                            {showBottomDrop && (
                              <span
                                aria-hidden="true"
                                className="absolute left-1 right-1 -bottom-px h-0.5 bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.85)] rounded-full pointer-events-none z-20"
                              />
                            )}
                            <div className="flex items-center gap-3 min-w-0">
                              <GripVertical className="w-3.5 h-3.5 text-muted shrink-0 cursor-grab active:cursor-grabbing" />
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
                        );
                      })}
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
                      ['Ctrl + `', 'Toggle Integrated Terminal'],
                      ['Ctrl + Shift + `', 'New Integrated Terminal Tab'],
                      ['Ctrl + = / - / 0', 'Zoom Interface Scale In / Out / Reset'],
                      ['Ctrl + B', 'Toggle Left Refs Sidebar'],
                      ['Ctrl + J', 'Toggle Right Commit / WIP Inspector'],
                      ['Ctrl + Z', 'Undo last Git action'],
                      ['Ctrl + Shift + Z', 'Redo last Git action'],
                      ['?', 'Show Shortcuts Cheatsheet'],
                      ['Esc', 'Close active modal or inline Diff view'],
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
