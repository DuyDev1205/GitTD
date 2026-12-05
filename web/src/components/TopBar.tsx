import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronRight,
  Command,
  Download,
  FolderGit2,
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
  'kraken-dark': 'GitKraken Dark',
  'midnight-oled': 'Midnight OLED',
  'crisp-light': 'Crisp Light',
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
  const topChromeRef = useRef<HTMLDivElement | null>(null);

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

  const activeRepoName =
    repos.find((r) => r.path === activeRepo)?.name ||
    (activeRepo ? activeRepo.split(/[\\/]/).filter(Boolean).pop() || activeRepo : 'Welcome');

  const pullOptions: Array<{ mode: PullMode; label: string; desc: string }> = [
    {
      mode: 'fast_forward_if_possible',
      label: 'Pull (fast-forward if possible)',
      desc: 'Default GitKraken-style pull (--ff)',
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
    (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.2.0');

  return (
    <header ref={topChromeRef} className="select-none shrink-0 flex flex-col">
      {/* Row 1: Browser-style Tab Bar (h-9) */}
      <div className="h-9 bg-tabbar border-b border-subtle px-2.5 flex items-end justify-between gap-2">
        <div className="flex items-end gap-1 min-w-0 h-full pt-1">
          <div className="flex items-center gap-1.5 pr-2.5 pb-1.5 shrink-0">
            <GitTdLogo size={20} />
            <span className="font-bold tracking-tight text-xs text-primary">Git TD</span>
          </div>

          <div className="flex items-end gap-0.5 overflow-x-auto h-full">
            {repos.map((repo) => {
              const isActive = repo.path === activeRepo;
              return (
                <div
                  key={repo.path}
                  onClick={() => onSelectRepo(repo.path)}
                  title={repo.path}
                  className={`group h-[31px] flex items-center gap-1.5 pl-2.5 pr-1.5 rounded-t-md text-xs font-medium border-t border-x cursor-pointer transition shrink-0 ${
                    isActive
                      ? 'bg-toolbar border-subtle text-primary relative z-10 -mb-px pb-px'
                      : 'bg-panel/45 border-transparent text-secondary hover:bg-hover/60 hover:text-primary'
                  }`}
                >
                  <FolderGit2
                    className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-emerald-400' : 'text-muted'}`}
                  />
                  <span className="max-w-[140px] truncate">{repo.name}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseRepo(repo.path);
                    }}
                    title="Close repository tab"
                    className="p-0.5 rounded opacity-60 group-hover:opacity-100 hover:bg-hover text-muted hover:text-primary cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}

            {activeRepo === null && (
              <div className="h-[31px] flex items-center gap-1.5 px-3 rounded-t-md text-xs font-medium bg-toolbar border-t border-x border-subtle text-cyan-300 relative z-10 -mb-px pb-px shrink-0">
                <span>New Tab</span>
              </div>
            )}

            <button
              type="button"
              onClick={onNewTab}
              title="New Tab / Open, Init or Clone Repository"
              className="mb-1 ml-1 flex items-center justify-center w-6 h-6 rounded-md text-secondary hover:text-primary hover:bg-hover transition shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Right: Update Pill, Accounts, Security, Theme, Mode */}
        <div className="flex items-center gap-1.5 pb-1 shrink-0">
          <button
            type="button"
            onClick={onOpenUpdates}
            title={
              updateInfo?.update_available
                ? `Update available: v${updateInfo.latest_version}`
                : `Git TD v${appVersion} — Check for updates`
            }
            className={`flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold transition cursor-pointer ${
              updateInfo?.update_available
                ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-300 hover:bg-emerald-500/30 animate-pulse'
                : 'bg-panel border-subtle text-secondary hover:text-primary hover:border-strong'
            }`}
          >
            <Download className="w-3 h-3" />
            <span>
              {updateInfo?.update_available ? `v${updateInfo.latest_version} Ready` : `v${appVersion}`}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenIntegrations}
            className="flex items-center gap-1 px-2 py-0.5 rounded-md border border-subtle bg-panel hover:border-cyan-500/50 text-[11px] text-primary transition cursor-pointer"
            title="Integrations Hub (GitHub / GitLab / Bitbucket)"
          >
            <Users className="w-3 h-3 text-cyan-400" />
            <span className="font-semibold">{accounts.length}</span>
            <span className="hidden md:inline text-secondary">Accounts</span>
          </button>

          <button
            type="button"
            onClick={onOpenSecurity}
            className={`flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium transition cursor-pointer ${
              secretFindingsCount > 0
                ? 'bg-rose-500/15 border-rose-500/50 text-rose-300 hover:bg-rose-500/25'
                : vaultUnlocked
                  ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300 hover:bg-emerald-500/25'
                  : 'bg-amber-500/10 border-amber-500/40 text-amber-300 hover:bg-amber-500/20'
            }`}
            title="Security Center (Vault, SSH, GPG, Secret Guard, Audit Log)"
          >
            {secretFindingsCount > 0 ? (
              <ShieldAlert className="w-3 h-3 text-rose-400" />
            ) : vaultUnlocked ? (
              <ShieldCheck className="w-3 h-3 text-emerald-400" />
            ) : (
              <Lock className="w-3 h-3 text-amber-400" />
            )}
            <span className="hidden lg:inline">
              {secretFindingsCount > 0
                ? `${secretFindingsCount} Secret${secretFindingsCount > 1 ? 's' : ''}`
                : vaultUnlocked
                  ? 'Vault Open'
                  : 'Vault Locked'}
            </span>
          </button>

          <button
            type="button"
            onClick={onCycleTheme}
            className="flex items-center gap-1 px-2 py-0.5 rounded-md border border-subtle bg-panel hover:border-strong text-[11px] text-secondary hover:text-primary transition cursor-pointer"
            title={`Theme: ${THEME_LABELS[theme]} (click to switch)`}
          >
            {theme === 'crisp-light' ? (
              <Sun className="w-3 h-3 text-amber-500" />
            ) : theme === 'midnight-oled' ? (
              <Sparkles className="w-3 h-3 text-violet-400" />
            ) : (
              <Moon className="w-3 h-3 text-cyan-400" />
            )}
            <span className="hidden xl:inline">{THEME_LABELS[theme]}</span>
          </button>

          <button
            type="button"
            onClick={onToggleDemoMode}
            title={
              mode === 'demo'
                ? serverAvailable
                  ? 'Demo Repo Active — Click to switch back to Live Backend'
                  : 'Standalone Web Demo Mode'
                : 'Connected to Rust Backend — Click to preview Demo Repo'
            }
            className={`text-[10px] font-bold px-1.5 py-0.5 rounded border transition cursor-pointer ${
              mode === 'demo'
                ? 'bg-violet-500/15 text-violet-300 border-violet-500/40 hover:bg-violet-500/25'
                : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25'
            }`}
          >
            {mode === 'demo' ? 'DEMO' : mode.toUpperCase()}
          </button>
        </div>
      </div>

      {/* Row 2: GitKraken Action Toolbar (h-12) */}
      <div className="h-12 bg-toolbar border-b border-subtle px-3 flex items-center justify-between gap-3">
        {/* Left: REPOSITORY > BRANCH Breadcrumb */}
        <div className="relative flex items-center gap-1.5 min-w-0 max-w-[280px]">
          <div className="flex items-center gap-1 px-2 py-1 rounded-md bg-panel/70 border border-subtle min-w-0">
            <span className="text-[11px] font-bold uppercase tracking-wider text-secondary truncate max-w-[115px]">
              {activeRepoName}
            </span>
            {activeRepo && (
              <>
                <ChevronRight className="w-3 h-3 text-muted shrink-0" />
                <button
                  type="button"
                  onClick={() => setOpenMenu((m) => (m === 'branch' ? null : 'branch'))}
                  className="flex items-center gap-1 text-xs font-mono font-bold text-emerald-300 hover:text-emerald-200 min-w-0 cursor-pointer"
                  title="Switch branch"
                >
                  <GitBranch className="w-3 h-3 shrink-0" />
                  <span className="truncate max-w-[105px]">{headBranch || 'HEAD'}</span>
                  <ChevronDown className="w-3 h-3 text-muted shrink-0" />
                </button>
              </>
            )}
          </div>

          {openMenu === 'branch' && activeRepo && (
            <div className="absolute left-0 top-full mt-1 z-50 w-60 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs max-h-72 overflow-y-auto">
              <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-muted border-b border-subtle">
                Switch Local Branch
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

        {/* Center: GitKraken Icon-over-Label Action Cluster */}
        <div className="flex items-center gap-0.5 shrink-0">
          <StackedBtn
            icon={<Undo2 className="w-4 h-4" />}
            label="Undo"
            onClick={onUndo}
            disabled={!activeRepo || !!busyAction}
          />
          <StackedBtn
            icon={<Redo2 className="w-4 h-4" />}
            label="Redo"
            onClick={onRedo}
            disabled={!activeRepo || !!busyAction}
          />
          <div className="w-px h-7 bg-subtle mx-1.5" />
          <StackedBtn
            icon={
              <RefreshCw
                className={`w-4 h-4 ${busyAction === 'fetch' ? 'animate-spin text-cyan-400' : 'text-cyan-400'}`}
              />
            }
            label="Fetch"
            onClick={onFetch}
            disabled={!activeRepo || !!busyAction}
          />

          {/* Split Pull Button */}
          <div className="relative flex items-center">
            <StackedBtn
              icon={<ArrowDownToLine className="w-4 h-4 text-cyan-400" />}
              label="Pull"
              badge={behind > 0 ? behind : undefined}
              badgeTone="cyan"
              onClick={() => onPull(pullMode)}
              disabled={!activeRepo || !!busyAction}
              title={`Pull (${pullMode.replace(/_/g, ' ')})`}
            />
            <button
              type="button"
              disabled={!activeRepo || !!busyAction}
              onClick={() => setOpenMenu((m) => (m === 'pull' ? null : 'pull'))}
              title="Choose Pull strategy"
              className="h-9 px-0.5 rounded-r hover:bg-hover text-muted hover:text-primary disabled:opacity-40 cursor-pointer"
            >
              <ChevronDown className="w-3 h-3" />
            </button>

            {openMenu === 'pull' && (
              <div className="absolute left-0 top-full mt-1 z-50 w-64 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs">
                <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-muted border-b border-subtle">
                  Pull Strategy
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
                        <div className="text-[10px] text-muted">{opt.desc}</div>
                      </div>
                      {active && <Check className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Split Push Button */}
          <div className="relative flex items-center">
            <StackedBtn
              icon={<ArrowUpFromLine className="w-4 h-4 text-emerald-400" />}
              label="Push"
              badge={ahead > 0 ? ahead : undefined}
              badgeTone="emerald"
              onClick={() => onPush()}
              disabled={!activeRepo || !!busyAction}
              title="Push current branch"
            />
            <button
              type="button"
              disabled={!activeRepo || !!busyAction}
              onClick={() => setOpenMenu((m) => (m === 'push' ? null : 'push'))}
              title="Push options"
              className="h-9 px-0.5 rounded-r hover:bg-hover text-muted hover:text-primary disabled:opacity-40 cursor-pointer"
            >
              <ChevronDown className="w-3 h-3" />
            </button>

            {openMenu === 'push' && (
              <div className="absolute left-0 top-full mt-1 z-50 w-60 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs">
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

          <div className="w-px h-7 bg-subtle mx-1.5" />
          <StackedBtn
            icon={<GitBranch className="w-4 h-4 text-violet-400" />}
            label="Branch"
            onClick={onCreateBranch}
            disabled={!activeRepo}
          />
          <StackedBtn
            icon={<Archive className="w-4 h-4 text-amber-400" />}
            label="Stash"
            onClick={onStash}
            disabled={!activeRepo}
          />
          <StackedBtn
            icon={<ArchiveRestore className="w-4 h-4 text-amber-300" />}
            label="Pop"
            onClick={onPopStash}
            disabled={!activeRepo}
          />
          <StackedBtn
            icon={<History className="w-4 h-4 text-secondary" />}
            label="Reflog"
            onClick={onOpenReflog}
            disabled={!activeRepo}
          />
        </div>

        {/* Right: Command Palette & Updates */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-subtle bg-panel text-secondary hover:text-primary hover:border-strong text-xs transition cursor-pointer"
            title="Command Palette (Ctrl+K)"
          >
            <Command className="w-3.5 h-3.5 text-muted" />
            <span>Command</span>
            <kbd className="text-[10px] font-mono px-1 rounded bg-card border border-subtle text-muted">
              Ctrl+K
            </kbd>
          </button>

          <button
            type="button"
            onClick={onOpenUpdates}
            className="px-2.5 py-1 rounded-md border border-subtle bg-panel hover:border-emerald-500/50 text-xs text-secondary hover:text-primary flex items-center gap-1.5 transition cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden sm:inline">Updates</span>
          </button>
        </div>
      </div>
    </header>
  );
}

function StackedBtn({
  icon,
  label,
  badge,
  badgeTone = 'emerald',
  onClick,
  disabled,
  title,
}: {
  icon: React.ReactNode;
  label: string;
  badge?: number;
  badgeTone?: 'emerald' | 'cyan';
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title ?? label}
      className="relative flex flex-col items-center justify-center min-w-[46px] h-10 px-2 rounded-md text-secondary hover:text-primary hover:bg-hover disabled:opacity-40 transition cursor-pointer"
    >
      <div className="relative">
        {icon}
        {badge !== undefined && badge > 0 && (
          <span
            className={`absolute -top-1.5 -right-3 px-1 min-w-[15px] h-3.5 inline-flex items-center justify-center rounded-full text-[9px] font-bold ${
              badgeTone === 'cyan'
                ? 'bg-cyan-500 text-slate-950'
                : 'bg-emerald-500 text-slate-950'
            }`}
          >
            {badge}
          </span>
        )}
      </div>
      <span className="text-[10px] font-medium leading-none mt-1">{label}</span>
    </button>
  );
}
