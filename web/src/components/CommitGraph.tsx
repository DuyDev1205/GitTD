import { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Tag,
  Terminal,
  X,
} from 'lucide-react';
import type { CommitNode, GraphResponse, RefBadge, StatusResponse } from '../types/api';
import { avatarColor, formatRelativeTime, getInitials, railColor } from '../utils/format';

interface CommitGraphProps {
  graph: GraphResponse | null;
  status: StatusResponse | null;
  selectedSha: string | null; // null = WIP selected when WIP exists, or explicit 'WIP'
  inspectorMode: 'wip' | 'commit';
  search: string;
  branchFilter: string | null;
  onSearchChange: (val: string) => void;
  onClearBranchFilter: () => void;
  onSelectWip: () => void;
  onSelectCommit: (sha: string) => void;
  onLoadMore: () => void;
  onCheckout: (target: string) => void;
  onCreateBranchAt: (sha: string) => void;
  onCreateTagAt: (sha: string) => void;
  onMergeRef: (target: string) => void;
  onRebaseOnto: (target: string) => void;
  onCherryPick: (sha: string) => void;
  onRevert: (sha: string) => void;
  onReset: (sha: string, mode: 'soft' | 'mixed' | 'hard') => void;
  onCopySha: (sha: string) => void;
}

const ROW_HEIGHT = 38;
const LANE_WIDTH = 18;
const GRAPH_PAD_X = 18;

