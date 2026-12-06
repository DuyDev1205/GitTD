import { useEffect, useMemo, useState } from 'react';
import { Columns2, Copy, FileCode2, History, Minus, Plus, Rows3, X } from 'lucide-react';
import { api } from '../api/client';
import type { BlameResponse, DiffLine, DiffResponse } from '../types/api';
import { formatRelativeTime } from '../utils/format';

interface DiffViewerProps {
  repo: string;
  target: { path: string; staged: boolean; commit?: string };
  onClose: () => void;
  onStagePatch: (patch: string, unstage: boolean) => Promise<void>;
}

interface WordSpan {
  text: string;
  changed: boolean;
}

/**
 * Computes token-level inline diff highlight spans between an adjacent deleted and added line.
 */
function computeInlineWordDiff(
  oldText: string,
  newText: string,
): { oldSpans: WordSpan[]; newSpans: WordSpan[] } {
  if (oldText === newText) {
    return {
      oldSpans: [{ text: oldText, changed: false }],
      newSpans: [{ text: newText, changed: false }],
    };
  }
  let prefix = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (prefix < minLen && oldText[prefix] === newText[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldMid = oldText.slice(prefix, oldText.length - suffix);
  const newMid = newText.slice(prefix, newText.length - suffix);

  const oldSpans: WordSpan[] = [];
  if (prefix > 0) oldSpans.push({ text: oldText.slice(0, prefix), changed: false });
  if (oldMid.length > 0) oldSpans.push({ text: oldMid, changed: true });
  if (suffix > 0) oldSpans.push({ text: oldText.slice(oldText.length - suffix), changed: false });

  const newSpans: WordSpan[] = [];
  if (prefix > 0) newSpans.push({ text: newText.slice(0, prefix), changed: false });
  if (newMid.length > 0) newSpans.push({ text: newMid, changed: true });
  if (suffix > 0) newSpans.push({ text: newText.slice(newText.length - suffix), changed: false });

  return { oldSpans, newSpans };
}

function buildPairedHighlights(lines: DiffLine[]): Map<number, WordSpan[]> {
  const highlights = new Map<number, WordSpan[]>();
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind === 'del') {
      const delStart = i;
      while (i < lines.length && lines[i].kind === 'del') i += 1;
      const addStart = i;
      while (i < lines.length && lines[i].kind === 'add') i += 1;
      const delCount = addStart - delStart;
      const addCount = i - addStart;
      const pairs = Math.min(delCount, addCount);
      for (let p = 0; p < pairs; p += 1) {
        const { oldSpans, newSpans } = computeInlineWordDiff(
          lines[delStart + p].content,
          lines[addStart + p].content,
        );
        highlights.set(delStart + p, oldSpans);
        highlights.set(addStart + p, newSpans);
      }
    } else {
      i += 1;
    }
  }
  return highlights;
}

