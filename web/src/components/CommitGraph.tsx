import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Crosshair,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  GitMerge,
  Laptop,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Tag,
  Terminal,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  CommitNode,
  EdgeType,
  GraphNodeStyle,
  GraphPrefs,
  GraphResponse,
  RefBadge,
  RemoteInfo,
  StatusResponse,
} from '../types/api';
import { formatRelativeTime, railColor } from '../utils/format';
import { AuthorAvatar } from './AuthorAvatar';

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
  avatarNodes: true,
  nodeStyle: 'avatars',
  density: 'standard',
};

const DENSITY_HEIGHT: Record<GraphPrefs['density'], number> = {
  compact: 36,
  standard: 42,
  relaxed: 48,
};

interface CommitGraphProps {
  graph: GraphResponse | null;
  status: StatusResponse | null;
  remotes?: RemoteInfo[];
  selectedSha: string | null;
  inspectorMode: 'wip' | 'commit';
  search: string;
  branchFilter: string | null;
  uiScale?: number;
  prefs?: GraphPrefs;
  onChangePrefs?: (updater: GraphPrefs | ((prev: GraphPrefs) => GraphPrefs)) => void;
  onSearchChange: (val: string) => void;
  onClearBranchFilter: () => void;
  onToggleFocusBranch: () => void;
  onSelectWip: () => void;
  onSelectCommit: (sha: string) => void;
  onPrefetchCommit?: (sha: string) => void;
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

const REF_COL_WIDTH = 152;

interface PrecomputedEdge {
  key: string;
  fromSha: string;
  d: string;
  stroke: string;
}

interface PrecomputedNode {
  sha: string;
  cx: number;
  cy: number;
  color: string;
  isMerge: boolean;
  authorName: string;
  authorEmail: string;
}

export const CommitGraph = memo(function CommitGraph({
  graph,
  status,
  remotes,
  selectedSha,
  inspectorMode,
  search,
  branchFilter,
  uiScale = 1,
  prefs: controlledPrefs,
  onChangePrefs,
  onSearchChange,
  onClearBranchFilter,
  onToggleFocusBranch,
  onSelectWip,
  onSelectCommit,
  onPrefetchCommit,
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
  const [internalPrefs, setInternalPrefs] = useState<GraphPrefs>(() => {
    try {
      const raw = localStorage.getItem('gittd_graph_prefs');
      if (raw) return { ...DEFAULT_GRAPH_PREFS, ...(JSON.parse(raw) as Partial<GraphPrefs>) };
    } catch {
      // ignore invalid stored prefs
    }
    return DEFAULT_GRAPH_PREFS;
  });

  const prefs = controlledPrefs ?? internalPrefs;

  const updatePrefs = useCallback(
    (updater: GraphPrefs | ((prev: GraphPrefs) => GraphPrefs)) => {
      if (onChangePrefs) {
        onChangePrefs(updater);
        return;
      }
      setInternalPrefs((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        localStorage.setItem('gittd_graph_prefs', JSON.stringify(next));
        api.saveUiPrefs({ graphPrefs: next }).catch(() => {});
        return next;
      });
    },
    [onChangePrefs],
  );

  const [showColumnsPopover, setShowColumnsPopover] = useState(false);
  const [hoveredSha, setHoveredSha] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const prefetchTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (prefetchTimerRef.current !== null) {
        window.clearTimeout(prefetchTimerRef.current);
      }
    };
  }, []);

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

  const nodeStyle: GraphNodeStyle = prefs.nodeStyle ?? 'avatars';
  const laneWidth = nodeStyle === 'dots' ? 17 : 24;
  const graphPadX = nodeStyle === 'dots' ? 16 : 20;

  const rowHeight = Math.round(DENSITY_HEIGHT[prefs.density] * (uiScale || 1));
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
  const svgWidth = Math.max(60, graphPadX * 2 + maxLanes * laneWidth);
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

  const headRowInfo = useMemo(
    () =>
      graph?.head_sha
        ? shaToRow.get(graph.head_sha)
        : nodes[0]
          ? { row: rowOffset, lane: nodes[0].lane, color: nodes[0].color_index }
          : undefined,
    [graph?.head_sha, shaToRow, nodes, rowOffset],
  );