export function CommitGraph({
  graph,
  status,
  selectedSha,
  inspectorMode,
  search,
  branchFilter,
  onSearchChange,
  onClearBranchFilter,
  onSelectWip,
  onSelectCommit,
  onLoadMore,
  onCheckout,
  onCreateBranchAt,
  onCreateTagAt,
  onMergeRef,
  onRebaseOnto,
  onCherryPick,
  onRevert,
  onReset,
  onCopySha,
}: CommitGraphProps) {
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    node: CommitNode;
  } | null>(null);

  useEffect(() => {
    const close = () => setContextMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  const nodes = graph?.nodes ?? [];
  const wipCount =
    (status?.staged.length ?? 0) +
    (status?.unstaged.length ?? 0) +
    (status?.untracked.length ?? 0) +
    (status?.conflicted.length ?? 0);
  const showWipRow = wipCount > 0 && !search.trim();

  const rowOffset = showWipRow ? 1 : 0;
  const totalRows = nodes.length + rowOffset;
  const maxLanes = Math.max(1, graph?.max_lanes ?? 1);
  const svgWidth = Math.max(76, GRAPH_PAD_X * 2 + maxLanes * LANE_WIDTH);
  const svgHeight = Math.max(ROW_HEIGHT, totalRows * ROW_HEIGHT);

  const shaToRow = useMemo(() => {
    const map = new Map<string, { row: number; lane: number; color: number }>();
    nodes.forEach((n, idx) => {
      map.set(n.sha, { row: idx + rowOffset, lane: n.lane, color: n.color_index });
    });
    return map;
  }, [nodes, rowOffset]);

  const headRowInfo = graph?.head_sha ? shaToRow.get(graph.head_sha) : nodes[0] ? { row: rowOffset, lane: nodes[0].lane, color: nodes[0].color_index } : undefined;

  return (
    <section className="flex-1 min-w-[360px] bg-canvas flex flex-col overflow-hidden">
      {/* Graph Sub-header: Search, Branch Filter, Repo State */}
      <div className="h-9 px-3 bg-panel/70 border-b border-subtle flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search commits, authors, SHAs, refs..."
              className="w-full pl-8 pr-7 py-1 rounded-md bg-input border border-subtle focus:border-cyan-500/60 focus:outline-none text-xs text-primary placeholder:text-muted"
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {branchFilter && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-[11px] font-mono text-cyan-300">
              <GitBranch className="w-3 h-3" />
              {branchFilter}
              <button type="button" onClick={onClearBranchFilter} className="hover:text-white cursor-pointer">
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] text-muted shrink-0">
          {graph?.is_detached && (
            <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 font-semibold">
              DETACHED HEAD
            </span>
          )}
          <span className="font-mono">
            {nodes.length} commit{nodes.length === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      {/* Column Headers */}
      <div className="h-7 px-3 bg-panel/40 border-b border-subtle flex items-center text-[10px] font-bold uppercase tracking-wider text-muted select-none shrink-0">
        <div style={{ width: svgWidth }} className="shrink-0">
          Graph
        </div>
        <div className="flex-1 min-w-0 px-2">Commit & Refs</div>
        <div className="w-32 hidden md:block px-2">Author</div>
        <div className="w-20 text-right px-2 hidden sm:block">Date</div>
        <div className="w-16 text-right pl-2">SHA</div>
      </div>

      {/* Scrollable Graph + Commit Rows */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden relative">
        <div className="relative" style={{ minHeight: svgHeight }}>
          {/* SVG Rail & Node Layer */}
          <svg
            width={svgWidth}
            height={svgHeight}
            className="absolute top-0 left-3 pointer-events-none z-10"
          >
            <defs>
              <filter id="node-glow" x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur stdDeviation="2.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* WIP -> HEAD dashed connector */}
            {showWipRow && headRowInfo && (
              <path
                d={bezierPath(
                  GRAPH_PAD_X + headRowInfo.lane * LANE_WIDTH,
                  ROW_HEIGHT / 2,
                  GRAPH_PAD_X + headRowInfo.lane * LANE_WIDTH,
                  headRowInfo.row * ROW_HEIGHT + ROW_HEIGHT / 2,
                )}
                fill="none"
                stroke="#f59e0b"
                strokeWidth={2.2}
                strokeDasharray="4 3"
                opacity={0.9}
              />
            )}

            {/* Commit DAG edges */}
            {nodes.map((node, idx) => {
              const fromRow = idx + rowOffset;
              const x1 = GRAPH_PAD_X + node.lane * LANE_WIDTH;
              const y1 = fromRow * ROW_HEIGHT + ROW_HEIGHT / 2;

              if (node.edges && node.edges.length > 0) {
                return node.edges.map((edge, eIdx) => {
                  const target = shaToRow.get(edge.to_sha);
                  if (!target) return null;
                  const x2 = GRAPH_PAD_X + target.lane * LANE_WIDTH;
                  const y2 = target.row * ROW_HEIGHT + ROW_HEIGHT / 2;
                  const stroke = railColor(edge.color_index);
                  return (
                    <path
                      key={`${node.sha}-${edge.to_sha}-${eIdx}`}
                      d={bezierPath(x1, y1, x2, y2)}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={2.2}
                      strokeLinecap="round"
                      opacity={0.9}
                    />
                  );
                });
              }

              return node.parents.map((parentSha, pIdx) => {
                const target = shaToRow.get(parentSha);
                if (!target) return null;
                const x2 = GRAPH_PAD_X + target.lane * LANE_WIDTH;
                const y2 = target.row * ROW_HEIGHT + ROW_HEIGHT / 2;
                const stroke = railColor(pIdx === 0 ? node.color_index : target.color);
                return (
                  <path
                    key={`${node.sha}-${parentSha}`}
                    d={bezierPath(x1, y1, x2, y2)}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={2.2}
                    strokeLinecap="round"
                    opacity={0.9}
                  />
                );
              });
            })}

            {/* WIP Node Circle */}
            {showWipRow && (
              <g>
                <circle
                  cx={GRAPH_PAD_X + (headRowInfo?.lane ?? 0) * LANE_WIDTH}
                  cy={ROW_HEIGHT / 2}
                  r={6.5}
                  fill="var(--bg-canvas)"
                  stroke="#f59e0b"
                  strokeWidth={2.4}
                  strokeDasharray="3 2"
                  filter="url(#node-glow)"
                />
                <circle
                  cx={GRAPH_PAD_X + (headRowInfo?.lane ?? 0) * LANE_WIDTH}
                  cy={ROW_HEIGHT / 2}
                  r={2.5}
                  fill="#f59e0b"
                />
              </g>
            )}

            {/* Commit Node Circles */}
            {nodes.map((node, idx) => {
              const cx = GRAPH_PAD_X + node.lane * LANE_WIDTH;
              const cy = (idx + rowOffset) * ROW_HEIGHT + ROW_HEIGHT / 2;
              const color = railColor(node.color_index);
              const isSelected = inspectorMode === 'commit' && selectedSha === node.sha;
              const isHead = node.sha === graph?.head_sha;
              const isMerge = node.parents.length > 1;

              return (
                <g key={node.sha}>
                  {(isSelected || isHead) && (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={8.5}
                      fill={color}
                      opacity={0.22}
                    />
                  )}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isMerge ? 5.8 : 5}
                    fill={isMerge ? 'var(--bg-canvas)' : color}
                    stroke={isMerge ? color : 'var(--bg-canvas)'}
                    strokeWidth={isMerge ? 2.6 : 1.8}
                    filter={isSelected ? 'url(#node-glow)' : undefined}
                  />
                </g>
              );
            })}
          </svg>

          {/* Row List */}
          <div>
            {showWipRow && (
              <div
                onClick={onSelectWip}
                style={{ height: ROW_HEIGHT }}
                className={`px-3 flex items-center cursor-pointer border-b border-subtle/50 transition ${
                  inspectorMode === 'wip'
                    ? 'bg-amber-500/12 border-l-2 border-l-amber-400'
                    : 'hover:bg-hover/70'
                }`}
              >
                <div style={{ width: svgWidth }} className="shrink-0" />
                <div className="flex-1 min-w-0 px-2 flex items-center gap-2">
                  <span className="text-xs font-bold text-amber-300">
                    // WIP — Working Tree Changes
                  </span>
                  <div className="flex items-center gap-1.5 text-[10px] font-mono">
                    {(status?.conflicted.length ?? 0) > 0 && (
                      <span className="px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40">
                        {status!.conflicted.length} conflict
                      </span>
                    )}
                    {(status?.staged.length ?? 0) > 0 && (
                      <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                        {status!.staged.length} staged
                      </span>
                    )}
                    {(status?.unstaged.length ?? 0) > 0 && (
                      <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40">
                        {status!.unstaged.length} modified
                      </span>
                    )}
                    {(status?.untracked.length ?? 0) > 0 && (
                      <span className="px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/40">
                        {status!.untracked.length} untracked
                      </span>
                    )}
                  </div>
                </div>
                <div className="w-16 text-right pl-2 font-mono text-[11px] text-amber-300">
                  index
                </div>
              </div>
            )}

            {nodes.map((node) => {
              const isSelected = inspectorMode === 'commit' && selectedSha === node.sha;
              const color = railColor(node.color_index);

              return (
                <div
                  key={node.sha}
                  onClick={() => onSelectCommit(node.sha)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onSelectCommit(node.sha);
                    setContextMenu({ x: e.clientX, y: e.clientY, node });
                  }}
                  style={{ height: ROW_HEIGHT }}
                  className={`px-3 flex items-center cursor-pointer border-b border-subtle/35 transition ${
                    isSelected
                      ? 'bg-active/90 border-l-2 border-l-emerald-400'
                      : 'hover:bg-hover/65'
                  }`}
                >
                  <div style={{ width: svgWidth }} className="shrink-0" />

                  {/* Ref pills + Commit Summary + GPG + CI */}
                  <div className="flex-1 min-w-0 px-2 flex items-center gap-1.5">
                    {node.refs.map((refBadge, idx) => (
                      <RefPill key={`${refBadge.name}-${idx}`} badge={refBadge} railColor={color} />
                    ))}

                    <span className="text-[12.5px] text-primary truncate font-medium">
                      {node.summary}
                    </span>

                    {node.gpg_status && (node.gpg_status === 'good' || node.gpg_status === 'G') && (
                      <span title={`GPG Verified${node.gpg_signer ? `: ${node.gpg_signer}` : ''}`} className="shrink-0">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      </span>
                    )}
                    {node.gpg_status && (node.gpg_status === 'bad' || node.gpg_status === 'B') && (
                      <span title="Bad GPG Signature" className="shrink-0">
                        <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
                      </span>
                    )}
                    {node.ci_status && (
                      <span
                        title={`CI: ${node.ci_status}`}
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          node.ci_status === 'success'
                            ? 'bg-emerald-400'
                            : node.ci_status === 'failure'
                              ? 'bg-rose-400'
                              : 'bg-amber-400 animate-pulse'
                        }`}
                      />
                    )}
                  </div>

                  {/* Author */}
                  <div className="w-32 hidden md:flex items-center gap-1.5 px-2 min-w-0 shrink-0">
                    <span
                      style={{ backgroundColor: `${avatarColor(node.author_name)}25`, color: avatarColor(node.author_name), borderColor: `${avatarColor(node.author_name)}55` }}
                      className="w-5 h-5 rounded-full border text-[9px] font-bold inline-flex items-center justify-center shrink-0"
                    >
                      {getInitials(node.author_name)}
                    </span>
                    <span className="text-xs text-secondary truncate">{node.author_name}</span>
                  </div>

                  {/* Relative Date */}
                  <div className="w-20 text-right px-2 text-[11px] text-muted hidden sm:block shrink-0">
                    {formatRelativeTime(node.author_date)}
                  </div>

                  {/* Short SHA */}
                  <div className="w-16 text-right pl-2 font-mono text-[11px] text-cyan-400 shrink-0">
                    {node.short_sha}
                  </div>
                </div>
              );
            })}

            {nodes.length === 0 && (
              <div className="py-16 text-center text-muted text-xs">
                No commits match your current filter.
              </div>
            )}

            {graph?.has_more && (
              <div className="py-3 flex justify-center">
                <button
                  type="button"
                  onClick={onLoadMore}
                  className="px-3 py-1.5 rounded-md bg-card border border-subtle hover:border-cyan-500/50 text-xs text-secondary hover:text-primary cursor-pointer"
                >
                  Load older commits...
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Right-click Commit Context Menu */}
      {contextMenu && (
        <div
          style={{
            top: Math.min(contextMenu.y, window.innerHeight - 330),
            left: Math.min(contextMenu.x, window.innerWidth - 230),
          }}
          className="fixed z-50 w-56 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs select-none"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1.5 border-b border-subtle flex items-center justify-between">
            <span className="font-mono text-[11px] text-cyan-400">{contextMenu.node.short_sha}</span>
            <span className="text-[10px] text-muted truncate max-w-[120px]">{contextMenu.node.author_name}</span>
          </div>
          <ContextItem
            icon={<GitCommitHorizontal className="w-3.5 h-3.5 text-emerald-400" />}
            label="Checkout This Commit"
            onClick={() => {
              const localRef = contextMenu.node.refs.find((r) => r.kind === 'local');
              onCheckout(localRef ? localRef.name : contextMenu.node.sha);
              setContextMenu(null);
            }}
          />
          <ContextItem
            icon={<GitBranch className="w-3.5 h-3.5 text-violet-400" />}
            label="Create Branch Here..."
            onClick={() => {
              onCreateBranchAt(contextMenu.node.sha);
              setContextMenu(null);
            }}
          />
          <ContextItem
            icon={<Tag className="w-3.5 h-3.5 text-amber-400" />}
            label="Create Tag Here..."
            onClick={() => {
              onCreateTagAt(contextMenu.node.sha);
              setContextMenu(null);
            }}
          />
          <div className="my-1 border-t border-subtle" />
          <ContextItem
            icon={<GitMerge className="w-3.5 h-3.5 text-cyan-400" />}
            label="Merge into HEAD"
            onClick={() => {
              const localRef = contextMenu.node.refs.find((r) => r.kind === 'local');
              onMergeRef(localRef ? localRef.name : contextMenu.node.sha);
              setContextMenu(null);
            }}
          />
          <ContextItem
            icon={<Terminal className="w-3.5 h-3.5 text-violet-300" />}
            label="Rebase HEAD onto Here"
            onClick={() => {
              onRebaseOnto(contextMenu.node.sha);
              setContextMenu(null);
            }}
          />
          <ContextItem
            icon={<GitCommitHorizontal className="w-3.5 h-3.5 text-emerald-300" />}
            label="Cherry-Pick Commit"
            onClick={() => {
              onCherryPick(contextMenu.node.sha);
              setContextMenu(null);
            }}
          />
          <ContextItem
            icon={<RotateCcw className="w-3.5 h-3.5 text-amber-300" />}
            label="Revert Commit"
            onClick={() => {
              onRevert(contextMenu.node.sha);
              setContextMenu(null);
            }}
          />
          <div className="my-1 border-t border-subtle" />
          <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
            Reset HEAD to Here
          </div>
          <div className="px-2 pb-1 grid grid-cols-3 gap-1">
            {(['soft', 'mixed', 'hard'] as const).map((resetMode) => (
              <button
                key={resetMode}
                type="button"
                onClick={() => {
                  onReset(contextMenu.node.sha, resetMode);
                  setContextMenu(null);
                }}
                className={`px-1.5 py-1 rounded text-[11px] font-medium border cursor-pointer capitalize ${
                  resetMode === 'hard'
                    ? 'bg-rose-500/15 border-rose-500/40 text-rose-300 hover:bg-rose-500/25'
                    : 'bg-panel border-subtle text-secondary hover:text-primary hover:border-strong'
                }`}
              >
                {resetMode}
              </button>
            ))}
          </div>
          <div className="my-1 border-t border-subtle" />
          <ContextItem
            icon={<Copy className="w-3.5 h-3.5 text-secondary" />}
            label="Copy Full SHA"
            onClick={() => {
              onCopySha(contextMenu.node.sha);
              setContextMenu(null);
            }}
          />
        </div>
      )}
    </section>
  );
}

function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  if (Math.abs(x1 - x2) < 0.5) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const dy = Math.abs(y2 - y1);
  const ctrlOffset = Math.min(28, Math.max(14, dy * 0.45));
  return `M ${x1} ${y1} C ${x1} ${y1 + ctrlOffset}, ${x2} ${y2 - ctrlOffset}, ${x2} ${y2}`;
}

function RefPill({ badge, railColor: color }: { badge: RefBadge; railColor: string }) {
  if (badge.kind === 'tag') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/40 shrink-0">
        <Tag className="w-2.5 h-2.5" />
        {badge.name}
      </span>
    );
  }
  if (badge.kind === 'remote') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 shrink-0">
        {badge.name}
      </span>
    );
  }
  if (badge.kind === 'stash') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-violet-500/15 text-violet-300 border border-violet-500/35 shrink-0">
        {badge.name}
      </span>
    );
  }
  return (
    <span
      style={
        badge.is_head
          ? undefined
          : ({
              '--rail-color': color,
              backgroundColor: `${color}1f`,
              borderColor: `${color}60`,
              color,
            } as React.CSSProperties)
      }
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border shrink-0 ${
        badge.is_head
          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/60'
          : 'ref-pill-local'
      }`}
    >
      {badge.is_head && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
      {badge.name}
    </span>
  );
}

function ContextItem({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full px-3 py-1.5 flex items-center gap-2 text-left text-primary hover:bg-hover transition cursor-pointer"
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
