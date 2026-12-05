import { ArrowDownToLine, ArrowUpFromLine, GitPullRequest, ShieldAlert, X } from 'lucide-react';
import type { PullMode, PushRejectedInfo } from '../types/api';

interface PushBehindBannerProps {
  info: PushRejectedInfo;
  busyAction: string | null;
  onPullAndPush: (mode: PullMode) => void;
  onPullOnly: (mode: PullMode) => void;
  onForcePush: () => void;
  onDismiss: () => void;
}

export function PushBehindBanner({
  info,
  busyAction,
  onPullAndPush,
  onPullOnly,
  onForcePush,
  onDismiss,
}: PushBehindBannerProps) {
  const isBusy = !!busyAction;

  return (
    <div
      role="alert"
      className="bg-amber-500/10 border-b border-amber-500/45 px-4 py-2 flex items-center justify-between gap-3 flex-wrap shrink-0 select-none"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-6 h-6 rounded-md bg-amber-500/20 border border-amber-500/45 flex items-center justify-center shrink-0">
          <GitPullRequest className="w-3.5 h-3.5 text-amber-300" />
        </span>
        <div className="flex items-center gap-2 flex-wrap text-xs">
          <span className="text-primary font-medium">
            <code className="font-mono text-amber-300 font-semibold">'{info.local_ref}'</code> is behind{' '}
            <code className="font-mono text-cyan-300 font-semibold">'{info.remote_ref}'</code>. Update your
            branch by doing a Pull.
          </span>
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-panel border border-subtle font-mono text-[11px] font-semibold">
            <span className="text-cyan-300">↓{info.behind}</span>
            <span className="text-muted">•</span>
            <span className="text-emerald-300">↑{info.ahead}</span>
          </span>
        </div>
      </div>

      <div className="flex items-center gap-1.5 flex-wrap shrink-0">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => onPullAndPush('fast_forward_if_possible')}
          className="px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs flex items-center gap-1.5 transition cursor-pointer"
        >
          <ArrowDownToLine className="w-3.5 h-3.5" />
          Pull (fast-forward if possible) &amp; Push
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={() => onPullOnly('fast_forward_if_possible')}
          className="px-2.5 py-1 rounded-md bg-panel hover:bg-hover disabled:opacity-50 border border-emerald-500/50 text-emerald-300 font-semibold text-xs transition cursor-pointer"
        >
          Pull (fast-forward if possible)
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={() => onPullAndPush('rebase')}
          className="px-2.5 py-1 rounded-md bg-panel hover:bg-hover disabled:opacity-50 border border-cyan-500/50 text-cyan-300 font-semibold text-xs transition cursor-pointer"
        >
          Pull (Rebase) &amp; Push
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={onForcePush}
          title="Push using --force-with-lease"
          className="px-2.5 py-1 rounded-md bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 border border-rose-500/50 text-rose-300 font-semibold text-xs flex items-center gap-1 transition cursor-pointer"
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          <ArrowUpFromLine className="w-3 h-3" />
          Force Push
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={onDismiss}
          className="px-2.5 py-1 rounded-md bg-panel hover:bg-hover border border-subtle text-secondary hover:text-primary text-xs font-medium flex items-center gap-1 transition cursor-pointer"
        >
          <X className="w-3 h-3" />
          Cancel
        </button>
      </div>
    </div>
  );
}
