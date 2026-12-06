import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, KeyRound } from 'lucide-react';
import type { ProviderAccount, ProviderKind } from '../types/api';
import { AuthorAvatar } from './AuthorAvatar';
import { ProviderGlyph } from './Logo';

export interface FormattedAccountDisplay {
  providerName: string;
  host: string;
  isRealUser: boolean;
  primaryName: string;
  pillLabel: string;
  authBadge: 'OAuth' | 'PAT' | 'App';
  providerPillClass: string;
  activePillClass: string;
}

const PLACEHOLDER_USERS = new Set(['oauth2', 'x-token-auth', 'git', '']);

export function normalizeProviderHost(rawHost?: string | null, kind?: ProviderKind): string {
  const cleaned = (rawHost ?? '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();

  if (!cleaned || cleaned === 'api.github.com') {
    if (kind === 'gitlab') return 'gitlab.com';
    if (kind === 'bitbucket') return 'bitbucket.org';
    return 'github.com';
  }
  if (cleaned === 'api.bitbucket.org') return 'bitbucket.org';
  return cleaned;
}

export function getProviderDisplayName(kind: ProviderKind): string {
  switch (kind) {
    case 'github':
      return 'GitHub';
    case 'gitlab':
      return 'GitLab';
    case 'bitbucket':
      return 'Bitbucket';
  }
}

export function formatAccountDisplay(acc: ProviderAccount): FormattedAccountDisplay {
  const providerName = getProviderDisplayName(acc.kind);
  const host = normalizeProviderHost(acc.host, acc.kind);
  const username = (acc.username ?? '').trim();
  const isRealUser = !PLACEHOLDER_USERS.has(username.toLowerCase());

  const method = (acc.auth_method ?? '').toLowerCase();
  const authBadge: 'OAuth' | 'PAT' | 'App' = method.startsWith('oauth')
    ? 'OAuth'
    : method === 'app_password'
      ? 'App'
      : 'PAT';

  const primaryName = isRealUser
    ? `@${username}`
    : authBadge === 'OAuth'
      ? 'Browser OAuth'
      : host;

  const isDefaultHost =
    (acc.kind === 'github' && host === 'github.com') ||
    (acc.kind === 'gitlab' && host === 'gitlab.com') ||
    (acc.kind === 'bitbucket' && host === 'bitbucket.org');

  const pillLabel = isRealUser
    ? isDefaultHost
      ? `${providerName} · @${username}`
      : `${providerName} · @${username} (${host})`
    : `${providerName} · ${host}`;

  const providerPillClass =
    acc.kind === 'github'
      ? 'bg-slate-500/20 text-primary border-strong'
      : acc.kind === 'gitlab'
        ? 'bg-orange-500/15 text-orange-300 border-orange-500/35'
        : 'bg-sky-500/15 text-sky-300 border-sky-500/35';

  const activePillClass =
    acc.kind === 'github'
      ? 'bg-card border-cyan-500/60 text-primary'
      : acc.kind === 'gitlab'
        ? 'bg-orange-500/15 border-orange-500/50 text-orange-200'
        : 'bg-sky-500/15 border-sky-500/50 text-sky-200';

  return {
    providerName,
    host,
    isRealUser,
    primaryName,
    pillLabel,
    authBadge,
    providerPillClass,
    activePillClass,
  };
}

interface AccountSelectProps {
  accounts: ProviderAccount[];
  value: string;
  onChange: (accountId: string) => void;
  allowPublicSsh?: boolean;
  placeholder?: string;
  compact?: boolean;
  testId?: string;
}

interface FloatingMenuStyle {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

export function AccountSelect({
  accounts,
  value,
  onChange,
  allowPublicSsh = false,
  placeholder = 'Select connected account...',
  compact = false,
  testId,
}: AccountSelectProps) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<FloatingMenuStyle | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selectedAccount = useMemo(
    () => accounts.find((acc) => acc.id === value) ?? null,
    [accounts, value],
  );
  const selectedDisplay = useMemo(
    () => (selectedAccount ? formatAccountDisplay(selectedAccount) : null),
    [selectedAccount],
  );

  const updateMenuPosition = useCallback(() => {
    const triggerEl = rootRef.current;
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    const gap = 6;
    const margin = 8;
    const optionCount = accounts.length + (allowPublicSsh ? 1 : 0);
    const estHeight = Math.min(288, Math.max(88, optionCount * 52 + 12));
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUpward = spaceBelow < Math.min(estHeight, 180) && spaceAbove > spaceBelow;

    const width = Math.min(
      window.innerWidth - margin * 2,
      Math.max(rect.width, compact ? 300 : 270),
    );
    const preferredLeft = compact ? rect.right - width : rect.left;
    const left = Math.max(margin, Math.min(preferredLeft, window.innerWidth - width - margin));
    const maxHeight = Math.max(120, Math.min(288, (openUpward ? spaceAbove : spaceBelow) - gap));

    if (openUpward) {
      setMenuStyle({
        left,
        width,
        maxHeight,
        bottom: window.innerHeight - rect.top + gap,
      });
    } else {
      setMenuStyle({
        left,
        width,
        maxHeight,
        top: rect.bottom + gap,
      });
    }
  }, [accounts.length, allowPublicSsh, compact]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuStyle(null);
      return;
    }
    updateMenuPosition();
    const handleReposition = () => updateMenuPosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative ${compact ? 'min-w-[220px]' : 'w-full'}`}>
      <button
        type="button"
        data-testid={testId}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`w-full rounded-md bg-input border transition flex items-center justify-between gap-2 text-left cursor-pointer ${
          open ? 'border-cyan-500/70' : 'border-subtle hover:border-strong'
        } ${compact ? 'px-2.5 py-1 text-xs' : 'px-2.5 py-1.5 text-xs'}`}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {selectedAccount && selectedDisplay ? (
            <>
              <ProviderGlyph kind={selectedAccount.kind} className="w-3.5 h-3.5 shrink-0" />
              <span
                className={`px-1.5 py-0.5 rounded border text-[10px] font-bold leading-none shrink-0 ${selectedDisplay.providerPillClass}`}
              >
                {selectedDisplay.providerName}
              </span>
              {selectedDisplay.isRealUser && (
                <AuthorAvatar
                  name={selectedAccount.username}
                  email={selectedAccount.email}
                  size={15}
                  className="shrink-0"
                />
              )}
              <span className="font-semibold text-primary truncate">
                {selectedDisplay.primaryName}
              </span>
              <span className="text-[11px] font-mono text-muted truncate hidden sm:inline">
                {selectedDisplay.host}
              </span>
            </>
          ) : allowPublicSsh && value === '' ? (
            <>
              <KeyRound className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="px-1.5 py-0.5 rounded border text-[10px] font-bold leading-none shrink-0 bg-emerald-500/15 text-emerald-300 border-emerald-500/35">
                SSH
              </span>
              <span className="font-semibold text-primary truncate">Public / System SSH</span>
            </>
          ) : (
            <span className="text-muted truncate">{placeholder}</span>
          )}
        </div>
        <ChevronDown
          className={`w-3.5 h-3.5 text-muted shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open &&
        menuStyle &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            data-testid={testId ? `${testId}-menu` : undefined}
            style={{
              position: 'fixed',
              left: menuStyle.left,
              width: menuStyle.width,
              maxHeight: menuStyle.maxHeight,
              ...(menuStyle.top !== undefined ? { top: menuStyle.top } : {}),
              ...(menuStyle.bottom !== undefined ? { bottom: menuStyle.bottom } : {}),
            }}
            className="rounded-lg bg-card border border-strong shadow-elevated py-1 z-[70] overflow-y-auto"
          >
          {allowPublicSsh && (
            <button
              type="button"
              role="option"
              aria-selected={value === ''}
              data-testid={testId ? `${testId}-option-public-ssh` : undefined}
              onClick={() => {
                onChange('');
                setOpen(false);
              }}
              className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left transition cursor-pointer ${
                value === '' ? 'bg-emerald-500/10' : 'hover:bg-hover'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <KeyRound className="w-4 h-4 text-emerald-400 shrink-0" />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 rounded border text-[10px] font-bold leading-none bg-emerald-500/15 text-emerald-300 border-emerald-500/35">
                      SSH
                    </span>
                    <span className="text-xs font-semibold text-primary truncate">
                      Public / System SSH
                    </span>
                  </div>
                  <div className="text-[10px] text-muted truncate mt-0.5">
                    Anonymous HTTPS or local ~/.ssh key
                  </div>
                </div>
              </div>
              {value === '' && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
            </button>
          )}

          {accounts.map((acc) => {
            const disp = formatAccountDisplay(acc);
            const active = acc.id === value;
            return (
              <button
                key={acc.id}
                type="button"
                role="option"
                aria-selected={active}
                data-testid={testId ? `${testId}-option-${acc.kind}` : undefined}
                onClick={() => {
                  onChange(acc.id);
                  setOpen(false);
                }}
                className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left transition cursor-pointer ${
                  active ? 'bg-cyan-500/10' : 'hover:bg-hover'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <ProviderGlyph kind={acc.kind} className="w-4 h-4 shrink-0" />
                  {disp.isRealUser && (
                    <AuthorAvatar
                      name={acc.username}
                      email={acc.email}
                      size={18}
                      className="shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-bold leading-none shrink-0 ${disp.providerPillClass}`}
                      >
                        {disp.providerName}
                      </span>
                      <span className="text-xs font-semibold text-primary truncate">
                        {disp.primaryName}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-panel border border-subtle text-[10px] text-secondary font-medium leading-none shrink-0">
                        {disp.authBadge}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-muted truncate mt-0.5">
                      {disp.host}
                    </div>
                  </div>
                </div>
                {active && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
              </button>
            );
          })}

          {!allowPublicSsh && accounts.length === 0 && (
            <div className="px-3 py-3 text-xs text-muted text-center">No connected accounts</div>
          )}
          </div>,
          document.body,
        )}
    </div>
  );
}
