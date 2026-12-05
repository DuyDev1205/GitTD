import { useMemo, useState } from 'react';
import {
  Archive,
  Box,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderTree,
  GitBranch,
  GitPullRequest,
  Globe,
  Plug,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { ProviderAccount, PullRequest, RefsResponse, RemoteInfo } from '../types/api';
import { buildBranchTree, type BranchTreeNode } from '../utils/format';
import { ProviderGlyph } from './Logo';

interface LeftSidebarProps {
  width: number;
  refs: RefsResponse | null;
  pullRequests: PullRequest[];
  accounts: ProviderAccount[];
  headBranch: string | null;
  branchFilter: string | null;
  onSelectBranchFilter: (branch: string | null) => void;
  onCheckoutBranch: (name: string) => void;
  onDeleteBranch: (name: string) => void;
  onMergeBranch: (name: string) => void;
  onApplyStash: (index: number, pop: boolean) => void;
  onDropStash: (index: number) => void;
  onDeleteTag: (name: string) => void;
  onOpenCreatePr: () => void;
  onOpenIntegrations: () => void;
}

export function LeftSidebar({
  width,
  refs,
  pullRequests,
  accounts,
  headBranch,
  branchFilter,
  onSelectBranchFilter,
  onCheckoutBranch,
  onDeleteBranch,
  onMergeBranch,
  onApplyStash,
  onDropStash,
  onDeleteTag,
  onOpenCreatePr,
  onOpenIntegrations,
}: LeftSidebarProps) {
  const [refSearch, setRefSearch] = useState('');
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    local: true,
    remote: true,
    pulls: true,
    tags: true,
    stashes: true,
    worktrees: false,
    submodules: false,
  });

  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({
    feat: true,
    fix: true,
    release: true,
  });

  const toggleSection = (key: string) =>
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));

  const toggleFolder = (path: string) =>
    setExpandedFolders((prev) => ({ ...prev, [path]: !prev[path] }));

  const q = refSearch.trim().toLowerCase();

  const filteredLocalBranches = useMemo(
    () => (refs?.local_branches ?? []).filter((b) => !q || b.name.toLowerCase().includes(q)),
    [refs?.local_branches, q],
  );

  const localTree = useMemo(() => buildBranchTree(filteredLocalBranches), [filteredLocalBranches]);

  const groupedRemotes = useMemo(() => {
    const map = new Map<string, { remote?: RemoteInfo; branches: RefsResponse['remote_branches'] }>();
    for (const r of refs?.remotes ?? []) {
      map.set(r.name, { remote: r, branches: [] });
    }
    for (const br of refs?.remote_branches ?? []) {
      if (q && !br.name.toLowerCase().includes(q)) continue;
      const remoteName = br.remote || br.name.split('/')[0] || 'origin';
      if (!map.has(remoteName)) {
        map.set(remoteName, { branches: [] });
      }
      map.get(remoteName)!.branches.push(br);
    }
    return Array.from(map.entries());
  }, [refs?.remotes, refs?.remote_branches, q]);

  const filteredPulls = useMemo(
    () =>
      pullRequests.filter(
        (pr) =>
          !q ||
          pr.title.toLowerCase().includes(q) ||
          String(pr.number).includes(q) ||
          pr.source_branch.toLowerCase().includes(q),
      ),
    [pullRequests, q],
  );

  const filteredTags = useMemo(
    () => (refs?.tags ?? []).filter((t) => !q || t.name.toLowerCase().includes(q)),
    [refs?.tags, q],
  );

  const filteredStashes = useMemo(
    () =>
      (refs?.stashes ?? []).filter(
        (s) => !q || s.message.toLowerCase().includes(q) || s.ref_name.toLowerCase().includes(q),
      ),
    [refs?.stashes, q],
  );

  return (
    <aside
      style={{ width }}
      className="bg-panel border-r border-subtle flex flex-col shrink-0 select-none overflow-hidden"
    >
      {/* Filter Input */}
      <div className="p-2 border-b border-subtle space-y-1.5 shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={refSearch}
            onChange={(e) => setRefSearch(e.target.value)}
            placeholder="Filter branches, tags, PRs..."
            className="w-full pl-8 pr-6 py-1 rounded-md bg-input border border-subtle focus:border-cyan-500/60 focus:outline-none text-xs text-primary placeholder:text-muted"
          />
          {refSearch && (
            <button
              type="button"
              onClick={() => setRefSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-primary cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {branchFilter && (
          <div className="flex items-center justify-between px-1">
            <span className="text-[10px] text-cyan-300 font-mono truncate">Filter: {branchFilter}</span>
            <button
              type="button"
              onClick={() => onSelectBranchFilter(null)}
              className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 hover:bg-cyan-500/25 cursor-pointer"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto py-1.5 space-y-1">
        {/* LOCAL BRANCHES */}
        <SectionHeader
          title="Local"
          count={filteredLocalBranches.length}
          open={openSections.local}
          onToggle={() => toggleSection('local')}
          icon={<GitBranch className="w-3.5 h-3.5 text-emerald-400" />}
        />
        {openSections.local && (
          <div className="px-1.5 pb-1">
            {localTree.map((node) => (
              <BranchTreeRow
                key={node.fullPath}
                node={node}
                depth={0}
                headBranch={headBranch}
                branchFilter={branchFilter}
                expandedFolders={expandedFolders}
                onToggleFolder={toggleFolder}
                onSelectFilter={onSelectBranchFilter}
                onCheckout={onCheckoutBranch}
                onDelete={onDeleteBranch}
                onMerge={onMergeBranch}
              />
            ))}
          </div>
        )}

        {/* REMOTE BRANCHES */}
        <SectionHeader
          title="Remote"
          count={refs?.remote_branches.length ?? 0}
          open={openSections.remote}
          onToggle={() => toggleSection('remote')}
          icon={<Globe className="w-3.5 h-3.5 text-cyan-400" />}
        />
        {openSections.remote && (
          <div className="px-2 pb-1 space-y-1.5">
            {groupedRemotes.map(([remoteName, group]) => (
              <div key={remoteName} className="space-y-0.5">
                <div className="flex items-center gap-1.5 px-1.5 py-0.5 text-[11px] font-semibold text-secondary">
                  <ProviderGlyph kind={group.remote?.provider ?? 'generic'} className="w-3.5 h-3.5" />
                  <span>{remoteName}</span>
                </div>
                {group.branches.map((br) => (
                  <div
                    key={br.name}
                    onClick={() => onSelectBranchFilter(branchFilter === br.name ? null : br.name)}
                    onDoubleClick={() => onCheckoutBranch(br.name)}
                    title="Click to filter graph • Double-click to checkout tracking branch"
                    className={`flex items-center justify-between px-2 py-1 rounded text-xs cursor-pointer transition ${
                      branchFilter === br.name
                        ? 'bg-cyan-500/15 text-cyan-200 border border-cyan-500/35'
                        : 'text-secondary hover:bg-hover hover:text-primary'
                    }`}
                  >
                    <span className="truncate font-mono text-[11px]">
                      {br.name.replace(`${remoteName}/`, '')}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        {/* PULL / MERGE REQUESTS */}
        <SectionHeader
          title="Pull / Merge Requests"
          count={filteredPulls.length}
          open={openSections.pulls}
          onToggle={() => toggleSection('pulls')}
          icon={<GitPullRequest className="w-3.5 h-3.5 text-violet-400" />}
          action={
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenCreatePr();
              }}
              title="Create Pull / Merge Request"
              className="p-0.5 rounded hover:bg-card text-muted hover:text-primary cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          }
        />
        {openSections.pulls && (
          <div className="px-2 pb-1 space-y-1">
            {filteredPulls.length === 0 ? (
              <button
                type="button"
                onClick={onOpenIntegrations}
                className="w-full text-left px-2 py-1.5 rounded text-[11px] text-muted hover:text-secondary hover:bg-hover cursor-pointer"
              >
                Connect GitHub/GitLab to load PRs...
              </button>
            ) : (
              filteredPulls.map((pr) => (
                <div
                  key={pr.id}
                  onClick={onOpenIntegrations}
                  className="px-2 py-1.5 rounded border border-transparent hover:border-subtle hover:bg-hover cursor-pointer transition"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11px] font-mono text-violet-300">#{pr.number}</span>
                    <CiDot status={pr.ci_status} />
                  </div>
                  <div className="text-xs text-primary truncate mt-0.5">{pr.title}</div>
                  <div className="text-[10px] text-muted truncate font-mono">
                    {pr.source_branch} → {pr.target_branch}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAGS */}
        <SectionHeader
          title="Tags"
          count={filteredTags.length}
          open={openSections.tags}
          onToggle={() => toggleSection('tags')}
          icon={<Tag className="w-3.5 h-3.5 text-amber-400" />}
        />
        {openSections.tags && (
          <div className="px-2 pb-1 space-y-0.5">
            {filteredTags.map((t) => (
              <div
                key={t.name}
                className="group flex items-center justify-between px-2 py-1 rounded text-xs text-secondary hover:bg-hover hover:text-primary"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <Tag className="w-3 h-3 text-amber-400 shrink-0" />
                  <span className="truncate font-mono text-[11px]">{t.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteTag(t.name)}
                  title="Delete tag"
                  className="opacity-0 group-hover:opacity-100 text-muted hover:text-rose-400 p-0.5 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* STASHES */}
        <SectionHeader
          title="Stashes"
          count={filteredStashes.length}
          open={openSections.stashes}
          onToggle={() => toggleSection('stashes')}
          icon={<Archive className="w-3.5 h-3.5 text-amber-300" />}
        />
        {openSections.stashes && (
          <div className="px-2 pb-1 space-y-1">
            {filteredStashes.map((st) => (
              <div
                key={st.ref_name}
                className="group px-2 py-1 rounded hover:bg-hover transition border border-transparent hover:border-subtle"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-mono text-amber-300">{st.ref_name}</span>
                  <div className="opacity-0 group-hover:opacity-100 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onApplyStash(st.index, false)}
                      className="text-[10px] px-1 rounded bg-card border border-subtle hover:border-emerald-500/50 text-emerald-300 cursor-pointer"
                    >
                      Apply
                    </button>
                    <button
                      type="button"
                      onClick={() => onApplyStash(st.index, true)}
                      className="text-[10px] px-1 rounded bg-card border border-subtle hover:border-cyan-500/50 text-cyan-300 cursor-pointer"
                    >
                      Pop
                    </button>
                    <button
                      type="button"
                      onClick={() => onDropStash(st.index)}
                      className="text-muted hover:text-rose-400 cursor-pointer"
                      title="Drop stash"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                <div className="text-[11px] text-secondary truncate">{st.message}</div>
              </div>
            ))}
          </div>
        )}

        {/* WORKTREES */}
        <SectionHeader
          title="Worktrees"
          count={refs?.worktrees.length ?? 0}
          open={openSections.worktrees}
          onToggle={() => toggleSection('worktrees')}
          icon={<FolderTree className="w-3.5 h-3.5 text-cyan-300" />}
        />
        {openSections.worktrees && (
          <div className="px-2 pb-1 space-y-1">
            {(refs?.worktrees ?? []).map((wt) => (
              <div key={wt.path} className="px-2 py-1 rounded text-[11px] text-secondary bg-card/40 border border-subtle">
                <div className="font-medium text-primary truncate">{wt.branch || 'detached'}</div>
                <div className="text-[10px] text-muted truncate font-mono">{wt.path}</div>
              </div>
            ))}
          </div>
        )}

        {/* SUBMODULES */}
        <SectionHeader
          title="Submodules"
          count={refs?.submodules.length ?? 0}
          open={openSections.submodules}
          onToggle={() => toggleSection('submodules')}
          icon={<Box className="w-3.5 h-3.5 text-violet-300" />}
        />
        {openSections.submodules && (
          <div className="px-2 pb-2 space-y-1">
            {(refs?.submodules ?? []).length === 0 ? (
              <div className="px-2 py-1 text-[11px] text-muted">No submodules</div>
            ) : (
              (refs?.submodules ?? []).map((sm) => (
                <div key={sm.path} className="px-2 py-1 rounded text-[11px] bg-card/40 border border-subtle">
                  <div className="font-medium text-primary truncate">{sm.name}</div>
                  <div className="text-[10px] text-muted font-mono truncate">{sm.sha.slice(0, 7)}</div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Bottom Quick Integration Bar */}
      <button
        type="button"
        onClick={onOpenIntegrations}
        className="h-9 px-3 border-t border-subtle bg-card/60 hover:bg-hover flex items-center justify-between gap-2 text-xs text-secondary hover:text-primary transition shrink-0 cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Plug className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span className="truncate font-medium">
            {accounts.length > 0 ? 'Integrations Connected' : 'Select an integration'}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {accounts.slice(0, 3).map((acc) => (
            <ProviderGlyph key={acc.id} kind={acc.kind} className="w-3.5 h-3.5" />
          ))}
        </div>
      </button>
    </aside>
  );
}

function SectionHeader({
  title,
  count,
  open,
  onToggle,
  icon,
  action,
}: {
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  icon: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div
      onClick={onToggle}
      className="flex items-center justify-between px-2.5 py-1.5 cursor-pointer hover:bg-hover/60 transition"
    >
      <div className="flex items-center gap-1.5 min-w-0">
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 text-muted shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-muted shrink-0" />
        )}
        {icon}
        <span className="text-[11px] font-bold uppercase tracking-wider text-secondary truncate">
          {title}
        </span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {action}
        <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-card border border-subtle text-muted">
          {count}
        </span>
      </div>
    </div>
  );
}

function BranchTreeRow({
  node,
  depth,
  headBranch,
  branchFilter,
  expandedFolders,
  onToggleFolder,
  onSelectFilter,
  onCheckout,
  onDelete,
  onMerge,
}: {
  node: BranchTreeNode;
  depth: number;
  headBranch: string | null;
  branchFilter: string | null;
  expandedFolders: Record<string, boolean>;
  onToggleFolder: (path: string) => void;
  onSelectFilter: (branch: string | null) => void;
  onCheckout: (name: string) => void;
  onDelete: (name: string) => void;
  onMerge: (name: string) => void;
}) {
  const isFolder = node.children.length > 0 && !node.branch;
  const isExpanded = expandedFolders[node.fullPath] ?? true;

  if (isFolder) {
    return (
      <div>
        <div
          onClick={() => onToggleFolder(node.fullPath)}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          className="flex items-center gap-1.5 py-1 pr-2 rounded text-xs text-secondary hover:bg-hover cursor-pointer"
        >
          {isExpanded ? (
            <FolderOpen className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
          ) : (
            <Folder className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
          )}
          <span className="truncate font-medium">{node.name}</span>
        </div>
        {isExpanded &&
          node.children.map((child) => (
            <BranchTreeRow
              key={child.fullPath}
              node={child}
              depth={depth + 1}
              headBranch={headBranch}
              branchFilter={branchFilter}
              expandedFolders={expandedFolders}
              onToggleFolder={onToggleFolder}
              onSelectFilter={onSelectFilter}
              onCheckout={onCheckout}
              onDelete={onDelete}
              onMerge={onMerge}
            />
          ))}
      </div>
    );
  }

  const branch = node.branch!;
  const isHead = branch.name === headBranch || branch.is_head;
  const isFiltered = branchFilter === branch.name;

  return (
    <div
      style={{ paddingLeft: `${depth * 12 + 8}px` }}
      onClick={() => onSelectFilter(isFiltered ? null : branch.name)}
      onDoubleClick={() => onCheckout(branch.name)}
      title="Click to filter graph • Double-click to checkout"
      className={`group flex items-center justify-between py-1 pr-1.5 rounded text-xs cursor-pointer transition ${
        isHead
          ? 'bg-emerald-500/12 text-emerald-200 border border-emerald-500/35'
          : isFiltered
            ? 'bg-cyan-500/12 text-cyan-200 border border-cyan-500/35'
            : 'text-secondary hover:bg-hover hover:text-primary border border-transparent'
      }`}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <GitBranch className={`w-3.5 h-3.5 shrink-0 ${isHead ? 'text-emerald-400' : 'text-muted'}`} />
        <span className={`truncate font-mono text-[11px] ${isHead ? 'font-bold text-primary' : ''}`}>
          {node.name}
        </span>
        {isHead && (
          <span className="text-[9px] font-bold uppercase px-1 py-0.2 rounded bg-emerald-500/25 text-emerald-300 border border-emerald-500/40 shrink-0">
            HEAD
          </span>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {(branch.ahead ?? 0) > 0 && (
          <span className="text-[10px] font-mono text-emerald-400">↑{branch.ahead}</span>
        )}
        {(branch.behind ?? 0) > 0 && (
          <span className="text-[10px] font-mono text-cyan-400">↓{branch.behind}</span>
        )}
        {!isHead && (
          <div className="hidden group-hover:flex items-center gap-0.5 ml-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMerge(branch.name);
              }}
              title={`Merge ${branch.name} into ${headBranch ?? 'HEAD'}`}
              className="text-[10px] px-1 rounded bg-card border border-subtle text-violet-300 hover:border-violet-500/50 cursor-pointer"
            >
              Merge
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDelete(branch.name);
              }}
              title={`Delete ${branch.name}`}
              className="p-0.5 text-muted hover:text-rose-400 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function CiDot({ status }: { status?: 'success' | 'pending' | 'failure' | null }) {
  if (!status) return null;
  const color =
    status === 'success'
      ? 'bg-emerald-400 shadow-[0_0_6px_rgba(16,185,129,0.7)]'
      : status === 'failure'
        ? 'bg-rose-400 shadow-[0_0_6px_rgba(244,63,94,0.7)]'
        : 'bg-amber-400 animate-pulse';
  return <span className={`w-2 h-2 rounded-full ${color}`} title={`CI: ${status}`} />;
}
