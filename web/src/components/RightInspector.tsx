import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileWarning,
  Folder,
  FolderOpen,
  FolderTree,
  GitCommitHorizontal,
  History,
  KeyRound,
  List,
  Minus,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  CommitDetailResponse,
  CommitFileChange,
  CommitNode,
  SecretFinding,
  StatusFileEntry,
  StatusResponse,
} from '../types/api';
import {
  basename,
  dirname,
  formatFullDate,
} from '../utils/format';
import { AuthorAvatar } from './AuthorAvatar';
import { DiffStatBar, FileStatusIcon } from './DiffStatBar';

interface RightInspectorProps {
  width: number;
  mode: 'wip' | 'commit';
  selectedSha?: string | null;
  selectedCommitNode?: CommitNode | null;
  activeDiffTarget?: { path: string; staged: boolean; commit?: string } | null;
  status: StatusResponse | null;
  commitDetail: CommitDetailResponse | null;
  secretFindings: SecretFinding[];
  gpgDefaultEnabled: boolean;
  onSwitchToWip: () => void;
  onSelectCommit: (sha: string) => void;
  onStageFiles: (paths: string[]) => void;
  onStageAll: () => void;
  onUnstageFiles: (paths: string[]) => void;
  onUnstageAll: () => void;
  onDiscardFiles: (paths: string[]) => void;
  onCommit: (payload: {
    summary: string;
    description: string;
    amend: boolean;
    sign: boolean;
    allow_secrets?: boolean;
  }) => Promise<boolean>;
  onOpenDiff: (opts: { path: string; staged: boolean; commit?: string }) => void;
  onOpenFileHistory: (path: string) => void;
  onRestoreFile: (sha: string, path: string) => void;
  onOpenConflict: (path: string) => void;
  onCopySha: (sha: string) => void;
  onAbortOperation: (op: string) => void;
  onGenerateCommitMessage?: () => Promise<{ summary: string; description: string } | null>;
}

const CONVENTIONAL_CHIPS = ['feat', 'fix', 'sec', 'refactor', 'docs', 'chore'];

interface FileTreeNode<T extends { path: string } = CommitFileChange> {
  name: string;
  fullPath: string;
  file?: T;
  children: Array<FileTreeNode<T>>;
}

