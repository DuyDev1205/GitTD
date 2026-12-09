import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Columns2,
  Copy,
  FileCode2,
  History,
  Minus,
  Plus,
  RotateCcw,
  Rows3,
  WrapText,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { BlameResponse, DiffLine, DiffResponse } from '../types/api';
import { basename, dirname, formatRelativeTime } from '../utils/format';

interface DiffViewerProps {
  repo: string;
  target: { path: string; staged: boolean; commit?: string };
  inline?: boolean;
  refreshNonce?: number;
  onClose: () => void;
  onStagePatch: (patch: string, unstage: boolean) => Promise<void>;
  onStageFile?: (path: string) => Promise<void>;
  onUnstageFile?: (path: string) => Promise<void>;
  onDiscardFile?: (path: string) => Promise<void>;
  onOpenFileHistory?: (path: string) => void;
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

interface PairedDiffRow {
  left: { line: DiffLine; idx: number } | null;
  right: { line: DiffLine; idx: number } | null;
}

function pairHunkLines(lines: DiffLine[]): PairedDiffRow[] {
  const indexed = lines.map((line, idx) => ({ line, idx }));
  const rows: PairedDiffRow[] = [];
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
}

export function DiffViewer({
  repo,
  target,
  inline = false,
  refreshNonce,
  onClose,
  onStagePatch,
  onStageFile,
  onUnstageFile,
  onDiscardFile,
  onOpenFileHistory,
}: DiffViewerProps) {
  const [tab, setTab] = useState<'diff' | 'blame'>('diff');
  const [layout, setLayout] = useState<'unified' | 'split'>(() =>
    localStorage.getItem('gittd_diff_layout') === 'split' ? 'split' : 'unified',
  );
  const [wrap, setWrap] = useState<boolean>(
    () => localStorage.getItem('gittd_diff_wrap') === 'true',
  );
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [blame, setBlame] = useState<BlameResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [copiedPath, setCopiedPath] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busyFileAction, setBusyFileAction] = useState(false);
  const [activeHunkIdx, setActiveHunkIdx] = useState(0);
  const hunkRefs = useRef<Array<HTMLDivElement | null>>([]);
  const splitLeftRef = useRef<HTMLDivElement | null>(null);
  const splitRightRef = useRef<HTMLDivElement | null>(null);
  const splitLeftHunkRefs = useRef<Array<HTMLDivElement | null>>([]);
  const splitRightHunkRefs = useRef<Array<HTMLDivElement | null>>([]);
  const syncingScrollRef = useRef<'left' | 'right' | null>(null);

  const changeLayout = (next: 'unified' | 'split') => {
    setLayout(next);
    localStorage.setItem('gittd_diff_layout', next);
    api.saveUiPrefs({ diffLayout: next }).catch(() => {});
  };

