import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Command,
  Download,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  HardDrive,
  History,
  Search,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { BrowseResponse, ProviderAccount, ReflogEntry } from '../types/api';

function splitBreadcrumbs(fullPath: string): Array<{ label: string; path: string }> {
  if (!fullPath) return [];
  if (fullPath.startsWith('demo://')) {
    const rest = fullPath.slice('demo://'.length).split('/').filter(Boolean);
    const crumbs = [{ label: 'demo://', path: 'demo://' }];
    let acc = 'demo://';
    for (const part of rest) {
      acc = acc.endsWith('/') ? `${acc}${part}` : `${acc}/${part}`;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }

  const winDrive = fullPath.match(/^([A-Za-z]:)(?:[\\/](.*))?$/);
  if (winDrive) {
    const driveRoot = `${winDrive[1]}\\`;
    const crumbs = [{ label: driveRoot, path: driveRoot }];
    const parts = (winDrive[2] ?? '').split(/[\\/]/).filter(Boolean);
    let acc = driveRoot;
    for (const p of parts) {
      acc = acc.endsWith('\\') ? `${acc}${p}` : `${acc}\\${p}`;
      crumbs.push({ label: p, path: acc });
    }
    return crumbs;
  }

  const parts = fullPath.split('/').filter(Boolean);
  const crumbs = [{ label: '/', path: '/' }];
  let acc = '';
  for (const p of parts) {
    acc = `${acc}/${p}`;
    crumbs.push({ label: p, path: acc });
  }
  return crumbs;
}

export function RepoManagerModal({
  accounts,
  initialClone,
  initialTab,
  initialPath,
  onClose,
  onRepoOpened,
}: {
  accounts: ProviderAccount[];
  initialClone?: { url: string; accountId?: string; name?: string } | null;
  initialTab?: 'open' | 'init' | 'clone';
  initialPath?: string;
  onClose: () => void;
  onRepoOpened: () => Promise<void>;
}) {
  const [tab, setTab] = useState<'open' | 'init' | 'clone'>(
    initialTab ?? (initialClone ? 'clone' : 'open'),
  );
  const [browseData, setBrowseData] = useState<BrowseResponse | null>(null);
  const [openPath, setOpenPath] = useState(initialPath ?? '');
  const [folderFilter, setFolderFilter] = useState('');
  const [initPath, setInitPath] = useState('');
  const [initBranch, setInitBranch] = useState('main');
  const [cloneUrl, setCloneUrl] = useState(initialClone?.url ?? '');
  const [cloneDest, setCloneDest] = useState(initialClone?.name ? `D:\\GitLab\\${initialClone.name}` : '');
  const [cloneAccount, setCloneAccount] = useState(initialClone?.accountId ?? '');
  const [cloneDepth, setCloneDepth] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDir = async (dir?: string) => {
    setError(null);
    try {
      const res = await api.browseFs(dir);
      setBrowseData(res);
      setOpenPath(res.current);
      setFolderFilter('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to browse directory');
    }
  };

  useEffect(() => {
    loadDir(initialPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitOpen = async (targetPath: string) => {
    setError(null);
    setBusy(true);
    try {
      await api.openRepo(targetPath);
      await onRepoOpened();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to open repository');
    } finally {
      setBusy(false);
    }
  };

  const handleNativePick = async (target: 'open' | 'init' | 'clone') => {
    setError(null);
    try {
      const hint = target === 'open' ? openPath : target === 'init' ? initPath : cloneDest;
      const picked = await api.pickFolder(hint || undefined);
      if (picked.cancelled || !picked.path) return;
      if (target === 'open') {
        setOpenPath(picked.path);
        await loadDir(picked.path);
      } else if (target === 'init') {
        setInitPath(picked.path);
      } else {
        setCloneDest(picked.path);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Native folder picker failed');
    }
  };

  const breadcrumbs = useMemo(
    () => splitBreadcrumbs(browseData?.current ?? openPath),
    [browseData?.current, openPath],
  );

  const filteredEntries = useMemo(() => {
    const entries = browseData?.entries ?? [];
    const q = folderFilter.trim().toLowerCase();
    return q ? entries.filter((e) => e.name.toLowerCase().includes(q)) : entries;
  }, [browseData?.entries, folderFilter]);

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-3xl rounded-xl bg-panel border border-strong shadow-elevated overflow-hidden">
        <div className="h-11 px-4 bg-card border-b border-subtle flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FolderGit2 className="w-4 h-4 text-emerald-400" />
            <span className="font-bold text-sm text-primary">Repository Manager</span>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-hover text-secondary cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 bg-canvas">
          <div className="flex gap-1.5 text-xs">
            {(
              [
                ['open', 'Open Local Repo'],
                ['init', 'Init New Repo'],
                ['clone', 'Clone Remote'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setError(null);
                  setTab(id);
                }}
                className={`px-3 py-1.5 rounded-md font-semibold border cursor-pointer ${
                  tab === id
                    ? 'bg-card border-emerald-500/60 text-emerald-300'
                    : 'bg-panel border-subtle text-secondary hover:text-primary'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'open' && (
            <div className="space-y-2.5">
              {/* Path input + Go + Native Choose Folder + Open */}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={openPath}
                  onChange={(e) => setOpenPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && openPath.trim()) {
                      loadDir(openPath.trim());
                    }
                  }}
                  placeholder="Enter path (e.g. D:\GitLab\GitTD) and press Enter..."
                  className="flex-1 px-3 py-1.5 rounded-md bg-input border border-subtle focus:border-cyan-500/60 focus:outline-none text-xs font-mono text-primary"
                />
                <button
                  type="button"
                  onClick={() => loadDir(openPath.trim() || undefined)}
                  className="px-2.5 py-1.5 rounded-md bg-card border border-subtle hover:border-strong text-xs text-secondary hover:text-primary cursor-pointer"
                >
                  Go
                </button>
                <button
                  type="button"
                  onClick={() => handleNativePick('open')}
                  className="px-3 py-1.5 rounded-md bg-card border border-cyan-500/50 hover:bg-cyan-500/15 text-xs text-cyan-300 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Choose Folder...
                </button>
                <button
                  type="button"
                  disabled={busy || !openPath.trim()}
                  onClick={() => submitOpen(openPath.trim())}
                  className="px-3.5 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-bold text-xs cursor-pointer"
                >
                  Open
                </button>
              </div>

              {/* Drive Chips & Quick Shortcut Pills */}
              {browseData && (browseData.drives.length > 0 || browseData.quick_paths.length > 0) && (
                <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                  {browseData.drives.map((drv) => (
                    <button
                      key={drv}
                      type="button"
                      onClick={() => loadDir(drv)}
                      className={`px-2 py-0.5 rounded border font-mono flex items-center gap-1 cursor-pointer ${
                        browseData.current.toUpperCase().startsWith(drv.toUpperCase())
                          ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
                          : 'bg-panel border-subtle text-secondary hover:text-primary'
                      }`}
                    >
                      <HardDrive className="w-3 h-3" />
                      {drv}
                    </button>
                  ))}
                  {browseData.quick_paths.map((qp) => (
                    <button
                      key={qp.path}
                      type="button"
                      onClick={() => loadDir(qp.path)}
                      className="px-2 py-0.5 rounded bg-panel border border-subtle hover:border-emerald-500/50 text-secondary hover:text-primary cursor-pointer"
                    >
                      {qp.name}
                    </button>
                  ))}
                </div>
              )}

              {/* Clickable Breadcrumbs & Filter */}
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-panel border border-subtle">
                <div className="flex items-center gap-0.5 overflow-x-auto text-xs font-mono min-w-0">
                  {breadcrumbs.map((crumb, idx) => (
                    <div key={crumb.path} className="flex items-center shrink-0">
                      {idx > 0 && <ChevronRight className="w-3 h-3 text-muted mx-0.5" />}
                      <button
                        type="button"
                        onClick={() => loadDir(crumb.path)}
                        className="px-1 py-0.5 rounded hover:bg-hover text-secondary hover:text-primary cursor-pointer"
                      >
                        {crumb.label}
                      </button>
                    </div>
                  ))}
                </div>

                <div className="relative w-40 shrink-0">
                  <Search className="w-3 h-3 text-muted absolute left-2 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={folderFilter}
                    onChange={(e) => setFolderFilter(e.target.value)}
                    placeholder="Filter folders..."
                    className="w-full pl-6 pr-2 py-0.5 rounded bg-input border border-subtle text-[11px] text-primary"
                  />
                </div>
              </div>

              {/* Current Folder Is Git Repo CTA */}
              {browseData?.is_current_git_repo && (
                <div className="px-3 py-2 rounded-lg bg-emerald-500/15 border border-emerald-500/50 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs text-emerald-300 font-semibold min-w-0">
                    <FolderGit2 className="w-4 h-4 shrink-0" />
                    <span className="truncate">
                      Current folder is a Git repository ({browseData.current})
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => submitOpen(browseData.current)}
                    className="px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs shrink-0 cursor-pointer"
                  >
                    Open Current Folder as Git Repo
                  </button>
                </div>
              )}

              {/* Directory Listing */}
              {browseData && (
                <div className="rounded-lg bg-panel border border-subtle max-h-60 overflow-y-auto divide-y divide-subtle/50">
                  {browseData.parent && (
                    <button
                      type="button"
                      onClick={() => loadDir(browseData.parent!)}
                      className="w-full px-3 py-2 flex items-center gap-2 text-xs text-secondary hover:bg-hover cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                      <span>.. ({browseData.parent})</span>
                    </button>
                  )}
                  {filteredEntries.map((entry) => (
                    <div
                      key={entry.path}
                      onClick={() => {
                        if (entry.is_dir) loadDir(entry.path);
                      }}
                      className="px-3 py-2 flex items-center justify-between gap-2 text-xs hover:bg-hover cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {entry.is_git_repo ? (
                          <FolderGit2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        ) : (
                          <Folder className="w-4 h-4 text-amber-400/80 shrink-0" />
                        )}
                        <span className="truncate font-mono text-primary">{entry.name}</span>
                      </div>
                      {entry.is_git_repo && (
                        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                            Git Repo
                          </span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => submitOpen(entry.path)}
                            className="px-2.5 py-0.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] cursor-pointer"
                          >
                            Open
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                  {filteredEntries.length === 0 && (
                    <div className="py-6 text-center text-xs text-muted">
                      No matching folders found in this directory.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'init' && (
            <div className="space-y-2.5 p-3 rounded-lg bg-panel border border-subtle">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={initPath}
                  onChange={(e) => setInitPath(e.target.value)}
                  placeholder="New repository directory path"
                  className="flex-1 px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
                />
                <button
                  type="button"
                  onClick={() => handleNativePick('init')}
                  className="px-3 py-1.5 rounded-md bg-card border border-cyan-500/50 text-xs text-cyan-300 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Choose Folder...
                </button>
              </div>
              <input
                type="text"
                value={initBranch}
                onChange={(e) => setInitBranch(e.target.value)}
                placeholder="Default branch (e.g. main)"
                className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
              />
              <button
                type="button"
                disabled={busy || !initPath.trim()}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    await api.initRepo(initPath.trim(), initBranch || 'main');
                    await onRepoOpened();
                    onClose();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : 'Init failed');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="w-full py-2 rounded-md bg-emerald-500 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                Initialize Repository
              </button>
            </div>
          )}

          {tab === 'clone' && (
            <div className="space-y-2.5 p-3 rounded-lg bg-panel border border-subtle">
              <input
                type="text"
                value={cloneUrl}
                onChange={(e) => setCloneUrl(e.target.value)}
                placeholder="https://github.com/owner/repo.git"
                className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={cloneDest}
                  onChange={(e) => setCloneDest(e.target.value)}
                  placeholder="Destination local directory"
                  className="flex-1 px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
                />
                <button
                  type="button"
                  onClick={() => handleNativePick('clone')}
                  className="px-3 py-1.5 rounded-md bg-card border border-cyan-500/50 text-xs text-cyan-300 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Choose Folder...
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={cloneAccount}
                  onChange={(e) => setCloneAccount(e.target.value)}
                  className="px-3 py-1.5 rounded-md bg-input border border-subtle text-xs text-primary"
                >
                  <option value="">Public / System SSH</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label} (@{a.username})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  value={cloneDepth}
                  onChange={(e) => setCloneDepth(e.target.value)}
                  placeholder="Shallow depth (optional)"
                  className="px-3 py-1.5 rounded-md bg-input border border-subtle text-xs text-primary"
                />
              </div>
              <button
                type="button"
                disabled={busy || !cloneUrl.trim() || !cloneDest.trim()}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    await api.cloneRepo({
                      url: cloneUrl.trim(),
                      destination: cloneDest.trim(),
                      account_id: cloneAccount || undefined,
                      depth: cloneDepth ? Number(cloneDepth) : undefined,
                    });
                    await onRepoOpened();
                    onClose();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : 'Clone failed');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="w-full py-2 rounded-md bg-cyan-500 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                {busy ? 'Cloning...' : 'Clone Repository'}
              </button>
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded bg-rose-500/15 border border-rose-500/40 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export interface CommandItem {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  run: () => void;
}

export function CommandPaletteModal({
  commands,
  onClose,
}: {
  commands: CommandItem[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const filtered = commands.filter(
    (c) =>
      c.label.toLowerCase().includes(query.toLowerCase()) ||
      c.category.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-start justify-center pt-24 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-xl bg-panel border border-strong shadow-elevated overflow-hidden"
      >
        <div className="px-3 py-2.5 border-b border-subtle flex items-center gap-2 bg-card">
          <Command className="w-4 h-4 text-cyan-400 shrink-0" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command, branch, or view..."
            className="flex-1 bg-transparent text-xs text-primary focus:outline-none placeholder:text-muted"
          />
          <Search className="w-3.5 h-3.5 text-muted" />
        </div>
        <div className="max-h-80 overflow-y-auto divide-y divide-subtle/40">
          {filtered.map((cmd) => (
            <button
              key={cmd.id}
              type="button"
              onClick={() => {
                cmd.run();
                onClose();
              }}
              className="w-full px-3.5 py-2 flex items-center justify-between text-left hover:bg-hover cursor-pointer"
            >
              <div>
                <div className="text-xs font-medium text-primary">{cmd.label}</div>
                <div className="text-[10px] text-muted">{cmd.category}</div>
              </div>
              {cmd.shortcut && (
                <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-card border border-subtle text-secondary">
                  {cmd.shortcut}
                </kbd>
              )}
            </button>
          ))}
          {filtered.length === 0 && (
            <div className="py-8 text-center text-xs text-muted">No matching commands</div>
          )}
        </div>
      </div>
    </div>
  );
}

export function ReflogModal({
  repo,
  onClose,
  onCheckout,
}: {
  repo: string;
  onClose: () => void;
  onCheckout: (sha: string) => void;
}) {
  const [entries, setEntries] = useState<ReflogEntry[]>([]);
  useEffect(() => {
    api.getReflog(repo, 100).then((r) => setEntries(r.entries)).catch(() => {});
  }, [repo]);

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[80vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden">
        <div className="h-11 px-4 bg-card border-b border-subtle flex items-center justify-between">
          <span className="font-bold text-sm text-primary flex items-center gap-2">
            <History className="w-4 h-4 text-cyan-400" />
            Git Reflog
          </span>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-hover text-secondary cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-subtle/50 bg-canvas">
          {entries.map((e) => (
            <div key={e.selector} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-hover/50">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-amber-300">{e.selector}</span>
                  <span className="font-mono text-cyan-400">{e.short_sha}</span>
                  <span className="px-1.5 py-0.2 rounded bg-card border border-subtle text-[10px] text-secondary">
                    {e.action}
                  </span>
                </div>
                <div className="text-primary truncate mt-0.5">{e.message}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onCheckout(e.sha);
                  onClose();
                }}
                className="px-2.5 py-1 rounded bg-card border border-subtle hover:border-emerald-500/50 text-[11px] text-emerald-300 shrink-0 cursor-pointer"
              >
                Checkout
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function InputPromptModal({
  title,
  placeholder,
  confirmLabel,
  defaultValue = '',
  onConfirm,
  onClose,
}: {
  title: string;
  placeholder: string;
  confirmLabel: string;
  defaultValue?: string;
  onConfirm: (val: string) => void;
  onClose: () => void;
}) {
  const [val, setVal] = useState(defaultValue);
  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl bg-panel border border-strong shadow-elevated p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="font-bold text-sm text-primary">{title}</span>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-hover text-secondary cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <input
          autoFocus
          type="text"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && val.trim()) {
              onConfirm(val.trim());
              onClose();
            }
          }}
          placeholder={placeholder}
          className="w-full px-3 py-2 rounded-md bg-input border border-subtle focus:border-emerald-500/60 focus:outline-none text-xs font-mono text-primary"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded bg-card border border-subtle text-xs text-secondary cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!val.trim()}
            onClick={() => {
              onConfirm(val.trim());
              onClose();
            }}
            className="px-3.5 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-bold text-xs cursor-pointer"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
