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
  const fullMessage = `'${info.local_ref}' is behind '${info.remote_ref}'. Update your branch by doing a Pull.`;

  return (
    <div
      data-testid="push-behind-banner"
      role="alert"
      className="h-10 px-3.5 flex items-center justify-between gap-3 flex-nowrap bg-panel border-b border-subtle border-l-2 border-l-amber-400 shrink-0 select-none overflow-hidden"
    >
      <div className="flex items-center gap-2 min-w-0" title={fullMessage}>
        <GitPullRequest className="w-4 h-4 text-amber-300 shrink-0" />
        <span className="truncate text-xs text-primary">
          <code className="font-mono text-amber-300">{info.branch}</code> behind{' '}
          <code className="font-mono text-cyan-300">
            {info.remote}/{info.branch}
          </code>
        </span>
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-card font-mono text-[0.72rem] shrink-0">
          <span className="text-cyan-300">↓{info.behind}</span>
          <span className="text-muted">·</span>
          <span className="text-emerald-300">↑{info.ahead}</span>
        </span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
        <button
          type="button"
          disabled={isBusy}
          title="Pull (fast-forward if possible) & Push"
          onClick={() => onPullAndPush('fast_forward_if_possible')}
          className="px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-semibold text-xs flex items-center gap-1 transition cursor-pointer"
        >
          <ArrowDownToLine className="w-3.5 h-3.5 shrink-0" />
          <span>Pull &amp; Push</span>
        </button>

        <button
          type="button"
          disabled={isBusy}
          title="Pull (fast-forward if possible)"
          onClick={() => onPullOnly('fast_forward_if_possible')}
          className="px-2 py-1 rounded-md bg-card hover:bg-hover disabled:opacity-45 border border-subtle text-emerald-300 font-medium text-xs transition cursor-pointer"
        >
          Pull
        </button>

        <button
          type="button"
          disabled={isBusy}
          title="Pull (Rebase) & Push"
          onClick={() => onPullAndPush('rebase')}
          className="px-2 py-1 rounded-md bg-card hover:bg-hover disabled:opacity-45 border border-subtle text-cyan-300 font-medium text-xs transition cursor-pointer"
        >
          Rebase &amp; Push
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={onForcePush}
          title="Push using --force-with-lease"
          className="px-2 py-1 rounded-md bg-rose-500/12 hover:bg-rose-500/20 disabled:opacity-45 text-rose-300 font-medium text-xs flex items-center gap-1 transition cursor-pointer"
        >
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
          <ArrowUpFromLine className="w-3 h-3 shrink-0" />
          <span>Force Push</span>
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={onDismiss}
          title="Dismiss"
          aria-label="Dismiss"
          className="p-1 rounded-md hover:bg-hover text-muted hover:text-primary transition cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
