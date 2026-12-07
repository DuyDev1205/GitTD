import { memo, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Box,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Folder,
  FolderOpen,
  FolderTree,
  GitBranch,
  GitPullRequest,
  Globe,
  Pin,
  Plug,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { BranchRef, ProviderAccount, PullRequest, RefsResponse, RemoteInfo } from '../types/api';
import { buildBranchTree, type BranchTreeNode } from '../utils/format';
import { ProviderGlyph } from './Logo';

interface LeftSidebarProps {
  width: number;
  repoPath: string;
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

export const LeftSidebar = memo(function LeftSidebar({
  width,
  repoPath,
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
  const [pinnedBranches, setPinnedBranches] = useState<string[]>([]);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    pinned: true,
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

  // Load/save pinned branches per repository
  useEffect(() => {
    try {
      const raw = localStorage.getItem(`gittd_pinned_branches:${repoPath}`);
      setPinnedBranches(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      setPinnedBranches([]);
    }
  }, [repoPath]);

  const togglePin = (branchName: string) => {
    setPinnedBranches((prev) => {
      const next = prev.includes(branchName)
        ? prev.filter((b) => b !== branchName)
        : [...prev, branchName];
      localStorage.setItem(`gittd_pinned_branches:${repoPath}`, JSON.stringify(next));
      return next;
    });
  };

  const toggleSection = (key: string) =>
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));

  const toggleFolder = (path: string) =>
    setExpandedFolders((prev) => ({ ...prev, [path]: !prev[path] }));

  const q = refSearch.trim().toLowerCase();

  const filteredLocalBranches = useMemo(
    () => (refs?.local_branches ?? []).filter((b) => !q || b.name.toLowerCase().includes(q)),
    [refs?.local_branches, q],
  );

  const pinnedBranchObjs = useMemo(() => {
    const map = new Map<string, BranchRef>();
    (refs?.local_branches ?? []).forEach((b) => map.set(b.name, b));
    return pinnedBranches
      .map((name) => map.get(name))
      .filter((b): b is BranchRef => !!b && (!q || b.name.toLowerCase().includes(q)));
  }, [refs?.local_branches, pinnedBranches, q]);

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

  const worktreeCount = refs?.worktrees.length ?? 0;
  const submoduleCount = refs?.submodules.length ?? 0;

  return (
    <aside
      style={{ width }}
      className="bg-panel border-r border-subtle flex flex-col shrink-0 select-none overflow-hidden"
    >
      {/* Airy Filter Input */}
      <div className="p-2.5 border-b border-subtle space-y-1.5 shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={refSearch}
            onChange={(e) => setRefSearch(e.target.value)}
            placeholder="Filter refs..."
            className="w-full h-7 pl-8 pr-6 rounded-md bg-input border border-subtle focus:border-strong focus:outline-none text-xs text-primary placeholder:text-muted"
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
            <span className="text-[0.74rem] text-cyan-300 font-mono truncate">{branchFilter}</span>
            <button
              type="button"
              onClick={() => onSelectBranchFilter(null)}
              className="text-[0.74rem] text-muted hover:text-primary cursor-pointer"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto py-2 px-1.5 space-y-2">
        {/* Pinned Branches */}
        {pinnedBranchObjs.length > 0 && (
          <div>
            <SectionHeader
              title="Pinned"
              count={pinnedBranchObjs.length}
              open={openSections.pinned}
              onToggle={() => toggleSection('pinned')}
              icon={<Pin className="w-3.5 h-3.5 text-amber-400" />}
            />
            {openSections.pinned && (
              <div className="mt-0.5 space-y-0.5 pl-1">
                {pinnedBranchObjs.map((br) => {
                  const isHead = br.name === headBranch || br.is_head;
                  const isFiltered = branchFilter === br.name;
                  return (
                    <div
                      key={`pin-${br.name}`}
                      onClick={() => onSelectBranchFilter(isFiltered ? null : br.name)}
                      onDoubleClick={() => onCheckoutBranch(br.name)}
                      title="Click to filter • Double-click to checkout"
                      className={`group flex items-center justify-between py-1 px-2 rounded-md text-xs cursor-pointer transition ${
                        isHead
                          ? 'bg-selected text-primary font-medium'
                          : isFiltered
                            ? 'bg-hover text-cyan-300'
                            : 'text-secondary hover:bg-hover hover:text-primary'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isHead && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />}
                        <span className="truncate font-mono text-[0.76rem]">{br.name}</span>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePin(br.name);
                        }}
                        title="Unpin branch"
                        className="opacity-70 hover:opacity-100 text-amber-300 cursor-pointer"
                      >
                        <Pin className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Branches */}
        <div>
          <SectionHeader
            title="Branches"
            count={filteredLocalBranches.length}
            open={openSections.local}
            onToggle={() => toggleSection('local')}
            icon={<GitBranch className="w-3.5 h-3.5 text-emerald-400" />}
          />
          {openSections.local && (
            <div className="mt-0.5 space-y-0.5">
              {localTree.map((node) => (
                <BranchTreeRow
                  key={node.fullPath}
                  node={node}
                  depth={0}
                  headBranch={headBranch}
                  branchFilter={branchFilter}
                  pinnedSet={new Set(pinnedBranches)}
                  expandedFolders={expandedFolders}
                  onToggleFolder={toggleFolder}
                  onSelectFilter={onSelectBranchFilter}
                  onCheckout={onCheckoutBranch}
                  onDelete={onDeleteBranch}
                  onMerge={onMergeBranch}
                  onTogglePin={togglePin}
                />
              ))}
            </div>
          )}
        </div>

        {/* Remotes */}
        <div>
          <SectionHeader
            title="Remotes"
            count={refs?.remote_branches.length ?? 0}
            open={openSections.remote}
            onToggle={() => toggleSection('remote')}
            icon={<Globe className="w-3.5 h-3.5 text-cyan-400" />}
          />
          {openSections.remote && (
            <div className="mt-0.5 space-y-1.5 pl-1">
              {groupedRemotes.map(([remoteName, group]) => (
                <div key={remoteName} className="space-y-0.5">
                  <div className="flex items-center gap-1.5 px-2 py-0.5 text-[0.74rem] font-medium text-muted">
                    <ProviderGlyph kind={group.remote?.provider ?? 'generic'} className="w-3 h-3" />
                    <span>{remoteName}</span>
                  </div>
                  {group.branches.map((br) => (
                    <div
                      key={br.name}
                      onClick={() => onSelectBranchFilter(branchFilter === br.name ? null : br.name)}
                      onDoubleClick={() => onCheckoutBranch(br.name)}
                      title="Click to filter • Double-click to checkout"
                      className={`flex items-center justify-between px-2.5 py-1 rounded-md text-xs cursor-pointer transition ${
                        branchFilter === br.name
                          ? 'bg-selected text-primary'
                          : 'text-secondary hover:bg-hover hover:text-primary'
                      }`}
                    >
                      <span className="truncate font-mono text-[0.76rem]">
                        {br.name.replace(`${remoteName}/`, '')}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Pull Requests */}
        <div>
          <SectionHeader
            title="Pull Requests"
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
                title="New Pull Request"
                className="p-0.5 rounded hover:bg-hover text-muted hover:text-primary cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            }
          />
          {openSections.pulls && (
            <div className="mt-0.5 space-y-0.5 pl-1">
              {filteredPulls.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenIntegrations}
                  className="w-full text-left px-2.5 py-1.5 rounded-md text-[0.74rem] text-muted hover:text-secondary hover:bg-hover cursor-pointer"
                >
                  Connect GitHub or GitLab...
                </button>
              ) : (
                filteredPulls.map((pr) => (
                  <div
                    key={pr.id}
                    onClick={onOpenIntegrations}
                    className="px-2.5 py-1.5 rounded-md hover:bg-hover cursor-pointer transition"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[0.74rem] font-mono text-violet-300">#{pr.number}</span>
                      <CiDot status={pr.ci_status} />
                    </div>
                    <div className="text-xs text-primary truncate mt-0.5">{pr.title}</div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Tags */}
        <div>
          <SectionHeader
            title="Tags"
            count={filteredTags.length}
            open={openSections.tags}
            onToggle={() => toggleSection('tags')}
            icon={<Tag className="w-3.5 h-3.5 text-amber-400" />}
          />
          {openSections.tags && (
            <div className="mt-0.5 space-y-0.5 pl-1">
              {filteredTags.map((t) => (
                <div
                  key={t.name}
                  className="group flex items-center justify-between px-2.5 py-1 rounded-md text-xs text-secondary hover:bg-hover hover:text-primary"
                >
                  <span className="truncate font-mono text-[0.76rem]">{t.name}</span>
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
        </div>

        {/* Stashes */}
        <div>
          <SectionHeader
            title="Stashes"
            count={filteredStashes.length}
            open={openSections.stashes}
            onToggle={() => toggleSection('stashes')}
            icon={<Archive className="w-3.5 h-3.5 text-amber-300" />}
          />
          {openSections.stashes && (
            <div className="mt-0.5 space-y-0.5 pl-1">
              {filteredStashes.map((st) => (
                <div key={st.ref_name} className="group px-2.5 py-1.5 rounded-md hover:bg-hover transition">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[0.74rem] font-mono text-amber-300">{st.ref_name}</span>
                    <div className="opacity-0 group-hover:opacity-100 flex items-center gap-1.5 text-[0.7rem]">
                      <button
                        type="button"
                        onClick={() => onApplyStash(st.index, false)}
                        className="text-emerald-300 hover:underline cursor-pointer"
                      >
                        Apply
                      </button>
                      <button
                        type="button"
                        onClick={() => onApplyStash(st.index, true)}
                        className="text-cyan-300 hover:underline cursor-pointer"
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
                  <div className="text-[0.74rem] text-secondary truncate">{st.message}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {worktreeCount > 0 && (
          <div>
            <SectionHeader
              title="Worktrees"
              count={worktreeCount}
              open={openSections.worktrees}
              onToggle={() => toggleSection('worktrees')}
              icon={<FolderTree className="w-3.5 h-3.5 text-cyan-300" />}
            />
            {openSections.worktrees && (
              <div className="mt-0.5 space-y-1 pl-2">
                {refs!.worktrees.map((wt) => (
                  <div key={wt.path} className="px-2 py-1 rounded-md hover:bg-hover text-[0.74rem]">
                    <div className="font-medium text-primary truncate">{wt.branch || 'detached'}</div>
                    <div className="text-[0.7rem] text-muted truncate font-mono">{wt.path}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {submoduleCount > 0 && (
          <div>
            <SectionHeader
              title="Submodules"
              count={submoduleCount}
              open={openSections.submodules}
              onToggle={() => toggleSection('submodules')}
              icon={<Box className="w-3.5 h-3.5 text-violet-300" />}
            />
            {openSections.submodules && (
              <div className="mt-0.5 space-y-1 pl-2">
                {refs!.submodules.map((sm) => (
                  <div key={sm.path} className="px-2 py-1 rounded-md hover:bg-hover text-[0.74rem]">
                    <div className="font-medium text-primary truncate">{sm.name}</div>
                    <div className="text-[0.7rem] text-muted font-mono truncate">{sm.sha.slice(0, 7)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Quiet Integrations Footer Link */}
      <button
        type="button"
        onClick={onOpenIntegrations}
        className="h-9 px-3 border-t border-subtle hover:bg-hover flex items-center justify-between gap-2 text-xs text-secondary hover:text-primary transition shrink-0 cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Plug className="w-3.5 h-3.5 text-muted shrink-0" />
          <span className="truncate font-medium">Integrations</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {accounts.slice(0, 3).map((acc) => (
            <ProviderGlyph key={acc.id} kind={acc.kind} className="w-3.5 h-3.5" />
          ))}
        </div>
      </button>
    </aside>
  );
});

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
      className="flex items-center justify-between px-2 py-1 rounded-md cursor-pointer hover:bg-hover transition"
    >
      <div className="flex items-center gap-1.5 min-w-0">
        {open ? (
          <ChevronDown className="w-3 h-3 text-muted shrink-0" />
        ) : (
          <ChevronRight className="w-3 h-3 text-muted shrink-0" />
        )}
        {icon}
        <span className="text-[0.74rem] font-medium text-secondary truncate">{title}</span>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {action}
        <span className="text-[0.7rem] font-mono text-muted">{count}</span>
      </div>
    </div>
  );
}

function BranchTreeRow({
  node,
  depth,
  headBranch,
  branchFilter,
  pinnedSet,
  expandedFolders,
  onToggleFolder,
  onSelectFilter,
  onCheckout,
  onDelete,
  onMerge,
  onTogglePin,
}: {
  node: BranchTreeNode;
  depth: number;
  headBranch: string | null;
  branchFilter: string | null;
  pinnedSet: Set<string>;
  expandedFolders: Record<string, boolean>;
  onToggleFolder: (path: string) => void;
  onSelectFilter: (branch: string | null) => void;
  onCheckout: (name: string) => void;
  onDelete: (name: string) => void;
  onMerge: (name: string) => void;
  onTogglePin: (name: string) => void;
}) {
  const isFolder = node.children.length > 0 && !node.branch;
  const isExpanded = expandedFolders[node.fullPath] ?? true;

  if (isFolder) {
    return (
      <div>
        <div
          onClick={() => onToggleFolder(node.fullPath)}
          style={{ paddingLeft: `${depth * 12 + 10}px` }}
          className="flex items-center gap-1.5 py-1 pr-2 rounded-md text-xs text-secondary hover:bg-hover cursor-pointer"
        >
          {isExpanded ? (
            <FolderOpen className="w-3.5 h-3.5 text-muted shrink-0" />
          ) : (
            <Folder className="w-3.5 h-3.5 text-muted shrink-0" />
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
              pinnedSet={pinnedSet}
              expandedFolders={expandedFolders}
              onToggleFolder={onToggleFolder}
              onSelectFilter={onSelectFilter}
              onCheckout={onCheckout}
              onDelete={onDelete}
              onMerge={onMerge}
              onTogglePin={onTogglePin}
            />
          ))}
      </div>
    );
  }

  const branch = node.branch!;
  const isHead = branch.name === headBranch || branch.is_head;
  const isFiltered = branchFilter === branch.name;
  const isPinned = pinnedSet.has(branch.name);

  return (
    <div
      style={{ paddingLeft: `${depth * 12 + 10}px` }}
      onClick={() => onSelectFilter(isFiltered ? null : branch.name)}
      onDoubleClick={() => onCheckout(branch.name)}
      title="Click to filter • Double-click to checkout"
      className={`group flex items-center justify-between py-1 pr-2 rounded-md text-xs cursor-pointer transition ${
        isHead
          ? 'bg-selected text-primary font-medium'
          : isFiltered
            ? 'bg-hover text-cyan-300'
            : 'text-secondary hover:bg-hover hover:text-primary'
      }`}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        {isHead && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />}
        <span className="truncate font-mono text-[0.76rem]">{node.name}</span>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {(branch.ahead ?? 0) > 0 && (
          <span className="text-[0.7rem] font-mono text-emerald-400">↑{branch.ahead}</span>
        )}
        {(branch.behind ?? 0) > 0 && (
          <span className="text-[0.7rem] font-mono text-cyan-400">↓{branch.behind}</span>
        )}
        <div
          className="hidden group-hover:flex items-center gap-1 ml-1"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => onSelectFilter(isFiltered ? null : branch.name)}
            title="Solo / filter branch"
            className="p-0.5 text-muted hover:text-cyan-300 cursor-pointer"
          >
            <Crosshair className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onTogglePin(branch.name)}
            title={isPinned ? 'Unpin branch' : 'Pin branch'}
            className={`p-0.5 cursor-pointer ${
              isPinned ? 'text-amber-300' : 'text-muted hover:text-amber-300'
            }`}
          >
            <Pin className="w-3 h-3" />
          </button>
          {!isHead && (
            <>
              <button
                type="button"
                onClick={() => onMerge(branch.name)}
                title={`Merge ${branch.name}`}
                className="text-[0.7rem] text-violet-300 hover:underline cursor-pointer"
              >
                Merge
              </button>
              <button
                type="button"
                onClick={() => onDelete(branch.name)}
                title={`Delete ${branch.name}`}
                className="p-0.5 text-muted hover:text-rose-400 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function CiDot({ status }: { status?: 'success' | 'pending' | 'failure' | null }) {
  if (!status) return null;
  const color =
    status === 'success'
      ? 'bg-emerald-400'
      : status === 'failure'
        ? 'bg-rose-400'
        : 'bg-amber-400 animate-pulse';
  return <span className={`w-1.5 h-1.5 rounded-full ${color}`} title={`CI: ${status}`} />;
}
