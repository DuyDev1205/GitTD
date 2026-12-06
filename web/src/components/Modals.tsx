import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Check,
  ChevronRight,
  Command,
  Copy,
  Download,
  ExternalLink,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  HardDrive,
  History,
  Link2,
  Lock,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { BrowseResponse, ProviderAccount, ReflogEntry, RemoteRepo } from '../types/api';
import { AccountSelect, formatAccountDisplay, normalizeProviderHost } from './AccountSelect';
import { ProviderGlyph } from './Logo';
import { PROVIDER_CARDS } from './ProviderConnectCards';

function splitBreadcrumbs(fullPath: string): Array<{ label: string; path: string }> {
  if (!fullPath) return [];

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

function joinLocalPath(baseDir: string, folderName: string): string {
  const trimmed = baseDir.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return folderName;
  const sep =
    (trimmed.includes('\\') && !trimmed.includes('/')) || /^[A-Za-z]:/.test(trimmed)
      ? '\\'
      : '/';
  return `${trimmed}${sep}${folderName}`;
}

function getPathBasename(fullPath: string): string {
  const trimmed = fullPath.trim().replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

function inferRepoNameFromUrl(rawUrl: string): string {
  const cleaned = rawUrl.trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  if (!cleaned) return '';
  const lastSegment = cleaned.split(/[/:]/).filter(Boolean).pop() ?? '';
  const withoutGit = lastSegment.replace(/\.git$/i, '').trim();
  if (!withoutGit || withoutGit === '.' || withoutGit === '..') return '';
  return withoutGit.replace(/[<>:"/\\|?*]/g, '');
}

function extractHostFromGitUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const httpsMatch = trimmed.match(/^[a-zA-Z]+:\/\/(?:[^@/]+@)?([^/:?#]+)/);
  if (httpsMatch?.[1]) return httpsMatch[1].toLowerCase();
  const scpMatch = trimmed.match(/^(?:[^@:\s]+@)?([^:/\s]+):/);
  if (scpMatch?.[1] && !/^[A-Za-z]$/.test(scpMatch[1])) {
    return scpMatch[1].toLowerCase();
  }
  return null;
}

function matchAccountForUrl(rawUrl: string, accounts: ProviderAccount[]): ProviderAccount | undefined {
  const host = extractHostFromGitUrl(rawUrl);
  if (!host) return undefined;
  return accounts.find((acc) => normalizeProviderHost(acc.host, acc.kind) === host);
}

const DEFAULT_CLOUD_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'gitlab.com',
  'bitbucket.org',
  'api.bitbucket.org',
]);

function getSelfHostedBaseUrl(acc: ProviderAccount): string | undefined {
  const rawBase = acc.base_url?.trim();
  if (!rawBase) return undefined;
  const normalized = normalizeProviderHost(rawBase, acc.kind);
  if (DEFAULT_CLOUD_HOSTS.has(normalized)) return undefined;
  return rawBase;
}

function getApiTokenPageUrl(acc: ProviderAccount): string {
  const host = normalizeProviderHost(acc.host || acc.base_url, acc.kind);
  if (acc.kind === 'gitlab') {
    return `https://${host}/-/user_settings/personal_access_tokens?name=Git%20TD&scopes=api,read_user,read_repository,write_repository`;
  }
  if (acc.kind === 'github') {
    return host === 'github.com'
      ? PROVIDER_CARDS[0].tokenUrl
      : `https://${host}/settings/tokens/new?description=Git%20TD&scopes=repo,read:user,user:email`;
  }
  return PROVIDER_CARDS[2].tokenUrl;
}

export function RepoManagerModal({
  accounts,
  initialClone,
  initialTab,
  initialPath,
  onClose,
  onRepoOpened,
  onAccountsChanged,
}: {
  accounts: ProviderAccount[];
  initialClone?: { url: string; accountId?: string; name?: string } | null;
  initialTab?: 'open' | 'init' | 'clone';
  initialPath?: string;
  onClose: () => void;
  onRepoOpened: () => Promise<void>;
  onAccountsChanged?: () => Promise<void>;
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
  const [cloneBaseDir, setCloneBaseDir] = useState(
    () => localStorage.getItem('gittd_default_clone_dir')?.trim() ?? '',
  );
  const [cloneDest, setCloneDest] = useState(() => {
    const baseDir = localStorage.getItem('gittd_default_clone_dir')?.trim();
    if (initialClone?.name) {
      if (baseDir) {
        return joinLocalPath(baseDir, initialClone.name);
      }
      return `D:\\GitLab\\${initialClone.name}`;
    }
    return baseDir || '';
  });
  const manualAuthChoiceRef = useRef(Boolean(initialClone?.accountId));
  const [cloneAccount, setCloneAccount] = useState(
    () =>
      initialClone?.accountId ??
      (initialClone?.url ? matchAccountForUrl(initialClone.url, accounts)?.id ?? '' : ''),
  );
  const [cloneDepth, setCloneDepth] = useState('');
  const userPickedSourceRef = useRef(false);
  const [cloneSource, setCloneSource] = useState<'url' | string>(() =>
    initialClone ? 'url' : (accounts[0]?.id ?? 'url'),
  );
  const [cloneProtocol, setCloneProtocol] = useState<'https' | 'ssh'>('https');
  const [accountRepoSearch, setAccountRepoSearch] = useState('');
  const [accountRepos, setAccountRepos] = useState<RemoteRepo[]>([]);
  const [loadingAccountRepos, setLoadingAccountRepos] = useState(false);
  const [accountRepoError, setAccountRepoError] = useState<string | null>(null);
  const [selectedRemoteRepo, setSelectedRemoteRepo] = useState<RemoteRepo | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [reconnectMessage, setReconnectMessage] = useState<string | null>(null);
  const [reconnectSessionId, setReconnectSessionId] = useState<string | null>(null);
  const [reconnectAuthorizeUrl, setReconnectAuthorizeUrl] = useState<string | null>(null);
  const [copiedReconnectLink, setCopiedReconnectLink] = useState(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectSessionRef = useRef<string | null>(null);
  const pendingReconnectedAccountIdRef = useRef<string | null>(null);
  const cloneDestEditedRef = useRef(Boolean(initialClone?.name));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectedSourceAccount = useMemo(
    () => (cloneSource !== 'url' ? accounts.find((a) => a.id === cloneSource) ?? null : null),
    [accounts, cloneSource],
  );

  useEffect(() => {
    if (pendingReconnectedAccountIdRef.current) {
      if (accounts.some((a) => a.id === pendingReconnectedAccountIdRef.current)) {
        setCloneSource(pendingReconnectedAccountIdRef.current);
        pendingReconnectedAccountIdRef.current = null;
      }
      return;
    }
    if (!initialClone && !userPickedSourceRef.current && cloneSource === 'url' && accounts[0]) {
      setCloneSource(accounts[0].id);
    } else if (cloneSource !== 'url' && !accounts.some((a) => a.id === cloneSource)) {
      setCloneSource(accounts[0]?.id ?? 'url');
    }
  }, [accounts, cloneSource, initialClone]);

  const loadDir = async (dir?: string) => {
    setError(null);
    try {
      const res = await api.browseFs(dir);
      setBrowseData(res);
      setOpenPath(res.current);
      setFolderFilter('');
      setCloneBaseDir((prev) => prev || res.current);
      setCloneDest((prev) => prev || res.current);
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

  const handleNativePick = async (target: 'open' | 'init' | 'clone' | 'cloneBase') => {
    setError(null);
    try {
      const hint =
        target === 'open'
          ? openPath
          : target === 'init'
            ? initPath
            : target === 'cloneBase'
              ? cloneBaseDir || browseData?.current || ''
              : cloneDest;
      const picked = await api.pickFolder(hint || undefined);
      if (picked.cancelled || !picked.path) return;
      if (target === 'open') {
        setOpenPath(picked.path);
        await loadDir(picked.path);
      } else if (target === 'init') {
        setInitPath(picked.path);
      } else if (target === 'cloneBase') {
        setCloneBaseDir(picked.path);
      } else {
        cloneDestEditedRef.current = true;
        const inferred = inferRepoNameFromUrl(cloneUrl);
        if (inferred && getPathBasename(picked.path).toLowerCase() !== inferred.toLowerCase()) {
          setCloneDest(joinLocalPath(picked.path, inferred));
        } else {
          setCloneDest(picked.path);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Native folder picker failed');
    }
  };

  useEffect(() => {
    return () => {
      if (reconnectTimerRef.current !== null) {
        window.clearInterval(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };
  }, []);

  const stopReconnectPolling = () => {
    if (reconnectTimerRef.current !== null) {
      window.clearInterval(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    reconnectSessionRef.current = null;
    setReconnecting(false);
    setReconnectMessage(null);
    setReconnectSessionId(null);
    setReconnectAuthorizeUrl(null);
    setCopiedReconnectLink(false);
  };

  const handleCancelReconnect = async () => {
    const sid = reconnectSessionId || reconnectSessionRef.current;
    stopReconnectPolling();
    if (sid) {
      await api.cancelBrowserOAuth(sid).catch(() => {});
    }
  };

  const handleReconnectAccount = async (acc: ProviderAccount) => {
    stopReconnectPolling();
    setReconnecting(true);
    setReconnectMessage(`Opening ${formatAccountDisplay(acc).providerName} browser sign-in...`);
    setError(null);
    try {
      const start = await api.startBrowserOAuth({
        kind: acc.kind,
        base_url: getSelfHostedBaseUrl(acc),
        label: acc.label || undefined,
        force_reauth: true,
      });

      if (start.status === 'authorized') {
        const nextAccId = start.account?.id ?? acc.id;
        pendingReconnectedAccountIdRef.current = nextAccId;
        userPickedSourceRef.current = true;
        setCloneSource(nextAccId);
        await onAccountsChanged?.();
        setAccountRepoError(null);
        stopReconnectPolling();
        void fetchAccountRepos(nextAccId, accountRepoSearch);
        return;
      }

      if (start.status === 'error' || start.status === 'cancelled') {
        throw new Error(start.error || start.message || 'Browser sign-in failed');
      }

      reconnectSessionRef.current = start.session_id;
      setReconnectSessionId(start.session_id);
      setReconnectAuthorizeUrl(start.authorize_url ?? null);
      setReconnectMessage(
        start.message || `Waiting for ${formatAccountDisplay(acc).providerName} browser sign-in...`,
      );

      reconnectTimerRef.current = window.setInterval(async () => {
        if (!reconnectSessionRef.current) return;
        try {
          const st = await api.pollBrowserOAuth(reconnectSessionRef.current);
          if (st.status === 'pending') {
            if (st.message) setReconnectMessage(st.message);
            if (st.authorize_url) setReconnectAuthorizeUrl(st.authorize_url);
            return;
          }
          if (st.status === 'authorized') {
            stopReconnectPolling();
            const nextAccId = st.account?.id ?? acc.id;
            pendingReconnectedAccountIdRef.current = nextAccId;
            userPickedSourceRef.current = true;
            setCloneSource(nextAccId);
            await onAccountsChanged?.();
            setAccountRepoError(null);
            void fetchAccountRepos(nextAccId, accountRepoSearch);
            return;
          }
          stopReconnectPolling();
          setAccountRepoError(st.error || st.message || 'Browser sign-in was cancelled or failed.');
        } catch (pollErr) {
          stopReconnectPolling();
          setAccountRepoError(
            pollErr instanceof Error ? pollErr.message : 'Failed to poll browser sign-in status',
          );
        }
      }, 1000);
    } catch (e) {
      stopReconnectPolling();
      setAccountRepoError(e instanceof Error ? e.message : 'Failed to start browser sign-in');
    }
  };

  const fetchAccountRepos = async (accountId: string, query: string) => {
    setLoadingAccountRepos(true);
    setAccountRepoError(null);
    try {
      const list = await api.listRemoteRepos(accountId, query);
      setAccountRepos(list);
      setSelectedRemoteRepo((prev) =>
        prev ? list.find((r) => r.id === prev.id) ?? null : null,
      );
    } catch (e) {
      setAccountRepos([]);
      setAccountRepoError(
        e instanceof Error ? e.message : 'Failed to load repositories from account',
      );
    } finally {
      setLoadingAccountRepos(false);
    }
  };

  useEffect(() => {
    if (tab !== 'clone' || !selectedSourceAccount) return;
    let cancelled = false;
    const delay = accountRepoSearch ? 220 : 0;
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        void fetchAccountRepos(selectedSourceAccount.id, accountRepoSearch);
      }
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab, selectedSourceAccount, accountRepoSearch]);

  const executeClone = async (opts: {
    url: string;
    destination: string;
    accountId?: string;
    depth?: number;
    autoAppendRepoName?: boolean;
  }) => {
    setBusy(true);
    setError(null);
    try {
      let finalDestination = opts.destination.trim();
      if (opts.autoAppendRepoName) {
        const inferred = inferRepoNameFromUrl(opts.url);
        if (inferred) {
          try {
            const existing = await api.browseFs(finalDestination);
            if (
              existing.entries.length > 0 ||
              existing.is_current_git_repo ||
              getPathBasename(finalDestination).toLowerCase() !== inferred.toLowerCase()
            ) {
              finalDestination = joinLocalPath(finalDestination, inferred);
              setCloneDest(finalDestination);
            }
          } catch {
            // Destination folder does not exist yet — clone directly into it.
          }
        }
      }

      await api.cloneRepo({
        url: opts.url.trim(),
        destination: finalDestination,
        account_id: opts.accountId || undefined,
        depth: opts.depth,
      });
      await onRepoOpened();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Clone failed');
    } finally {
      setBusy(false);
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
                <div className="rounded-lg bg-panel border border-subtle max-h-60 overflow-y-auto divide-y divide-subtle">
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
            <div className="space-y-3 p-3 rounded-lg bg-panel border border-subtle">
              {/* GitKraken-style Source Bar */}
              <div
                data-testid="clone-source-bar"
                className="flex items-center gap-1.5 flex-wrap pb-2.5 border-b border-subtle"
              >
                <button
                  type="button"
                  data-testid="clone-source-url"
                  onClick={() => {
                    userPickedSourceRef.current = true;
                    setError(null);
                    setCloneSource('url');
                  }}
                  className={`px-2.5 py-1.5 rounded-md border text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                    cloneSource === 'url'
                      ? 'bg-card border-cyan-500/60 text-cyan-300 shadow-xs'
                      : 'bg-canvas border-subtle text-secondary hover:text-primary hover:border-strong'
                  }`}
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>Clone with URL</span>
                </button>

                {accounts.map((acc) => {
                  const disp = formatAccountDisplay(acc);
                  const active = cloneSource === acc.id;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      data-testid={`clone-source-account-${acc.kind}`}
                      onClick={() => {
                        userPickedSourceRef.current = true;
                        setError(null);
                        setSelectedRemoteRepo(null);
                        setCloneSource(acc.id);
                      }}
                      className={`px-2.5 py-1.5 rounded-md border text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                        active
                          ? `${disp.activePillClass} shadow-xs`
                          : 'bg-canvas border-subtle text-secondary hover:text-primary hover:border-strong'
                      }`}
                    >
                      <ProviderGlyph kind={acc.kind} className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate max-w-[210px]">{disp.pillLabel}</span>
                    </button>
                  );
                })}

                {accounts.length === 0 && (
                  <span className="text-[11px] text-muted px-2">
                    Connect GitHub / GitLab in Settings to browse &amp; 1-click clone
                  </span>
                )}
              </div>

              {cloneSource !== 'url' && selectedSourceAccount ? (
                <div data-testid="clone-account-repos" className="space-y-2.5">
                  {/* Search + Refresh + HTTPS/SSH Toggle */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="relative flex-1 min-w-[200px]">
                      <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={accountRepoSearch}
                        onChange={(e) => setAccountRepoSearch(e.target.value)}
                        placeholder={`Filter ${formatAccountDisplay(selectedSourceAccount).providerName} repositories...`}
                        className="w-full pl-8 pr-3 py-1.5 rounded-md bg-input border border-subtle focus:border-cyan-500/60 focus:outline-none text-xs text-primary"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={loadingAccountRepos}
                      onClick={() =>
                        void fetchAccountRepos(selectedSourceAccount.id, accountRepoSearch)
                      }
                      className="px-2.5 py-1.5 rounded-md bg-card border border-subtle hover:border-strong text-xs text-secondary hover:text-primary flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${loadingAccountRepos ? 'animate-spin text-cyan-400' : ''}`}
                      />
                      Refresh
                    </button>

                    <div className="flex items-center rounded-md bg-canvas border border-subtle p-0.5 text-[11px] font-semibold">
                      {(['https', 'ssh'] as const).map((proto) => (
                        <button
                          key={proto}
                          type="button"
                          onClick={() => setCloneProtocol(proto)}
                          className={`px-2 py-1 rounded uppercase transition cursor-pointer ${
                            cloneProtocol === proto
                              ? 'bg-card text-cyan-300 border border-cyan-500/40'
                              : 'text-secondary hover:text-primary border border-transparent'
                          }`}
                        >
                          {proto}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Destination Base Folder */}
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={cloneBaseDir}
                      onChange={(e) => setCloneBaseDir(e.target.value)}
                      placeholder="Destination base folder (e.g. D:\GitLab)"
                      className="flex-1 px-3 py-1.5 rounded-md bg-input border border-subtle focus:border-cyan-500/60 focus:outline-none text-xs font-mono text-primary"
                    />
                    <button
                      type="button"
                      onClick={() => handleNativePick('cloneBase')}
                      className="px-3 py-1.5 rounded-md bg-card border border-cyan-500/50 hover:bg-cyan-500/10 text-xs text-cyan-300 font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      Choose Folder...
                    </button>
                  </div>

                  {/* Repo List or Smart 403 / Scope-Limited Fallback */}
                  {accountRepoError ? (
                    <div
                      data-testid="clone-account-repos-error"
                      className="p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/40 space-y-2.5 text-xs"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                        <div className="space-y-1 min-w-0">
                          <div className="font-semibold text-amber-200">
                            Unable to list repositories for{' '}
                            {formatAccountDisplay(selectedSourceAccount).pillLabel}
                          </div>
                          <div className="text-secondary leading-relaxed">
                            {selectedSourceAccount.kind === 'gitlab'
                              ? 'Sign in with GitLab using Git TD PKCE OAuth to grant full api, read_user, read_repository, and write_repository access — or switch to Clone with URL below.'
                              : 'This connection could not list repositories via API right now. You can still clone any repository directly by URL using this connected account.'}
                          </div>
                          <div className="text-[11px] font-mono text-amber-300/90 break-words">
                            {accountRepoError}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap pt-1">
                        <button
                          type="button"
                          data-testid="clone-reconnect-btn"
                          disabled={reconnecting}
                          onClick={() => void handleReconnectAccount(selectedSourceAccount)}
                          className="px-3 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-55 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${reconnecting ? 'animate-spin' : ''}`}
                          />
                          {reconnecting
                            ? 'Waiting for Browser Sign-In...'
                            : selectedSourceAccount.kind === 'gitlab'
                              ? 'Sign in with GitLab (Full Repo Access)'
                              : `Reconnect ${formatAccountDisplay(selectedSourceAccount).providerName} (Browser OAuth)`}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            manualAuthChoiceRef.current = true;
                            setCloneAccount(selectedSourceAccount.id);
                            setCloneSource('url');
                            userPickedSourceRef.current = true;
                          }}
                          className="px-3 py-1.5 rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs cursor-pointer"
                        >
                          Switch to Clone with URL (
                          {formatAccountDisplay(selectedSourceAccount).providerName} pre-selected)
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void api.openExternalUrl(getApiTokenPageUrl(selectedSourceAccount))
                          }
                          className="px-3 py-1.5 rounded-md bg-card border border-subtle hover:border-strong text-xs text-primary font-semibold flex items-center gap-1.5 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5 text-cyan-400" />
                          Open {formatAccountDisplay(selectedSourceAccount).providerName} API Token
                          Page →
                        </button>
                      </div>
                      {reconnecting && (
                        <div className="pt-1 flex items-center justify-between flex-wrap gap-2 border-t border-amber-500/25">
                          <span className="text-[11px] text-emerald-300 font-medium truncate max-w-[320px]">
                            {reconnectMessage || 'Waiting for browser sign-in...'}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {reconnectAuthorizeUrl && (
                              <>
                                <button
                                  type="button"
                                  data-testid="clone-reconnect-open-link-btn"
                                  onClick={() => void api.openExternalUrl(reconnectAuthorizeUrl)}
                                  className="px-2 py-1 rounded bg-card border border-subtle hover:border-strong text-[11px] text-cyan-300 flex items-center gap-1 cursor-pointer"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  Open Link
                                </button>
                                <button
                                  type="button"
                                  data-testid="clone-reconnect-copy-link-btn"
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(reconnectAuthorizeUrl);
                                    setCopiedReconnectLink(true);
                                    window.setTimeout(() => setCopiedReconnectLink(false), 1500);
                                  }}
                                  className="px-2 py-1 rounded bg-card border border-subtle hover:border-strong text-[11px] text-secondary hover:text-primary flex items-center gap-1 cursor-pointer"
                                >
                                  {copiedReconnectLink ? (
                                    <Check className="w-3 h-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  {copiedReconnectLink ? 'Copied' : 'Copy Link'}
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              data-testid="clone-reconnect-cancel-btn"
                              onClick={() => void handleCancelReconnect()}
                              className="px-2 py-1 rounded bg-rose-500/15 border border-rose-400/40 hover:bg-rose-500/25 text-[11px] font-semibold text-rose-200 flex items-center gap-1 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-lg bg-canvas border border-subtle max-h-60 overflow-y-auto divide-y divide-subtle">
                      {loadingAccountRepos && accountRepos.length === 0 ? (
                        <div className="py-8 text-center text-xs text-muted">
                          Loading repositories from{' '}
                          {formatAccountDisplay(selectedSourceAccount).providerName}...
                        </div>
                      ) : accountRepos.length === 0 ? (
                        <div className="py-8 text-center text-xs text-muted">
                          No matching repositories found.
                        </div>
                      ) : (
                        accountRepos.map((repo) => {
                          const isSelected = selectedRemoteRepo?.id === repo.id;
                          const targetDir = joinLocalPath(cloneBaseDir, repo.name);
                          const targetUrl =
                            cloneProtocol === 'ssh' && repo.ssh_url ? repo.ssh_url : repo.clone_url;
                          return (
                            <div
                              key={repo.id}
                              onClick={() => setSelectedRemoteRepo(repo)}
                              className={`px-3 py-2 flex items-center justify-between gap-3 text-xs transition cursor-pointer ${
                                isSelected
                                  ? 'bg-cyan-500/10 border-l-2 border-l-cyan-400'
                                  : 'hover:bg-hover/60'
                              }`}
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {repo.private ? (
                                    <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                                  ) : (
                                    <Globe className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                                  )}
                                  <span className="font-semibold text-primary truncate">
                                    {repo.full_name}
                                  </span>
                                  {repo.default_branch && (
                                    <span className="px-1.5 py-0.5 rounded bg-panel border border-subtle text-[10px] font-mono text-secondary inline-flex items-center gap-1 shrink-0">
                                      <GitBranch className="w-2.5 h-2.5" />
                                      {repo.default_branch}
                                    </span>
                                  )}
                                  {repo.language && (
                                    <span className="text-[10px] text-muted shrink-0">
                                      {repo.language}
                                    </span>
                                  )}
                                </div>
                                {repo.description && (
                                  <div className="text-[11px] text-muted truncate">
                                    {repo.description}
                                  </div>
                                )}
                              </div>

                              <button
                                type="button"
                                disabled={busy || !cloneBaseDir.trim() || !targetUrl}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void executeClone({
                                    url: targetUrl,
                                    destination: targetDir,
                                    accountId:
                                      cloneProtocol === 'https'
                                        ? selectedSourceAccount.id
                                        : undefined,
                                  });
                                }}
                                className="px-2.5 py-1 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-45 text-slate-950 font-bold text-[11px] flex items-center gap-1 shrink-0 cursor-pointer"
                              >
                                <Download className="w-3 h-3" />
                                {busy && isSelected ? 'Cloning...' : 'Clone'}
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}

                  {selectedRemoteRepo && !accountRepoError && (
                    <div className="px-3 py-2 rounded-md bg-canvas border border-cyan-500/35 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <span className="text-muted">Target folder: </span>
                        <span className="font-mono text-cyan-300 break-all">
                          {joinLocalPath(cloneBaseDir, selectedRemoteRepo.name)}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={busy || !cloneBaseDir.trim()}
                        onClick={() => {
                          const targetUrl =
                            cloneProtocol === 'ssh' && selectedRemoteRepo.ssh_url
                              ? selectedRemoteRepo.ssh_url
                              : selectedRemoteRepo.clone_url;
                          void executeClone({
                            url: targetUrl,
                            destination: joinLocalPath(cloneBaseDir, selectedRemoteRepo.name),
                            accountId:
                              cloneProtocol === 'https' ? selectedSourceAccount.id : undefined,
                          });
                        }}
                        className="px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-bold text-[11px] shrink-0 cursor-pointer"
                      >
                        {busy ? 'Cloning...' : `Clone ${selectedRemoteRepo.name}`}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <input
                    type="text"
                    value={cloneUrl}
                    onChange={(e) => {
                      const nextUrl = e.target.value;
                      setCloneUrl(nextUrl);
                      if (!manualAuthChoiceRef.current) {
                        const matched = matchAccountForUrl(nextUrl, accounts);
                        setCloneAccount(matched?.id ?? '');
                      }
                      if (!cloneDestEditedRef.current) {
                        const base = cloneBaseDir || browseData?.current || '';
                        const inferred = inferRepoNameFromUrl(nextUrl);
                        if (base && inferred) {
                          setCloneDest(joinLocalPath(base, inferred));
                        }
                      }
                    }}
                    placeholder="https://github.com/owner/repo.git"
                    className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle focus:border-cyan-500/60 focus:outline-none text-xs font-mono text-primary"
                  />
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={cloneDest}
                      onChange={(e) => {
                        cloneDestEditedRef.current = true;
                        setCloneDest(e.target.value);
                      }}
                      placeholder="Destination local directory"
                      className="flex-1 px-3 py-1.5 rounded-md bg-input border border-subtle focus:border-cyan-500/60 focus:outline-none text-xs font-mono text-primary"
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
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <AccountSelect
                      accounts={accounts}
                      value={cloneAccount}
                      onChange={(id) => {
                        manualAuthChoiceRef.current = true;
                        setCloneAccount(id);
                      }}
                      allowPublicSsh
                      testId="clone-auth-select"
                    />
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
                    onClick={() =>
                      void executeClone({
                        url: cloneUrl,
                        destination: cloneDest,
                        accountId: cloneAccount || undefined,
                        depth: cloneDepth ? Number(cloneDepth) : undefined,
                        autoAppendRepoName: true,
                      })
                    }
                    className="w-full py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-45 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {busy ? 'Cloning...' : 'Clone Repository'}
                  </button>
                </div>
              )}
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
        <div className="max-h-80 overflow-y-auto divide-y divide-subtle">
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
        <div className="flex-1 overflow-y-auto divide-y divide-subtle bg-canvas">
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
