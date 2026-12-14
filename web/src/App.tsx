import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  CheckCircle2,
  Download,
  ExternalLink,
  Info,
  Monitor,
  RefreshCw,
  Search,
  Terminal,
  X,
} from 'lucide-react';
import { api, ApiError } from './api/client';
import {
  checkNativeTauriUpdate,
  hasTauriUpdater,
  type TauriUpdateProgress,
} from './api/tauriUpdater';
import { CommitGraph, DEFAULT_GRAPH_PREFS } from './components/CommitGraph';
import { ChangelogModal } from './components/ChangelogModal';
import { ConflictResolver } from './components/ConflictResolver';
import { DiffViewer } from './components/DiffViewer';
import { IntegrationsHub } from './components/IntegrationsHub';
import { LeftSidebar } from './components/LeftSidebar';
import { GitTdLogo } from './components/Logo';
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
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { TerminalPanel, type IntegratedTerminalTab } from './components/TerminalPanel';
import { TopBar } from './components/TopBar';
import { UpdateModal } from './components/UpdateModal';
import { WelcomeScreen } from './components/WelcomeScreen';
import {
  UI_SCALE_OPTIONS,
  type AppMode,
  type CommitDetailResponse,
  type GeminiProviderConfig,
  type GraphPrefs,
  type GraphResponse,
  type HealthResponse,
  type ProviderAccount,
  type PullMode,
  type PullRequest,
  type PushRejectedInfo,
  type RefsResponse,
  type RepoChangelogConfig,
  type RepoSummary,
  type SecretFinding,
  type SecurityStatusResponse,
  type ShortcutPrefs,
  type SshKeyItem,
  type StatusResponse,
  type TerminalShell,
  type ThemeName,
  type UiScale,
  type UpdateCheckResponse,
} from './types/api';

const DEFAULT_SHORTCUT_PREFS: ShortcutPrefs = {
  enableRepoNumberShortcuts: true,
  repoSwitchModifier: 'ctrl',
  showTabNumbers: true,
};

interface ToastItem {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
  exiting?: boolean;
  durationMs: number;
}

function getWipCount(st: StatusResponse | null): number {
  if (!st) return 0;
  return (
    (st.staged?.length ?? 0) +
    (st.unstaged?.length ?? 0) +
    (st.untracked?.length ?? 0) +
    (st.conflicted?.length ?? 0)
  );
}

const THEMES: ThemeName[] = ['studio-dark', 'zed-obsidian', 'studio-light'];
const LEGACY_THEME_MAP: Record<string, ThemeName> = {
  'kraken-dark': 'studio-dark',
  'midnight-oled': 'zed-obsidian',
  'crisp-light': 'studio-light',
};
const PULL_MODES: PullMode[] = ['fast_forward_if_possible', 'fast_forward_only', 'rebase'];

function statusFilesSignature(st: StatusResponse): string {
  const ser = (arr: StatusResponse['staged']) =>
    arr
      .map((f) => `${f.path}:${f.status}`)
      .sort()
      .join('|');
  return [ser(st.staged), ser(st.unstaged), ser(st.untracked), ser(st.conflicted)].join('::');
}

function stagedSignature(st: StatusResponse): string {
  return st.staged
    .map((f) => `${f.path}:${f.status}`)
    .sort()
    .join('|');
}
const TERMINAL_SHELLS: TerminalShell[] = [
  'auto',
  'wt',
  'powershell',
  'pwsh',
  'git-bash',
  'cmd',
  'terminal',
  'iterm',
  'zsh',
  'bash',
  'sh',
  'explorer',
  'finder',
  'folder',
];

