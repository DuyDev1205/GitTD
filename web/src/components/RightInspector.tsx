import { useMemo, useState } from 'react';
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
  KeyRound,
  List,
  Minus,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  CommitDetailResponse,
  CommitFileChange,
  SecretFinding,
  StatusFileEntry,
  StatusResponse,
} from '../types/api';
import {
  avatarColor,
  basename,
  dirname,
  formatFullDate,
  getInitials,
  statusBadgeMeta,
} from '../utils/format';

interface RightInspectorProps {
  width: number;
  mode: 'wip' | 'commit';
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
  onOpenConflict: (path: string) => void;
  onCopySha: (sha: string) => void;
  onAbortOperation: (op: string) => void;
}

const CONVENTIONAL_CHIPS = ['feat', 'fix', 'sec', 'refactor', 'docs', 'chore'];

interface FileTreeNode {
  name: string;
  fullPath: string;
  file?: CommitFileChange;
  children: FileTreeNode[];
}

function buildFileTree(files: CommitFileChange[]): FileTreeNode[] {
  const root: FileTreeNode[] = [];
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
  const sortTree = (nodes: FileTreeNode[]) => {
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

export function RightInspector({
  width,
  mode,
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
  onOpenConflict,
  onCopySha,
  onAbortOperation,
}: RightInspectorProps) {
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');
  const [amend, setAmend] = useState(false);
  const [sign, setSign] = useState(gpgDefaultEnabled);
  const [committing, setCommitting] = useState(false);
  const [confirmOverride, setConfirmOverride] = useState(false);
  const [showRawGpg, setShowRawGpg] = useState(false);
  const [fileViewMode, setFileViewMode] = useState<'path' | 'tree'>('path');
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});

  const unstagedAll = [...(status?.unstaged ?? []), ...(status?.untracked ?? [])];
  const stagedList = status?.staged ?? [];
  const conflictedList = status?.conflicted ?? [];

  const fileTree = useMemo(
    () => buildFileTree(commitDetail?.files ?? []),
    [commitDetail?.files],
  );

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

  if (mode === 'commit' && commitDetail) {
    const { commit, files, raw_gpg_output } = commitDetail;
    const isGoodGpg = commit.gpg_status === 'good' || commit.gpg_status === 'G';

    const modCount = files.filter((f) => f.status === 'M' || f.status === 'R').length;
    const addCount = files.filter((f) => f.status === 'A' || f.status === '?').length;
    const delCount = files.filter((f) => f.status === 'D').length;

    return (
      <aside
        style={{ width }}
        className="bg-panel border-l border-subtle flex flex-col shrink-0 overflow-hidden"
      >
        {/* GitKraken-style Commit Header */}
        <div className="h-9 px-3 border-b border-subtle flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5 text-xs font-mono">
            <GitCommitHorizontal className="w-3.5 h-3.5 text-cyan-400" />
            <span className="text-muted">commit:</span>
            <span className="font-bold text-cyan-300">{commit.short_sha}</span>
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
            className="text-[11px] px-2 py-0.5 rounded bg-card border border-subtle hover:border-amber-500/50 text-amber-300 cursor-pointer"
          >
            View WIP
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {/* Commit Message Box */}
          <div className="rounded-lg bg-card border border-subtle p-3 space-y-2">
            <div className="text-sm font-semibold text-primary leading-snug">{commit.summary}</div>
            {commit.body && (
              <p className="text-xs text-secondary whitespace-pre-wrap leading-relaxed bg-canvas/50 p-2 rounded border border-subtle">
                {commit.body}
              </p>
            )}

            {/* Author + Authored Date + Clickable Parents */}
            <div className="pt-2 border-t border-subtle space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    style={{
                      backgroundColor: `${avatarColor(commit.author_name)}25`,
                      color: avatarColor(commit.author_name),
                      borderColor: `${avatarColor(commit.author_name)}55`,
                    }}
                    className="w-6 h-6 rounded-full border text-[10px] font-bold inline-flex items-center justify-center shrink-0"
                  >
                    {getInitials(commit.author_name)}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-primary truncate">{commit.author_name}</div>
                    <div className="text-[10px] text-muted truncate">
                      authored {formatFullDate(commit.author_date)}
                    </div>
                  </div>
                </div>
              </div>

              {commit.parents.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap text-[11px] font-mono pt-1">
                  <span className="text-muted">parent:</span>
                  {commit.parents.map((pSha) => (
                    <button
                      key={pSha}
                      type="button"
                      onClick={() => onSelectCommit(pSha)}
                      title={`Jump to parent ${pSha}`}
                      className="px-1.5 py-0.5 rounded bg-panel border border-subtle hover:border-cyan-500/60 text-cyan-300 cursor-pointer"
                    >
                      {pSha.slice(0, 7)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* GPG Status */}
          <div
            onClick={() => setShowRawGpg((v) => !v)}
            className={`rounded-lg border p-2.5 cursor-pointer transition ${
              isGoodGpg
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                : 'bg-card border-subtle text-secondary'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-medium">
              <span className="flex items-center gap-1.5">
                {isGoodGpg ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                ) : (
                  <KeyRound className="w-4 h-4 text-muted" />
                )}
                {isGoodGpg
                  ? `Verified GPG Signature${commit.gpg_signer ? ` (${commit.gpg_signer})` : ''}`
                  : 'Unsigned or Unverified Commit'}
              </span>
              <span className="text-[10px] text-muted">{showRawGpg ? 'Hide' : 'Details'}</span>
            </div>
            {showRawGpg && raw_gpg_output && (
              <pre className="mt-2 text-[10.5px] font-mono text-secondary whitespace-pre-wrap bg-input p-2 rounded border border-subtle">
                {raw_gpg_output}
              </pre>
            )}
          </div>

          {/* Colored Diff Summary & Path | Tree Toggle */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <div className="flex items-center gap-2 text-[11px] font-mono">
                {modCount > 0 && <span className="text-amber-300">{modCount} modified</span>}
                {addCount > 0 && <span className="text-emerald-300">{addCount} added</span>}
                {delCount > 0 && <span className="text-rose-300">{delCount} deleted</span>}
                {files.length === 0 && <span className="text-muted">0 files</span>}
              </div>

              <div className="flex rounded-md bg-canvas border border-subtle p-0.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => setFileViewMode('path')}
                  className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                    fileViewMode === 'path' ? 'bg-card text-cyan-300 font-semibold' : 'text-muted hover:text-primary'
                  }`}
                >
                  <List className="w-3 h-3" />
                  Path
                </button>
                <button
                  type="button"
                  onClick={() => setFileViewMode('tree')}
                  className={`px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer ${
                    fileViewMode === 'tree' ? 'bg-card text-cyan-300 font-semibold' : 'text-muted hover:text-primary'
                  }`}
                >
                  <FolderTree className="w-3 h-3" />
                  Tree
                </button>
              </div>
            </div>

            <div className="rounded-lg bg-card border border-subtle divide-y divide-subtle/60 overflow-hidden">
              {fileViewMode === 'path' ? (
                files.map((f) => {
                  const badge = statusBadgeMeta(f.status);
                  return (
                    <div
                      key={f.path}
                      onClick={() => onOpenDiff({ path: f.path, staged: false, commit: commit.sha })}
                      className="px-2.5 py-2 flex items-center justify-between gap-2 hover:bg-hover cursor-pointer transition"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-5 h-5 rounded border text-[10px] font-mono font-bold inline-flex items-center justify-center shrink-0 ${badge.colorClass}`}
                        >
                          {badge.label}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-primary truncate">{basename(f.path)}</div>
                          {dirname(f.path) && (
                            <div className="text-[10px] text-muted truncate font-mono">{dirname(f.path)}</div>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 font-mono text-[11px] shrink-0">
                        {f.additions > 0 && <span className="text-emerald-400">+{f.additions}</span>}
                        {f.deletions > 0 && <span className="text-rose-400">-{f.deletions}</span>}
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
                      collapsedDirs={collapsedDirs}
                      onToggleDir={(dir) =>
                        setCollapsedDirs((prev) => ({ ...prev, [dir]: !prev[dir] }))
                      }
                      onOpenDiff={onOpenDiff}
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
      <div className="h-9 px-3 border-b border-subtle flex items-center justify-between shrink-0">
        <span className="text-[11px] font-bold uppercase tracking-wider text-secondary">
          Working Tree — {status?.branch || 'HEAD'}
        </span>
        {status?.repo_state && status.repo_state !== 'clean' && (
          <button
            type="button"
            onClick={() => onAbortOperation(status.repo_state)}
            className="text-[10px] px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-300 hover:bg-rose-500/30 font-semibold uppercase cursor-pointer"
          >
            Abort {status.repo_state}
          </button>
        )}
      </div>

      {/* Scrollable File Lists */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {/* Conflicted Files */}
        {conflictedList.length > 0 && (
          <div className="rounded-lg bg-rose-500/10 border border-rose-500/40 overflow-hidden">
            <div className="px-2.5 py-1.5 bg-rose-500/15 border-b border-rose-500/30 flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
                <FileWarning className="w-3.5 h-3.5" />
                Merge Conflicts ({conflictedList.length})
              </span>
            </div>
            <div className="divide-y divide-rose-500/20">
              {conflictedList.map((f) => (
                <div
                  key={f.path}
                  className="px-2.5 py-2 flex items-center justify-between gap-2 hover:bg-rose-500/10"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-primary truncate">{basename(f.path)}</div>
                    <div className="text-[10px] text-rose-200 truncate font-mono">{f.path}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenConflict(f.path)}
                    className="px-2 py-1 rounded bg-rose-500 text-white text-[11px] font-semibold hover:bg-rose-400 shrink-0 cursor-pointer"
                  >
                    Resolve 3-Way
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Unstaged Files */}
        <div className="rounded-lg bg-card border border-subtle overflow-hidden">
          <div className="px-2.5 py-1.5 bg-panel/60 border-b border-subtle flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
              Unstaged Files ({unstagedAll.length})
            </span>
            {unstagedAll.length > 0 && (
              <button
                type="button"
                onClick={onStageAll}
                className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25 font-medium cursor-pointer"
              >
                Stage All
              </button>
            )}
          </div>
          {unstagedAll.length === 0 ? (
            <div className="px-3 py-3 text-xs text-muted text-center">No unstaged changes</div>
          ) : (
            <div className="divide-y divide-subtle/50">
              {unstagedAll.map((f) => (
                <WipFileRow
                  key={f.path}
                  file={f}
                  staged={false}
                  onOpenDiff={() => onOpenDiff({ path: f.path, staged: false })}
                  onToggleStage={() => onStageFiles([f.path])}
                  onDiscard={() => onDiscardFiles([f.path])}
                />
              ))}
            </div>
          )}
        </div>

        {/* Staged Files */}
        <div className="rounded-lg bg-card border border-subtle overflow-hidden">
          <div className="px-2.5 py-1.5 bg-panel/60 border-b border-subtle flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
              Staged Files ({stagedList.length})
            </span>
            {stagedList.length > 0 && (
              <button
                type="button"
                onClick={onUnstageAll}
                className="text-[10px] px-2 py-0.5 rounded bg-panel border border-subtle hover:border-strong text-secondary hover:text-primary font-medium cursor-pointer"
              >
                Unstage All
              </button>
            )}
          </div>
          {stagedList.length === 0 ? (
            <div className="px-3 py-3 text-xs text-muted text-center">Stage files below to commit</div>
          ) : (
            <div className="divide-y divide-subtle/50">
              {stagedList.map((f) => (
                <WipFileRow
                  key={f.path}
                  file={f}
                  staged={true}
                  onOpenDiff={() => onOpenDiff({ path: f.path, staged: true })}
                  onToggleStage={() => onUnstageFiles([f.path])}
                />
              ))}
            </div>
          )}
        </div>

        {/* Pre-Commit Secret Guard Alert Banner */}
        {secretFindings.length > 0 && (
          <div className="rounded-lg bg-rose-500/12 border border-rose-500/45 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-rose-300 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-rose-400" />
                Pre-Commit Secret Guard ({secretFindings.length})
              </span>
              <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-rose-500/25 text-rose-200">
                Blocked
              </span>
            </div>
            <p className="text-[11px] text-rose-200">
              Sensitive tokens detected in staged changes. Unstage or remove before committing:
            </p>
            <div className="space-y-1 max-h-28 overflow-y-auto">
              {secretFindings.map((finding, idx) => (
                <div
                  key={`${finding.rule_id}-${idx}`}
                  className="px-2 py-1 rounded bg-input/90 border border-rose-500/30 text-[11px] font-mono"
                >
                  <div className="flex items-center justify-between text-rose-300">
                    <span>{finding.rule_id}</span>
                    <span className="text-[10px] text-muted">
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

      {/* Commit Composer */}
      <div className="p-3 bg-card/70 border-t border-subtle space-y-2 shrink-0">
        <div className="flex items-center gap-1 flex-wrap">
          {CONVENTIONAL_CHIPS.map((prefix) => (
            <button
              key={prefix}
              type="button"
              onClick={() => {
                if (!summary.startsWith(`${prefix}:`) && !summary.startsWith(`${prefix}(`)) {
                  setSummary(`${prefix}: ${summary}`);
                }
              }}
              className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-panel border border-subtle hover:border-cyan-500/50 text-secondary hover:text-cyan-300 transition cursor-pointer"
            >
              {prefix}
            </button>
          ))}
        </div>

        <div className="relative">
          <input
            type="text"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Commit summary (e.g. feat: add SVG graph rails)"
            className="w-full px-2.5 py-1.5 pr-12 rounded-md bg-input border border-subtle focus:border-emerald-500/60 focus:outline-none text-xs text-primary placeholder:text-muted"
          />
          <span
            className={`absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono ${
              summary.length > 72 ? 'text-rose-400' : summary.length > 50 ? 'text-amber-400' : 'text-muted'
            }`}
          >
            {summary.length}/72
          </span>
        </div>

        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          placeholder="Extended commit description (optional)"
          className="w-full px-2.5 py-1.5 rounded-md bg-input border border-subtle focus:border-emerald-500/60 focus:outline-none text-xs text-primary placeholder:text-muted resize-none"
        />

        <div className="flex items-center justify-between text-[11px] text-secondary">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={amend}
              onChange={(e) => setAmend(e.target.checked)}
              className="accent-amber-500 rounded"
            />
            <span>Amend</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={sign}
              onChange={(e) => setSign(e.target.checked)}
              className="accent-emerald-500 rounded"
            />
            <Sparkles className="w-3 h-3 text-emerald-400" />
            <span>GPG Sign</span>
          </label>
        </div>

        {confirmOverride ? (
          <div className="p-2 rounded bg-rose-500/15 border border-rose-500/45 space-y-1.5">
            <div className="text-[11px] text-rose-200 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              <span>Secret Guard flagged staged tokens. Override anyway?</span>
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => handleCommitClick(true)}
                className="flex-1 py-1 rounded bg-rose-500 hover:bg-rose-400 text-white text-[11px] font-semibold cursor-pointer"
              >
                Commit Anyway
              </button>
              <button
                type="button"
                onClick={() => setConfirmOverride(false)}
                className="px-2.5 py-1 rounded bg-panel border border-subtle text-[11px] text-secondary cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={committing || !summary.trim() || (!amend && stagedList.length === 0) || conflictedList.length > 0}
            onClick={() => {
              if (secretFindings.length > 0) {
                setConfirmOverride(true);
              } else {
                handleCommitClick(false);
              }
            }}
            className="w-full py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 disabled:hover:bg-emerald-500 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            {committing
              ? 'Committing...'
              : amend
                ? 'Amend Previous Commit'
                : `Commit ${stagedList.length} Staged File${stagedList.length === 1 ? '' : 's'}`}
          </button>
        )}
      </div>
    </aside>
  );
}

function CommitFileTreeNode({
  node,
  depth,
  commitSha,
  collapsedDirs,
  onToggleDir,
  onOpenDiff,
}: {
  node: FileTreeNode;
  depth: number;
  commitSha: string;
  collapsedDirs: Record<string, boolean>;
  onToggleDir: (dir: string) => void;
  onOpenDiff: (opts: { path: string; staged: boolean; commit?: string }) => void;
}) {
  const isDir = node.children.length > 0 && !node.file;
  const isCollapsed = collapsedDirs[node.fullPath] ?? false;

  if (isDir) {
    return (
      <div>
        <div
          onClick={() => onToggleDir(node.fullPath)}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          className="py-1 pr-2 flex items-center gap-1.5 text-xs text-secondary hover:bg-hover cursor-pointer"
        >
          {isCollapsed ? (
            <ChevronRight className="w-3 h-3 text-muted shrink-0" />
          ) : (
            <ChevronDown className="w-3 h-3 text-muted shrink-0" />
          )}
          {isCollapsed ? (
            <Folder className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
          ) : (
            <FolderOpen className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
          )}
          <span className="truncate font-mono text-[11px]">{node.name}</span>
        </div>
        {!isCollapsed &&
          node.children.map((child) => (
            <CommitFileTreeNode
              key={child.fullPath}
              node={child}
              depth={depth + 1}
              commitSha={commitSha}
              collapsedDirs={collapsedDirs}
              onToggleDir={onToggleDir}
              onOpenDiff={onOpenDiff}
            />
          ))}
      </div>
    );
  }

  const f = node.file!;
  const badge = statusBadgeMeta(f.status);

  return (
    <div
      style={{ paddingLeft: `${depth * 12 + 10}px` }}
      onClick={() => onOpenDiff({ path: f.path, staged: false, commit: commitSha })}
      className="py-1.5 pr-2.5 flex items-center justify-between gap-2 hover:bg-hover cursor-pointer"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={`w-4 h-4 rounded border text-[9px] font-mono font-bold inline-flex items-center justify-center shrink-0 ${badge.colorClass}`}
        >
          {badge.label}
        </span>
        <span className="text-xs text-primary truncate font-mono">{node.name}</span>
      </div>
      <div className="flex items-center gap-1 font-mono text-[10px] shrink-0">
        {f.additions > 0 && <span className="text-emerald-400">+{f.additions}</span>}
        {f.deletions > 0 && <span className="text-rose-400">-{f.deletions}</span>}
      </div>
    </div>
  );
}

function WipFileRow({
  file,
  staged,
  onOpenDiff,
  onToggleStage,
  onDiscard,
}: {
  file: StatusFileEntry;
  staged: boolean;
  onOpenDiff: () => void;
  onToggleStage: () => void;
  onDiscard?: () => void;
}) {
  const badge = statusBadgeMeta(file.status);
  return (
    <div
      onClick={onOpenDiff}
      className="group px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-hover cursor-pointer transition"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          title={badge.title}
          className={`w-5 h-5 rounded border text-[10px] font-mono font-bold inline-flex items-center justify-center shrink-0 ${badge.colorClass}`}
        >
          {badge.label}
        </span>
        <div className="min-w-0">
          <div className="text-xs font-medium text-primary truncate">{basename(file.path)}</div>
          {dirname(file.path) && (
            <div className="text-[10px] text-muted truncate font-mono">{dirname(file.path)}</div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
        {!staged && onDiscard && (
          <button
            type="button"
            onClick={onDiscard}
            title="Discard changes"
            className="opacity-0 group-hover:opacity-100 p-1 rounded text-muted hover:text-rose-400 hover:bg-panel cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          onClick={onToggleStage}
          title={staged ? 'Unstage file' : 'Stage file'}
          className={`p-1 rounded border text-xs cursor-pointer transition ${
            staged
              ? 'bg-panel border-subtle text-secondary hover:text-rose-300 hover:border-rose-500/40'
              : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
          }`}
        >
          {staged ? <Minus className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
        </button>
      </div>
    </div>
  );
}
