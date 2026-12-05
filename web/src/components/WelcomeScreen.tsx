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
    <div className="flex-1 bg-canvas overflow-y-auto px-8 py-12">
      <div className="max-w-4xl mx-auto space-y-10">
        {/* Hero */}
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div className="flex items-center gap-3.5">
            <GitTdLogo size={36} />
            <div>
              <h1 className="text-lg font-semibold text-primary">Git TD Studio</h1>
              <p className="text-xs text-secondary mt-0.5">
                Fast, secure Git client with Argon2id vault &amp; Pre-Commit Secret Guard
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onPreviewDemo}
            className="h-8 px-3 rounded-lg bg-card border border-subtle hover:border-strong text-xs font-medium text-primary flex items-center gap-2 transition cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 text-emerald-400" />
            Preview Demo Repository
          </button>
        </div>

        {/* Clean Action Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-4 rounded-xl bg-panel border border-subtle flex flex-col justify-between gap-4">
            <div className="space-y-1.5">
              <FolderOpen className="w-4 h-4 text-emerald-400" />
              <div className="text-sm font-medium text-primary">Open Repository</div>
              <p className="text-xs text-muted leading-relaxed">
                Choose a local folder or browse drives.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onPickFolderNative}
                className="flex-1 h-7 px-2 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[11.5px] whitespace-nowrap transition cursor-pointer"
              >
                Choose Folder...
              </button>
              <button
                type="button"
                onClick={() => onOpenBrowseAt()}
                className="h-7 px-2 rounded-md bg-card border border-subtle hover:border-strong text-[11.5px] whitespace-nowrap text-secondary hover:text-primary transition cursor-pointer"
              >
                Browse
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenCloneModal}
            className="text-left p-4 rounded-xl bg-panel border border-subtle hover:border-strong transition flex flex-col justify-between gap-4 cursor-pointer"
          >
            <div className="space-y-1.5">
              <Download className="w-4 h-4 text-cyan-400" />
              <div className="text-sm font-medium text-primary">Clone Remote</div>
              <p className="text-xs text-muted leading-relaxed">
                GitHub, GitLab, Bitbucket, or custom SSH/HTTPS.
              </p>
            </div>
            <span className="text-xs text-secondary">Clone repository →</span>
          </button>

          <button
            type="button"
            onClick={onOpenInitModal}
            className="text-left p-4 rounded-xl bg-panel border border-subtle hover:border-strong transition flex flex-col justify-between gap-4 cursor-pointer"
          >
            <div className="space-y-1.5">
              <FolderPlus className="w-4 h-4 text-violet-400" />
              <div className="text-sm font-medium text-primary">Initialize New</div>
              <p className="text-xs text-muted leading-relaxed">
                Create a fresh Git repository in any directory.
              </p>
            </div>
            <span className="text-xs text-secondary">Create repo →</span>
          </button>

          <button
            type="button"
            onClick={onPreviewDemo}
            className="text-left p-4 rounded-xl bg-panel border border-subtle hover:border-strong transition flex flex-col justify-between gap-4 cursor-pointer"
          >
            <div className="space-y-1.5">
              <FolderGit2 className="w-4 h-4 text-amber-400" />
              <div className="text-sm font-medium text-primary">Interactive Demo</div>
              <p className="text-xs text-muted leading-relaxed">
                Explore commit graph, Secret Guard &amp; conflict tools.
              </p>
            </div>
            <span className="text-xs text-secondary">Launch demo →</span>
          </button>
        </div>

        {/* Recent Repositories + Drives & Quick Folders */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-2.5">
            <div className="text-xs font-medium text-muted">
              Recent Repositories ({recentRepos.length})
            </div>
            {recentRepos.length === 0 ? (
              <div className="p-8 text-center text-xs text-muted rounded-xl border border-dashed border-subtle">
                No recent repositories open. Click <strong>Choose Folder...</strong> or select a quick folder.
              </div>
            ) : (
              <div className="rounded-xl bg-panel border border-subtle divide-y divide-subtle overflow-hidden">
                {recentRepos.map((repo) => (
                  <div
                    key={repo.path}
                    onClick={() => onOpenRepo(repo.path)}
                    className="group px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-hover cursor-pointer transition"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FolderGit2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-primary truncate">{repo.name}</div>
                        <div className="text-[11px] font-mono text-muted truncate">{repo.path}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {repo.branch && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-card text-[11px] font-mono text-secondary">
                          <GitBranch className="w-3 h-3 text-muted" />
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
                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-hover text-muted hover:text-rose-400 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-4">
            <div className="space-y-2">
              <div className="text-xs font-medium text-muted flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5" />
                Drives
              </div>
              <div className="flex flex-wrap gap-1.5">
                {drives.map((drv) => (
                  <button
                    key={drv}
                    type="button"
                    onClick={() => onOpenBrowseAt(drv)}
                    className="px-2.5 py-1 rounded-md bg-panel border border-subtle hover:border-strong text-xs font-mono text-primary cursor-pointer transition"
                  >
                    {drv}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-muted flex items-center gap-1.5">
                <Folder className="w-3.5 h-3.5" />
                Quick Folders
              </div>
              <div className="rounded-xl bg-panel border border-subtle divide-y divide-subtle overflow-hidden">
                {quickPaths.map((qp) => (
                  <button
                    key={qp.path}
                    type="button"
                    onClick={() => onOpenBrowseAt(qp.path)}
                    className="w-full px-3 py-2 flex items-center justify-between text-xs text-left hover:bg-hover cursor-pointer transition"
                  >
                    <span className="font-medium text-primary">{qp.name}</span>
                    <span className="text-[11px] font-mono text-muted truncate max-w-[130px]">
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