  // Precompute all SVG paths and node coordinates ONLY when graph layout changes (never on hover or click)
  const precomputedGraph = useMemo(() => {
    const edges: PrecomputedEdge[] = [];
    const edgesBySource = new Map<string, PrecomputedEdge[]>();
    const nodePositions: PrecomputedNode[] = [];
    const nodeBySha = new Map<string, PrecomputedNode>();

    for (let idx = 0; idx < nodes.length; idx++) {
      const node = nodes[idx];
      const fromRow = idx + rowOffset;
      const x1 = graphPadX + node.lane * laneWidth;
      const y1 = fromRow * rowHeight + rowHeight / 2;
      const color = railColor(node.color_index);

      const pos: PrecomputedNode = {
        sha: node.sha,
        cx: x1,
        cy: y1,
        color,
        isMerge: node.parents.length > 1,
        authorName: node.author_name,
        authorEmail: node.author_email,
      };
      nodePositions.push(pos);
      nodeBySha.set(node.sha, pos);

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

      const nodeEdges: PrecomputedEdge[] = [];
      for (let eIdx = 0; eIdx < edgesToRender.length; eIdx++) {
        const edge = edgesToRender[eIdx];
        const target = shaToRow.get(edge.toSha);
        if (!target) continue;
        const x2 = graphPadX + target.lane * laneWidth;
        const y2 = target.row * rowHeight + rowHeight / 2;
        const preEdge: PrecomputedEdge = {
          key: `${node.sha}-${edge.toSha}-${eIdx}`,
          fromSha: node.sha,
          d: metroEdgePath(x1, y1, x2, y2, edge.edgeType, rowHeight),
          stroke: railColor(edge.colorIdx),
        };
        edges.push(preEdge);
        nodeEdges.push(preEdge);
      }
      if (nodeEdges.length > 0) {
        edgesBySource.set(node.sha, nodeEdges);
      }
    }

    return { edges, edgesBySource, nodePositions, nodeBySha };
  }, [nodes, rowHeight, rowOffset, shaToRow, laneWidth, graphPadX]);

  const handleRowHoverEnter = useCallback(
    (sha: string) => {
      setHoveredSha(sha);
      if (prefetchTimerRef.current !== null) {
        window.clearTimeout(prefetchTimerRef.current);
      }
      if (onPrefetchCommit) {
        prefetchTimerRef.current = window.setTimeout(() => {
          prefetchTimerRef.current = null;
          onPrefetchCommit(sha);
        }, 60);
      }
    },
    [onPrefetchCommit],
  );