export function DiffViewer({ repo, target, onClose, onStagePatch }: DiffViewerProps) {
  const [tab, setTab] = useState<'diff' | 'blame'>('diff');
  const [layout, setLayout] = useState<'unified' | 'split'>(() =>
    localStorage.getItem('gittd_diff_layout') === 'split' ? 'split' : 'unified',
  );
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [blame, setBlame] = useState<BlameResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [copiedPath, setCopiedPath] = useState(false);

  const changeLayout = (next: 'unified' | 'split') => {
    setLayout(next);
    localStorage.setItem('gittd_diff_layout', next);
    api.saveUiPrefs({ diffLayout: next }).catch(() => {});
  };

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
    setBlame(null);
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, target.path, target.staged, target.commit]);

  useEffect(() => {
    if (tab === 'blame' && !blame) {
      api.getBlame(repo, target.path, target.commit || 'HEAD').then(setBlame).catch(() => {});
    }
  }, [tab, blame, repo, target.path, target.commit]);

  const hunkHighlights = useMemo(
    () => (diff?.hunks ?? []).map((h) => buildPairedHighlights(h.lines)),
    [diff],
  );

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-6xl h-[86vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden animate-modal-pop">
        {/* Top Bar */}
        <div className="h-11 px-4 bg-card border-b border-subtle flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileCode2 className="w-4 h-4 text-cyan-400 shrink-0" />
            <span className="font-mono text-xs font-semibold text-primary truncate">{target.path}</span>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(target.path);
                setCopiedPath(true);
                setTimeout(() => setCopiedPath(false), 1500);
              }}
              title="Copy file path"
              className="p-1 rounded hover:bg-hover text-muted hover:text-primary cursor-pointer"
            >
              <Copy className="w-3 h-3" />
            </button>
            {copiedPath && <span className="text-[10px] text-emerald-300">Copied</span>}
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
                  data-testid="diff-layout-unified"
                  onClick={() => changeLayout('unified')}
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
                  data-testid="diff-layout-split"
                  onClick={() => changeLayout('split')}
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
                  <tr key={line.line_no} className="border-b border-subtle hover:bg-hover">
                    <td className="w-20 px-2.5 py-0.5 text-cyan-400 border-r border-subtle select-none">
                      {line.short_sha}
                    </td>
                    <td className="w-36 px-2.5 py-0.5 text-secondary truncate max-w-[140px] border-r border-subtle">
                      {line.author}
                    </td>
                    <td className="w-20 px-2 py-0.5 text-muted text-[11px] border-r border-subtle">
                      {formatRelativeTime(line.date)}
                    </td>
                    <td className="w-12 px-2 py-0.5 text-right text-muted select-none border-r border-subtle">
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
            <div className="p-10 text-center text-muted">
              {diff?.summary_note || 'No changes in this diff view.'}
            </div>
          ) : (
            <div className="divide-y divide-subtle">
              {diff!.hunks.map((hunk, hIdx) => {
                const lineHighlights = hunkHighlights[hIdx];
                return (
                  <div key={hIdx}>
                    <div className="px-4 py-1.5 bg-card/85 border-b border-subtle flex items-center justify-between text-[11px] text-cyan-300 sticky top-0 z-10">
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
                            const gutterAccent =
                              line.kind === 'add'
                                ? 'border-l-[3px] border-l-emerald-400 bg-[var(--diff-add-gutter)] text-emerald-300'
                                : line.kind === 'del'
                                  ? 'border-l-[3px] border-l-rose-400 bg-[var(--diff-del-gutter)] text-rose-300'
                                  : 'border-l-[3px] border-l-transparent text-muted';
                            const spans = lineHighlights?.get(lIdx);

                            return (
                              <tr key={lIdx} className={bg}>
                                <td
                                  className={`w-12 px-2 py-0.5 text-right select-none border-r border-subtle ${gutterAccent}`}
                                >
                                  {line.old_line ?? ''}
                                </td>
                                <td className="w-12 px-2 py-0.5 text-right select-none border-r border-subtle text-muted">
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
                                <td className="px-2 py-0.5 whitespace-pre text-primary">
                                  {spans ? (
                                    spans.map((sp, sIdx) => (
                                      <span
                                        key={sIdx}
                                        className={
                                          sp.changed
                                            ? line.kind === 'add'
                                              ? 'bg-emerald-500/30 rounded-[2px] px-[1px]'
                                              : 'bg-rose-500/30 rounded-[2px] px-[1px]'
                                            : undefined
                                        }
                                      >
                                        {sp.text}
                                      </span>
                                    ))
                                  ) : (
                                    line.content
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : (
                      <SplitHunkTable lines={hunk.lines} highlights={lineHighlights} />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SplitHunkTable({
  lines,
  highlights,
}: {
  lines: DiffLine[];
  highlights?: Map<number, WordSpan[]>;
}) {
  const pairedRows = useMemo(() => {
    const indexed = lines.map((line, idx) => ({ line, idx }));
    const rows: Array<{
      left: { line: DiffLine; idx: number } | null;
      right: { line: DiffLine; idx: number } | null;
    }> = [];
    let i = 0;
    while (i < indexed.length) {
      const cur = indexed[i];
      if (cur.line.kind === 'context') {
        rows.push({ left: cur, right: cur });
        i += 1;
      } else {
        const dels: Array<{ line: DiffLine; idx: number }> = [];
        const adds: Array<{ line: DiffLine; idx: number }> = [];
        while (i < indexed.length && indexed[i].line.kind === 'del') {
          dels.push(indexed[i]);
          i += 1;
        }
        while (i < indexed.length && indexed[i].line.kind === 'add') {
          adds.push(indexed[i]);
          i += 1;
        }
        const blockLen = Math.max(dels.length, adds.length);
        for (let k = 0; k < blockLen; k += 1) {
          rows.push({
            left: dels[k] ?? null,
            right: adds[k] ?? null,
          });
        }
      }
    }
    return rows;
  }, [lines]);

  return (
    <table className="w-full border-collapse table-fixed">
      <tbody>
        {pairedRows.map((row, rowIdx) => {
          const lItem = row.left;
          const rItem = row.right;
          const lSpans = lItem ? highlights?.get(lItem.idx) : undefined;
          const rSpans = rItem ? highlights?.get(rItem.idx) : undefined;

          return (
            <tr key={rowIdx} className="border-b border-subtle">
              <td
                className={`w-12 px-2 py-0.5 text-right select-none border-r border-subtle ${
                  lItem?.line.kind === 'del'
                    ? 'border-l-[3px] border-l-rose-400 text-rose-300'
                    : lItem
                      ? 'border-l-[3px] border-l-transparent text-muted'
                      : 'border-l-[3px] border-l-transparent bg-panel/35 text-muted'
                }`}
              >
                {lItem?.line.old_line ?? ''}
              </td>
              <td
                className={`w-1/2 px-2 py-0.5 whitespace-pre overflow-x-hidden text-ellipsis border-r border-subtle ${
                  lItem?.line.kind === 'del'
                    ? 'bg-[var(--diff-del-bg)] text-rose-200'
                    : lItem
                      ? 'text-primary'
                      : 'bg-panel/35'
                }`}
              >
                {lSpans
                  ? lSpans.map((sp, i) => (
                      <span key={i} className={sp.changed ? 'bg-rose-500/30 rounded-[2px]' : undefined}>
                        {sp.text}
                      </span>
                    ))
                  : (lItem?.line.content ?? '')}
              </td>
              <td
                className={`w-12 px-2 py-0.5 text-right select-none border-r border-subtle ${
                  rItem?.line.kind === 'add'
                    ? 'border-l-[3px] border-l-emerald-400 text-emerald-300'
                    : rItem
                      ? 'border-l-[3px] border-l-transparent text-muted'
                      : 'border-l-[3px] border-l-transparent bg-panel/35 text-muted'
                }`}
              >
                {rItem?.line.new_line ?? ''}
              </td>
              <td
                className={`w-1/2 px-2 py-0.5 whitespace-pre overflow-x-hidden text-ellipsis ${
                  rItem?.line.kind === 'add'
                    ? 'bg-[var(--diff-add-bg)] text-emerald-200'
                    : rItem
                      ? 'text-primary'
                      : 'bg-panel/35'
                }`}
              >
                {rSpans
                  ? rSpans.map((sp, i) => (
                      <span key={i} className={sp.changed ? 'bg-emerald-500/30 rounded-[2px]' : undefined}>
                        {sp.text}
                      </span>
                    ))
                  : (rItem?.line.content ?? '')}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
