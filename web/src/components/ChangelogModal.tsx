import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  FileText,
  History,
  Pencil,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  ChangelogEngine,
  ChangelogEntry,
  ChangelogLanguage,
  ChangelogPreset,
  ChangelogScope,
  GeminiProviderConfig,
  RepoChangelogConfig,
  RepoSummary,
} from '../types/api';
import { basename, formatRelativeTime } from '../utils/format';

interface ChangelogModalProps {
  repo: string;
  repos: RepoSummary[];
  headSha?: string | null;
  providerConfig: GeminiProviderConfig | null;
  initialConfig: RepoChangelogConfig | null;
  onConfigChanged: (cfg: RepoChangelogConfig) => void;
  onProviderConfigChanged?: (cfg: GeminiProviderConfig) => void;
  onOpenAiSettings: () => void;
  onNotify: (kind: 'success' | 'error' | 'info', message: string) => void;
  onClose: () => void;
}

type ScopeKind = ChangelogScope['kind'];

const DEFAULT_REPO_CONFIG: RepoChangelogConfig = {
  enabled: false,
  auto_on_commit: false,
  auto_on_push: false,
  preset: 'fairvalue',
  language: 'vi',
  target_file: 'CHANGELOG.md',
  merge_same_day: true,
  auto_write_file: false,
  extra_repos: [],
  ignore_patterns: [],
  custom_instructions: '',
  last_checkpoint_sha: null,
};

function renderInlineFormatted(text: string): ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={i} className="font-semibold text-primary">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={i}
          className="px-1 py-0.5 rounded bg-card border border-subtle font-mono text-[0.85em] text-cyan-300"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{tok}</span>;
  });
}

function MarkdownPreview({ markdown }: { markdown: string }) {
  const lines = markdown.split(/\r?\n/);
  return (
    <div className="space-y-2 text-xs leading-relaxed text-secondary select-text">
      {lines.map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) {
          return <div key={idx} className="h-1.5" />;
        }
        if (trimmed.startsWith('<!--') && trimmed.endsWith('-->')) {
          return (
            <div key={idx} className="font-mono text-[11px] text-muted italic">
              {trimmed}
            </div>
          );
        }
        if (trimmed.startsWith('## ')) {
          return (
            <h2
              key={idx}
              className="text-base font-bold text-primary pt-2 pb-1 border-b border-subtle"
            >
              {renderInlineFormatted(trimmed.slice(3))}
            </h2>
          );
        }
        if (trimmed.startsWith('### ')) {
          return (
            <h3 key={idx} className="text-xs font-semibold uppercase tracking-wider text-emerald-300 pt-2">
              {renderInlineFormatted(trimmed.slice(4))}
            </h3>
          );
        }
        if (trimmed.startsWith('# ')) {
          return (
            <h1 key={idx} className="text-lg font-bold text-primary pb-1">
              {renderInlineFormatted(trimmed.slice(2))}
            </h1>
          );
        }
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-2">
              <span className="text-cyan-400 mt-1 shrink-0">•</span>
              <div className="min-w-0 flex-1">{renderInlineFormatted(trimmed.slice(2))}</div>
            </div>
          );
        }
        return <p key={idx}>{renderInlineFormatted(trimmed)}</p>;
      })}
    </div>
  );
}

