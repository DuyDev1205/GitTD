import type { FileStatusCode } from '../types/api';

export const RAIL_COLORS = [
  '#10b981', // emerald
  '#06b6d4', // cyan
  '#8b5cf6', // violet
  '#f59e0b', // amber
  '#f43f5e', // coral
  '#3b82f6', // blue
  '#ec4899', // pink
  '#14b8a6', // teal
];

export function railColor(index: number): string {
  const normalized = Math.abs(index) % RAIL_COLORS.length;
  return RAIL_COLORS[normalized];
}

export function formatRelativeTime(isoDate: string): string {
  if (!isoDate) return '';
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) return isoDate;
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}mo ago`;
  return `${Math.floor(diffMonth / 12)}y ago`;
}

export function formatFullDate(isoDate: string): string {
  if (!isoDate) return '';
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function avatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return RAIL_COLORS[Math.abs(hash) % RAIL_COLORS.length];
}

export function statusBadgeMeta(status: FileStatusCode): {
  label: string;
  colorClass: string;
  title: string;
} {
  switch (status) {
    case 'A':
      return {
        label: 'A',
        colorClass: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/35',
        title: 'Added',
      };
    case 'D':
      return {
        label: 'D',
        colorClass: 'text-rose-400 bg-rose-500/15 border-rose-500/35',
        title: 'Deleted',
      };
    case 'R':
      return {
        label: 'R',
        colorClass: 'text-violet-400 bg-violet-500/15 border-violet-500/35',
        title: 'Renamed',
      };
    case 'U':
      return {
        label: 'U',
        colorClass: 'text-amber-400 bg-amber-500/15 border-amber-500/35',
        title: 'Conflicted',
      };
    case '?':
      return {
        label: '?',
        colorClass: 'text-cyan-400 bg-cyan-500/15 border-cyan-500/35',
        title: 'Untracked',
      };
    case 'M':
    default:
      return {
        label: 'M',
        colorClass: 'text-amber-300 bg-amber-500/15 border-amber-500/35',
        title: 'Modified',
      };
  }
}

export function basename(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function dirname(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx > 0 ? normalized.slice(0, idx) : '';
}

export interface BranchTreeNode {
  name: string;
  fullPath: string;
  branch?: {
    name: string;
    sha: string;
    ahead?: number;
    behind?: number;
    is_head?: boolean;
    upstream?: string | null;
  };
  children: BranchTreeNode[];
}

export function buildBranchTree(
  branches: Array<{
    name: string;
    sha: string;
    ahead?: number;
    behind?: number;
    is_head?: boolean;
    upstream?: string | null;
  }>,
): BranchTreeNode[] {
  const root: BranchTreeNode[] = [];

  for (const br of branches) {
    const parts = br.name.split('/').filter(Boolean);
    let currentLevel = root;
    let accum = '';

    parts.forEach((part, idx) => {
      accum = accum ? `${accum}/${part}` : part;
      const isLeaf = idx === parts.length - 1;
      let node = currentLevel.find((n) => n.name === part && (isLeaf ? !!n.branch : !n.branch));
      if (!node) {
        node = {
          name: part,
          fullPath: accum,
          children: [],
        };
        currentLevel.push(node);
      }
      if (isLeaf) {
        node.branch = br;
      }
      currentLevel = node.children;
    });
  }

  const sortNodes = (nodes: BranchTreeNode[]) => {
    nodes.sort((a, b) => {
      const aFolder = a.children.length > 0 && !a.branch;
      const bFolder = b.children.length > 0 && !b.branch;
      if (aFolder !== bFolder) return aFolder ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    nodes.forEach((n) => sortNodes(n.children));
  };
  sortNodes(root);

  return root;
}