function buildFileTree<T extends { path: string }>(files: T[]): Array<FileTreeNode<T>> {
  const root: Array<FileTreeNode<T>> = [];
  for (const file of files) {
    const parts = file.path.replace(/\\/g, '/').split('/').filter(Boolean);
    let current = root;
    let accum = '';
    parts.forEach((part, idx) => {
      accum = accum ? `${accum}/${part}` : part;
      const isLeaf = idx === parts.length - 1;
      let node = current.find((n) => n.name === part && (isLeaf ? !!n.file : !n.file));
      if (!node) {
        node = { name: part, fullPath: accum, children: [] };
        current.push(node);
      }
      if (isLeaf) node.file = file;
      current = node.children;
    });
  }
  const sortTree = (nodes: Array<FileTreeNode<T>>) => {
    nodes.sort((a, b) => {
      const aDir = a.children.length > 0 && !a.file;
      const bDir = b.children.length > 0 && !b.file;
      if (aDir !== bDir) return aDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    nodes.forEach((n) => sortTree(n.children));
  };
  sortTree(root);
  return root;
}

function isFileDiffActive(
  target: { path: string; staged: boolean; commit?: string } | null | undefined,
  path: string,
  staged: boolean,
  commit?: string,
): boolean {
  if (!target) return false;
  return (
    target.path === path &&
    target.staged === staged &&
    (target.commit ?? undefined) === (commit ?? undefined)
  );
}

export const RightInspector = memo(function RightInspector({
  width,
  mode,
  selectedSha,
  selectedCommitNode,
  activeDiffTarget,
  status,
  commitDetail,
  secretFindings,
  gpgDefaultEnabled,
  onSwitchToWip,
  onSelectCommit,
  onStageFiles,
  onStageAll,
  onUnstageFiles,
  onUnstageAll,
  onDiscardFiles,
  onCommit,
  onOpenDiff,
  onOpenFileHistory,
  onRestoreFile,
  onOpenConflict,
  onCopySha,
  onAbortOperation,
  onGenerateCommitMessage,
}: RightInspectorProps) {
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');
  const [amend, setAmend] = useState(false);
  const [sign, setSign] = useState(gpgDefaultEnabled);
  const [committing, setCommitting] = useState(false);
  const [generatingMsg, setGeneratingMsg] = useState(false);
  const [confirmOverride, setConfirmOverride] = useState(false);
  const [showRawGpg, setShowRawGpg] = useState(false);
  const [fileViewMode, setFileViewMode] = useState<'path' | 'tree'>(() =>
    localStorage.getItem('gittd_inspector_file_view') === 'tree' ? 'tree' : 'path',
  );
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});
  const [unstagedOpen, setUnstagedOpen] = useState(true);
  const [stagedOpen, setStagedOpen] = useState(true);
  const [commitBoxHeight, setCommitBoxHeight] = useState<number>(() => {
    const raw = Number(localStorage.getItem('gittd_commit_box_height'));
    return Number.isFinite(raw) && raw >= 240 && raw <= 520 ? raw : 300;
  });
  const commitBoxHeightRef = useRef(commitBoxHeight);
  commitBoxHeightRef.current = commitBoxHeight;
  const resizingComposerRef = useRef<{ startY: number; startH: number } | null>(null);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!resizingComposerRef.current) return;
      const delta = resizingComposerRef.current.startY - e.clientY;
      const next = Math.max(240, Math.min(520, resizingComposerRef.current.startH + delta));
      commitBoxHeightRef.current = next;
      setCommitBoxHeight(next);
    };
    const onUp = () => {
      if (!resizingComposerRef.current) return;
      resizingComposerRef.current = null;
      localStorage.setItem('gittd_commit_box_height', String(commitBoxHeightRef.current));
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const changeFileViewMode = (next: 'path' | 'tree') => {
    setFileViewMode(next);
    localStorage.setItem('gittd_inspector_file_view', next);
    api.saveUiPrefs({ inspectorFileView: next }).catch(() => {});
  };

  const unstagedAll = useMemo(
    () => [...(status?.unstaged ?? []), ...(status?.untracked ?? [])],
    [status?.unstaged, status?.untracked],
  );
  const stagedList = useMemo(() => status?.staged ?? [], [status?.staged]);
  const conflictedList = status?.conflicted ?? [];
  const totalWipChanges = unstagedAll.length + stagedList.length + conflictedList.length;

  const fileTree = useMemo(
    () => buildFileTree(commitDetail?.files ?? []),
    [commitDetail?.files],
  );
  const unstagedTree = useMemo(() => buildFileTree(unstagedAll), [unstagedAll]);
  const stagedTree = useMemo(() => buildFileTree(stagedList), [stagedList]);

  const handleCommitClick = async (allowSecrets = false) => {
    if (!summary.trim()) return;
    setCommitting(true);
    try {
      const ok = await onCommit({
        summary: summary.trim(),
        description: description.trim(),
        amend,
        sign,
        allow_secrets: allowSecrets,
      });
      if (ok) {
        setSummary('');
        setDescription('');
        setAmend(false);
        setConfirmOverride(false);
      }
    } finally {
      setCommitting(false);
    }
  };

  const activeDetail =
    mode === 'commit' && commitDetail && (!selectedSha || commitDetail.commit.sha === selectedSha)
      ? commitDetail
      : null;
  const activeCommit =
    mode === 'commit'
      ? activeDetail?.commit ??
        (selectedCommitNode && selectedCommitNode.sha === selectedSha ? selectedCommitNode : null)
      : null;

  if (mode === 'commit' && selectedSha && !activeCommit) {
    return (
      <aside
        style={{ width }}
        className="bg-panel border-l border-subtle flex flex-col shrink-0 overflow-hidden"
      >
        <div className="h-10 px-3.5 border-b border-subtle flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5 text-xs font-mono">
            <GitCommitHorizontal className="w-3.5 h-3.5 text-muted" />
            <span className="text-muted">commit</span>
            <span className="font-medium text-primary">{selectedSha.slice(0, 7)}</span>
          </div>
          <button
            type="button"
            onClick={onSwitchToWip}
            className="text-[0.75rem] px-2 py-0.5 rounded-md bg-card border border-subtle hover:border-strong text-secondary hover:text-primary cursor-pointer"
          >
            View WIP
          </button>
        </div>
        <div className="flex-1 p-4 space-y-3 text-xs text-muted">
          <div className="h-4 w-3/4 rounded bg-card animate-pulse" />
          <div className="h-3 w-1/2 rounded bg-card animate-pulse" />
          <div className="pt-3 border-t border-subtle space-y-2">
            <div className="h-3 w-2/3 rounded bg-card animate-pulse" />
            <div className="h-3 w-5/6 rounded bg-card animate-pulse" />
          </div>
        </div>
      </aside>
    );
  }

  if (mode === 'commit' && activeCommit) {
    const commit = activeCommit;
    const files = activeDetail?.files ?? [];
    const filesLoading = !activeDetail;
    const raw_gpg_output = activeDetail?.raw_gpg_output;
    const isGoodGpg = commit.gpg_status === 'good' || commit.gpg_status === 'G';

    const modCount = files.filter((f) => f.status === 'M' || f.status === 'R').length;
    const addCount = files.filter((f) => f.status === 'A' || f.status === '?').length;
    const delCount = files.filter((f) => f.status === 'D').length;

    return (
      <aside
        style={{ width }}
        className="bg-panel border-l border-subtle flex flex-col shrink-0 overflow-hidden"
      >
        <div className="h-10 px-3.5 border-b border-subtle flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5 text-xs font-mono">
            <GitCommitHorizontal className="w-3.5 h-3.5 text-muted" />
            <span className="text-muted">commit</span>
            <span className="font-medium text-primary">{commit.short_sha}</span>
            <button
              type="button"
              onClick={() => onCopySha(commit.sha)}
              title="Copy full SHA"
              className="p-0.5 text-muted hover:text-primary cursor-pointer"
            >
              <Copy className="w-3 h-3" />
            </button>
          </div>
          <button
            type="button"
            onClick={onSwitchToWip}
            className="text-[0.75rem] px-2 py-0.5 rounded-md bg-card border border-subtle hover:border-strong text-secondary hover:text-primary cursor-pointer"
          >
            View WIP
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
          {/* Framed Commit Message & Metadata */}
          <div className="space-y-3 pb-3 border-b border-subtle">
            <div className="min-h-[88px] max-h-[220px] overflow-y-auto p-3.5 rounded-lg bg-canvas border border-subtle space-y-2">
              <div className="text-[0.95rem] font-semibold text-primary leading-snug">
                {commit.summary}
              </div>
              {commit.body && (
                <p className="text-xs text-secondary whitespace-pre-wrap leading-relaxed">
                  {commit.body}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2.5 pt-1">
              <AuthorAvatar
                name={commit.author_name}
                email={commit.author_email}
                size={28}
                rounded="md"
                className="border border-subtle"
              />
              <div className="min-w-0">
                <div className="text-xs font-medium text-primary truncate">{commit.author_name}</div>
                <div className="text-[0.74rem] text-muted truncate">
                  {formatFullDate(commit.author_date)}
                </div>
              </div>
            </div>

            {commit.parents.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap text-[0.74rem] font-mono pt-1">
                <span className="text-muted">parent</span>
                {commit.parents.map((pSha) => (
                  <button
                    key={pSha}
                    type="button"
                    onClick={() => onSelectCommit(pSha)}
                    title={`Jump to parent ${pSha}`}
                    className="px-1.5 py-0.5 rounded-md bg-card border border-subtle hover:border-strong text-cyan-300 cursor-pointer"
                  >
                    {pSha.slice(0, 7)}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* GPG Status */}
          <div
            onClick={() => setShowRawGpg((v) => !v)}
            className="rounded-lg bg-card/60 border border-subtle p-2.5 cursor-pointer hover:bg-hover transition"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 text-secondary">
                {isGoodGpg ? (
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <KeyRound className="w-3.5 h-3.5 text-muted" />
                )}
                {isGoodGpg
                  ? `Verified GPG${commit.gpg_signer ? ` · ${commit.gpg_signer}` : ''}`
                  : 'Unsigned commit'}
              </span>
              <span className="text-[0.7rem] text-muted">{showRawGpg ? 'Hide' : 'Details'}</span>
            </div>
            {showRawGpg && raw_gpg_output && (
              <pre className="mt-2 text-[0.72rem] font-mono text-secondary whitespace-pre-wrap bg-input p-2 rounded border border-subtle">
                {raw_gpg_output}
              </pre>
            )}
          </div>

          {/* File Summary & Path | Tree Toggle */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[0.74rem] font-mono">
                {filesLoading ? (
                  <span className="text-muted">Loading changed files...</span>
                ) : (
                  <>
                    {modCount > 0 && <span className="text-amber-300">{modCount} modified</span>}
                    {addCount > 0 && <span className="text-emerald-300">{addCount} added</span>}
                    {delCount > 0 && <span className="text-rose-300">{delCount} deleted</span>}
                    {files.length === 0 && <span className="text-muted">0 files</span>}
                  </>
                )}
              </div>

              <div className="flex rounded-md bg-input border border-subtle p-0.5 text-[0.74rem]">
                <button
                  type="button"
                  data-testid="inspector-view-path"
                  onClick={() => changeFileViewMode('path')}
                  className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                    fileViewMode === 'path' ? 'bg-card text-primary font-medium' : 'text-muted hover:text-primary'
                  }`}
                >
                  <List className="w-3 h-3" />
                  Path
                </button>
                <button
                  type="button"
                  data-testid="inspector-view-tree"
                  onClick={() => changeFileViewMode('tree')}
                  className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                    fileViewMode === 'tree' ? 'bg-card text-primary font-medium' : 'text-muted hover:text-primary'
                  }`}
                >
                  <FolderTree className="w-3 h-3" />
                  Tree
                </button>
              </div>
            </div>

            <div className="divide-y divide-subtle border-t border-subtle">
              {filesLoading ? (
                <div className="py-3 space-y-2">
                  <div className="h-4 w-4/5 rounded bg-card animate-pulse" />
                  <div className="h-4 w-3/5 rounded bg-card animate-pulse" />
                </div>
              ) : fileViewMode === 'path' ? (
                files.map((f) => {
                  const active = isFileDiffActive(activeDiffTarget, f.path, false, commit.sha);
                  return (
                    <div
                      key={f.path}
                      onClick={() => onOpenDiff({ path: f.path, staged: false, commit: commit.sha })}
                      className={`group py-2 px-1.5 flex items-center justify-between gap-2 cursor-pointer transition rounded border-l-2 ${
                        active
                          ? 'bg-cyan-500/15 border-l-cyan-400 text-primary'
                          : 'border-l-transparent hover:bg-hover'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileStatusIcon status={f.status} />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-primary truncate">{basename(f.path)}</div>
                          {dirname(f.path) && (
                            <div className="text-[0.7rem] text-muted truncate font-mono">{dirname(f.path)}</div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div
                          className="hidden group-hover:flex items-center gap-0.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => onOpenFileHistory(f.path)}
                            title="File history"
                            className="p-1 rounded hover:bg-card text-muted hover:text-cyan-300 cursor-pointer"
                          >
                            <History className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRestoreFile(commit.sha, f.path)}
                            title="Restore this file version to working tree"
                            className="p-1 rounded hover:bg-card text-muted hover:text-emerald-300 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                          </button>
                        </div>
                        <DiffStatBar additions={f.additions} deletions={f.deletions} />
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="py-1">
                  {fileTree.map((node) => (
                    <CommitFileTreeNode
                      key={node.fullPath}
                      node={node}
                      depth={0}
                      commitSha={commit.sha}
                      activeDiffTarget={activeDiffTarget}
                      collapsedDirs={collapsedDirs}
                      onToggleDir={(dir) =>
                        setCollapsedDirs((prev) => ({ ...prev, [dir]: !prev[dir] }))
                      }
                      onOpenDiff={onOpenDiff}
                      onOpenFileHistory={onOpenFileHistory}
                      onRestoreFile={onRestoreFile}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </aside>
    );
  }

  return (
    <aside
      style={{ width }}
      className="bg-panel border-l border-subtle flex flex-col shrink-0 overflow-hidden"
    >
      {/* Header */}
      <div className="h-10 px-3.5 border-b border-subtle flex items-center justify-between shrink-0">
        <span className="text-xs font-medium text-secondary truncate">
          Working Tree · <span className="font-mono text-primary">{status?.branch || 'HEAD'}</span>
        </span>
        {status?.repo_state && status.repo_state !== 'clean' && (
          <button
            type="button"
            onClick={() => onAbortOperation(status.repo_state)}
            className="text-[0.74rem] px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 font-medium cursor-pointer shrink-0"
          >
            Abort {status.repo_state}
          </button>
        )}
      </div>

      {/* WIP Summary & Path | Tree Sub-toolbar */}
      <div className="px-3.5 py-1.5 border-b border-subtle bg-canvas/50 flex items-center justify-between gap-2 shrink-0">
        <span className="text-[0.74rem] font-mono text-secondary">
          {totalWipChanges} {totalWipChanges === 1 ? 'file change' : 'file changes'}
        </span>
        <div className="flex rounded-md bg-input border border-subtle p-0.5 text-[0.72rem]">
          <button
            type="button"
            data-testid="wip-view-path"
            onClick={() => changeFileViewMode('path')}
            className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
              fileViewMode === 'path' ? 'bg-card text-primary font-medium' : 'text-muted hover:text-primary'
            }`}
          >
            <List className="w-3 h-3" />
            Path
          </button>
          <button
            type="button"
            data-testid="wip-view-tree"
            onClick={() => changeFileViewMode('tree')}
            className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
              fileViewMode === 'tree' ? 'bg-card text-primary font-medium' : 'text-muted hover:text-primary'
            }`}
          >
            <FolderTree className="w-3 h-3" />
            Tree
          </button>
        </div>
      </div>

      {/* Scrollable Linear-style Hairline File Lists */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3 min-h-0">
        {/* Conflicted Files */}
        {conflictedList.length > 0 && (
          <div className="border-l-2 border-l-amber-400 pl-2.5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[0.74rem] font-medium text-amber-300">
              <FileWarning className="w-3.5 h-3.5" />
              <span>Merge Conflicts ({conflictedList.length})</span>
            </div>
            <div className="divide-y divide-subtle">
              {conflictedList.map((f) => (
                <div key={f.path} className="py-1.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileStatusIcon status="U" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-primary truncate">{basename(f.path)}</div>
                      <div className="text-[0.7rem] text-muted truncate font-mono">{f.path}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenConflict(f.path)}
                    className="px-2 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-[0.74rem] font-medium shrink-0 cursor-pointer"
                  >
                    Resolve
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Unstaged Files (Collapsible Toggle Header) */}
        <div className="rounded-lg border border-subtle bg-canvas/40 overflow-hidden">
          <div
            role="button"
            tabIndex={0}
            data-testid="toggle-unstaged-section"
            aria-expanded={unstagedOpen}
            onClick={() => setUnstagedOpen((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setUnstagedOpen((v) => !v);
              }
            }}
            className="w-full px-2.5 py-2 bg-card/70 hover:bg-hover flex items-center justify-between gap-2 cursor-pointer transition select-none"
          >
            <span className="flex items-center gap-1.5 text-xs font-semibold text-primary min-w-0">
              {unstagedOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-muted shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-muted shrink-0" />
              )}
              <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
              <span className="truncate">Unstaged Files</span>
              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[0.7rem] font-mono text-amber-300">
                {unstagedAll.length}
              </span>
            </span>
            {unstagedAll.length > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onStageAll();
                }}
                className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/40 hover:bg-emerald-500/25 text-[0.72rem] text-emerald-300 font-semibold shrink-0 cursor-pointer"
              >
                Stage All
              </button>
            )}
          </div>
          {unstagedOpen && (
            <div className="border-t border-subtle">
              {unstagedAll.length === 0 ? (
                <div className="px-3 py-2.5 text-xs text-muted">No unstaged changes</div>
              ) : fileViewMode === 'path' ? (
                <div className="divide-y divide-subtle">
                  {unstagedAll.map((f) => (
                    <WipFileRow
                      key={f.path}
                      file={f}
                      staged={false}
                      active={isFileDiffActive(activeDiffTarget, f.path, false)}
                      onOpenDiff={() => onOpenDiff({ path: f.path, staged: false })}
                      onToggleStage={() => onStageFiles([f.path])}
                      onDiscard={() => onDiscardFiles([f.path])}
                    />
                  ))}
                </div>
              ) : (
                <div className="py-1 px-1">
                  {unstagedTree.map((node) => (
                    <WipFileTreeNode
                      key={node.fullPath}
                      node={node}
                      depth={0}
                      staged={false}
                      activeDiffTarget={activeDiffTarget}
                      collapsedDirs={collapsedDirs}
                      onToggleDir={(dir) =>
                        setCollapsedDirs((prev) => ({ ...prev, [dir]: !prev[dir] }))
                      }
                      onOpenDiff={onOpenDiff}
                      onToggleStage={(path) => onStageFiles([path])}
                      onDiscard={(path) => onDiscardFiles([path])}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Staged Files (Collapsible Toggle Header) */}
        <div className="rounded-lg border border-subtle bg-canvas/40 overflow-hidden">
          <div
            role="button"
            tabIndex={0}
            data-testid="toggle-staged-section"
            aria-expanded={stagedOpen}
            onClick={() => setStagedOpen((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setStagedOpen((v) => !v);
              }
            }}
            className="w-full px-2.5 py-2 bg-card/70 hover:bg-hover flex items-center justify-between gap-2 cursor-pointer transition select-none"
          >
            <span className="flex items-center gap-1.5 text-xs font-semibold text-primary min-w-0">
              {stagedOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-muted shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-muted shrink-0" />
              )}
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              <span className="truncate">Staged Files</span>
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[0.7rem] font-mono text-emerald-300">
                {stagedList.length}
              </span>
            </span>
            {stagedList.length > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onUnstageAll();
                }}
                className="px-2 py-0.5 rounded-md bg-panel border border-subtle hover:border-strong text-[0.72rem] text-secondary hover:text-primary font-semibold shrink-0 cursor-pointer"
              >
                Unstage All
              </button>
            )}
          </div>
          {stagedOpen && (
            <div className="border-t border-subtle">
              {stagedList.length === 0 ? (
                <div className="px-3 py-2.5 text-xs text-muted">Stage files below to commit</div>
              ) : fileViewMode === 'path' ? (
                <div className="divide-y divide-subtle">
                  {stagedList.map((f) => (
                    <WipFileRow
                      key={f.path}
                      file={f}
                      staged={true}
                      active={isFileDiffActive(activeDiffTarget, f.path, true)}
                      onOpenDiff={() => onOpenDiff({ path: f.path, staged: true })}
                      onToggleStage={() => onUnstageFiles([f.path])}
                    />
                  ))}
                </div>
              ) : (
                <div className="py-1 px-1">
                  {stagedTree.map((node) => (
                    <WipFileTreeNode
                      key={node.fullPath}
                      node={node}
                      depth={0}
                      staged={true}
                      activeDiffTarget={activeDiffTarget}
                      collapsedDirs={collapsedDirs}
                      onToggleDir={(dir) =>
                        setCollapsedDirs((prev) => ({ ...prev, [dir]: !prev[dir] }))
                      }
                      onOpenDiff={onOpenDiff}
                      onToggleStage={(path) => onUnstageFiles([path])}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Secret Guard Banner with 2px left accent */}
        {secretFindings.length > 0 && (
          <div className="border-l-2 border-l-rose-400 bg-card/70 rounded-r-lg p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-rose-300 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
                Secret Guard ({secretFindings.length})
              </span>
              <span className="text-[0.7rem] font-mono text-rose-300">Blocked</span>
            </div>
            <p className="text-[0.74rem] text-secondary">
              Redacted token detected in staged changes:
            </p>
            <div className="space-y-1 max-h-28 overflow-y-auto">
              {secretFindings.map((finding, idx) => (
                <div
                  key={`${finding.rule_id}-${idx}`}
                  className="px-2 py-1 rounded bg-input text-[0.74rem] font-mono"
                >
                  <div className="flex items-center justify-between text-rose-300">
                    <span>{finding.rule_id}</span>
                    <span className="text-[0.7rem] text-muted">
                      {finding.path ? `${basename(finding.path)}:` : 'line '}
                      {finding.line}
                    </span>
                  </div>
                  <div className="text-amber-300 truncate">{finding.preview}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Vertically Resizable Spacious Commit Composer */}
      <div
        data-testid="commit-composer"
        style={{ height: commitBoxHeight }}
        className="border-t border-subtle bg-panel flex flex-col shrink-0"
      >
        <div
          role="separator"
          aria-orientation="horizontal"
          title="Drag to resize Commit Message box"
          onMouseDown={(e) => {
            e.preventDefault();
            resizingComposerRef.current = { startY: e.clientY, startH: commitBoxHeightRef.current };
          }}
          className="h-1.5 w-full cursor-row-resize hover:bg-cyan-500/45 transition flex items-center justify-center shrink-0"
        >
          <span className="w-8 h-0.5 rounded-full bg-strong/60" />
        </div>

        <div className="flex-1 min-h-0 px-3.5 pb-3.5 pt-1.5 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold text-primary">Commit Message</span>
            <div className="flex items-center gap-1 flex-wrap">
              {onGenerateCommitMessage && (
                <button
                  type="button"
                  data-testid="ai-commit-msg-btn"
                  disabled={
                    generatingMsg || (stagedList.length === 0 && unstagedAll.length === 0)
                  }
                  onClick={async () => {
                    setGeneratingMsg(true);
                    try {
                      const res = await onGenerateCommitMessage();
                      if (res) {
                        setSummary(res.summary);
                        setDescription(res.description);
                      }
                    } finally {
                      setGeneratingMsg(false);
                    }
                  }}
                  title="Generate Commit Message from Git Diff (AI / Offline)"
                  className="text-xs font-medium px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/40 hover:bg-emerald-500/25 disabled:opacity-35 text-emerald-300 flex items-center gap-1 transition cursor-pointer"
                >
                  <Sparkles className={`w-3 h-3 ${generatingMsg ? 'animate-spin' : ''}`} />
                  <span>{generatingMsg ? '...' : 'AI'}</span>
                </button>
              )}
              {CONVENTIONAL_CHIPS.map((prefix) => (
                <button
                  key={prefix}
                  type="button"
                  onClick={() => {
                    if (!summary.startsWith(`${prefix}:`) && !summary.startsWith(`${prefix}(`)) {
                      setSummary(`${prefix}: ${summary}`);
                    }
                  }}
                  className="text-xs font-mono px-2 py-0.5 rounded-md bg-card border border-subtle hover:border-strong hover:bg-hover text-secondary hover:text-primary transition cursor-pointer"
                >
                  {prefix}
                </button>
              ))}
            </div>
          </div>

          <div className="relative shrink-0">
            <input
              type="text"
              data-testid="commit-summary-input"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !committing && summary.trim() && (amend || stagedList.length > 0) && conflictedList.length === 0) {
                  e.preventDefault();
                  if (secretFindings.length > 0) setConfirmOverride(true);
                  else void handleCommitClick(false);
                }
              }}
              placeholder="Summary (required)"
              className="w-full h-10 px-3 py-2 pr-14 rounded-lg bg-input border border-subtle focus:border-cyan-500/60 focus:outline-none text-sm text-primary placeholder:text-muted"
            />
            <span
              className={`absolute right-2.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded bg-panel border border-subtle text-xs font-mono ${
                summary.length > 72 ? 'text-rose-400' : summary.length > 50 ? 'text-amber-400' : 'text-muted'
              }`}
            >
              {summary.length}/72
            </span>
          </div>

          <textarea
            data-testid="commit-description-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !committing && summary.trim() && (amend || stagedList.length > 0) && conflictedList.length === 0) {
                e.preventDefault();
                if (secretFindings.length > 0) setConfirmOverride(true);
                else void handleCommitClick(false);
              }
            }}
            placeholder="Description (optional — Ctrl+Enter to commit)"
            className="w-full flex-1 min-h-[104px] px-3 py-2.5 rounded-lg bg-input border border-subtle focus:border-cyan-500/60 focus:outline-none text-sm leading-relaxed text-primary placeholder:text-muted resize-none"
          />

          <div className="flex items-center justify-between text-xs text-secondary shrink-0">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={amend}
                onChange={(e) => setAmend(e.target.checked)}
                className="accent-amber-500 rounded w-3.5 h-3.5"
              />
              <span>Amend previous commit</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={sign}
                onChange={(e) => setSign(e.target.checked)}
                className="accent-emerald-500 rounded w-3.5 h-3.5"
              />
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
              <span>GPG Sign</span>
            </label>
          </div>

          {confirmOverride ? (
            <div className="border-l-2 border-l-rose-400 bg-card rounded-r-md p-2.5 space-y-2 shrink-0">
              <div className="text-xs text-rose-300 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Override Secret Guard warning?</span>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => handleCommitClick(true)}
                  className="flex-1 h-8 rounded bg-rose-500 hover:bg-rose-400 text-white text-xs font-semibold cursor-pointer"
                >
                  Commit Anyway
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmOverride(false)}
                  className="px-3 h-8 rounded bg-panel border border-subtle text-xs text-secondary cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : !amend && stagedList.length === 0 && unstagedAll.length > 0 ? (
            <button
              type="button"
              data-testid="commit-stage-all-cta"
              onClick={onStageAll}
              className="w-full h-10 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/50 text-emerald-200 font-semibold text-sm flex items-center justify-center gap-2 transition cursor-pointer shrink-0"
            >
              <Plus className="w-4 h-4" />
              Stage All Changes to Commit ({unstagedAll.length})
            </button>
          ) : (
            <button
              type="button"
              data-testid="commit-submit-btn"
              disabled={
                committing ||
                !summary.trim() ||
                (!amend && stagedList.length === 0) ||
                conflictedList.length > 0
              }
              onClick={() => {
                if (secretFindings.length > 0) {
                  setConfirmOverride(true);
                } else {
                  handleCommitClick(false);
                }
              }}
              className="w-full h-10 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 disabled:hover:bg-emerald-500 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition cursor-pointer shrink-0"
            >
              <Check className="w-4 h-4" />
              {committing
                ? 'Committing...'
                : amend
                  ? 'Amend previous commit'
                  : `Commit changes to ${status?.branch || 'HEAD'} (${stagedList.length})`}
            </button>
          )}
        </div>
      </div>
    </aside>
  );
});

function CommitFileTreeNode({
  node,
  depth,
  commitSha,
  activeDiffTarget,
  collapsedDirs,
  onToggleDir,
  onOpenDiff,
  onOpenFileHistory,
  onRestoreFile,
}: {
  node: FileTreeNode;
  depth: number;
  commitSha: string;
  activeDiffTarget?: { path: string; staged: boolean; commit?: string } | null;
  collapsedDirs: Record<string, boolean>;
  onToggleDir: (dir: string) => void;
  onOpenDiff: (opts: { path: string; staged: boolean; commit?: string }) => void;
  onOpenFileHistory: (path: string) => void;
  onRestoreFile: (sha: string, path: string) => void;
}) {
  const isDir = node.children.length > 0 && !node.file;
  const isCollapsed = collapsedDirs[node.fullPath] ?? false;

  if (isDir) {
    return (
      <div>
        <div
          onClick={() => onToggleDir(node.fullPath)}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
          className="py-1 pr-2 flex items-center gap-1.5 text-xs text-secondary hover:bg-hover cursor-pointer rounded"
        >
          {isCollapsed ? (
            <ChevronRight className="w-3 h-3 text-muted shrink-0" />
          ) : (
            <ChevronDown className="w-3 h-3 text-muted shrink-0" />
          )}
          {isCollapsed ? (
            <Folder className="w-3.5 h-3.5 text-muted shrink-0" />
          ) : (
            <FolderOpen className="w-3.5 h-3.5 text-muted shrink-0" />
          )}
          <span className="truncate font-mono text-[0.74rem]">{node.name}</span>
        </div>
        {!isCollapsed &&
          node.children.map((child) => (
            <CommitFileTreeNode
              key={child.fullPath}
              node={child}
              depth={depth + 1}
              commitSha={commitSha}
              activeDiffTarget={activeDiffTarget}
              collapsedDirs={collapsedDirs}
              onToggleDir={onToggleDir}
              onOpenDiff={onOpenDiff}
              onOpenFileHistory={onOpenFileHistory}
              onRestoreFile={onRestoreFile}
            />
          ))}
      </div>
    );
  }

  const f = node.file!;
  const active = isFileDiffActive(activeDiffTarget, f.path, false, commitSha);

  return (
    <div
      style={{ paddingLeft: `${depth * 12 + 8}px` }}
      onClick={() => onOpenDiff({ path: f.path, staged: false, commit: commitSha })}
      className={`group py-1.5 pr-2 flex items-center justify-between gap-2 cursor-pointer rounded border-l-2 ${
        active
          ? 'bg-cyan-500/15 border-l-cyan-400 text-primary'
          : 'border-l-transparent hover:bg-hover'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <FileStatusIcon status={f.status} />
        <span className="text-xs text-primary truncate font-mono">{node.name}</span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <div
          className="hidden group-hover:flex items-center gap-0.5"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => onOpenFileHistory(f.path)}
            title="File history"
            className="p-0.5 rounded hover:bg-card text-muted hover:text-cyan-300 cursor-pointer"
          >
            <History className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onRestoreFile(commitSha, f.path)}
            title="Restore file to working tree"
            className="p-0.5 rounded hover:bg-card text-muted hover:text-emerald-300 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        </div>
        <DiffStatBar additions={f.additions} deletions={f.deletions} />
      </div>
    </div>
  );
}

function WipFileTreeNode({
  node,
  depth,
  staged,
  activeDiffTarget,
  collapsedDirs,
  onToggleDir,
  onOpenDiff,
  onToggleStage,
  onDiscard,
}: {
  node: FileTreeNode<StatusFileEntry>;
  depth: number;
  staged: boolean;
  activeDiffTarget?: { path: string; staged: boolean; commit?: string } | null;
  collapsedDirs: Record<string, boolean>;
  onToggleDir: (dir: string) => void;
  onOpenDiff: (opts: { path: string; staged: boolean; commit?: string }) => void;
  onToggleStage: (path: string) => void;
  onDiscard?: (path: string) => void;
}) {
  const isDir = node.children.length > 0 && !node.file;
  const isCollapsed = collapsedDirs[node.fullPath] ?? false;

  if (isDir) {
    return (
      <div>
        <div
          onClick={() => onToggleDir(node.fullPath)}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
          className="py-1 pr-2 flex items-center gap-1.5 text-xs text-secondary hover:bg-hover cursor-pointer rounded"
        >
          {isCollapsed ? (
            <ChevronRight className="w-3 h-3 text-muted shrink-0" />
          ) : (
            <ChevronDown className="w-3 h-3 text-muted shrink-0" />
          )}
          {isCollapsed ? (
            <Folder className="w-3.5 h-3.5 text-muted shrink-0" />
          ) : (
            <FolderOpen className="w-3.5 h-3.5 text-muted shrink-0" />
          )}
          <span className="truncate font-mono text-[0.74rem]">{node.name}</span>
        </div>
        {!isCollapsed &&
          node.children.map((child) => (
            <WipFileTreeNode
              key={child.fullPath}
              node={child}
              depth={depth + 1}
              staged={staged}
              activeDiffTarget={activeDiffTarget}
              collapsedDirs={collapsedDirs}
              onToggleDir={onToggleDir}
              onOpenDiff={onOpenDiff}
              onToggleStage={onToggleStage}
              onDiscard={onDiscard}
            />
          ))}
      </div>
    );
  }

  const f = node.file!;
  const active = isFileDiffActive(activeDiffTarget, f.path, staged);

  return (
    <div
      style={{ paddingLeft: `${depth * 12 + 8}px` }}
      onClick={() => onOpenDiff({ path: f.path, staged })}
      data-testid={`wip-file-${staged ? 'staged' : 'unstaged'}`}
      data-active-diff={active ? 'true' : undefined}
      className={`group py-1.5 pr-2 flex items-center justify-between gap-2 cursor-pointer rounded border-l-2 ${
        active
          ? 'bg-cyan-500/15 border-l-cyan-400 text-primary'
          : 'border-l-transparent hover:bg-hover'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <FileStatusIcon status={f.status} />
        <span className="text-xs text-primary truncate font-mono">{node.name}</span>
      </div>
      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
        {!staged && onDiscard && (
          <button
            type="button"
            onClick={() => onDiscard(f.path)}
            title="Discard changes"
            className="opacity-0 group-hover:opacity-100 p-1 rounded text-muted hover:text-rose-400 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          data-testid="wip-toggle-stage-btn"
          onClick={() => onToggleStage(f.path)}
          title={staged ? 'Unstage file' : 'Stage file'}
          className={`px-1.5 py-0.5 rounded-md border text-[0.72rem] font-medium flex items-center gap-1 cursor-pointer transition ${
            staged
              ? 'bg-panel border-subtle text-secondary hover:text-rose-300 hover:border-rose-500/40'
              : 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/20'
          }`}
        >
          {staged ? <Minus className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
          <span>{staged ? 'Unstage' : 'Stage'}</span>
        </button>
      </div>
    </div>
  );
}

function WipFileRow({
  file,
  staged,
  active,
  onOpenDiff,
  onToggleStage,
  onDiscard,
}: {
  file: StatusFileEntry;
  staged: boolean;
  active?: boolean;
  onOpenDiff: () => void;
  onToggleStage: () => void;
  onDiscard?: () => void;
}) {
  return (
    <div
      onClick={onOpenDiff}
      data-testid={`wip-file-${staged ? 'staged' : 'unstaged'}`}
      data-active-diff={active ? 'true' : undefined}
      className={`group py-1.5 px-2 flex items-center justify-between gap-2 cursor-pointer transition rounded border-l-2 ${
        active
          ? 'bg-cyan-500/15 border-l-cyan-400 text-primary'
          : 'border-l-transparent hover:bg-hover'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <FileStatusIcon status={file.status} />
        <div className="min-w-0">
          <div className="text-xs font-medium text-primary truncate">{basename(file.path)}</div>
          {dirname(file.path) && (
            <div className="text-[0.7rem] text-muted truncate font-mono">{dirname(file.path)}</div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
        {!staged && onDiscard && (
          <button
            type="button"
            onClick={onDiscard}
            title="Discard changes"
            className="opacity-0 group-hover:opacity-100 p-1 rounded text-muted hover:text-rose-400 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          data-testid="wip-toggle-stage-btn"
          onClick={onToggleStage}
          title={staged ? 'Unstage file' : 'Stage file'}
          className={`px-1.5 py-0.5 rounded-md border text-[0.72rem] font-medium flex items-center gap-1 cursor-pointer transition ${
            staged
              ? 'bg-panel border-subtle text-secondary hover:text-rose-300 hover:border-rose-500/40'
              : 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/20'
          }`}
        >
          {staged ? <Minus className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
          <span>{staged ? 'Unstage' : 'Stage'}</span>
        </button>
      </div>
    </div>
  );
}
