import { useEffect, useState } from 'react';
import {
  Download,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  HardDrive,
  Play,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { QuickPath, RepoSummary } from '../types/api';
import { GitTdLogo } from './Logo';

interface WelcomeScreenProps {
  recentRepos: RepoSummary[];
  onPickFolderNative: () => void;
  onOpenBrowseAt: (path?: string) => void;
  onOpenCloneModal: () => void;
  onOpenInitModal: () => void;
  onOpenRepo: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onPreviewDemo: () => void;
}

export function WelcomeScreen({
  recentRepos,
  onPickFolderNative,
  onOpenBrowseAt,
  onOpenCloneModal,
  onOpenInitModal,
  onOpenRepo,
  onRemoveRecent,
  onPreviewDemo,
}: WelcomeScreenProps) {
  const [drives, setDrives] = useState<string[]>([]);
  const [quickPaths, setQuickPaths] = useState<QuickPath[]>([]);

  useEffect(() => {
    api
      .browseFs()
      .then((res) => {
        setDrives(res.drives ?? []);
        setQuickPaths(res.quick_paths ?? []);
      })
      .catch(() => {});
  }, []);

  return (
    <div className="flex-1 bg-canvas overflow-y-auto p-6 lg:p-10">
      <div className="max-w-5xl mx-auto space-y-8">
        {/* Hero */}
        <div className="flex items-center justify-between flex-wrap gap-4 pb-6 border-b border-subtle">
          <div className="flex items-center gap-3.5">
            <GitTdLogo size={44} />
            <div>
              <h1 className="text-xl font-bold tracking-tight text-primary">
                Welcome to Git TD
              </h1>
              <p className="text-xs text-secondary mt-0.5">
                Fast, pure-Rust GitKraken-inspired Git client with Argon2id vault &amp; Pre-Commit Secret Guard
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onPreviewDemo}
            className="px-3.5 py-2 rounded-lg bg-violet-500/15 border border-violet-500/45 hover:bg-violet-500/25 text-violet-300 text-xs font-semibold flex items-center gap-2 transition cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            Preview Interactive Demo Repo
          </button>
        </div>

        {/* Primary Action Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="p-4 rounded-xl bg-panel border border-subtle hover:border-emerald-500/50 transition flex flex-col justify-between gap-3">
            <div>
              <div className="w-9 h-9 rounded-lg bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center mb-3">
                <FolderOpen className="w-4 h-4 text-emerald-400" />
              </div>
              <h2 className="text-sm font-bold text-primary">Open Local Repo</h2>
              <p className="text-xs text-secondary mt-1">
                Pick a folder using native Explorer or browse drives.
              </p>
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={onPickFolderNative}
                className="flex-1 py-1.5 px-2.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                Choose Folder...
              </button>
              <button
                type="button"
                onClick={() => onOpenBrowseAt()}
                className="py-1.5 px-2.5 rounded-md bg-card border border-subtle hover:border-strong text-xs text-primary cursor-pointer"
              >
                Browse
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenCloneModal}
            className="text-left p-4 rounded-xl bg-panel border border-subtle hover:border-cyan-500/50 transition flex flex-col justify-between gap-3 cursor-pointer"
          >
            <div>
              <div className="w-9 h-9 rounded-lg bg-cyan-500/15 border border-cyan-500/40 flex items-center justify-center mb-3">
                <Download className="w-4 h-4 text-cyan-400" />
              </div>
              <h2 className="text-sm font-bold text-primary">Clone Repository</h2>
              <p className="text-xs text-secondary mt-1">
                Clone from GitHub, GitLab, Bitbucket, or any SSH/HTTPS remote.
              </p>
            </div>
            <span className="text-xs font-semibold text-cyan-300">Open Clone Wizard →</span>
          </button>

          <button
            type="button"
            onClick={onOpenInitModal}
            className="text-left p-4 rounded-xl bg-panel border border-subtle hover:border-violet-500/50 transition flex flex-col justify-between gap-3 cursor-pointer"
          >
            <div>
              <div className="w-9 h-9 rounded-lg bg-violet-500/15 border border-violet-500/40 flex items-center justify-center mb-3">
                <FolderPlus className="w-4 h-4 text-violet-400" />
              </div>
              <h2 className="text-sm font-bold text-primary">Init New Repo</h2>
              <p className="text-xs text-secondary mt-1">
                Initialize a fresh local Git repository with custom default branch.
              </p>
            </div>
            <span className="text-xs font-semibold text-violet-300">Create Repository →</span>
          </button>

          <button
            type="button"
            onClick={onPreviewDemo}
            className="text-left p-4 rounded-xl bg-panel border border-subtle hover:border-amber-500/50 transition flex flex-col justify-between gap-3 cursor-pointer"
          >
            <div>
              <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/40 flex items-center justify-center mb-3">
                <FolderGit2 className="w-4 h-4 text-amber-400" />
              </div>
              <h2 className="text-sm font-bold text-primary">Interactive Demo</h2>
              <p className="text-xs text-secondary mt-1">
                Explore multi-lane DAG, Secret Guard, 3-way conflict &amp; pull-before-push.
              </p>
            </div>
            <span className="text-xs font-semibold text-amber-300">Launch Demo Repo →</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Recent Repositories */}
          <div className="lg:col-span-2 p-4 rounded-xl bg-panel border border-subtle space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-secondary">
              Recent Repositories ({recentRepos.length})
            </div>
            {recentRepos.length === 0 ? (
              <div className="p-8 text-center text-xs text-muted border border-dashed border-subtle rounded-lg">
                No recent repositories open. Use <strong>Choose Folder...</strong> or click a drive shortcut to open a Git repo.
              </div>
            ) : (
              <div className="divide-y divide-subtle/60 rounded-lg border border-subtle bg-card/50 overflow-hidden">
                {recentRepos.map((repo) => (
                  <div
                    key={repo.path}
                    onClick={() => onOpenRepo(repo.path)}
                    className="group px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-hover cursor-pointer transition"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FolderGit2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-primary truncate">{repo.name}</div>
                        <div className="text-[11px] font-mono text-muted truncate">{repo.path}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {repo.branch && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-panel border border-subtle text-[10px] font-mono text-cyan-300">
                          <GitBranch className="w-2.5 h-2.5" />
                          {repo.branch}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveRecent(repo.path);
                        }}
                        title="Remove from recent"
                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-panel text-muted hover:text-rose-400 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Drives & Quick Folders */}
          <div className="p-4 rounded-xl bg-panel border border-subtle space-y-4">
            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-secondary flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-cyan-400" />
                Drives
              </div>
              <div className="flex flex-wrap gap-1.5">
                {drives.map((drv) => (
                  <button
                    key={drv}
                    type="button"
                    onClick={() => onOpenBrowseAt(drv)}
                    className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-cyan-500/60 text-xs font-mono text-primary cursor-pointer"
                  >
                    {drv}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-subtle">
              <div className="text-xs font-bold uppercase tracking-wider text-secondary flex items-center gap-1.5">
                <Folder className="w-3.5 h-3.5 text-amber-400" />
                Quick Folders
              </div>
              <div className="space-y-1">
                {quickPaths.map((qp) => (
                  <button
                    key={qp.path}
                    type="button"
                    onClick={() => onOpenBrowseAt(qp.path)}
                    className="w-full px-2.5 py-1.5 rounded-md bg-card/70 border border-subtle hover:border-emerald-500/50 flex items-center justify-between text-xs text-left hover:bg-hover cursor-pointer"
                  >
                    <span className="font-medium text-primary">{qp.name}</span>
                    <span className="text-[10px] font-mono text-muted truncate max-w-[140px]">
                      {qp.path}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
