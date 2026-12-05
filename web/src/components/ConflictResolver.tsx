import { useEffect, useState } from 'react';
import { Check, FileWarning, GitMerge, X } from 'lucide-react';
import { api } from '../api/client';
import type { ConflictBlock, ConflictFileResponse } from '../types/api';

interface ConflictResolverProps {
  repo: string;
  path: string;
  onClose: () => void;
  onResolved: () => Promise<void>;
}

export function ConflictResolver({ repo, path, onClose, onResolved }: ConflictResolverProps) {
  const [data, setData] = useState<ConflictFileResponse | null>(null);
  const [choices, setChoices] = useState<Record<string, 'ours' | 'theirs' | 'both' | 'custom'>>({});
  const [customBlocks, setCustomBlocks] = useState<Record<string, string>>({});
  const [resolvedText, setResolvedText] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getConflicts(repo, path).then((res) => {
      setData(res);
      const initChoices: Record<string, 'ours' | 'theirs' | 'both' | 'custom'> = {};
      const initCustom: Record<string, string> = {};
      res.blocks.forEach((b) => {
        initChoices[b.id] = 'ours';
        initCustom[b.id] = b.ours;
      });
      setChoices(initChoices);
      setCustomBlocks(initCustom);
      setResolvedText(rebuildContent(res.full_content, res.blocks, initChoices, initCustom));
    });
  }, [repo, path]);

  const applyChoice = (block: ConflictBlock, mode: 'ours' | 'theirs' | 'both' | 'custom', customVal?: string) => {
    const nextChoices = { ...choices, [block.id]: mode };
    const nextCustom = {
      ...customBlocks,
      [block.id]:
        customVal ??
        (mode === 'ours'
          ? block.ours
          : mode === 'theirs'
            ? block.theirs
            : mode === 'both'
              ? `${block.ours}\n${block.theirs}`
              : customBlocks[block.id] ?? block.ours),
    };
    setChoices(nextChoices);
    setCustomBlocks(nextCustom);
    if (data) {
      setResolvedText(rebuildContent(data.full_content, data.blocks, nextChoices, nextCustom));
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.resolveConflict(repo, path, resolvedText, true);
      await onResolved();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-6xl h-[88vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden">
        <div className="h-11 px-4 bg-card border-b border-subtle flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <FileWarning className="w-4 h-4 text-rose-400" />
            <span className="font-semibold text-sm text-primary">3-Way Merge Conflict Resolver</span>
            <span className="font-mono text-xs text-cyan-300 bg-panel px-2 py-0.5 rounded border border-subtle">
              {path}
            </span>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded hover:bg-hover text-secondary cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-canvas">
          {(data?.blocks ?? []).map((block, idx) => {
            const active = choices[block.id] ?? 'ours';
            return (
              <div key={block.id} className="rounded-lg bg-panel border border-strong overflow-hidden">
                <div className="px-3 py-2 bg-card border-b border-subtle flex items-center justify-between flex-wrap gap-2">
                  <span className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                    <GitMerge className="w-3.5 h-3.5" />
                    Conflict #{idx + 1} (Lines {block.start_line}–{block.end_line})
                  </span>
                  <div className="flex items-center gap-1.5 text-xs">
                    <ChoiceBtn
                      label={`Accept Ours (${block.ours_label})`}
                      active={active === 'ours'}
                      tone="emerald"
                      onClick={() => applyChoice(block, 'ours')}
                    />
                    <ChoiceBtn
                      label={`Accept Theirs (${block.theirs_label})`}
                      active={active === 'theirs'}
                      tone="cyan"
                      onClick={() => applyChoice(block, 'theirs')}
                    />
                    <ChoiceBtn
                      label="Accept Both"
                      active={active === 'both'}
                      tone="violet"
                      onClick={() => applyChoice(block, 'both')}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-subtle font-mono text-xs">
                  <div className="p-3 bg-emerald-500/5">
                    <div className="text-[10px] font-sans font-bold uppercase text-emerald-400 mb-1.5">
                      Ours ({block.ours_label})
                    </div>
                    <pre className="whitespace-pre-wrap text-primary">{block.ours}</pre>
                  </div>
                  <div className="p-3 bg-panel">
                    <div className="text-[10px] font-sans font-bold uppercase text-muted mb-1.5">
                      Common Base
                    </div>
                    <pre className="whitespace-pre-wrap text-secondary">
                      {block.base || '// No common base recorded'}
                    </pre>
                  </div>
                  <div className="p-3 bg-cyan-500/5">
                    <div className="text-[10px] font-sans font-bold uppercase text-cyan-400 mb-1.5">
                      Theirs ({block.theirs_label})
                    </div>
                    <pre className="whitespace-pre-wrap text-primary">{block.theirs}</pre>
                  </div>
                </div>
              </div>
            );
          })}

          <div className="rounded-lg bg-panel border border-subtle p-3 space-y-2">
            <div className="text-xs font-bold uppercase tracking-wider text-secondary">
              Resolved Output Editor (Editable)
            </div>
            <textarea
              value={resolvedText}
              onChange={(e) => setResolvedText(e.target.value)}
              rows={12}
              className="w-full p-3 rounded-md bg-input border border-subtle focus:border-emerald-500/60 focus:outline-none font-mono text-xs text-primary"
            />
          </div>
        </div>

        <div className="h-13 px-4 bg-card border-t border-subtle flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md bg-panel border border-subtle text-xs text-secondary hover:text-primary cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="px-4 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Mark Resolved & Stage'}
          </button>
        </div>
      </div>
    </div>
  );
}

function ChoiceBtn({
  label,
  active,
  tone,
  onClick,
}: {
  label: string;
  active: boolean;
  tone: 'emerald' | 'cyan' | 'violet';
  onClick: () => void;
}) {
  const activeStyle =
    tone === 'emerald'
      ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
      : tone === 'cyan'
        ? 'bg-cyan-500/20 border-cyan-500 text-cyan-300'
        : 'bg-violet-500/20 border-violet-500 text-violet-300';

  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-2.5 py-1 rounded border font-medium transition cursor-pointer ${
        active ? activeStyle : 'bg-panel border-subtle text-secondary hover:text-primary'
      }`}
    >
      {label}
    </button>
  );
}

function rebuildContent(
  fullContent: string,
  blocks: ConflictBlock[],
  choices: Record<string, 'ours' | 'theirs' | 'both' | 'custom'>,
  customBlocks: Record<string, string>,
): string {
  const lines = fullContent.split('\n');
  const sorted = [...blocks].sort((a, b) => b.start_line - a.start_line);
  for (const b of sorted) {
    const mode = choices[b.id] ?? 'ours';
    const replacement =
      mode === 'ours'
        ? b.ours
        : mode === 'theirs'
          ? b.theirs
          : mode === 'both'
            ? `${b.ours}\n${b.theirs}`
            : customBlocks[b.id] ?? b.ours;
    lines.splice(b.start_line - 1, b.end_line - b.start_line + 1, ...replacement.split('\n'));
  }
  return lines.join('\n');
}