function parseUiScale(raw: unknown): UiScale {
  const num = Number(raw);
  const match = UI_SCALE_OPTIONS.find((opt) => Math.abs(opt - num) < 0.001);
  return match ?? 1;
}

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
  const [mode, setMode] = useState<AppMode>('desktop');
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

  const [shortcutPrefs, setShortcutPrefs] = useState<ShortcutPrefs>(() => {
    try {
      const raw = localStorage.getItem('gittd_shortcut_prefs');
      if (raw) return { ...DEFAULT_SHORTCUT_PREFS, ...(JSON.parse(raw) as Partial<ShortcutPrefs>) };
    } catch {
      // ignore invalid stored prefs
    }
    return DEFAULT_SHORTCUT_PREFS;
  });

  const [defaultCloneDir, setDefaultCloneDir] = useState<string>(
    () => localStorage.getItem('gittd_default_clone_dir') ?? '',
  );
  const [autoCheckUpdates, setAutoCheckUpdates] = useState<boolean>(() => {
    const raw = localStorage.getItem('gittd_auto_check_updates');
    return raw === null ? true : raw === 'true';
  });

  const [graphPrefs, setGraphPrefs] = useState<GraphPrefs>(() => {
    try {
      const raw = localStorage.getItem('gittd_graph_prefs');
      if (raw) return { ...DEFAULT_GRAPH_PREFS, ...(JSON.parse(raw) as Partial<GraphPrefs>) };
    } catch {
      // ignore invalid stored prefs
    }
    return DEFAULT_GRAPH_PREFS;
  });

  const [pushRejected, setPushRejected] = useState<PushRejectedInfo | null>(null);
  const [uiScale, setUiScale] = useState<UiScale>(() =>
    parseUiScale(localStorage.getItem('gittd_ui_scale')),
  );
  const [terminalShell, setTerminalShell] = useState<TerminalShell>(() => {
    const raw = localStorage.getItem('gittd_terminal_shell') as TerminalShell | null;
    return raw && TERMINAL_SHELLS.includes(raw) ? raw : 'auto';
  });
  const [showZoomPopover, setShowZoomPopover] = useState(false);
  const zoomPopoverRef = useRef<HTMLDivElement | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalTabs, setTerminalTabs] = useState<IntegratedTerminalTab[]>([]);
  const [activeTerminalTabByRepo, setActiveTerminalTabByRepo] = useState<Record<string, string>>({});
  const terminalOpenRef = useRef(terminalOpen);
  terminalOpenRef.current = terminalOpen;
  const terminalTabsRef = useRef(terminalTabs);
  terminalTabsRef.current = terminalTabs;

  // Resizable Pane Widths & Visibility
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem('gittd_sidebar_width'));
    return Number.isFinite(raw) && raw >= 200 && raw <= 440 ? raw : 260;
  });
  const [inspectorWidth, setInspectorWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem('gittd_inspector_width'));
    return Number.isFinite(raw) && raw >= 300 && raw <= 640 ? raw : 380;
  });
  const [showSidebar, setShowSidebar] = useState<boolean>(
    () => localStorage.getItem('gittd_show_sidebar') !== 'false',
  );
  const [showInspector, setShowInspector] = useState<boolean>(
    () => localStorage.getItem('gittd_show_inspector') !== 'false',
  );
  const draggingRef = useRef<'left' | 'right' | null>(null);
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;
  const inspectorWidthRef = useRef(inspectorWidth);
  inspectorWidthRef.current = inspectorWidth;
  const prefsHydratedRef = useRef(false);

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
  const accountsRef = useRef<ProviderAccount[]>(accounts);
  accountsRef.current = accounts;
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
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [showSecurity, setShowSecurity] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [showReflog, setShowReflog] = useState(false);
  const [showChangelog, setShowChangelog] = useState(false);
  const [showUpdates, setShowUpdates] = useState(false);
  const [geminiProvider, setGeminiProvider] = useState<GeminiProviderConfig | null>(null);
  const [repoChangelogConfig, setRepoChangelogConfig] = useState<RepoChangelogConfig | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResponse | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<TauriUpdateProgress | null>(null);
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
  const [diffRefreshNonce, setDiffRefreshNonce] = useState(0);
  const busyActionRef = useRef(busyAction);
  busyActionRef.current = busyAction;
  const switchingRepoRef = useRef(switchingRepo);
  switchingRepoRef.current = switchingRepo;
  const statusPollInFlightRef = useRef(false);
  const lastFullRefreshAtRef = useRef<number>(0);
  const lastFocusPollAtRef = useRef<number>(0);
  const userPinnedCommitRef = useRef(false);
  const autoStartingTermRepoRef = useRef<string | null>(null);
  const repoCacheRef = useRef<Map<string, RepoViewSnapshot>>(new Map());
  const branchGraphCacheRef = useRef<Map<string, GraphResponse>>(new Map());
  const commitDetailCacheRef = useRef<Map<string, CommitDetailResponse>>(new Map());
  const prefetchInFlightRef = useRef<Set<string>>(new Set());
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
    secretFindings,
  });
  latestStateRef.current = {
    search,
    branchFilter,
    graphLimit,
    inspectorMode,
    selectedSha,
    commitDetail,
    secretFindings,
  };
  const reposRef = useRef<RepoSummary[]>(repos);
  reposRef.current = repos;
  const shortcutPrefsRef = useRef<ShortcutPrefs>(shortcutPrefs);
  shortcutPrefsRef.current = shortcutPrefs;
  const terminalShellRef = useRef<TerminalShell>(terminalShell);
  terminalShellRef.current = terminalShell;
  const diffTargetRef = useRef(diffTarget);
  diffTargetRef.current = diffTarget;
  const hasTopModalRef = useRef(false);
  hasTopModalRef.current = Boolean(
    showCommandPalette ||
      showShortcuts ||
      settingsTab ||
      repoModalState.open ||
      integrationsTab ||
      showSecurity ||
      showUpdates ||
      showReflog ||
      showChangelog ||
      compareTarget ||
      fileHistoryPath ||
      conflictPath ||
      promptModal,
  );
  const toastIdRef = useRef(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastTimersRef = useRef<
    Map<number, { timerId: number | null; remainingMs: number; startedAt: number }>
  >(new Map());

  const dismissToast = useCallback((id: number) => {
    const entry = toastTimersRef.current.get(id);
    if (entry?.timerId !== null && entry?.timerId !== undefined) {
      window.clearTimeout(entry.timerId);
    }
    toastTimersRef.current.delete(id);
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, exiting: true } : t)));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 220);
  }, []);

  const scheduleToastExpiry = useCallback(
    (id: number, ms: number) => {
      const existing = toastTimersRef.current.get(id);
      if (existing?.timerId !== null && existing?.timerId !== undefined) {
        window.clearTimeout(existing.timerId);
      }
      const timerId = window.setTimeout(() => dismissToast(id), ms);
      toastTimersRef.current.set(id, {
        timerId,
        remainingMs: ms,
        startedAt: Date.now(),
      });
    },
    [dismissToast],
  );

  const pauseToast = useCallback((id: number) => {
    const entry = toastTimersRef.current.get(id);
    if (!entry || entry.timerId === null) return;
    window.clearTimeout(entry.timerId);
    const elapsed = Date.now() - entry.startedAt;
    entry.remainingMs = Math.max(250, entry.remainingMs - elapsed);
    entry.timerId = null;
  }, []);

  const resumeToast = useCallback(
    (id: number) => {
      const entry = toastTimersRef.current.get(id);
      if (!entry || entry.timerId !== null) return;
      scheduleToastExpiry(id, entry.remainingMs);
    },
    [scheduleToastExpiry],
  );

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const entry of timers.values()) {
        if (entry.timerId !== null) {
          window.clearTimeout(entry.timerId);
        }
      }
      timers.clear();
    };
  }, []);

  const notify = useCallback(
    (kind: 'success' | 'error' | 'info', message: string) => {
      const id = ++toastIdRef.current;
      const durationMs = kind === 'error' ? 6500 : 5200;
      setToasts((prev) => [...prev, { id, kind, message, durationMs }].slice(-4));
      scheduleToastExpiry(id, durationMs);
    },
    [scheduleToastExpiry],
  );

  // Apply Theme, PullMode & Settings persistence (localStorage + disk /api/v1/ui/prefs)
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('gittd_theme', theme);
    if (prefsHydratedRef.current) api.saveUiPrefs({ theme }).catch(() => {});
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('gittd_pull_mode', pullMode);
    if (prefsHydratedRef.current) api.saveUiPrefs({ pullMode }).catch(() => {});
  }, [pullMode]);

  useEffect(() => {
    localStorage.setItem('gittd_shortcut_prefs', JSON.stringify(shortcutPrefs));
    if (prefsHydratedRef.current) api.saveUiPrefs({ shortcutPrefs }).catch(() => {});
  }, [shortcutPrefs]);

  useEffect(() => {
    localStorage.setItem('gittd_default_clone_dir', defaultCloneDir);
    if (prefsHydratedRef.current) api.saveUiPrefs({ defaultCloneDir }).catch(() => {});
  }, [defaultCloneDir]);

  useEffect(() => {
    localStorage.setItem('gittd_auto_check_updates', String(autoCheckUpdates));
    if (prefsHydratedRef.current) api.saveUiPrefs({ autoCheckUpdates }).catch(() => {});
  }, [autoCheckUpdates]);

  useEffect(() => {
    localStorage.setItem('gittd_show_sidebar', String(showSidebar));
    if (prefsHydratedRef.current) api.saveUiPrefs({ showSidebar }).catch(() => {});
  }, [showSidebar]);

  useEffect(() => {
    localStorage.setItem('gittd_show_inspector', String(showInspector));
    if (prefsHydratedRef.current) api.saveUiPrefs({ showInspector }).catch(() => {});
  }, [showInspector]);

  useEffect(() => {
    document.documentElement.style.setProperty('--ui-scale', String(uiScale));
    localStorage.setItem('gittd_ui_scale', String(uiScale));
    if (prefsHydratedRef.current) api.saveUiPrefs({ uiScale }).catch(() => {});
  }, [uiScale]);

  useEffect(() => {
    localStorage.setItem('gittd_terminal_shell', terminalShell);
    if (prefsHydratedRef.current) api.saveUiPrefs({ terminalShell }).catch(() => {});
  }, [terminalShell]);

  useEffect(() => {
    if (!showZoomPopover) return;
    const onDocDown = (e: MouseEvent) => {
      if (zoomPopoverRef.current && !zoomPopoverRef.current.contains(e.target as Node)) {
        setShowZoomPopover(false);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, [showZoomPopover]);

  const stepUiScale = useCallback((delta: number) => {
    setUiScale((curr) => {
      const idx = UI_SCALE_OPTIONS.findIndex((opt) => Math.abs(opt - curr) < 0.001);
      const curIdx = idx === -1 ? UI_SCALE_OPTIONS.indexOf(1) : idx;
      const nextIdx = Math.max(0, Math.min(UI_SCALE_OPTIONS.length - 1, curIdx + delta));
      return UI_SCALE_OPTIONS[nextIdx];
    });
  }, []);

  const handleOpenTerminal = useCallback(
    async (shellOverride?: TerminalShell) => {
      const repo = activeRepoRef.current;
      if (!repo) return;
      try {
        await api.openTerminal(repo, shellOverride ?? terminalShellRef.current);
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Failed to open terminal');
      }
    },
    [notify],
  );

  const handleCreateTerminalTab = useCallback(
    async (shellOverride?: TerminalShell) => {
      const repo = activeRepoRef.current;
      if (!repo) return;
      const markedAutoStart =
        !terminalTabsRef.current.some((t) => t.repoPath === repo) &&
        autoStartingTermRepoRef.current === null;
      if (markedAutoStart) {
        autoStartingTermRepoRef.current = repo;
      }
      setTerminalOpen(true);
      try {
        const sess = await api.createTerminalSession(
          repo,
          shellOverride ?? terminalShellRef.current,
        );
        const tab: IntegratedTerminalTab = {
          sessionId: sess.session_id,
          repoPath: repo,
          title: sess.title,
          shell: sess.shell,
          ticket: sess.ticket,
        };
        setTerminalTabs((prev) => [...prev, tab]);
        setActiveTerminalTabByRepo((prev) => ({ ...prev, [repo]: sess.session_id }));
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Failed to start integrated terminal');
      } finally {
        if (markedAutoStart && autoStartingTermRepoRef.current === repo) {
          autoStartingTermRepoRef.current = null;
        }
      }
    },
    [notify],
  );

  const handleRestartTerminalTab = useCallback(
    async (oldSessionId: string, shell?: TerminalShell) => {
      const existing = terminalTabsRef.current.find((t) => t.sessionId === oldSessionId);
      if (!existing) return;
      try {
        const sess = await api.createTerminalSession(
          existing.repoPath,
          shell ?? (existing.shell as TerminalShell) ?? terminalShellRef.current,
        );
        const nextTab: IntegratedTerminalTab = {
          sessionId: sess.session_id,
          repoPath: existing.repoPath,
          title: sess.title,
          shell: sess.shell,
          ticket: sess.ticket,
        };
        setTerminalTabs((prev) => {
          const idx = prev.findIndex((t) => t.sessionId === oldSessionId);
          if (idx === -1) return [...prev, nextTab];
          const copy = [...prev];
          copy[idx] = nextTab;
          return copy;
        });
        setActiveTerminalTabByRepo((prev) => ({
          ...prev,
          [existing.repoPath]: sess.session_id,
        }));
        void api.closeTerminalSession(oldSessionId).catch(() => {});
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Failed to restart terminal session');
      }
    },
    [notify],
  );

  const handleToggleIntegratedTerminal = useCallback(() => {
    const repo = activeRepoRef.current;
    if (!repo) return;
    if (terminalOpenRef.current) {
      setTerminalOpen(false);
      return;
    }
    setTerminalOpen(true);
  }, []);

  useEffect(() => {
    if (!terminalOpen || !activeRepo) return;
    if (terminalTabs.some((t) => t.repoPath === activeRepo)) return;
    if (autoStartingTermRepoRef.current === activeRepo) return;
    autoStartingTermRepoRef.current = activeRepo;
    void handleCreateTerminalTab().finally(() => {
      if (autoStartingTermRepoRef.current === activeRepo) {
        autoStartingTermRepoRef.current = null;
      }
    });
  }, [activeRepo, handleCreateTerminalTab, terminalOpen, terminalTabs]);

  const handleCloseTerminalTab = useCallback(async (sessionId: string) => {
    const closing = terminalTabsRef.current.find((t) => t.sessionId === sessionId);
    const remaining = terminalTabsRef.current.filter((t) => t.sessionId !== sessionId);
    setTerminalTabs(remaining);
    if (closing) {
      const nextForRepo = remaining.find((t) => t.repoPath === closing.repoPath);
      setActiveTerminalTabByRepo((prev) => {
        const copy = { ...prev };
        if (nextForRepo) copy[closing.repoPath] = nextForRepo.sessionId;
        else delete copy[closing.repoPath];
        return copy;
      });
      if (!nextForRepo && closing.repoPath === activeRepoRef.current) {
        setTerminalOpen(false);
      }
    }
    await api.closeTerminalSession(sessionId).catch(() => {});
  }, []);

  const handleCloseAllTerminalsForRepo = useCallback(async (targetRepo?: string) => {
    const repo = targetRepo ?? activeRepoRef.current;
    if (!repo) return;
    const toClose = terminalTabsRef.current.filter((t) => t.repoPath === repo);
    setTerminalTabs((prev) => prev.filter((t) => t.repoPath !== repo));
    setActiveTerminalTabByRepo((prev) => {
      const copy = { ...prev };
      delete copy[repo];
      return copy;
    });
    if (repo === activeRepoRef.current) {
      setTerminalOpen(false);
    }
    await Promise.all(toClose.map((t) => api.closeTerminalSession(t.sessionId).catch(() => {})));
  }, []);

  const handleReorderTerminalTabs = useCallback(
    (repoPath: string, orderedSessionIds: string[]) => {
      setTerminalTabs((prev) => {
        const repoMap = new Map(
          prev.filter((t) => t.repoPath === repoPath).map((t) => [t.sessionId, t]),
        );
        const reorderedRepoTabs: IntegratedTerminalTab[] = [];
        for (const id of orderedSessionIds) {
          const hit = repoMap.get(id);
          if (hit) {
            reorderedRepoTabs.push(hit);
            repoMap.delete(id);
          }
        }
        for (const leftover of repoMap.values()) {
          reorderedRepoTabs.push(leftover);
        }
        let cursor = 0;
        return prev.map((tab) =>
          tab.repoPath === repoPath ? reorderedRepoTabs[cursor++] : tab,
        );
      });
    },
    [],
  );

  // Drag resize handlers
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      if (draggingRef.current === 'left') {
        const next = Math.max(200, Math.min(440, e.clientX));
        sidebarWidthRef.current = next;
        setSidebarWidth(next);
      } else {
        const next = Math.max(300, Math.min(640, window.innerWidth - e.clientX));
        inspectorWidthRef.current = next;
        setInspectorWidth(next);
      }
    };
    const onUp = () => {
      if (draggingRef.current === 'left') {
        localStorage.setItem('gittd_sidebar_width', String(sidebarWidthRef.current));
        if (prefsHydratedRef.current) {
          api.saveUiPrefs({ sidebarWidth: sidebarWidthRef.current }).catch(() => {});
        }
      } else if (draggingRef.current === 'right') {
        localStorage.setItem('gittd_inspector_width', String(inspectorWidthRef.current));
        if (prefsHydratedRef.current) {
          api.saveUiPrefs({ inspectorWidth: inspectorWidthRef.current }).catch(() => {});
        }
      }
      draggingRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // Global keyboard shortcuts (Ctrl+,, Ctrl+1..9, Ctrl+K, Ctrl+B, Ctrl+J, Ctrl+Z, Ctrl+Shift+Z, ?, Escape)
  const selectRepoActionRef = useRef<(path: string) => void>(() => {});
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      const prefs = shortcutPrefsRef.current;
      if (prefs.enableRepoNumberShortcuts) {
        const digitMatch = e.code?.match(/^Digit([1-9])$/) ?? (e.key >= '1' && e.key <= '9' ? [e.key, e.key] : null);
        if (digitMatch) {
          const idx = Number(digitMatch[1]) - 1;
          const mod = prefs.repoSwitchModifier;
          const matchesModifier =
            mod === 'ctrl'
              ? (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
              : mod === 'alt'
                ? e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
                : (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey;

          if (matchesModifier) {
            const targetRepo = reposRef.current[idx];
            e.preventDefault();
            if (targetRepo) {
              selectRepoActionRef.current(targetRepo.path);
            }
            return;
          }
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key === ',' && !e.altKey) {
        e.preventDefault();
        setSettingsTab((curr) => (curr ? null : 'general'));
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        (e.code === 'Backquote' || e.key === '`' || e.key === '~') &&
        activeRepo
      ) {
        e.preventDefault();
        if (e.repeat) return;
        if (e.shiftKey) {
          void handleCreateTerminalTab();
        } else {
          void handleToggleIntegratedTerminal();
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+') && !e.altKey) {
        e.preventDefault();
        stepUiScale(1);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '-' && !e.altKey) {
        e.preventDefault();
        stepUiScale(-1);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '0' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setUiScale(1);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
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
        setShowZoomPopover(false);
        if (hasTopModalRef.current) {
          setShowCommandPalette(false);
          setShowShortcuts(false);
          setSettingsTab(null);
        } else if (diffTargetRef.current) {
          setDiffTarget(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeRepo, handleCreateTerminalTab, handleToggleIntegratedTerminal, notify, stepUiScale]);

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

  const evictRepoDerivedCaches = useCallback(
    (repoPath: string, opts: { includeCommits?: boolean } = {}) => {
      const branchPrefix = `${repoPath}::`;
      for (const k of branchGraphCacheRef.current.keys()) {
        if (k.startsWith(branchPrefix)) branchGraphCacheRef.current.delete(k);
      }
      if (opts.includeCommits) {
        const commitPrefix = `${repoPath}:`;
        for (const k of commitDetailCacheRef.current.keys()) {
          if (k.startsWith(commitPrefix)) commitDetailCacheRef.current.delete(k);
        }
      }
    },
    [],
  );

  const refreshGlobal = useCallback(async () => {
    const [sec, accs, keys, gem] = await Promise.all([
      api.getSecurityStatus().catch(() => null),
      api.listAccounts().catch(() => []),
      api.listSshKeys().catch(() => []),
      api.getChangelogProvider().catch(() => null),
    ]);
    if (sec) setSecurityStatus(sec);
    setAccounts(accs);
    setSshKeys(keys);
    if (gem) setGeminiProvider(gem);

    if (accs[0]) {
      api
        .listPullRequests(accs[0].id, 'DuyDev1205/GitTD')
        .then(setPullRequests)
        .catch(() => {});
    } else {
      setPullRequests([]);
    }
  }, []);

  const prefetchCommitDetail = useCallback(async (sha: string) => {
    const repo = activeRepoRef.current;
    if (!repo || !sha) return;
    const key = `${repo}:${sha}`;
    if (commitDetailCacheRef.current.has(key) || prefetchInFlightRef.current.has(key)) {
      return;
    }
    const seqAtStart = switchSeqRef.current;
    prefetchInFlightRef.current.add(key);
    try {
      const detail = await api.getCommitDetail(repo, sha);
      if (seqAtStart === switchSeqRef.current && repo === activeRepoRef.current) {
        commitDetailCacheRef.current.set(key, detail);
        if (latestStateRef.current.selectedSha === sha) {
          setCommitDetail(detail);
        }
      }
    } catch {
      // silent background prefetch
    } finally {
      prefetchInFlightRef.current.delete(key);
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
        includeStatus?: boolean;
        seq?: number;
      } = {},
    ) => {
      const reqSeq = opts.seq ?? switchSeqRef.current;
      const cur = latestStateRef.current;
      const sVal = opts.searchVal !== undefined ? opts.searchVal : cur.search;
      const bVal = opts.branchVal !== undefined ? opts.branchVal : cur.branchFilter;
      const lVal = opts.limitVal !== undefined ? opts.limitVal : cur.graphLimit;
      const wantStatus = (opts.includeStatus ?? true) || !statusRef.current;

      lastQueriedFilterRef.current = { repo: repoPath, search: sVal, branch: bVal ?? null };

      const snap = await api.getRepoSnapshot(repoPath, {
        limit: lVal,
        skip: 0,
        search: sVal || undefined,
        branch: bVal || undefined,
        includeStatus: wantStatus,
      });
      if (reqSeq !== switchSeqRef.current || repoPath !== activeRepoRef.current) return;
      lastFullRefreshAtRef.current = Date.now();

      const g = snap.graph;
      const rf = snap.refs;
      const prevSt = statusRef.current;
      const headBranchRef = rf.local_branches.find((b) => b.is_head);
      const st: StatusResponse = snap.status
        ? snap.status
        : {
            ...(prevSt ?? {
              branch: null,
              upstream: null,
              ahead: 0,
              behind: 0,
              staged: [],
              unstaged: [],
              untracked: [],
              conflicted: [],
              repo_state: 'clean',
              head_oid: null,
            }),
            branch: g.head_branch ?? headBranchRef?.name ?? prevSt?.branch ?? null,
            upstream: headBranchRef ? (headBranchRef.upstream ?? null) : (prevSt?.upstream ?? null),
            ahead: headBranchRef?.ahead ?? prevSt?.ahead ?? 0,
            behind: headBranchRef?.behind ?? prevSt?.behind ?? 0,
            repo_state: g.repo_state ?? prevSt?.repo_state ?? 'clean',
            head_oid: prevSt?.head_oid ?? null,
          };

      const secrets = wantStatus
        ? st.staged.length > 0
          ? await api.scanStaged(repoPath).catch(() => [])
          : []
        : latestStateRef.current.secretFindings;
      if (reqSeq !== switchSeqRef.current || repoPath !== activeRepoRef.current) return;

      if (!sVal) {
        branchGraphCacheRef.current.set(`${repoPath}::${bVal ?? '__ALL__'}`, g);
      }

      setGraph(g);
      setStatus(st);
      setRefs(rf);
      setSecretFindings(secrets);

      const post = latestStateRef.current;
      const prevWip = getWipCount(prevSt);
      const hasWip = getWipCount(st) > 0;
      const currentShaStillValid =
        !opts.resetSelection && !!post.selectedSha && g.nodes.some((n) => n.sha === post.selectedSha);

      let nextInspectorMode: 'wip' | 'commit' = post.inspectorMode;
      let nextSelectedSha: string | null = post.selectedSha;
      let nextCommitDetail: CommitDetailResponse | null = post.commitDetail;

      const getCachedCommitDetail = (sha: string) =>
        commitDetailCacheRef.current.get(`${repoPath}:${sha}`) ?? null;

      if (opts.resetSelection || (!currentShaStillValid && post.inspectorMode === 'commit')) {
        if (hasWip) {
          nextInspectorMode = 'wip';
          nextSelectedSha = null;
          nextCommitDetail = null;
        } else if (g.nodes[0]) {
          nextInspectorMode = 'commit';
          nextSelectedSha = g.nodes[0].sha;
          nextCommitDetail = getCachedCommitDetail(g.nodes[0].sha);
        } else {
          nextInspectorMode = 'wip';
          nextSelectedSha = null;
          nextCommitDetail = null;
        }
      } else if (!hasWip && g.nodes[0] && post.inspectorMode === 'wip' && !post.selectedSha) {
        nextInspectorMode = 'commit';
        nextSelectedSha = g.nodes[0].sha;
        nextCommitDetail = getCachedCommitDetail(g.nodes[0].sha);
      } else if (currentShaStillValid && post.selectedSha) {
        nextCommitDetail =
          getCachedCommitDetail(post.selectedSha) ??
          (post.commitDetail?.commit.sha === post.selectedSha ? post.commitDetail : null);
      }

      if (hasWip && nextInspectorMode === 'commit' && (prevWip === 0 || !userPinnedCommitRef.current)) {
        nextInspectorMode = 'wip';
        nextSelectedSha = null;
        nextCommitDetail = null;
      }
      if (!hasWip) {
        userPinnedCommitRef.current = false;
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

      if (nextSelectedSha && !nextCommitDetail) {
        void prefetchCommitDetail(nextSelectedSha);
      }

      // Warm top 5 commits in background so initial clicks hit cache in 0ms
      for (const node of g.nodes.slice(0, 5)) {
        if (!commitDetailCacheRef.current.has(`${repoPath}:${node.sha}`)) {
          void prefetchCommitDetail(node.sha);
        }
      }
    },
    [prefetchCommitDetail],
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

  const pollActiveRepoStatus = useCallback(
    async (opts: { forceFullIfStale?: boolean; refreshOpenDiff?: boolean } = {}) => {
      const repo = activeRepoRef.current;
      if (
        !repo ||
        document.visibilityState !== 'visible' ||
        busyActionRef.current ||
        switchingRepoRef.current ||
        statusPollInFlightRef.current
      ) {
        return;
      }
      statusPollInFlightRef.current = true;
      const seqAtStart = switchSeqRef.current;
      try {
        const st = await api.getStatus(repo);
        if (repo !== activeRepoRef.current || seqAtStart !== switchSeqRef.current) {
          return;
        }
        const prev = statusRef.current;
        const headChanged =
          !prev ||
          st.head_oid !== prev.head_oid ||
          st.branch !== prev.branch ||
          st.upstream !== prev.upstream ||
          st.ahead !== prev.ahead ||
          st.behind !== prev.behind ||
          st.repo_state !== prev.repo_state;
        const filesChanged = !prev || statusFilesSignature(st) !== statusFilesSignature(prev);

        if (
          headChanged ||
          (opts.forceFullIfStale && Date.now() - lastFullRefreshAtRef.current > 15_000)
        ) {
          if (headChanged || filesChanged) {
            evictRepoDerivedCaches(repo);
          }
          await refreshRepoData(repo, { seq: seqAtStart });
          if (
            (filesChanged || opts.refreshOpenDiff) &&
            diffTargetRef.current &&
            !diffTargetRef.current.commit
          ) {
            setDiffRefreshNonce((n) => n + 1);
          }
        } else if (filesChanged) {
          setStatus(st);
          const stagedChanged = !prev || stagedSignature(st) !== stagedSignature(prev);
          const secrets = stagedChanged
            ? st.staged.length > 0
              ? await api.scanStaged(repo).catch(() => [])
              : []
            : latestStateRef.current.secretFindings;
          if (repo !== activeRepoRef.current || seqAtStart !== switchSeqRef.current) {
            return;
          }
          if (stagedChanged) {
            setSecretFindings(secrets);
          }

          const prevWip = getWipCount(prev);
          const nextWip = getWipCount(st);
          let nextMode = latestStateRef.current.inspectorMode;
          let nextSha = latestStateRef.current.selectedSha;
          let nextDetail = latestStateRef.current.commitDetail;

          if (
            nextWip > 0 &&
            latestStateRef.current.inspectorMode !== 'wip' &&
            (prevWip === 0 || !userPinnedCommitRef.current)
          ) {
            setInspectorMode('wip');
            setSelectedSha(null);
            setCommitDetail(null);
            nextMode = 'wip';
            nextSha = null;
            nextDetail = null;
          } else if (nextWip === 0) {
            userPinnedCommitRef.current = false;
            if (
              latestStateRef.current.inspectorMode === 'wip' &&
              !latestStateRef.current.selectedSha &&
              graphRef.current?.nodes[0]
            ) {
              const topSha = graphRef.current.nodes[0].sha;
              const topDetail = commitDetailCacheRef.current.get(`${repo}:${topSha}`) ?? null;
              setInspectorMode('commit');
              setSelectedSha(topSha);
              setCommitDetail(topDetail);
              nextMode = 'commit';
              nextSha = topSha;
              nextDetail = topDetail;
            }
          }

          const cached = repoCacheRef.current.get(repo);
          if (cached) {
            repoCacheRef.current.set(repo, {
              ...cached,
              status: st,
              secretFindings: stagedChanged ? secrets : cached.secretFindings,
              inspectorMode: nextMode,
              selectedSha: nextSha,
              commitDetail: nextDetail,
            });
          }
          if (diffTargetRef.current && !diffTargetRef.current.commit) {
            setDiffRefreshNonce((n) => n + 1);
          }
        } else if (
          opts.refreshOpenDiff &&
          diffTargetRef.current &&
          !diffTargetRef.current.commit
        ) {
          setDiffRefreshNonce((n) => n + 1);
        }
      } catch {
        // ignore transient poll errors
      } finally {
        statusPollInFlightRef.current = false;
      }
    },
    [evictRepoDerivedCaches, refreshRepoData],
  );

  useEffect(() => {
    const triggerFocusPoll = () => {
      const now = Date.now();
      if (now - lastFocusPollAtRef.current < 500) return;
      lastFocusPollAtRef.current = now;
      void pollActiveRepoStatus({ forceFullIfStale: true, refreshOpenDiff: true });
    };
    const onFocus = () => {
      triggerFocusPoll();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerFocusPoll();
      }
    };
    const intervalId = window.setInterval(() => {
      void pollActiveRepoStatus({});
    }, 2500);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [pollActiveRepoStatus]);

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
      const backendPromise = api.checkForUpdates().catch(() => null);
      const nativePromise = hasTauriUpdater()
        ? checkNativeTauriUpdate().catch(() => null)
        : Promise.resolve(null);

      const [backendInfo, nativeHandle] = await Promise.all([backendPromise, nativePromise]);

      if (backendInfo) {
        if (nativeHandle && !backendInfo.update_available) {
          setUpdateInfo({
            ...backendInfo,
            latest_version: nativeHandle.version,
            update_available: true,
            release_notes: nativeHandle.body || backendInfo.release_notes,
            can_self_update: true,
          });
        } else if (nativeHandle) {
          setUpdateInfo({ ...backendInfo, can_self_update: true });
        } else {
          setUpdateInfo(backendInfo);
        }
      } else if (nativeHandle) {
        setUpdateInfo({
          current_version:
            nativeHandle.currentVersion ??
            (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.5.24'),
          latest_version: nativeHandle.version,
          update_available: true,
          release_name: `v${nativeHandle.version}`,
          release_notes: nativeHandle.body,
          release_url: 'https://github.com/DuyDev1205/GitTD/releases/latest',
          published_at: nativeHandle.date,
          can_self_update: true,
        });
      } else if (!quiet) {
        notify('error', 'Update check failed');
      }
    } catch (e) {
      if (!quiet) {
        notify('error', e instanceof Error ? e.message : 'Update check failed');
      }
    } finally {
      setCheckingUpdates(false);
    }
  }, [notify]);

  const bootstrapDesktop = useCallback(async () => {
    setBooting(true);
    prefsHydratedRef.current = false;
    try {
      const boot = await api.bootstrap();
      setMode(boot.mode);
      setHealth(boot.health);
      if (boot.mode !== 'desktop-required') {
        let shouldAutoCheck = autoCheckUpdates;
        const serverPrefs = await api.getUiPrefs().catch(() => null);
        if (serverPrefs && typeof serverPrefs === 'object') {
          if (serverPrefs.diffLayout === 'split' || serverPrefs.diffLayout === 'unified') {
            localStorage.setItem('gittd_diff_layout', serverPrefs.diffLayout);
          }
          if (typeof serverPrefs.diffWrap === 'boolean') {
            localStorage.setItem('gittd_diff_wrap', String(serverPrefs.diffWrap));
          }
          if (serverPrefs.inspectorFileView === 'tree' || serverPrefs.inspectorFileView === 'path') {
            localStorage.setItem('gittd_inspector_file_view', serverPrefs.inspectorFileView);
          }
          if (typeof serverPrefs.theme === 'string' && THEMES.includes(serverPrefs.theme as ThemeName)) {
            localStorage.setItem('gittd_theme', serverPrefs.theme);
            setTheme(serverPrefs.theme as ThemeName);
          }
          if (
            typeof serverPrefs.pullMode === 'string' &&
            PULL_MODES.includes(serverPrefs.pullMode as PullMode)
          ) {
            localStorage.setItem('gittd_pull_mode', serverPrefs.pullMode);
            setPullMode(serverPrefs.pullMode as PullMode);
          }
          if (serverPrefs.shortcutPrefs && typeof serverPrefs.shortcutPrefs === 'object') {
            const merged = {
              ...DEFAULT_SHORTCUT_PREFS,
              ...(serverPrefs.shortcutPrefs as Partial<ShortcutPrefs>),
            };
            localStorage.setItem('gittd_shortcut_prefs', JSON.stringify(merged));
            setShortcutPrefs(merged);
          }
          if (typeof serverPrefs.defaultCloneDir === 'string') {
            localStorage.setItem('gittd_default_clone_dir', serverPrefs.defaultCloneDir);
            setDefaultCloneDir(serverPrefs.defaultCloneDir);
          }
          if (typeof serverPrefs.autoCheckUpdates === 'boolean') {
            localStorage.setItem('gittd_auto_check_updates', String(serverPrefs.autoCheckUpdates));
            setAutoCheckUpdates(serverPrefs.autoCheckUpdates);
            shouldAutoCheck = serverPrefs.autoCheckUpdates;
          }
          if (typeof serverPrefs.showSidebar === 'boolean') {
            localStorage.setItem('gittd_show_sidebar', String(serverPrefs.showSidebar));
            setShowSidebar(serverPrefs.showSidebar);
          }
          if (typeof serverPrefs.showInspector === 'boolean') {
            localStorage.setItem('gittd_show_inspector', String(serverPrefs.showInspector));
            setShowInspector(serverPrefs.showInspector);
          }
          if (
            typeof serverPrefs.sidebarWidth === 'number' &&
            serverPrefs.sidebarWidth >= 200 &&
            serverPrefs.sidebarWidth <= 440
          ) {
            localStorage.setItem('gittd_sidebar_width', String(serverPrefs.sidebarWidth));
            setSidebarWidth(serverPrefs.sidebarWidth);
          }
          if (
            typeof serverPrefs.inspectorWidth === 'number' &&
            serverPrefs.inspectorWidth >= 300 &&
            serverPrefs.inspectorWidth <= 640
          ) {
            localStorage.setItem('gittd_inspector_width', String(serverPrefs.inspectorWidth));
            setInspectorWidth(serverPrefs.inspectorWidth);
          }
          if (typeof serverPrefs.uiScale === 'number') {
            const parsedScale = parseUiScale(serverPrefs.uiScale);
            localStorage.setItem('gittd_ui_scale', String(parsedScale));
            setUiScale(parsedScale);
          }
          if (
            typeof serverPrefs.terminalShell === 'string' &&
            TERMINAL_SHELLS.includes(serverPrefs.terminalShell as TerminalShell)
          ) {
            localStorage.setItem('gittd_terminal_shell', serverPrefs.terminalShell);
            setTerminalShell(serverPrefs.terminalShell as TerminalShell);
          }
          if (serverPrefs.graphPrefs && typeof serverPrefs.graphPrefs === 'object') {
            const mergedGraph = {
              ...DEFAULT_GRAPH_PREFS,
              ...(serverPrefs.graphPrefs as Partial<GraphPrefs>),
            };
            localStorage.setItem('gittd_graph_prefs', JSON.stringify(mergedGraph));
            setGraphPrefs(mergedGraph);
          }
        }

        await refreshGlobal();
        await loadAllReposAndActive();
        if (shouldAutoCheck) {
          checkUpdates(true);
        }
      }
    } finally {
      setBooting(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!booting && mode !== 'desktop-required') {
      prefsHydratedRef.current = true;
    }
  }, [booting, mode]);

  // Initial Bootstrap
  useEffect(() => {
    bootstrapDesktop();
  }, [bootstrapDesktop]);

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
      const t0 = performance.now();
      setBusyAction('pull');
      try {
        const res = await api.remotePull(repo, { mode: chosenMode });
        setPushRejected(null);
        evictRepoDerivedCaches(repo);
        await refreshRepoData(repo, { includeStatus: res.updated || !statusRef.current });
        const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
        notify('success', `${res.summary || 'Pulled remote updates'} (${elapsedSec}s)`);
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
      const t0 = performance.now();
      setBusyAction('push');
      try {
        await api.remotePush(repo, opts);
        setPushRejected(null);
        evictRepoDerivedCaches(repo);
        await refreshRepoData(repo, { includeStatus: false });
        const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
        notify(
          'success',
          `${opts.force_with_lease ? 'Force-pushed branch (--force-with-lease)' : 'Pushed branch to remote'} (${elapsedSec}s)`,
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
          await refreshRepoData(repo, { includeStatus: false }).catch(() => {});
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
      const t0 = performance.now();
      setBusyAction('pull-and-push');
      try {
        const res = await api.remotePullAndPush(repo, { mode: chosenMode });
        setPushRejected(null);
        evictRepoDerivedCaches(repo);
        await refreshRepoData(repo, { includeStatus: res.updated || !statusRef.current });
        const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
        notify('success', `${res.summary || 'Pulled and pushed to remote'} (${elapsedSec}s)`);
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
      userPinnedCommitRef.current = getWipCount(statusRef.current) > 0;
      const cSeq = ++commitReqSeqRef.current;
      setDiffTarget(null);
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

  const cycleTheme = useCallback(() => {
    setTheme((curr) => {
      const idx = THEMES.indexOf(curr);
      return THEMES[(idx + 1) % THEMES.length];
    });
  }, []);

  const handleCloseRepo = useCallback(
    async (path: string) => {
      repoCacheRef.current.delete(path);
      evictRepoDerivedCaches(path, { includeCommits: true });
      void handleCloseAllTerminalsForRepo(path);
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
    [clearRepoViewState, evictRepoDerivedCaches, handleCloseAllTerminalsForRepo, notify, refreshRepoData],
  );

  const handleSelectRepo = useCallback(
    async (path: string) => {
      if (path === activeRepoRef.current) return;
      const seq = ++switchSeqRef.current;
      graphReqSeqRef.current += 1;
      commitReqSeqRef.current += 1;
      userPinnedCommitRef.current = false;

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
        const cachedHasWip = getWipCount(cached.status) > 0;
        setGraph(cached.graph);
        setStatus(cached.status);
        setRefs(cached.refs);
        setSecretFindings(cached.secretFindings);
        setInspectorMode(cachedHasWip ? 'wip' : cached.inspectorMode);
        setSelectedSha(cachedHasWip ? null : cached.selectedSha);
        setCommitDetail(cachedHasWip ? null : cached.commitDetail);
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

  const handleReorderRepos = useCallback(
    async (paths: string[]) => {
      const previous = reposRef.current;
      const byPath = new Map(previous.map((r) => [r.path, r]));
      const optimistic: RepoSummary[] = [];
      for (const p of paths) {
        const hit = byPath.get(p);
        if (hit) {
          optimistic.push(hit);
          byPath.delete(p);
        }
      }
      for (const remaining of byPath.values()) {
        optimistic.push(remaining);
      }
      setRepos(optimistic);
      try {
        const res = await api.reorderRepos(paths);
        setRepos(res.recent);
      } catch (e) {
        setRepos(previous);
        notify('error', e instanceof Error ? e.message : 'Failed to reorder tabs');
      }
    },
    [notify],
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

  selectRepoActionRef.current = handleSelectRepo;

  const handleChangeGraphPrefs = useCallback(
    (updater: GraphPrefs | ((prev: GraphPrefs) => GraphPrefs)) => {
      setGraphPrefs((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        localStorage.setItem('gittd_graph_prefs', JSON.stringify(next));
        if (prefsHydratedRef.current) {
          api.saveUiPrefs({ graphPrefs: next }).catch(() => {});
        }
        return next;
      });
    },
    [],
  );

  const handleChangeNodeStyle = useCallback(
    (style: NonNullable<GraphPrefs['nodeStyle']>) => {
      handleChangeGraphPrefs((p) => ({
        ...p,
        nodeStyle: style,
        avatarNodes: style !== 'dots',
      }));
    },
    [handleChangeGraphPrefs],
  );

  const handleOpenSettings = useCallback(() => setSettingsTab('general'), []);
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
  const handleFetch = useCallback(async () => {
    const repo = activeRepoRef.current;
    if (!repo) return;
    const t0 = performance.now();
    setBusyAction('fetch');
    try {
      await api.remoteFetch(repo);
      evictRepoDerivedCaches(repo);
      await refreshRepoData(repo, { includeStatus: false });
      const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
      notify('success', `Fetched all remotes (${elapsedSec}s)`);
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Fetch failed');
    } finally {
      setBusyAction(null);
    }
  }, [evictRepoDerivedCaches, notify, refreshRepoData]);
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
  const handleOpenIntegrationsAccounts = useCallback(() => {
    if (accountsRef.current.length === 0) {
      setSettingsTab('connect');
    } else {
      setIntegrationsTab('repos');
    }
  }, []);
  const handleOpenIntegrationsPulls = useCallback(() => {
    if (accountsRef.current.length === 0) {
      setSettingsTab('connect');
    } else {
      setIntegrationsTab('pulls');
    }
  }, []);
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
  const handleSelectWip = useCallback(() => {
    userPinnedCommitRef.current = false;
    setInspectorMode('wip');
  }, []);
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

  useEffect(() => {
    if (!activeRepo || booting) {
      setRepoChangelogConfig(null);
      return;
    }
    let cancelled = false;
    api
      .getChangelogConfig(activeRepo)
      .then((cfg) => {
        if (!cancelled) setRepoChangelogConfig(cfg);
      })
      .catch(() => {
        if (!cancelled) setRepoChangelogConfig(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeRepo, booting]);

  const selectedCommitNode = useMemo(
    () => (selectedSha && graph ? graph.nodes.find((n) => n.sha === selectedSha) ?? null : null),
    [graph, selectedSha],
  );

  const appVersion =
    updateInfo?.current_version ??
    health?.version ??
    (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.5.24');

  const commandList: CommandItem[] = useMemo(
    () => [
      {
        id: 'terminal',
        label: 'Toggle Integrated Terminal (Ctrl+`)',
        category: 'Repository',
        run: () => {
          void handleToggleIntegratedTerminal();
        },
      },
      {
        id: 'new-terminal-tab',
        label: 'New Integrated Terminal Tab (Ctrl+Shift+`)',
        category: 'Repository',
        run: () => {
          void handleCreateTerminalTab();
        },
      },
      {
        id: 'changelog',
        label: 'Open Auto Changelog (Gemini AI)',
        category: 'Repository',
        run: () => setShowChangelog(true),
      },
      {
        id: 'external-terminal',
        label: 'Open External Terminal Window',
        category: 'Repository',
        run: () => {
          void handleOpenTerminal();
        },
      },
      {
        id: 'open-folder',
        label: 'Open Repository Folder',
        category: 'Repository',
        run: () => {
          void handleOpenTerminal('explorer');
        },
      },
      {
        id: 'settings',
        label: 'Open Settings & Preferences (Ctrl+,)',
        category: 'Application',
        run: () => setSettingsTab('general'),
      },
      {
        id: 'git-config',
        label: 'Open Git Config (Global / Repository)',
        category: 'Application',
        run: () => setSettingsTab('gitconfig'),
      },
      {
        id: 'connections',
        label: 'Manage GitHub / GitLab / Bitbucket Connections',
        category: 'Application',
        run: () => setSettingsTab('connect'),
      },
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

  if (mode === 'desktop-required') {
    return (
      <div
        data-testid="desktop-required-gate"
        className="h-screen w-screen bg-canvas text-primary flex items-center justify-center p-6"
      >
        <div className="max-w-lg w-full rounded-2xl bg-panel border border-strong shadow-elevated p-8 space-y-6 text-center">
          <div className="flex flex-col items-center gap-3">
            <div className="w-14 h-14 rounded-2xl bg-card border border-subtle flex items-center justify-center">
              <GitTdLogo size={34} />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-primary">Git TD Desktop App Required</h1>
              <p className="text-xs text-secondary mt-1.5 leading-relaxed">
                Git TD runs exclusively as a native Desktop application for{' '}
                <strong className="text-primary">Windows (.exe)</strong> and{' '}
                <strong className="text-primary">macOS (.dmg)</strong> with direct Git CLI access,
                OS Keychain protection, and an Argon2id Master Vault.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-left text-xs">
            <div className="p-3 rounded-xl bg-card border border-subtle space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-primary">
                <Monitor className="w-3.5 h-3.5 text-cyan-400" />
                Windows (x64)
              </div>
              <div className="text-[11px] font-mono text-muted">
                Native Desktop Installer (.exe)
              </div>
            </div>
            <div className="p-3 rounded-xl bg-card border border-subtle space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-primary">
                <Monitor className="w-3.5 h-3.5 text-emerald-400" />
                macOS (Universal)
              </div>
              <div className="text-[11px] font-mono text-muted">
                Apple Silicon &amp; Intel (.dmg)
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5">
            <a
              href="https://github.com/DuyDev1205/GitTD/releases/latest"
              target="_blank"
              rel="noreferrer"
              className="w-full sm:w-auto px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-2 transition"
            >
              <Download className="w-4 h-4" />
              Download Git TD Desktop (.exe / .dmg)
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <button
              type="button"
              onClick={bootstrapDesktop}
              className="w-full sm:w-auto px-4 py-2 rounded-lg bg-card border border-subtle hover:border-strong text-xs font-medium text-secondary hover:text-primary flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Local Backend
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-canvas text-primary overflow-hidden">
      <TopBar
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
        shortcutPrefs={shortcutPrefs}
        showSidebar={showSidebar}
        showInspector={showInspector}
        onToggleSidebar={handleToggleSidebar}
        onToggleInspector={handleToggleInspector}
        onSelectRepo={handleSelectRepo}
        onCloseRepo={handleCloseRepo}
        onReorderRepos={handleReorderRepos}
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
        onOpenChangelog={() => setShowChangelog(true)}
        autoChangelogEnabled={!!repoChangelogConfig?.enabled}
        onOpenSettings={handleOpenSettings}
        onCycleTheme={cycleTheme}
        terminalShell={terminalShell}
        osName={health?.os}
        isIntegratedTerminalOpen={terminalOpen}
        onToggleIntegratedTerminal={() => void handleToggleIntegratedTerminal()}
        onNewIntegratedTerminal={(sh) => void handleCreateTerminalTab(sh)}
        onOpenTerminal={handleOpenTerminal}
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
        {activeRepo === null && (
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
          />
        )}
        <div
          className={
            activeRepo === null ? 'hidden' : 'flex-1 flex min-h-0 overflow-hidden'
          }
        >
          {activeRepo !== null && showSidebar && (
            <>
              <LeftSidebar
                width={sidebarWidth}
                repoPath={activeRepo}
                refs={refs}
                pullRequests={pullRequests}
                accounts={accounts}
                headBranch={graph?.head_branch ?? status?.branch ?? null}
                branchFilter={branchFilter}
                onSelectBranchFilter={(b) => {
                  setDiffTarget(null);
                  setBranchFilter(b);
                }}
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

          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            {activeRepo !== null && (
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                {diffTarget ? (
                  <DiffViewer
                    inline
                    repo={activeRepo}
                    target={diffTarget}
                    refreshNonce={diffRefreshNonce}
                    onClose={() => setDiffTarget(null)}
                    onStagePatch={async (patch, unstage) => {
                      if (unstage) await api.unstage(activeRepo, { patch });
                      else await api.stage(activeRepo, { patch });
                      evictRepoDerivedCaches(activeRepo);
                      await refreshRepoData(activeRepo);
                    }}
                    onStageFile={async (path) => {
                      await api.stage(activeRepo, { paths: [path] });
                      evictRepoDerivedCaches(activeRepo);
                      await refreshRepoData(activeRepo);
                      setDiffTarget((prev) => (prev ? { ...prev, staged: true } : prev));
                    }}
                    onUnstageFile={async (path) => {
                      await api.unstage(activeRepo, { paths: [path] });
                      evictRepoDerivedCaches(activeRepo);
                      await refreshRepoData(activeRepo);
                      setDiffTarget((prev) => (prev ? { ...prev, staged: false } : prev));
                    }}
                    onDiscardFile={async (path) => {
                      await api.discard(activeRepo, { paths: [path], include_untracked: true });
                      evictRepoDerivedCaches(activeRepo);
                      await refreshRepoData(activeRepo);
                      setDiffTarget(null);
                      notify('success', `Discarded changes in ${path}`);
                    }}
                    onOpenFileHistory={setFileHistoryPath}
                  />
                ) : (
                  <CommitGraph
                    graph={graph}
                    status={status}
                    remotes={refs?.remotes}
                    selectedSha={selectedSha}
                    inspectorMode={inspectorMode}
                    search={search}
                    branchFilter={branchFilter}
                    uiScale={uiScale}
                    prefs={graphPrefs}
                    onChangePrefs={handleChangeGraphPrefs}
                    onSearchChange={setSearch}
                    onClearBranchFilter={handleClearBranchFilter}
                    onToggleFocusBranch={handleToggleFocusBranch}
                    onSelectWip={handleSelectWip}
                    onSelectCommit={handleSelectCommit}
                    onPrefetchCommit={prefetchCommitDetail}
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
                )}
              </div>
            )}

            <TerminalPanel
              isOpen={terminalOpen && activeRepo !== null}
              repoPath={activeRepo ?? ''}
              tabs={terminalTabs}
              activeTabId={activeRepo ? (activeTerminalTabByRepo[activeRepo] ?? null) : null}
              theme={theme}
              osName={health?.os}
              onSelectTab={(sid) => {
                if (!activeRepo) return;
                setActiveTerminalTabByRepo((prev) => ({ ...prev, [activeRepo]: sid }));
              }}
              onReorderTabs={(ids) => {
                if (activeRepo) handleReorderTerminalTabs(activeRepo, ids);
              }}
              onCreateTab={handleCreateTerminalTab}
              onRestartTab={handleRestartTerminalTab}
              onCloseTab={handleCloseTerminalTab}
              onMinimize={() => setTerminalOpen(false)}
              onCloseAllForRepo={() => handleCloseAllTerminalsForRepo(activeRepo ?? undefined)}
              onOpenExternal={(sh) => void handleOpenTerminal(sh)}
            />
          </div>

          {activeRepo !== null && showInspector && (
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
                selectedCommitNode={selectedCommitNode}
                activeDiffTarget={diffTarget}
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
                onGenerateCommitMessage={async () => {
                  const repo = activeRepoRef.current;
                  if (!repo) return null;
                  try {
                    const res = await api.generateCommitMessage({
                      repo,
                      language: repoChangelogConfig?.language ?? 'vi',
                      engine: 'auto',
                    });
                    if (res.fallback_reason) {
                      notify('info', `Offline commit suggestion (${res.fallback_reason})`);
                    }
                    return { summary: res.summary, description: res.description };
                  } catch (e) {
                    notify(
                      'error',
                      e instanceof Error ? e.message : 'Failed to generate commit message',
                    );
                    return null;
                  }
                }}
              />
            </>
          )}
        </div>
      </main>

      {/* Bottom Status Bar */}
      <footer className="h-7 px-3.5 bg-canvas border-t border-subtle flex items-center justify-between text-[0.74rem] text-muted select-none shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {activeRepo && (
            <button
              type="button"
              data-testid="footer-terminal-btn"
              onClick={() => void handleToggleIntegratedTerminal()}
              title="Toggle Integrated Terminal (Ctrl+`)"
              className={`p-0.5 rounded hover:bg-hover cursor-pointer shrink-0 ${
                terminalOpen ? 'bg-emerald-500/15 text-emerald-300' : 'text-emerald-400 hover:text-emerald-300'
              }`}
            >
              <Terminal className="w-3.5 h-3.5" />
            </button>
          )}
          <span className="font-mono truncate max-w-md text-secondary">{activeRepo || 'No repository'}</span>
          {status?.upstream && (
            <span className="hidden sm:inline font-mono text-muted">
              {status.upstream}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5 shrink-0 font-mono">
          {health?.git_version && <span className="hidden md:inline">{health.git_version}</span>}
          <div ref={zoomPopoverRef} className="relative">
            <button
              type="button"
              data-testid="footer-zoom-btn"
              onClick={() => setShowZoomPopover((v) => !v)}
              title="Adjust Interface Scale (Ctrl+= / Ctrl+- / Ctrl+0)"
              className="h-5 px-2 rounded-full bg-panel border border-subtle hover:border-strong text-[0.74rem] text-secondary hover:text-primary flex items-center gap-1 cursor-pointer transition"
            >
              <Search className="w-3 h-3 text-cyan-400" />
              <span>{Math.round(uiScale * 100)}%</span>
            </button>
            {showZoomPopover && (
              <div
                data-testid="footer-zoom-popover"
                className="absolute right-0 bottom-full mb-1.5 z-50 rounded-lg bg-card border border-strong shadow-elevated p-1.5 flex items-center gap-1 text-xs"
              >
                <button
                  type="button"
                  data-testid="zoom-out-btn"
                  disabled={uiScale <= UI_SCALE_OPTIONS[0]}
                  onClick={() => stepUiScale(-1)}
                  className="px-2 py-1 rounded hover:bg-hover text-primary disabled:opacity-35 cursor-pointer"
                >
                  −
                </button>
                <button
                  type="button"
                  data-testid="zoom-reset-btn"
                  onClick={() => {
                    setUiScale(1);
                    setShowZoomPopover(false);
                  }}
                  className="px-2 py-1 rounded bg-panel border border-subtle hover:border-strong text-cyan-300 cursor-pointer"
                >
                  Reset 100%
                </button>
                <button
                  type="button"
                  data-testid="zoom-in-btn"
                  disabled={uiScale >= UI_SCALE_OPTIONS[UI_SCALE_OPTIONS.length - 1]}
                  onClick={() => stepUiScale(1)}
                  className="px-2 py-1 rounded hover:bg-hover text-primary disabled:opacity-35 cursor-pointer"
                >
                  +
                </button>
              </div>
            )}
          </div>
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
            className={`h-5 px-2 rounded-full border text-[0.74rem] font-medium flex items-center gap-1.5 transition cursor-pointer ${
              updateProgress || updateInfo?.update_available
                ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300 hover:bg-emerald-500/30'
                : 'bg-indigo-500/15 border-indigo-400/35 text-indigo-300 hover:bg-indigo-500/25'
            }`}
          >
            {updateProgress ? (
              <>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <Download className="w-3 h-3 shrink-0" />
                <span>
                  {updateProgress.phase === 'relaunching'
                    ? 'Restarting...'
                    : updateProgress.phase === 'installing'
                      ? 'Installing...'
                      : `Updating ${updateProgress.percent}%`}
                </span>
              </>
            ) : updateInfo?.update_available ? (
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
          onAccountsChanged={refreshGlobal}
        />
      )}

      {integrationsTab && (
        <IntegrationsHub
          accounts={accounts}
          activeRepo={activeRepo}
          localBranches={(refs?.local_branches ?? []).map((b) => b.name)}
          headBranch={status?.branch ?? null}
          sshKeys={sshKeys}
          initialTab={integrationsTab}
          onClose={() => setIntegrationsTab(null)}
          onAccountsChanged={refreshGlobal}
          onPullsChanged={setPullRequests}
          onNotify={notify}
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

      {settingsTab && (
        <SettingsModal
          initialTab={settingsTab}
          theme={theme}
          onChangeTheme={setTheme}
          nodeStyle={graphPrefs.nodeStyle ?? 'avatars'}
          onChangeNodeStyle={handleChangeNodeStyle}
          uiScale={uiScale}
          onChangeUiScale={setUiScale}
          terminalShell={terminalShell}
          onChangeTerminalShell={setTerminalShell}
          osName={health?.os}
          pullMode={pullMode}
          onChangePullMode={setPullMode}
          defaultCloneDir={defaultCloneDir}
          onChangeDefaultCloneDir={setDefaultCloneDir}
          autoCheckUpdates={autoCheckUpdates}
          onChangeAutoCheckUpdates={setAutoCheckUpdates}
          shortcutPrefs={shortcutPrefs}
          onChangeShortcutPrefs={setShortcutPrefs}
          repos={repos}
          activeRepo={activeRepo}
          onReorderRepos={handleReorderRepos}
          accounts={accounts}
          sshKeys={sshKeys}
          securityStatus={securityStatus}
          secretFindingsCount={secretFindings.length}
          appVersion={appVersion}
          updateInfo={updateInfo}
          checkingUpdates={checkingUpdates}
          onAccountsChanged={refreshGlobal}
          onSecurityChanged={refreshGlobal}
          onOpenIntegrations={(t) => setIntegrationsTab(t)}
          onOpenSecurityCenter={() => setShowSecurity(true)}
          onOpenUpdater={() => {
            setShowUpdates(true);
            checkUpdates(false);
          }}
          onProviderConfigChanged={setGeminiProvider}
          onNotify={notify}
          onClose={() => setSettingsTab(null)}
        />
      )}

      {showChangelog && activeRepo && (
        <ChangelogModal
          repo={activeRepo}
          repos={repos}
          headSha={graph?.head_sha ?? status?.head_oid ?? null}
          providerConfig={geminiProvider}
          initialConfig={repoChangelogConfig}
          onConfigChanged={setRepoChangelogConfig}
          onProviderConfigChanged={setGeminiProvider}
          onOpenAiSettings={() => {
            setShowChangelog(false);
            setSettingsTab('ai');
          }}
          onNotify={notify}
          onClose={() => setShowChangelog(false)}
        />
      )}

      {showUpdates && (
        <UpdateModal
          info={updateInfo}
          checking={checkingUpdates}
          progress={updateProgress}
          onProgressChange={setUpdateProgress}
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
          onOpenDiff={(opts) => {
            setCompareTarget(null);
            setDiffTarget(opts);
          }}
        />
      )}

      {fileHistoryPath && activeRepo && (
        <FileHistoryModal
          repo={activeRepo}
          path={fileHistoryPath}
          onClose={() => setFileHistoryPath(null)}
          onOpenDiff={(opts) => {
            setFileHistoryPath(null);
            setDiffTarget(opts);
          }}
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

      {/* Bottom-Left Stacked Toast Notifications */}
      {toasts.length > 0 && (
        <div
          data-testid="toast-stack"
          className="fixed bottom-10 left-4 z-50 flex flex-col gap-2.5 w-[400px] max-w-[calc(100vw-32px)] pointer-events-none"
        >
          {toasts.map((item) => {
            const isError = item.kind === 'error';
            const isSuccess = item.kind === 'success';
            return (
              <div
                key={item.id}
                data-testid={`toast-${item.kind}`}
                onMouseEnter={() => pauseToast(item.id)}
                onMouseLeave={() => resumeToast(item.id)}
                className={`pointer-events-auto group relative flex items-stretch rounded-xl backdrop-blur-md border text-primary overflow-hidden transition-transform duration-200 hover:translate-x-1 ${
                  item.exiting ? 'animate-toast-slide-out' : 'animate-toast-pop-in'
                } ${
                  isError
                    ? 'bg-gradient-to-r from-rose-500/18 via-card to-card border-rose-400/50 shadow-[0_14px_34px_-6px_rgba(244,63,94,0.34)]'
                    : isSuccess
                      ? 'bg-gradient-to-r from-emerald-500/15 via-card to-card border-emerald-400/45 shadow-[0_14px_34px_-6px_rgba(16,185,129,0.28)]'
                      : 'bg-gradient-to-r from-sky-500/15 via-card to-card border-sky-400/45 shadow-[0_14px_34px_-6px_rgba(56,189,248,0.28)]'
                }`}
              >
                <div
                  className={`w-1.5 shrink-0 ${
                    isError ? 'bg-rose-400' : isSuccess ? 'bg-emerald-400' : 'bg-sky-400'
                  }`}
                />
                <div className="flex-1 px-3.5 py-3 flex items-start gap-3 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 border ${
                      isError
                        ? 'bg-rose-500/20 border-rose-400/40 text-rose-300'
                        : isSuccess
                          ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                          : 'bg-sky-500/20 border-sky-400/40 text-sky-300'
                    }`}
                  >
                    {isError ? (
                      <AlertCircle className="w-5 h-5" />
                    ) : isSuccess ? (
                      <CheckCircle2 className="w-5 h-5" />
                    ) : (
                      <Info className="w-5 h-5" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0 space-y-0.5">
                    <div
                      className={`text-[11px] font-bold uppercase tracking-wider ${
                        isError ? 'text-rose-300' : isSuccess ? 'text-emerald-300' : 'text-sky-300'
                      }`}
                    >
                      {isError ? 'Error' : isSuccess ? 'Success' : 'Notice'}
                    </div>
                    <div className="text-[13.5px] font-medium leading-snug text-primary break-words line-clamp-3">
                      {item.message}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Dismiss notification"
                    onClick={() => dismissToast(item.id)}
                    className="p-1 rounded-lg text-muted hover:text-primary hover:bg-hover shrink-0 cursor-pointer transition"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div
                  style={{ animationDuration: `${item.durationMs}ms` }}
                  className={`absolute left-1.5 right-0 bottom-0 h-[3px] animate-toast-progress ${
                    isError ? 'bg-rose-400/80' : isSuccess ? 'bg-emerald-400/80' : 'bg-sky-400/80'
                  }`}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
