import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  Command,
  Download,
  GitBranch,
  History,
  Lock,
  Moon,
  Plus,
  Redo2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  Undo2,
  Users,
  X,
} from 'lucide-react';
import type {
  AppMode,
  BranchRef,
  ProviderAccount,
  PullMode,
  RepoSummary,
  SecurityStatusResponse,
  ThemeName,
  UpdateCheckResponse,
} from '../types/api';
import { GitTdLogo } from './Logo';

interface TopBarProps {
  mode: AppMode;
  serverAvailable: boolean;
  repos: RepoSummary[];
  activeRepo: string | null;
  headBranch: string | null;
  localBranches: BranchRef[];
  ahead: number;
  behind: number;
  busyAction: string | null;
  theme: ThemeName;
  accounts: ProviderAccount[];
  securityStatus: SecurityStatusResponse | null;
  secretFindingsCount: number;
  updateInfo: UpdateCheckResponse | null;
  onSelectRepo: (path: string) => void;
  onCloseRepo: (path: string) => void;
  onNewTab: () => void;
  onCheckoutBranch: (name: string) => void;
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
  onOpenIntegrations: () => void;
  onOpenSecurity: () => void;
  onOpenReflog: () => void;
  onOpenUpdates: () => void;
  onCycleTheme: () => void;
  onToggleDemoMode: () => void;
}

const THEME_LABELS: Record<ThemeName, string> = {
  'studio-dark': 'Studio Dark',
  'zed-obsidian': 'Zed Obsidian',
  'studio-light': 'Studio Light',
};

