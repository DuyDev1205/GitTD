import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, CheckCircle2, Info, RefreshCw, X } from 'lucide-react';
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
  const branchGraphCacheRef = useRef<Map<string, GraphResponse>>(new Map());
  const commitDetailCacheRef = useRef<Map<string, CommitDetailResponse>>(new Map());
  const switchSeqRef = useRef(0);
  const graphReqSeqRef = useRef(0);
  const commitReqSeqRef = useRef(0);
  const lastQueriedFilterRef = useRef<{ repo: string | null; search: string; branch: string | null }>({
    repo: null,
    search: '',
    branch: null,
  });
  const activeRepoRef = useRef<string | null>(activeRepo);
  activeRepoRef.current = activeRepo;
  const statusRef = useRef<StatusResponse | null>(status);
  statusRef.current = status;
  const graphRef = useRef<GraphResponse | null>(graph);
  graphRef.current = graph;
  const latestStateRef = useRef({
    search,
    branchFilter,
    graphLimit,
    inspectorMode,
    selectedSha,
    commitDetail,
  });
  latestStateRef.current = {
    search,
    branchFilter,
    graphLimit,
    inspectorMode,
    selectedSha,
    commitDetail,
  };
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
    setSearch('');
  }, []);

  const evictRepoDerivedCaches = useCallback((repoPath: string) => {
    const branchPrefix = `${repoPath}::`;
    for (const k of branchGraphCacheRef.current.keys()) {
      if (k.startsWith(branchPrefix)) branchGraphCacheRef.current.delete(k);
    }
    const commitPrefix = `${repoPath}:`;
    for (const k of commitDetailCacheRef.current.keys()) {
      if (k.startsWith(commitPrefix)) commitDetailCacheRef.current.delete(k);
    }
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
      const cur = latestStateRef.current;
      const sVal = opts.searchVal !== undefined ? opts.searchVal : cur.search;
      const bVal = opts.branchVal !== undefined ? opts.branchVal : cur.branchFilter;
      const lVal = opts.limitVal !== undefined ? opts.limitVal : cur.graphLimit;

      lastQueriedFilterRef.current = { repo: repoPath, search: sVal, branch: bVal ?? null };

      const [g, st, rf] = await Promise.all([
        api.getGraph(repoPath, { limit: lVal, skip: 0, search: sVal || undefined, branch: bVal || undefined }),
        api.getStatus(repoPath),
        api.getRefs(repoPath),
      ]);
      if (reqSeq !== switchSeqRef.current || repoPath !== activeRepoRef.current) return;

      const secrets =
        st.staged.length > 0 ? await api.scanStaged(repoPath).catch(() => []) : [];
      if (reqSeq !== switchSeqRef.current || repoPath !== activeRepoRef.current) return;

      if (!sVal) {
        branchGraphCacheRef.current.set(`${repoPath}::${bVal ?? '__ALL__'}`, g);
      }

      setGraph(g);
      setStatus(st);
      setRefs(rf);
      setSecretFindings(secrets);

      const post = latestStateRef.current;
      const hasWip =
        st.staged.length + st.unstaged.length + st.untracked.length + st.conflicted.length > 0;
      const currentShaStillValid =
        !opts.resetSelection && !!post.selectedSha && g.nodes.some((n) => n.sha === post.selectedSha);

      let nextInspectorMode: 'wip' | 'commit' = post.inspectorMode;
      let nextSelectedSha: string | null = post.selectedSha;
      let nextCommitDetail: CommitDetailResponse | null = post.commitDetail;

      const loadCommitDetailCached = async (sha: string) => {
        const key = `${repoPath}:${sha}`;
        const hit = commitDetailCacheRef.current.get(key);
        if (hit) return hit;
        const detail = await api.getCommitDetail(repoPath, sha).catch(() => null);
        if (detail) commitDetailCacheRef.current.set(key, detail);
        return detail;
      };

      if (opts.resetSelection || (!currentShaStillValid && post.inspectorMode === 'commit')) {
        if (hasWip) {
          nextInspectorMode = 'wip';
          nextSelectedSha = null;
          nextCommitDetail = null;
        } else if (g.nodes[0]) {
          nextInspectorMode = 'commit';
          nextSelectedSha = g.nodes[0].sha;
          nextCommitDetail = await loadCommitDetailCached(g.nodes[0].sha);
        } else {
          nextInspectorMode = 'wip';
          nextSelectedSha = null;
          nextCommitDetail = null;
        }
      } else if (!hasWip && g.nodes[0] && post.inspectorMode === 'wip' && !post.selectedSha) {
        nextInspectorMode = 'commit';
        nextSelectedSha = g.nodes[0].sha;
        nextCommitDetail = await loadCommitDetailCached(g.nodes[0].sha);
      } else if (currentShaStillValid && post.selectedSha) {
        const detail = await loadCommitDetailCached(post.selectedSha);
        if (detail) nextCommitDetail = detail;
      }

      if (reqSeq !== switchSeqRef.current || repoPath !== activeRepoRef.current) return;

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
    [],
  );

  const fetchGraphOnly = useCallback(
    async (
      repoPath: string,
      searchVal: string,
      branchVal: string | null,
      limitVal: number,
      force = false,
    ) => {
      const cacheKey = `${repoPath}::${branchVal ?? '__ALL__'}`;
      if (!searchVal && !force) {
        const cachedGraph = branchGraphCacheRef.current.get(cacheKey);
        if (cachedGraph) {
          graphReqSeqRef.current += 1;
          setGraph(cachedGraph);
          return;
        }
      }

      const gSeq = ++graphReqSeqRef.current;
      const g = await api.getGraph(repoPath, {
        limit: limitVal,
        skip: 0,
        search: searchVal || undefined,
        branch: branchVal || undefined,
      });
      if (gSeq !== graphReqSeqRef.current || repoPath !== activeRepoRef.current) return;
      if (!searchVal) {
        branchGraphCacheRef.current.set(cacheKey, g);
      }
      setGraph(g);
    },
    [],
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
      const repo = activeRepoRef.current;
      if (repo) {
        evictRepoDerivedCaches(repo);
        refreshRepoData(repo).catch(() => {});
      }
    };
    window.addEventListener('gittd:refresh', onRefresh);
    return () => window.removeEventListener('gittd:refresh', onRefresh);
  }, [evictRepoDerivedCaches, refreshRepoData]);

  const loadAllReposAndActive = useCallback(async () => {
    const r = await api.listRepos();
    setRepos(r.recent);
    const target = r.active_path || r.recent[0]?.path || null;
    clearRepoViewState();
    activeRepoRef.current = target;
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

  // Re-query graph ONLY when search or branchFilter changes (never on commit selection)
  useEffect(() => {
    if (!activeRepo || booting) return;
    const prev = lastQueriedFilterRef.current;
    if (prev.repo === activeRepo && prev.search === search && prev.branch === branchFilter) {
      return;
    }
    const searchChanged = prev.repo === activeRepo && prev.search !== search;
    lastQueriedFilterRef.current = { repo: activeRepo, search, branch: branchFilter };

    if (!search) {
      const cachedGraph = branchGraphCacheRef.current.get(
        `${activeRepo}::${branchFilter ?? '__ALL__'}`,
      );
      if (cachedGraph) {
        graphReqSeqRef.current += 1;
        setGraph(cachedGraph);
        return;
      }
    }

    const delay = searchChanged ? 120 : 0;
    const timer = setTimeout(() => {
      fetchGraphOnly(activeRepo, search, branchFilter, latestStateRef.current.graphLimit).catch(
        () => {},
      );
    }, delay);
    return () => clearTimeout(timer);
  }, [activeRepo, search, branchFilter, booting, fetchGraphOnly]);

  const runGitAction = useCallback(
    async (actionName: string, fn: () => Promise<void>, okMessage?: string) => {
      const repo = activeRepoRef.current;
      if (!repo) return;
      setBusyAction(actionName);
      try {
        await fn();
        evictRepoDerivedCaches(repo);
        await refreshRepoData(repo);
        if (okMessage) notify('success', okMessage);
      } catch (e) {
        if (e instanceof ApiError && e.secret_warnings?.length) {
          setSecretFindings(e.secret_warnings);
        }
        notify('error', e instanceof Error ? e.message : `${actionName} failed`);
      } finally {
        setBusyAction(null);
      }
    },
    [evictRepoDerivedCaches, notify, refreshRepoData],
  );

  const handlePull = useCallback(
    async (modeOverride?: PullMode) => {
      const repo = activeRepoRef.current;
      if (!repo) return;
      const chosenMode = modeOverride ?? pullMode;
      setBusyAction('pull');
      try {
        const res = await api.remotePull(repo, { mode: chosenMode });
        setPushRejected(null);
        evictRepoDerivedCaches(repo);
        await refreshRepoData(repo);
        notify('success', res.summary || 'Pulled remote updates');
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Pull failed');
      } finally {
        setBusyAction(null);
      }
    },
    [evictRepoDerivedCaches, notify, pullMode, refreshRepoData],
  );

  const handlePush = useCallback(
    async (opts: { force_with_lease?: boolean } = {}) => {
      const repo = activeRepoRef.current;
      if (!repo) return;
      setBusyAction('push');
      try {
        await api.remotePush(repo, opts);
        setPushRejected(null);
        evictRepoDerivedCaches(repo);
        await refreshRepoData(repo);
        notify(
          'success',
          opts.force_with_lease ? 'Force-pushed branch (--force-with-lease)' : 'Pushed branch to remote',
        );
      } catch (e) {
        if (e instanceof ApiError && e.code === 'push_rejected_behind') {
          const st = statusRef.current;
          const gr = graphRef.current;
          const fallbackBranch = st?.branch || gr?.head_branch || 'main';
          setPushRejected(
            e.push_rejected ?? {
              local_ref: `refs/heads/${fallbackBranch}`,
              remote_ref: `refs/remotes/origin/${fallbackBranch}`,
              remote: 'origin',
              branch: fallbackBranch,
              ahead: st?.ahead ?? 0,
              behind: st?.behind ?? 1,
              can_fast_forward: (st?.ahead ?? 0) === 0,
            },
          );
          await refreshRepoData(repo).catch(() => {});
          return;
        }
        notify('error', e instanceof Error ? e.message : 'Push failed');
      } finally {
        setBusyAction(null);
      }
    },
    [evictRepoDerivedCaches, notify, refreshRepoData],
  );

  const handlePullAndPush = useCallback(
    async (modeOverride?: PullMode) => {
      const repo = activeRepoRef.current;
      if (!repo) return;
      const chosenMode = modeOverride ?? pullMode;
      setBusyAction('pull-and-push');
      try {
        const res = await api.remotePullAndPush(repo, { mode: chosenMode });
        setPushRejected(null);
        evictRepoDerivedCaches(repo);
        await refreshRepoData(repo);
        notify('success', res.summary || 'Pulled and pushed to remote');
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Pull & Push failed');
      } finally {
        setBusyAction(null);
      }
    },
    [evictRepoDerivedCaches, notify, pullMode, refreshRepoData],
  );

  const handleSelectCommit = useCallback(
    async (sha: string) => {
      const repoAtCall = activeRepoRef.current;
      if (!repoAtCall) return;
      const cSeq = ++commitReqSeqRef.current;
      setInspectorMode('commit');
      setSelectedSha(sha);

      const cacheKey = `${repoAtCall}:${sha}`;
      const cached = commitDetailCacheRef.current.get(cacheKey);
      if (cached) {
        setCommitDetail(cached);
        return;
      }

      try {
        const detail = await api.getCommitDetail(repoAtCall, sha);
        if (cSeq !== commitReqSeqRef.current || repoAtCall !== activeRepoRef.current) return;
        commitDetailCacheRef.current.set(cacheKey, detail);
        setCommitDetail(detail);
      } catch (e) {
        if (cSeq === commitReqSeqRef.current && repoAtCall === activeRepoRef.current) {
          notify('error', e instanceof Error ? e.message : 'Failed to load commit');
        }
      }
    },
    [notify],
  );

  const handleToggleDemoMode = useCallback(async () => {
    switchSeqRef.current += 1;
    graphReqSeqRef.current += 1;
    commitReqSeqRef.current += 1;
    repoCacheRef.current.clear();
    branchGraphCacheRef.current.clear();
    commitDetailCacheRef.current.clear();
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
  }, [loadAllReposAndActive, mode, notify, refreshGlobal, serverAvailable]);

  const cycleTheme = useCallback(() => {
    setTheme((curr) => {
      const idx = THEMES.indexOf(curr);
      return THEMES[(idx + 1) % THEMES.length];
    });
  }, []);

  const handleCloseRepo = useCallback(
    async (path: string) => {
      repoCacheRef.current.delete(path);
      evictRepoDerivedCaches(path);
      try {
        const r = await api.closeRepo(path);
        setRepos(r.recent);
        const next = r.active_path && r.active_path !== path ? r.active_path : r.recent[0]?.path ?? null;
        if (activeRepoRef.current === path || !next) {
          const seq = ++switchSeqRef.current;
          graphReqSeqRef.current += 1;
          commitReqSeqRef.current += 1;
          clearRepoViewState();
          activeRepoRef.current = next;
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
    },
    [clearRepoViewState, evictRepoDerivedCaches, notify, refreshRepoData],
  );

  const handleSelectRepo = useCallback(
    async (path: string) => {
      if (path === activeRepoRef.current) return;
      const seq = ++switchSeqRef.current;
      graphReqSeqRef.current += 1;
      commitReqSeqRef.current += 1;

      // Close transient overlays immediately
      setDiffTarget(null);
      setConflictPath(null);
      setPushRejected(null);
      setCompareTarget(null);
      setFileHistoryPath(null);
      setBranchFilter(null);
      setSearch('');
      lastQueriedFilterRef.current = { repo: path, search: '', branch: null };

      const cached = repoCacheRef.current.get(path);
      activeRepoRef.current = path;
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
        if (seq !== switchSeqRef.current || activeRepoRef.current !== path) return;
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
    },
    [notify, refreshRepoData],
  );

  const handleSetRepoAlias = useCallback(
    async (path: string, alias: string | null, color: string | null) => {
      try {
        const res = await api.setRepoAlias(path, alias, color);
        setRepos(res.recent);
        notify('success', alias ? `Renamed tab to "${alias}"` : 'Reset repository alias');
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Failed to update alias');
      }
    },
    [notify],
  );

  const handleToggleFocusBranch = useCallback(() => {
    const hb = graphRef.current?.head_branch ?? statusRef.current?.branch ?? null;
    if (!hb) return;
    setBranchFilter((curr) => (curr === hb ? null : hb));
  }, []);

  const handleRestoreFile = useCallback(
    async (sha: string, path: string) => {
      const repo = activeRepoRef.current;
      if (!repo) return;
      await runGitAction(
        'restore-file',
        () => api.restoreFileFromCommit(repo, sha, path),
        `Restored ${path} from ${sha.slice(0, 7)}`,
      );
    },
    [runGitAction],
  );

  const handlePickFolderNative = useCallback(async () => {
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
  }, [loadAllReposAndActive, notify]);

  // Stable UI callbacks so React.memo prevents re-rendering LeftSidebar / TopBar / RightInspector on commit hover or click
  const handleToggleSidebar = useCallback(() => setShowSidebar((v) => !v), []);
  const handleToggleInspector = useCallback(() => setShowInspector((v) => !v), []);
  const handleNewTab = useCallback(() => {
    if (activeRepoRef.current !== null) {
      activeRepoRef.current = null;
      setActiveRepo(null);
      setPushRejected(null);
    } else {
      setRepoModalState({ open: true, initialTab: 'open' });
    }
  }, []);
  const handleCheckout = useCallback(
    (target: string) =>
      runGitAction('checkout', () => api.checkout(activeRepoRef.current!, target), `Checked out ${target.slice(0, 24)}`),
    [runGitAction],
  );
  const handleUndo = useCallback(
    () => runGitAction('undo', () => api.undo(activeRepoRef.current!), 'Undid last action'),
    [runGitAction],
  );
  const handleRedo = useCallback(
    () => runGitAction('redo', () => api.redo(activeRepoRef.current!), 'Redid action'),
    [runGitAction],
  );
  const handleFetch = useCallback(
    () => runGitAction('fetch', () => api.remoteFetch(activeRepoRef.current!), 'Fetched all remotes'),
    [runGitAction],
  );
  const handleCreateBranchPrompt = useCallback(() => {
    setPromptModal({
      title: 'Create New Branch',
      placeholder: 'feat/new-branch',
      confirmLabel: 'Create & Checkout',
      onConfirm: (name) =>
        runGitAction('branch', () => api.createBranch(activeRepoRef.current!, name, undefined, true), `Created ${name}`),
    });
  }, [runGitAction]);
  const handleStashPrompt = useCallback(() => {
    setPromptModal({
      title: 'Stash Working Changes',
      placeholder: 'WIP message (optional)',
      confirmLabel: 'Stash Changes',
      defaultValue: `WIP on ${statusRef.current?.branch ?? 'HEAD'}`,
      onConfirm: (msg) =>
        runGitAction('stash', () => api.stashSave(activeRepoRef.current!, msg), 'Saved changes to stash'),
    });
  }, [runGitAction]);
  const handlePopStash = useCallback(
    () => runGitAction('stash-pop', () => api.stashApply(activeRepoRef.current!, 0, true), 'Popped latest stash'),
    [runGitAction],
  );
  const handleOpenCommandPalette = useCallback(() => setShowCommandPalette(true), []);
  const handleOpenShortcuts = useCallback(() => setShowShortcuts(true), []);
  const handleOpenIntegrationsAccounts = useCallback(() => setIntegrationsTab('accounts'), []);
  const handleOpenIntegrationsPulls = useCallback(() => setIntegrationsTab('pulls'), []);
  const handleOpenSecurity = useCallback(() => setShowSecurity(true), []);
  const handleOpenReflog = useCallback(() => setShowReflog(true), []);
  const handleDeleteBranch = useCallback(
    (name: string) =>
      runGitAction('delete-branch', () => api.deleteBranch(activeRepoRef.current!, name), `Deleted branch ${name}`),
    [runGitAction],
  );
  const handleMergeBranch = useCallback(
    (name: string) =>
      runGitAction('merge', () => api.merge(activeRepoRef.current!, name), `Merged ${name}`),
    [runGitAction],
  );
  const handleApplyStash = useCallback(
    (idx: number, pop: boolean) =>
      runGitAction(
        'stash-apply',
        () => api.stashApply(activeRepoRef.current!, idx, pop),
        pop ? 'Popped stash' : 'Applied stash',
      ),
    [runGitAction],
  );
  const handleDropStash = useCallback(
    (idx: number) =>
      runGitAction('stash-drop', () => api.stashDrop(activeRepoRef.current!, idx), 'Dropped stash'),
    [runGitAction],
  );
  const handleDeleteTag = useCallback(
    (name: string) =>
      runGitAction('delete-tag', () => api.deleteTag(activeRepoRef.current!, name), `Deleted tag ${name}`),
    [runGitAction],
  );
  const handleClearBranchFilter = useCallback(() => setBranchFilter(null), []);
  const handleSelectWip = useCallback(() => setInspectorMode('wip'), []);
  const handleLoadMoreGraph = useCallback(() => {
    const repo = activeRepoRef.current;
    const next = latestStateRef.current.graphLimit + 300;
    setGraphLimit(next);
    if (repo) {
      fetchGraphOnly(
        repo,
        latestStateRef.current.search,
        latestStateRef.current.branchFilter,
        next,
        true,
      ).catch(() => {});
    }
  }, [fetchGraphOnly]);
  const handleCreateBranchAt = useCallback(
    (sha: string) =>
      setPromptModal({
        title: `Create Branch at ${sha.slice(0, 7)}`,
        placeholder: 'feat/from-commit',
        confirmLabel: 'Create Branch',
        onConfirm: (name) =>
          runGitAction('branch', () => api.createBranch(activeRepoRef.current!, name, sha, true), `Created ${name}`),
      }),
    [runGitAction],
  );
  const handleCreateTagAt = useCallback(
    (sha: string) =>
      setPromptModal({
        title: `Create Tag at ${sha.slice(0, 7)}`,
        placeholder: 'v0.4.2',
        confirmLabel: 'Create Tag',
        onConfirm: (name) =>
          runGitAction('tag', () => api.createTag(activeRepoRef.current!, name, sha), `Created tag ${name}`),
      }),
    [runGitAction],
  );
  const handleRebaseOnto = useCallback(
    (target: string) =>
      runGitAction('rebase', () => api.rebase(activeRepoRef.current!, target), `Rebased onto ${target.slice(0, 7)}`),
    [runGitAction],
  );
  const handleCherryPick = useCallback(
    (sha: string) =>
      runGitAction('cherry-pick', () => api.cherryPick(activeRepoRef.current!, sha), `Cherry-picked ${sha.slice(0, 7)}`),
    [runGitAction],
  );
  const handleRevert = useCallback(
    (sha: string) =>
      runGitAction('revert', () => api.revert(activeRepoRef.current!, sha), `Reverted ${sha.slice(0, 7)}`),
    [runGitAction],
  );
  const handleReset = useCallback(
    (sha: string, resetMode: 'soft' | 'mixed' | 'hard') =>
      runGitAction('reset', () => api.reset(activeRepoRef.current!, sha, resetMode), `Reset (${resetMode}) to ${sha.slice(0, 7)}`),
    [runGitAction],
  );
  const handleCompareRevisions = useCallback(
    (base: string, head: string) => setCompareTarget({ base, head }),
    [],
  );
  const handleCopySha = useCallback(
    (sha: string) => {
      navigator.clipboard?.writeText(sha);
      notify('info', `Copied SHA ${sha.slice(0, 10)}`);
    },
    [notify],
  );
  const handleStageFiles = useCallback(
    (paths: string[]) => runGitAction('stage', () => api.stage(activeRepoRef.current!, { paths })),
    [runGitAction],
  );
  const handleStageAll = useCallback(
    () => runGitAction('stage-all', () => api.stage(activeRepoRef.current!, { all: true })),
    [runGitAction],
  );
  const handleUnstageFiles = useCallback(
    (paths: string[]) => runGitAction('unstage', () => api.unstage(activeRepoRef.current!, { paths })),
    [runGitAction],
  );
  const handleUnstageAll = useCallback(
    () => runGitAction('unstage-all', () => api.unstage(activeRepoRef.current!, { all: true })),
    [runGitAction],
  );
  const handleDiscardFiles = useCallback(
    (paths: string[]) =>
      runGitAction(
        'discard',
        () => api.discard(activeRepoRef.current!, { paths, include_untracked: true }),
        'Discarded changes',
      ),
    [runGitAction],
  );
  const handleCommitSubmit = useCallback(
    async (payload: {
      summary: string;
      description: string;
      amend: boolean;
      sign: boolean;
      allow_secrets?: boolean;
    }) => {
      const repo = activeRepoRef.current;
      if (!repo) return false;
      try {
        const res = await api.commit(repo, payload);
        evictRepoDerivedCaches(repo);
        await refreshRepoData(repo);
        notify('success', `Committed ${res.sha.slice(0, 7)}`);
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.secret_warnings?.length) {
          setSecretFindings(e.secret_warnings);
        }
        notify('error', e instanceof Error ? e.message : 'Commit failed');
        return false;
      }
    },
    [evictRepoDerivedCaches, notify, refreshRepoData],
  );
  const handleAbortOperation = useCallback(
    (op: string) =>
      runGitAction(
        'abort',
        async () => {
          const repo = activeRepoRef.current!;
          if (op.includes('rebasing')) await api.rebase(repo, '', { abort: true });
          else await api.merge(repo, '', { abort: true });
        },
        `Aborted ${op}`,
      ),
    [runGitAction],
  );

  const appVersion =
    updateInfo?.current_version ??
    health?.version ??
    (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.4.2');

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
        showSidebar={showSidebar}
        showInspector={showInspector}
        onToggleSidebar={handleToggleSidebar}
        onToggleInspector={handleToggleInspector}
        onSelectRepo={handleSelectRepo}
        onCloseRepo={handleCloseRepo}
        onSetRepoAlias={handleSetRepoAlias}
        onNewTab={handleNewTab}
        onCheckoutBranch={handleCheckout}
        onToggleFocusBranch={handleToggleFocusBranch}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onFetch={handleFetch}
        pullMode={pullMode}
        onChangePullMode={setPullMode}
        onPull={handlePull}
        onPush={handlePush}
        onPullAndPush={handlePullAndPush}
        onCreateBranch={handleCreateBranchPrompt}
        onStash={handleStashPrompt}
        onPopStash={handlePopStash}
        onOpenCommandPalette={handleOpenCommandPalette}
        onOpenShortcuts={handleOpenShortcuts}
        onOpenIntegrations={handleOpenIntegrationsAccounts}
        onOpenSecurity={handleOpenSecurity}
        onOpenReflog={handleOpenReflog}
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
                  onCheckoutBranch={handleCheckout}
                  onDeleteBranch={handleDeleteBranch}
                  onMergeBranch={handleMergeBranch}
                  onApplyStash={handleApplyStash}
                  onDropStash={handleDropStash}
                  onDeleteTag={handleDeleteTag}
                  onOpenCreatePr={handleOpenIntegrationsPulls}
                  onOpenIntegrations={handleOpenIntegrationsPulls}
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
              onClearBranchFilter={handleClearBranchFilter}
              onToggleFocusBranch={handleToggleFocusBranch}
              onSelectWip={handleSelectWip}
              onSelectCommit={handleSelectCommit}
              onLoadMore={handleLoadMoreGraph}
              onCheckout={handleCheckout}
              onCreateBranchAt={handleCreateBranchAt}
              onCreateTagAt={handleCreateTagAt}
              onMergeRef={handleMergeBranch}
              onRebaseOnto={handleRebaseOnto}
              onCherryPick={handleCherryPick}
              onRevert={handleRevert}
              onReset={handleReset}
              onCompareRevisions={handleCompareRevisions}
              onCopySha={handleCopySha}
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
                  selectedSha={selectedSha}
                  status={status}
                  commitDetail={commitDetail}
                  secretFindings={secretFindings}
                  gpgDefaultEnabled={securityStatus?.gpg_signing_enabled ?? false}
                  onSwitchToWip={handleSelectWip}
                  onSelectCommit={handleSelectCommit}
                  onStageFiles={handleStageFiles}
                  onStageAll={handleStageAll}
                  onUnstageFiles={handleUnstageFiles}
                  onUnstageAll={handleUnstageAll}
                  onDiscardFiles={handleDiscardFiles}
                  onCommit={handleCommitSubmit}
                  onOpenDiff={setDiffTarget}
                  onOpenFileHistory={setFileHistoryPath}
                  onRestoreFile={handleRestoreFile}
                  onOpenConflict={setConflictPath}
                  onCopySha={handleCopySha}
                  onAbortOperation={handleAbortOperation}
                />
              </>
            )}
          </>
        )}
      </main>

      {/* Bottom Status Bar */}
      <footer className="h-7 px-3.5 bg-canvas border-t border-subtle flex items-center justify-between text-[11px] text-muted select-none shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-mono truncate max-w-md text-secondary">{activeRepo || 'No repository'}</span>
          {status?.upstream && (
            <span className="hidden sm:inline font-mono text-muted">
              {status.upstream}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5 shrink-0 font-mono">
          {health?.git_version && <span className="hidden md:inline">{health.git_version}</span>}
          <button
            type="button"
            data-testid="footer-update-btn"
            onClick={() => {
              setShowUpdates(true);
              checkUpdates(false);
            }}
            title={
              updateInfo?.update_available
                ? `Update available: v${updateInfo.latest_version} — Click to update`
                : `Git TD v${appVersion} — Click to check for updates`
            }
            className={`h-5 px-2 rounded-full border text-[11px] font-medium flex items-center gap-1.5 transition cursor-pointer ${
              updateInfo?.update_available
                ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300 hover:bg-emerald-500/30'
                : 'bg-indigo-500/15 border-indigo-400/35 text-indigo-300 hover:bg-indigo-500/25'
            }`}
          >
            {updateInfo?.update_available ? (
              <>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <ArrowDown className="w-3 h-3 shrink-0" />
                <span>Update v{updateInfo.latest_version}</span>
              </>
            ) : (
              <>
                <RefreshCw className={`w-3 h-3 shrink-0 ${checkingUpdates ? 'animate-spin' : ''}`} />
                <span>{checkingUpdates ? 'Checking...' : `v${appVersion}`}</span>
              </>
            )}
          </button>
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
            evictRepoDerivedCaches(activeRepo);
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
            evictRepoDerivedCaches(activeRepo);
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
