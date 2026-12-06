import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  ExternalLink,
  Globe,
  Key,
  KeyRound,
  RefreshCw,
  Server,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  DeviceCodeStart,
  PkceStart,
  ProviderAccount,
  ProviderHostStatusResponse,
  ProviderKind,
  SshKeyItem,
} from '../types/api';
import { AuthorAvatar } from './AuthorAvatar';
import { ProviderGlyph } from './Logo';

export interface ProviderCardSpec {
  kind: ProviderKind;
  title: string;
  host: string;
  tokenUrl: string;
  tokenHint: string;
  scopesLabel: string;
  supportsSshTest: boolean;
}

export const PROVIDER_CARDS: ProviderCardSpec[] = [
  {
    kind: 'github',
    title: 'GitHub',
    host: 'github.com',
    tokenUrl:
      'https://github.com/settings/tokens/new?description=Git%20TD&scopes=repo,read:user,user:email',
    tokenHint: 'Generate classic token with repo, read:user, user:email',
    scopesLabel: 'repo · read:user · user:email',
    supportsSshTest: true,
  },
  {
    kind: 'gitlab',
    title: 'GitLab',
    host: 'gitlab.com',
    tokenUrl:
      'https://gitlab.com/-/user_settings/personal_access_tokens?name=Git%20TD&scopes=api,read_user,read_repository,write_repository',
    tokenHint: 'Pre-filled name "Git TD" & api/read_user/repository scopes',
    scopesLabel: 'api · read_user · read/write_repository',
    supportsSshTest: true,
  },
  {
    kind: 'bitbucket',
    title: 'Bitbucket',
    host: 'bitbucket.org',
    tokenUrl: 'https://bitbucket.org/account/settings/app-passwords/new',
    tokenHint: 'Create an App Password with Repositories Read/Write & Account Read',
    scopesLabel: 'repository:write · account:read',
    supportsSshTest: false,
  },
];

interface ActiveOAuthSession {
  sessionId: string;
  kind: ProviderKind;
  title: string;
  mode: string;
  message: string;
  authorizeUrl?: string | null;
}

interface ProviderConnectCardsProps {
  accounts: ProviderAccount[];
  activeRepo?: string | null;
  sshKeys?: SshKeyItem[];
  showSshKeysCard?: boolean;
  onAccountsChanged: () => Promise<void>;
  onSecurityChanged?: () => Promise<void>;
  onOpenSecurityCenter?: () => void;
  onBrowseRepos?: (accountId: string) => void;
  onNotify?: (kind: 'success' | 'error' | 'info', message: string) => void;
}