  const changeWrap = (next: boolean) => {
    setWrap(next);
    localStorage.setItem('gittd_diff_wrap', String(next));
    api.saveUiPrefs({ diffWrap: next }).catch(() => {});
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
    setConfirmDiscard(false);
    setActiveHunkIdx(0);
    hunkRefs.current = [];
    splitLeftHunkRefs.current = [];
    splitRightHunkRefs.current = [];
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, target.path, target.staged, target.commit]);

  useEffect(() => {
    if (!refreshNonce || refreshNonce <= 0 || target.commit) return;
    let cancelled = false;
    api
      .getDiff(repo, target.path, target.staged, target.commit)
      .then((d) => {
        if (!cancelled) setDiff(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refreshNonce, repo, target.path, target.staged, target.commit]);

  useEffect(() => {
    if (tab === 'blame' && !blame) {
      api.getBlame(repo, target.path, target.commit || 'HEAD').then(setBlame).catch(() => {});
    }
  }, [tab, blame, repo, target.path, target.commit]);

  const hunkHighlights = useMemo(
    () => (diff?.hunks ?? []).map((h) => buildPairedHighlights(h.lines)),
    [diff],
  );
  const splitHunkRows = useMemo(
    () => (diff?.hunks ?? []).map((h) => pairHunkLines(h.lines)),
    [diff],
  );

  const hunkCount = diff?.hunks?.length ?? 0;
  const dirPart = dirname(target.path);
  const filePart = basename(target.path);

  const jumpToHunk = (delta: number) => {
    if (hunkCount === 0) return;
    const next = Math.max(0, Math.min(hunkCount - 1, activeHunkIdx + delta));
    setActiveHunkIdx(next);
    if (layout === 'split' && !wrap) {
      const leftHunk = splitLeftHunkRefs.current[next];
      const rightHunk = splitRightHunkRefs.current[next];
      if (leftHunk && splitLeftRef.current) {
        splitLeftRef.current.scrollTo({ top: leftHunk.offsetTop, behavior: 'smooth' });
      }
      if (rightHunk && splitRightRef.current) {
        splitRightRef.current.scrollTo({ top: rightHunk.offsetTop, behavior: 'smooth' });
      }
    } else {
      hunkRefs.current[next]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const syncSplitScroll = (source: 'left' | 'right') => {
    const srcEl = source === 'left' ? splitLeftRef.current : splitRightRef.current;
    const dstEl = source === 'left' ? splitRightRef.current : splitLeftRef.current;
    if (!srcEl || !dstEl) return;
    if (syncingScrollRef.current && syncingScrollRef.current !== source) return;
    syncingScrollRef.current = source;
    if (dstEl.scrollTop !== srcEl.scrollTop) dstEl.scrollTop = srcEl.scrollTop;
    if (dstEl.scrollLeft !== srcEl.scrollLeft) dstEl.scrollLeft = srcEl.scrollLeft;
    requestAnimationFrame(() => {
      if (syncingScrollRef.current === source) {
        syncingScrollRef.current = null;
      }
    });
  };

  const handleToggleStageFile = async () => {
    if (target.commit) return;
    setBusyFileAction(true);
    try {
      if (target.staged) {
        await onUnstageFile?.(target.path);
      } else {
        await onStageFile?.(target.path);
      }
    } finally {
      setBusyFileAction(false);
    }
  };

  const handleDiscardConfirm = async () => {
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setBusyFileAction(true);
    try {
      await onDiscardFile?.(target.path);
      setConfirmDiscard(false);
    } finally {
      setBusyFileAction(false);
    }
  };

  const viewerBody = (
    <div
      data-testid={inline ? 'inline-diff-viewer' : 'modal-diff-viewer'}
      className={
        inline
          ? 'flex-1 min-w-0 h-full bg-canvas flex flex-col overflow-hidden'
          : 'w-full max-w-6xl h-[86vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden animate-modal-pop'
      }
    >
      {/* Header Row 1 */}
      <div className="px-4 py-2 bg-card border-b border-subtle flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <FileCode2 className="w-4 h-4 text-cyan-400 shrink-0" />
          <div className="font-mono text-xs truncate min-w-0">
            {dirPart && <span className="text-muted">{dirPart}/</span>}
            <span className="font-semibold text-primary">{filePart}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(target.path);
              setCopiedPath(true);
              setTimeout(() => setCopiedPath(false), 1500);
            }}
            title="Copy file path"
            className="p-1 rounded hover:bg-hover text-muted hover:text-primary cursor-pointer shrink-0"
          >
            {copiedPath ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
          {copiedPath && <span className="text-[0.72rem] text-emerald-300 shrink-0">Copied</span>}
          {diff && (
            <span className="text-[0.74rem] font-mono shrink-0 px-1.5 py-0.5 rounded bg-panel border border-subtle">
              <span className="text-emerald-400">+{diff.additions}</span>{' '}
              <span className="text-rose-400">-{diff.deletions}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!target.commit && (target.staged ? onUnstageFile : onStageFile) && (
            <button
              type="button"
              data-testid="inline-diff-stage-file"
              disabled={busyFileAction}
              onClick={() => void handleToggleStageFile()}
              className={`px-3 py-1 rounded-md text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 ${
                target.staged
                  ? 'bg-panel border border-strong text-rose-300 hover:bg-rose-500/15 hover:border-rose-400/50'
                  : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
              }`}
            >
              {target.staged ? <Minus className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {target.staged ? 'Unstage File' : 'Stage File'}
            </button>
          )}
          <button
            type="button"
            data-testid="inline-diff-close"
            onClick={onClose}
            title="Back to Graph (Esc)"
            className="px-2 py-1 rounded-md hover:bg-hover text-secondary hover:text-primary flex items-center gap-1 text-xs cursor-pointer"
          >
            <X className="w-4 h-4" />
            {inline && <span className="hidden xl:inline text-[0.72rem] text-muted">Esc</span>}
          </button>
        </div>
      </div>

      {/* Sub-bar Row 2 (GitKraken-style controls) */}
      <div className="px-4 py-1.5 bg-panel border-b border-subtle flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2">
          <span
            className={`text-[0.72rem] px-2 py-0.5 rounded-md border font-mono font-semibold ${
              target.commit
                ? 'bg-card border-subtle text-cyan-300'
                : target.staged
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
            }`}
          >
            {target.commit
              ? `Commit ${target.commit.slice(0, 7)}`
              : target.staged
                ? 'Staged'
                : 'Unstaged'}
          </span>

          {!target.commit && !target.staged && onDiscardFile && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="inline-diff-discard-file"
                disabled={busyFileAction}
                onClick={() => void handleDiscardConfirm()}
                className={`px-2 py-0.5 rounded-md border text-[0.74rem] font-medium flex items-center gap-1 transition cursor-pointer disabled:opacity-50 ${
                  confirmDiscard
                    ? 'bg-rose-500 text-white border-rose-400 font-semibold'
                    : 'bg-card border-subtle text-secondary hover:text-rose-300 hover:border-rose-500/40'
                }`}
              >
                <RotateCcw className="w-3 h-3" />
                {confirmDiscard ? 'Confirm Discard?' : 'Discard File'}
              </button>
              {confirmDiscard && (
                <button
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                  className="px-1.5 py-0.5 rounded text-[0.72rem] text-muted hover:text-primary cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <div className="flex rounded-md bg-canvas border border-subtle p-0.5">
            <button
              type="button"
              onClick={() => setTab('diff')}
              className={`px-2.5 py-0.5 rounded text-xs font-medium cursor-pointer ${
                tab === 'diff' ? 'bg-card text-primary' : 'text-secondary hover:text-primary'
              }`}
            >
              Diff View
            </button>
            <button
              type="button"
              onClick={() => setTab('blame')}
              className={`px-2.5 py-0.5 rounded text-xs font-medium flex items-center gap-1 cursor-pointer ${
                tab === 'blame' ? 'bg-card text-primary' : 'text-secondary hover:text-primary'
              }`}
            >
              <History className="w-3 h-3" />
              Blame
            </button>
          </div>
          {onOpenFileHistory && (
            <button
              type="button"
              onClick={() => onOpenFileHistory(target.path)}
              className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-xs text-secondary hover:text-primary flex items-center gap-1 cursor-pointer"
            >
              <History className="w-3 h-3 text-cyan-400" />
              History
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {tab === 'diff' && hunkCount > 0 && (
            <div className="flex items-center gap-1 bg-canvas border border-subtle rounded-md px-1 py-0.5 text-[0.72rem] font-mono text-secondary">
              <button
                type="button"
                onClick={() => jumpToHunk(-1)}
                disabled={activeHunkIdx <= 0}
                title="Previous Hunk"
                className="p-0.5 rounded hover:bg-hover disabled:opacity-35 cursor-pointer"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <span className="px-1">
                {activeHunkIdx + 1}/{hunkCount}
              </span>
              <button
                type="button"
                onClick={() => jumpToHunk(1)}
                disabled={activeHunkIdx >= hunkCount - 1}
                title="Next Hunk"
                className="p-0.5 rounded hover:bg-hover disabled:opacity-35 cursor-pointer"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {tab === 'diff' && (
            <>
              <div className="flex rounded-md bg-canvas border border-subtle p-0.5">
                <button
                  type="button"
                  data-testid="diff-layout-unified"
                  onClick={() => changeLayout('unified')}
                  title="Unified Diff"
                  className={`px-2 py-0.5 rounded text-xs flex items-center gap-1 cursor-pointer ${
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
                  className={`px-2 py-0.5 rounded text-xs flex items-center gap-1 cursor-pointer ${
                    layout === 'split' ? 'bg-card text-cyan-300' : 'text-secondary hover:text-primary'
                  }`}
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  Split
                </button>
              </div>
              <button
                type="button"
                data-testid="diff-wrap-toggle"
                onClick={() => changeWrap(!wrap)}
                title={wrap ? 'Disable line wrapping (enable horizontal scroll)' : 'Wrap long lines'}
                className={`px-2 py-1 rounded-md border text-xs flex items-center gap-1 cursor-pointer transition ${
                  wrap
                    ? 'bg-card border-cyan-500/50 text-cyan-300'
                    : 'bg-canvas border-subtle text-secondary hover:text-primary'
                }`}
              >
                <WrapText className="w-3.5 h-3.5" />
                Wrap
              </button>
            </>
          )}
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="flex-1 overflow-auto bg-canvas font-mono text-[0.84rem] leading-[1.55]">
          <div className="p-8 text-center text-muted">Loading {tab}...</div>
        </div>
      ) : tab === 'blame' ? (
        <div className="flex-1 overflow-auto bg-canvas font-mono text-[0.84rem] leading-[1.55]">
          <table className={wrap ? 'w-full border-collapse table-fixed' : 'min-w-full w-max border-collapse'}>
            <tbody>
              {(blame?.lines ?? []).map((line) => (
                <tr key={line.line_no} className="border-b border-subtle hover:bg-hover">
                  <td className="w-20 px-2.5 py-0.5 text-cyan-400 border-r border-subtle select-none">
                    {line.short_sha}
                  </td>
                  <td className="w-36 px-2.5 py-0.5 text-secondary truncate max-w-[140px] border-r border-subtle">
                    {line.author}
                  </td>
                  <td className="w-20 px-2 py-0.5 text-muted text-[0.74rem] border-r border-subtle">
                    {formatRelativeTime(line.date)}
                  </td>
                  <td className="w-12 px-2 py-0.5 text-right text-muted select-none border-r border-subtle">
                    {line.line_no}
                  </td>
                  <td
                    className={`px-3 py-0.5 text-primary ${
                      wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                    }`}
                  >
                    {line.content || '\u00A0'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : diff?.is_binary ? (
        <div className="flex-1 overflow-auto bg-canvas font-mono text-[0.84rem] leading-[1.55]">
          <div className="p-10 text-center text-secondary">Binary file diff is not displayed.</div>
        </div>
      ) : (diff?.hunks ?? []).length === 0 ? (
        <div className="flex-1 overflow-auto bg-canvas font-mono text-[0.84rem] leading-[1.55]">
          <div className="p-10 text-center text-muted">
            {diff?.summary_note || 'No changes in this diff view.'}
          </div>
        </div>
      ) : layout === 'split' && !wrap ? (
        <div className="flex-1 min-h-0 flex overflow-hidden bg-canvas font-mono text-[0.84rem] leading-[1.55]">
          {(['left', 'right'] as const).map((side) => {
            const isLeft = side === 'left';
            return (
              <div
                key={side}
                ref={isLeft ? splitLeftRef : splitRightRef}
                data-testid={isLeft ? 'diff-split-left' : 'diff-split-right'}
                onScroll={() => syncSplitScroll(side)}
                className={`w-1/2 h-full overflow-auto ${isLeft ? 'border-r border-subtle' : ''}`}
              >
                {diff!.hunks.map((hunk, hIdx) => {
                  const rows = splitHunkRows[hIdx] ?? [];
                  const lineHighlights = hunkHighlights[hIdx];
                  return (
                    <div
                      key={hIdx}
                      ref={(el) => {
                        if (isLeft) splitLeftHunkRefs.current[hIdx] = el;
                        else splitRightHunkRefs.current[hIdx] = el;
                      }}
                      className="min-w-full w-max"
                    >
                      <div className="h-8 px-3 bg-card border-b border-subtle flex items-center justify-between text-[0.75rem] text-cyan-300 sticky top-0 z-10">
                        {isLeft ? (
                          <span className="sticky left-3 whitespace-nowrap pr-3">{hunk.header}</span>
                        ) : (
                          <>
                            <span className="sticky left-3 text-muted text-[0.72rem] whitespace-nowrap pr-3">
                              {hunk.header}
                            </span>
                            {!target.commit && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await onStagePatch(hunk.patch, target.staged);
                                  await loadData();
                                }}
                                className={`sticky right-3 shrink-0 px-2 py-0.5 rounded border text-[0.74rem] font-sans font-semibold flex items-center gap-1 cursor-pointer ${
                                  target.staged
                                    ? 'bg-panel border-subtle text-rose-300 hover:border-rose-500/50'
                                    : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                                }`}
                              >
                                {target.staged ? <Minus className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                                {target.staged ? 'Unstage Hunk' : 'Stage Hunk'}
                              </button>
                            )}
                          </>
                        )}
                      </div>

                      <table className="min-w-full w-max border-collapse">
                        <tbody>
                          {rows.map((row, rowIdx) => {
                            const item = isLeft ? row.left : row.right;
                            const spans = item ? lineHighlights?.get(item.idx) : undefined;
                            const isChanged = item?.line.kind === (isLeft ? 'del' : 'add');
                            const gutterClass = isLeft
                              ? isChanged
                                ? 'border-l-[3px] border-l-rose-400 bg-[var(--diff-del-gutter)] text-rose-300'
                                : item
                                  ? 'border-l-[3px] border-l-transparent text-muted'
                                  : 'border-l-[3px] border-l-transparent bg-panel/35 text-muted'
                              : isChanged
                                ? 'border-l-[3px] border-l-emerald-400 bg-[var(--diff-add-gutter)] text-emerald-300'
                                : item
                                  ? 'border-l-[3px] border-l-transparent text-muted'
                                  : 'border-l-[3px] border-l-transparent bg-panel/35 text-muted';
                            const cellClass = isLeft
                              ? isChanged
                                ? 'bg-[var(--diff-del-bg)] text-rose-200'
                                : item
                                  ? 'text-primary'
                                  : 'bg-panel/35'
                              : isChanged
                                ? 'bg-[var(--diff-add-bg)] text-emerald-200'
                                : item
                                  ? 'text-primary'
                                  : 'bg-panel/35';

                            return (
                              <tr key={rowIdx} className="border-b border-subtle">
                                <td
                                  className={`w-12 min-w-[3rem] px-2 py-0.5 text-right select-none border-r border-subtle leading-[1.55] ${gutterClass}`}
                                >
                                  {isLeft
                                    ? (item?.line.old_line ?? '\u00A0')
                                    : (item?.line.new_line ?? '\u00A0')}
                                </td>
                                <td className={`px-2 py-0.5 whitespace-pre leading-[1.55] ${cellClass}`}>
                                  {spans && spans.length > 0
                                    ? spans.map((sp, i) => (
                                        <span
                                          key={i}
                                          className={
                                            sp.changed
                                              ? isLeft
                                                ? 'bg-rose-500/30 rounded-[2px]'
                                                : 'bg-emerald-500/30 rounded-[2px]'
                                              : undefined
                                          }
                                        >
                                          {sp.text}
                                        </span>
                                      ))
                                    : item?.line.content || '\u00A0'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex-1 overflow-auto bg-canvas font-mono text-[0.84rem] leading-[1.55]">
          <div className={wrap ? 'divide-y divide-subtle w-full' : 'divide-y divide-subtle min-w-full w-max'}>
            {diff!.hunks.map((hunk, hIdx) => {
              const lineHighlights = hunkHighlights[hIdx];
              return (
                <div
                  key={hIdx}
                  ref={(el) => {
                    hunkRefs.current[hIdx] = el;
                  }}
                >
                  <div className="h-8 px-4 bg-card border-b border-subtle flex items-center justify-between text-[0.75rem] text-cyan-300 sticky top-0 z-10">
                    <span className={wrap ? 'truncate pr-3' : 'sticky left-4 whitespace-nowrap pr-4'}>
                      {hunk.header}
                    </span>
                    {!target.commit && (
                      <button
                        type="button"
                        onClick={async () => {
                          await onStagePatch(hunk.patch, target.staged);
                          await loadData();
                        }}
                        className={`${wrap ? '' : 'sticky right-4 '}shrink-0 px-2 py-0.5 rounded border text-[0.74rem] font-sans font-semibold flex items-center gap-1 cursor-pointer ${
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
                    <table className={wrap ? 'w-full border-collapse table-fixed' : 'min-w-full w-max border-collapse'}>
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
                                className={`w-12 min-w-[3rem] px-2 py-0.5 text-right select-none border-r border-subtle ${gutterAccent}`}
                              >
                                {line.old_line ?? ''}
                              </td>
                              <td className="w-12 min-w-[3rem] px-2 py-0.5 text-right select-none border-r border-subtle text-muted">
                                {line.new_line ?? ''}
                              </td>
                              <td className="w-6 min-w-[1.5rem] text-center select-none font-bold">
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
                              <td
                                className={`px-2 py-0.5 text-primary ${
                                  wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                                }`}
                              >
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
                                  line.content || '\u00A0'
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ) : (
                    <SplitHunkTable
                      rows={splitHunkRows[hIdx] ?? []}
                      highlights={lineHighlights}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  if (inline) {
    return viewerBody;
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
      {viewerBody}
    </div>
  );
}

function SplitHunkTable({
  rows,
  highlights,
}: {
  rows: PairedDiffRow[];
  highlights?: Map<number, WordSpan[]>;
}) {
  return (
    <table className="w-full border-collapse table-fixed">
      <tbody>
        {rows.map((row, rowIdx) => {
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
                className={`w-1/2 px-2 py-0.5 whitespace-pre-wrap break-words border-r border-subtle ${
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
                className={`w-1/2 px-2 py-0.5 whitespace-pre-wrap break-words ${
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
