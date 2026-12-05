import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  Command,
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
} from 'lucide-react';
import type {
  AppMode,
  ProviderAccount,
  PullMode,
  RepoSummary,
  SecurityStatusResponse,
  ThemeName,
} from '../types/api';
import { GitTdLogo } from './Logo';

interface TopBarProps {
  mode: AppMode;
  serverAvailable: boolean;
  repos: RepoSummary[];
  activeRepo: string | null;
  ahead: number;
  behind: number;
  busyAction: string | null;
  theme: ThemeName;
  accounts: ProviderAccount[];
  securityStatus: SecurityStatusResponse | null;
  secretFindingsCount: number;
  onSelectRepo: (path: string) => void;
  onOpenRepoModal: () => void;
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
  ahead,
  behind,
  busyAction,
  theme,
  accounts,
  securityStatus,
  secretFindingsCount,
  onSelectRepo,
  onOpenRepoModal,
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
  onCycleTheme,
  onToggleDemoMode,
}: TopBarProps) {
  const vaultUnlocked = securityStatus?.vault_unlocked ?? false;
  const [openMenu, setOpenMenu] = useState<'pull' | 'push' | null>(null);
  const clusterRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (clusterRef.current && !clusterRef.current.contains(e.target as Node)) {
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

  return (
    <header className="h-12 bg-panel border-b border-subtle flex items-center justify-between px-3 gap-2 select-none shrink-0">
      {/* Left: Brand + Repo Tabs */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="flex items-center gap-2 pr-2 border-r border-subtle shrink-0">
          <GitTdLogo size={26} />
          <div className="leading-tight">
            <div className="flex items-center gap-1.5">
              <span className="font-bold tracking-tight text-[13px] text-primary">Git TD</span>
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
                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border transition cursor-pointer ${
                  mode === 'demo'
                    ? 'bg-violet-500/15 text-violet-300 border-violet-500/40 hover:bg-violet-500/25'
                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25'
                }`}
              >
                {mode === 'demo' ? 'DEMO' : mode.toUpperCase()}
              </button>
            </div>
          </div>
        </div>

        {/* Repo Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto max-w-[340px] py-1">
          {repos.map((repo) => {
            const isActive = repo.path === activeRepo;
            return (
              <button
                key={repo.path}
                type="button"
                onClick={() => onSelectRepo(repo.path)}
                title={repo.path}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-card border-emerald-500/50 text-primary shadow-sm'
                    : 'bg-transparent border-transparent text-secondary hover:bg-hover hover:text-primary'
                }`}
              >
                <FolderGit2 className={`w-3.5 h-3.5 ${isActive ? 'text-emerald-400' : 'text-muted'}`} />
                <span className="max-w-[130px] truncate">{repo.name}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={onOpenRepoModal}
            title="Open, Init, or Clone Repository"
            className="flex items-center justify-center w-7 h-7 rounded-md border border-subtle bg-card text-secondary hover:text-primary hover:border-strong transition shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Center: Git Action Cluster */}
      <div
        ref={clusterRef}
        className="flex items-center gap-1 bg-canvas/70 border border-subtle rounded-lg p-1 shrink-0"
      >
        <ToolbarBtn icon={<Undo2 className="w-3.5 h-3.5" />} label="Undo" onClick={onUndo} title="Undo last action" />
        <ToolbarBtn icon={<Redo2 className="w-3.5 h-3.5" />} label="Redo" onClick={onRedo} title="Redo last action" />
        <div className="w-px h-4 bg-subtle mx-0.5" />
        <ToolbarBtn
          icon={<RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'fetch' ? 'animate-spin text-cyan-400' : ''}`} />}
          label="Fetch"
          onClick={onFetch}
          disabled={!!busyAction}
        />

        {/* Split Pull Button */}
        <div className="relative flex items-center">
          <ToolbarBtn
            icon={<ArrowDownToLine className="w-3.5 h-3.5 text-cyan-400" />}
            label="Pull"
            badge={behind > 0 ? behind : undefined}
            badgeTone="cyan"
            onClick={() => onPull(pullMode)}
            disabled={!!busyAction}
            title={`Pull (${pullMode.replace(/_/g, ' ')})`}
          />
          <button
            type="button"
            disabled={!!busyAction}
            onClick={() => setOpenMenu((m) => (m === 'pull' ? null : 'pull'))}
            title="Choose Pull mode"
            className="px-1 py-1 rounded-r-md text-secondary hover:text-primary hover:bg-hover disabled:opacity-45 cursor-pointer"
          >
            <ChevronDown className="w-3 h-3" />
          </button>

          {openMenu === 'pull' && (
            <div className="absolute left-0 top-full mt-1.5 z-50 w-64 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs">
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
          <ToolbarBtn
            icon={<ArrowUpFromLine className="w-3.5 h-3.5 text-emerald-400" />}
            label="Push"
            badge={ahead > 0 ? ahead : undefined}
            badgeTone="emerald"
            onClick={() => onPush()}
            disabled={!!busyAction}
            title="Push current branch"
          />
          <button
            type="button"
            disabled={!!busyAction}
            onClick={() => setOpenMenu((m) => (m === 'push' ? null : 'push'))}
            title="Push options"
            className="px-1 py-1 rounded-r-md text-secondary hover:text-primary hover:bg-hover disabled:opacity-45 cursor-pointer"
          >
            <ChevronDown className="w-3 h-3" />
          </button>

          {openMenu === 'push' && (
            <div className="absolute left-0 top-full mt-1.5 z-50 w-60 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs">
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
        <div className="w-px h-4 bg-subtle mx-0.5" />
        <ToolbarBtn
          icon={<GitBranch className="w-3.5 h-3.5 text-violet-400" />}
          label="Branch"
          onClick={onCreateBranch}
        />
        <ToolbarBtn
          icon={<Archive className="w-3.5 h-3.5 text-amber-400" />}
          label="Stash"
          onClick={onStash}
        />
        <ToolbarBtn
          icon={<ArchiveRestore className="w-3.5 h-3.5 text-amber-300" />}
          label="Pop"
          onClick={onPopStash}
        />
        <ToolbarBtn
          icon={<History className="w-3.5 h-3.5 text-secondary" />}
          label="Reflog"
          onClick={onOpenReflog}
          title="Open Git Reflog"
        />
      </div>

      {/* Right: Command Palette, Accounts, Security Shield, Theme */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onOpenCommandPalette}
          className="hidden xl:flex items-center gap-2 px-2.5 py-1 rounded-md border border-subtle bg-input text-secondary hover:text-primary hover:border-strong text-xs transition cursor-pointer"
          title="Command Palette (Ctrl+K)"
        >
          <Command className="w-3.5 h-3.5 text-muted" />
          <span>Command</span>
          <kbd className="text-[10px] font-mono px-1 py-0.2 rounded bg-card border border-subtle text-muted">
            Ctrl+K
          </kbd>
        </button>

        <button
          type="button"
          onClick={onOpenIntegrations}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-subtle bg-card hover:border-cyan-500/50 text-xs text-primary transition cursor-pointer"
          title="Integrations Hub (GitHub / GitLab / Bitbucket)"
        >
          <Users className="w-3.5 h-3.5 text-cyan-400" />
          <span className="font-medium">{accounts.length}</span>
          <span className="hidden md:inline text-secondary">Accounts</span>
        </button>

        <button
          type="button"
          onClick={onOpenSecurity}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium transition cursor-pointer ${
            secretFindingsCount > 0
              ? 'bg-rose-500/15 border-rose-500/50 text-rose-300 hover:bg-rose-500/25'
              : vaultUnlocked
                ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300 hover:bg-emerald-500/25'
                : 'bg-amber-500/10 border-amber-500/40 text-amber-300 hover:bg-amber-500/20'
          }`}
          title="Security Center (Vault, SSH, GPG, Secret Guard, Audit Log)"
        >
          {secretFindingsCount > 0 ? (
            <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
          ) : vaultUnlocked ? (
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
          ) : (
            <Lock className="w-3.5 h-3.5 text-amber-400" />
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
          className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-subtle bg-card hover:border-strong text-xs text-secondary hover:text-primary transition cursor-pointer"
          title={`Theme: ${THEME_LABELS[theme]} (click to switch)`}
        >
          {theme === 'crisp-light' ? (
            <Sun className="w-3.5 h-3.5 text-amber-500" />
          ) : theme === 'midnight-oled' ? (
            <Sparkles className="w-3.5 h-3.5 text-violet-400" />
          ) : (
            <Moon className="w-3.5 h-3.5 text-cyan-400" />
          )}
          <span className="hidden 2xl:inline">{THEME_LABELS[theme]}</span>
        </button>
      </div>
    </header>
  );
}

function ToolbarBtn({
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
      className="relative flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-secondary hover:text-primary hover:bg-hover disabled:opacity-45 transition cursor-pointer"
    >
      {icon}
      <span className="hidden lg:inline">{label}</span>
      {badge !== undefined && badge > 0 && (
        <span
          className={`ml-0.5 px-1 min-w-[16px] h-4 inline-flex items-center justify-center rounded-full text-[10px] font-bold ${
            badgeTone === 'cyan'
              ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
              : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
          }`}
        >
          {badge}
        </span>
      )}
    </button>
  );
}