function toPlainText(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function ChangelogModal({
  repo,
  repos,
  headSha,
  providerConfig,
  initialConfig,
  onConfigChanged,
  onProviderConfigChanged,
  onOpenAiSettings,
  onNotify,
  onClose,
}: ChangelogModalProps) {
  const [config, setConfig] = useState<RepoChangelogConfig>(initialConfig ?? DEFAULT_REPO_CONFIG);
  const [entries, setEntries] = useState<ChangelogEntry[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);

  const [scopeKind, setScopeKind] = useState<ScopeKind>('today');
  const [includeWip, setIncludeWip] = useState(true);
  const [lastN, setLastN] = useState(5);
  const [rangeBase, setRangeBase] = useState('HEAD~5');
  const [rangeHead, setRangeHead] = useState('HEAD');

  const [extraRepos, setExtraRepos] = useState<string[]>(initialConfig?.extra_repos ?? []);
  const [preset, setPreset] = useState<ChangelogPreset>(initialConfig?.preset ?? 'fairvalue');
  const [language, setLanguage] = useState<ChangelogLanguage>(initialConfig?.language ?? 'vi');
  const [engine, setEngine] = useState<ChangelogEngine>('auto');

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [activeEntry, setActiveEntry] = useState<ChangelogEntry | null>(null);
  const [markdown, setMarkdown] = useState('');
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'preview' | 'edit'>('preview');
  const [copiedMode, setCopiedMode] = useState<'md' | 'txt' | null>(null);

  const otherRepos = useMemo(() => repos.filter((r) => r.path !== repo), [repos, repo]);
  const repoDisplayName = useMemo(() => {
    const found = repos.find((r) => r.path === repo);
    return found?.alias || found?.name || basename(repo);
  }, [repos, repo]);

  const onConfigChangedRef = useRef(onConfigChanged);
  onConfigChangedRef.current = onConfigChanged;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const geminiReady = Boolean(providerConfig?.enabled && providerConfig?.has_api_key);

  const loadRepoChangelogData = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!opts.silent) {
        setLoadingInit(true);
      }
      try {
        const [cfg, list] = await Promise.all([
          api.getChangelogConfig(repo),
          api.listChangelogEntries(repo).catch(() => []),
        ]);
        setConfig(cfg);
        onConfigChangedRef.current(cfg);
        setEntries(list);
        if (!opts.silent) {
          setExtraRepos(cfg.extra_repos ?? []);
          setPreset(cfg.preset ?? 'fairvalue');
          setLanguage(cfg.language ?? 'vi');
          if (list[0]) {
            setActiveEntry(list[0]);
            setMarkdown(list[0].markdown);
          }
        }
      } catch (e) {
        onNotifyRef.current(
          'error',
          e instanceof Error ? e.message : 'Failed to load changelog settings',
        );
      } finally {
        if (!opts.silent) {
          setLoadingInit(false);
        }
      }
    },
    [repo],
  );

  useEffect(() => {
    void loadRepoChangelogData();
  }, [loadRepoChangelogData]);

  const buildScope = (): ChangelogScope => {
    switch (scopeKind) {
      case 'wip':
        return { kind: 'wip' };
      case 'today':
        return { kind: 'today', include_wip: includeWip };
      case 'since_commit':
        return {
          kind: 'since_commit',
          base: config.last_checkpoint_sha || 'HEAD~1',
          include_wip: includeWip,
        };
      case 'last_n_commits':
        return { kind: 'last_n_commits', count: lastN, include_wip: includeWip };
      case 'range':
        return {
          kind: 'range',
          base: rangeBase.trim() || 'HEAD~5',
          head: rangeHead.trim() || 'HEAD',
        };
    }
  };

  const handleToggleAuto = async () => {
    const nextCfg: RepoChangelogConfig = {
      ...config,
      enabled: !config.enabled,
    };
    setConfig(nextCfg);
    onConfigChanged(nextCfg);
    try {
      const saved = await api.saveChangelogConfig(repo, nextCfg);
      setConfig(saved);
      onConfigChanged(saved);
      onNotify(
        'success',
        saved.enabled ? 'Auto Changelog enabled for this repo' : 'Auto Changelog disabled',
      );
    } catch (e) {
      setConfig(config);
      onConfigChanged(config);
      onNotify('error', e instanceof Error ? e.message : 'Failed to toggle Auto Changelog');
    }
  };

  const handleSaveRepoSettings = async () => {
    setSavingSettings(true);
    try {
      const nextCfg: RepoChangelogConfig = {
        ...config,
        preset,
        language,
        extra_repos: extraRepos,
      };
      const saved = await api.saveChangelogConfig(repo, nextCfg);
      setConfig(saved);
      onConfigChanged(saved);
      onNotify('success', 'Saved repository changelog settings');
    } catch (e) {
      onNotify('error', e instanceof Error ? e.message : 'Failed to save repo settings');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleGenerate = async (engineOverride?: ChangelogEngine) => {
    setGenerating(true);
    setFallbackReason(null);
    try {
      const res = await api.generateChangelog({
        repo,
        extra_repos: extraRepos,
        scope: buildScope(),
        preset,
        language,
        engine: engineOverride ?? engine,
        save_entry: true,
        custom_instructions: config.custom_instructions || undefined,
      });
      setActiveEntry(res.entry);
      setMarkdown(res.entry.markdown);
      setFallbackReason(res.fallback_reason ?? null);
      setEntries((prev) => [res.entry, ...prev.filter((e) => e.id !== res.entry.id)]);
      if (
        res.entry.engine !== 'offline' &&
        providerConfig &&
        res.entry.engine !== providerConfig.model
      ) {
        api
          .getChangelogProvider()
          .then((freshCfg) => onProviderConfigChanged?.(freshCfg))
          .catch(() => {});
      }
      if (res.exported_path) {
        onNotify('success', `Generated & updated ${res.exported_path}`);
      } else {
        onNotify(
          'success',
          `Generated changelog (${res.entry.engine}, ${res.entry.files_changed} files)`,
        );
      }
    } catch (e) {
      onNotify('error', e instanceof Error ? e.message : 'Failed to generate changelog');
    } finally {
      setGenerating(false);
    }
  };

  const handleExport = async () => {
    if (!markdown.trim()) return;
    setExporting(true);
    try {
      const res = await api.exportChangelog({
        repo,
        markdown,
        target_file: config.target_file || 'CHANGELOG.md',
        merge_same_day: config.merge_same_day,
        preset,
        entry_id: activeEntry?.id,
        update_checkpoint: true,
        head_sha: headSha ?? activeEntry?.head_sha ?? undefined,
      });
      onNotify(
        'success',
        `${res.merged_same_day ? 'Merged into' : 'Written to'} ${res.target_file} (${res.bytes_written} B)`,
      );
      await loadRepoChangelogData({ silent: true });
    } catch (e) {
      onNotify('error', e instanceof Error ? e.message : 'Failed to write changelog file');
    } finally {
      setExporting(false);
    }
  };

  const handleDeleteEntry = async (id: string) => {
    try {
      await api.deleteChangelogEntry(repo, id);
      setEntries((prev) => prev.filter((e) => e.id !== id));
      if (activeEntry?.id === id) {
        setActiveEntry(null);
      }
    } catch (e) {
      onNotify('error', e instanceof Error ? e.message : 'Failed to delete entry');
    }
  };

  const handleCopy = async (kind: 'md' | 'txt') => {
    if (!markdown.trim()) return;
    const text = kind === 'md' ? markdown : toPlainText(markdown);
    await navigator.clipboard?.writeText(text);
    setCopiedMode(kind);
    window.setTimeout(() => setCopiedMode(null), 1500);
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        data-testid="changelog-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-6xl h-[88vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden animate-modal-pop"
      >
        {/* Header */}
        <div className="h-12 px-4 bg-card border-b border-subtle flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="font-semibold text-sm text-primary truncate">
              Auto Changelog — {repoDisplayName}
            </span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              data-testid="changelog-auto-toggle"
              onClick={() => void handleToggleAuto()}
              title="Toggle automatic changelog generation for this repository"
              className={`h-7 px-2.5 rounded-full border text-[11px] font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                config.enabled
                  ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                  : 'bg-panel border-subtle text-muted hover:text-primary'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  config.enabled ? 'bg-emerald-400 animate-pulse' : 'bg-muted/60'
                }`}
              />
              <span>Auto: {config.enabled ? 'ON' : 'OFF'}</span>
            </button>

            {geminiReady ? (
              <button
                type="button"
                onClick={onOpenAiSettings}
                title="Configure Google Gemini API Key & Model"
                className="h-7 px-2.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 text-[11px] font-medium flex items-center gap-1.5 hover:bg-emerald-500/25 cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                <span>Gemini ({providerConfig?.model})</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenAiSettings}
                title="Configure your Google Gemini API Key in Settings"
                className="h-7 px-2.5 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-300 text-[11px] font-semibold flex items-center gap-1.5 hover:bg-amber-500/25 cursor-pointer"
              >
                <AlertTriangle className="w-3 h-3" />
                <span>Setup Gemini Key</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded hover:bg-hover text-secondary hover:text-primary cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 2-Column Studio Body */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Column: Controls & History */}
          <div className="w-[345px] bg-panel border-r border-subtle overflow-y-auto p-3.5 space-y-4 shrink-0">
            {/* Scope */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                1. Change Scope
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ['wip', 'WIP Changes'],
                    ['today', 'Today'],
                    [
                      'since_commit',
                      config.last_checkpoint_sha
                        ? `Checkpoint (${config.last_checkpoint_sha.slice(0, 7)})`
                        : 'Since Checkpoint',
                    ],
                    ['last_n_commits', 'Last N Commits'],
                    ['range', 'Range (A..B)'],
                  ] as Array<[ScopeKind, string]>
                ).map(([kind, label]) => {
                  const disabled = kind === 'since_commit' && !config.last_checkpoint_sha;
                  const active = scopeKind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      disabled={disabled}
                      onClick={() => setScopeKind(kind)}
                      className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium text-left truncate transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                        active
                          ? 'bg-card border-cyan-400/60 text-cyan-300'
                          : 'bg-canvas/50 border-subtle text-secondary hover:border-strong hover:text-primary'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {scopeKind === 'last_n_commits' && (
                <div className="flex items-center gap-1.5 pt-1">
                  {[3, 5, 10, 20].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setLastN(n)}
                      className={`flex-1 py-1 rounded-md border font-mono text-[11px] cursor-pointer ${
                        lastN === n
                          ? 'bg-card border-emerald-500/55 text-emerald-300'
                          : 'bg-canvas/40 border-subtle text-muted hover:text-primary'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              )}

              {scopeKind === 'range' && (
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  <input
                    type="text"
                    value={rangeBase}
                    onChange={(e) => setRangeBase(e.target.value)}
                    placeholder="Base (e.g. HEAD~5)"
                    className="px-2 py-1 rounded-md bg-input border border-subtle font-mono text-[11px] text-primary"
                  />
                  <input
                    type="text"
                    value={rangeHead}
                    onChange={(e) => setRangeHead(e.target.value)}
                    placeholder="Head (e.g. HEAD)"
                    className="px-2 py-1 rounded-md bg-input border border-subtle font-mono text-[11px] text-primary"
                  />
                </div>
              )}

              {(scopeKind === 'today' ||
                scopeKind === 'since_commit' ||
                scopeKind === 'last_n_commits') && (
                <label className="flex items-center gap-2 text-xs text-secondary cursor-pointer pt-0.5">
                  <input
                    type="checkbox"
                    checked={includeWip}
                    onChange={(e) => setIncludeWip(e.target.checked)}
                    className="accent-emerald-500 w-3.5 h-3.5 rounded"
                  />
                  <span>Include uncommitted WIP changes</span>
                </label>
              )}
            </div>

            {/* Combine Other Open Repos */}
            {otherRepos.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-subtle">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  2. Combine Open Repos
                </div>
                <div className="space-y-1 max-h-28 overflow-y-auto">
                  {otherRepos.map((other) => {
                    const checked = extraRepos.includes(other.path);
                    return (
                      <label
                        key={other.path}
                        className="flex items-center gap-2 px-2 py-1 rounded-md hover:bg-hover text-xs text-secondary cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setExtraRepos((prev) =>
                              e.target.checked
                                ? [...prev, other.path]
                                : prev.filter((p) => p !== other.path),
                            );
                          }}
                          className="accent-cyan-500 w-3.5 h-3.5 rounded shrink-0"
                        />
                        <span className="truncate font-medium text-primary">
                          {other.alias || other.name}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Format Preset, Language & Engine */}
            <div className="space-y-2.5 pt-2 border-t border-subtle">
              <div className="space-y-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Format Preset
                </span>
                <select
                  value={preset}
                  onChange={(e) => setPreset(e.target.value as ChangelogPreset)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
                >
                  <option value="fairvalue">Fair Value (User-Facing)</option>
                  <option value="team_update">Team Update (Zalo/Slack)</option>
                  <option value="keep_a_changelog">Keep a Changelog</option>
                  <option value="pr_description">PR / Merge Request</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                    Language
                  </span>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value as ChangelogLanguage)}
                    className="w-full px-2 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
                  >
                    <option value="vi">Tiếng Việt</option>
                    <option value="en">English</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                    Engine
                  </span>
                  <select
                    value={engine}
                    onChange={(e) => setEngine(e.target.value as ChangelogEngine)}
                    className="w-full px-2 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
                  >
                    <option value="auto">Auto (Gemini)</option>
                    <option value="gemini">Gemini Only</option>
                    <option value="offline">Offline Local</option>
                  </select>
                </div>
              </div>

              <button
                type="button"
                data-testid="changelog-generate-btn"
                disabled={generating || loadingInit}
                onClick={() => void handleGenerate()}
                className="w-full h-9 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <Sparkles className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
                <span>{generating ? 'Analyzing Git Diffs...' : 'Generate Changelog'}</span>
              </button>
            </div>

            {/* Collapsible Repo Auto-Changelog Settings */}
            <div className="pt-2 border-t border-subtle">
              <button
                type="button"
                onClick={() => setSettingsOpen((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-semibold text-secondary hover:text-primary cursor-pointer py-1"
              >
                <span>Auto-Changelog Repo Settings</span>
                {settingsOpen ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>
              {settingsOpen && (
                <div className="mt-2 space-y-2.5 p-2.5 rounded-lg bg-canvas/60 border border-subtle text-xs">
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex items-center gap-1.5 text-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={config.auto_on_commit}
                        onChange={(e) =>
                          setConfig({ ...config, auto_on_commit: e.target.checked })
                        }
                        className="accent-emerald-500 w-3.5 h-3.5"
                      />
                      <span>Auto on Commit</span>
                    </label>
                    <label className="flex items-center gap-1.5 text-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={config.auto_on_push}
                        onChange={(e) =>
                          setConfig({ ...config, auto_on_push: e.target.checked })
                        }
                        className="accent-emerald-500 w-3.5 h-3.5"
                      />
                      <span>Auto on Push</span>
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="text-[11px] text-muted">Target file</span>
                    <input
                      type="text"
                      value={config.target_file}
                      onChange={(e) => setConfig({ ...config, target_file: e.target.value })}
                      placeholder="CHANGELOG.md"
                      className="w-full px-2 py-1 rounded bg-input border border-subtle font-mono text-[11px] text-primary"
                    />
                  </label>

                  <label className="flex items-center gap-2 text-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.merge_same_day}
                      onChange={(e) =>
                        setConfig({ ...config, merge_same_day: e.target.checked })
                      }
                      className="accent-emerald-500 w-3.5 h-3.5"
                    />
                    <span>Merge same-day section</span>
                  </label>

                  <label className="flex items-center gap-2 text-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.auto_write_file}
                      onChange={(e) =>
                        setConfig({ ...config, auto_write_file: e.target.checked })
                      }
                      className="accent-emerald-500 w-3.5 h-3.5"
                    />
                    <span>Auto-write to target file</span>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] text-muted">Custom instructions</span>
                    <textarea
                      rows={2}
                      value={config.custom_instructions}
                      onChange={(e) =>
                        setConfig({ ...config, custom_instructions: e.target.value })
                      }
                      placeholder="e.g. Viết ngắn gọn cho người dùng kế toán..."
                      className="w-full px-2 py-1 rounded bg-input border border-subtle text-[11px] text-primary resize-none"
                    />
                  </label>

                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={() => void handleSaveRepoSettings()}
                    className="w-full py-1.5 rounded-md bg-card border border-subtle hover:border-strong text-primary font-medium text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3 h-3 text-cyan-400" />
                    <span>{savingSettings ? 'Saving...' : 'Save Repo Settings'}</span>
                  </button>
                </div>
              )}
            </div>

            {/* History List */}
            <div className="pt-2 border-t border-subtle space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted">
                <span className="flex items-center gap-1">
                  <History className="w-3 h-3" /> History ({entries.length})
                </span>
              </div>
              {entries.length === 0 ? (
                <div className="text-[11px] text-muted py-2">
                  No changelog entries saved yet.
                </div>
              ) : (
                <div className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5">
                  {entries.map((entry) => {
                    const selected = activeEntry?.id === entry.id;
                    return (
                      <div
                        key={entry.id}
                        onClick={() => {
                          setActiveEntry(entry);
                          setMarkdown(entry.markdown);
                          setFallbackReason(null);
                        }}
                        className={`p-2 rounded-lg border text-xs cursor-pointer transition group ${
                          selected
                            ? 'bg-card border-cyan-400/55'
                            : 'bg-canvas/40 border-subtle hover:border-strong'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-medium text-primary truncate">
                            {entry.title || entry.scope_label}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteEntry(entry.id);
                            }}
                            title="Delete entry"
                            className="p-0.5 rounded opacity-40 group-hover:opacity-100 hover:bg-hover text-muted hover:text-rose-400 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[10px] text-muted font-mono">
                          <span className="px-1 py-px rounded bg-panel border border-subtle text-cyan-300">
                            {entry.engine}
                          </span>
                          <span className="truncate">{entry.scope_label}</span>
                          <span>• {entry.files_changed}f</span>
                          <span className="ml-auto shrink-0">
                            {formatRelativeTime(entry.created_at)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Preview / Markdown Editor & Export */}
          <div className="flex-1 min-w-0 bg-canvas flex flex-col overflow-hidden">
            {/* Metadata & Mode Bar */}
            <div className="px-4 py-2.5 bg-panel/60 border-b border-subtle flex items-center justify-between gap-2 flex-wrap shrink-0">
              <div className="flex items-center gap-2 flex-wrap text-xs">
                {activeEntry ? (
                  <>
                    <span className="px-2 py-0.5 rounded-full bg-card border border-subtle font-mono text-[11px] text-cyan-300">
                      {activeEntry.engine}
                    </span>
                    <span className="font-mono text-[11px] text-secondary">
                      {activeEntry.files_changed} files
                    </span>
                    <span className="font-mono text-[11px] text-emerald-300">
                      +{activeEntry.additions}
                    </span>
                    <span className="font-mono text-[11px] text-rose-300">
                      -{activeEntry.deletions}
                    </span>
                    {activeEntry.redacted_secrets > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 text-[11px] font-medium">
                        <ShieldCheck className="w-3 h-3" />
                        {activeEntry.redacted_secrets} secrets redacted
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-muted">
                    Choose a scope and click Generate Changelog
                  </span>
                )}
              </div>

              <div className="flex rounded-lg bg-input border border-subtle p-0.5 text-xs shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode('preview')}
                  className={`px-2.5 py-1 rounded-md flex items-center gap-1.5 cursor-pointer ${
                    viewMode === 'preview'
                      ? 'bg-card text-primary font-medium'
                      : 'text-muted hover:text-primary'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  Preview
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('edit')}
                  className={`px-2.5 py-1 rounded-md flex items-center gap-1.5 cursor-pointer ${
                    viewMode === 'edit'
                      ? 'bg-card text-primary font-medium'
                      : 'text-muted hover:text-primary'
                  }`}
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Edit Markdown
                </button>
              </div>
            </div>

            {fallbackReason && (
              <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-400/30 text-xs text-amber-300 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate" title={fallbackReason}>
                    Gemini fell back to offline mode: {fallbackReason}
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="changelog-retry-gemini-btn"
                  disabled={generating}
                  onClick={() =>
                    void handleGenerate(providerConfig?.has_api_key ? 'gemini' : 'auto')
                  }
                  className="px-2.5 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-45 border border-amber-400/40 text-amber-200 font-semibold text-[11px] shrink-0 cursor-pointer transition"
                >
                  {generating ? 'Retrying...' : 'Retry with Gemini'}
                </button>
              </div>
            )}

            {/* Editor / Preview Content */}
            <div className="flex-1 min-h-0 overflow-y-auto p-5">
              {!markdown ? (
                <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-2 text-muted">
                  <FileText className="w-8 h-8 text-emerald-400/70" />
                  <p className="text-sm font-medium text-secondary">
                    Diff-Aware Changelog Generator
                  </p>
                  <p className="text-xs leading-relaxed">
                    Reads real code diffs (even when commit messages are just &quot;update&quot;),
                    automatically scrubs secrets before calling Gemini, and merges cleanly into{' '}
                    <code className="font-mono text-cyan-300">{config.target_file}</code>.
                  </p>
                </div>
              ) : viewMode === 'edit' ? (
                <textarea
                  value={markdown}
                  onChange={(e) => setMarkdown(e.target.value)}
                  className="w-full h-full min-h-[360px] p-3.5 rounded-lg bg-input border border-subtle focus:border-cyan-500/60 focus:outline-none font-mono text-xs text-primary leading-relaxed resize-none"
                />
              ) : (
                <div className="p-4 rounded-xl bg-panel/60 border border-subtle">
                  <MarkdownPreview markdown={markdown} />
                </div>
              )}
            </div>

            {/* Action Bar */}
            <div className="px-4 py-2.5 bg-panel border-t border-subtle flex items-center justify-between gap-2 flex-wrap shrink-0">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!markdown.trim()}
                  onClick={() => void handleCopy('md')}
                  className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong disabled:opacity-40 text-xs font-medium text-primary flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedMode === 'md' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-cyan-400" />
                  )}
                  <span>{copiedMode === 'md' ? 'Copied MD' : 'Copy Markdown'}</span>
                </button>

                <button
                  type="button"
                  disabled={!markdown.trim()}
                  onClick={() => void handleCopy('txt')}
                  className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong disabled:opacity-40 text-xs font-medium text-secondary hover:text-primary flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedMode === 'txt' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedMode === 'txt' ? 'Copied Text' : 'Copy Plain Text'}</span>
                </button>
              </div>

              <button
                type="button"
                data-testid="changelog-export-btn"
                disabled={!markdown.trim() || exporting}
                onClick={() => void handleExport()}
                className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs flex items-center gap-1.5 transition cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>
                  {exporting
                    ? 'Writing...'
                    : `Write to ${config.target_file || 'CHANGELOG.md'}`}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
