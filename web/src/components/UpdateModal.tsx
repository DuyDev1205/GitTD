import { useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { UpdateApplyResponse, UpdateCheckResponse } from '../types/api';

interface UpdateModalProps {
  info: UpdateCheckResponse | null;
  checking: boolean;
  onCheckNow: () => Promise<void>;
  onClose: () => void;
}

export function UpdateModal({ info, checking, onCheckNow, onClose }: UpdateModalProps) {
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<UpdateApplyResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleInstall = async () => {
    if (!info?.asset_url || !info.asset_name) return;
    setApplying(true);
    setError(null);
    try {
      const res = await api.applyUpdate({
        asset_url: info.asset_url,
        asset_name: info.asset_name,
        sha256_url: info.sha256_url,
      });
      setApplyResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Update failed');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-xl rounded-xl bg-panel border border-strong shadow-elevated overflow-hidden">
        <div className="h-11 px-4 bg-card border-b border-subtle flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-emerald-400" />
            <span className="font-bold text-sm text-primary">Git TD Software Updates</span>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-hover text-secondary cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 bg-canvas">
          {/* Version Summary Cards */}
          <div className="grid grid-cols-2 gap-3">
            <div className="p-3 rounded-lg bg-panel border border-subtle">
              <div className="text-[10px] font-bold uppercase tracking-wider text-muted">
                Installed Version
              </div>
              <div className="text-base font-mono font-bold text-primary mt-0.5">
                v{info?.current_version ?? (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.2.0')}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-panel border border-subtle">
              <div className="text-[10px] font-bold uppercase tracking-wider text-muted">
                Latest GitHub Release
              </div>
              <div className="flex items-center gap-2 mt-0.5">
                <span className="text-base font-mono font-bold text-cyan-300">
                  {info ? `v${info.latest_version}` : '—'}
                </span>
                {info?.update_available ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-bold">
                    UPDATE READY
                  </span>
                ) : info ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-panel border border-subtle text-secondary font-semibold">
                    UP TO DATE
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          {/* SHA-256 Verification Guarantee */}
          <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/35 flex items-center gap-2 text-xs text-emerald-300">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>
              {info?.sha256_url
                ? 'SHA-256 checksum verification enabled against release SHA256SUMS.txt.'
                : 'Downloads are strictly pinned to https://github.com/DuyDev1205/GitTD/releases/.'}
            </span>
          </div>

          {/* Release Notes */}
          {info?.release_notes && (
            <div className="space-y-1">
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
                Release Notes — {info.release_name}
              </div>
              <pre className="max-h-44 overflow-y-auto p-3 rounded-lg bg-input border border-subtle text-xs text-secondary whitespace-pre-wrap font-sans leading-relaxed">
                {info.release_notes}
              </pre>
            </div>
          )}

          {applyResult && (
            <div className="p-3 rounded-lg bg-emerald-500/15 border border-emerald-500/45 text-xs text-emerald-200 space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                {applyResult.message}
              </div>
              {applyResult.verified_sha256 && (
                <div className="font-mono text-[11px] text-emerald-300 truncate">
                  SHA-256 verified: {applyResult.verified_sha256}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded bg-rose-500/15 border border-rose-500/40 text-xs text-rose-300">
              {error}
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-subtle flex-wrap">
            <button
              type="button"
              disabled={checking || applying}
              onClick={onCheckNow}
              className="px-3 py-1.5 rounded-md bg-card border border-subtle hover:border-strong text-xs text-primary font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin text-cyan-400' : ''}`} />
              {checking ? 'Checking...' : 'Check Now'}
            </button>

            <div className="flex items-center gap-2">
              {info?.release_url && (
                <a
                  href={info.release_url}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3 py-1.5 rounded-md bg-card border border-subtle hover:border-cyan-500/50 text-xs text-cyan-300 font-medium flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Desktop Releases
                </a>
              )}

              {info?.can_self_update && info.update_available && info.asset_url ? (
                <button
                  type="button"
                  disabled={applying}
                  onClick={handleInstall}
                  className="px-4 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  {applying ? 'Verifying & Installing...' : 'Install Update & Restart'}
                </button>
              ) : (
                !info?.can_self_update && (
                  <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="px-3.5 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Reload Web App
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
