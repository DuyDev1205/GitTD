import { memo, useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  Command,
  Crosshair,
  FolderOpen,
  GitBranch,
  HelpCircle,
  History,
  Lock,
  Moon,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  Redo2,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Undo2,
  Users,
  X,
} from 'lucide-react';
import type {
  BranchRef,
  ProviderAccount,
  PullMode,
  RepoSummary,
  RepoSwitchModifier,
  SecurityStatusResponse,
  ShortcutPrefs,
  TerminalShell,
  ThemeName,
} from '../types/api';
import { GitTdLogo } from './Logo';
import { usePointerReorder } from '../hooks/usePointerReorder';

export const REPO_COLOR_SWATCHES = [
  '#34d399',
  '#38bdf8',
  '#5e6ad2',
  '#a78bfa',
  '#fbbf24',
  '#fb7185',
  '#f97316',
  '#2dd4bf',
];

interface TopBarProps {
  repos: RepoSummary[];
  activeRepo: string | null;
  headBranch: string | null;
  branchFilter: string | null;
  localBranches: BranchRef[];
  ahead: number;
  behind: number;
  busyAction: string | null;
  theme: ThemeName;
  accounts: ProviderAccount[];
  securityStatus: SecurityStatusResponse | null;
  secretFindingsCount: number;
  shortcutPrefs: ShortcutPrefs;
  showSidebar: boolean;
  showInspector: boolean;
  onToggleSidebar: () => void;
  onToggleInspector: () => void;
  onSelectRepo: (path: string) => void;
  onCloseRepo: (path: string) => void;
  onReorderRepos: (paths: string[]) => Promise<void> | void;
  onSetRepoAlias: (path: string, alias: string | null, color: string | null) => Promise<void>;
  onNewTab: () => void;
  onCheckoutBranch: (name: string) => void;
  onToggleFocusBranch: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onFetch: () => void;
  pullMode: PullMode;
  onChangePullMode: (mode: PullMode) => void;
  onPull: (mode?: PullMode) => void;
  onPush: (opts?: { force_with_lease?: boolean }) => void;
  onPullAndPush: (mode: PullMode) => void;
  onCreateBranch: () => void;
  onStash: () => void;
  onPopStash: () => void;
  onOpenCommandPalette: () => void;
  onOpenShortcuts: () => void;
  onOpenIntegrations: () => void;
  onOpenSecurity: () => void;
  onOpenReflog: () => void;
  onOpenChangelog: () => void;
  autoChangelogEnabled?: boolean;
  onOpenSettings: () => void;
  onCycleTheme: () => void;
  terminalShell: TerminalShell;
  osName?: string;
  isIntegratedTerminalOpen: boolean;
  onToggleIntegratedTerminal: () => void;
  onNewIntegratedTerminal: (shell?: TerminalShell) => void;
  onOpenTerminal: (shell?: TerminalShell) => void;
}

const MODIFIER_LABELS: Record<RepoSwitchModifier, string> = {
  ctrl: 'Ctrl',
  alt: 'Alt',
  'ctrl+shift': 'Ctrl+Shift',
};

const THEME_LABELS: Record<ThemeName, string> = {
  'studio-dark': 'Studio Dark',
  'zed-obsidian': 'Zed Obsidian',
  'studio-light': 'Studio Light',
};

