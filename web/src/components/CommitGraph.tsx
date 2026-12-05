import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Crosshair,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  GitMerge,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Tag,
  Terminal,
  X,
} from 'lucide-react';
import type {
  CommitNode,
  EdgeType,
  GraphPrefs,
  GraphResponse,
  RefBadge,
  StatusResponse,
} from '../types/api';
import { avatarColor, formatRelativeTime, getInitials, railColor } from '../utils/format';

export const DEFAULT_GRAPH_PREFS: GraphPrefs = {
  showGraph: true,
  showRefs: true,
  refsPlacement: 'inline',
  showAuthor: true,
  showDate: true,
  dateFormat: 'relative',
  showSha: true,
  showGpgCi: true,
  animations: true,
  avatarNodes: false,
  density: 'standard',
};

const DENSITY_HEIGHT: Record<GraphPrefs['density'], number> = {
  compact: 34,
  standard: 40,
  relaxed: 46,
};

interface CommitGraphProps {
  graph: GraphResponse | null;
  status: StatusResponse | null;
  selectedSha: string | null;
  inspectorMode: 'wip' | 'commit';
  search: string;
  branchFilter: string | null;
  onSearchChange: (val: string) => void;
  onClearBranchFilter: () => void;
  onToggleFocusBranch: () => void;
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
  onCompareRevisions: (base: string, head: string) => void;
  onCopySha: (sha: string) => void;
}

const LANE_WIDTH = 17;
const GRAPH_PAD_X = 16;
const REF_COL_WIDTH = 152;

