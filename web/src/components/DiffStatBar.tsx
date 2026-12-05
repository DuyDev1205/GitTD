import {
  FileMinus2,
  FilePenLine,
  FilePlus2,
  FileQuestion,
  FileSymlink,
  FileWarning,
} from 'lucide-react';
import type { FileStatusCode } from '../types/api';

export function FileStatusIcon({ status }: { status: FileStatusCode }) {
  switch (status) {
    case 'A':
      return (
        <span
          title="Added"
          className="w-5 h-5 rounded-md bg-emerald-500/12 text-emerald-400 inline-flex items-center justify-center shrink-0"
        >
          <FilePlus2 className="w-3.5 h-3.5" />
        </span>
      );
    case 'D':
      return (
        <span
          title="Deleted"
          className="w-5 h-5 rounded-md bg-rose-500/12 text-rose-400 inline-flex items-center justify-center shrink-0"
        >
          <FileMinus2 className="w-3.5 h-3.5" />
        </span>
      );
    case 'R':
    case 'C':
      return (
        <span
          title="Renamed"
          className="w-5 h-5 rounded-md bg-sky-500/12 text-cyan-400 inline-flex items-center justify-center shrink-0"
        >
          <FileSymlink className="w-3.5 h-3.5" />
        </span>
      );
    case 'U':
      return (
        <span
          title="Conflicted"
          className="w-5 h-5 rounded-md bg-rose-500/15 text-rose-400 inline-flex items-center justify-center shrink-0"
        >
          <FileWarning className="w-3.5 h-3.5" />
        </span>
      );
    case '?':
      return (
        <span
          title="Untracked"
          className="w-5 h-5 rounded-md bg-card text-muted inline-flex items-center justify-center shrink-0"
        >
          <FileQuestion className="w-3.5 h-3.5" />
        </span>
      );
    case 'M':
    default:
      return (
        <span
          title="Modified"
          className="w-5 h-5 rounded-md bg-amber-500/12 text-amber-400 inline-flex items-center justify-center shrink-0"
        >
          <FilePenLine className="w-3.5 h-3.5" />
        </span>
      );
  }
}

export function DiffStatBar({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  const total = additions + deletions;
  let addPips = 0;
  let delPips = 0;

  if (total > 0) {
    const filled = Math.min(5, Math.max(1, Math.round(Math.log2(total + 1))));
    addPips = Math.round((additions / total) * filled);
    delPips = filled - addPips;
    if (additions > 0 && addPips === 0 && filled > 1) {
      addPips = 1;
      delPips = filled - 1;
    }
    if (deletions > 0 && delPips === 0 && filled > 1) {
      delPips = 1;
      addPips = filled - 1;
    }
  }

  return (
    <div
      title={`+${additions} additions, -${deletions} deletions`}
      className="inline-flex items-center gap-1.5 shrink-0"
    >
      <span className="font-mono text-[10.5px] tabular-nums text-muted">
        {total > 0 ? total : '0'}
      </span>
      <div className="flex items-center gap-[2px]">
        {Array.from({ length: 5 }).map((_, idx) => {
          let cls = 'bg-slate-500/20';
          if (idx < addPips) cls = 'bg-emerald-400';
          else if (idx < addPips + delPips) cls = 'bg-rose-400';
          return <span key={idx} className={`w-1 h-2 rounded-[1.5px] ${cls}`} />;
        })}
      </div>
    </div>
  );
}
