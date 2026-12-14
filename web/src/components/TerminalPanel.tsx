import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import {
  ChevronDown,
  ExternalLink,
  Plus,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { usePointerReorder } from '../hooks/usePointerReorder';
import type { TerminalShell, ThemeName } from '../types/api';
import { basename } from '../utils/format';

export interface IntegratedTerminalTab {
  sessionId: string;
  repoPath: string;
  title: string;
  shell: string;
  ticket: string;
}

interface TerminalPanelProps {
  isOpen: boolean;
  repoPath: string;
  tabs: IntegratedTerminalTab[];
  activeTabId: string | null;
  theme: ThemeName;
  osName?: string;
  onSelectTab: (sessionId: string) => void;
  onReorderTabs?: (orderedSessionIds: string[]) => void;
  onCreateTab: (shell?: TerminalShell) => Promise<void>;
  onRestartTab?: (sessionId: string, shell?: TerminalShell) => Promise<void>;
  onCloseTab: (sessionId: string) => Promise<void>;
  onMinimize: () => void;
  onCloseAllForRepo: () => Promise<void>;
  onOpenExternal: (shell?: TerminalShell) => void;
}

const consumedTicketSet = new Set<string>();
const RECONNECT_DELAYS_MS = [400, 1000, 2000];

function getXtermTheme(theme: ThemeName): ITheme {
  if (theme === 'studio-light') {
    return {
      background: '#fafafa',
      foreground: '#111827',
      cursor: '#0284c7',
      cursorAccent: '#fafafa',
      selectionBackground: 'rgba(79, 70, 229, 0.18)',
      black: '#1f2937',
      red: '#dc2626',
      green: '#059669',
      yellow: '#d97706',
      blue: '#2563eb',
      magenta: '#7c3aed',
      cyan: '#0284c7',
      white: '#f3f4f6',
      brightBlack: '#6b7280',
      brightRed: '#ef4444',
      brightGreen: '#10b981',
      brightYellow: '#f59e0b',
      brightBlue: '#3b82f6',
      brightMagenta: '#8b5cf6',
      brightCyan: '#06b6d4',
      brightWhite: '#ffffff',
    };
  }
  if (theme === 'zed-obsidian') {
    return {
      background: '#12141a',
      foreground: '#f1f5f9',
      cursor: '#38bdf8',
      cursorAccent: '#12141a',
      selectionBackground: 'rgba(56, 189, 248, 0.22)',
      black: '#1e222d',
      red: '#fb7185',
      green: '#34d399',
      yellow: '#fbbf24',
      blue: '#60a5fa',
      magenta: '#a78bfa',
      cyan: '#38bdf8',
      white: '#e2e8f0',
      brightBlack: '#64748b',
      brightRed: '#fda4af',
      brightGreen: '#6ee7b7',
      brightYellow: '#fcd34d',
      brightBlue: '#93c5fd',
      brightMagenta: '#c4b5fd',
      brightCyan: '#7dd3fc',
      brightWhite: '#ffffff',
    };
  }
  return {
    background: '#0e1015',
    foreground: '#eceef4',
    cursor: '#34d399',
    cursorAccent: '#0e1015',
    selectionBackground: 'rgba(94, 106, 210, 0.28)',
    black: '#191c25',
    red: '#fb7185',
    green: '#34d399',
    yellow: '#fbbf24',
    blue: '#60a5fa',
    magenta: '#a78bfa',
    cyan: '#38bdf8',
    white: '#e2e8f0',
    brightBlack: '#60677a',
    brightRed: '#fda4af',
    brightGreen: '#6ee7b7',
    brightYellow: '#fcd34d',
    brightBlue: '#93c5fd',
    brightMagenta: '#c4b5fd',
    brightCyan: '#7dd3fc',
    brightWhite: '#ffffff',
  };
}

export function TerminalPanel({
  isOpen,
  repoPath,
  tabs,
  activeTabId,
  theme,
  osName,
  onSelectTab,
  onReorderTabs,
  onCreateTab,
  onRestartTab,
  onCloseTab,
  onMinimize,
  onCloseAllForRepo,
  onOpenExternal,
}: TerminalPanelProps) {
  const [height, setHeight] = useState<number>(() => {
    const raw = Number(localStorage.getItem('gittd_terminal_height'));
    return Number.isFinite(raw) && raw >= 160 && raw <= 560 ? raw : 260;
  });
  const [showShellMenu, setShowShellMenu] = useState(false);
  const [shellMenuPos, setShellMenuPos] = useState<{ bottom: number; right: number } | null>(null);
  const heightRef = useRef(height);
  heightRef.current = height;
  const resizingRef = useRef<{ startY: number; startH: number } | null>(null);
  const shellBtnRef = useRef<HTMLButtonElement | null>(null);
  const shellPortalRef = useRef<HTMLDivElement | null>(null);

  const stableMountTabs = useMemo(
    () => [...tabs].sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
    [tabs],
  );
  const effectiveActiveId =
    activeTabId && tabs.some((t) => t.sessionId === activeTabId)
      ? activeTabId
      : tabs[0]?.sessionId ?? null;

  const {
    draggingIndex: draggingTabIdx,
    dropIndex: tabDropIdx,
    isDragging: isDraggingTab,
    registerItem: registerTerminalTab,
    handlePointerDown: handleTerminalTabPointerDown,
    consumeSuppressedClick: consumeTerminalSuppressedClick,
  } = usePointerReorder({
    items: tabs,
    getKey: (t) => t.sessionId,
    axis: 'x',
    disabled: !onReorderTabs,
    onReorder: (orderedSessionIds) => {
      onReorderTabs?.(orderedSessionIds);
    },
  });

  const isMacOrUnix =
    (osName ?? '').toLowerCase().includes('darwin') ||
    (osName ?? '').toLowerCase().includes('mac') ||
    (osName ?? '').toLowerCase().includes('linux') ||
    (typeof navigator !== 'undefined' &&
      !navigator.platform.toLowerCase().includes('win') &&
      (navigator.platform.toLowerCase().includes('mac') ||
        navigator.platform.toLowerCase().includes('linux')));

  const shellChoices: Array<{ shell: TerminalShell; label: string }> = isMacOrUnix
    ? [
        { shell: 'auto', label: 'Default Shell' },
        { shell: 'zsh', label: 'zsh' },
        { shell: 'bash', label: 'bash' },
      ]
    : [
        { shell: 'git-bash', label: 'Git Bash' },
        { shell: 'powershell', label: 'PowerShell' },
        { shell: 'cmd', label: 'CMD' },
      ];

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!resizingRef.current) return;
      const delta = resizingRef.current.startY - e.clientY;
      const next = Math.max(160, Math.min(560, resizingRef.current.startH + delta));
      heightRef.current = next;
      setHeight(next);
    };
    const onUp = () => {
      if (!resizingRef.current) return;
      resizingRef.current = null;
      localStorage.setItem('gittd_terminal_height', String(heightRef.current));
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  useEffect(() => {
    if (!showShellMenu) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const inBtn = shellBtnRef.current?.contains(target) ?? false;
      const inMenu = shellPortalRef.current?.contains(target) ?? false;
      if (!inBtn && !inMenu) {
        setShowShellMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowShellMenu(false);
      }
    };
    const onResize = () => {
      setShowShellMenu(false);
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [showShellMenu]);

  if (tabs.length === 0 && !isOpen) {
    return null;
  }

  return (
    <section
      data-testid="integrated-terminal-panel"
      style={{ height: isOpen ? height : 0 }}
      className={
        isOpen
          ? 'w-full bg-canvas flex flex-col shrink-0 overflow-hidden'
          : 'hidden'
      }
    >
      {/* Top Drag-Resize Handle */}
      <div
        role="separator"
        aria-orientation="horizontal"
        title="Drag to resize Integrated Terminal"
        onMouseDown={(e) => {
          e.preventDefault();
          resizingRef.current = { startY: e.clientY, startH: heightRef.current };
        }}
        className="h-1.5 w-full bg-panel border-t border-subtle cursor-row-resize hover:bg-cyan-500/45 transition flex items-center justify-center shrink-0"
      >
        <span className="w-8 h-0.5 rounded-full bg-strong/60" />
      </div>

      {/* Tab Bar */}
      <div className="h-9 bg-panel border-t border-b border-subtle flex items-center justify-between px-2 gap-2 shrink-0 select-none">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
          {tabs.map((tab, idx) => {
            const active = tab.sessionId === effectiveActiveId;
            const repoName = basename(tab.repoPath) || tab.repoPath;
            const isBeingDragged = isDraggingTab && draggingTabIdx === idx;
            const isNoOpDrop =
              tabDropIdx === null ||
              draggingTabIdx === null ||
              tabDropIdx === draggingTabIdx ||
              tabDropIdx === draggingTabIdx + 1;
            const showLeftDrop = isDraggingTab && !isNoOpDrop && tabDropIdx === idx;
            const showRightDrop =
              isDraggingTab &&
              !isNoOpDrop &&
              idx === tabs.length - 1 &&
              tabDropIdx === tabs.length;
            return (
              <div
                key={tab.sessionId}
                ref={registerTerminalTab(idx)}
                data-testid="terminal-tab"
                title={`${tab.title || tab.shell} (${tab.repoPath}) • Drag to reorder`}
                onPointerDown={(e) => handleTerminalTabPointerDown(idx, e)}
                onClick={() => {
                  if (consumeTerminalSuppressedClick()) return;
                  onSelectTab(tab.sessionId);
                }}
                className={`relative group h-7 px-2.5 rounded-md border text-xs flex items-center gap-1.5 transition shrink-0 ${
                  isBeingDragged
                    ? 'opacity-60 scale-[0.98] ring-1 ring-cyan-400/50 cursor-grabbing'
                    : 'cursor-pointer'
                } ${
                  active
                    ? 'bg-card border-strong text-primary font-medium'
                    : 'bg-canvas/40 border-transparent text-secondary hover:bg-hover hover:text-primary'
                }`}
              >
                {showLeftDrop && (
                  <span
                    aria-hidden="true"
                    className="absolute -left-0.5 top-1 bottom-1 w-0.5 bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.85)] rounded-full pointer-events-none z-20"
                  />
                )}
                {showRightDrop && (
                  <span
                    aria-hidden="true"
                    className="absolute -right-0.5 top-1 bottom-1 w-0.5 bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.85)] rounded-full pointer-events-none z-20"
                  />
                )}
                <TerminalIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="font-mono truncate max-w-[120px]">{tab.title || tab.shell}</span>
                {repoName && (
                  <span className="text-[10.5px] text-muted truncate max-w-[90px]">
                    · {repoName}
                  </span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void onCloseTab(tab.sessionId);
                  }}
                  title="Close terminal tab"
                  className="p-0.5 rounded hover:bg-hover text-muted hover:text-primary cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            data-testid="terminal-new-tab-btn"
            onClick={() => void onCreateTab()}
            title="New Terminal Tab (Ctrl+Shift+`)"
            className="h-7 w-7 rounded-md hover:bg-hover text-secondary hover:text-primary flex items-center justify-center cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <div className="relative">
            <button
              ref={shellBtnRef}
              type="button"
              data-testid="terminal-shell-picker-btn"
              onClick={() => {
                if (!showShellMenu && shellBtnRef.current) {
                  const rect = shellBtnRef.current.getBoundingClientRect();
                  setShellMenuPos({
                    bottom: window.innerHeight - rect.top + 6,
                    right: window.innerWidth - rect.right,
                  });
                  setShowShellMenu(true);
                } else {
                  setShowShellMenu(false);
                }
              }}
              title="New terminal with specific shell"
              className="h-7 px-2 rounded-md bg-card border border-subtle hover:border-strong text-[0.74rem] text-secondary hover:text-primary flex items-center gap-1 cursor-pointer"
            >
              <span>Shell</span>
              <ChevronDown className="w-3 h-3" />
            </button>
            {showShellMenu &&
              shellMenuPos &&
              typeof document !== 'undefined' &&
              createPortal(
                <div
                  ref={shellPortalRef}
                  data-testid="terminal-shell-menu"
                  style={{
                    position: 'fixed',
                    bottom: shellMenuPos.bottom,
                    right: shellMenuPos.right,
                    zIndex: 9999,
                  }}
                  className="w-40 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs"
                >
                  {shellChoices.map((choice) => (
                    <button
                      key={choice.shell}
                      type="button"
                      onClick={() => {
                        setShowShellMenu(false);
                        void onCreateTab(choice.shell);
                      }}
                      className="w-full px-3 py-1.5 text-left hover:bg-hover text-primary flex items-center gap-2 cursor-pointer"
                    >
                      <TerminalIcon className="w-3 h-3 text-emerald-400" />
                      <span>{choice.label}</span>
                    </button>
                  ))}
                </div>,
                document.body,
              )}
          </div>

          <button
            type="button"
            data-testid="terminal-popout-btn"
            onClick={() => onOpenExternal()}
            title="Pop-out to External Terminal Window"
            className="h-7 w-7 rounded-md hover:bg-hover text-secondary hover:text-cyan-300 flex items-center justify-center cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            data-testid="terminal-minimize-btn"
            onClick={onMinimize}
            title="Hide Terminal Drawer (keep session alive)"
            className="h-7 w-7 rounded-md hover:bg-hover text-secondary hover:text-primary flex items-center justify-center cursor-pointer"
          >
            <ChevronDown className="w-4 h-4" />
          </button>

          {effectiveActiveId && (
            <button
              type="button"
              data-testid="terminal-kill-btn"
              onClick={() => void onCloseTab(effectiveActiveId)}
              title="Kill Active Terminal Session"
              className="h-7 w-7 rounded-md hover:bg-hover text-secondary hover:text-rose-400 flex items-center justify-center cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            data-testid="terminal-close-btn"
            onClick={() => void onCloseAllForRepo()}
            title="Close Terminal Panel & Kill Sessions"
            className="h-7 w-7 rounded-md hover:bg-hover text-secondary hover:text-primary flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Live xterm.js Sessions (inactive tabs stay mounted to preserve scrollback) */}
      <div className="flex-1 min-h-0 relative bg-canvas">
        {tabs.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-muted gap-2">
            <span>Starting terminal in {repoPath}...</span>
          </div>
        ) : null}
        {stableMountTabs.map((tab) => (
          <TerminalSessionView
            key={tab.sessionId}
            tab={tab}
            visible={isOpen && tab.sessionId === effectiveActiveId}
            theme={theme}
            onRestartTab={onRestartTab}
          />
        ))}
      </div>
    </section>
  );
}

function TerminalSessionView({
  tab,
  visible,
  theme,
  onRestartTab,
}: {
  tab: IntegratedTerminalTab;
  visible: boolean;
  theme: ThemeName;
  onRestartTab?: (sessionId: string, shell?: TerminalShell) => Promise<void>;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const exitedRef = useRef(false);
  const hasOpenedOnceRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const [sessionState, setSessionState] = useState<'live' | 'reconnecting' | 'exited' | 'disconnected'>('live');

  const sendInput = useCallback((data: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && data) {
      ws.send(JSON.stringify({ type: 'input', data }));
    }
  }, []);

  const sendResize = useCallback(() => {
    const term = termRef.current;
    const ws = wsRef.current;
    if (term && ws && ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    }
  }, []);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = getXtermTheme(theme);
    }
  }, [theme]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    exitedRef.current = false;
    hasOpenedOnceRef.current = false;
    reconnectAttemptRef.current = 0;
    setSessionState('live');

    const term = new XTerm({
      cursorBlink: true,
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      fontSize: 13,
      lineHeight: 1.35,
      scrollback: 5000,
      convertEol: false,
      theme: getXtermTheme(theme),
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);

    termRef.current = term;
    fitRef.current = fitAddon;

    term.attachCustomKeyEventHandler((ev) => {
      if (
        (ev.ctrlKey || ev.metaKey) &&
        !ev.altKey &&
        (ev.code === 'Backquote' || ev.key === '`' || ev.key === '~')
      ) {
        return false;
      }
      if (
        ev.type === 'keydown' &&
        (ev.ctrlKey || ev.metaKey) &&
        ev.shiftKey &&
        ev.key.toLowerCase() === 'c'
      ) {
        if (term.hasSelection()) {
          void navigator.clipboard?.writeText(term.getSelection());
        }
        return false;
      }
      if (
        ev.type === 'keydown' &&
        (ev.ctrlKey || ev.metaKey) &&
        ev.shiftKey &&
        ev.key.toLowerCase() === 'v'
      ) {
        void navigator.clipboard?.readText().then((txt) => {
          if (txt) sendInput(txt);
        });
        return false;
      }
      return true;
    });

    let disposed = false;

    const markDisconnected = () => {
      if (disposed || exitedRef.current) return;
      setSessionState('disconnected');
      term.write('\r\n\x1b[2m[Terminal session disconnected]\x1b[0m\r\n');
    };

    const scheduleReconnect = () => {
      if (disposed || exitedRef.current) return;
      const attempt = reconnectAttemptRef.current;
      if (attempt >= RECONNECT_DELAYS_MS.length) {
        markDisconnected();
        return;
      }
      reconnectAttemptRef.current = attempt + 1;
      setSessionState('reconnecting');
      const delay = RECONNECT_DELAYS_MS[attempt];
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = null;
        void connect(null, !hasOpenedOnceRef.current);
      }, delay);
    };

    const connect = async (initialTicket: string | null, replay: boolean) => {
      if (disposed || exitedRef.current) return;
      let ticket = initialTicket;
      if (!ticket || consumedTicketSet.has(ticket)) {
        try {
          const res = await api.issueTerminalTicket(tab.sessionId);
          if (disposed || exitedRef.current) return;
          if (res.exited) {
            exitedRef.current = true;
            setSessionState('exited');
            term.write(`\r\n\x1b[2m[Process exited with code ${res.exit_code ?? 0}]\x1b[0m\r\n`);
            return;
          }
          ticket = res.ticket;
        } catch {
          markDisconnected();
          return;
        }
      }
      if (!ticket || disposed) return;
      consumedTicketSet.add(ticket);

      const ws = new WebSocket(api.getTerminalWsUrl(tab.sessionId, ticket, replay));
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        hasOpenedOnceRef.current = true;
        reconnectAttemptRef.current = 0;
        setSessionState('live');
        try {
          if (el.clientWidth > 0 && el.clientHeight > 0) {
            fitAddon.fit();
          }
        } catch {
          // ignore initial fit if hidden
        }
        sendResize();
      };

      ws.onmessage = (ev) => {
        if (disposed) return;
        if (ev.data instanceof ArrayBuffer) {
          term.write(new Uint8Array(ev.data));
          return;
        }
        if (typeof ev.data === 'string') {
          if (ev.data.startsWith('{')) {
            try {
              const parsed = JSON.parse(ev.data) as { type?: string; code?: number };
              if (parsed?.type === 'exit') {
                exitedRef.current = true;
                setSessionState('exited');
                term.write(`\r\n\x1b[2m[Process exited with code ${parsed.code ?? 0}]\x1b[0m\r\n`);
                return;
              }
            } catch {
              // treat as plain output
            }
          }
          term.write(ev.data);
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (disposed || exitedRef.current) return;
        scheduleReconnect();
      };
    };

    void connect(tab.ticket, true);

    const dataSub = term.onData((data) => {
      sendInput(data);
    });

    const observer = new ResizeObserver(() => {
      if (disposed || !el.clientWidth || !el.clientHeight) return;
      try {
        fitAddon.fit();
        sendResize();
      } catch {
        // ignore resize errors
      }
    });
    observer.observe(el);

    return () => {
      disposed = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      observer.disconnect();
      dataSub.dispose();
      const activeWs = wsRef.current;
      if (
        activeWs &&
        (activeWs.readyState === WebSocket.OPEN || activeWs.readyState === WebSocket.CONNECTING)
      ) {
        activeWs.close();
      }
      wsRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.sessionId, tab.ticket]);

  useEffect(() => {
    if (!visible) return;
    const raf = window.requestAnimationFrame(() => {
      const el = containerRef.current;
      if (el && el.clientWidth > 0 && el.clientHeight > 0) {
        try {
          fitRef.current?.fit();
          sendResize();
          termRef.current?.focus();
        } catch {
          // ignore fit error
        }
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [visible, sendResize]);

  return (
    <div className={visible ? 'relative w-full h-full' : 'hidden'}>
      <div
        ref={containerRef}
        data-testid="xterm-container"
        onContextMenu={(e) => {
          e.preventDefault();
          const term = termRef.current;
          if (term?.hasSelection()) {
            void navigator.clipboard?.writeText(term.getSelection());
            term.clearSelection();
          } else {
            void navigator.clipboard?.readText().then((txt) => {
              if (txt) sendInput(txt);
            });
          }
        }}
        className="w-full h-full p-2 overflow-hidden"
      />
      {(sessionState === 'exited' || sessionState === 'disconnected') && (
        <div className="absolute bottom-3 right-4 z-20 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-panel/95 border border-strong shadow-elevated text-xs">
          <span className="text-muted">
            {sessionState === 'exited' ? 'Process exited' : 'Session disconnected'}
          </span>
          {onRestartTab && (
            <button
              type="button"
              data-testid="terminal-restart-btn"
              onClick={() => void onRestartTab(tab.sessionId, tab.shell as TerminalShell)}
              className="px-2 py-0.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold cursor-pointer transition"
            >
              Restart Terminal
            </button>
          )}
        </div>
      )}
    </div>
  );
}
