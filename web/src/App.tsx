import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { api, ApiError } from './api/client';
import { CommitGraph } from './components/CommitGraph';
import { ConflictResolver } from './components/ConflictResolver';
import { DiffViewer } from './components/DiffViewer';
import { IntegrationsHub } from './components/IntegrationsHub';
import { LeftSidebar } from './components/LeftSidebar';
import {
  CommandPaletteModal,
  InputPromptModal,
  ReflogModal,
  RepoManagerModal,
  type CommandItem,
} from './components/Modals';
import { PushBehindBanner } from './components/PushBehindBanner';
import { CompareModal, FileHistoryModal, ShortcutsModal } from './components/ProModals';
import { RightInspector } from './components/RightInspector';
import { SecurityCenter } from './components/SecurityCenter';
import { TopBar } from './components/TopBar';
import { UpdateModal } from './components/UpdateModal';
import { WelcomeScreen } from './components/WelcomeScreen';
import type {
  AppMode,
  CommitDetailResponse,
  GraphResponse,
  HealthResponse,
  ProviderAccount,
  PullMode,
  PullRequest,
  PushRejectedInfo,
  RefsResponse,
  RepoSummary,
  SecretFinding,
  SecurityStatusResponse,
  SshKeyItem,
  StatusResponse,
  ThemeName,
  UpdateCheckResponse,
} from './types/api';

const THEMES: ThemeName[] = ['studio-dark', 'zed-obsidian', 'studio-light'];
const LEGACY_THEME_MAP: Record<string, ThemeName> = {
  'kraken-dark': 'studio-dark',
  'midnight-oled': 'zed-obsidian',
  'crisp-light': 'studio-light',
};
const PULL_MODES: PullMode[] = ['fast_forward_if_possible', 'fast_forward_only', 'rebase'];

interface RepoViewSnapshot {
  graph: GraphResponse | null;
  status: StatusResponse | null;
  refs: RefsResponse | null;
  secretFindings: SecretFinding[];
  inspectorMode: 'wip' | 'commit';
  selectedSha: string | null;
  commitDetail: CommitDetailResponse | null;
}

