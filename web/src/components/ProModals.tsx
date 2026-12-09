import { useEffect, useState } from 'react';
import { ArrowLeftRight, GitCompare, History, Keyboard, X } from 'lucide-react';
import { api } from '../api/client';
import type { CompareResponse, FileHistoryResponse } from '../types/api';
import { basename, dirname, formatRelativeTime } from '../utils/format';
import { DiffStatBar, FileStatusIcon } from './DiffStatBar';

export function CompareModal({
  repo,
  initialBase,
  initialHead,
  onClose,
  onOpenDiff,
}: {
  repo: string;
  initialBase: string;
  initialHead: string;
  onClose: () => void;
  onOpenDiff: (opts: { path: string; staged: boolean; commit?: string }) => void;
}) {
  const [base, setBase] = useState(initialBase);
  const [head, setHead] = useState(initialHead);
  const [data, setData] = useState<CompareResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async (b: string, h: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.compareRevisions(repo, b, h);
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to compare revisions');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(base, head);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo]);

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[84vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden animate-modal-pop">
        <div className="h-11 px-4 bg-card border-b border-subtle flex items-center justify-between">
          <div className="flex items-center gap-2">
            <GitCompare className="w-4 h-4 text-cyan-400" />
            <span className="font-semibold text-sm text-primary">Compare Revisions</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-hover text-secondary cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3.5 border-b border-subtle bg-canvas flex items-center gap-2 flex-wrap">
          <input
            type="text"
            value={base}
            onChange={(e) => setBase(e.target.value)}
            placeholder="Base SHA / branch"
            className="flex-1 min-w-[140px] h-8 px-2.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
          />
          <button
            type="button"
            title="Swap base and head"
            onClick={() => {
              setBase(head);
              setHead(base);
              load(head, base);
            }}
            className="h-8 px-2 rounded-md bg-card border border-subtle hover:border-strong text-secondary hover:text-primary cursor-pointer"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
          </button>
          <input
            type="text"
            value={head}
            onChange={(e) => setHead(e.target.value)}
            placeholder="Head SHA / branch"
            className="flex-1 min-w-[140px] h-8 px-2.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
          />
          <button
            type="button"
            onClick={() => load(base.trim(), head.trim())}
            className="h-8 px-3.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            Compare
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 bg-canvas space-y-3">
          {loading ? (
            <div className="py-12 text-center text-xs text-muted">Comparing revisions...</div>
          ) : error ? (
            <div className="p-3 rounded-lg bg-rose-500/12 border border-rose-500/40 text-xs text-rose-300">
              {error}
            </div>
          ) : data ? (
            <>
              <div className="flex items-center justify-between px-1 text-xs">
                <span className="text-secondary">
                  {data.files.length} changed file{data.files.length === 1 ? '' : 's'} between{' '}
                  <code className="font-mono text-cyan-300">{data.base.slice(0, 12)}</code> and{' '}
                  <code className="font-mono text-emerald-300">{data.head.slice(0, 12)}</code>
                </span>
                <DiffStatBar
                  additions={data.total_additions}
                  deletions={data.total_deletions}
                />
              </div>

              <div className="rounded-xl bg-panel border border-subtle divide-y divide-subtle overflow-hidden">
                {data.files.map((f) => (
                  <div
                    key={f.path}
                    onClick={() => onOpenDiff({ path: f.path, staged: false, commit: data.head })}
                    className="px-3 py-2 flex items-center justify-between gap-3 hover:bg-hover cursor-pointer transition"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileStatusIcon status={f.status} />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-primary truncate">
                          {basename(f.path)}
                        </div>
                        {dirname(f.path) && (
                          <div className="text-[10px] font-mono text-muted truncate">
                            {dirname(f.path)}
                          </div>
                        )}
                      </div>
                    </div>
                    <DiffStatBar additions={f.additions} deletions={f.deletions} />
                  </div>
                ))}
                {data.files.length === 0 && (
                  <div className="py-8 text-center text-xs text-muted">
                    No differences between these revisions.
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function FileHistoryModal({
  repo,
  path,
  onClose,
  onOpenDiff,
}: {
  repo: string;
  path: string;
  onClose: () => void;
  onOpenDiff: (opts: { path: string; staged: boolean; commit?: string }) => void;
}) {
  const [data, setData] = useState<FileHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    api
      .getFileHistory(repo, path, 100)
      .then(setData)
      .finally(() => setLoading(false));
  }, [repo, path]);

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[82vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden animate-modal-pop">
        <div className="h-11 px-4 bg-card border-b border-subtle flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <History className="w-4 h-4 text-cyan-400 shrink-0" />
            <span className="font-semibold text-sm text-primary shrink-0">File History</span>
            <span className="font-mono text-xs text-cyan-300 truncate">{path}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-hover text-secondary cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto bg-canvas divide-y divide-subtle">
          {loading ? (
            <div className="py-12 text-center text-xs text-muted">Loading file history...</div>
          ) : (data?.commits ?? []).length === 0 ? (
            <div className="py-12 text-center text-xs text-muted">No commits found for this file.</div>
          ) : (
            data!.commits.map((c) => (
              <div
                key={c.sha}
                onClick={() => onOpenDiff({ path, staged: false, commit: c.sha })}
                className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-hover cursor-pointer transition"
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-primary truncate">{c.summary}</div>
                  <div className="text-[11px] text-muted mt-0.5">
                    {c.author_name} · {formatRelativeTime(c.author_date)}
                  </div>
                </div>
                <span className="font-mono text-[11px] text-cyan-300 shrink-0">
                  {c.short_sha}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

const SHORTCUTS: Array<{ keys: string; desc: string }> = [
  { keys: 'Ctrl + , / ⌘,', desc: 'Open Settings & Git Config' },
  { keys: 'Ctrl + 1..9', desc: 'Switch to Repository Tab 1–9' },
  { keys: 'Ctrl + K / ⌘K', desc: 'Open Command Palette' },
  { keys: 'Ctrl + `', desc: 'Toggle Integrated Terminal' },
  { keys: 'Ctrl + Shift + `', desc: 'New Integrated Terminal Tab' },
  { keys: 'Ctrl + B', desc: 'Toggle Left Refs Sidebar' },
  { keys: 'Ctrl + J', desc: 'Toggle Right Commit / WIP Inspector' },
  { keys: 'Ctrl + Z', desc: 'Undo last Git action' },
  { keys: 'Ctrl + Shift + Z', desc: 'Redo last Git action' },
  { keys: '?', desc: 'Show Keyboard Shortcuts' },
  { keys: 'Esc', desc: 'Close active popover / modal' },
];

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl bg-panel border border-strong shadow-elevated overflow-hidden animate-modal-pop"
      >
        <div className="h-11 px-4 bg-card border-b border-subtle flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-cyan-400" />
            <span className="font-semibold text-sm text-primary">Keyboard Shortcuts</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-hover text-secondary cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-3 bg-canvas divide-y divide-subtle">
          {SHORTCUTS.map((s) => (
            <div key={s.keys} className="py-2.5 px-1 flex items-center justify-between gap-3 text-xs">
              <span className="text-secondary">{s.desc}</span>
              <kbd className="px-2 py-0.5 rounded bg-card border border-subtle font-mono text-[11px] text-primary">
                {s.keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