export function CommitGraph({
  graph,
  status,
  selectedSha,
  inspectorMode,
  search,
  branchFilter,
  onSearchChange,
  onClearBranchFilter,
  onToggleFocusBranch,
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
  onCompareRevisions,
  onCopySha,
}: CommitGraphProps) {
  const [prefs, setPrefs] = useState<GraphPrefs>(() => {
    try {
      const raw = localStorage.getItem('gittd_graph_prefs');
      if (raw) return { ...DEFAULT_GRAPH_PREFS, ...(JSON.parse(raw) as Partial<GraphPrefs>) };
    } catch {
      // ignore invalid stored prefs
    }
    return DEFAULT_GRAPH_PREFS;
  });

  useEffect(() => {
    localStorage.setItem('gittd_graph_prefs', JSON.stringify(prefs));
  }, [prefs]);

  const [showColumnsPopover, setShowColumnsPopover] = useState(false);
  const [hoveredSha, setHoveredSha] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    node: CommitNode;
  } | null>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      setContextMenu(null);
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setShowColumnsPopover(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setShowColumnsPopover(false);
      }
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const rowHeight = DENSITY_HEIGHT[prefs.density];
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
  const svgWidth = Math.max(60, GRAPH_PAD_X * 2 + maxLanes * LANE_WIDTH);
  const svgHeight = Math.max(rowHeight, totalRows * rowHeight);
  const useDedicatedRefCol = prefs.showRefs && prefs.refsPlacement === 'column';
  const svgLeftOffset = useDedicatedRefCol ? REF_COL_WIDTH + 16 : 16;

  const shaToRow = useMemo(() => {
    const map = new Map<string, { row: number; lane: number; color: number }>();
    nodes.forEach((n, idx) => {
      map.set(n.sha, { row: idx + rowOffset, lane: n.lane, color: n.color_index });
    });
    return map;
  }, [nodes, rowOffset]);

  const headRowInfo = graph?.head_sha
    ? shaToRow.get(graph.head_sha)
    : nodes[0]
      ? { row: rowOffset, lane: nodes[0].lane, color: nodes[0].color_index }
      : undefined;

  const headBranch = graph?.head_branch ?? status?.branch ?? null;
  const isBranchFocused = !!headBranch && branchFilter === headBranch;

  return (
    <section className="flex-1 min-w-[380px] bg-canvas flex flex-col overflow-hidden">
      {/* Graph Search, Focus Branch & Columns Customization Bar */}
      <div className="h-10 px-4 border-b border-subtle flex items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <div className="relative flex-1 max-w-md">
            <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search commits, authors, SHAs, refs..."
              className="w-full h-7 pl-8 pr-7 rounded-md bg-input border border-subtle focus:border-strong focus:outline-none text-xs text-primary placeholder:text-muted"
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

          {headBranch && (
            <button
              type="button"
              onClick={onToggleFocusBranch}
              title="Toggle focusing only the active branch"
              className={`h-7 px-2 rounded-md border text-[11px] font-medium flex items-center gap-1 shrink-0 transition cursor-pointer ${
                isBranchFocused
                  ? 'bg-selected border-strong text-cyan-300'
                  : 'bg-panel border-subtle text-secondary hover:text-primary hover:border-strong'
              }`}
            >
              <Crosshair className="w-3 h-3" />
              <span className="hidden md:inline">Focus {headBranch}</span>
            </button>
          )}

          {branchFilter && !isBranchFocused && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/12 text-[11px] font-mono text-cyan-300">
              <GitBranch className="w-3 h-3" />
              {branchFilter}
              <button type="button" onClick={onClearBranchFilter} className="hover:text-primary cursor-pointer">
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] text-muted shrink-0 relative" ref={popoverRef}>
          {graph?.is_detached && (
            <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 font-medium">
              Detached HEAD
            </span>
          )}
          <span className="font-mono hidden sm:inline">
            {nodes.length} commit{nodes.length === 1 ? '' : 's'}
          </span>

          <button
            type="button"
            onClick={() => setShowColumnsPopover((v) => !v)}
            title="Customize visible columns & graph animations"
            className={`h-7 px-2 rounded-md border flex items-center gap-1.5 text-xs font-medium transition cursor-pointer ${
              showColumnsPopover
                ? 'bg-selected border-strong text-primary'
                : 'bg-panel border-subtle text-secondary hover:text-primary hover:border-strong'
            }`}
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>Columns</span>
          </button>

          {showColumnsPopover && (
            <div
              onMouseDown={(e) => e.stopPropagation()}
              className="absolute right-0 top-full mt-1.5 z-50 w-72 rounded-xl bg-card border border-strong shadow-elevated p-3 space-y-3 text-xs animate-modal-pop"
            >
              <div className="flex items-center justify-between border-b border-subtle pb-2">
                <span className="font-semibold text-primary">Columns &amp; Graph Settings</span>
                <button
                  type="button"
                  onClick={() => setPrefs(DEFAULT_GRAPH_PREFS)}
                  className="text-[11px] text-cyan-300 hover:underline cursor-pointer"
                >
                  Reset
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="text-[10.5px] font-medium text-muted uppercase tracking-wider">
                  Visible Columns
                </div>
                <ToggleRow
                  label="Metro-Rail Graph"
                  checked={prefs.showGraph}
                  onChange={(v) => setPrefs((p) => ({ ...p, showGraph: v }))}
                />
                <ToggleRow
                  label="Branch / Tag Badges"
                  checked={prefs.showRefs}
                  onChange={(v) => setPrefs((p) => ({ ...p, showRefs: v }))}
                />
                {prefs.showRefs && (
                  <div className="flex items-center justify-between pl-4 py-0.5 text-[11px] text-secondary">
                    <span>Ref Placement</span>
                    <div className="flex rounded bg-input border border-subtle p-0.5">
                      {(['inline', 'column'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setPrefs((p) => ({ ...p, refsPlacement: mode }))}
                          className={`px-1.5 py-0.5 rounded capitalize cursor-pointer ${
                            prefs.refsPlacement === mode
                              ? 'bg-card text-primary font-medium'
                              : 'text-muted hover:text-primary'
                          }`}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <ToggleRow
                  label="Author"
                  checked={prefs.showAuthor}
                  onChange={(v) => setPrefs((p) => ({ ...p, showAuthor: v }))}
                />
                <ToggleRow
                  label="Date"
                  checked={prefs.showDate}
                  onChange={(v) => setPrefs((p) => ({ ...p, showDate: v }))}
                />
                {prefs.showDate && (
                  <div className="flex items-center justify-between pl-4 py-0.5 text-[11px] text-secondary">
                    <span>Date Style</span>
                    <div className="flex rounded bg-input border border-subtle p-0.5">
                      {(['relative', 'absolute'] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => setPrefs((p) => ({ ...p, dateFormat: fmt }))}
                          className={`px-1.5 py-0.5 rounded capitalize cursor-pointer ${
                            prefs.dateFormat === fmt
                              ? 'bg-card text-primary font-medium'
                              : 'text-muted hover:text-primary'
                          }`}
                        >
                          {fmt}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <ToggleRow
                  label="Commit SHA"
                  checked={prefs.showSha}
                  onChange={(v) => setPrefs((p) => ({ ...p, showSha: v }))}
                />
                <ToggleRow
                  label="GPG & CI Status"
                  checked={prefs.showGpgCi}
                  onChange={(v) => setPrefs((p) => ({ ...p, showGpgCi: v }))}
                />
              </div>

              <div className="space-y-1.5 pt-2 border-t border-subtle">
                <div className="text-[10.5px] font-medium text-muted uppercase tracking-wider">
                  Graph Motion &amp; Style
                </div>
                <ToggleRow
                  label="Smooth Animations"
                  checked={prefs.animations}
                  onChange={(v) => setPrefs((p) => ({ ...p, animations: v }))}
                />
                <ToggleRow
                  label="Author Avatar Nodes"
                  checked={prefs.avatarNodes}
                  onChange={(v) => setPrefs((p) => ({ ...p, avatarNodes: v }))}
                />
                <div className="flex items-center justify-between py-0.5 text-[11px] text-secondary">
                  <span>Row Density</span>
                  <div className="flex rounded bg-input border border-subtle p-0.5">
                    {(['compact', 'standard', 'relaxed'] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setPrefs((p) => ({ ...p, density: d }))}
                        className={`px-1.5 py-0.5 rounded capitalize cursor-pointer ${
                          prefs.density === d
                            ? 'bg-card text-primary font-medium'
                            : 'text-muted hover:text-primary'
                        }`}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Column Headers */}
      <div className="h-7 px-4 border-b border-subtle flex items-center text-[11px] font-medium text-muted select-none shrink-0">
        {useDedicatedRefCol && (
          <div style={{ width: REF_COL_WIDTH }} className="shrink-0 pr-2">
            Branch / Tag
          </div>
        )}
        {prefs.showGraph && (
          <div style={{ width: svgWidth }} className="shrink-0">
            Graph
          </div>
        )}
        <div className="flex-1 min-w-0 px-2">Commit{prefs.showRefs && !useDedicatedRefCol ? ' & Refs' : ''}</div>
        {prefs.showAuthor && <div className="w-28 text-right px-2 hidden sm:block">Author</div>}
        {prefs.showDate && (
          <div className={`${prefs.dateFormat === 'absolute' ? 'w-24' : 'w-14'} text-right px-2 hidden sm:block`}>
            Date
          </div>
        )}
        {prefs.showSha && <div className="w-16 text-right pl-2">SHA</div>}
      </div>

      {/* Scrollable 1:1 Aligned Metro-Rail Graph + Rows */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden relative">
        <div className="relative" style={{ minHeight: svgHeight }}>
          {/* Metro-Rail SVG Layer */}
          {prefs.showGraph && (
            <svg
              width={svgWidth}
              height={svgHeight}
              style={{ left: svgLeftOffset }}
              className="absolute top-0 pointer-events-none z-10"
            >
              {/* WIP -> HEAD flowing dashed connector */}
              {showWipRow && headRowInfo && (
                <>
                  <path
                    d={metroEdgePath(
                      GRAPH_PAD_X + headRowInfo.lane * LANE_WIDTH,
                      rowHeight / 2,
                      GRAPH_PAD_X + headRowInfo.lane * LANE_WIDTH,
                      headRowInfo.row * rowHeight + rowHeight / 2,
                      'straight',
                      rowHeight,
                    )}
                    fill="none"
                    stroke="var(--bg-canvas)"
                    strokeWidth={4.5}
                  />
                  <path
                    d={metroEdgePath(
                      GRAPH_PAD_X + headRowInfo.lane * LANE_WIDTH,
                      rowHeight / 2,
                      GRAPH_PAD_X + headRowInfo.lane * LANE_WIDTH,
                      headRowInfo.row * rowHeight + rowHeight / 2,
                      'straight',
                      rowHeight,
                    )}
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth={2}
                    strokeDasharray="5 4"
                    className={prefs.animations ? 'animate-dash-flow' : undefined}
                    opacity={0.9}
                  />
                </>
              )}

              {/* Metro-Rail Edges with 5px Canvas Halo Under-Stroke */}
              {nodes.map((node, idx) => {
                const fromRow = idx + rowOffset;
                const x1 = GRAPH_PAD_X + node.lane * LANE_WIDTH;
                const y1 = fromRow * rowHeight + rowHeight / 2;
                const isSourceHovered = hoveredSha === node.sha;
                const dimUnrelated = prefs.animations && hoveredSha !== null && !isSourceHovered;

                const edgesToRender =
                  node.edges && node.edges.length > 0
                    ? node.edges.map((edge) => ({
                        toSha: edge.to_sha,
                        colorIdx: edge.color_index,
                        edgeType: edge.edge_type as EdgeType,
                      }))
                    : node.parents.map((parentSha, pIdx) => {
                        const target = shaToRow.get(parentSha);
                        return {
                          toSha: parentSha,
                          colorIdx: pIdx === 0 ? node.color_index : (target?.color ?? node.color_index),
                          edgeType: (pIdx > 0 ? 'merge' : 'straight') as EdgeType,
                        };
                      });

                return edgesToRender.map((edge, eIdx) => {
                  const target = shaToRow.get(edge.toSha);
                  if (!target) return null;
                  const x2 = GRAPH_PAD_X + target.lane * LANE_WIDTH;
                  const y2 = target.row * rowHeight + rowHeight / 2;
                  const d = metroEdgePath(x1, y1, x2, y2, edge.edgeType, rowHeight);
                  const stroke = railColor(edge.colorIdx);

                  return (
                    <g key={`${node.sha}-${edge.toSha}-${eIdx}`}>
                      {/* Depth Halo separating crossing rails */}
                      <path
                        d={d}
                        fill="none"
                        stroke="var(--bg-canvas)"
                        strokeWidth={5}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <path
                        d={d}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={isSourceHovered && prefs.animations ? 2.8 : 2.2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity={dimUnrelated ? 0.42 : 0.92}
                        className={prefs.animations ? 'rail-edge-smooth' : undefined}
                      />
                    </g>
                  );
                });
              })}

              {/* WIP Node */}
              {showWipRow && (
                <g>
                  <circle
                    cx={GRAPH_PAD_X + (headRowInfo?.lane ?? 0) * LANE_WIDTH}
                    cy={rowHeight / 2}
                    r={7.5}
                    fill="#fbbf24"
                    className={prefs.animations ? 'animate-head-breathe' : undefined}
                    opacity={0.22}
                  />
                  <circle
                    cx={GRAPH_PAD_X + (headRowInfo?.lane ?? 0) * LANE_WIDTH}
                    cy={rowHeight / 2}
                    r={4.5}
                    fill="var(--bg-canvas)"
                    stroke="#fbbf24"
                    strokeWidth={2}
                    strokeDasharray="3 2"
                  />
                </g>
              )}

              {/* Commit Nodes (with optional Avatar Nodes, Merge Double-Rings & HEAD breathing) */}
              {nodes.map((node, idx) => {
                const cx = GRAPH_PAD_X + node.lane * LANE_WIDTH;
                const cy = (idx + rowOffset) * rowHeight + rowHeight / 2;
                const color = railColor(node.color_index);
                const isSelected = inspectorMode === 'commit' && selectedSha === node.sha;
                const isHead = node.sha === graph?.head_sha;
                const isMerge = node.parents.length > 1;
                const isHovered = hoveredSha === node.sha;

                if (prefs.avatarNodes) {
                  return (
                    <g
                      key={node.sha}
                      style={{
                        transform: isHovered && prefs.animations ? 'scale(1.15)' : 'scale(1)',
                      }}
                      className={prefs.animations ? 'rail-node-smooth' : undefined}
                    >
                      {(isHead || isSelected) && (
                        <circle
                          cx={cx}
                          cy={cy}
                          r={10.5}
                          fill={color}
                          className={isHead && prefs.animations ? 'animate-head-breathe' : undefined}
                          opacity={0.25}
                        />
                      )}
                      <circle
                        cx={cx}
                        cy={cy}
                        r={8}
                        fill="var(--bg-card)"
                        stroke={color}
                        strokeWidth={1.8}
                      />
                      <text
                        x={cx}
                        y={cy + 3}
                        textAnchor="middle"
                        fontSize="7.5"
                        fontWeight="700"
                        fill={color}
                        fontFamily="var(--font-sans)"
                      >
                        {getInitials(node.author_name)}
                      </text>
                    </g>
                  );
                }

                return (
                  <g
                    key={node.sha}
                    style={{
                      transform: isHovered && prefs.animations ? 'scale(1.22)' : 'scale(1)',
                    }}
                    className={prefs.animations ? 'rail-node-smooth' : undefined}
                  >
                    {(isHead || isSelected) && (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={8.5}
                        fill={color}
                        className={isHead && prefs.animations ? 'animate-head-breathe' : undefined}
                        opacity={0.22}
                      />
                    )}
                    {isMerge ? (
                      <>
                        <circle
                          cx={cx}
                          cy={cy}
                          r={5.5}
                          fill="var(--bg-canvas)"
                          stroke={color}
                          strokeWidth={2.2}
                        />
                        <circle cx={cx} cy={cy} r={2.3} fill={color} />
                      </>
                    ) : (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={4.2}
                        fill={color}
                        stroke="var(--bg-canvas)"
                        strokeWidth={1.6}
                      />
                    )}
                  </g>
                );
              })}
            </svg>
          )}

          {/* Commit Rows */}
          <div>
            {showWipRow && (
              <div
                onClick={onSelectWip}
                style={{ height: rowHeight }}
                className={`px-4 flex items-center cursor-pointer border-b border-subtle transition ${
                  inspectorMode === 'wip' ? 'bg-selected' : 'hover:bg-hover'
                }`}
              >
                {useDedicatedRefCol && (
                  <div style={{ width: REF_COL_WIDTH }} className="shrink-0 pr-2 flex justify-end">
                    <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 text-[11px] font-mono font-medium">
                      WIP
                    </span>
                  </div>
                )}
                {prefs.showGraph && <div style={{ width: svgWidth }} className="shrink-0" />}
                <div className="flex-1 min-w-0 px-2 flex items-center gap-2">
                  <span className="text-[13px] font-medium text-amber-300 truncate">
                    Working Tree Changes
                  </span>
                  <div className="flex items-center gap-1.5 text-[11px] font-mono shrink-0">
                    {(status?.conflicted.length ?? 0) > 0 && (
                      <span className="px-1.5 py-0.5 rounded-md bg-rose-500/15 text-rose-300">
                        {status!.conflicted.length} conflict
                      </span>
                    )}
                    {(status?.staged.length ?? 0) > 0 && (
                      <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300">
                        {status!.staged.length} staged
                      </span>
                    )}
                    {(status?.unstaged.length ?? 0) > 0 && (
                      <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300">
                        {status!.unstaged.length} modified
                      </span>
                    )}
                    {(status?.untracked.length ?? 0) > 0 && (
                      <span className="px-1.5 py-0.5 rounded-md bg-sky-500/15 text-cyan-300">
                        {status!.untracked.length} untracked
                      </span>
                    )}
                  </div>
                </div>
                {prefs.showSha && (
                  <div className="w-16 text-right pl-2 font-mono text-[11px] text-amber-300">
                    index
                  </div>
                )}
              </div>
            )}

            {nodes.map((node) => {
              const isSelected = inspectorMode === 'commit' && selectedSha === node.sha;
              const color = railColor(node.color_index);

              return (
                <div
                  key={node.sha}
                  onMouseEnter={() => setHoveredSha(node.sha)}
                  onMouseLeave={() => setHoveredSha((curr) => (curr === node.sha ? null : curr))}
                  onClick={() => onSelectCommit(node.sha)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onSelectCommit(node.sha);
                    setContextMenu({ x: e.clientX, y: e.clientY, node });
                  }}
                  style={{ height: rowHeight }}
                  className={`px-4 flex items-center cursor-pointer border-b border-subtle transition ${
                    isSelected ? 'bg-selected' : 'hover:bg-hover'
                  }`}
                >
                  {useDedicatedRefCol && (
                    <div
                      style={{ width: REF_COL_WIDTH }}
                      className="shrink-0 pr-2 flex items-center justify-end gap-1 overflow-hidden"
                    >
                      {node.refs.slice(0, 2).map((refBadge, idx) => (
                        <InlineRefBadge
                          key={`${refBadge.name}-${idx}`}
                          badge={refBadge}
                          railColor={color}
                        />
                      ))}
                      {node.refs.length > 2 && (
                        <span className="text-[10px] font-mono text-muted">
                          +{node.refs.length - 2}
                        </span>
                      )}
                    </div>
                  )}

                  {prefs.showGraph && <div style={{ width: svgWidth }} className="shrink-0" />}

                  {/* Commit Message + Optional Inline Refs + GPG/CI */}
                  <div className="flex-1 min-w-0 px-2 flex items-center gap-2">
                    <span className="text-[13px] font-[450] text-primary truncate">
                      {node.summary}
                    </span>

                    {prefs.showRefs && !useDedicatedRefCol && node.refs.length > 0 && (
                      <div className="flex items-center gap-1 shrink-0">
                        {node.refs.slice(0, 3).map((refBadge, idx) => (
                          <InlineRefBadge
                            key={`${refBadge.name}-${idx}`}
                            badge={refBadge}
                            railColor={color}
                          />
                        ))}
                        {node.refs.length > 3 && (
                          <span className="text-[10px] font-mono text-muted">
                            +{node.refs.length - 3}
                          </span>
                        )}
                      </div>
                    )}

                    {prefs.showGpgCi &&
                      node.gpg_status &&
                      (node.gpg_status === 'good' || node.gpg_status === 'G') && (
                        <span
                          title={`GPG Verified${node.gpg_signer ? `: ${node.gpg_signer}` : ''}`}
                          className="shrink-0"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                        </span>
                      )}
                    {prefs.showGpgCi &&
                      node.gpg_status &&
                      (node.gpg_status === 'bad' || node.gpg_status === 'B') && (
                        <span title="Bad GPG Signature" className="shrink-0">
                          <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
                        </span>
                      )}
                    {prefs.showGpgCi && node.ci_status && (
                      <span
                        title={`CI: ${node.ci_status}`}
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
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
                  {prefs.showAuthor && (
                    <div className="w-28 hidden sm:flex items-center justify-end gap-1.5 px-2 min-w-0 shrink-0">
                      <span
                        style={{
                          backgroundColor: `${avatarColor(node.author_name)}20`,
                          color: avatarColor(node.author_name),
                        }}
                        className="w-[18px] h-[18px] rounded-full text-[9px] font-semibold inline-flex items-center justify-center shrink-0"
                      >
                        {getInitials(node.author_name)}
                      </span>
                      <span className="text-xs text-secondary truncate">{node.author_name}</span>
                    </div>
                  )}

                  {/* Date */}
                  {prefs.showDate && (
                    <div
                      className={`${
                        prefs.dateFormat === 'absolute' ? 'w-24' : 'w-14'
                      } text-right px-2 text-[11px] text-muted hidden sm:block shrink-0 font-mono`}
                    >
                      {prefs.dateFormat === 'absolute'
                        ? formatAbsoluteShort(node.author_date)
                        : formatCompactTime(node.author_date)}
                    </div>
                  )}

                  {/* SHA */}
                  {prefs.showSha && (
                    <div className="w-16 text-right pl-2 font-mono text-[11px] text-muted shrink-0">
                      {node.short_sha}
                    </div>
                  )}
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
                  className="px-3 py-1.5 rounded-md bg-panel border border-subtle hover:border-strong text-xs text-secondary hover:text-primary cursor-pointer"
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
            top: Math.min(contextMenu.y, window.innerHeight - 380),
            left: Math.min(contextMenu.x, window.innerWidth - 236),
          }}
          className="fixed z-50 w-56 rounded-lg bg-card border border-strong shadow-elevated py-1 text-xs select-none animate-modal-pop"
          onMouseDown={(e) => e.stopPropagation()}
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
            icon={<GitCompare className="w-3.5 h-3.5 text-cyan-400" />}
            label="Compare with HEAD"
            onClick={() => {
              onCompareRevisions(contextMenu.node.sha, 'HEAD');
              setContextMenu(null);
            }}
          />
          {selectedSha && selectedSha !== contextMenu.node.sha && (
            <ContextItem
              icon={<GitCompare className="w-3.5 h-3.5 text-indigo-400" />}
              label={`Compare with ${selectedSha.slice(0, 7)}`}
              onClick={() => {
                onCompareRevisions(contextMenu.node.sha, selectedSha);
                setContextMenu(null);
              }}
            />
          )}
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
          <div className="px-3 py-1 text-[10px] font-medium text-muted">Reset HEAD to Here</div>
          <div className="px-2 pb-1 grid grid-cols-3 gap-1">
            {(['soft', 'mixed', 'hard'] as const).map((resetMode) => (
              <button
                key={resetMode}
                type="button"
                onClick={() => {
                  onReset(contextMenu.node.sha, resetMode);
                  setContextMenu(null);
                }}
                className={`px-1.5 py-1 rounded text-[11px] font-medium cursor-pointer capitalize ${
                  resetMode === 'hard'
                    ? 'bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
                    : 'bg-panel text-secondary hover:text-primary hover:bg-hover'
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

/**
 * Computes silky Metro-Rail S-curves:
 * - Same lane: vertical straight line
 * - Adjacent row: smooth symmetric cubic S-curve
 * - Multi-row `merge` (forking out): S-curve in first row only, then vertical rail
 * - Multi-row `branch` (converging in): vertical rail, then S-curve in final row only
 */
function metroEdgePath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  edgeType: EdgeType,
  rowHeight: number,
): string {
  if (Math.abs(x1 - x2) < 0.5) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const dy = y2 - y1;
  if (Math.abs(dy) <= rowHeight + 2) {
    const c = dy * 0.58;
    return `M ${x1} ${y1} C ${x1} ${y1 + c}, ${x2} ${y2 - c}, ${x2} ${y2}`;
  }

  const step = Math.min(rowHeight, Math.abs(dy) * 0.5) * Math.sign(dy);
  const c = step * 0.58;

  if (edgeType === 'merge') {
    const yMid = y1 + step;
    return `M ${x1} ${y1} C ${x1} ${y1 + c}, ${x2} ${yMid - c}, ${x2} ${yMid} L ${x2} ${y2}`;
  }

  const yPre = y2 - step;
  return `M ${x1} ${y1} L ${x1} ${yPre} C ${x1} ${yPre + c}, ${x2} ${y2 - c}, ${x2} ${y2}`;
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between py-0.5 cursor-pointer text-secondary hover:text-primary">
      <span>{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-emerald-500 rounded cursor-pointer"
      />
    </label>
  );
}

function formatCompactTime(isoDate: string): string {
  return formatRelativeTime(isoDate).replace(' ago', '').replace('just now', 'now');
}

function formatAbsoluteShort(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: '2-digit' });
}

function InlineRefBadge({ badge, railColor: color }: { badge: RefBadge; railColor: string }) {
  if (badge.kind === 'tag') {
    return (
      <span
        title={badge.name}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium font-mono bg-amber-500/12 text-amber-300 max-w-[110px] truncate"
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
        className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium font-mono bg-sky-500/12 text-cyan-300 max-w-[130px] truncate"
      >
        {badge.name}
      </span>
    );
  }
  if (badge.kind === 'stash') {
    return (
      <span
        title={badge.name}
        className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium font-mono bg-violet-500/12 text-violet-300 max-w-[110px] truncate"
      >
        {badge.name}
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
              backgroundColor: `${color}1a`,
              color,
            } as React.CSSProperties)
      }
      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium font-mono max-w-[135px] truncate ${
        badge.is_head ? 'bg-emerald-500/15 text-emerald-300' : 'ref-pill-local'
      }`}
    >
      {badge.is_head && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />}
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
