import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Cloud,
  Copy,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Monitor,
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
  selectedSha: string | null;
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

const BRANCH_COL_WIDTH = 165;
const ROW_HEIGHT = 36;
const DIVIDER_HEIGHT = 24;
const LANE_WIDTH = 18;
const GRAPH_PAD_X = 16;

type TimelineItem =
  | { type: 'wip'; top: number; height: number }
  | { type: 'divider'; label: string; top: number; height: number }
  | { type: 'commit'; node: CommitNode; top: number; height: number };

function getDateGroupLabel(isoDate: string): string {
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) return 'Older';
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  const startWeek = startToday - 6 * 86_400_000;
  if (ts >= startToday) return 'Today';
  if (ts >= startYesterday) return 'Yesterday';
  if (ts >= startWeek) return 'This Week';
  return 'Older';
}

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

  const { items, totalHeight, shaToPos, wipCenterY } = useMemo(() => {
    const list: TimelineItem[] = [];
    const posMap = new Map<string, { cy: number; lane: number; color: number }>();
    let cursor = 0;
    let wipY = ROW_HEIGHT / 2;

    if (showWipRow) {
      wipY = cursor + ROW_HEIGHT / 2;
      list.push({ type: 'wip', top: cursor, height: ROW_HEIGHT });
      cursor += ROW_HEIGHT;
    }

    let lastGroup = '';
    for (const node of nodes) {
      const grp = getDateGroupLabel(node.author_date);
      if (grp !== lastGroup) {
        list.push({ type: 'divider', label: grp, top: cursor, height: DIVIDER_HEIGHT });
        cursor += DIVIDER_HEIGHT;
        lastGroup = grp;
      }
      const cy = cursor + ROW_HEIGHT / 2;
      posMap.set(node.sha, { cy, lane: node.lane, color: node.color_index });
      list.push({ type: 'commit', node, top: cursor, height: ROW_HEIGHT });
      cursor += ROW_HEIGHT;
    }

    return {
      items: list,
      totalHeight: Math.max(ROW_HEIGHT, cursor),
      shaToPos: posMap,
      wipCenterY: wipY,
    };
  }, [nodes, showWipRow]);

  const maxLanes = Math.max(1, graph?.max_lanes ?? 1);
  const svgWidth = Math.max(68, GRAPH_PAD_X * 2 + maxLanes * LANE_WIDTH);
  const headPos = graph?.head_sha
    ? shaToPos.get(graph.head_sha)
    : nodes[0]
      ? shaToPos.get(nodes[0].sha)
      : undefined;

  return (
    <section className="flex-1 min-w-[380px] bg-canvas flex flex-col overflow-hidden">
      {/* Graph Search & Filter Header */}
      <div className="h-9 px-3 bg-panel/75 border-b border-subtle flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Filter commits, authors, SHAs, refs..."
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

      {/* GitKraken Column Headers */}
      <div className="h-7 px-3 bg-panel/45 border-b border-subtle flex items-center text-[10px] font-bold uppercase tracking-wider text-muted select-none shrink-0">
        <div style={{ width: BRANCH_COL_WIDTH }} className="shrink-0 pr-2 border-r border-subtle/50">
          Branch / Tag
        </div>
        <div style={{ width: svgWidth }} className="shrink-0 px-2">
          Graph
        </div>
        <div className="flex-1 min-w-0 px-2">Commit Message</div>
        <div className="w-28 hidden md:block px-2">Author</div>
        <div className="w-20 text-right px-2 hidden sm:block">Date</div>
        <div className="w-16 text-right pl-2">SHA</div>
      </div>

      {/* Scrollable Graph & Rows */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden relative">
        <div className="relative" style={{ minHeight: totalHeight }}>
          {/* SVG Rail & Node Layer positioned right after BRANCH/TAG column */}
          <svg
            width={svgWidth}
            height={totalHeight}
            style={{ left: BRANCH_COL_WIDTH + 12 }}
            className="absolute top-0 pointer-events-none z-10"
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
            {showWipRow && headPos && (
              <path
                d={bezierPath(
                  GRAPH_PAD_X + headPos.lane * LANE_WIDTH,
                  wipCenterY,
                  GRAPH_PAD_X + headPos.lane * LANE_WIDTH,
                  headPos.cy,
                )}
                fill="none"
                stroke="#f59e0b"
                strokeWidth={2.2}
                strokeDasharray="4 3"
                opacity={0.9}
              />
            )}

            {/* Commit DAG edges */}
            {nodes.map((node) => {
              const fromPos = shaToPos.get(node.sha);
              if (!fromPos) return null;
              const x1 = GRAPH_PAD_X + node.lane * LANE_WIDTH;
              const y1 = fromPos.cy;

              if (node.edges && node.edges.length > 0) {
                return node.edges.map((edge, eIdx) => {
                  const target = shaToPos.get(edge.to_sha);
                  if (!target) return null;
                  const x2 = GRAPH_PAD_X + target.lane * LANE_WIDTH;
                  const y2 = target.cy;
                  return (
                    <path
                      key={`${node.sha}-${edge.to_sha}-${eIdx}`}
                      d={bezierPath(x1, y1, x2, y2)}
                      fill="none"
                      stroke={railColor(edge.color_index)}
                      strokeWidth={2.2}
                      strokeLinecap="round"
                      opacity={0.9}
                    />
                  );
                });
              }

              return node.parents.map((parentSha, pIdx) => {
                const target = shaToPos.get(parentSha);
                if (!target) return null;
                const x2 = GRAPH_PAD_X + target.lane * LANE_WIDTH;
                const y2 = target.cy;
                return (
                  <path
                    key={`${node.sha}-${parentSha}`}
                    d={bezierPath(x1, y1, x2, y2)}
                    fill="none"
                    stroke={railColor(pIdx === 0 ? node.color_index : target.color)}
                    strokeWidth={2.2}
                    strokeLinecap="round"
                    opacity={0.9}
                  />
                );
              });
            })}

            {/* WIP Pulsing Node */}
            {showWipRow && (
              <g>
                <circle
                  cx={GRAPH_PAD_X + (headPos?.lane ?? 0) * LANE_WIDTH}
                  cy={wipCenterY}
                  r={6.5}
                  fill="var(--bg-canvas)"
                  stroke="#f59e0b"
                  strokeWidth={2.4}
                  strokeDasharray="3 2"
                  filter="url(#node-glow)"
                />
                <circle
                  cx={GRAPH_PAD_X + (headPos?.lane ?? 0) * LANE_WIDTH}
                  cy={wipCenterY}
                  r={2.5}
                  fill="#f59e0b"
                />
              </g>
            )}

            {/* Commit Nodes */}
            {nodes.map((node) => {
              const pos = shaToPos.get(node.sha);
              if (!pos) return null;
              const cx = GRAPH_PAD_X + node.lane * LANE_WIDTH;
              const cy = pos.cy;
              const color = railColor(node.color_index);
              const isSelected = inspectorMode === 'commit' && selectedSha === node.sha;
              const isHead = node.sha === graph?.head_sha;
              const isMerge = node.parents.length > 1;

              return (
                <g key={node.sha}>
                  {(isSelected || isHead) && <circle cx={cx} cy={cy} r={8.5} fill={color} opacity={0.22} />}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isMerge ? 5.8 : 5}
                    fill={isMerge ? 'var(--bg-canvas)' : color}
                    stroke={isMerge ? color : 'var(--bg-canvas)'}
                    strokeWidth={isMerge ? 2.5 : 1.8}
                    filter={isSelected ? 'url(#node-glow)' : undefined}
                  />
                </g>
              );
            })}
          </svg>

          {/* Rendered Timeline Rows */}
          <div>
            {items.map((item, idx) => {
              if (item.type === 'divider') {
                return (
                  <div
                    key={`div-${item.label}-${idx}`}
                    style={{ height: item.height }}
                    className="px-3 flex items-center bg-panel/30 border-b border-subtle/40 text-[10px] font-bold uppercase tracking-wider text-muted select-none"
                  >
                    <div style={{ width: BRANCH_COL_WIDTH }} className="shrink-0 pr-2 border-r border-subtle/40" />
                    <span className="px-2">{item.label}</span>
                  </div>
                );
              }

              if (item.type === 'wip') {
                return (
                  <div
                    key="wip-row"
                    onClick={onSelectWip}
                    style={{ height: item.height }}
                    className={`px-3 flex items-center cursor-pointer border-b border-subtle/50 transition ${
                      inspectorMode === 'wip'
                        ? 'bg-amber-500/12 border-l-2 border-l-amber-400'
                        : 'hover:bg-hover/70'
                    }`}
                  >
                    <div style={{ width: BRANCH_COL_WIDTH }} className="shrink-0 pr-2 flex items-center justify-end">
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40">
                        WIP
                      </span>
                    </div>
                    <div style={{ width: svgWidth }} className="shrink-0" />
                    <div className="flex-1 min-w-0 px-2 flex items-center gap-2">
                      <span className="text-xs font-bold text-amber-300 truncate">
                        Working Tree Changes
                      </span>
                      <div className="flex items-center gap-1.5 text-[10px] font-mono shrink-0">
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
                );
              }

              const node = item.node;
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
                  style={{ height: item.height }}
                  className={`px-3 flex items-center cursor-pointer border-b border-subtle/35 transition ${
                    isSelected
                      ? 'bg-selected border-l-2 border-l-cyan-400'
                      : 'hover:bg-hover/65'
                  }`}
                >
                  {/* BRANCH / TAG Left Column */}
                  <div
                    style={{ width: BRANCH_COL_WIDTH }}
                    className="shrink-0 pr-2 flex items-center justify-end gap-1 overflow-hidden border-r border-subtle/40"
                  >
                    {node.refs.slice(0, 2).map((refBadge, rIdx) => (
                      <RefPill key={`${refBadge.name}-${rIdx}`} badge={refBadge} railColor={color} />
                    ))}
                    {node.refs.length > 2 && (
                      <span className="text-[10px] font-mono text-muted shrink-0">
                        +{node.refs.length - 2}
                      </span>
                    )}
                    {node.refs.length > 0 && (
                      <span
                        style={{ backgroundColor: color }}
                        className="w-2.5 h-0.5 rounded-full opacity-70 shrink-0"
                      />
                    )}
                  </div>

                  {/* Graph Spacer */}
                  <div style={{ width: svgWidth }} className="shrink-0" />

                  {/* Commit Message + GPG + CI */}
                  <div className="flex-1 min-w-0 px-2 flex items-center gap-1.5">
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
                  <div className="w-28 hidden md:flex items-center gap-1.5 px-2 min-w-0 shrink-0">
                    <span
                      style={{
                        backgroundColor: `${avatarColor(node.author_name)}25`,
                        color: avatarColor(node.author_name),
                        borderColor: `${avatarColor(node.author_name)}55`,
                      }}
                      className="w-5 h-5 rounded-full border text-[9px] font-bold inline-flex items-center justify-center shrink-0"
                    >
                      {getInitials(node.author_name)}
                    </span>
                    <span className="text-xs text-secondary truncate">{node.author_name}</span>
                  </div>

                  {/* Date */}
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
      <span
        title={badge.name}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/40 max-w-[110px] truncate"
      >
        <Tag className="w-2.5 h-2.5 shrink-0" />
        <span className="truncate">{badge.name}</span>
      </span>
    );
  }
  if (badge.kind === 'remote') {
    return (
      <span
        title={badge.name}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 max-w-[115px] truncate"
      >
        <Cloud className="w-2.5 h-2.5 shrink-0" />
        <span className="truncate">{badge.name}</span>
      </span>
    );
  }
  if (badge.kind === 'stash') {
    return (
      <span
        title={badge.name}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-violet-500/15 text-violet-300 border border-violet-500/35 max-w-[110px] truncate"
      >
        <Archive className="w-2.5 h-2.5 shrink-0" />
        <span className="truncate">{badge.name}</span>
      </span>
    );
  }
  return (
    <span
      title={badge.name}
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
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border max-w-[120px] truncate ${
        badge.is_head
          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/60'
          : 'ref-pill-local'
      }`}
    >
      <Monitor className="w-2.5 h-2.5 shrink-0" />
      <span className="truncate">{badge.name}</span>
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
