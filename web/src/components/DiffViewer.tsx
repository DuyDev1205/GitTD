import { useEffect, useState } from 'react';
import { Columns2, FileCode2, History, Minus, Plus, Rows3, X } from 'lucide-react';
import { api } from '../api/client';
import type { BlameResponse, DiffResponse } from '../types/api';
import { formatRelativeTime } from '../utils/format';

interface DiffViewerProps {
  repo: string;
  target: { path: string; staged: boolean; commit?: string };
  onClose: () => void;
  onStagePatch: (patch: string, unstage: boolean) => Promise<void>;
}

export function DiffViewer({ repo, target, onClose, onStagePatch }: DiffViewerProps) {
  const [tab, setTab] = useState<'diff' | 'blame'>('diff');
  const [layout, setLayout] = useState<'unified' | 'split'>('unified');
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [blame, setBlame] = useState<BlameResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = async () => {
    setLoading(true);
    try {
      const d = await api.getDiff(repo, target.path, target.staged, target.commit);
      setDiff(d);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, target.path, target.staged, target.commit]);

  useEffect(() => {
    if (tab === 'blame' && !blame) {
      api.getBlame(repo, target.path, target.commit || 'HEAD').then(setBlame).catch(() => {});
    }
  }, [tab, blame, repo, target.path, target.commit]);

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-6xl h-[86vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden">
        {/* Top Bar */}
        <div className="h-11 px-4 bg-card border-b border-subtle flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileCode2 className="w-4 h-4 text-cyan-400 shrink-0" />
            <span className="font-mono text-xs font-semibold text-primary truncate">{target.path}</span>
            <span className="text-[10px] px-2 py-0.5 rounded bg-panel border border-subtle text-secondary font-mono shrink-0">
              {target.commit ? target.commit.slice(0, 7) : target.staged ? 'STAGED' : 'WORKING TREE'}
            </span>
            {diff && (
              <span className="text-[11px] font-mono shrink-0">
                <span className="text-emerald-400">+{diff.additions}</span>{' '}
                <span className="text-rose-400">-{diff.deletions}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex rounded-md bg-canvas border border-subtle p-0.5">
              <button
                type="button"
                onClick={() => setTab('diff')}
                className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                  tab === 'diff' ? 'bg-card text-primary' : 'text-secondary hover:text-primary'
                }`}
              >
                Diff
              </button>
              <button
                type="button"
                onClick={() => setTab('blame')}
                className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1 cursor-pointer ${
                  tab === 'blame' ? 'bg-card text-primary' : 'text-secondary hover:text-primary'
                }`}
              >
                <History className="w-3 h-3" />
                Blame
              </button>
            </div>

            {tab === 'diff' && (
              <div className="flex rounded-md bg-canvas border border-subtle p-0.5">
                <button
                  type="button"
                  onClick={() => setLayout('unified')}
                  title="Unified Diff"
                  className={`px-2 py-1 rounded text-xs flex items-center gap-1 cursor-pointer ${
                    layout === 'unified' ? 'bg-card text-cyan-300' : 'text-secondary hover:text-primary'
                  }`}
                >
                  <Rows3 className="w-3.5 h-3.5" />
                  Unified
                </button>
                <button
                  type="button"
                  onClick={() => setLayout('split')}
                  title="Side-by-Side Split Diff"
                  className={`px-2 py-1 rounded text-xs flex items-center gap-1 cursor-pointer ${
                    layout === 'split' ? 'bg-card text-cyan-300' : 'text-secondary hover:text-primary'
                  }`}
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  Split
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md hover:bg-hover text-secondary hover:text-primary cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-auto bg-canvas font-mono text-[12px]">
          {loading ? (
            <div className="p-8 text-center text-muted">Loading {tab}...</div>
          ) : tab === 'blame' ? (
            <table className="w-full border-collapse">
              <tbody>
                {(blame?.lines ?? []).map((line) => (
                  <tr key={line.line_no} className="border-b border-subtle/30 hover:bg-hover/40">
                    <td className="w-20 px-2.5 py-0.5 text-cyan-400 border-r border-subtle/60 select-none">
                      {line.short_sha}
                    </td>
                    <td className="w-36 px-2.5 py-0.5 text-secondary truncate max-w-[140px] border-r border-subtle/60">
                      {line.author}
                    </td>
                    <td className="w-20 px-2 py-0.5 text-muted text-[11px] border-r border-subtle/60">
                      {formatRelativeTime(line.date)}
                    </td>
                    <td className="w-12 px-2 py-0.5 text-right text-muted select-none border-r border-subtle/60">
                      {line.line_no}
                    </td>
                    <td className="px-3 py-0.5 text-primary whitespace-pre">{line.content}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : diff?.is_binary ? (
            <div className="p-10 text-center text-secondary">Binary file diff is not displayed.</div>
          ) : (diff?.hunks ?? []).length === 0 ? (
            <div className="p-10 text-center text-muted">No changes in this diff view.</div>
          ) : (
            <div className="divide-y divide-subtle">
              {diff!.hunks.map((hunk, hIdx) => (
                <div key={hIdx}>
                  <div className="px-4 py-1.5 bg-card/80 border-b border-subtle flex items-center justify-between text-[11px] text-cyan-300 sticky top-0 z-10">
                    <span>{hunk.header}</span>
                    {!target.commit && (
                      <button
                        type="button"
                        onClick={async () => {
                          await onStagePatch(hunk.patch, target.staged);
                          await loadData();
                        }}
                        className={`px-2 py-0.5 rounded border text-[11px] font-sans font-semibold flex items-center gap-1 cursor-pointer ${
                          target.staged
                            ? 'bg-panel border-subtle text-rose-300 hover:border-rose-500/50'
                            : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                        }`}
                      >
                        {target.staged ? <Minus className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                        {target.staged ? 'Unstage Hunk' : 'Stage Hunk'}
                      </button>
                    )}
                  </div>

                  {layout === 'unified' ? (
                    <table className="w-full border-collapse">
                      <tbody>
                        {hunk.lines.map((line, lIdx) => {
                          const bg =
                            line.kind === 'add'
                              ? 'bg-[var(--diff-add-bg)]'
                              : line.kind === 'del'
                                ? 'bg-[var(--diff-del-bg)]'
                                : '';
                          const gutter =
                            line.kind === 'add'
                              ? 'bg-[var(--diff-add-gutter)] text-emerald-300'
                              : line.kind === 'del'
                                ? 'bg-[var(--diff-del-gutter)] text-rose-300'
                                : 'text-muted';
                          return (
                            <tr key={lIdx} className={bg}>
                              <td className={`w-12 px-2 py-0.5 text-right select-none border-r border-subtle/50 ${gutter}`}>
                                {line.old_line ?? ''}
                              </td>
                              <td className={`w-12 px-2 py-0.5 text-right select-none border-r border-subtle/50 ${gutter}`}>
                                {line.new_line ?? ''}
                              </td>
                              <td className="w-6 text-center select-none font-bold">
                                <span
                                  className={
                                    line.kind === 'add'
                                      ? 'text-emerald-400'
                                      : line.kind === 'del'
                                        ? 'text-rose-400'
                                        : 'text-muted'
                                  }
                                >
                                  {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                                </span>
                              </td>
                              <td className="px-2 py-0.5 whitespace-pre text-primary">{line.content}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ) : (
                    <SplitHunkTable lines={hunk.lines} />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SplitHunkTable({ lines }: { lines: DiffResponse['hunks'][number]['lines'] }) {
  const left = lines.filter((l) => l.kind !== 'add');
  const right = lines.filter((l) => l.kind !== 'del');
  const rows = Math.max(left.length, right.length);

  return (
    <table className="w-full border-collapse table-fixed">
      <tbody>
        {Array.from({ length: rows }).map((_, idx) => {
          const l = left[idx];
          const r = right[idx];
          return (
            <tr key={idx} className="border-b border-subtle/20">
              <td className="w-12 px-2 py-0.5 text-right text-muted select-none border-r border-subtle/50">
                {l?.old_line ?? ''}
              </td>
              <td
                className={`w-1/2 px-2 py-0.5 whitespace-pre overflow-x-hidden text-ellipsis border-r border-subtle ${
                  l?.kind === 'del' ? 'bg-[var(--diff-del-bg)] text-rose-200' : 'text-primary'
                }`}
              >
                {l ? l.content : ''}
              </td>
              <td className="w-12 px-2 py-0.5 text-right text-muted select-none border-r border-subtle/50">
                {r?.new_line ?? ''}
              </td>
              <td
                className={`w-1/2 px-2 py-0.5 whitespace-pre overflow-x-hidden text-ellipsis ${
                  r?.kind === 'add' ? 'bg-[var(--diff-add-bg)] text-emerald-200' : 'text-primary'
                }`}
              >
                {r ? r.content : ''}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