export const TopBar = memo(function TopBar({
  repos,
  activeRepo,
  headBranch,
  branchFilter,
  localBranches,
  ahead,
  behind,
  busyAction,
  theme,
  accounts,
  securityStatus,
  secretFindingsCount,
  shortcutPrefs,
  showSidebar,
  showInspector,
  onToggleSidebar,
  onToggleInspector,
  onSelectRepo,
  onCloseRepo,
  onReorderRepos,
  onSetRepoAlias,
  onNewTab,
  onCheckoutBranch,
  onToggleFocusBranch,
  onUndo,
  onRedo,
  onFetch,
  pullMode,
  onChangePullMode,
  onPull,
  onPush,
  onPullAndPush,
  onCreateBranch,
  onStash,
  onPopStash,
  onOpenCommandPalette,
  onOpenShortcuts,
  onOpenIntegrations,
  onOpenSecurity,
  onOpenReflog,
  onOpenChangelog,
  autoChangelogEnabled,
  onOpenSettings,
  onCycleTheme,
  terminalShell,
  osName,
  isIntegratedTerminalOpen,
  onToggleIntegratedTerminal,
  onNewIntegratedTerminal,
  onOpenTerminal,
}: TopBarProps) {
  const vaultUnlocked = securityStatus?.vault_unlocked ?? false;
  const [openMenu, setOpenMenu] = useState<'pull' | 'push' | 'branch' | 'terminal' | null>(null);
  const isMacOs =
    (osName ?? '').toLowerCase().includes('darwin') ||
    (osName ?? '').toLowerCase().includes('mac') ||
    (typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac'));
  const integratedTerminalOptions: Array<{ shell: TerminalShell; label: string }> = isMacOs
    ? [
        { shell: 'auto', label: 'New Default Shell' },
        { shell: 'zsh', label: 'New zsh Tab' },
        { shell: 'bash', label: 'New bash Tab' },
      ]
    : [
        { shell: 'git-bash', label: 'New Git Bash Tab' },
        { shell: 'powershell', label: 'New PowerShell Tab' },
        { shell: 'cmd', label: 'New Command Prompt Tab' },
      ];
  const [aliasEditor, setAliasEditor] = useState<{
    repo: RepoSummary;
    alias: string;
    color: string | null;
    left: number;
  } | null>(null);

  const topChromeRef = useRef<HTMLElement | null>(null);

  const {
    draggingIndex: draggingRepoIdx,
    dropIndex: repoDropIdx,
    isDragging: isDraggingRepo,
    registerItem: registerRepoTab,
    handlePointerDown: handleRepoTabPointerDown,
    consumeSuppressedClick: consumeRepoSuppressedClick,
  } = usePointerReorder({
    items: repos,
    getKey: (r) => r.path,
    axis: 'x',
    disabled: !!aliasEditor,
    onDragStart: () => {
      setOpenMenu(null);
      setAliasEditor(null);
    },
    onReorder: (orderedPaths) => {
      void onReorderRepos(orderedPaths);
    },
  });

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (topChromeRef.current && !topChromeRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
        setAliasEditor(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu(null);
        setAliasEditor(null);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const openAliasPopover = (repo: RepoSummary, clientX: number) => {
    setOpenMenu(null);
    setAliasEditor({
      repo,
      alias: repo.alias ?? '',
      color: repo.color ?? null,
      left: Math.max(16, Math.min(clientX - 40, window.innerWidth - 290)),
    });
  };

  const pullOptions: Array<{ mode: PullMode; label: string; desc: string }> = [
    {
      mode: 'fast_forward_if_possible',
      label: 'Pull (fast-forward if possible)',
      desc: 'Default fast-forward when possible (--ff)',
    },
    {
      mode: 'fast_forward_only',
      label: 'Pull (fast-forward only)',
      desc: 'Abort if branches diverged (--ff-only)',
    },
    {
      mode: 'rebase',
      label: 'Pull (rebase)',
      desc: 'Replay local commits on top (--rebase)',
    },
  ];

  const isBranchFocused = !!headBranch && branchFilter === headBranch;

  return (
    <header ref={topChromeRef} className="select-none shrink-0 flex flex-col relative">
      {/* Row 1: Spacious Repo Tab Strip (h-9 / 36px) */}
      <div className="h-9 bg-panel border-b border-subtle px-3 flex items-end justify-between gap-3">
        <div className="flex items-end gap-2 min-w-0 h-full">
          <button
            type="button"
            onClick={onNewTab}
            title="Git TD — Home / New Tab"
            className="h-9 flex items-center gap-1.5 pr-2.5 border-r border-subtle shrink-0 cursor-pointer hover:opacity-85 transition"
          >
            <GitTdLogo size={19} />
            <span className="font-semibold tracking-tight text-[13px] text-primary">Git TD</span>
          </button>

          {/* Spacious Repo Tabs */}
          <div className="flex items-end gap-1 overflow-x-auto h-full pt-1">
            {repos.map((repo, idx) => {
              const isActive = repo.path === activeRepo;
              const displayLabel = repo.alias || repo.name;
              const slotNum = idx < 9 ? idx + 1 : null;
              const modLabel = MODIFIER_LABELS[shortcutPrefs.repoSwitchModifier] ?? 'Ctrl';
              const shortcutHint =
                slotNum && shortcutPrefs.enableRepoNumberShortcuts ? `${modLabel}+${slotNum} • ` : '';
              const tooltip = `${shortcutHint}${repo.path} (${repo.name}) • Drag to reorder`;
              const isBeingDragged = isDraggingRepo && draggingRepoIdx === idx;
              const isNoOpDrop =
                repoDropIdx === null ||
                draggingRepoIdx === null ||
                repoDropIdx === draggingRepoIdx ||
                repoDropIdx === draggingRepoIdx + 1;
              const showLeftDrop = isDraggingRepo && !isNoOpDrop && repoDropIdx === idx;
              const showRightDrop =
                isDraggingRepo &&
                !isNoOpDrop &&
                idx === repos.length - 1 &&
                repoDropIdx === repos.length;
              return (
                <div
                  key={repo.path}
                  ref={registerRepoTab(idx)}
                  data-testid={`repo-tab-${idx}`}
                  onPointerDown={(e) => handleRepoTabPointerDown(idx, e)}
                  onClick={() => {
                    if (consumeRepoSuppressedClick()) return;
                    onSelectRepo(repo.path);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openAliasPopover(repo, e.clientX);
                  }}
                  title={tooltip}
                  className={`relative group h-8 flex items-center gap-2 px-3 pr-2 rounded-t-lg text-[13px] font-semibold transition shrink-0 ${
                    isBeingDragged
                      ? 'opacity-60 scale-[0.98] ring-1 ring-cyan-400/50 cursor-grabbing'
                      : 'cursor-pointer'
                  } ${
                    isActive
                      ? 'bg-canvas text-primary border-t border-x border-subtle z-10 -mb-px pb-px'
                      : 'text-secondary hover:bg-hover hover:text-primary border border-transparent'
                  }`}
                >
                  {showLeftDrop && (
                    <span
                      aria-hidden="true"
                      className="absolute -left-1 top-1 bottom-1 w-0.5 bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.85)] rounded-full pointer-events-none z-20"
                    />
                  )}
                  {showRightDrop && (
                    <span
                      aria-hidden="true"
                      className="absolute -right-1 top-1 bottom-1 w-0.5 bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.85)] rounded-full pointer-events-none z-20"
                    />
                  )}
                  {slotNum && shortcutPrefs.showTabNumbers && (
                    <span
                      className={`text-[0.7rem] font-mono px-1 py-px rounded leading-none shrink-0 ${
                        isActive
                          ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-400/35'
                          : 'bg-card/80 text-muted border border-subtle'
                      }`}
                    >
                      {slotNum}
                    </span>
                  )}
                  {repo.color ? (
                    <span
                      style={{ backgroundColor: repo.color }}
                      className="w-2 h-2 rounded-full shrink-0"
                    />
                  ) : (
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        isActive ? 'bg-emerald-400' : 'bg-muted/50'
                      }`}
                    />
                  )}
                  <span className="max-w-[180px] truncate">{displayLabel}</span>

                  {isActive && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openAliasPopover(repo, e.clientX);
                      }}
                      title="Rename alias & set color"
                      className="p-0.5 rounded opacity-55 group-hover:opacity-100 hover:bg-hover text-muted hover:text-primary cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseRepo(repo.path);
                    }}
                    title="Close repository tab"
                    className="p-0.5 rounded opacity-50 group-hover:opacity-100 hover:bg-hover text-muted hover:text-primary cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}

            {activeRepo === null && (
              <div className="h-8 flex items-center px-3.5 rounded-t-lg text-[13px] font-semibold bg-canvas text-primary border-t border-x border-subtle relative z-10 -mb-px pb-px shrink-0">
                New Tab
              </div>
            )}

            <button
              type="button"
              onClick={onNewTab}
              title="New Tab / Open Repository"
              className="mb-1 ml-0.5 w-7 h-7 rounded-md flex items-center justify-center text-muted hover:text-primary hover:bg-hover transition shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Right: Labeled Pills */}
        <div className="flex items-center gap-1.5 pb-1 shrink-0">
          {(() => {
            const connectedNames = Array.from(
              new Set(
                accounts.map((a) =>
                  a.kind === 'github' ? 'GitHub' : a.kind === 'gitlab' ? 'GitLab' : 'Bitbucket',
                ),
              ),
            );
            const hasAccounts = accounts.length > 0;
            const accountsTitle = hasAccounts
              ? `Connected: ${connectedNames.join(', ')} — Open Integrations Hub`
              : 'No Git providers connected — Click to connect GitHub / GitLab / Bitbucket';
            const settingsTitle = hasAccounts
              ? `Settings, Git Config & Shortcuts (Ctrl+,) • Connected: ${connectedNames.join(', ')}`
              : 'Settings, Git Config & Shortcuts (Ctrl+,) • Connect GitLab / GitHub';

            return (
              <>
                <button
                  type="button"
                  onClick={onOpenIntegrations}
                  title={accountsTitle}
                  className="h-7 px-2 rounded-md hover:bg-hover flex items-center gap-1.5 text-xs text-secondary hover:text-primary transition cursor-pointer"
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      hasAccounts ? 'bg-emerald-400' : 'bg-amber-400/80'
                    }`}
                  />
                  <Users className="w-3.5 h-3.5 text-cyan-400" />
                  <span className="hidden xl:inline font-medium">Accounts</span>
                  <span className="font-mono text-[0.74rem] text-muted">{accounts.length}</span>
                </button>

                <button
                  type="button"
                  onClick={onOpenSecurity}
                  title="Security Center (Vault, SSH, GPG, Secret Guard, Audit)"
                  className={`h-7 px-2 rounded-md hover:bg-hover flex items-center gap-1.5 text-xs font-medium transition cursor-pointer ${
                    secretFindingsCount > 0
                      ? 'text-rose-300'
                      : vaultUnlocked
                        ? 'text-emerald-300'
                        : 'text-secondary hover:text-primary'
                  }`}
                >
                  {secretFindingsCount > 0 ? (
                    <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
                  ) : vaultUnlocked ? (
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  <span className="hidden xl:inline">Security</span>
                  {secretFindingsCount > 0 && (
                    <span className="font-mono text-[0.74rem]">({secretFindingsCount})</span>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="topbar-settings-btn"
                  onClick={onOpenSettings}
                  title={settingsTitle}
                  className="h-7 px-2.5 rounded-md bg-card/70 border border-subtle hover:border-strong hover:bg-hover flex items-center gap-1.5 text-xs font-medium text-primary transition cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5 text-indigo-400" />
                  <span className="hidden lg:inline">Settings</span>
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      hasAccounts ? 'bg-emerald-400' : 'bg-amber-400/80'
                    }`}
                  />
                </button>
              </>
            );
          })()}

          <button
            type="button"
            onClick={onCycleTheme}
            title={`Theme: ${THEME_LABELS[theme]} (click to switch)`}
            className="h-7 px-2 rounded-md hover:bg-hover flex items-center gap-1.5 text-xs text-secondary hover:text-primary transition cursor-pointer"
          >
            {theme === 'studio-light' ? (
              <Sun className="w-3.5 h-3.5 text-amber-500" />
            ) : theme === 'zed-obsidian' ? (
              <Sparkles className="w-3.5 h-3.5 text-sky-400" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-indigo-400" />
            )}
            <span className="hidden 2xl:inline font-medium">{THEME_LABELS[theme]}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Labeled Action Toolbar (h-10 / 40px) */}
      <div className="h-10 bg-canvas border-b border-subtle px-3 flex items-center justify-between gap-2">
        {/* Left: Branch Switcher + Focus Branch */}
        <div className="relative flex items-center gap-1.5 min-w-0">
          {activeRepo ? (
            <>
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'branch' ? null : 'branch'))}
                title="Quick branch checkout"
                className="h-7 px-2.5 rounded-md bg-panel border border-subtle hover:border-strong flex items-center gap-1.5 text-xs font-mono text-primary transition cursor-pointer"
              >
                <GitBranch className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="max-w-[130px] truncate">{headBranch || 'HEAD'}</span>
                <ChevronDown className="w-3 h-3 text-muted shrink-0" />
              </button>

              <button
                type="button"
                onClick={onToggleFocusBranch}
                title={
                  isBranchFocused
                    ? 'Showing only active branch (click to show all branches)'
                    : 'Focus active branch in graph'
                }
                className={`h-7 px-2 rounded-md border text-xs font-medium flex items-center gap-1 transition cursor-pointer ${
                  isBranchFocused
                    ? 'bg-selected border-strong text-cyan-300'
                    : 'border-transparent text-secondary hover:bg-hover hover:text-primary'
                }`}
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Focus</span>
              </button>
            </>
          ) : (
            <span className="text-xs text-muted px-1">Select or open a repository</span>
          )}

          {openMenu === 'branch' && activeRepo && (
            <div className="absolute left-0 top-full mt-1.5 z-50 w-60 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs max-h-72 overflow-y-auto">
              <div className="px-3 py-1.5 text-[0.74rem] font-medium text-muted border-b border-subtle">
                Switch local branch
              </div>
              {localBranches.map((br) => (
                <button
                  key={br.name}
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    if (br.name !== headBranch) onCheckoutBranch(br.name);
                  }}
                  className="w-full px-3 py-1.5 flex items-center justify-between text-left hover:bg-hover cursor-pointer"
                >
                  <span className="font-mono truncate text-primary">{br.name}</span>
                  {(br.is_head || br.name === headBranch) && (
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Center: Labeled Action Toolbar */}
        <div className="flex items-center gap-0.5 shrink-0">
          <LabeledActionBtn
            icon={<Undo2 className="w-3.5 h-3.5" />}
            label="Undo"
            title="Undo last action (Ctrl+Z)"
            onClick={onUndo}
            disabled={!activeRepo || !!busyAction}
          />
          <LabeledActionBtn
            icon={<Redo2 className="w-3.5 h-3.5" />}
            label="Redo"
            title="Redo action (Ctrl+Shift+Z)"
            onClick={onRedo}
            disabled={!activeRepo || !!busyAction}
          />
          <div className="w-px h-4 bg-subtle mx-1" />
          <LabeledActionBtn
            icon={
              <RefreshCw
                className={`w-3.5 h-3.5 ${busyAction === 'fetch' ? 'animate-spin text-cyan-400' : 'text-cyan-400'}`}
              />
            }
            label="Fetch"
            title="Fetch all remotes"
            onClick={onFetch}
            disabled={!activeRepo || !!busyAction}
          />

          {/* Split Labeled Pull */}
          {(() => {
            const isPullBusy = busyAction === 'pull' || busyAction === 'pull-and-push';
            return (
              <div className="relative flex items-center">
                <button
                  type="button"
                  disabled={!activeRepo || !!busyAction}
                  onClick={() => onPull(pullMode)}
                  title={`Pull (${pullMode.replace(/_/g, ' ')})`}
                  className={`h-7 px-2 rounded-l-md flex items-center gap-1.5 text-xs font-medium transition cursor-pointer ${
                    isPullBusy
                      ? 'bg-cyan-500/15 text-cyan-300'
                      : 'text-secondary hover:text-primary hover:bg-hover disabled:opacity-35'
                  }`}
                >
                  {isPullBusy ? (
                    <RefreshCw className="w-3.5 h-3.5 text-cyan-400 animate-spin" />
                  ) : (
                    <ArrowDownToLine className="w-3.5 h-3.5 text-cyan-400" />
                  )}
                  <span>{isPullBusy ? 'Pulling...' : 'Pull'}</span>
                  {behind > 0 && (
                    <span className="px-1 rounded bg-sky-500/15 font-mono text-[0.72rem] text-cyan-300">
                      ↓{behind}
                    </span>
                  )}
                </button>
            <button
              type="button"
              disabled={!activeRepo || !!busyAction}
              onClick={() => setOpenMenu((m) => (m === 'pull' ? null : 'pull'))}
              title="Choose pull strategy"
              className="h-7 px-1 rounded-r-md text-muted hover:text-primary hover:bg-hover disabled:opacity-35 transition cursor-pointer"
            >
              <ChevronDown className="w-3 h-3" />
            </button>

            {openMenu === 'pull' && (
              <div className="absolute left-0 top-full mt-1.5 z-50 w-64 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs">
                <div className="px-3 py-1.5 text-[0.74rem] font-medium text-muted border-b border-subtle">
                  Pull strategy
                </div>
                {pullOptions.map((opt) => {
                  const active = opt.mode === pullMode;
                  return (
                    <button
                      key={opt.mode}
                      type="button"
                      onClick={() => {
                        onChangePullMode(opt.mode);
                        setOpenMenu(null);
                        onPull(opt.mode);
                      }}
                      className="w-full px-3 py-2 flex items-start justify-between gap-2 text-left hover:bg-hover cursor-pointer"
                    >
                      <div>
                        <div className={`font-medium ${active ? 'text-cyan-300' : 'text-primary'}`}>
                          {opt.label}
                        </div>
                        <div className="text-[0.74rem] text-muted">{opt.desc}</div>
                      </div>
                      {active && <Check className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" />}
                    </button>
                  );
                })}
              </div>
            )}
              </div>
            );
          })()}

          {/* Split Labeled Push */}
          {(() => {
            const isPushBusy = busyAction === 'push' || busyAction === 'pull-and-push';
            return (
              <div className="relative flex items-center">
                <button
                  type="button"
                  disabled={!activeRepo || !!busyAction}
                  onClick={() => onPush()}
                  title="Push current branch"
                  className={`h-7 px-2 rounded-l-md flex items-center gap-1.5 text-xs font-medium transition cursor-pointer ${
                    isPushBusy
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'text-secondary hover:text-primary hover:bg-hover disabled:opacity-35'
                  }`}
                >
                  {isPushBusy ? (
                    <RefreshCw className="w-3.5 h-3.5 text-emerald-400 animate-spin" />
                  ) : (
                    <ArrowUpFromLine className="w-3.5 h-3.5 text-emerald-400" />
                  )}
                  <span>{isPushBusy ? 'Pushing...' : 'Push'}</span>
                  {ahead > 0 && (
                    <span className="px-1 rounded bg-emerald-500/15 font-mono text-[0.72rem] text-emerald-300">
                      ↑{ahead}
                    </span>
                  )}
                </button>
            <button
              type="button"
              disabled={!activeRepo || !!busyAction}
              onClick={() => setOpenMenu((m) => (m === 'push' ? null : 'push'))}
              title="Push options"
              className="h-7 px-1 rounded-r-md text-muted hover:text-primary hover:bg-hover disabled:opacity-35 transition cursor-pointer"
            >
              <ChevronDown className="w-3 h-3" />
            </button>

                {openMenu === 'push' && (
                  <div className="absolute left-0 top-full mt-1.5 z-50 w-56 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                    setOpenMenu(null);
                    onPush();
                  }}
                  className="w-full px-3 py-2 text-left hover:bg-hover text-primary font-medium cursor-pointer"
                >
                  Push
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onPullAndPush('fast_forward_if_possible');
                  }}
                  className="w-full px-3 py-2 text-left hover:bg-hover text-emerald-300 font-medium cursor-pointer"
                >
                  Pull (fast-forward) &amp; Push
                </button>
                <div className="my-1 border-t border-subtle" />
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onPush({ force_with_lease: true });
                  }}
                  className="w-full px-3 py-2 text-left hover:bg-hover text-rose-300 font-medium cursor-pointer"
                >
                  Force Push (--force-with-lease)
                </button>
              </div>
            )}
              </div>
            );
          })()}

          <div className="w-px h-4 bg-subtle mx-1" />
          <LabeledActionBtn
            icon={<GitBranch className="w-3.5 h-3.5 text-violet-400" />}
            label="Branch"
            title="Create new branch"
            onClick={onCreateBranch}
            disabled={!activeRepo}
          />
          <LabeledActionBtn
            icon={<Archive className="w-3.5 h-3.5 text-amber-400" />}
            label="Stash"
            title="Stash working tree changes"
            onClick={onStash}
            disabled={!activeRepo}
          />
          <LabeledActionBtn
            icon={<ArchiveRestore className="w-3.5 h-3.5 text-amber-300" />}
            label="Pop"
            title="Pop latest stash"
            onClick={onPopStash}
            disabled={!activeRepo}
          />

          {/* Split Terminal Launcher */}
          <div className="relative flex items-center">
            <button
              type="button"
              data-testid="topbar-terminal-btn"
              disabled={!activeRepo}
              onClick={onToggleIntegratedTerminal}
              title={`Toggle Integrated Terminal (Ctrl+\`) · New Tab (Ctrl+Shift+\`) · ${terminalShell}`}
              className={`h-7 px-2 rounded-l-md flex items-center gap-1.5 text-xs font-medium transition cursor-pointer ${
                isIntegratedTerminalOpen
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'text-secondary hover:text-primary hover:bg-hover disabled:opacity-35'
              }`}
            >
              <Terminal className="w-3.5 h-3.5 text-emerald-400" />
              <span>Terminal</span>
            </button>
            <button
              type="button"
              data-testid="topbar-terminal-menu-btn"
              disabled={!activeRepo}
              onClick={() => setOpenMenu((m) => (m === 'terminal' ? null : 'terminal'))}
              title="Terminal options"
              className={`h-7 px-1 rounded-r-md transition cursor-pointer ${
                isIntegratedTerminalOpen
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'text-muted hover:text-primary hover:bg-hover disabled:opacity-35'
              }`}
            >
              <ChevronDown className="w-3 h-3" />
            </button>

            {openMenu === 'terminal' && (
              <div className="absolute left-0 top-full mt-1.5 z-50 w-60 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs">
                <div className="px-3 py-1.5 text-[0.74rem] font-medium text-muted border-b border-subtle">
                  Integrated Terminal (In-App)
                </div>
                {integratedTerminalOptions.map((opt) => (
                  <button
                    key={opt.shell}
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      onNewIntegratedTerminal(opt.shell);
                    }}
                    className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-hover text-primary cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Terminal className="w-3.5 h-3.5 text-emerald-400" />
                      <span>{opt.label}</span>
                    </span>
                    {opt.shell === terminalShell && (
                      <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    )}
                  </button>
                ))}
                <div className="my-1 border-t border-subtle" />
                <div className="px-3 py-1 text-[0.7rem] font-medium text-muted uppercase tracking-wider">
                  External
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenTerminal();
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-hover text-primary cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Open External Terminal Window</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenTerminal('explorer');
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-hover text-primary cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
                  <span>{isMacOs ? 'Open Folder in Finder' : 'Open Folder in Explorer'}</span>
                </button>
              </div>
            )}
          </div>

          <LabeledActionBtn
            icon={<History className="w-3.5 h-3.5" />}
            label="Reflog"
            title="Inspect Git Reflog"
            onClick={onOpenReflog}
            disabled={!activeRepo}
          />

          <button
            type="button"
            data-testid="topbar-changelog-btn"
            disabled={!activeRepo}
            onClick={onOpenChangelog}
            title="Auto Changelog & Gemini AI Summary"
            className="h-7 px-2 rounded-md flex items-center gap-1.5 text-xs font-medium text-secondary hover:text-primary hover:bg-hover disabled:opacity-35 transition cursor-pointer shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden lg:inline">Changelog</span>
            {autoChangelogEnabled && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
            )}
          </button>
        </div>

        {/* Right: Sidebar/Inspector Toggles, ⌘K Command, ? Shortcuts */}
        <div className="flex items-center gap-1 shrink-0">
          {activeRepo && (
            <>
              <button
                type="button"
                onClick={onToggleSidebar}
                title="Toggle Left Sidebar (Ctrl+B)"
                className={`h-7 w-7 rounded-md flex items-center justify-center transition cursor-pointer ${
                  showSidebar
                    ? 'text-primary hover:bg-hover'
                    : 'text-muted hover:text-primary hover:bg-hover'
                }`}
              >
                <PanelLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onToggleInspector}
                title="Toggle Right Inspector (Ctrl+J)"
                className={`h-7 w-7 rounded-md flex items-center justify-center transition cursor-pointer ${
                  showInspector
                    ? 'text-primary hover:bg-hover'
                    : 'text-muted hover:text-primary hover:bg-hover'
                }`}
              >
                <PanelRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="Command Palette (Ctrl+K)"
            className="h-7 px-2.5 rounded-md bg-panel border border-subtle hover:border-strong flex items-center gap-1.5 text-xs text-secondary hover:text-primary transition cursor-pointer"
          >
            <Command className="w-3.5 h-3.5 text-muted" />
            <span className="hidden lg:inline">Command</span>
            <kbd className="text-[0.7rem] font-mono text-muted">⌘K</kbd>
          </button>

          <button
            type="button"
            onClick={onOpenShortcuts}
            title="Keyboard Shortcuts (?)"
            className="h-7 w-7 rounded-md hover:bg-hover flex items-center justify-center text-muted hover:text-primary transition cursor-pointer"
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Repo Alias & Color Popover */}
      {aliasEditor && (
        <div
          style={{ left: aliasEditor.left, top: 40 }}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-72 rounded-xl bg-card border border-strong shadow-elevated p-3 space-y-3 animate-modal-pop"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-primary">Rename Tab Alias &amp; Color</span>
            <button
              type="button"
              onClick={() => setAliasEditor(null)}
              className="p-0.5 rounded hover:bg-hover text-muted cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="space-y-1">
            <div className="text-[0.74rem] text-muted truncate font-mono">{aliasEditor.repo.name}</div>
            <input
              autoFocus
              type="text"
              maxLength={64}
              value={aliasEditor.alias}
              onChange={(e) => setAliasEditor({ ...aliasEditor, alias: e.target.value })}
              onKeyDown={async (e) => {
                if (e.key === 'Enter') {
                  await onSetRepoAlias(
                    aliasEditor.repo.path,
                    aliasEditor.alias.trim() || null,
                    aliasEditor.color,
                  );
                  setAliasEditor(null);
                }
              }}
              placeholder="Custom repo alias (optional)"
              className="w-full h-8 px-2.5 rounded-md bg-input border border-subtle focus:border-strong focus:outline-none text-xs text-primary"
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-[0.74rem] text-muted">Tab Color Tag</div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {REPO_COLOR_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  onClick={() => setAliasEditor({ ...aliasEditor, color: swatch })}
                  style={{ backgroundColor: swatch }}
                  className={`w-5 h-5 rounded-full cursor-pointer transition ${
                    aliasEditor.color === swatch
                      ? 'ring-2 ring-white ring-offset-2 ring-offset-[#191c25]'
                      : 'opacity-80 hover:opacity-100'
                  }`}
                />
              ))}
              <button
                type="button"
                onClick={() => setAliasEditor({ ...aliasEditor, alias: '', color: null })}
                className="ml-auto text-[0.74rem] text-muted hover:text-primary cursor-pointer"
              >
                Reset
              </button>
            </div>
          </div>

          <div className="flex justify-end gap-1.5 pt-1 border-t border-subtle">
            <button
              type="button"
              onClick={() => setAliasEditor(null)}
              className="px-2.5 py-1 rounded-md bg-panel border border-subtle text-xs text-secondary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                await onSetRepoAlias(
                  aliasEditor.repo.path,
                  aliasEditor.alias.trim() || null,
                  aliasEditor.color,
                );
                setAliasEditor(null);
              }}
              className="px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              Save
            </button>
          </div>
        </div>
      )}
    </header>
  );
});

function LabeledActionBtn({
  icon,
  label,
  title,
  onClick,
  disabled,
}: {
  icon: React.ReactNode;
  label: string;
  title: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="h-7 px-2 rounded-md flex items-center gap-1.5 text-xs font-medium text-secondary hover:text-primary hover:bg-hover disabled:opacity-35 transition cursor-pointer"
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