export function App() {
  const [booting, setBooting] = useState(true);
  const [mode, setMode] = useState<AppMode>('demo');
  const [serverAvailable, setServerAvailable] = useState(false);
  const [health, setHealth] = useState<HealthResponse | null>(null);

  const [theme, setTheme] = useState<ThemeName>(() => {
    const saved = localStorage.getItem('gittd_theme');
    if (saved && THEMES.includes(saved as ThemeName)) return saved as ThemeName;
    if (saved && LEGACY_THEME_MAP[saved]) return LEGACY_THEME_MAP[saved];
    return 'studio-dark';
  });

  const [pullMode, setPullMode] = useState<PullMode>(() => {
    const saved = localStorage.getItem('gittd_pull_mode') as PullMode | null;
    return saved && PULL_MODES.includes(saved) ? saved : 'fast_forward_if_possible';
  });

  const [pushRejected, setPushRejected] = useState<PushRejectedInfo | null>(null);

  // Resizable Pane Widths & Visibility
  const [sidebarWidth, setSidebarWidth] = useState(228);
  const [inspectorWidth, setInspectorWidth] = useState(340);
  const [showSidebar, setShowSidebar] = useState(true);
  const [showInspector, setShowInspector] = useState(true);
  const draggingRef = useRef<'left' | 'right' | null>(null);

  // Core Git State
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [activeRepo, setActiveRepo] = useState<string | null>(null);
  const [graph, setGraph] = useState<GraphResponse | null>(null);
  const [graphLimit, setGraphLimit] = useState(300);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [refs, setRefs] = useState<RefsResponse | null>(null);
  const [search, setSearch] = useState('');
  const [branchFilter, setBranchFilter] = useState<string | null>(null);

  // Inspector State
  const [inspectorMode, setInspectorMode] = useState<'wip' | 'commit'>('wip');
  const [selectedSha, setSelectedSha] = useState<string | null>(null);
  const [commitDetail, setCommitDetail] = useState<CommitDetailResponse | null>(null);

  // Security & Providers State
  const [securityStatus, setSecurityStatus] = useState<SecurityStatusResponse | null>(null);
  const [secretFindings, setSecretFindings] = useState<SecretFinding[]>([]);
  const [sshKeys, setSshKeys] = useState<SshKeyItem[]>([]);
  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [pullRequests, setPullRequests] = useState<PullRequest[]>([]);

  // Modals & Overlays
  const [diffTarget, setDiffTarget] = useState<{ path: string; staged: boolean; commit?: string } | null>(null);
  const [conflictPath, setConflictPath] = useState<string | null>(null);
  const [repoModalState, setRepoModalState] = useState<{
    open: boolean;
    initialTab?: 'open' | 'init' | 'clone';
    initialPath?: string;
    initialClone?: { url: string; accountId?: string; name?: string } | null;
  }>({ open: false });
  const [integrationsTab, setIntegrationsTab] = useState<'accounts' | 'repos' | 'pulls' | 'ci' | null>(null);
  const [showSecurity, setShowSecurity] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [showReflog, setShowReflog] = useState(false);
  const [showUpdates, setShowUpdates] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResponse | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [compareTarget, setCompareTarget] = useState<{ base: string; head: string } | null>(null);
  const [fileHistoryPath, setFileHistoryPath] = useState<string | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [promptModal, setPromptModal] = useState<{
    title: string;
    placeholder: string;
    confirmLabel: string;
    defaultValue?: string;
    onConfirm: (val: string) => void;
  } | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [switchingRepo, setSwitchingRepo] = useState(false);
  const repoCacheRef = useRef<Map<string, RepoViewSnapshot>>(new Map());
  const switchSeqRef = useRef(0);
  const [toast, setToast] = useState<{ kind: 'success' | 'error' | 'info'; message: string } | null>(null);

  const notify = useCallback((kind: 'success' | 'error' | 'info', message: string) => {
    setToast({ kind, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // Apply Theme & PullMode persistence
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('gittd_theme', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('gittd_pull_mode', pullMode);
  }, [pullMode]);

  // Drag resize handlers
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      if (draggingRef.current === 'left') {
        setSidebarWidth(Math.max(190, Math.min(420, e.clientX)));
      } else {
        setInspectorWidth(Math.max(290, Math.min(580, window.innerWidth - e.clientX)));
      }
    };
    const onUp = () => {
      draggingRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // Global keyboard shortcuts (Ctrl+K, Ctrl+B, Ctrl+J, Ctrl+Z, Ctrl+Shift+Z, ?, Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowCommandPalette((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setShowSidebar((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setShowInspector((v) => !v);
      } else if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'z' &&
        !isEditable &&
        activeRepo
      ) {
        e.preventDefault();
        if (e.shiftKey) {
          api
            .redo(activeRepo)
            .then(() => {
              notify('success', 'Redid action');
              window.dispatchEvent(new CustomEvent('gittd:refresh'));
            })
            .catch((err) => notify('error', err instanceof Error ? err.message : 'Redo failed'));
        } else {
          api
            .undo(activeRepo)
            .then(() => {
              notify('success', 'Undid last action');
              window.dispatchEvent(new CustomEvent('gittd:refresh'));
            })
            .catch((err) => notify('error', err instanceof Error ? err.message : 'Undo failed'));
        }
      } else if (e.key === '?' && !isEditable && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      } else if (e.key === 'Escape') {
        setShowCommandPalette(false);
        setShowShortcuts(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeRepo, notify]);

  const clearRepoViewState = useCallback(() => {
    setSelectedSha(null);
    setCommitDetail(null);
    setDiffTarget(null);
    setConflictPath(null);
    setPushRejected(null);
    setCompareTarget(null);
    setFileHistoryPath(null);
    setBranchFilter(null);
  }, []);

  const refreshGlobal = useCallback(async () => {
    const [sec, accs, keys] = await Promise.all([
      api.getSecurityStatus().catch(() => null),
      api.listAccounts().catch(() => []),
      api.listSshKeys().catch(() => []),
    ]);
    if (sec) setSecurityStatus(sec);
    setAccounts(accs);
    setSshKeys(keys);

    if (accs[0]) {
      api
        .listPullRequests(accs[0].id, 'DuyDev1205/GitTD')
        .then(setPullRequests)
        .catch(() => {});
    } else {
      setPullRequests([]);
    }
  }, []);

  const refreshRepoData = useCallback(
    async (
      repoPath: string,
      opts: {
        searchVal?: string;
        branchVal?: string | null;
        limitVal?: number;
        resetSelection?: boolean;
        seq?: number;
      } = {},
    ) => {
      const reqSeq = opts.seq ?? switchSeqRef.current;
      const sVal = opts.searchVal !== undefined ? opts.searchVal : search;
      const bVal = opts.branchVal !== undefined ? opts.branchVal : branchFilter;
      const lVal = opts.limitVal !== undefined ? opts.limitVal : graphLimit;

      const [g, st, rf] = await Promise.all([
        api.getGraph(repoPath, { limit: lVal, skip: 0, search: sVal || undefined, branch: bVal || undefined }),
        api.getStatus(repoPath),
        api.getRefs(repoPath),
      ]);
      if (reqSeq !== switchSeqRef.current) return;

      const secrets =
        st.staged.length > 0 ? await api.scanStaged(repoPath).catch(() => []) : [];
      if (reqSeq !== switchSeqRef.current) return;

      setGraph(g);
      setStatus(st);
      setRefs(rf);
      setSecretFindings(secrets);

      const hasWip =
        st.staged.length + st.unstaged.length + st.untracked.length + st.conflicted.length > 0;
      const currentShaStillValid =
        !opts.resetSelection && !!selectedSha && g.nodes.some((n) => n.sha === selectedSha);

      let nextInspectorMode: 'wip' | 'commit' = inspectorMode;
      let nextSelectedSha: string | null = selectedSha;
      let nextCommitDetail: CommitDetailResponse | null = commitDetail;

      if (opts.resetSelection || (!currentShaStillValid && inspectorMode === 'commit')) {
        if (hasWip) {
          nextInspectorMode = 'wip';
          nextSelectedSha = null;
          nextCommitDetail = null;
        } else if (g.nodes[0]) {
          nextInspectorMode = 'commit';
          nextSelectedSha = g.nodes[0].sha;
          nextCommitDetail = await api.getCommitDetail(repoPath, g.nodes[0].sha).catch(() => null);
        } else {
          nextInspectorMode = 'wip';
          nextSelectedSha = null;
          nextCommitDetail = null;
        }
      } else if (!hasWip && g.nodes[0] && inspectorMode === 'wip' && !selectedSha) {
        nextInspectorMode = 'commit';
        nextSelectedSha = g.nodes[0].sha;
        nextCommitDetail = await api.getCommitDetail(repoPath, g.nodes[0].sha).catch(() => null);
      } else if (currentShaStillValid && selectedSha) {
        const detail = await api.getCommitDetail(repoPath, selectedSha).catch(() => null);
        if (detail) nextCommitDetail = detail;
      }

      if (reqSeq !== switchSeqRef.current) return;

      setInspectorMode(nextInspectorMode);
      setSelectedSha(nextSelectedSha);
      setCommitDetail(nextCommitDetail);

      if (!sVal && !bVal) {
        repoCacheRef.current.set(repoPath, {
          graph: g,
          status: st,
          refs: rf,
          secretFindings: secrets,
          inspectorMode: nextInspectorMode,
          selectedSha: nextSelectedSha,
          commitDetail: nextCommitDetail,
        });
      }
    },
    [search, branchFilter, graphLimit, inspectorMode, selectedSha, commitDetail],
  );

  // Keep cache synced when user inspects a commit or toggles WIP within the active repo
  useEffect(() => {
    if (!activeRepo || search || branchFilter || !graph) return;
    repoCacheRef.current.set(activeRepo, {
      graph,
      status,
      refs,
      secretFindings,
      inspectorMode,
      selectedSha,
      commitDetail,
    });
  }, [activeRepo, search, branchFilter, graph, status, refs, secretFindings, inspectorMode, selectedSha, commitDetail]);

  useEffect(() => {
    const onRefresh = () => {
      if (activeRepo) refreshRepoData(activeRepo).catch(() => {});
    };
    window.addEventListener('gittd:refresh', onRefresh);
    return () => window.removeEventListener('gittd:refresh', onRefresh);
  }, [activeRepo, refreshRepoData]);

  const loadAllReposAndActive = useCallback(async () => {
    const r = await api.listRepos();
    setRepos(r.recent);
    const target = r.active_path || r.recent[0]?.path || null;
    clearRepoViewState();
    setActiveRepo(target);
    if (target) {
      await refreshRepoData(target, { resetSelection: true, branchVal: null, searchVal: '' });
    } else {
      setGraph(null);
      setStatus(null);
      setRefs(null);
      setSecretFindings([]);
    }
  }, [clearRepoViewState, refreshRepoData]);

  const checkUpdates = useCallback(async (quiet = false) => {
    setCheckingUpdates(true);
    try {
      const info = await api.checkForUpdates();
      setUpdateInfo(info);
    } catch (e) {
      if (!quiet) {
        notify('error', e instanceof Error ? e.message : 'Update check failed');
      }
    } finally {
      setCheckingUpdates(false);
    }
  }, [notify]);

  // Initial Bootstrap
  useEffect(() => {
    (async () => {
      try {
        const boot = await api.bootstrap();
        setMode(boot.mode);
        setServerAvailable(api.isServerAvailable());
        setHealth(boot.health);
        await refreshGlobal();
        await loadAllReposAndActive();
        checkUpdates(true);
      } finally {
        setBooting(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-query graph when search / branchFilter changes
  useEffect(() => {
    if (!activeRepo || booting) return;
    const timer = setTimeout(() => {
      refreshRepoData(activeRepo, { searchVal: search, branchVal: branchFilter }).catch(() => {});
    }, 120);
    return () => clearTimeout(timer);
  }, [activeRepo, search, branchFilter, booting, refreshRepoData]);

  const runGitAction = async (actionName: string, fn: () => Promise<void>, okMessage?: string) => {
    if (!activeRepo) return;
    setBusyAction(actionName);
    try {
      await fn();
      await refreshRepoData(activeRepo);
      if (okMessage) notify('success', okMessage);
    } catch (e) {
      if (e instanceof ApiError && e.secret_warnings?.length) {
        setSecretFindings(e.secret_warnings);
      }
      notify('error', e instanceof Error ? e.message : `${actionName} failed`);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePull = async (modeOverride?: PullMode) => {
    if (!activeRepo) return;
    const chosenMode = modeOverride ?? pullMode;
    setBusyAction('pull');
    try {
      const res = await api.remotePull(activeRepo, { mode: chosenMode });
      setPushRejected(null);
      await refreshRepoData(activeRepo);
      notify('success', res.summary || 'Pulled remote updates');
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Pull failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePush = async (opts: { force_with_lease?: boolean } = {}) => {
    if (!activeRepo) return;
    setBusyAction('push');
    try {
      await api.remotePush(activeRepo, opts);
      setPushRejected(null);
      await refreshRepoData(activeRepo);
      notify('success', opts.force_with_lease ? 'Force-pushed branch (--force-with-lease)' : 'Pushed branch to remote');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'push_rejected_behind') {
        const fallbackBranch = status?.branch || graph?.head_branch || 'main';
        setPushRejected(
          e.push_rejected ?? {
            local_ref: `refs/heads/${fallbackBranch}`,
            remote_ref: `refs/remotes/origin/${fallbackBranch}`,
            remote: 'origin',
            branch: fallbackBranch,
            ahead: status?.ahead ?? 0,
            behind: status?.behind ?? 1,
            can_fast_forward: (status?.ahead ?? 0) === 0,
          },
        );
        await refreshRepoData(activeRepo).catch(() => {});
        return;
      }
      notify('error', e instanceof Error ? e.message : 'Push failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePullAndPush = async (modeOverride?: PullMode) => {
    if (!activeRepo) return;
    const chosenMode = modeOverride ?? pullMode;
    setBusyAction('pull-and-push');
    try {
      const res = await api.remotePullAndPush(activeRepo, { mode: chosenMode });
      setPushRejected(null);
      await refreshRepoData(activeRepo);
      notify('success', res.summary || 'Pulled and pushed to remote');
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Pull & Push failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSelectCommit = async (sha: string) => {
    if (!activeRepo) return;
    const seq = switchSeqRef.current;
    const repoAtCall = activeRepo;
    setInspectorMode('commit');
    setSelectedSha(sha);
    try {
      const detail = await api.getCommitDetail(repoAtCall, sha);
      if (seq !== switchSeqRef.current) return;
      setCommitDetail(detail);
    } catch (e) {
      if (seq === switchSeqRef.current) {
        notify('error', e instanceof Error ? e.message : 'Failed to load commit');
      }
    }
  };

  const handleToggleDemoMode = async () => {
    switchSeqRef.current += 1;
    repoCacheRef.current.clear();
    if (mode === 'demo') {
      if (!serverAvailable) {
        notify('info', 'Running in Standalone Web Demo Mode (start gittd-server for local repos).');
        return;
      }
      api.switchToServerMode();
      setMode(api.getMode());
    } else {
      api.switchToDemoMode();
      setMode('demo');
    }
    setSelectedSha(null);
    setCommitDetail(null);
    setInspectorMode('wip');
    setPushRejected(null);
    await refreshGlobal();
    await loadAllReposAndActive();
  };

  const cycleTheme = () => {
    const idx = THEMES.indexOf(theme);
    const next = THEMES[(idx + 1) % THEMES.length];
    setTheme(next);
  };

  const handleCloseRepo = async (path: string) => {
    repoCacheRef.current.delete(path);
    try {
      const r = await api.closeRepo(path);
      setRepos(r.recent);
      const next = r.active_path && r.active_path !== path ? r.active_path : r.recent[0]?.path ?? null;
      if (activeRepo === path || !next) {
        const seq = ++switchSeqRef.current;
        clearRepoViewState();
        setActiveRepo(next);
        setInspectorMode('wip');
        if (next) {
          const cached = repoCacheRef.current.get(next);
          if (cached) {
            setGraph(cached.graph);
            setStatus(cached.status);
            setRefs(cached.refs);
            setSecretFindings(cached.secretFindings);
            setInspectorMode(cached.inspectorMode);
            setSelectedSha(cached.selectedSha);
            setCommitDetail(cached.commitDetail);
          }
          setSwitchingRepo(true);
          try {
            await refreshRepoData(next, {
              resetSelection: !cached,
              branchVal: null,
              searchVal: '',
              seq,
            });
          } finally {
            if (seq === switchSeqRef.current) setSwitchingRepo(false);
          }
        } else {
          setGraph(null);
          setStatus(null);
          setRefs(null);
          setSecretFindings([]);
        }
      }
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Failed to close tab');
    }
  };

  const handleSelectRepo = async (path: string) => {
    if (path === activeRepo) return;
    const seq = ++switchSeqRef.current;

    // Close transient overlays immediately
    setDiffTarget(null);
    setConflictPath(null);
    setPushRejected(null);
    setCompareTarget(null);
    setFileHistoryPath(null);
    setBranchFilter(null);
    setSearch('');

    const cached = repoCacheRef.current.get(path);
    setActiveRepo(path);
    if (cached) {
      // Instant 0ms restore from per-repo cache while refreshing in background
      setGraph(cached.graph);
      setStatus(cached.status);
      setRefs(cached.refs);
      setSecretFindings(cached.secretFindings);
      setInspectorMode(cached.inspectorMode);
      setSelectedSha(cached.selectedSha);
      setCommitDetail(cached.commitDetail);
    } else {
      // Never leak previous repo's commit detail while loading an uncached repo
      setSelectedSha(null);
      setCommitDetail(null);
      setInspectorMode('wip');
    }

    setSwitchingRepo(true);
    try {
      await api.openRepo(path);
      if (seq !== switchSeqRef.current) return;
      await refreshRepoData(path, {
        resetSelection: !cached,
        branchVal: null,
        searchVal: '',
        seq,
      });
    } catch (e) {
      if (seq === switchSeqRef.current) {
        notify('error', e instanceof Error ? e.message : 'Failed to switch repository');
      }
    } finally {
      if (seq === switchSeqRef.current) setSwitchingRepo(false);
    }
  };

  const handleSetRepoAlias = async (path: string, alias: string | null, color: string | null) => {
    try {
      const res = await api.setRepoAlias(path, alias, color);
      setRepos(res.recent);
      notify('success', alias ? `Renamed tab to "${alias}"` : 'Reset repository alias');
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Failed to update alias');
    }
  };

  const handleToggleFocusBranch = () => {
    const hb = graph?.head_branch ?? status?.branch ?? null;
    if (!hb) return;
    setBranchFilter((curr) => (curr === hb ? null : hb));
  };

  const handleRestoreFile = async (sha: string, path: string) => {
    if (!activeRepo) return;
    await runGitAction(
      'restore-file',
      () => api.restoreFileFromCommit(activeRepo, sha, path),
      `Restored ${path} from ${sha.slice(0, 7)}`,
    );
  };

  const handlePickFolderNative = async () => {
    try {
      const picked = await api.pickFolder();
      if (picked.cancelled || !picked.path) return;
      try {
        await api.openRepo(picked.path);
        await loadAllReposAndActive();
      } catch {
        setRepoModalState({ open: true, initialTab: 'open', initialPath: picked.path });
      }
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Folder picker failed');
    }
  };

  const commandList: CommandItem[] = useMemo(
    () => [
      {
        id: 'open-repo',
        label: 'Open / Init / Clone Repository',
        category: 'Repository',
        run: () => setRepoModalState({ open: true, initialTab: 'open' }),
      },
      {
        id: 'welcome',
        label: 'Show Welcome / New Tab Dashboard',
        category: 'Repository',
        run: () => setActiveRepo(null),
      },
      {
        id: 'fetch',
        label: 'Git Fetch All Remotes',
        category: 'Remote',
        run: () => runGitAction('fetch', () => api.remoteFetch(activeRepo!), 'Fetched remotes'),
      },
      {
        id: 'pull',
        label: 'Git Pull Current Branch',
        category: 'Remote',
        run: () => handlePull(),
      },
      {
        id: 'pull-and-push',
        label: 'Git Pull (Fast-Forward) & Push',
        category: 'Remote',
        run: () => handlePullAndPush('fast_forward_if_possible'),
      },
      {
        id: 'push',
        label: 'Git Push Current Branch',
        category: 'Remote',
        run: () => handlePush(),
      },
      {
        id: 'branch',
        label: 'Create New Branch...',
        category: 'Branch',
        run: () =>
          setPromptModal({
            title: 'Create New Branch',
            placeholder: 'feat/my-new-feature',
            confirmLabel: 'Create & Checkout',
            onConfirm: (name) =>
              runGitAction('branch', () => api.createBranch(activeRepo!, name, undefined, true), `Checked out ${name}`),
          }),
      },
      {
        id: 'integrations',
        label: 'Open Integrations Hub (GitHub / GitLab / PRs)',
        category: 'Hubs',
        run: () => setIntegrationsTab('accounts'),
      },
      {
        id: 'security',
        label: 'Open Security Center (Vault / SSH / GPG / Secret Guard)',
        category: 'Security',
        run: () => setShowSecurity(true),
      },
      {
        id: 'reflog',
        label: 'Open Git Reflog',
        category: 'History',
        run: () => setShowReflog(true),
      },
      {
        id: 'updates',
        label: 'Check for Software Updates',
        category: 'Application',
        run: () => {
          setShowUpdates(true);
          checkUpdates(false);
        },
      },
      {
        id: 'theme',
        label: `Switch Theme (Current: ${theme})`,
        category: 'Appearance',
        run: cycleTheme,
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeRepo, theme, pullMode, status, graph],
  );

  if (booting) {
    return (
      <div className="h-screen w-screen bg-canvas flex flex-col items-center justify-center gap-3 text-secondary">
        <div className="w-8 h-8 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
        <span className="text-xs font-mono tracking-wider uppercase">Initializing Git TD...</span>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-canvas text-primary overflow-hidden">
      <TopBar
        mode={mode}
        serverAvailable={serverAvailable}
        repos={repos}
        activeRepo={activeRepo}
        headBranch={graph?.head_branch ?? status?.branch ?? null}
        branchFilter={branchFilter}
        localBranches={refs?.local_branches ?? []}
        ahead={status?.ahead ?? 0}
        behind={status?.behind ?? 0}
        busyAction={busyAction}
        theme={theme}
        accounts={accounts}
        securityStatus={securityStatus}
        secretFindingsCount={secretFindings.length}
        updateInfo={updateInfo}
        showSidebar={showSidebar}
        showInspector={showInspector}
        onToggleSidebar={() => setShowSidebar((v) => !v)}
        onToggleInspector={() => setShowInspector((v) => !v)}
        onSelectRepo={handleSelectRepo}
        onCloseRepo={handleCloseRepo}
        onSetRepoAlias={handleSetRepoAlias}
        onNewTab={() => {
          if (activeRepo !== null) {
            setActiveRepo(null);
            setPushRejected(null);
          } else {
            setRepoModalState({ open: true, initialTab: 'open' });
          }
        }}
        onCheckoutBranch={(name) =>
          runGitAction('checkout', () => api.checkout(activeRepo!, name), `Checked out ${name}`)
        }
        onToggleFocusBranch={handleToggleFocusBranch}
        onUndo={() => runGitAction('undo', () => api.undo(activeRepo!), 'Undid last action')}
        onRedo={() => runGitAction('redo', () => api.redo(activeRepo!), 'Redid action')}
        onFetch={() => runGitAction('fetch', () => api.remoteFetch(activeRepo!), 'Fetched all remotes')}
        pullMode={pullMode}
        onChangePullMode={setPullMode}
        onPull={handlePull}
        onPush={handlePush}
        onPullAndPush={handlePullAndPush}
        onCreateBranch={() =>
          setPromptModal({
            title: 'Create New Branch',
            placeholder: 'feat/new-branch',
            confirmLabel: 'Create & Checkout',
            onConfirm: (name) =>
              runGitAction('branch', () => api.createBranch(activeRepo!, name, undefined, true), `Created ${name}`),
          })
        }
        onStash={() =>
          setPromptModal({
            title: 'Stash Working Changes',
            placeholder: 'WIP message (optional)',
            confirmLabel: 'Stash Changes',
            defaultValue: `WIP on ${status?.branch ?? 'HEAD'}`,
            onConfirm: (msg) =>
              runGitAction('stash', () => api.stashSave(activeRepo!, msg), 'Saved changes to stash'),
          })
        }
        onPopStash={() =>
          runGitAction('stash-pop', () => api.stashApply(activeRepo!, 0, true), 'Popped latest stash')
        }
        onOpenCommandPalette={() => setShowCommandPalette(true)}
        onOpenShortcuts={() => setShowShortcuts(true)}
        onOpenIntegrations={() => setIntegrationsTab('accounts')}
        onOpenSecurity={() => setShowSecurity(true)}
        onOpenReflog={() => setShowReflog(true)}
        onOpenUpdates={() => {
          setShowUpdates(true);
          checkUpdates(false);
        }}
        onCycleTheme={cycleTheme}
        onToggleDemoMode={handleToggleDemoMode}
      />

      {/* Sleek 2px Top Shimmer Bar while syncing switched repo */}
      <div className="h-[2px] w-full bg-canvas overflow-hidden shrink-0">
        {switchingRepo && (
          <div className="h-full w-1/3 bg-gradient-to-r from-transparent via-cyan-400 to-transparent animate-repo-shimmer" />
        )}
      </div>

      {pushRejected && (
        <PushBehindBanner
          info={pushRejected}
          busyAction={busyAction}
          onPullAndPush={handlePullAndPush}
          onPullOnly={handlePull}
          onForcePush={() => handlePush({ force_with_lease: true })}
          onDismiss={() => setPushRejected(null)}
        />
      )}

      {/* Main Workspace: Welcome Screen OR 3-Pane Git Studio */}
      <main
        className={`flex-1 flex min-h-0 overflow-hidden transition-opacity duration-150 ${
          switchingRepo && !graph ? 'opacity-70' : 'opacity-100'
        }`}
      >
        {activeRepo === null ? (
          <WelcomeScreen
            recentRepos={repos}
            onPickFolderNative={handlePickFolderNative}
            onOpenBrowseAt={(path) =>
              setRepoModalState({ open: true, initialTab: 'open', initialPath: path })
            }
            onOpenCloneModal={() => setRepoModalState({ open: true, initialTab: 'clone' })}
            onOpenInitModal={() => setRepoModalState({ open: true, initialTab: 'init' })}
            onOpenRepo={handleSelectRepo}
            onRemoveRecent={handleCloseRepo}
            onSetRepoAlias={handleSetRepoAlias}
            onPreviewDemo={async () => {
              api.switchToDemoMode();
              setMode('demo');
              await refreshGlobal();
              await loadAllReposAndActive();
            }}
          />
        ) : (
          <>
            {showSidebar && (
              <>
                <LeftSidebar
                  width={sidebarWidth}
                  repoPath={activeRepo}
                  refs={refs}
                  pullRequests={pullRequests}
                  accounts={accounts}
                  headBranch={graph?.head_branch ?? status?.branch ?? null}
                  branchFilter={branchFilter}
                  onSelectBranchFilter={setBranchFilter}
                  onCheckoutBranch={(name) =>
                    runGitAction('checkout', () => api.checkout(activeRepo!, name), `Checked out ${name}`)
                  }
                  onDeleteBranch={(name) =>
                    runGitAction('delete-branch', () => api.deleteBranch(activeRepo!, name), `Deleted branch ${name}`)
                  }
                  onMergeBranch={(name) =>
                    runGitAction('merge', () => api.merge(activeRepo!, name), `Merged ${name}`)
                  }
                  onApplyStash={(idx, pop) =>
                    runGitAction('stash-apply', () => api.stashApply(activeRepo!, idx, pop), pop ? 'Popped stash' : 'Applied stash')
                  }
                  onDropStash={(idx) =>
                    runGitAction('stash-drop', () => api.stashDrop(activeRepo!, idx), 'Dropped stash')
                  }
                  onDeleteTag={(name) =>
                    runGitAction('delete-tag', () => api.deleteTag(activeRepo!, name), `Deleted tag ${name}`)
                  }
                  onOpenCreatePr={() => setIntegrationsTab('pulls')}
                  onOpenIntegrations={() => setIntegrationsTab('pulls')}
                />

                <div
                  onMouseDown={() => {
                    draggingRef.current = 'left';
                  }}
                  className="w-1 bg-transparent hover:bg-cyan-500/60 cursor-col-resize transition shrink-0"
                />
              </>
            )}

            <CommitGraph
              graph={graph}
              status={status}
              selectedSha={selectedSha}
              inspectorMode={inspectorMode}
              search={search}
              branchFilter={branchFilter}
              onSearchChange={setSearch}
              onClearBranchFilter={() => setBranchFilter(null)}
              onToggleFocusBranch={handleToggleFocusBranch}
              onSelectWip={() => setInspectorMode('wip')}
              onSelectCommit={handleSelectCommit}
              onLoadMore={() => {
                const next = graphLimit + 300;
                setGraphLimit(next);
                if (activeRepo) refreshRepoData(activeRepo, { limitVal: next });
              }}
              onCheckout={(target) =>
                runGitAction('checkout', () => api.checkout(activeRepo!, target), `Checked out ${target.slice(0, 18)}`)
              }
              onCreateBranchAt={(sha) =>
                setPromptModal({
                  title: `Create Branch at ${sha.slice(0, 7)}`,
                  placeholder: 'feat/from-commit',
                  confirmLabel: 'Create Branch',
                  onConfirm: (name) =>
                    runGitAction('branch', () => api.createBranch(activeRepo!, name, sha, true), `Created ${name}`),
                })
              }
              onCreateTagAt={(sha) =>
                setPromptModal({
                  title: `Create Tag at ${sha.slice(0, 7)}`,
                  placeholder: 'v0.4.0',
                  confirmLabel: 'Create Tag',
                  onConfirm: (name) =>
                    runGitAction('tag', () => api.createTag(activeRepo!, name, sha), `Created tag ${name}`),
                })
              }
              onMergeRef={(target) =>
                runGitAction('merge', () => api.merge(activeRepo!, target), `Merged ${target}`)
              }
              onRebaseOnto={(target) =>
                runGitAction('rebase', () => api.rebase(activeRepo!, target), `Rebased onto ${target.slice(0, 7)}`)
              }
              onCherryPick={(sha) =>
                runGitAction('cherry-pick', () => api.cherryPick(activeRepo!, sha), `Cherry-picked ${sha.slice(0, 7)}`)
              }
              onRevert={(sha) =>
                runGitAction('revert', () => api.revert(activeRepo!, sha), `Reverted ${sha.slice(0, 7)}`)
              }
              onReset={(sha, resetMode) =>
                runGitAction('reset', () => api.reset(activeRepo!, sha, resetMode), `Reset (${resetMode}) to ${sha.slice(0, 7)}`)
              }
              onCompareRevisions={(base, head) => setCompareTarget({ base, head })}
              onCopySha={(sha) => {
                navigator.clipboard?.writeText(sha);
                notify('info', `Copied SHA ${sha.slice(0, 10)}`);
              }}
            />

            {showInspector && (
              <>
                <div
                  onMouseDown={() => {
                    draggingRef.current = 'right';
                  }}
                  className="w-1 bg-transparent hover:bg-cyan-500/60 cursor-col-resize transition shrink-0"
                />

                <RightInspector
                  width={inspectorWidth}
                  mode={inspectorMode}
                  status={status}
                  commitDetail={commitDetail}
                  secretFindings={secretFindings}
                  gpgDefaultEnabled={securityStatus?.gpg_signing_enabled ?? false}
                  onSwitchToWip={() => setInspectorMode('wip')}
                  onSelectCommit={handleSelectCommit}
                  onStageFiles={(paths) => runGitAction('stage', () => api.stage(activeRepo!, { paths }))}
                  onStageAll={() => runGitAction('stage-all', () => api.stage(activeRepo!, { all: true }))}
                  onUnstageFiles={(paths) => runGitAction('unstage', () => api.unstage(activeRepo!, { paths }))}
                  onUnstageAll={() => runGitAction('unstage-all', () => api.unstage(activeRepo!, { all: true }))}
                  onDiscardFiles={(paths) =>
                    runGitAction('discard', () => api.discard(activeRepo!, { paths, include_untracked: true }), 'Discarded changes')
                  }
                  onCommit={async (payload) => {
                    if (!activeRepo) return false;
                    try {
                      const res = await api.commit(activeRepo, payload);
                      await refreshRepoData(activeRepo);
                      notify('success', `Committed ${res.sha.slice(0, 7)}`);
                      return true;
                    } catch (e) {
                      if (e instanceof ApiError && e.secret_warnings?.length) {
                        setSecretFindings(e.secret_warnings);
                      }
                      notify('error', e instanceof Error ? e.message : 'Commit failed');
                      return false;
                    }
                  }}
                  onOpenDiff={(opts) => setDiffTarget(opts)}
                  onOpenFileHistory={(path) => setFileHistoryPath(path)}
                  onRestoreFile={handleRestoreFile}
                  onOpenConflict={(path) => setConflictPath(path)}
                  onCopySha={(sha) => {
                    navigator.clipboard?.writeText(sha);
                    notify('info', `Copied SHA ${sha.slice(0, 10)}`);
                  }}
                  onAbortOperation={(op) =>
                    runGitAction('abort', async () => {
                      if (op.includes('rebasing')) await api.rebase(activeRepo!, '', { abort: true });
                      else await api.merge(activeRepo!, '', { abort: true });
                    }, `Aborted ${op}`)
                  }
                />
              </>
            )}
          </>
        )}
      </main>

      {/* Bottom Status Bar */}
      <footer className="h-6 px-3.5 bg-canvas border-t border-subtle flex items-center justify-between text-[11px] text-muted select-none shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-mono truncate max-w-md text-secondary">{activeRepo || 'No repository'}</span>
          {status?.upstream && (
            <span className="hidden sm:inline font-mono text-muted">
              {status.upstream}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0 font-mono">
          {health?.git_version && <span className="hidden md:inline">{health.git_version}</span>}
          <span className="text-secondary">
            v{health?.version || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.3.0')}
          </span>
        </div>
      </footer>

      {/* Modals */}
      {diffTarget && activeRepo && (
        <DiffViewer
          repo={activeRepo}
          target={diffTarget}
          onClose={() => setDiffTarget(null)}
          onStagePatch={async (patch, unstage) => {
            if (unstage) await api.unstage(activeRepo, { patch });
            else await api.stage(activeRepo, { patch });
            await refreshRepoData(activeRepo);
          }}
        />
      )}

      {conflictPath && activeRepo && (
        <ConflictResolver
          repo={activeRepo}
          path={conflictPath}
          onClose={() => setConflictPath(null)}
          onResolved={async () => {
            await refreshRepoData(activeRepo);
            notify('success', `Resolved & staged ${conflictPath}`);
          }}
        />
      )}

      {repoModalState.open && (
        <RepoManagerModal
          accounts={accounts}
          initialClone={repoModalState.initialClone}
          initialTab={repoModalState.initialTab}
          initialPath={repoModalState.initialPath}
          onClose={() => setRepoModalState({ open: false })}
          onRepoOpened={loadAllReposAndActive}
        />
      )}

      {integrationsTab && (
        <IntegrationsHub
          accounts={accounts}
          localBranches={(refs?.local_branches ?? []).map((b) => b.name)}
          headBranch={status?.branch ?? null}
          sshKeys={sshKeys}
          initialTab={integrationsTab}
          onClose={() => setIntegrationsTab(null)}
          onAccountsChanged={refreshGlobal}
          onPullsChanged={setPullRequests}
          onCloneRequest={(url, accountId, name) => {
            setIntegrationsTab(null);
            setRepoModalState({
              open: true,
              initialTab: 'clone',
              initialClone: { url, accountId, name },
            });
          }}
        />
      )}

      {showUpdates && (
        <UpdateModal
          info={updateInfo}
          checking={checkingUpdates}
          onCheckNow={() => checkUpdates(false)}
          onClose={() => setShowUpdates(false)}
        />
      )}

      {showSecurity && (
        <SecurityCenter
          repo={activeRepo || ''}
          status={securityStatus}
          onClose={() => setShowSecurity(false)}
          onStatusRefresh={refreshGlobal}
        />
      )}

      {showCommandPalette && (
        <CommandPaletteModal commands={commandList} onClose={() => setShowCommandPalette(false)} />
      )}

      {showReflog && activeRepo && (
        <ReflogModal
          repo={activeRepo}
          onClose={() => setShowReflog(false)}
          onCheckout={(sha) =>
            runGitAction('checkout', () => api.checkout(activeRepo, sha), `Checked out ${sha.slice(0, 7)}`)
          }
        />
      )}

      {compareTarget && activeRepo && (
        <CompareModal
          repo={activeRepo}
          initialBase={compareTarget.base}
          initialHead={compareTarget.head}
          onClose={() => setCompareTarget(null)}
          onOpenDiff={(opts) => setDiffTarget(opts)}
        />
      )}

      {fileHistoryPath && activeRepo && (
        <FileHistoryModal
          repo={activeRepo}
          path={fileHistoryPath}
          onClose={() => setFileHistoryPath(null)}
          onOpenDiff={(opts) => setDiffTarget(opts)}
        />
      )}

      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}

      {promptModal && (
        <InputPromptModal
          title={promptModal.title}
          placeholder={promptModal.placeholder}
          confirmLabel={promptModal.confirmLabel}
          defaultValue={promptModal.defaultValue}
          onConfirm={promptModal.onConfirm}
          onClose={() => setPromptModal(null)}
        />
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-9 left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 rounded-lg border shadow-elevated flex items-center gap-2 text-xs font-medium ${
            toast.kind === 'error'
              ? 'bg-rose-950/95 border-rose-500/60 text-rose-200'
              : toast.kind === 'success'
                ? 'bg-emerald-950/95 border-emerald-500/60 text-emerald-200'
                : 'bg-card border-strong text-primary'
          }`}
        >
          {toast.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          ) : toast.kind === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <Info className="w-4 h-4 text-cyan-400 shrink-0" />
          )}
          <span>{toast.message}</span>
          <button type="button" onClick={() => setToast(null)} className="ml-1 opacity-70 hover:opacity-100 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
