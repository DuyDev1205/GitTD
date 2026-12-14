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
      className="min-h-[48px] px-4 py-2 flex items-center justify-between gap-3 flex-nowrap bg-gradient-to-r from-amber-500/14 via-panel to-panel border-b border-amber-500/35 border-l-[3px] border-l-amber-400 shadow-[0_8px_24px_-8px_rgba(251,191,36,0.22)] animate-banner-slide-down shrink-0 select-none overflow-hidden"
    >
      <div className="flex items-center gap-2.5 min-w-0" title={fullMessage}>
        <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-300 flex items-center justify-center shrink-0">
          <GitPullRequest className="w-4 h-4" />
        </div>
        <div className="flex items-center gap-1.5 min-w-0 text-[13px] text-primary">
          <code className="bg-amber-500/15 border border-amber-400/35 text-amber-200 font-mono font-semibold px-1.5 py-0.5 rounded-md truncate">
            {info.branch}
          </code>
          <span className="text-secondary shrink-0">is behind</span>
          <code className="bg-cyan-500/12 border border-cyan-400/35 text-cyan-200 font-mono font-semibold px-1.5 py-0.5 rounded-md truncate">
            {info.remote}/{info.branch}
          </code>
        </div>
        <div className="flex items-center gap-1.5 shrink-0 text-xs font-mono font-semibold">
          <span className="px-2 py-0.5 rounded-full bg-cyan-500/12 border border-cyan-400/35 text-cyan-300">
            ↓ {info.behind} behind
          </span>
          <span className="px-2 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-400/35 text-emerald-300">
            ↑ {info.ahead} ahead
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
        <button
          type="button"
          disabled={isBusy}
          title="Pull (fast-forward if possible) & Push"
          onClick={() => onPullAndPush('fast_forward_if_possible')}
          className="h-8 px-3.5 rounded-lg bg-gradient-to-b from-emerald-400 to-emerald-500 hover:from-emerald-300 hover:to-emerald-400 disabled:opacity-45 text-slate-950 font-bold text-xs shadow-[0_2px_12px_rgba(16,185,129,0.35)] active:scale-[0.98] flex items-center gap-1.5 transition cursor-pointer"
        >
          <ArrowDownToLine className="w-3.5 h-3.5 shrink-0" />
          <span>Pull &amp; Push</span>
        </button>

        <button
          type="button"
          disabled={isBusy}
          title="Pull (fast-forward if possible)"
          onClick={() => onPullOnly('fast_forward_if_possible')}
          className="h-8 px-3 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-45 border border-emerald-400/35 text-emerald-300 font-semibold text-xs transition cursor-pointer"
        >
          Pull
        </button>

        <button
          type="button"
          disabled={isBusy}
          title="Pull (Rebase) & Push"
          onClick={() => onPullAndPush('rebase')}
          className="h-8 px-3 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 disabled:opacity-45 border border-cyan-400/35 text-cyan-300 font-semibold text-xs transition cursor-pointer"
        >
          Rebase &amp; Push
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={onForcePush}
          title="Push using --force-with-lease"
          className="h-8 px-3 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-45 border border-rose-400/45 text-rose-300 font-semibold text-xs shadow-[0_0_12px_rgba(244,63,94,0.16)] flex items-center gap-1.5 transition cursor-pointer"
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
          className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-hover disabled:opacity-45 text-secondary hover:text-primary transition cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