export function TopBar({
  mode,
  serverAvailable,
  repos,
  activeRepo,
  headBranch,
  localBranches,
  ahead,
  behind,
  busyAction,
  theme,
  accounts,
  securityStatus,
  secretFindingsCount,
  updateInfo,
  onSelectRepo,
  onCloseRepo,
  onNewTab,
  onCheckoutBranch,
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
  onOpenIntegrations,
  onOpenSecurity,
  onOpenReflog,
  onOpenUpdates,
  onCycleTheme,
  onToggleDemoMode,
}: TopBarProps) {
  const vaultUnlocked = securityStatus?.vault_unlocked ?? false;
  const [openMenu, setOpenMenu] = useState<'pull' | 'push' | 'branch' | null>(null);
  const topChromeRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (topChromeRef.current && !topChromeRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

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

  const appVersion =
    updateInfo?.current_version ??
    (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.3.0');

  return (
    <header
      ref={topChromeRef}
      className="h-11 bg-canvas border-b border-subtle px-3 flex items-center justify-between gap-2 select-none shrink-0"
    >
      {/* Left: Logo + Sleek Pill Repo Tabs + Branch Switcher */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onNewTab}
          title="Git TD — Home / New Tab"
          className="flex items-center gap-1.5 pr-2 border-r border-subtle shrink-0 cursor-pointer hover:opacity-85 transition"
        >
          <GitTdLogo size={18} />
          <span className="font-semibold tracking-tight text-[13px] text-primary">Git TD</span>
        </button>

        {/* Compact Pill Repo Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto max-w-[290px]">
          {repos.map((repo) => {
            const isActive = repo.path === activeRepo;
            return (
              <div
                key={repo.path}
                onClick={() => onSelectRepo(repo.path)}
                title={repo.path}
                className={`group h-7 flex items-center gap-1.5 pl-2.5 pr-1.5 rounded-md text-xs font-medium cursor-pointer transition shrink-0 ${
                  isActive
                    ? 'bg-card text-primary border border-subtle'
                    : 'text-secondary hover:bg-hover hover:text-primary border border-transparent'
                }`}
              >
                <span className="max-w-[118px] truncate">{repo.name}</span>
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
          <button
            type="button"
            onClick={onNewTab}
            title="New Tab / Open Repository"
            className="w-7 h-7 rounded-md flex items-center justify-center text-muted hover:text-primary hover:bg-hover transition shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Quiet Branch Quick-Checkout Pill */}
        {activeRepo && (
          <div className="relative pl-1 border-l border-subtle shrink-0">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'branch' ? null : 'branch'))}
              title="Switch local branch"
              className="h-7 px-2 rounded-md hover:bg-hover flex items-center gap-1.5 text-xs font-mono text-secondary hover:text-primary transition cursor-pointer"
            >
              <GitBranch className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="max-w-[120px] truncate">{headBranch || 'HEAD'}</span>
              <ChevronDown className="w-3 h-3 text-muted shrink-0" />
            </button>

            {openMenu === 'branch' && (
              <div className="absolute left-0 top-full mt-1.5 z-50 w-60 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs max-h-72 overflow-y-auto">
                <div className="px-3 py-1.5 text-[11px] font-medium text-muted border-b border-subtle">
                  Switch branch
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
        )}
      </div>

      {/* Center: Calm Ghost Icon Toolbar */}
      <div className="flex items-center gap-0.5 shrink-0">
        <GhostBtn
          icon={<Undo2 className="w-[15px] h-[15px]" />}
          title="Undo"
          onClick={onUndo}
          disabled={!activeRepo || !!busyAction}
        />
        <GhostBtn
          icon={<Redo2 className="w-[15px] h-[15px]" />}
          title="Redo"
          onClick={onRedo}
          disabled={!activeRepo || !!busyAction}
        />
        <div className="w-px h-4 bg-subtle mx-1" />
        <GhostBtn
          icon={
            <RefreshCw
              className={`w-[15px] h-[15px] ${busyAction === 'fetch' ? 'animate-spin text-cyan-400' : ''}`}
            />
          }
          title="Fetch all remotes"
          onClick={onFetch}
          disabled={!activeRepo || !!busyAction}
        />

        {/* Split Pull Ghost Button */}
        <div className="relative flex items-center">
          <button
            type="button"
            disabled={!activeRepo || !!busyAction}
            onClick={() => onPull(pullMode)}
            title={`Pull (${pullMode.replace(/_/g, ' ')})`}
            className="h-7 px-2 rounded-l-md flex items-center gap-1 text-xs text-secondary hover:text-primary hover:bg-hover disabled:opacity-35 transition cursor-pointer"
          >
            <ArrowDownToLine className="w-[15px] h-[15px]" />
            {behind > 0 && (
              <span className="font-mono text-[11px] font-medium text-cyan-400">↓{behind}</span>
            )}
          </button>
          <button
            type="button"
            disabled={!activeRepo || !!busyAction}
            onClick={() => setOpenMenu((m) => (m === 'pull' ? null : 'pull'))}
            title="Pull strategy"
            className="h-7 px-1 rounded-r-md text-muted hover:text-primary hover:bg-hover disabled:opacity-35 transition cursor-pointer"
          >
            <ChevronDown className="w-3 h-3" />
          </button>

          {openMenu === 'pull' && (
            <div className="absolute left-0 top-full mt-1.5 z-50 w-64 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs">
              <div className="px-3 py-1.5 text-[11px] font-medium text-muted border-b border-subtle">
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
                      <div className="text-[11px] text-muted">{opt.desc}</div>
                    </div>
                    {active && <Check className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Split Push Ghost Button */}
        <div className="relative flex items-center">
          <button
            type="button"
            disabled={!activeRepo || !!busyAction}
            onClick={() => onPush()}
            title="Push current branch"
            className="h-7 px-2 rounded-l-md flex items-center gap-1 text-xs text-secondary hover:text-primary hover:bg-hover disabled:opacity-35 transition cursor-pointer"
          >
            <ArrowUpFromLine className="w-[15px] h-[15px]" />
            {ahead > 0 && (
              <span className="font-mono text-[11px] font-medium text-emerald-400">↑{ahead}</span>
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

        <div className="w-px h-4 bg-subtle mx-1" />
        <GhostBtn
          icon={<GitBranch className="w-[15px] h-[15px]" />}
          title="New branch"
          onClick={onCreateBranch}
          disabled={!activeRepo}
        />
        <GhostBtn
          icon={<Archive className="w-[15px] h-[15px]" />}
          title="Stash changes"
          onClick={onStash}
          disabled={!activeRepo}
        />
        <GhostBtn
          icon={<ArchiveRestore className="w-[15px] h-[15px]" />}
          title="Pop latest stash"
          onClick={onPopStash}
          disabled={!activeRepo}
        />
        <GhostBtn
          icon={<History className="w-[15px] h-[15px]" />}
          title="Reflog"
          onClick={onOpenReflog}
          disabled={!activeRepo}
        />
      </div>

      {/* Right: ⌘K, Accounts, Security, Updates, Theme, Mode */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onOpenCommandPalette}
          title="Command Palette (Ctrl+K)"
          className="h-7 px-2 rounded-md hover:bg-hover flex items-center gap-1 text-xs text-secondary hover:text-primary transition cursor-pointer"
        >
          <Command className="w-3.5 h-3.5 text-muted" />
          <kbd className="hidden xl:inline text-[11px] font-mono text-muted">⌘K</kbd>
        </button>

        <button
          type="button"
          onClick={onOpenIntegrations}
          title="Integrations Hub (GitHub / GitLab / Bitbucket)"
          className="h-7 px-2 rounded-md hover:bg-hover flex items-center gap-1.5 text-xs text-secondary hover:text-primary transition cursor-pointer"
        >
          <Users className="w-3.5 h-3.5 text-muted" />
          <span className="font-mono text-[11px]">{accounts.length}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSecurity}
          title="Security Center (Vault, SSH, GPG, Secret Guard, Audit)"
          className={`h-7 px-2 rounded-md hover:bg-hover flex items-center gap-1.5 text-xs transition cursor-pointer ${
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
          {secretFindingsCount > 0 && (
            <span className="font-mono text-[11px] font-medium">{secretFindingsCount}</span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenUpdates}
          title={
            updateInfo?.update_available
              ? `Update available: v${updateInfo.latest_version}`
              : `Git TD v${appVersion} — Check for updates`
          }
          className="relative h-7 px-2 rounded-md hover:bg-hover flex items-center gap-1 text-xs text-secondary hover:text-primary transition cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          {updateInfo?.update_available && (
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
          )}
        </button>

        <button
          type="button"
          onClick={onCycleTheme}
          title={`Theme: ${THEME_LABELS[theme]} (click to switch)`}
          className="h-7 w-7 rounded-md hover:bg-hover flex items-center justify-center text-secondary hover:text-primary transition cursor-pointer"
        >
          {theme === 'studio-light' ? (
            <Sun className="w-3.5 h-3.5 text-amber-500" />
          ) : theme === 'zed-obsidian' ? (
            <Sparkles className="w-3.5 h-3.5 text-sky-400" />
          ) : (
            <Moon className="w-3.5 h-3.5 text-indigo-400" />
          )}
        </button>

        <button
          type="button"
          onClick={onToggleDemoMode}
          title={
            mode === 'demo'
              ? serverAvailable
                ? 'Demo Repo active — click to return to Local Backend'
                : 'Standalone Web Demo Mode'
              : 'Local Backend — click to preview Demo Repo'
          }
          className="h-6 px-1.5 rounded text-[10px] font-mono font-medium text-muted hover:text-primary hover:bg-hover transition cursor-pointer"
        >
          {mode === 'demo' ? 'DEMO' : 'LOCAL'}
        </button>
      </div>
    </header>
  );
}

function GhostBtn({
  icon,
  title,
  onClick,
  disabled,
}: {
  icon: React.ReactNode;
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
      className="h-7 w-7 rounded-md flex items-center justify-center text-secondary hover:text-primary hover:bg-hover disabled:opacity-35 transition cursor-pointer"
    >
      {icon}
    </button>
  );
}
