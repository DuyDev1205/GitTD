import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  FileSearch,
  KeyRound,
  Lock,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Unlock,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  AuditLogResponse,
  GpgKeyItem,
  SecretFinding,
  SecurityStatusResponse,
  SshKeyItem,
} from '../types/api';

interface SecurityCenterProps {
  repo: string;
  status: SecurityStatusResponse | null;
  onClose: () => void;
  onStatusRefresh: () => Promise<void>;
}

export function SecurityCenter({ repo, status, onClose, onStatusRefresh }: SecurityCenterProps) {
  const [tab, setTab] = useState<'vault' | 'ssh' | 'gpg' | 'scanner' | 'audit'>('vault');

  // Vault
  const [masterPass, setMasterPass] = useState('');
  const [useKeyring, setUseKeyring] = useState(true);
  const [vaultError, setVaultError] = useState<string | null>(null);

  // SSH
  const [sshKeys, setSshKeys] = useState<SshKeyItem[]>([]);
  const [sshName, setSshName] = useState('id_ed25519_gittd');
  const [sshComment, setSshComment] = useState('user@gittd.dev');
  const [sshHost, setSshHost] = useState('git@github.com');
  const [sshTestOut, setSshTestOut] = useState<string | null>(null);

  // GPG
  const [gpgKeys, setGpgKeys] = useState<GpgKeyItem[]>([]);
  const [selectedGpg, setSelectedGpg] = useState('');
  const [gpgEnabled, setGpgEnabled] = useState(status?.gpg_signing_enabled ?? true);
  const [gpgGlobal, setGpgGlobal] = useState(false);
  const [gpgSaved, setGpgSaved] = useState(false);

  // Secret Guard tester
  const [scanInput, setScanInput] = useState(
    'GITHUB_TOKEN=ghp_TestSecret1234567890abcdefghijklmnop\nDATABASE_URL=postgres://admin:SuperSecretPass@db.internal:5432/prod',
  );
  const [scanFindings, setScanFindings] = useState<SecretFinding[]>([]);

  // Audit
  const [audit, setAudit] = useState<AuditLogResponse | null>(null);

  useEffect(() => {
    api.listSshKeys().then(setSshKeys).catch(() => {});
    api.listGpgKeys().then((keys) => {
      setGpgKeys(keys);
      if (keys[0] && !selectedGpg) setSelectedGpg(keys[0].key_id);
    }).catch(() => {});
    api.getAuditLog(100).then(setAudit).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tab === 'scanner') {
      api.scanText(scanInput).then(setScanFindings).catch(() => {});
    }
    if (tab === 'audit') {
      api.getAuditLog(100).then(setAudit).catch(() => {});
    }
  }, [tab, scanInput]);

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[85vh] rounded-xl bg-panel border border-strong shadow-elevated flex flex-col overflow-hidden">
        {/* Header */}
        <div className="h-12 px-4 bg-card border-b border-subtle flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <ShieldCheck className="w-5 h-5 text-emerald-400" />
            <span className="font-bold text-sm text-primary">Security Center</span>
            <div className="flex items-center gap-1 bg-canvas border border-subtle rounded-lg p-0.5 text-xs">
              {(
                [
                  ['vault', 'Master Vault'],
                  ['ssh', 'SSH Keys'],
                  ['gpg', 'GPG Signing'],
                  ['scanner', 'Secret Guard'],
                  ['audit', 'Audit Log'],
                ] as const
              ).map(([id, title]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                    tab === id ? 'bg-card text-emerald-300' : 'text-secondary hover:text-primary'
                  }`}
                >
                  {title}
                </button>
              ))}
            </div>
          </div>

          <button type="button" onClick={onClose} className="p-1.5 rounded hover:bg-hover text-secondary cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 bg-canvas">
          {/* MASTER VAULT */}
          {tab === 'vault' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-panel border border-subtle space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-secondary">
                    Argon2id + AES-256-GCM Vault
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-1 ${
                      status?.vault_unlocked
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40'
                        : 'bg-amber-500/15 text-amber-300 border border-amber-500/40'
                    }`}
                  >
                    {status?.vault_unlocked ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                    {status?.vault_unlocked ? 'UNLOCKED' : 'LOCKED'}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <StatBox label="Initialized" value={status?.vault_initialized ? 'Yes' : 'No'} />
                  <StatBox
                    label="OS Keychain"
                    value={status?.os_keyring_enabled ? 'DPAPI / Keychain' : 'WebCrypto AES-GCM'}
                  />
                  <StatBox label="Stored Secrets" value={String(status?.entry_count ?? 0)} />
                  <StatBox
                    label="Auto-Lock"
                    value={status?.auto_lock_at ? new Date(status.auto_lock_at).toLocaleTimeString() : 'Inactive'}
                  />
                </div>
              </div>

              <div className="p-4 rounded-xl bg-panel border border-subtle space-y-3">
                <div className="text-xs font-bold uppercase tracking-wider text-secondary">
                  {status?.vault_unlocked
                    ? 'Lock Vault Session'
                    : status?.vault_initialized
                      ? 'Unlock Credential Vault'
                      : 'Initialize New Master Vault'}
                </div>

                {!status?.vault_unlocked ? (
                  <>
                    <input
                      type="password"
                      value={masterPass}
                      onChange={(e) => setMasterPass(e.target.value)}
                      placeholder="Enter Master Passphrase"
                      className="w-full px-3 py-2 rounded-md bg-input border border-subtle text-xs text-primary"
                    />
                    {!status?.vault_initialized && (
                      <label className="flex items-center gap-2 text-xs text-secondary cursor-pointer">
                        <input
                          type="checkbox"
                          checked={useKeyring}
                          onChange={(e) => setUseKeyring(e.target.checked)}
                          className="accent-emerald-500"
                        />
                        <span>Wrap master key with OS Keychain (Windows DPAPI / macOS Keychain)</span>
                      </label>
                    )}
                    <button
                      type="button"
                      disabled={!masterPass}
                      onClick={async () => {
                        setVaultError(null);
                        try {
                          if (status?.vault_initialized) {
                            await api.unlockVault(masterPass);
                          } else {
                            await api.initVault(masterPass, useKeyring);
                          }
                          setMasterPass('');
                          await onStatusRefresh();
                        } catch (e) {
                          setVaultError(e instanceof Error ? e.message : 'Vault error');
                        }
                      }}
                      className="w-full py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-45 text-slate-950 font-bold text-xs cursor-pointer"
                    >
                      {status?.vault_initialized ? 'Unlock Vault' : 'Initialize & Unlock Vault'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.lockVault();
                      await onStatusRefresh();
                    }}
                    className="w-full py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    Lock Vault & Zeroize Memory
                  </button>
                )}

                {vaultError && (
                  <div className="p-2 rounded bg-rose-500/15 border border-rose-500/40 text-xs text-rose-300">
                    {vaultError}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SSH KEYS */}
          {tab === 'ssh' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-panel border border-subtle space-y-3">
                <div className="text-xs font-bold uppercase tracking-wider text-secondary">
                  Local SSH Keys ({sshKeys.length})
                </div>
                <div className="space-y-2">
                  {sshKeys.map((k) => (
                    <div key={k.path} className="p-3 rounded-lg bg-card border border-subtle space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-primary font-mono">{k.name}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 font-mono">
                          {k.key_type}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-muted truncate">{k.fingerprint}</div>
                      <div className="flex items-center gap-1.5">
                        <code className="flex-1 text-[10px] bg-input p-1.5 rounded border border-subtle truncate text-secondary">
                          {k.public_key}
                        </code>
                        <button
                          type="button"
                          onClick={() => navigator.clipboard?.writeText(k.public_key)}
                          className="p-1.5 rounded bg-panel border border-subtle hover:border-cyan-500/50 text-secondary cursor-pointer"
                          title="Copy public key"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-panel border border-subtle space-y-2.5">
                  <div className="text-xs font-bold uppercase tracking-wider text-secondary">
                    Generate Ed25519 SSH Key
                  </div>
                  <input
                    type="text"
                    value={sshName}
                    onChange={(e) => setSshName(e.target.value)}
                    placeholder="Key filename"
                    className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
                  />
                  <input
                    type="text"
                    value={sshComment}
                    onChange={(e) => setSshComment(e.target.value)}
                    placeholder="Email / comment"
                    className="w-full px-3 py-1.5 rounded-md bg-input border border-subtle text-xs text-primary"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const created = await api.generateSshKey(sshName, sshComment);
                      setSshKeys((prev) => [...prev, created]);
                    }}
                    className="w-full py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer"
                  >
                    Generate Ed25519 Keypair
                  </button>
                </div>

                <div className="p-4 rounded-xl bg-panel border border-subtle space-y-2.5">
                  <div className="text-xs font-bold uppercase tracking-wider text-secondary flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                    Strict Host-Key SSH Connectivity Test
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={sshHost}
                      onChange={(e) => setSshHost(e.target.value)}
                      className="flex-1 px-3 py-1.5 rounded-md bg-input border border-subtle text-xs font-mono text-primary"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await api.testSshHost(sshHost);
                        setSshTestOut(res.output);
                      }}
                      className="px-3 py-1.5 rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs cursor-pointer"
                    >
                      Run ssh -T
                    </button>
                  </div>
                  {sshTestOut && (
                    <pre className="p-2.5 rounded bg-input border border-subtle text-[11px] font-mono text-emerald-300 whitespace-pre-wrap">
                      {sshTestOut}
                    </pre>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* GPG SIGNING */}
          {tab === 'gpg' && (
            <div className="max-w-2xl mx-auto p-4 rounded-xl bg-panel border border-subtle space-y-3">
              <div className="text-xs font-bold uppercase tracking-wider text-secondary flex items-center gap-1.5">
                <KeyRound className="w-4 h-4 text-emerald-400" />
                GPG Commit Signing Configuration
              </div>
              <div className="space-y-2">
                {gpgKeys.map((k) => (
                  <label
                    key={k.key_id}
                    className={`block p-3 rounded-lg border cursor-pointer ${
                      selectedGpg === k.key_id
                        ? 'bg-emerald-500/10 border-emerald-500/50'
                        : 'bg-card border-subtle'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        checked={selectedGpg === k.key_id}
                        onChange={() => setSelectedGpg(k.key_id)}
                        className="accent-emerald-500"
                      />
                      <span className="text-xs font-semibold text-primary">{k.user_id}</span>
                      <span className="ml-auto font-mono text-[11px] text-cyan-300">{k.key_id}</span>
                    </div>
                    <div className="text-[10px] font-mono text-muted mt-1 pl-6">{k.fingerprint}</div>
                  </label>
                ))}
              </div>
              <div className="flex items-center gap-4 text-xs text-secondary pt-1">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={gpgEnabled}
                    onChange={(e) => setGpgEnabled(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  Enable <code className="text-emerald-300">commit.gpgsign</code>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={gpgGlobal}
                    onChange={(e) => setGpgGlobal(e.target.checked)}
                    className="accent-cyan-500"
                  />
                  Apply globally (<code className="text-cyan-300">--global</code>)
                </label>
              </div>
              <button
                type="button"
                onClick={async () => {
                  await api.configureGpg(repo, selectedGpg, gpgEnabled, gpgGlobal);
                  setGpgSaved(true);
                  await onStatusRefresh();
                }}
                className="px-4 py-2 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                Save GPG Configuration
              </button>
              {gpgSaved && (
                <div className="text-xs text-emerald-300">GPG signing preferences saved!</div>
              )}
            </div>
          )}

          {/* SECRET GUARD LIVE TESTER */}
          {tab === 'scanner' && (
            <div className="space-y-3">
              <div className="p-4 rounded-xl bg-panel border border-subtle space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-secondary flex items-center gap-1.5">
                    <FileSearch className="w-4 h-4 text-amber-400" />
                    Pre-Commit Secret Guard Live Scanner
                  </span>
                  <span className="text-[11px] text-muted">
                    Detects GitHub/GitLab PATs, AWS keys, PEM keys, Stripe, JWTs, DB URLs (always redacted)
                  </span>
                </div>
                <textarea
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  rows={6}
                  className="w-full p-3 rounded-md bg-input border border-subtle font-mono text-xs text-primary"
                />
              </div>

              <div className="p-4 rounded-xl bg-panel border border-subtle space-y-2">
                <div className="text-xs font-bold uppercase tracking-wider text-secondary">
                  Scan Findings ({scanFindings.length})
                </div>
                {scanFindings.length === 0 ? (
                  <div className="p-4 rounded bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-300 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4" />
                    No exposed secrets detected in input text.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {scanFindings.map((f, idx) => (
                      <div
                        key={idx}
                        className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/40 flex items-center justify-between gap-2 text-xs font-mono"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                          <span className="text-rose-300 font-bold">{f.rule_id}</span>
                          <span className="text-amber-300 truncate">{f.preview}</span>
                        </div>
                        <span className="text-[11px] text-muted shrink-0">
                          {f.severity.toUpperCase()} • line {f.line}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* AUDIT LOG */}
          {tab === 'audit' && (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-panel border border-subtle flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <ScrollText className="w-4 h-4 text-cyan-400" />
                  <span>Tamper-Evident SHA-256 Hash-Chained Audit Log</span>
                </div>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                    audit?.chain_valid
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-rose-500/20 border-rose-500/50 text-rose-300'
                  }`}
                >
                  {audit?.chain_valid ? 'CHAIN_VALID = TRUE' : 'CHAIN TAMPERED'}
                </span>
              </div>

              <div className="rounded-xl bg-panel border border-subtle overflow-hidden">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-card border-b border-subtle text-[10px] uppercase tracking-wider text-muted">
                    <tr>
                      <th className="py-2 px-3">Timestamp</th>
                      <th className="py-2 px-3">Action</th>
                      <th className="py-2 px-3">Target</th>
                      <th className="py-2 px-3">Outcome</th>
                      <th className="py-2 px-3">Details</th>
                      <th className="py-2 px-3">Hash</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-subtle/50 font-mono text-[11px]">
                    {(audit?.entries ?? []).map((e) => (
                      <tr key={e.id} className="hover:bg-hover/40">
                        <td className="py-2 px-3 text-muted whitespace-nowrap">
                          {new Date(e.timestamp).toLocaleTimeString()}
                        </td>
                        <td className="py-2 px-3 text-cyan-300">{e.action}</td>
                        <td className="py-2 px-3 text-primary truncate max-w-[160px]">{e.target}</td>
                        <td className="py-2 px-3">
                          <span
                            className={`px-1.5 py-0.2 rounded text-[10px] ${
                              e.outcome === 'blocked'
                                ? 'bg-rose-500/20 text-rose-300'
                                : e.outcome === 'warning'
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-emerald-500/20 text-emerald-300'
                            }`}
                          >
                            {e.outcome}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-sans text-secondary truncate max-w-[240px]">
                          {e.details}
                        </td>
                        <td className="py-2 px-3 text-muted">{e.hash.slice(0, 12)}…</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function StatBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="p-2.5 rounded-lg bg-card border border-subtle">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className="text-xs font-semibold text-primary mt-0.5 truncate">{value}</div>
    </div>
  );
}