  const handleRowHoverLeave = useCallback((sha: string) => {
    setHoveredSha((curr) => (curr === sha ? null : curr));
    if (prefetchTimerRef.current !== null) {
      window.clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }
  }, []);

  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent, node: CommitNode) => {
      e.preventDefault();
      onSelectCommit(node.sha);
      setContextMenu({ x: e.clientX, y: e.clientY, node });
    },
    [onSelectCommit],
  );

  const selectedPos =
    inspectorMode === 'commit' && selectedSha
      ? precomputedGraph.nodeBySha.get(selectedSha) ?? null
      : null;
  const selectedEdges =
    inspectorMode === 'commit' && selectedSha
      ? precomputedGraph.edgesBySource.get(selectedSha) ?? null
      : null;
  const hoveredPos = hoveredSha ? precomputedGraph.nodeBySha.get(hoveredSha) ?? null : null;
  const hoveredEdges = hoveredSha ? precomputedGraph.edgesBySource.get(hoveredSha) ?? null : null;

  const isAvatarForPos = (pos: PrecomputedNode | null) =>
    Boolean(pos) && (nodeStyle === 'avatars-all' || (nodeStyle === 'avatars' && !pos!.isMerge));

  const selectedIsAvatar = isAvatarForPos(selectedPos);
  const hoveredIsAvatar = isAvatarForPos(hoveredPos);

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
              className={`h-7 px-2 rounded-md border text-[0.74rem] font-medium flex items-center gap-1 shrink-0 transition cursor-pointer ${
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
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/12 text-[0.74rem] font-mono text-cyan-300">
              <GitBranch className="w-3 h-3" />
              {branchFilter}
              <button type="button" onClick={onClearBranchFilter} className="hover:text-primary cursor-pointer">
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[0.74rem] text-muted shrink-0 relative" ref={popoverRef}>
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
                  onClick={() => updatePrefs(DEFAULT_GRAPH_PREFS)}
                  className="text-[0.74rem] text-cyan-300 hover:underline cursor-pointer"
                >
                  Reset
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="text-[0.72rem] font-medium text-muted uppercase tracking-wider">
                  Visible Columns
                </div>
                <ToggleRow
                  label="Metro-Rail Graph"
                  checked={prefs.showGraph}
                  onChange={(v) => updatePrefs((p) => ({ ...p, showGraph: v }))}
                />
                <ToggleRow
                  label="Branch / Tag Badges"
                  checked={prefs.showRefs}
                  onChange={(v) => updatePrefs((p) => ({ ...p, showRefs: v }))}
                />
                {prefs.showRefs && (
                  <div className="flex items-center justify-between pl-4 py-0.5 text-[0.74rem] text-secondary">
                    <span>Ref Placement</span>
                    <div className="flex rounded bg-input border border-subtle p-0.5">
                      {(['inline', 'column'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => updatePrefs((p) => ({ ...p, refsPlacement: mode }))}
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
                  onChange={(v) => updatePrefs((p) => ({ ...p, showAuthor: v }))}
                />
                <ToggleRow
                  label="Date"
                  checked={prefs.showDate}
                  onChange={(v) => updatePrefs((p) => ({ ...p, showDate: v }))}
                />
                {prefs.showDate && (
                  <div className="flex items-center justify-between pl-4 py-0.5 text-[0.74rem] text-secondary">
                    <span>Date Style</span>
                    <div className="flex rounded bg-input border border-subtle p-0.5">
                      {(['relative', 'absolute'] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => updatePrefs((p) => ({ ...p, dateFormat: fmt }))}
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
                  onChange={(v) => updatePrefs((p) => ({ ...p, showSha: v }))}
                />
                <ToggleRow
                  label="GPG & CI Status"
                  checked={prefs.showGpgCi}
                  onChange={(v) => updatePrefs((p) => ({ ...p, showGpgCi: v }))}
                />
              </div>

              <div className="space-y-1.5 pt-2 border-t border-subtle">
                <div className="text-[0.72rem] font-medium text-muted uppercase tracking-wider">
                  Graph Motion &amp; Style
                </div>
                <ToggleRow
                  label="Smooth Animations"
                  checked={prefs.animations}
                  onChange={(v) => updatePrefs((p) => ({ ...p, animations: v }))}
                />
                <div className="flex items-center justify-between py-0.5 text-[0.74rem] text-secondary">
                  <span>Graph Nodes</span>
                  <div className="flex rounded bg-input border border-subtle p-0.5">
                    {(
                      [
                        ['avatars', 'Avatars'],
                        ['avatars-all', 'All'],
                        ['dots', 'Dots'],
                      ] as const
                    ).map(([styleId, label]) => (
                      <button
                        key={styleId}
                        type="button"
                        data-testid={`graph-node-style-${styleId}`}
                        onClick={() =>
                          updatePrefs((p) => ({
                            ...p,
                            nodeStyle: styleId,
                            avatarNodes: styleId !== 'dots',
                          }))
                        }
                        className={`px-1.5 py-0.5 rounded cursor-pointer ${
                          nodeStyle === styleId
                            ? 'bg-card text-primary font-medium'
                            : 'text-muted hover:text-primary'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between py-0.5 text-[0.74rem] text-secondary">
                  <span>Row Density</span>
                  <div className="flex rounded bg-input border border-subtle p-0.5">
                    {(['compact', 'standard', 'relaxed'] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => updatePrefs((p) => ({ ...p, density: d }))}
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
      <div className="h-7 px-4 border-b border-subtle flex items-center text-[0.74rem] font-medium text-muted select-none shrink-0">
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
              <StaticMetroGraphLayer
                edges={precomputedGraph.edges}
                nodePositions={precomputedGraph.nodePositions}
                showWipRow={showWipRow}
                headRowInfo={headRowInfo}
                headSha={graph?.head_sha ?? null}
                rowHeight={rowHeight}
                laneWidth={laneWidth}
                graphPadX={graphPadX}
                animations={prefs.animations}
                nodeStyle={nodeStyle}
              />

              {/* Tiny Active Overlay: Selected + Hovered Edge Trails, Ripple & Halo (max 1-4 paths -> 60fps) */}
              <g>
                {selectedEdges &&
                  selectedEdges.map((edge) => (
                    <g key={`sel-edge-${edge.key}`}>
                      <path
                        d={edge.d}
                        fill="none"
                        stroke={edge.stroke}
                        strokeWidth={6.5}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity={0.28}
                      />
                      <path
                        d={edge.d}
                        fill="none"
                        stroke={edge.stroke}
                        strokeWidth={3.0}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity={1}
                      />
                      {prefs.animations && (
                        <path
                          d={edge.d}
                          fill="none"
                          stroke="#ffffff"
                          strokeWidth={1.8}
                          strokeLinecap="round"
                          strokeDasharray="6 14"
                          opacity={0.65}
                          className="animate-rail-flow"
                        />
                      )}
                    </g>
                  ))}

                {hoveredEdges &&
                  hoveredEdges.map((edge) => (
                    <g key={`hov-edge-${edge.key}`}>
                      <path
                        d={edge.d}
                        fill="none"
                        stroke={edge.stroke}
                        strokeWidth={6.5}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity={0.28}
                      />
                      <path
                        d={edge.d}
                        fill="none"
                        stroke={edge.stroke}
                        strokeWidth={3.0}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity={1}
                      />
                      {prefs.animations && (
                        <path
                          d={edge.d}
                          fill="none"
                          stroke="#ffffff"
                          strokeWidth={1.8}
                          strokeLinecap="round"
                          strokeDasharray="6 14"
                          opacity={0.65}
                          className="animate-rail-flow"
                        />
                      )}
                    </g>
                  ))}

                {selectedPos && (
                  <>
                    {prefs.animations && (
                      <circle
                        key={`ripple-${selectedPos.sha}`}
                        cx={selectedPos.cx}
                        cy={selectedPos.cy}
                        r={selectedIsAvatar ? 12 : 7}
                        fill="none"
                        stroke={selectedPos.color}
                        strokeWidth={2}
                        className="animate-node-ripple"
                      />
                    )}
                    <circle
                      cx={selectedPos.cx}
                      cy={selectedPos.cy}
                      r={selectedIsAvatar ? 13 : 8.5}
                      fill={selectedPos.color}
                      opacity={0.28}
                    />
                  </>
                )}

                {hoveredPos && (
                  <>
                    <circle
                      cx={hoveredPos.cx}
                      cy={hoveredPos.cy}
                      r={hoveredIsAvatar ? 13.5 : 8}
                      fill={hoveredPos.color}
                      opacity={0.24}
                    />
                    {!hoveredIsAvatar && (
                      <circle
                        cx={hoveredPos.cx}
                        cy={hoveredPos.cy}
                        r={hoveredPos.isMerge ? 6.2 : 5.1}
                        fill={hoveredPos.isMerge ? 'var(--bg-canvas)' : hoveredPos.color}
                        stroke={hoveredPos.isMerge ? hoveredPos.color : 'var(--bg-canvas)'}
                        strokeWidth={hoveredPos.isMerge ? 2.4 : 1.6}
                      />
                    )}
                  </>
                )}
              </g>
            </svg>
          )}

          {/* Memoized Avatar Node Overlay (independent of hoveredSha / selectedSha) */}
          {prefs.showGraph && nodeStyle !== 'dots' && (
            <AvatarNodeOverlay
              nodePositions={precomputedGraph.nodePositions}
              svgLeftOffset={svgLeftOffset}
              svgWidth={svgWidth}
              svgHeight={svgHeight}
              nodeStyle={nodeStyle}
            />
          )}

          {/* Tiny 1-2 Element Active Avatar Glow / Hover Pop Overlay */}
          {prefs.showGraph && (selectedIsAvatar || hoveredIsAvatar) && (
            <div
              style={{ left: svgLeftOffset, width: svgWidth, height: svgHeight }}
              className="absolute top-0 pointer-events-none z-30"
            >
              {selectedPos && selectedIsAvatar && selectedPos.sha !== hoveredPos?.sha && (
                <div
                  style={{
                    left: selectedPos.cx - 10,
                    top: selectedPos.cy - 10,
                    boxShadow: `0 0 12px ${selectedPos.color}77, 0 0 0 1.5px var(--bg-canvas)`,
                  }}
                  className="absolute rounded-full"
                >
                  <AuthorAvatar
                    name={selectedPos.authorName}
                    email={selectedPos.authorEmail}
                    size={20}
                    ringColor={selectedPos.color}
                    ringWidth={2}
                  />
                </div>
              )}

              {hoveredPos && hoveredIsAvatar && (
                <div
                  style={{
                    left: hoveredPos.cx - 10,
                    top: hoveredPos.cy - 10,
                    transform: prefs.animations ? 'scale(1.16)' : 'scale(1)',
                    boxShadow: `0 0 12px ${hoveredPos.color}88, 0 0 0 1.5px var(--bg-canvas)`,
                  }}
                  className="absolute rounded-full transition-transform duration-150"
                >
                  <AuthorAvatar
                    name={hoveredPos.authorName}
                    email={hoveredPos.authorEmail}
                    size={20}
                    ringColor={hoveredPos.color}
                    ringWidth={2}
                  />
                </div>
              )}
            </div>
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
                    <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-300 text-[0.74rem] font-mono font-medium">
                      WIP
                    </span>
                  </div>
                )}
                {prefs.showGraph && <div style={{ width: svgWidth }} className="shrink-0" />}
                <div className="flex-1 min-w-0 px-2 flex items-center gap-2">
                  <span className="text-[0.86rem] font-medium text-amber-300 truncate">
                    Working Tree Changes
                  </span>
                  <div className="flex items-center gap-1.5 text-[0.74rem] font-mono shrink-0">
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
                  <div className="w-16 text-right pl-2 font-mono text-[0.74rem] text-amber-300">
                    index
                  </div>
                )}
              </div>
            )}

            {nodes.map((node) => (
              <CommitRow
                key={node.sha}
                node={node}
                remotes={remotes}
                isSelected={inspectorMode === 'commit' && selectedSha === node.sha}
                rowHeight={rowHeight}
                useDedicatedRefCol={useDedicatedRefCol}
                svgWidth={svgWidth}
                showGraph={prefs.showGraph}
                showRefs={prefs.showRefs}
                showGpgCi={prefs.showGpgCi}
                showAuthor={prefs.showAuthor}
                showDate={prefs.showDate}
                dateFormat={prefs.dateFormat}
                showSha={prefs.showSha}
                onHoverEnter={handleRowHoverEnter}
                onHoverLeave={handleRowHoverLeave}
                onSelect={onSelectCommit}
                onContextMenu={handleRowContextMenu}
              />
            ))}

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
            <span className="font-mono text-[0.74rem] text-cyan-400">{contextMenu.node.short_sha}</span>
            <span className="text-[0.7rem] text-muted truncate max-w-[120px]">{contextMenu.node.author_name}</span>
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
          <div className="px-3 py-1 text-[0.7rem] font-medium text-muted">Reset HEAD to Here</div>
          <div className="px-2 pb-1 grid grid-cols-3 gap-1">
            {(['soft', 'mixed', 'hard'] as const).map((resetMode) => (
              <button
                key={resetMode}
                type="button"
                onClick={() => {
                  onReset(contextMenu.node.sha, resetMode);
                  setContextMenu(null);
                }}
                className={`px-1.5 py-1 rounded text-[0.74rem] font-medium cursor-pointer capitalize ${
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
});

const StaticMetroGraphLayer = memo(function StaticMetroGraphLayer({
  edges,
  nodePositions,
  showWipRow,
  headRowInfo,
  headSha,
  rowHeight,
  laneWidth,
  graphPadX,
  animations,
  nodeStyle,
}: {
  edges: PrecomputedEdge[];
  nodePositions: PrecomputedNode[];
  showWipRow: boolean;
  headRowInfo: { row: number; lane: number; color: number } | undefined;
  headSha: string | null;
  rowHeight: number;
  laneWidth: number;
  graphPadX: number;
  animations: boolean;
  nodeStyle: GraphNodeStyle;
}) {
  return (
    <>
      {/* WIP -> HEAD flowing dashed connector */}
      {showWipRow && headRowInfo && (
        <>
          <path
            d={metroEdgePath(
              graphPadX + headRowInfo.lane * laneWidth,
              rowHeight / 2,
              graphPadX + headRowInfo.lane * laneWidth,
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
              graphPadX + headRowInfo.lane * laneWidth,
              rowHeight / 2,
              graphPadX + headRowInfo.lane * laneWidth,
              headRowInfo.row * rowHeight + rowHeight / 2,
              'straight',
              rowHeight,
            )}
            fill="none"
            stroke="#fbbf24"
            strokeWidth={2}
            strokeDasharray="5 4"
            className={animations ? 'animate-rail-flow' : undefined}
            opacity={0.92}
          />
        </>
      )}

      {/* Precomputed Static Metro-Rail Edges with Luminous Under-Glow + Canvas Halo */}
      <g>
        {edges.map((edge) => (
          <g key={edge.key}>
            <path
              d={edge.d}
              fill="none"
              stroke={edge.stroke}
              strokeWidth={5.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="var(--rail-glow-opacity, 0.14)"
            />
            <path
              d={edge.d}
              fill="none"
              stroke="var(--bg-canvas)"
              strokeWidth={4.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={edge.d}
              fill="none"
              stroke={edge.stroke}
              strokeWidth={2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.9}
            />
          </g>
        ))}
      </g>

      {/* WIP Node */}
      {showWipRow && (
        <g>
          <circle
            cx={graphPadX + (headRowInfo?.lane ?? 0) * laneWidth}
            cy={rowHeight / 2}
            r={7.5}
            fill="#fbbf24"
            className={animations ? 'animate-head-breathe' : undefined}
            opacity={0.22}
          />
          <circle
            cx={graphPadX + (headRowInfo?.lane ?? 0) * laneWidth}
            cy={rowHeight / 2}
            r={4.5}
            fill="var(--bg-canvas)"
            stroke="#fbbf24"
            strokeWidth={2}
            strokeDasharray="3 2"
          />
        </g>
      )}

      {/* Precomputed Static Commit Nodes & HEAD Orbital Rings */}
      <g>
        {nodePositions.map((pos) => {
          const isHead = pos.sha === headSha;
          const isAvatar =
            nodeStyle === 'avatars-all' || (nodeStyle === 'avatars' && !pos.isMerge);

          if (isAvatar) {
            return (
              <g key={pos.sha}>
                {isHead && (
                  <>
                    <circle
                      cx={pos.cx}
                      cy={pos.cy}
                      r={13}
                      fill={pos.color}
                      className={animations ? 'animate-head-breathe' : undefined}
                      opacity={0.26}
                    />
                    <circle
                      cx={pos.cx}
                      cy={pos.cy}
                      r={13.5}
                      fill="none"
                      stroke={pos.color}
                      strokeWidth={1.3}
                      strokeDasharray="3 4"
                      opacity={0.8}
                      className={animations ? 'animate-spin-slow' : undefined}
                    />
                  </>
                )}
                {nodeStyle === 'avatars-all' && pos.isMerge && (
                  <circle
                    cx={pos.cx}
                    cy={pos.cy}
                    r={12.5}
                    fill="none"
                    stroke={pos.color}
                    strokeWidth={1.2}
                    opacity={0.55}
                  />
                )}
                <circle cx={pos.cx} cy={pos.cy} r={11.5} fill="var(--bg-canvas)" />
              </g>
            );
          }

          return (
            <g key={pos.sha}>
              {isHead && (
                <>
                  <circle
                    cx={pos.cx}
                    cy={pos.cy}
                    r={9.5}
                    fill={pos.color}
                    className={animations ? 'animate-head-breathe' : undefined}
                    opacity={0.24}
                  />
                  <circle
                    cx={pos.cx}
                    cy={pos.cy}
                    r={10.5}
                    fill="none"
                    stroke={pos.color}
                    strokeWidth={1.2}
                    strokeDasharray="3 4"
                    opacity={0.8}
                    className={animations ? 'animate-spin-slow' : undefined}
                  />
                </>
              )}
              {pos.isMerge ? (
                <>
                  <circle cx={pos.cx} cy={pos.cy} r={7.5} fill={pos.color} opacity={0.2} />
                  <circle
                    cx={pos.cx}
                    cy={pos.cy}
                    r={5}
                    fill="var(--bg-canvas)"
                    stroke={pos.color}
                    strokeWidth={2.2}
                  />
                  <circle cx={pos.cx} cy={pos.cy} r={2.1} fill={pos.color} />
                </>
              ) : (
                <circle
                  cx={pos.cx}
                  cy={pos.cy}
                  r={4.2}
                  fill={pos.color}
                  stroke="var(--bg-canvas)"
                  strokeWidth={1.6}
                />
              )}
            </g>
          );
        })}
      </g>
    </>
  );
});

const AvatarNodeOverlay = memo(function AvatarNodeOverlay({
  nodePositions,
  svgLeftOffset,
  svgWidth,
  svgHeight,
  nodeStyle,
}: {
  nodePositions: PrecomputedNode[];
  svgLeftOffset: number;
  svgWidth: number;
  svgHeight: number;
  nodeStyle: GraphNodeStyle;
}) {
  return (
    <div
      data-testid="avatar-node-overlay"
      style={{ left: svgLeftOffset, width: svgWidth, height: svgHeight }}
      className="absolute top-0 pointer-events-none z-20"
    >
      {nodePositions.map((pos) => {
        if (nodeStyle === 'avatars' && pos.isMerge) return null;
        return (
          <div
            key={pos.sha}
            style={{
              left: pos.cx - 10,
              top: pos.cy - 10,
              boxShadow: '0 0 0 1.5px var(--bg-canvas)',
            }}
            className="absolute rounded-full"
          >
            <AuthorAvatar
              name={pos.authorName}
              email={pos.authorEmail}
              size={20}
              ringColor={pos.color}
              ringWidth={2}
            />
          </div>
        );
      })}
    </div>
  );
});

const CommitRow = memo(function CommitRow({
  node,
  remotes,
  isSelected,
  rowHeight,
  useDedicatedRefCol,
  svgWidth,
  showGraph,
  showRefs,
  showGpgCi,
  showAuthor,
  showDate,
  dateFormat,
  showSha,
  onHoverEnter,
  onHoverLeave,
  onSelect,
  onContextMenu,
}: {
  node: CommitNode;
  remotes?: RemoteInfo[];
  isSelected: boolean;
  rowHeight: number;
  useDedicatedRefCol: boolean;
  svgWidth: number;
  showGraph: boolean;
  showRefs: boolean;
  showGpgCi: boolean;
  showAuthor: boolean;
  showDate: boolean;
  dateFormat: 'relative' | 'absolute';
  showSha: boolean;
  onHoverEnter: (sha: string) => void;
  onHoverLeave: (sha: string) => void;
  onSelect: (sha: string) => void;
  onContextMenu: (e: React.MouseEvent, node: CommitNode) => void;
}) {
  const color = railColor(node.color_index);
  const groupedRefs = useMemo(() => groupCommitRefs(node.refs), [node.refs]);

  return (
    <div
      onMouseEnter={() => onHoverEnter(node.sha)}
      onMouseLeave={() => onHoverLeave(node.sha)}
      onClick={() => onSelect(node.sha)}
      onContextMenu={(e) => onContextMenu(e, node)}
      style={{
        height: rowHeight,
        background: isSelected
          ? `linear-gradient(90deg, ${color}18 0%, ${color}08 32%, transparent 72%)`
          : undefined,
        boxShadow: isSelected ? `inset 3px 0 0 ${color}` : undefined,
      }}
      className={`px-4 flex items-center cursor-pointer border-b border-subtle transition-colors duration-150 ${
        isSelected ? 'bg-selected' : 'hover:bg-hover'
      }`}
    >
      {useDedicatedRefCol && (
        <div
          style={{ width: REF_COL_WIDTH }}
          className="shrink-0 pr-2 flex items-center justify-end gap-1 overflow-hidden"
        >
          {groupedRefs.slice(0, 2).map((refBadge, idx) => (
            <InlineRefBadge
              key={`${refBadge.kind}-${refBadge.name}-${idx}`}
              badge={refBadge}
              railColor={color}
              remotes={remotes}
            />
          ))}
          {groupedRefs.length > 2 && (
            <span className="text-[0.7rem] font-mono text-muted">
              +{groupedRefs.length - 2}
            </span>
          )}
        </div>
      )}

      {showGraph && <div style={{ width: svgWidth }} className="shrink-0" />}

      {/* Commit Message + Optional Inline Refs + GPG/CI */}
      <div className="flex-1 min-w-0 px-2 flex items-center gap-2">
        <span className="text-[0.86rem] font-[450] text-primary truncate">
          {node.summary}
        </span>

        {showRefs && !useDedicatedRefCol && groupedRefs.length > 0 && (
          <div className="flex items-center gap-1 shrink-0">
            {groupedRefs.slice(0, 3).map((refBadge, idx) => (
              <InlineRefBadge
                key={`${refBadge.kind}-${refBadge.name}-${idx}`}
                badge={refBadge}
                railColor={color}
                remotes={remotes}
              />
            ))}
            {groupedRefs.length > 3 && (
              <span className="text-[0.7rem] font-mono text-muted">
                +{groupedRefs.length - 3}
              </span>
            )}
          </div>
        )}

        {showGpgCi &&
          node.gpg_status &&
          (node.gpg_status === 'good' || node.gpg_status === 'G') && (
            <span
              title={`GPG Verified${node.gpg_signer ? `: ${node.gpg_signer}` : ''}`}
              className="shrink-0"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            </span>
          )}
        {showGpgCi &&
          node.gpg_status &&
          (node.gpg_status === 'bad' || node.gpg_status === 'B') && (
            <span title="Bad GPG Signature" className="shrink-0">
              <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
            </span>
          )}
        {showGpgCi && node.ci_status && (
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
      {showAuthor && (
        <div className="w-28 hidden sm:flex items-center justify-end gap-1.5 px-2 min-w-0 shrink-0">
          <AuthorAvatar
            name={node.author_name}
            email={node.author_email}
            size={18}
          />
          <span className="text-xs text-secondary truncate">{node.author_name}</span>
        </div>
      )}

      {/* Date */}
      {showDate && (
        <div
          className={`${
            dateFormat === 'absolute' ? 'w-24' : 'w-14'
          } text-right px-2 text-[0.74rem] text-muted hidden sm:block shrink-0 font-mono`}
        >
          {dateFormat === 'absolute'
            ? formatAbsoluteShort(node.author_date)
            : formatCompactTime(node.author_date)}
        </div>
      )}

      {/* SHA */}
      {showSha && (
        <div className="w-16 text-right pl-2 font-mono text-[0.74rem] text-muted shrink-0">
          {node.short_sha}
        </div>
      )}
    </div>
  );
});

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
    const c = dy * 0.62;
    return `M ${x1} ${y1} C ${x1} ${y1 + c}, ${x2} ${y2 - c}, ${x2} ${y2}`;
  }

  const step = Math.min(rowHeight, Math.abs(dy) * 0.5) * Math.sign(dy);
  const c = step * 0.62;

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

type GroupedRefBadge =
  | {
      kind: 'branch';
      name: string;
      is_head: boolean;
      hasLocal: boolean;
      remotes: string[];
      tooltip: string;
    }
  | {
      kind: 'tag' | 'stash';
      name: string;
      tooltip: string;
    };

function parseRemoteRef(ref: RefBadge): { remoteName: string; branchName: string } {
  const slashIdx = ref.name.indexOf('/');
  const remoteName = ref.remote || (slashIdx > 0 ? ref.name.slice(0, slashIdx) : 'origin');
  const branchName = slashIdx > 0 ? ref.name.slice(slashIdx + 1) : ref.name;
  return { remoteName, branchName };
}

function groupCommitRefs(refs: RefBadge[]): GroupedRefBadge[] {
  const localRefs = refs.filter((r) => r.kind === 'local');
  const remoteRefs = refs.filter((r) => r.kind === 'remote');
  const otherRefs = refs.filter((r) => r.kind !== 'local' && r.kind !== 'remote');

  const consumedRemoteIdx = new Set<number>();
  const out: GroupedRefBadge[] = [];

  for (const local of localRefs) {
    const matchedRemotes: string[] = [];
    const matchedFullNames: string[] = [];
    remoteRefs.forEach((remote, idx) => {
      const { remoteName, branchName } = parseRemoteRef(remote);
      if (branchName === local.name) {
        consumedRemoteIdx.add(idx);
        if (!matchedRemotes.includes(remoteName)) {
          matchedRemotes.push(remoteName);
        }
        matchedFullNames.push(remote.name);
      }
    });

    out.push({
      kind: 'branch',
      name: local.name,
      is_head: Boolean(local.is_head),
      hasLocal: true,
      remotes: matchedRemotes,
      tooltip:
        matchedFullNames.length > 0
          ? `Local: ${local.name} • Remote: ${matchedFullNames.join(', ')}`
          : `Local branch: ${local.name}`,
    });
  }

  remoteRefs.forEach((remote, idx) => {
    if (consumedRemoteIdx.has(idx)) return;
    const { remoteName, branchName } = parseRemoteRef(remote);
    out.push({
      kind: 'branch',
      name: remoteName === 'origin' ? branchName : remote.name,
      is_head: false,
      hasLocal: false,
      remotes: [remoteName],
      tooltip: `Remote branch: ${remote.name}`,
    });
  });

  for (const r of otherRefs) {
    out.push({
      kind: r.kind === 'stash' ? 'stash' : 'tag',
      name: r.name,
      tooltip: r.name,
    });
  }

  return out;
}

function resolveRemoteProvider(
  remoteName: string,
  remotes?: RemoteInfo[],
): 'github' | 'gitlab' | 'bitbucket' | 'generic' {
  const info = remotes?.find((r) => r.name === remoteName);
  if (info?.provider) return info.provider;
  const url = (info?.fetch_url || info?.push_url || '').toLowerCase();
  if (url.includes('github')) return 'github';
  if (url.includes('gitlab')) return 'gitlab';
  if (url.includes('bitbucket')) return 'bitbucket';
  return 'generic';
}

function RemoteProviderIcon({
  remoteName,
  remotes,
}: {
  remoteName: string;
  remotes?: RemoteInfo[];
}) {
  const provider = resolveRemoteProvider(remoteName, remotes);
  if (provider === 'github') {
    return (
      <svg
        data-testid="ref-icon-remote"
        aria-hidden="true"
        viewBox="0 0 16 16"
        fill="currentColor"
        className="w-3 h-3 shrink-0 opacity-90"
      >
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
      </svg>
    );
  }
  if (provider === 'gitlab') {
    return (
      <svg
        data-testid="ref-icon-remote"
        aria-hidden="true"
        viewBox="0 0 16 16"
        fill="currentColor"
        className="w-3 h-3 shrink-0 opacity-90"
      >
        <path d="m15.734 6.1-.022-.058L13.534.358a.568.568 0 0 0-.563-.356.583.583 0 0 0-.328.122.582.582 0 0 0-.193.294l-1.47 4.499H5.025l-1.47-4.5A.572.572 0 0 0 2.47.358L.289 6.04l-.022.057A4.044 4.044 0 0 0 1.61 10.77l.007.006.02.014 3.318 2.485 1.64 1.242 1 .755a.673.673 0 0 0 .814 0l1-.755 1.64-1.242 3.338-2.5.009-.007a4.046 4.046 0 0 0 1.339-4.67Z" />
      </svg>
    );
  }
  if (provider === 'bitbucket') {
    return (
      <svg
        data-testid="ref-icon-remote"
        aria-hidden="true"
        viewBox="0 0 16 16"
        fill="currentColor"
        className="w-3 h-3 shrink-0 opacity-90"
      >
        <path d="M.778 1.213a.768.768 0 0 0-.768.892l2.17 13.095a1.04 1.04 0 0 0 1.024.868h10.227a.768.768 0 0 0 .768-.646L15.99 2.105a.768.768 0 0 0-.768-.892H.778Zm9.007 9.914H6.224l-.962-5.04h5.485l-.962 5.04Z" />
      </svg>
    );
  }
  return <Cloud data-testid="ref-icon-remote" className="w-3 h-3 shrink-0 opacity-90" />;
}

function InlineRefBadge({
  badge,
  railColor: color,
  remotes,
}: {
  badge: GroupedRefBadge;
  railColor: string;
  remotes?: RemoteInfo[];
}) {
  if (badge.kind !== 'branch') {
    if (badge.kind === 'tag') {
      return (
        <span
          title={badge.tooltip}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.74rem] font-medium font-mono bg-amber-500/12 text-amber-300 max-w-[110px] truncate"
        >
          <Tag className="w-2.5 h-2.5 shrink-0" />
          <span className="truncate">{badge.name}</span>
        </span>
      );
    }
    return (
      <span
        title={badge.tooltip}
        className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[0.74rem] font-medium font-mono bg-violet-500/12 text-violet-300 max-w-[110px] truncate"
      >
        {badge.name}
      </span>
    );
  }

  const hasRemote = badge.remotes.length > 0;
  const testId =
    badge.hasLocal && hasRemote
      ? 'ref-badge-synced'
      : badge.hasLocal
        ? 'ref-badge-local'
        : 'ref-badge-remote';

  return (
    <span
      data-testid={testId}
      title={badge.tooltip}
      style={
        badge.is_head || !badge.hasLocal
          ? undefined
          : ({
              '--rail-color': color,
              backgroundColor: `${color}1a`,
              borderColor: `${color}45`,
              color,
            } as React.CSSProperties)
      }
      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.74rem] font-medium font-mono max-w-[165px] border ${
        badge.is_head
          ? 'bg-emerald-500/18 border-emerald-400/40 text-emerald-200'
          : badge.hasLocal
            ? 'ref-pill-local'
            : 'bg-sky-500/14 border-sky-400/35 text-cyan-300'
      }`}
    >
      {badge.is_head && <Check className="w-3 h-3 shrink-0" />}
      <span className="truncate">{badge.name}</span>
      {badge.hasLocal && (
        <Laptop data-testid="ref-icon-local" className="w-3 h-3 shrink-0 opacity-90" />
      )}
      {hasRemote && <RemoteProviderIcon remoteName={badge.remotes[0]} remotes={remotes} />}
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