export function ProviderConnectCards({
  accounts,
  activeRepo,
  sshKeys = [],
  showSshKeysCard = false,
  onAccountsChanged,
  onSecurityChanged,
  onOpenSecurityCenter,
  onBrowseRepos,
  onNotify,
}: ProviderConnectCardsProps) {
  const [hostStatus, setHostStatus] = useState<ProviderHostStatusResponse | null>(null);
  const [oauthSession, setOauthSession] = useState<ActiveOAuthSession | null>(null);
  const [copiedOAuthUrl, setCopiedOAuthUrl] = useState(false);
  const [manualDrawer, setManualDrawer] = useState<ProviderKind | null>(null);
  const [showOAuthOnCard, setShowOAuthOnCard] = useState<ProviderKind | null>(null);

  const [cardTokens, setCardTokens] = useState<Record<ProviderKind, string>>({
    github: '',
    gitlab: '',
    bitbucket: '',
  });
  const [cardLabels, setCardLabels] = useState<Record<ProviderKind, string>>({
    github: '',
    gitlab: '',
    bitbucket: '',
  });
  const [bitbucketUser, setBitbucketUser] = useState('');
  const [cardBusy, setCardBusy] = useState<string | null>(null);
  const [cardErrors, setCardErrors] = useState<Partial<Record<ProviderKind, string>>>({});
  const [sshBadges, setSshBadges] = useState<Record<string, { success: boolean; output: string }>>({});
  const [sshTestingHost, setSshTestingHost] = useState<string | null>(null);

  // Custom OAuth Client ID fallback
  const [oauthClientId, setOauthClientId] = useState('');
  const [deviceStart, setDeviceStart] = useState<DeviceCodeStart | null>(null);
  const [pkceStart, setPkceStart] = useState<PkceStart | null>(null);
  const [pkceCode, setPkceCode] = useState('');

  // Self-Hosted card state
  const [showSelfHosted, setShowSelfHosted] = useState(false);
  const [selfKind, setSelfKind] = useState<'gitlab' | 'github'>('gitlab');
  const [selfBaseUrl, setSelfBaseUrl] = useState('');
  const [selfLabel, setSelfLabel] = useState('');
  const [selfToken, setSelfToken] = useState('');
  const [selfClientId, setSelfClientId] = useState('');
  const [selfError, setSelfError] = useState<string | null>(null);

  // Quick SSH Keys card state
  const [sshName, setSshName] = useState('id_ed25519_gittd');
  const [sshComment, setSshComment] = useState('');
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    api
      .getProviderHostStatus(activeRepo ?? undefined)
      .then((res) => {
        if (mountedRef.current) setHostStatus(res);
      })
      .catch(() => {});
  }, [activeRepo]);

  // Poll pending browser OAuth session every 1000ms
  useEffect(() => {
    if (!oauthSession) return;
    let cancelled = false;
    const { sessionId, kind, title } = oauthSession;

    const timer = window.setInterval(async () => {
      try {
        const res = await api.pollBrowserOAuth(sessionId);
        if (cancelled || !mountedRef.current) return;

        if (res.status === 'authorized') {
          window.clearInterval(timer);
          setOauthSession(null);
          setManualDrawer(null);
          await onAccountsChanged();
          const uname = res.account?.username ? `@${res.account.username}` : 'account';
          onNotify?.('success', `Connected ${title} as ${uname}`);
        } else if (res.status === 'error') {
          window.clearInterval(timer);
          setOauthSession(null);
          const msg = res.error || res.message || `${title} browser sign-in failed.`;
          setCardErrors((prev) => ({ ...prev, [kind]: msg }));
          onNotify?.('error', msg);
        } else if (res.status === 'cancelled') {
          window.clearInterval(timer);
          setOauthSession(null);
        } else if (res.status === 'pending' && (res.authorize_url || res.message)) {
          setOauthSession((prev) =>
            prev
              ? {
                  ...prev,
                  authorizeUrl: res.authorize_url ?? prev.authorizeUrl,
                  message: res.message || prev.message,
                }
              : prev,
          );
        }
      } catch (e) {
        if (cancelled || !mountedRef.current) return;
        window.clearInterval(timer);
        setOauthSession(null);
        const msg = e instanceof Error ? e.message : 'OAuth status check failed';
        setCardErrors((prev) => ({ ...prev, [kind]: msg }));
      }
    }, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [oauthSession, onAccountsChanged, onNotify]);

  const handleStartBrowserOAuth = async (
    kind: ProviderKind,
    title: string,
    opts: { force_reauth?: boolean; base_url?: string; label?: string; client_id?: string } = {},
  ) => {
    setCardErrors((prev) => ({ ...prev, [kind]: undefined }));
    setSelfError(null);
    if (oauthSession) {
      await api.cancelBrowserOAuth(oauthSession.sessionId).catch(() => {});
      setOauthSession(null);
    }

    setCardBusy(`oauth-${kind}`);
    try {
      const res = await api.startBrowserOAuth({
        kind,
        base_url: opts.base_url?.trim() || undefined,
        label: opts.label?.trim() || undefined,
        client_id: opts.client_id?.trim() || undefined,
        force_reauth: opts.force_reauth,
      });

      if (res.status === 'authorized') {
        setManualDrawer(null);
        await onAccountsChanged();
        const uname = res.account?.username ? `@${res.account.username}` : 'account';
        onNotify?.('success', `Connected ${title} as ${uname}`);
      } else if (res.status === 'error') {
        const msg = res.error || res.message || `${title} browser sign-in failed`;
        if (opts.base_url) setSelfError(msg);
        else setCardErrors((prev) => ({ ...prev, [kind]: msg }));
      } else {
        setOauthSession({
          sessionId: res.session_id,
          kind,
          title,
          mode: res.mode,
          message:
            res.message ||
            'Waiting for browser sign-in… Approve access in your browser to connect automatically',
          authorizeUrl: res.authorize_url,
        });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : `Failed to start ${title} sign-in`;
      if (opts.base_url) setSelfError(msg);
      else setCardErrors((prev) => ({ ...prev, [kind]: msg }));
    } finally {
      if (mountedRef.current) setCardBusy(null);
    }
  };

  const handleCancelBrowserOAuth = async () => {
    if (!oauthSession) return;
    const id = oauthSession.sessionId;
    setOauthSession(null);
    await api.cancelBrowserOAuth(id).catch(() => {});
    onNotify?.('info', 'Cancelled browser sign-in');
  };

  const handleOpenExternalTokenPage = async (url: string, title: string) => {
    try {
      await api.openExternalUrl(url);
      onNotify?.('info', `Opened ${title} token page in your browser`);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleCardConnectToken = async (kind: ProviderKind, tokenOverride?: string) => {
    const tokenVal = (tokenOverride ?? cardTokens[kind] ?? '').trim();
    if (!tokenVal) {
      setCardErrors((prev) => ({ ...prev, [kind]: 'Please paste a personal access token first.' }));
      return;
    }
    setCardBusy(`pat-${kind}`);
    setCardErrors((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const acc = await api.connectPat({
        kind,
        token: tokenVal,
        username: kind === 'bitbucket' && bitbucketUser.trim() ? bitbucketUser.trim() : undefined,
        label: cardLabels[kind].trim() || undefined,
      });
      setCardTokens((prev) => ({ ...prev, [kind]: '' }));
      setCardLabels((prev) => ({ ...prev, [kind]: '' }));
      setManualDrawer(null);
      await onAccountsChanged();
      onNotify?.('success', `Connected ${acc.label} (@${acc.username})`);
    } catch (e) {
      setCardErrors((prev) => ({
        ...prev,
        [kind]: e instanceof Error ? e.message : 'Connection failed',
      }));
    } finally {
      setCardBusy(null);
    }
  };

  const handlePasteAndConnect = async (kind: ProviderKind) => {
    setCardErrors((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (!clip) {
        setCardErrors((prev) => ({
          ...prev,
          [kind]: 'Clipboard is empty — copy your token from the browser first.',
        }));
        return;
      }
      setCardTokens((prev) => ({ ...prev, [kind]: clip }));
      await handleCardConnectToken(kind, clip);
    } catch {
      setCardErrors((prev) => ({
        ...prev,
        [kind]: 'Clipboard access blocked — paste your token manually into the input below.',
      }));
    }
  };

  const handleImportLocal = async (kind: ProviderKind, baseUrl?: string, customLabel?: string) => {
    setCardBusy(`import-${kind}`);
    setCardErrors((prev) => ({ ...prev, [kind]: undefined }));
    setSelfError(null);
    try {
      const res = await api.importLocalProvider({
        kind,
        base_url: baseUrl?.trim() || undefined,
        label: customLabel?.trim() || undefined,
      });
      setManualDrawer(null);
      await onAccountsChanged();
      onNotify?.('success', `Imported @${res.account.username} from ${res.source}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'No valid local credential found';
      if (baseUrl) setSelfError(msg);
      else setCardErrors((prev) => ({ ...prev, [kind]: msg }));
    } finally {
      setCardBusy(null);
    }
  };

  const handleTestCardSsh = async (host: string) => {
    setSshTestingHost(host);
    try {
      const res = await api.testSshHost(host);
      setSshBadges((prev) => ({ ...prev, [host]: res }));
      if (res.success) onNotify?.('success', `SSH verified for ${host}`);
      else onNotify?.('info', res.output || `SSH test for ${host} returned non-zero`);
    } catch (e) {
      setSshBadges((prev) => ({
        ...prev,
        [host]: { success: false, output: e instanceof Error ? e.message : 'SSH test failed' },
      }));
    } finally {
      setSshTestingHost(null);
    }
  };

  const handleStartDeviceFlow = async (kind: ProviderKind) => {
    setCardBusy(`device-${kind}`);
    setCardErrors((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const res = await api.startGithubDeviceFlow(oauthClientId.trim() || 'Iv1.gittd_oauth');
      setDeviceStart(res);
    } catch (e) {
      setCardErrors((prev) => ({
        ...prev,
        [kind]: e instanceof Error ? e.message : 'Failed to start device flow',
      }));
    } finally {
      setCardBusy(null);
    }
  };

  const handlePollDeviceFlow = async () => {
    if (!deviceStart) return;
    setCardBusy('device-github');
    try {
      const res = await api.pollGithubDeviceFlow(
        oauthClientId.trim() || 'Iv1.gittd_oauth',
        deviceStart.device_code,
        undefined,
        cardLabels.github.trim() || undefined,
      );
      if (res.status === 'authorized') {
        setDeviceStart(null);
        setShowOAuthOnCard(null);
        setManualDrawer(null);
        await onAccountsChanged();
        onNotify?.('success', 'Authorized GitHub via OAuth Device Flow');
      } else {
        setCardErrors((prev) => ({ ...prev, github: `OAuth status: ${res.status}` }));
      }
    } catch (e) {
      setCardErrors((prev) => ({
        ...prev,
        github: e instanceof Error ? e.message : 'Device polling failed',
      }));
    } finally {
      setCardBusy(null);
    }
  };

  const handleStartPkce = async () => {
    setCardErrors((prev) => ({ ...prev, gitlab: undefined }));
    try {
      const redirect = `${window.location.origin}/oauth/callback`;
      const res = await api.startGitlabPkce(
        oauthClientId.trim() || 'gittd-gitlab-client',
        redirect,
      );
      setPkceStart(res);
    } catch (e) {
      setCardErrors((prev) => ({
        ...prev,
        gitlab: e instanceof Error ? e.message : 'Failed to start GitLab PKCE',
      }));
    }
  };

  const handleExchangePkce = async () => {
    if (!pkceStart || !pkceCode.trim()) return;
    setCardBusy('pkce-gitlab');
    try {
      await api.exchangeGitlabPkce({
        client_id: oauthClientId.trim() || 'gittd-gitlab-client',
        code: pkceCode.trim(),
        state: pkceStart.state,
        redirect_uri: pkceStart.redirect_uri || `${window.location.origin}/oauth/callback`,
        label: cardLabels.gitlab.trim() || undefined,
      });
      setPkceStart(null);
      setPkceCode('');
      setShowOAuthOnCard(null);
      setManualDrawer(null);
      await onAccountsChanged();
      onNotify?.('success', 'Connected GitLab via OAuth PKCE');
    } catch (e) {
      setCardErrors((prev) => ({
        ...prev,
        gitlab: e instanceof Error ? e.message : 'PKCE exchange failed',
      }));
    } finally {
      setCardBusy(null);
    }
  };

  const selfHostedTokenUrl = useMemo(() => {
    const clean = selfBaseUrl.trim().replace(/\/+$/, '');
    if (!clean || !clean.startsWith('https://')) return null;
    return selfKind === 'gitlab'
      ? `${clean}/-/user_settings/personal_access_tokens?name=Git%20TD&scopes=api,read_user,read_repository,write_repository`
      : `${clean}/settings/tokens/new?description=Git%20TD&scopes=repo,read:user,user:email`;
  }, [selfBaseUrl, selfKind]);

  return (
    <div data-testid="provider-connect-cards" className="space-y-4">
      {/* Top At-a-Glance Provider Status Bar */}
      <div
        data-testid="provider-status-summary"
        className="p-2.5 rounded-xl bg-panel border border-subtle flex items-center justify-between flex-wrap gap-2"
      >
        <div className="flex items-center gap-2 flex-wrap">
          {PROVIDER_CARDS.map((spec) => {
            const kindAccounts = accounts.filter((a) => a.kind === spec.kind);
            const isConn = kindAccounts.length > 0;
            return (
              <button
                key={spec.kind}
                type="button"
                data-testid={`status-pill-${spec.kind}`}
                onClick={() => {
                  if (!isConn && !oauthSession) {
                    handleStartBrowserOAuth(spec.kind, spec.title);
                  }
                }}
                className={`px-2.5 py-1 rounded-full border text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
                  isConn
                    ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-300'
                    : 'bg-card border-subtle text-muted hover:text-primary hover:border-strong'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    isConn ? 'bg-emerald-400' : 'bg-amber-400/75'
                  }`}
                />
                <ProviderGlyph kind={spec.kind} className="w-3.5 h-3.5" />
                <span>{spec.title}</span>
                <span className="text-[10.5px] opacity-85">
                  {isConn ? `Connected (${kindAccounts.length})` : 'Not connected'}
                </span>
              </button>
            );
          })}
        </div>
        {hostStatus && hostStatus.active_repo_hosts.length > 0 && (
          <span className="text-[11px] font-mono text-cyan-300">
            Active remote: {hostStatus.active_repo_hosts[0].host}
          </span>
        )}
      </div>

      {/* 3 Dedicated First-Class Provider Cards */}
      <div className="space-y-3">
        {PROVIDER_CARDS.map((spec) => {
          const kindAccounts = accounts.filter((a) => a.kind === spec.kind);
          const isConnected = kindAccounts.length > 0;
          const isManualOpen = manualDrawer === spec.kind;
          const isPendingOAuth = oauthSession?.kind === spec.kind;
          const isUsedByActiveRepo = Boolean(
            hostStatus?.active_repo_hosts.some(
              (h) => h.provider === spec.kind || h.host.toLowerCase().includes(spec.host),
            ),
          );
          const sshInfo = sshBadges[spec.host];
          const err = cardErrors[spec.kind];

          return (
            <div
              key={spec.kind}
              data-testid={`provider-card-${spec.kind}`}
              className={`rounded-xl border transition overflow-hidden ${
                isPendingOAuth
                  ? 'bg-panel border-cyan-400/60'
                  : isConnected
                    ? 'bg-panel border-emerald-500/35'
                    : isUsedByActiveRepo
                      ? 'bg-panel border-cyan-500/45'
                      : 'bg-panel border-subtle'
              }`}
            >
              {/* Card Header */}
              <div className="p-4 flex items-center justify-between flex-wrap gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-card border border-subtle flex items-center justify-center shrink-0">
                    <ProviderGlyph kind={spec.kind} className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-primary">{spec.title}</span>
                      <span className="text-[11px] font-mono text-muted">{spec.host}</span>
                      {isUsedByActiveRepo && (
                        <span
                          data-testid={`active-repo-badge-${spec.kind}`}
                          className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-400/40 text-[10.5px] font-medium text-cyan-300"
                        >
                          Used by active repo
                        </span>
                      )}
                      {sshInfo?.success && (
                        <span
                          data-testid={`ssh-ok-${spec.kind}`}
                          title={sshInfo.output}
                          className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-[10.5px] font-mono text-emerald-300"
                        >
                          SSH ✓
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-muted mt-0.5">{spec.scopesLabel}</div>
                  </div>
                </div>

                {/* Status Pill + Test SSH */}
                <div className="flex items-center gap-2 flex-wrap shrink-0">
                  {isConnected ? (
                    <span
                      data-testid={`card-status-${spec.kind}`}
                      className="px-2.5 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-xs font-semibold text-emerald-300 flex items-center gap-1.5"
                    >
                      <span className="w-2 h-2 rounded-full bg-emerald-400" />
                      Connected
                    </span>
                  ) : (
                    <span
                      data-testid={`card-status-${spec.kind}`}
                      className="px-2.5 py-1 rounded-full bg-amber-500/12 border border-amber-400/35 text-xs font-medium text-amber-300 flex items-center gap-1.5"
                    >
                      <span className="w-2 h-2 rounded-full bg-amber-400/80" />
                      Not Connected
                    </span>
                  )}

                  {spec.supportsSshTest && (
                    <button
                      type="button"
                      disabled={sshTestingHost === spec.host}
                      onClick={() => handleTestCardSsh(spec.host)}
                      className="px-2.5 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong text-[11px] font-mono text-secondary hover:text-primary cursor-pointer"
                    >
                      {sshTestingHost === spec.host ? 'Testing...' : 'Test SSH'}
                    </button>
                  )}

                  {isConnected && (
                    <button
                      type="button"
                      onClick={() =>
                        handleStartBrowserOAuth(spec.kind, spec.title, { force_reauth: true })
                      }
                      disabled={Boolean(oauthSession) || cardBusy === `oauth-${spec.kind}`}
                      className="px-2.5 py-1.5 rounded-lg bg-card border border-subtle hover:border-cyan-400/50 text-xs font-medium text-secondary hover:text-primary disabled:opacity-45 cursor-pointer"
                    >
                      Switch Account
                    </button>
                  )}
                </div>
              </div>

              {/* Connected Account Rows */}
              {isConnected && (
                <div className="border-t border-subtle bg-canvas/50 divide-y divide-subtle">
                  {kindAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="px-4 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <AuthorAvatar
                          name={acc.username || acc.label}
                          email={acc.email}
                          size={24}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-primary truncate">
                            {acc.label}
                          </div>
                          <div className="text-[11px] font-mono text-muted truncate">
                            @{acc.username} · {acc.host} · {acc.auth_method.toUpperCase()}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {onBrowseRepos && (
                          <button
                            type="button"
                            onClick={() => onBrowseRepos(acc.id)}
                            className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-[11px] font-medium text-cyan-300 cursor-pointer"
                          >
                            Browse Repos
                          </button>
                        )}
                        {sshKeys[0] && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await api.uploadSshKey(acc.id, sshKeys[0].name, sshKeys[0].public_key);
                                onNotify?.('success', `Uploaded ${sshKeys[0].name} to ${acc.host}`);
                              } catch (e) {
                                onNotify?.(
                                  'error',
                                  e instanceof Error ? e.message : 'Failed to push SSH key',
                                );
                              }
                            }}
                            title="Upload Ed25519 SSH key to provider"
                            className="px-2 py-1 rounded-md bg-card border border-subtle hover:border-cyan-500/40 text-[11px] text-secondary hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
                          >
                            <Key className="w-3 h-3" />
                            Push SSH
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            await api.disconnectAccount(acc.id);
                            await onAccountsChanged();
                            onNotify?.('info', `Disconnected ${acc.label}`);
                          }}
                          title="Disconnect account"
                          className="px-2 py-1 rounded-md bg-card border border-subtle hover:border-rose-500/40 text-[11px] text-muted hover:text-rose-300 flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          Disconnect
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Primary 1-Click Automatic Browser OAuth Action Bar */}
              {!isConnected && !isPendingOAuth && (
                <div className="px-4 pb-3.5 flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      data-testid={`oauth-signin-${spec.kind}`}
                      disabled={cardBusy === `oauth-${spec.kind}` || Boolean(oauthSession)}
                      onClick={() => handleStartBrowserOAuth(spec.kind, spec.title)}
                      className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center gap-2 transition cursor-pointer shadow-xs"
                    >
                      <Globe className="w-3.5 h-3.5" />
                      {cardBusy === `oauth-${spec.kind}`
                        ? 'Opening Browser...'
                        : `Sign in with ${spec.title}`}
                    </button>

                    <button
                      type="button"
                      data-testid={`import-local-${spec.kind}`}
                      disabled={cardBusy === `import-${spec.kind}` || Boolean(oauthSession)}
                      onClick={() => handleImportLocal(spec.kind)}
                      title="Import existing token silently from gh / glab / Git Credential Manager"
                      className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-cyan-400/50 text-xs font-medium text-secondary hover:text-primary flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                    >
                      <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                      {cardBusy === `import-${spec.kind}` ? 'Checking...' : 'Import Local CLI'}
                    </button>
                  </div>

                  <button
                    type="button"
                    data-testid={`toggle-manual-${spec.kind}`}
                    onClick={() =>
                      setManualDrawer((curr) => (curr === spec.kind ? null : spec.kind))
                    }
                    className="text-[11px] text-secondary hover:text-primary flex items-center gap-1 cursor-pointer"
                  >
                    {isManualOpen ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                    Manual Token / Custom OAuth
                  </button>
                </div>
              )}

              {/* Connected card footer toggle for Manual Token / Add Another */}
              {isConnected && !isPendingOAuth && (
                <div className="px-4 py-2 border-t border-subtle flex items-center justify-end">
                  <button
                    type="button"
                    data-testid={`toggle-manual-${spec.kind}`}
                    onClick={() =>
                      setManualDrawer((curr) => (curr === spec.kind ? null : spec.kind))
                    }
                    className="text-[11px] text-muted hover:text-primary flex items-center gap-1 cursor-pointer"
                  >
                    {isManualOpen ? (
                      <ChevronDown className="w-3 h-3" />
                    ) : (
                      <ChevronRight className="w-3 h-3" />
                    )}
                    Manual Token / Custom OAuth
                  </button>
                </div>
              )}

              {/* Live Pending Browser OAuth Banner */}
              {isPendingOAuth && oauthSession && (
                <div
                  data-testid={`oauth-pending-${spec.kind}`}
                  className="mx-4 mb-3.5 p-3 rounded-lg bg-cyan-500/10 border border-cyan-400/45 flex items-center justify-between flex-wrap gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <RefreshCw className="w-4 h-4 text-cyan-300 animate-spin shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-primary">
                        Waiting for browser sign-in…
                      </div>
                      <div className="text-[11px] text-cyan-200/90">
                        Approve access in your browser to connect automatically
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {oauthSession.authorizeUrl && (
                      <>
                        <button
                          type="button"
                          data-testid="oauth-open-link-btn"
                          onClick={() =>
                            handleOpenExternalTokenPage(oauthSession.authorizeUrl!, spec.title)
                          }
                          className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-[11px] text-cyan-300 flex items-center gap-1 cursor-pointer"
                        >
                          <ExternalLink className="w-3 h-3" />
                          Open Link
                        </button>
                        <button
                          type="button"
                          data-testid="oauth-copy-link-btn"
                          onClick={() => {
                            void navigator.clipboard?.writeText(oauthSession.authorizeUrl!);
                            setCopiedOAuthUrl(true);
                            window.setTimeout(() => setCopiedOAuthUrl(false), 1500);
                          }}
                          className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-[11px] text-secondary hover:text-primary flex items-center gap-1 cursor-pointer"
                        >
                          {copiedOAuthUrl ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          {copiedOAuthUrl ? 'Copied' : 'Copy Link'}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      data-testid="oauth-cancel-btn"
                      onClick={handleCancelBrowserOAuth}
                      className="px-2.5 py-1 rounded-md bg-rose-500/15 border border-rose-400/40 hover:bg-rose-500/25 text-[11px] font-semibold text-rose-200 flex items-center gap-1 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* Card Error Banner */}
              {err && (
                <div className="mx-4 mb-3 px-3 py-2 rounded-lg bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200 flex items-center justify-between gap-2">
                  <span>{err}</span>
                  <button
                    type="button"
                    onClick={() => setManualDrawer(spec.kind)}
                    className="text-[11px] text-cyan-300 underline shrink-0 cursor-pointer"
                  >
                    Use Manual Token
                  </button>
                </div>
              )}

              {/* SSH failure info */}
              {sshInfo && !sshInfo.success && (
                <div className="mx-4 mb-3 px-3 py-1.5 rounded-lg bg-amber-950/50 border border-amber-500/35 text-[11px] font-mono text-amber-200">
                  {sshInfo.output}
                </div>
              )}

              {/* Collapsible Manual Token / Custom OAuth Drawer */}
              {isManualOpen && (
                <div
                  data-testid={`quick-finish-${spec.kind}`}
                  className="border-t border-subtle bg-canvas/70 p-4 space-y-3"
                >
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2 flex-wrap text-xs text-secondary">
                      <button
                        type="button"
                        onClick={() => handleOpenExternalTokenPage(spec.tokenUrl, spec.title)}
                        className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-cyan-400/50 text-cyan-300 font-medium flex items-center gap-1 cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3" />
                        Open Pre-filled {spec.title} Token Page
                      </button>
                      <span className="text-[11px] text-muted">{spec.tokenHint}</span>
                    </div>
                    {(spec.kind === 'github' || spec.kind === 'gitlab') && (
                      <button
                        type="button"
                        onClick={() =>
                          setShowOAuthOnCard((curr) => (curr === spec.kind ? null : spec.kind))
                        }
                        className="text-[11px] text-cyan-300 hover:underline cursor-pointer"
                      >
                        {showOAuthOnCard === spec.kind
                          ? 'Use Token Instead'
                          : spec.kind === 'github'
                            ? 'Custom OAuth App / Device Flow'
                            : 'Custom OAuth App / PKCE'}
                      </button>
                    )}
                  </div>

                  {showOAuthOnCard === spec.kind ? (
                    spec.kind === 'github' ? (
                      <div className="space-y-2">
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={oauthClientId}
                            onChange={(e) => setOauthClientId(e.target.value)}
                            placeholder="GitHub OAuth App Client ID"
                            className="flex-1 px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
                          />
                          <button
                            type="button"
                            disabled={cardBusy === 'device-github'}
                            onClick={() => handleStartDeviceFlow('github')}
                            className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs cursor-pointer"
                          >
                            Start Device Flow
                          </button>
                        </div>
                        {deviceStart && (
                          <div className="p-2.5 rounded-lg bg-card border border-subtle flex items-center justify-between gap-3 text-xs">
                            <div>
                              Code:{' '}
                              <span className="font-mono font-bold text-emerald-300">
                                {deviceStart.user_code}
                              </span>{' '}
                              at{' '}
                              <a
                                href={deviceStart.verification_uri}
                                target="_blank"
                                rel="noreferrer"
                                className="text-cyan-300 underline"
                              >
                                {deviceStart.verification_uri}
                              </a>
                            </div>
                            <button
                              type="button"
                              disabled={cardBusy === 'device-github'}
                              onClick={handlePollDeviceFlow}
                              className="px-3 py-1 rounded bg-emerald-500 text-slate-950 font-semibold cursor-pointer"
                            >
                              Verify Authorization
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={oauthClientId}
                            onChange={(e) => setOauthClientId(e.target.value)}
                            placeholder="GitLab OAuth Application Client ID"
                            className="flex-1 px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
                          />
                          <button
                            type="button"
                            disabled={!oauthClientId.trim()}
                            onClick={() =>
                              handleStartBrowserOAuth('gitlab', 'GitLab', {
                                client_id: oauthClientId,
                                label: cardLabels.gitlab,
                              })
                            }
                            className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs cursor-pointer"
                          >
                            1-Click Loopback PKCE
                          </button>
                          <button
                            type="button"
                            onClick={handleStartPkce}
                            className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong text-xs text-secondary hover:text-primary cursor-pointer"
                          >
                            Manual PKCE Link
                          </button>
                        </div>
                        {pkceStart && (
                          <div className="p-2.5 rounded-lg bg-card border border-subtle space-y-2 text-xs">
                            <a
                              href={pkceStart.authorize_url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-cyan-300 underline break-all block"
                            >
                              Open GitLab Authorize URL →
                            </a>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={pkceCode}
                                onChange={(e) => setPkceCode(e.target.value)}
                                placeholder="Paste ?code=... here"
                                className="flex-1 px-2.5 py-1 rounded bg-input border border-subtle font-mono text-primary"
                              />
                              <button
                                type="button"
                                disabled={cardBusy === 'pkce-gitlab' || !pkceCode.trim()}
                                onClick={handleExchangePkce}
                                className="px-3 py-1 rounded bg-emerald-500 text-slate-950 font-semibold cursor-pointer"
                              >
                                Exchange
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  ) : (
                    <div className="space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={cardLabels[spec.kind]}
                          onChange={(e) =>
                            setCardLabels((prev) => ({
                              ...prev,
                              [spec.kind]: e.target.value,
                            }))
                          }
                          placeholder={`Label (e.g. ${spec.title} Work)`}
                          className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
                        />
                        {spec.kind === 'bitbucket' && (
                          <input
                            type="text"
                            value={bitbucketUser}
                            onChange={(e) => setBitbucketUser(e.target.value)}
                            placeholder="Bitbucket username (for App Password)"
                            className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
                          />
                        )}
                      </div>
                      <div className="flex gap-2 flex-wrap sm:flex-nowrap">
                        <input
                          type="password"
                          data-testid={`token-input-${spec.kind}`}
                          value={cardTokens[spec.kind]}
                          onChange={(e) =>
                            setCardTokens((prev) => ({
                              ...prev,
                              [spec.kind]: e.target.value,
                            }))
                          }
                          placeholder={`Paste ${spec.title} token here...`}
                          className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary focus:border-strong focus:outline-none"
                        />
                        <button
                          type="button"
                          data-testid={`paste-connect-${spec.kind}`}
                          disabled={cardBusy === `pat-${spec.kind}`}
                          onClick={() => handlePasteAndConnect(spec.kind)}
                          className="px-3 py-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/45 hover:bg-cyan-500/30 text-cyan-200 font-semibold text-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
                        >
                          <ClipboardPaste className="w-3.5 h-3.5" />
                          Paste &amp; Connect
                        </button>
                        <button
                          type="button"
                          data-testid={`submit-token-${spec.kind}`}
                          disabled={
                            cardBusy === `pat-${spec.kind}` || !cardTokens[spec.kind].trim()
                          }
                          onClick={() => handleCardConnectToken(spec.kind)}
                          className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs shrink-0 cursor-pointer"
                        >
                          {cardBusy === `pat-${spec.kind}` ? 'Connecting...' : 'Connect'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Expandable Self-Hosted Card */}
      <div className="rounded-xl bg-panel border border-subtle overflow-hidden">
        <button
          type="button"
          onClick={() => setShowSelfHosted((v) => !v)}
          className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-hover transition cursor-pointer"
        >
          <div className="flex items-center gap-2.5">
            <Server className="w-4 h-4 text-indigo-400" />
            <div>
              <div className="text-xs font-semibold text-primary">
                Self-Hosted GitLab / GitHub Enterprise
              </div>
              <div className="text-[11px] text-muted">
                1-click browser sign-in or token connect for custom HTTPS instances
              </div>
            </div>
          </div>
          {showSelfHosted ? (
            <ChevronDown className="w-4 h-4 text-muted" />
          ) : (
            <ChevronRight className="w-4 h-4 text-muted" />
          )}
        </button>

        {showSelfHosted && (
          <div className="border-t border-subtle p-4 space-y-3 bg-canvas/50">
            <div className="flex items-center gap-2">
              {(
                [
                  ['gitlab', 'GitLab Self-Hosted'],
                  ['github', 'GitHub Enterprise'],
                ] as const
              ).map(([k, title]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSelfKind(k)}
                  className={`px-3 py-1 rounded-md border text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                    selfKind === k
                      ? 'bg-card border-indigo-400/50 text-primary'
                      : 'bg-panel border-subtle text-secondary'
                  }`}
                >
                  <ProviderGlyph kind={k} className="w-3.5 h-3.5" />
                  {title}
                </button>
              ))}
            </div>

            {selfError && (
              <div className="px-3 py-1.5 rounded bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">
                {selfError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="url"
                value={selfBaseUrl}
                onChange={(e) => setSelfBaseUrl(e.target.value)}
                placeholder="https://git.company.com"
                className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
              />
              <input
                type="text"
                value={selfLabel}
                onChange={(e) => setSelfLabel(e.target.value)}
                placeholder="Label (e.g. Company GitLab)"
                className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
              />
              <input
                type="text"
                value={selfClientId}
                onChange={(e) => setSelfClientId(e.target.value)}
                placeholder="OAuth Client ID (optional)"
                className="px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                disabled={!selfBaseUrl.trim() || Boolean(oauthSession)}
                onClick={() =>
                  handleStartBrowserOAuth(
                    selfKind,
                    selfKind === 'gitlab' ? 'GitLab Self-Hosted' : 'GitHub Enterprise',
                    {
                      base_url: selfBaseUrl,
                      label: selfLabel,
                      client_id: selfClientId,
                    },
                  )
                }
                className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Globe className="w-3.5 h-3.5" />
                Sign in via Browser
              </button>
              <button
                type="button"
                disabled={!selfHostedTokenUrl}
                onClick={() =>
                  selfHostedTokenUrl &&
                  handleOpenExternalTokenPage(selfHostedTokenUrl, 'Self-Hosted')
                }
                className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong disabled:opacity-40 text-xs text-cyan-300 flex items-center gap-1.5 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open Token Page
              </button>
              <button
                type="button"
                disabled={!selfBaseUrl.trim() || cardBusy === `import-${selfKind}`}
                onClick={() => handleImportLocal(selfKind, selfBaseUrl, selfLabel)}
                className="px-3 py-1.5 rounded-lg bg-card border border-subtle hover:border-strong disabled:opacity-40 text-xs text-primary flex items-center gap-1.5 cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                Import Local CLI
              </button>
            </div>

            <div className="flex gap-2">
              <input
                type="password"
                value={selfToken}
                onChange={(e) => setSelfToken(e.target.value)}
                placeholder="Paste instance personal access token..."
                className="flex-1 px-3 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
              />
              <button
                type="button"
                disabled={!selfBaseUrl.trim() || !selfToken.trim() || cardBusy === 'self-pat'}
                onClick={async () => {
                  setCardBusy('self-pat');
                  setSelfError(null);
                  try {
                    const acc = await api.connectPat({
                      kind: selfKind,
                      token: selfToken.trim(),
                      base_url: selfBaseUrl.trim(),
                      label: selfLabel.trim() || undefined,
                    });
                    setSelfToken('');
                    await onAccountsChanged();
                    onNotify?.('success', `Connected ${acc.label} (@${acc.username})`);
                  } catch (e) {
                    setSelfError(e instanceof Error ? e.message : 'Connection failed');
                  } finally {
                    setCardBusy(null);
                  }
                }}
                className="px-3.5 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 text-white font-semibold text-xs cursor-pointer"
              >
                Connect
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Optional SSH Keys Card */}
      {showSshKeysCard && (
        <div className="p-4 rounded-xl bg-panel border border-subtle space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-cyan-400" />
              <span className="text-xs font-semibold text-primary">
                SSH Keys ({sshKeys.length})
              </span>
            </div>
            {onOpenSecurityCenter && (
              <button
                type="button"
                onClick={onOpenSecurityCenter}
                className="px-2.5 py-1 rounded-md bg-card border border-subtle hover:border-strong text-[11px] text-cyan-300 cursor-pointer"
              >
                Open Security Center
              </button>
            )}
          </div>

          {sshKeys.length > 0 && (
            <div className="divide-y divide-subtle border border-subtle rounded-lg overflow-hidden">
              {sshKeys.map((k) => (
                <div
                  key={k.name}
                  className="px-3 py-2 flex items-center justify-between gap-2 bg-canvas text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-primary truncate">{k.name}</div>
                    <div className="text-[10.5px] font-mono text-muted truncate">
                      {k.fingerprint}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(k.public_key);
                      setCopiedKeyId(k.name);
                      setTimeout(() => setCopiedKeyId(null), 1500);
                    }}
                    className="px-2 py-1 rounded bg-card border border-subtle text-[11px] text-secondary hover:text-primary flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    {copiedKeyId === k.name ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    Copy .pub
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex gap-2">
            <input
              type="text"
              value={sshName}
              onChange={(e) => setSshName(e.target.value)}
              placeholder="Key filename (e.g. id_ed25519_work)"
              className="w-48 px-2.5 py-1.5 rounded-lg bg-input border border-subtle text-xs font-mono text-primary"
            />
            <input
              type="text"
              value={sshComment}
              onChange={(e) => setSshComment(e.target.value)}
              placeholder="Comment (e.g. you@company.com)"
              className="flex-1 px-2.5 py-1.5 rounded-lg bg-input border border-subtle text-xs text-primary"
            />
            <button
              type="button"
              disabled={!sshName.trim()}
              onClick={async () => {
                try {
                  await api.generateSshKey(
                    sshName.trim(),
                    sshComment.trim() || 'gittd@desktop',
                  );
                  await onSecurityChanged?.();
                  onNotify?.('success', `Generated Ed25519 key ${sshName.trim()}`);
                } catch (e) {
                  onNotify?.('error', e instanceof Error ? e.message : 'Key generation failed');
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold text-xs shrink-0 cursor-pointer"
            >
              Generate Ed25519
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
