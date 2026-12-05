import type {
  AuditEntry,
  AuditLogResponse,
  BlameResponse,
  BranchRef,
  BrowseResponse,
  CiCheck,
  CommitActionResponse,
  CommitDetailResponse,
  CommitNode,
  CompareResponse,
  ConflictFileResponse,
  DiffResponse,
  FileHistoryResponse,
  GpgKeyItem,
  GraphResponse,
  HealthResponse,
  IssueItem,
  ProviderAccount,
  ProviderKind,
  PullActionResponse,
  PullAndPushResponse,
  PullMode,
  PullRequest,
  PushRejectedInfo,
  ReflogResponse,
  RefsResponse,
  RemoteInfo,
  RemoteRepo,
  RepoSummary,
  ReposResponse,
  SecretFinding,
  SecurityStatusResponse,
  SshKeyItem,
  StatusFileEntry,
  StatusResponse,
  TagRef,
} from '../types/api';
import {
  decryptVaultPayload,
  encryptVaultPayload,
  loadEncryptedBlob,
  saveEncryptedBlob,
  scanTextForSecrets,
  sha256Hex,
} from '../utils/crypto';

const DEMO_REPO_PATH = 'demo://DuyDev1205/GitTD';
const nowMinusMin = (mins: number) => new Date(Date.now() - mins * 60_000).toISOString();

interface DemoFileStore {
  [path: string]: {
    headContent: string;
    workingContent: string;
    stagedContent: string;
    status: 'M' | 'A' | 'D' | 'R' | '?' | 'U';
  };
}

interface DemoUndoSnapshot {
  nodes: CommitNode[];
  headBranch: string | null;
  headSha: string;
  localBranches: BranchRef[];
  staged: StatusFileEntry[];
  unstaged: StatusFileEntry[];
  untracked: StatusFileEntry[];
  conflicted: StatusFileEntry[];
  label: string;
}

class DemoBackendState {
  activePath: string | null = DEMO_REPO_PATH;
  recentRepos: RepoSummary[] = [
    {
      path: DEMO_REPO_PATH,
      name: 'GitTD (Interactive Demo)',
      branch: 'main',
      last_opened: nowMinusMin(1),
      is_demo: true,
    },
  ];

  headBranch: string | null = 'main';
  isDetached = false;
  repoState = 'merging';
  ahead = 2;
  behind = 1;

  localBranches: BranchRef[] = [
    { name: 'main', sha: 'c91a4f2d8b7e3c11092a556f8a00112233445566', upstream: 'origin/main', ahead: 2, behind: 1, is_head: true },
    { name: 'feat/svg-commit-graph', sha: 'b74e8c109921aa44cc33dd22ee11ff0099887766', upstream: 'origin/feat/svg-commit-graph', ahead: 1, behind: 0 },
    { name: 'feat/vault-crypto', sha: 'a40219ef33221100ffeeddccbbaa998877665544', upstream: null, ahead: 0, behind: 0 },
    { name: 'fix/askpass-cleanup', sha: '91f02b8c7766554433221100ffeeddccbbaa9988', upstream: null, ahead: 0, behind: 0 },
    { name: 'release/v0.1.0', sha: '7c3e9a112233445566778899aabbccddeeff0011', upstream: 'origin/main', ahead: 0, behind: 0 },
  ];

  remoteBranches: BranchRef[] = [
    { name: 'origin/main', sha: '882d10fe112233445566778899aabbccddeeff22', remote: 'origin' },
    { name: 'origin/feat/svg-commit-graph', sha: 'b74e8c109921aa44cc33dd22ee11ff0099887766', remote: 'origin' },
    { name: 'gitlab-mirror/main', sha: '882d10fe112233445566778899aabbccddeeff22', remote: 'gitlab-mirror' },
  ];

  remotes: RemoteInfo[] = [
    {
      name: 'origin',
      fetch_url: 'https://github.com/DuyDev1205/GitTD.git',
      push_url: 'https://github.com/DuyDev1205/GitTD.git',
      provider: 'github',
    },
    {
      name: 'gitlab-mirror',
      fetch_url: 'https://gitlab.com/gittd-team/GitTD.git',
      push_url: 'https://gitlab.com/gittd-team/GitTD.git',
      provider: 'gitlab',
    },
  ];

  tags: TagRef[] = [
    { name: 'v0.1.0-rc1', sha: '7c3e9a112233445566778899aabbccddeeff0011', message: 'Release candidate 1 with Argon2id vault', tagger: 'Bryan Tran', date: nowMinusMin(420) },
    { name: 'v0.0.9', sha: '3d91c4aa112233445566778899aabbccddeeff33', message: 'Initial pure-Rust workspace milestone', tagger: 'Bryan Tran', date: nowMinusMin(2400) },
  ];

  stashes = [
    { index: 0, ref_name: 'stash@{0}', sha: 'e123456789abcdef0123456789abcdef01234567', branch: 'feat/vault-crypto', message: 'WIP on feat/vault-crypto: Argon2id benchmark tuning', date: nowMinusMin(185) },
    { index: 1, ref_name: 'stash@{1}', sha: 'f23456789abcdef0123456789abcdef01234568', branch: 'main', message: 'On main: crisp-light contrast adjustments', date: nowMinusMin(620) },
  ];

  worktrees = [
    { path: DEMO_REPO_PATH, sha: 'c91a4f2d8b7e3c11092a556f8a00112233445566', branch: 'main', is_main: true, locked: false },
    { path: 'demo://DuyDev1205/GitTD-hotfix', sha: '91f02b8c7766554433221100ffeeddccbbaa9988', branch: 'fix/askpass-cleanup', is_main: false, locked: false },
  ];

  submodules = [
    { name: 'docs/spec', path: 'docs/spec', sha: '44aa88cc11223344', url: 'https://github.com/DuyDev1205/gittd-spec.git', status: 'clean' },
  ];

  nodes: CommitNode[] = [
    {
      sha: 'c91a4f2d8b7e3c11092a556f8a00112233445566',
      short_sha: 'c91a4f2',
      parents: ['a82b3e112233445566778899aabbccddeeff0044', 'b74e8c109921aa44cc33dd22ee11ff0099887766'],
      summary: "Merge branch 'feat/svg-commit-graph' into main",
      body: 'Integrates smooth cubic Bezier swimlanes and GPG verification shields.',
      author_name: 'Bryan Tran',
      author_email: 'bryan@gittd.dev',
      author_date: nowMinusMin(18),
      gpg_status: 'good',
      gpg_signer: 'Bryan Tran <bryan@gittd.dev>',
      refs: [{ name: 'main', kind: 'local', is_head: true }],
      lane: 0,
      color_index: 0,
      ci_status: 'success',
      edges: [
        { from_lane: 0, to_lane: 0, to_sha: 'a82b3e112233445566778899aabbccddeeff0044', color_index: 0, edge_type: 'straight' },
        { from_lane: 0, to_lane: 1, to_sha: 'b74e8c109921aa44cc33dd22ee11ff0099887766', color_index: 1, edge_type: 'merge' },
      ],
    },
    {
      sha: 'b74e8c109921aa44cc33dd22ee11ff0099887766',
      short_sha: 'b74e8c1',
      parents: ['9e5d7c112233445566778899aabbccddeeff0055'],
      summary: 'feat(graph): add glowing rail curves & right-click commit menu',
      body: 'Supports checkout, cherry-pick, revert, soft/mixed/hard reset, and tag creation.',
      author_name: 'Elena Rostova',
      author_email: 'elena@gittd.dev',
      author_date: nowMinusMin(46),
      gpg_status: 'good',
      gpg_signer: 'Elena Rostova <elena@gittd.dev>',
      refs: [
        { name: 'feat/svg-commit-graph', kind: 'local' },
        { name: 'origin/feat/svg-commit-graph', kind: 'remote', remote: 'origin' },
      ],
      lane: 1,
      color_index: 1,
      ci_status: 'success',
      edges: [
        { from_lane: 1, to_lane: 1, to_sha: '9e5d7c112233445566778899aabbccddeeff0055', color_index: 1, edge_type: 'straight' },
      ],
    },
    {
      sha: 'a82b3e112233445566778899aabbccddeeff0044',
      short_sha: 'a82b3e1',
      parents: ['882d10fe112233445566778899aabbccddeeff22', 'a40219ef33221100ffeeddccbbaa998877665544'],
      summary: 'sec(vault): wire Argon2id + AES-256-GCM OS keyring wrapping',
      body: 'Zeroizes master keys on lock and records tamper-evident audit chain entries.',
      author_name: 'Marcus Chen',
      author_email: 'marcus@gittd.dev',
      author_date: nowMinusMin(92),
      gpg_status: 'good',
      gpg_signer: 'Marcus Chen <marcus@gittd.dev>',
      refs: [],
      lane: 0,
      color_index: 0,
      ci_status: 'success',
      edges: [
        { from_lane: 0, to_lane: 0, to_sha: '882d10fe112233445566778899aabbccddeeff22', color_index: 0, edge_type: 'straight' },
        { from_lane: 0, to_lane: 2, to_sha: 'a40219ef33221100ffeeddccbbaa998877665544', color_index: 2, edge_type: 'merge' },
      ],
    },
    {
      sha: 'a40219ef33221100ffeeddccbbaa998877665544',
      short_sha: 'a40219e',
      parents: ['7c3e9a112233445566778899aabbccddeeff0011'],
      summary: 'feat(security): implement 20+ rule Pre-Commit Secret Guard',
      author_name: 'Marcus Chen',
      author_email: 'marcus@gittd.dev',
      author_date: nowMinusMin(140),
      gpg_status: 'good',
      refs: [{ name: 'feat/vault-crypto', kind: 'local' }],
      lane: 2,
      color_index: 2,
      ci_status: 'pending',
      edges: [
        { from_lane: 2, to_lane: 0, to_sha: '7c3e9a112233445566778899aabbccddeeff0011', color_index: 2, edge_type: 'branch' },
      ],
    },
    {
      sha: '9e5d7c112233445566778899aabbccddeeff0055',
      short_sha: '9e5d7c1',
      parents: ['882d10fe112233445566778899aabbccddeeff22'],
      summary: 'refactor(core): pure-Rust swimlane DAG edge allocator',
      author_name: 'Elena Rostova',
      author_email: 'elena@gittd.dev',
      author_date: nowMinusMin(210),
      gpg_status: 'good',
      refs: [],
      lane: 1,
      color_index: 1,
      ci_status: 'success',
      edges: [
        { from_lane: 1, to_lane: 0, to_sha: '882d10fe112233445566778899aabbccddeeff22', color_index: 1, edge_type: 'branch' },
      ],
    },
    {
      sha: '882d10fe112233445566778899aabbccddeeff22',
      short_sha: '882d10f',
      parents: ['7c3e9a112233445566778899aabbccddeeff0011', '91f02b8c7766554433221100ffeeddccbbaa9988'],
      summary: 'fix(auth): enforce constant-time bearer check & Origin validation',
      author_name: 'Bryan Tran',
      author_email: 'bryan@gittd.dev',
      author_date: nowMinusMin(305),
      gpg_status: 'good',
      refs: [
        { name: 'origin/main', kind: 'remote', remote: 'origin' },
        { name: 'gitlab-mirror/main', kind: 'remote', remote: 'gitlab-mirror' },
      ],
      lane: 0,
      color_index: 0,
      ci_status: 'success',
      edges: [
        { from_lane: 0, to_lane: 0, to_sha: '7c3e9a112233445566778899aabbccddeeff0011', color_index: 0, edge_type: 'straight' },
        { from_lane: 0, to_lane: 3, to_sha: '91f02b8c7766554433221100ffeeddccbbaa9988', color_index: 4, edge_type: 'merge' },
      ],
    },
    {
      sha: '91f02b8c7766554433221100ffeeddccbbaa9988',
      short_sha: '91f02b8',
      parents: ['5b1d8e112233445566778899aabbccddeeff0066'],
      summary: 'fix(git): ephemeral GIT_ASKPASS Drop cleanup on Windows/macOS',
      author_name: 'Sora Takahashi',
      author_email: 'sora@gittd.dev',
      author_date: nowMinusMin(360),
      gpg_status: 'unknown',
      refs: [{ name: 'fix/askpass-cleanup', kind: 'local' }],
      lane: 3,
      color_index: 4,
      ci_status: 'failure',
      edges: [
        { from_lane: 3, to_lane: 0, to_sha: '5b1d8e112233445566778899aabbccddeeff0066', color_index: 4, edge_type: 'branch' },
      ],
    },
    {
      sha: '7c3e9a112233445566778899aabbccddeeff0011',
      short_sha: '7c3e9a1',
      parents: ['5b1d8e112233445566778899aabbccddeeff0066'],
      summary: 'chore(release): prepare v0.1.0-rc1 Tauri + Axum embedded bundle',
      author_name: 'Bryan Tran',
      author_email: 'bryan@gittd.dev',
      author_date: nowMinusMin(420),
      gpg_status: 'good',
      refs: [
        { name: 'release/v0.1.0', kind: 'local' },
        { name: 'v0.1.0-rc1', kind: 'tag' },
      ],
      lane: 0,
      color_index: 0,
      ci_status: 'success',
      edges: [
        { from_lane: 0, to_lane: 0, to_sha: '5b1d8e112233445566778899aabbccddeeff0066', color_index: 0, edge_type: 'straight' },
      ],
    },
    {
      sha: '5b1d8e112233445566778899aabbccddeeff0066',
      short_sha: '5b1d8e1',
      parents: ['3d91c4aa112233445566778899aabbccddeeff33'],
      summary: 'feat(providers): GitHub Device Flow & GitLab PKCE S256 clients',
      author_name: 'Elena Rostova',
      author_email: 'elena@gittd.dev',
      author_date: nowMinusMin(960),
      gpg_status: 'good',
      refs: [],
      lane: 0,
      color_index: 0,
      ci_status: 'success',
      edges: [
        { from_lane: 0, to_lane: 0, to_sha: '3d91c4aa112233445566778899aabbccddeeff33', color_index: 0, edge_type: 'straight' },
      ],
    },
    {
      sha: '3d91c4aa112233445566778899aabbccddeeff33',
      short_sha: '3d91c4a',
      parents: ['1a2b3c4d5e6f7788990011223344556677889900'],
      summary: 'feat(core): initial pure-Rust git porcelain v2 status & diff parser',
      author_name: 'Bryan Tran',
      author_email: 'bryan@gittd.dev',
      author_date: nowMinusMin(2400),
      gpg_status: 'good',
      refs: [{ name: 'v0.0.9', kind: 'tag' }],
      lane: 0,
      color_index: 0,
      ci_status: 'success',
      edges: [
        { from_lane: 0, to_lane: 0, to_sha: '1a2b3c4d5e6f7788990011223344556677889900', color_index: 0, edge_type: 'straight' },
      ],
    },
    {
      sha: '1a2b3c4d5e6f7788990011223344556677889900',
      short_sha: '1a2b3c4',
      parents: [],
      summary: 'chore: initialize Git TD workspace & security architecture',
      author_name: 'Bryan Tran',
      author_email: 'bryan@gittd.dev',
      author_date: nowMinusMin(4320),
      gpg_status: 'good',
      refs: [],
      lane: 0,
      color_index: 0,
      ci_status: 'success',
      edges: [],
    },
  ];

  staged: StatusFileEntry[] = [
    { path: 'crates/gittd-security/src/test_fixture.rs', status: 'A', additions: 9, deletions: 0 },
    { path: 'web/src/components/CommitGraph.tsx', status: 'M', additions: 14, deletions: 4 },
  ];

  unstaged: StatusFileEntry[] = [
    { path: 'web/src/App.tsx', status: 'M', additions: 12, deletions: 5 },
    { path: 'README.md', status: 'M', additions: 6, deletions: 2 },
  ];

  untracked: StatusFileEntry[] = [
    { path: 'web/src/components/QuickFilter.tsx', status: '?', additions: 28, deletions: 0 },
  ];

  conflicted: StatusFileEntry[] = [
    { path: 'crates/gittd-core/src/layout.rs', status: 'U', additions: 11, deletions: 6 },
  ];

  files: DemoFileStore = {
    'crates/gittd-security/src/test_fixture.rs': {
      status: 'A',
      headContent: '',
      stagedContent: [
        '// Secret Guard interactive verification fixture',
        'pub struct DemoTestFixture {',
        '    pub endpoint: &\'static str,',
        '    // Triggering Pre-Commit Secret Guard with a dummy GitHub PAT:',
        '    pub dummy_token: &\'static str,',
        '}',
        '',
        'pub const FIXTURE: DemoTestFixture = DemoTestFixture {',
        '    endpoint: "https://api.github.com",',
        '    dummy_token: "ghp_TestSecret1234567890abcdefghijklmnop",',
        '};',
      ].join('\n'),
      workingContent: [
        '// Secret Guard interactive verification fixture',
        'pub struct DemoTestFixture {',
        '    pub endpoint: &\'static str,',
        '    // Triggering Pre-Commit Secret Guard with a dummy GitHub PAT:',
        '    pub dummy_token: &\'static str,',
        '}',
        '',
        'pub const FIXTURE: DemoTestFixture = DemoTestFixture {',
        '    endpoint: "https://api.github.com",',
        '    dummy_token: "ghp_TestSecret1234567890abcdefghijklmnop",',
        '};',
      ].join('\n'),
    },
    'web/src/components/CommitGraph.tsx': {
      status: 'M',
      headContent: [
        'export const LANE_WIDTH = 16;',
        'export const ROW_HEIGHT = 34;',
        'export function railStroke(color: string) {',
        '  return { stroke: color, strokeWidth: 2 };',
        '}',
      ].join('\n'),
      stagedContent: [
        'export const LANE_WIDTH = 18;',
        'export const ROW_HEIGHT = 36;',
        'export const NODE_RADIUS = 5.5;',
        'export function railStroke(color: string, active: boolean) {',
        '  return { stroke: color, strokeWidth: active ? 2.6 : 2.1, strokeLinecap: "round" as const };',
        '}',
      ].join('\n'),
      workingContent: [
        'export const LANE_WIDTH = 18;',
        'export const ROW_HEIGHT = 36;',
        'export const NODE_RADIUS = 5.5;',
        'export function railStroke(color: string, active: boolean) {',
        '  return { stroke: color, strokeWidth: active ? 2.6 : 2.1, strokeLinecap: "round" as const };',
        '}',
      ].join('\n'),
    },
    'web/src/App.tsx': {
      status: 'M',
      headContent: [
        'const DEFAULT_SIDEBAR_WIDTH = 240;',
        'const DEFAULT_INSPECTOR_WIDTH = 380;',
        'export function useWorkspaceLayout() {',
        '  return { sidebarWidth: DEFAULT_SIDEBAR_WIDTH, inspectorWidth: DEFAULT_INSPECTOR_WIDTH };',
        '}',
      ].join('\n'),
      stagedContent: [
        'const DEFAULT_SIDEBAR_WIDTH = 240;',
        'const DEFAULT_INSPECTOR_WIDTH = 380;',
        'export function useWorkspaceLayout() {',
        '  return { sidebarWidth: DEFAULT_SIDEBAR_WIDTH, inspectorWidth: DEFAULT_INSPECTOR_WIDTH };',
        '}',
      ].join('\n'),
      workingContent: [
        'const DEFAULT_SIDEBAR_WIDTH = 264;',
        'const DEFAULT_INSPECTOR_WIDTH = 410;',
        'const MIN_GRAPH_WIDTH = 440;',
        'export function useWorkspaceLayout() {',
        '  return {',
        '    sidebarWidth: DEFAULT_SIDEBAR_WIDTH,',
        '    inspectorWidth: DEFAULT_INSPECTOR_WIDTH,',
        '    minGraphWidth: MIN_GRAPH_WIDTH,',
        '  };',
        '}',
      ].join('\n'),
    },
    'README.md': {
      status: 'M',
      headContent: '# Git TD\n\nFast, pure-Rust Git client.\n',
      stagedContent: '# Git TD\n\nFast, pure-Rust Git client.\n',
      workingContent:
        '# Git TD\n\nFast, pure-Rust, security-first Git client with interactive SVG commit graph, Argon2id vault, and Pre-Commit Secret Guard.\n',
    },
    'web/src/components/QuickFilter.tsx': {
      status: '?',
      headContent: '',
      stagedContent: '',
      workingContent: [
        'import React from "react";',
        'export function QuickFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {',
        '  return <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="Filter commits..." />;',
        '}',
      ].join('\n'),
    },
    'crates/gittd-core/src/layout.rs': {
      status: 'U',
      headContent: 'pub fn assign_lanes(commits: &[RawCommit]) -> Vec<LaneNode> { vec![] }',
      stagedContent: 'pub fn assign_lanes(commits: &[RawCommit]) -> Vec<LaneNode> { vec![] }',
      workingContent: [
        'pub struct GraphLayoutConfig {',
        '    pub max_lanes: usize,',
        '    pub compact_merges: bool,',
        '}',
        '',
        '<<<<<<< HEAD',
        'pub fn assign_lane_color(lane: usize, branch_seed: u64) -> usize {',
        '    (lane + (branch_seed as usize % 3)) % 8',
        '}',
        '||||||| base',
        'pub fn assign_lane_color(lane: usize) -> usize {',
        '    lane % 8',
        '}',
        '=======',
        'pub fn assign_lane_color(lane: usize, _branch_seed: u64) -> usize {',
        '    // Keep rail color deterministic per active branch rail',
        '    lane % 8',
        '}',
        '>>>>>>> feat/svg-commit-graph',
        '',
        'pub fn compute_max_lanes(nodes: &[CommitNode]) -> usize {',
        '    nodes.iter().map(|n| n.lane + 1).max().unwrap_or(1)',
        '}',
      ].join('\n'),
    },
  };

  undoStack: DemoUndoSnapshot[] = [];
  redoStack: DemoUndoSnapshot[] = [];

  vaultInitialized = true;
  vaultUnlocked = false;
  vaultPassphraseHash: string | null = null;
  vaultEntries: Record<string, string> = {};
  gpgSigningEnabled = true;
  gpgKeyId = '4F9A8C12E0B7331D';

  sshKeys: SshKeyItem[] = [
    {
      name: 'id_ed25519_gittd',
      path: '~/.ssh/id_ed25519_gittd',
      key_type: 'ssh-ed25519',
      fingerprint: 'SHA256:9xKmQ4zT1pL8vW3nR7yB2cD6fH0jM5sA8eU2iO4qP1w',
      public_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPlaceholderDemoKeyForGitTDClientUiPreview9xKm bryan@gittd.dev',
    },
  ];

  gpgKeys: GpgKeyItem[] = [
    {
      key_id: '4F9A8C12E0B7331D',
      fingerprint: '8821 A9C0 4412 7710 F3B2 9011 4F9A 8C12 E0B7 331D',
      user_id: 'Bryan Tran <bryan@gittd.dev>',
      created_at: '2025-09-14',
      expires_at: '2028-09-14',
      secret_available: true,
    },
  ];

  auditEntries: AuditEntry[] = [];

  accounts: ProviderAccount[] = [
    {
      id: 'demo-gh-1',
      kind: 'github',
      label: 'GitHub Personal (Demo)',
      username: 'DuyDev1205',
      email: 'bryan@gittd.dev',
      host: 'github.com',
      auth_method: 'pat',
      scopes: ['repo', 'read:user', 'write:public_key'],
      created_at: nowMinusMin(120),
    },
    {
      id: 'demo-gl-1',
      kind: 'gitlab',
      label: 'GitLab Team (Demo)',
      username: 'gittd-team',
      email: 'team@gittd.dev',
      host: 'gitlab.com',
      auth_method: 'pkce',
      scopes: ['api', 'read_repository'],
      created_at: nowMinusMin(90),
    },
  ];

  accountTokens: Record<string, string> = {};

  demoPullRequests: PullRequest[] = [
    {
      id: 42,
      number: 42,
      title: 'feat(graph): Bezier swimlanes, GPG shields, and blame tab',
      body: 'Implements multi-lane SVG commit graph and interactive blame view.',
      state: 'open',
      author: 'Elena Rostova',
      source_branch: 'feat/svg-commit-graph',
      target_branch: 'main',
      repo_full_name: 'DuyDev1205/GitTD',
      html_url: 'https://github.com/DuyDev1205/GitTD/pull/42',
      created_at: nowMinusMin(65),
      ci_status: 'success',
    },
    {
      id: 41,
      number: 41,
      title: 'sec(vault): Argon2id + AES-256-GCM credential vault & Secret Guard',
      body: 'Blocks commits containing raw PATs or private keys unless explicitly overridden.',
      state: 'open',
      author: 'Marcus Chen',
      source_branch: 'feat/vault-crypto',
      target_branch: 'main',
      repo_full_name: 'DuyDev1205/GitTD',
      html_url: 'https://github.com/DuyDev1205/GitTD/pull/41',
      created_at: nowMinusMin(190),
      ci_status: 'pending',
    },
    {
      id: 39,
      number: 39,
      title: 'fix(git): clean up ephemeral GIT_ASKPASS script on drop',
      state: 'open',
      author: 'Sora Takahashi',
      source_branch: 'fix/askpass-cleanup',
      target_branch: 'main',
      repo_full_name: 'DuyDev1205/GitTD',
      html_url: 'https://github.com/DuyDev1205/GitTD/pull/39',
      created_at: nowMinusMin(340),
      ci_status: 'failure',
      draft: true,
    },
  ];

  constructor() {
    this.seedAuditLog();
  }

  private async seedAuditLog() {
    await this.appendAudit('vault.init', 'system', 'gittd-vault', 'success', 'Initialized demo vault with WebCrypto AES-256-GCM');
    await this.appendAudit('secret_guard.scan', 'pre-commit', 'crates/gittd-security/src/test_fixture.rs', 'warning', 'Detected ghp_••••mnop on line 10');
    await this.appendAudit('provider.connect', 'user', 'github.com/DuyDev1205', 'success', 'Loaded demo GitHub session');
  }

  async appendAudit(action: string, actor: string, target: string, outcome: string, details: string): Promise<void> {
    const prev_hash =
      this.auditEntries.length > 0
        ? this.auditEntries[this.auditEntries.length - 1].hash
        : '0'.repeat(64);
    const id = `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const timestamp = new Date().toISOString();
    const hash = await sha256Hex(`${prev_hash}|${id}|${timestamp}|${action}|${actor}|${target}|${outcome}|${details}`);
    this.auditEntries.push({
      id,
      timestamp,
      action,
      actor,
      target,
      outcome,
      details,
      prev_hash,
      hash,
    });
  }

  private pushUndo(label: string) {
    const headSha = this.headSha();
    this.undoStack.push({
      nodes: structuredClone(this.nodes),
      headBranch: this.headBranch,
      headSha,
      localBranches: structuredClone(this.localBranches),
      staged: structuredClone(this.staged),
      unstaged: structuredClone(this.unstaged),
      untracked: structuredClone(this.untracked),
      conflicted: structuredClone(this.conflicted),
      label,
    });
    if (this.undoStack.length > 20) this.undoStack.shift();
    this.redoStack = [];
  }

  headSha(): string {
    if (this.headBranch) {
      const br = this.localBranches.find((b) => b.name === this.headBranch);
      if (br) return br.sha;
    }
    return this.nodes[0]?.sha ?? '';
  }

  health(): HealthResponse {
    return {
      status: 'ok',
      version: typeof __APP_VERSION__ !== 'undefined' ? `${__APP_VERSION__}-web` : '0.2.0-web',
      mode: 'web-demo',
      git_version: 'git 2.47.1 (Browser Virtual DAG)',
      os: navigator.platform || 'Browser',
      arch: 'wasm/webcrypto',
    };
  }

  repos(): ReposResponse {
    return {
      recent: this.recentRepos,
      active_path: this.activePath,
    };
  }

  browse(path?: string): BrowseResponse {
    return {
      current: path || 'demo://DuyDev1205',
      parent: path && path !== 'demo://' ? 'demo://' : null,
      is_current_git_repo: path === DEMO_REPO_PATH,
      drives: ['demo://', 'C:\\', 'D:\\'],
      quick_paths: [
        { name: 'GitTD Demo', path: DEMO_REPO_PATH },
        { name: 'Hotfix Worktree', path: 'demo://DuyDev1205/GitTD-hotfix' },
        { name: 'Projects', path: 'demo://DuyDev1205' },
      ],
      entries: [
        { name: 'GitTD', path: DEMO_REPO_PATH, is_dir: true, is_git_repo: true },
        { name: 'GitTD-hotfix', path: 'demo://DuyDev1205/GitTD-hotfix', is_dir: true, is_git_repo: true },
        { name: 'sandbox-crates', path: 'demo://DuyDev1205/sandbox-crates', is_dir: true, is_git_repo: false },
      ],
    };
  }

  openRepo(path: string): ReposResponse {
    this.activePath = path;
    if (!this.recentRepos.some((r) => r.path === path)) {
      this.recentRepos.unshift({
        path,
        name: path.split(/[\\/]/).filter(Boolean).pop() || path,
        branch: this.headBranch ?? 'main',
        last_opened: new Date().toISOString(),
        is_demo: true,
      });
    }
    return this.repos();
  }

  closeRepo(path: string): ReposResponse {
    this.recentRepos = this.recentRepos.filter((r) => r.path !== path);
    if (this.activePath === path) {
      this.activePath = this.recentRepos[0]?.path ?? null;
    }
    return this.repos();
  }

  setRepoAlias(path: string, alias: string | null, color: string | null): ReposResponse {
    const cleanAlias = alias?.trim() ? alias.trim().slice(0, 64) : null;
    const cleanColor = color?.trim() ? color.trim() : null;
    this.recentRepos = this.recentRepos.map((r) =>
      r.path === path ? { ...r, alias: cleanAlias, color: cleanColor } : r,
    );
    return this.repos();
  }

  graph(params?: { search?: string; branch?: string }): GraphResponse {
    let filtered = this.nodes;
    if (params?.branch) {
      const targetBranch = params.branch;
      const br =
        this.localBranches.find((b) => b.name === targetBranch) ||
        this.remoteBranches.find((b) => b.name === targetBranch);
      if (br) {
        const reachable = new Set<string>();
        const queue = [br.sha];
        while (queue.length > 0) {
          const sha = queue.shift()!;
          if (reachable.has(sha)) continue;
          reachable.add(sha);
          const node = this.nodes.find((n) => n.sha === sha);
          if (node) queue.push(...node.parents);
        }
        filtered = filtered.filter((n) => reachable.has(n.sha));
      }
    }
    if (params?.search?.trim()) {
      const q = params.search.trim().toLowerCase();
      filtered = filtered.filter(
        (n) =>
          n.summary.toLowerCase().includes(q) ||
          n.author_name.toLowerCase().includes(q) ||
          n.short_sha.toLowerCase().includes(q) ||
          n.sha.toLowerCase().includes(q) ||
          n.refs.some((r) => r.name.toLowerCase().includes(q)),
      );
    }

    const max_lanes = Math.max(1, ...filtered.map((n) => n.lane + 1));
    return {
      nodes: filtered,
      max_lanes,
      has_more: false,
      head_branch: this.headBranch,
      head_sha: this.headSha(),
      is_detached: this.isDetached,
      repo_state: this.conflicted.length > 0 ? 'merging' : this.repoState === 'merging' ? 'clean' : this.repoState,
    };
  }

  status(): StatusResponse {
    return {
      branch: this.headBranch,
      upstream: this.headBranch ? `origin/${this.headBranch}` : null,
      ahead: this.ahead,
      behind: this.behind,
      staged: this.staged,
      unstaged: this.unstaged,
      untracked: this.untracked,
      conflicted: this.conflicted,
      repo_state: this.conflicted.length > 0 ? 'merging' : 'clean',
    };
  }

  refs(): RefsResponse {
    return {
      local_branches: this.localBranches.map((b) => ({
        ...b,
        is_head: b.name === this.headBranch && !this.isDetached,
      })),
      remote_branches: this.remoteBranches,
      remotes: this.remotes,
      tags: this.tags,
      stashes: this.stashes,
      worktrees: this.worktrees,
      submodules: this.submodules,
    };
  }

  commitDetail(sha: string): CommitDetailResponse {
    const commit = this.nodes.find((n) => n.sha === sha || n.short_sha === sha) ?? this.nodes[0];
    return {
      commit,
      files: [
        { path: 'crates/gittd-core/src/layout.rs', status: 'M', additions: 48, deletions: 12 },
        { path: 'web/src/components/CommitGraph.tsx', status: 'M', additions: 94, deletions: 21 },
        { path: 'crates/gittd-security/src/scanner.rs', status: 'A', additions: 132, deletions: 0 },
      ],
      raw_gpg_output:
        commit.gpg_status === 'good'
          ? `gpg: Signature made ${commit.author_date}\ngpg: using EDDSA key 4F9A8C12E0B7331D\ngpg: Good signature from "${commit.gpg_signer ?? commit.author_name}" [ultimate]`
          : 'gpg: No signature found for this commit.',
    };
  }

  diff(path: string, staged = false, commitSha?: string): DiffResponse {
    if (commitSha) {
      const before = [
        'pub fn compute_swimlanes(commits: &[CommitMeta]) -> Vec<GraphNode> {',
        '    let mut lanes: Vec<Option<String>> = Vec::new();',
        '    commits.iter().map(|c| GraphNode::simple(c)).collect()',
        '}',
      ];
      const after = [
        'pub fn compute_swimlanes(commits: &[CommitMeta]) -> Vec<GraphNode> {',
        '    let mut active_rails: Vec<Option<String>> = Vec::new();',
        '    let mut output = Vec::with_capacity(commits.len());',
        '    for commit in commits {',
        '        let lane = allocate_rail(&mut active_rails, &commit.sha, &commit.parents);',
        '        output.push(GraphNode::with_rails(commit, lane, &active_rails));',
        '    }',
        '    output',
        '}',
      ];
      return buildUnifiedDiff(path, before.join('\n'), after.join('\n'));
    }

    const file = this.files[path];
    if (!file) {
      return {
        path,
        old_path: null,
        is_binary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
    }

    if (staged) {
      return buildUnifiedDiff(path, file.headContent, file.stagedContent);
    }
    return buildUnifiedDiff(path, file.stagedContent || file.headContent, file.workingContent);
  }

  blame(path: string, rev = 'HEAD'): BlameResponse {
    const file = this.files[path];
    const source = (file?.workingContent || file?.headContent || '// Empty file').split('\n');
    return {
      path,
      rev,
      lines: source.map((content, idx) => {
        const node = this.nodes[idx % Math.min(4, this.nodes.length)];
        return {
          line_no: idx + 1,
          sha: node.sha,
          short_sha: node.short_sha,
          author: node.author_name,
          date: node.author_date,
          summary: node.summary,
          content,
        };
      }),
    };
  }

  reflog(): ReflogResponse {
    return {
      entries: this.nodes.slice(0, 8).map((n, index) => ({
        index,
        sha: n.sha,
        short_sha: n.short_sha,
        selector: `HEAD@{${index}}`,
        action: index === 0 ? 'merge' : index % 3 === 0 ? 'checkout' : 'commit',
        message: n.summary,
        date: n.author_date,
      })),
    };
  }

  async restoreFileFromCommit(sha: string, path: string): Promise<void> {
    this.pushUndo(`Restore ${path} from ${sha.slice(0, 7)}`);
    const entry = this.files[path];
    if (entry) {
      entry.workingContent = entry.headContent || `// Restored from ${sha.slice(0, 7)}\n`;
    }
    if (!this.unstaged.some((u) => u.path === path)) {
      this.unstaged.push({ path, status: 'M', additions: 4, deletions: 2 });
    }
    await this.appendAudit(
      'git.file_restore',
      'user',
      path,
      'success',
      `Restored ${path} from ${sha.slice(0, 7)}`,
    );
  }

  compareRevisions(base: string, head: string): CompareResponse {
    const files = [
      { path: 'crates/gittd-core/src/layout.rs', status: 'M' as const, additions: 42, deletions: 11 },
      { path: 'web/src/components/CommitGraph.tsx', status: 'M' as const, additions: 88, deletions: 19 },
      { path: 'web/src/components/RightInspector.tsx', status: 'M' as const, additions: 34, deletions: 12 },
      { path: 'crates/gittd-security/src/scanner.rs', status: 'A' as const, additions: 118, deletions: 0 },
    ];
    return {
      base,
      head,
      files,
      total_additions: files.reduce((acc, f) => acc + f.additions, 0),
      total_deletions: files.reduce((acc, f) => acc + f.deletions, 0),
    };
  }

  getFileHistory(path: string, limit = 100): FileHistoryResponse {
    return {
      path,
      commits: this.nodes.slice(0, Math.min(limit, 6)),
    };
  }

  conflicts(path: string): ConflictFileResponse {
    const content = this.files[path]?.workingContent ?? '';
    const lines = content.split('\n');
    const blocks: ConflictFileResponse['blocks'] = [];

    let i = 0;
    while (i < lines.length) {
      if (lines[i].startsWith('<<<<<<<')) {
        const start_line = i + 1;
        const ours_label = lines[i].replace(/^<<<<<<<\s*/, '') || 'HEAD';
        const ours: string[] = [];
        const base: string[] = [];
        const theirs: string[] = [];
        let mode: 'ours' | 'base' | 'theirs' = 'ours';
        i += 1;
        while (i < lines.length && !lines[i].startsWith('>>>>>>>')) {
          if (lines[i].startsWith('|||||||')) {
            mode = 'base';
          } else if (lines[i].startsWith('=======')) {
            mode = 'theirs';
          } else if (mode === 'ours') {
            ours.push(lines[i]);
          } else if (mode === 'base') {
            base.push(lines[i]);
          } else {
            theirs.push(lines[i]);
          }
          i += 1;
        }
        const theirs_label = (lines[i] ?? '').replace(/^>>>>>>>\s*/, '') || 'incoming';
        blocks.push({
          id: `conflict-${blocks.length + 1}`,
          start_line,
          end_line: i + 1,
          ours_label,
          theirs_label,
          ours: ours.join('\n'),
          theirs: theirs.join('\n'),
          base: base.length > 0 ? base.join('\n') : null,
        });
      }
      i += 1;
    }

    return { path, full_content: content, blocks };
  }

  resolveConflict(path: string, resolvedContent: string, markStaged: boolean): void {
    this.pushUndo(`Resolve conflict in ${path}`);
    const entry = this.files[path];
    if (entry) {
      entry.workingContent = resolvedContent;
      if (markStaged) {
        entry.stagedContent = resolvedContent;
        entry.status = 'M';
      }
    }
    this.conflicted = this.conflicted.filter((c) => c.path !== path);
    if (markStaged && !this.staged.some((s) => s.path === path)) {
      this.staged.push({ path, status: 'M', additions: 6, deletions: 4 });
    }
    if (this.conflicted.length === 0) {
      this.repoState = 'clean';
    }
  }

  stage(req: { paths?: string[]; all?: boolean; patch?: string }): void {
    this.pushUndo('Stage files');
    if (req.patch) {
      // Simulate hunk staging by moving matching unstaged file or updating staged state
      const target = this.unstaged[0];
      if (target) {
        if (!this.staged.some((s) => s.path === target.path)) {
          this.staged.push({ ...target });
        }
        if (this.files[target.path]) {
          this.files[target.path].stagedContent = this.files[target.path].workingContent;
        }
        this.unstaged = this.unstaged.filter((u) => u.path !== target.path);
      }
      return;
    }

    const targets = req.all
      ? [...this.unstaged.map((u) => u.path), ...this.untracked.map((u) => u.path)]
      : req.paths ?? [];

    for (const p of targets) {
      const uIdx = this.unstaged.findIndex((f) => f.path === p);
      if (uIdx >= 0) {
        const [item] = this.unstaged.splice(uIdx, 1);
        if (!this.staged.some((s) => s.path === p)) this.staged.push(item);
      }
      const tIdx = this.untracked.findIndex((f) => f.path === p);
      if (tIdx >= 0) {
        const [item] = this.untracked.splice(tIdx, 1);
        this.staged.push({ ...item, status: 'A' });
      }
      if (this.files[p]) {
        this.files[p].stagedContent = this.files[p].workingContent;
      }
    }
  }

  unstage(req: { paths?: string[]; all?: boolean }): void {
    this.pushUndo('Unstage files');
    const targets = req.all ? this.staged.map((s) => s.path) : req.paths ?? [];
    for (const p of targets) {
      const idx = this.staged.findIndex((s) => s.path === p);
      if (idx >= 0) {
        const [item] = this.staged.splice(idx, 1);
        if (item.status === 'A' && !this.files[p]?.headContent) {
          this.untracked.push({ ...item, status: '?' });
        } else if (!this.unstaged.some((u) => u.path === p)) {
          this.unstaged.push(item);
        }
        if (this.files[p]) {
          this.files[p].stagedContent = this.files[p].headContent;
        }
      }
    }
  }

  discard(req: { paths?: string[]; all?: boolean }): void {
    this.pushUndo('Discard working changes');
    const targets = req.all
      ? [...this.unstaged.map((u) => u.path), ...this.untracked.map((u) => u.path)]
      : req.paths ?? [];

    for (const p of targets) {
      this.unstaged = this.unstaged.filter((u) => u.path !== p);
      this.untracked = this.untracked.filter((u) => u.path !== p);
      if (this.files[p]) {
        this.files[p].workingContent = this.files[p].stagedContent || this.files[p].headContent;
      }
    }
  }

  scanStaged(): SecretFinding[] {
    const findings: SecretFinding[] = [];
    for (const entry of this.staged) {
      const content = this.files[entry.path]?.stagedContent ?? '';
      findings.push(...scanTextForSecrets(content, entry.path));
    }
    return findings;
  }

  async commit(req: {
    summary: string;
    description?: string;
    amend?: boolean;
    sign?: boolean;
    allow_secrets?: boolean;
  }): Promise<CommitActionResponse> {
    const warnings = this.scanStaged();
    if (warnings.length > 0 && !req.allow_secrets) {
      await this.appendAudit(
        'commit.blocked',
        'secret_guard',
        this.headBranch ?? 'HEAD',
        'blocked',
        `Blocked commit with ${warnings.length} secret finding(s)`,
      );
      const err = new Error(
        `Pre-Commit Secret Guard blocked commit: ${warnings.length} secret(s) detected in staged changes.`,
      ) as Error & { secret_warnings?: SecretFinding[] };
      err.secret_warnings = warnings;
      throw err;
    }

    this.pushUndo(`Commit: ${req.summary}`);
    const newSha = Array.from(crypto.getRandomValues(new Uint8Array(20)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const shortSha = newSha.slice(0, 7);
    const prevHead = this.headSha();

    if (req.amend && this.nodes.length > 0) {
      const old = this.nodes[0];
      this.nodes[0] = {
        ...old,
        sha: newSha,
        short_sha: shortSha,
        summary: req.summary,
        body: req.description,
        author_date: new Date().toISOString(),
        gpg_status: req.sign ? 'good' : 'none',
      };
    } else {
      // Remove head badge from previous node
      this.nodes.forEach((n) => {
        n.refs = n.refs.filter((r) => !(r.kind === 'local' && r.name === this.headBranch));
      });
      const newNode: CommitNode = {
        sha: newSha,
        short_sha: shortSha,
        parents: prevHead ? [prevHead] : [],
        summary: req.summary,
        body: req.description,
        author_name: 'Bryan Tran',
        author_email: 'bryan@gittd.dev',
        author_date: new Date().toISOString(),
        gpg_status: req.sign ? 'good' : 'none',
        gpg_signer: req.sign ? 'Bryan Tran <bryan@gittd.dev>' : undefined,
        refs: this.headBranch ? [{ name: this.headBranch, kind: 'local', is_head: true }] : [],
        lane: 0,
        color_index: 0,
        ci_status: 'pending',
        edges: prevHead
          ? [{ from_lane: 0, to_lane: 0, to_sha: prevHead, color_index: 0, edge_type: 'straight' }]
          : [],
      };
      this.nodes.unshift(newNode);
    }

    if (this.headBranch) {
      const br = this.localBranches.find((b) => b.name === this.headBranch);
      if (br) {
        br.sha = newSha;
        br.ahead = (br.ahead ?? 0) + 1;
        this.ahead = br.ahead;
      }
    }

    for (const s of this.staged) {
      if (this.files[s.path]) {
        this.files[s.path].headContent = this.files[s.path].stagedContent;
      }
    }
    this.staged = [];

    await this.appendAudit('git.commit', 'user', shortSha, 'success', req.summary);
    return { sha: newSha, secret_warnings: warnings };
  }

  undo(): void {
    const snap = this.undoStack.pop();
    if (!snap) return;
    this.redoStack.push({
      nodes: structuredClone(this.nodes),
      headBranch: this.headBranch,
      headSha: this.headSha(),
      localBranches: structuredClone(this.localBranches),
      staged: structuredClone(this.staged),
      unstaged: structuredClone(this.unstaged),
      untracked: structuredClone(this.untracked),
      conflicted: structuredClone(this.conflicted),
      label: snap.label,
    });
    this.nodes = snap.nodes;
    this.headBranch = snap.headBranch;
    this.localBranches = snap.localBranches;
    this.staged = snap.staged;
    this.unstaged = snap.unstaged;
    this.untracked = snap.untracked;
    this.conflicted = snap.conflicted;
  }

  redo(): void {
    const snap = this.redoStack.pop();
    if (!snap) return;
    this.undoStack.push({
      nodes: structuredClone(this.nodes),
      headBranch: this.headBranch,
      headSha: this.headSha(),
      localBranches: structuredClone(this.localBranches),
      staged: structuredClone(this.staged),
      unstaged: structuredClone(this.unstaged),
      untracked: structuredClone(this.untracked),
      conflicted: structuredClone(this.conflicted),
      label: snap.label,
    });
    this.nodes = snap.nodes;
    this.headBranch = snap.headBranch;
    this.localBranches = snap.localBranches;
    this.staged = snap.staged;
    this.unstaged = snap.unstaged;
    this.untracked = snap.untracked;
    this.conflicted = snap.conflicted;
  }

  createBranch(name: string, startPoint?: string, checkout = true): void {
    this.pushUndo(`Create branch ${name}`);
    const targetSha = startPoint || this.headSha();
    if (!this.localBranches.some((b) => b.name === name)) {
      this.localBranches.push({ name, sha: targetSha, ahead: 0, behind: 0 });
    }
    const targetNode = this.nodes.find((n) => n.sha === targetSha || n.short_sha === targetSha);
    if (targetNode) {
      targetNode.refs.push({ name, kind: 'local', is_head: checkout });
    }
    if (checkout) {
      this.checkoutBranch(name);
    }
  }

  checkoutBranch(ref: string): void {
    this.pushUndo(`Checkout ${ref}`);
    const local = this.localBranches.find((b) => b.name === ref);
    if (local) {
      this.headBranch = local.name;
      this.isDetached = false;
      this.ahead = local.ahead ?? 0;
      this.behind = local.behind ?? 0;
    } else {
      this.headBranch = null;
      this.isDetached = true;
    }
    this.nodes.forEach((n) => {
      n.refs.forEach((r) => {
        if (r.kind === 'local') r.is_head = r.name === this.headBranch;
      });
    });
  }

  deleteBranch(name: string): void {
    this.pushUndo(`Delete branch ${name}`);
    this.localBranches = this.localBranches.filter((b) => b.name !== name);
    this.nodes.forEach((n) => {
      n.refs = n.refs.filter((r) => !(r.kind === 'local' && r.name === name));
    });
  }

  renameBranch(oldName: string, newName: string): void {
    this.pushUndo(`Rename branch ${oldName} -> ${newName}`);
    const br = this.localBranches.find((b) => b.name === oldName);
    if (br) br.name = newName;
    if (this.headBranch === oldName) this.headBranch = newName;
    this.nodes.forEach((n) => {
      n.refs.forEach((r) => {
        if (r.kind === 'local' && r.name === oldName) r.name = newName;
      });
    });
  }

  createTag(name: string, target?: string, message?: string): void {
    const sha = target || this.headSha();
    this.tags.unshift({ name, sha, message, tagger: 'Bryan Tran', date: new Date().toISOString() });
    const node = this.nodes.find((n) => n.sha === sha);
    if (node) node.refs.push({ name, kind: 'tag' });
  }

  deleteTag(name: string): void {
    this.tags = this.tags.filter((t) => t.name !== name);
    this.nodes.forEach((n) => {
      n.refs = n.refs.filter((r) => !(r.kind === 'tag' && r.name === name));
    });
  }

  stashSave(message?: string): void {
    this.pushUndo('Stash changes');
    const sha = Array.from(crypto.getRandomValues(new Uint8Array(20)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    this.stashes.unshift({
      index: 0,
      ref_name: 'stash@{0}',
      sha,
      branch: this.headBranch ?? 'HEAD',
      message: message || `WIP on ${this.headBranch ?? 'HEAD'}`,
      date: new Date().toISOString(),
    });
    this.stashes.forEach((s, i) => {
      s.index = i;
      s.ref_name = `stash@{${i}}`;
    });
    this.unstaged = [];
    this.staged = [];
  }

  stashApply(index: number, pop = false): void {
    if (pop) {
      this.stashes.splice(index, 1);
      this.stashes.forEach((s, i) => {
        s.index = i;
        s.ref_name = `stash@{${i}}`;
      });
    }
  }

  stashDrop(index: number): void {
    this.stashes.splice(index, 1);
    this.stashes.forEach((s, i) => {
      s.index = i;
      s.ref_name = `stash@{${i}}`;
    });
  }

  async pull(mode: PullMode = 'fast_forward_if_possible', remote = 'origin'): Promise<PullActionResponse> {
    const hadBehind = this.behind > 0;
    this.behind = 0;
    if (this.headBranch) {
      const br = this.localBranches.find((b) => b.name === this.headBranch);
      if (br) br.behind = 0;
    }
    const modeLabel =
      mode === 'rebase'
        ? 'Rebased onto upstream'
        : mode === 'fast_forward_only'
          ? 'Fast-forwarded (--ff-only)'
          : 'Fast-forwarded';
    const summary = hadBehind ? `${modeLabel} from ${remote}` : 'Already up to date';
    await this.appendAudit('remote.pull', 'user', remote, 'success', `${summary} (${mode})`);
    return {
      ok: true,
      fast_forwarded: hadBehind && mode !== 'rebase',
      updated: hadBehind,
      summary,
    };
  }

  async push(opts: { remote?: string; branch?: string; force_with_lease?: boolean } = {}): Promise<void> {
    const remote = opts.remote || 'origin';
    const branch = opts.branch || this.headBranch || 'main';
    if (this.behind > 0 && !opts.force_with_lease) {
      const info: PushRejectedInfo = {
        local_ref: `refs/heads/${branch}`,
        remote_ref: `refs/remotes/${remote}/${branch}`,
        remote,
        branch,
        ahead: this.ahead,
        behind: this.behind,
        can_fast_forward: this.ahead === 0,
      };
      const err = new Error(
        `'${info.local_ref}' is behind '${info.remote_ref}'. Update your branch by doing a Pull.`,
      ) as Error & { status?: number; code?: string; push_rejected?: PushRejectedInfo };
      err.status = 409;
      err.code = 'push_rejected_behind';
      err.push_rejected = info;
      throw err;
    }
    this.ahead = 0;
    this.behind = 0;
    if (this.headBranch) {
      const br = this.localBranches.find((b) => b.name === this.headBranch);
      if (br) {
        br.ahead = 0;
        br.behind = 0;
      }
    }
    await this.appendAudit(
      'remote.push',
      'user',
      `${remote}/${branch}`,
      'success',
      opts.force_with_lease ? 'Force-pushed (--force-with-lease)' : 'Pushed commits to remote',
    );
  }

  async pullAndPush(
    mode: PullMode = 'fast_forward_if_possible',
    remote = 'origin',
    branch?: string,
  ): Promise<PullAndPushResponse> {
    const pullRes = await this.pull(mode, remote);
    await this.push({ remote, branch });
    await this.appendAudit('remote.pull_and_push', 'user', remote, 'success', `Pulled (${mode}) and pushed`);
    return {
      ok: true,
      fast_forwarded: pullRes.fast_forwarded,
      updated: pullRes.updated,
      pushed: true,
      summary: `${pullRes.summary} and pushed to ${remote}`,
    };
  }

  securityStatus(): SecurityStatusResponse {
    const persisted = loadEncryptedBlob<{ salt: string; iv: string; ciphertext: string }>('vault');
    return {
      vault_initialized: this.vaultInitialized || !!persisted,
      vault_unlocked: this.vaultUnlocked,
      os_keyring_enabled: false,
      auto_lock_at: this.vaultUnlocked ? new Date(Date.now() + 15 * 60_000).toISOString() : null,
      entry_count: Object.keys(this.vaultEntries).length + this.accounts.length,
      secret_guard_enabled: true,
      gpg_signing_enabled: this.gpgSigningEnabled,
      gpg_key_id: this.gpgKeyId,
    };
  }

  async initVault(masterPassword: string): Promise<SecurityStatusResponse> {
    this.vaultPassphraseHash = await sha256Hex(masterPassword);
    this.vaultInitialized = true;
    this.vaultUnlocked = true;
    const encrypted = await encryptVaultPayload(
      masterPassword,
      JSON.stringify({ entries: this.vaultEntries, tokens: this.accountTokens }),
    );
    saveEncryptedBlob('vault', encrypted);
    await this.appendAudit('vault.init', 'user', 'webcrypto-aes-gcm', 'success', 'Initialized browser AES-256-GCM vault');
    return this.securityStatus();
  }

  async unlockVault(masterPassword: string): Promise<SecurityStatusResponse> {
    const persisted = loadEncryptedBlob<{ salt: string; iv: string; ciphertext: string }>('vault');
    if (persisted) {
      const json = await decryptVaultPayload(masterPassword, persisted);
      const parsed = JSON.parse(json) as { entries?: Record<string, string>; tokens?: Record<string, string> };
      this.vaultEntries = parsed.entries ?? {};
      this.accountTokens = parsed.tokens ?? {};
    } else if (this.vaultPassphraseHash && (await sha256Hex(masterPassword)) !== this.vaultPassphraseHash) {
      throw new Error('Invalid master passphrase');
    }
    this.vaultUnlocked = true;
    await this.appendAudit('vault.unlock', 'user', 'webcrypto-aes-gcm', 'success', 'Unlocked encrypted credential vault');
    return this.securityStatus();
  }

  async lockVault(): Promise<SecurityStatusResponse> {
    this.vaultUnlocked = false;
    await this.appendAudit('vault.lock', 'user', 'webcrypto-aes-gcm', 'success', 'Locked credential vault');
    return this.securityStatus();
  }

  async generateSshKey(name: string, comment: string): Promise<SshKeyItem> {
    const rand = Array.from(crypto.getRandomValues(new Uint8Array(16)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const key: SshKeyItem = {
      name,
      path: `~/.ssh/${name}`,
      key_type: 'ssh-ed25519',
      fingerprint: `SHA256:${rand.slice(0, 32)}`,
      public_key: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${rand} ${comment || 'gittd@local'}`,
    };
    this.sshKeys.push(key);
    await this.appendAudit('ssh.generate', 'user', name, 'success', `Generated Ed25519 key ${key.fingerprint}`);
    return key;
  }

  async auditLog(): Promise<AuditLogResponse> {
    let chain_valid = true;
    for (let i = 0; i < this.auditEntries.length; i += 1) {
      const e = this.auditEntries[i];
      const expectedPrev = i === 0 ? '0'.repeat(64) : this.auditEntries[i - 1].hash;
      if (e.prev_hash !== expectedPrev) {
        chain_valid = false;
        break;
      }
    }
    return { chain_valid, entries: [...this.auditEntries].reverse() };
  }

  async connectPat(req: {
    kind: ProviderKind;
    token: string;
    label?: string;
    base_url?: string;
  }): Promise<ProviderAccount> {
    const cleanToken = req.token.trim();
    if (!cleanToken) throw new Error('Token is required');

    // Attempt live browser verification against GitHub / GitLab APIs
    if (req.kind === 'github') {
      const apiBase = (req.base_url || 'https://api.github.com').replace(/\/+$/, '');
      const resp = await fetch(`${apiBase}/user`, {
        headers: { Authorization: `Bearer ${cleanToken}`, Accept: 'application/vnd.github+json' },
      });
      if (!resp.ok) throw new Error(`GitHub auth failed (${resp.status})`);
      const user = (await resp.json()) as { login: string; email?: string; avatar_url?: string };
      const acc: ProviderAccount = {
        id: `gh-${Date.now()}`,
        kind: 'github',
        label: req.label || `GitHub (${user.login})`,
        username: user.login,
        email: user.email,
        avatar_url: user.avatar_url,
        host: new URL(apiBase).host,
        base_url: apiBase,
        auth_method: 'pat',
        created_at: new Date().toISOString(),
      };
      this.accounts.push(acc);
      this.accountTokens[acc.id] = cleanToken;
      await this.appendAudit('provider.connect', 'user', `${acc.host}/${acc.username}`, 'success', 'Connected GitHub PAT in Web Mode');
      return acc;
    }

    if (req.kind === 'gitlab') {
      const base = (req.base_url || 'https://gitlab.com').replace(/\/+$/, '');
      const resp = await fetch(`${base}/api/v4/user`, {
        headers: { 'PRIVATE-TOKEN': cleanToken },
      });
      if (!resp.ok) throw new Error(`GitLab auth failed (${resp.status})`);
      const user = (await resp.json()) as { username: string; email?: string; avatar_url?: string };
      const acc: ProviderAccount = {
        id: `gl-${Date.now()}`,
        kind: 'gitlab',
        label: req.label || `GitLab (${user.username})`,
        username: user.username,
        email: user.email,
        avatar_url: user.avatar_url,
        host: new URL(base).host,
        base_url: base,
        auth_method: 'pat',
        created_at: new Date().toISOString(),
      };
      this.accounts.push(acc);
      this.accountTokens[acc.id] = cleanToken;
      await this.appendAudit('provider.connect', 'user', `${acc.host}/${acc.username}`, 'success', 'Connected GitLab PAT in Web Mode');
      return acc;
    }

    const acc: ProviderAccount = {
      id: `bb-${Date.now()}`,
      kind: 'bitbucket',
      label: req.label || 'Bitbucket Cloud',
      username: 'bitbucket-user',
      host: 'bitbucket.org',
      auth_method: 'pat',
      created_at: new Date().toISOString(),
    };
    this.accounts.push(acc);
    this.accountTokens[acc.id] = cleanToken;
    return acc;
  }

  async listRepos(accountId: string, search?: string): Promise<RemoteRepo[]> {
    const acc = this.accounts.find((a) => a.id === accountId);
    const token = this.accountTokens[accountId];
    if (acc && token && acc.kind === 'github') {
      const apiBase = acc.base_url || 'https://api.github.com';
      const resp = await fetch(`${apiBase}/user/repos?per_page=30&sort=updated`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      });
      if (resp.ok) {
        const rows = (await resp.json()) as Array<{
          id: number;
          name: string;
          full_name: string;
          description?: string;
          private: boolean;
          clone_url: string;
          ssh_url: string;
          html_url: string;
          default_branch: string;
          stargazers_count?: number;
          updated_at?: string;
          language?: string;
        }>;
        return rows
          .filter((r) => !search || r.full_name.toLowerCase().includes(search.toLowerCase()))
          .map((r) => ({
            id: String(r.id),
            name: r.name,
            full_name: r.full_name,
            description: r.description,
            private: r.private,
            clone_url: r.clone_url,
            ssh_url: r.ssh_url,
            html_url: r.html_url,
            default_branch: r.default_branch,
            stars: r.stargazers_count,
            updated_at: r.updated_at,
            language: r.language,
          }));
      }
    }

    if (acc && token && acc.kind === 'gitlab') {
      const base = acc.base_url || 'https://gitlab.com';
      const q = search ? `&search=${encodeURIComponent(search)}` : '';
      const resp = await fetch(`${base}/api/v4/projects?membership=true&per_page=30${q}`, {
        headers: { 'PRIVATE-TOKEN': token },
      });
      if (resp.ok) {
        const rows = (await resp.json()) as Array<{
          id: number;
          name: string;
          path_with_namespace: string;
          description?: string;
          visibility: string;
          http_url_to_repo: string;
          ssh_url_to_repo: string;
          web_url: string;
          default_branch: string;
          star_count?: number;
          last_activity_at?: string;
        }>;
        return rows.map((r) => ({
          id: String(r.id),
          name: r.name,
          full_name: r.path_with_namespace,
          description: r.description,
          private: r.visibility !== 'public',
          clone_url: r.http_url_to_repo,
          ssh_url: r.ssh_url_to_repo,
          html_url: r.web_url,
          default_branch: r.default_branch || 'main',
          stars: r.star_count,
          updated_at: r.last_activity_at,
        }));
      }
    }

    const demoRepos: RemoteRepo[] = [
      {
        id: 'repo-1',
        name: 'GitTD',
        full_name: 'DuyDev1205/GitTD',
        description: 'Fast, pure-Rust GitKraken-inspired Git client with Argon2id vault & Secret Guard',
        private: false,
        clone_url: 'https://github.com/DuyDev1205/GitTD.git',
        ssh_url: 'git@github.com:DuyDev1205/GitTD.git',
        html_url: 'https://github.com/DuyDev1205/GitTD',
        default_branch: 'main',
        stars: 128,
        updated_at: nowMinusMin(12),
        language: 'Rust',
      },
      {
        id: 'repo-2',
        name: 'gittd-spec',
        full_name: 'DuyDev1205/gittd-spec',
        description: 'Frozen REST API contract & threat model specs',
        private: true,
        clone_url: 'https://github.com/DuyDev1205/gittd-spec.git',
        ssh_url: 'git@github.com:DuyDev1205/gittd-spec.git',
        html_url: 'https://github.com/DuyDev1205/gittd-spec',
        default_branch: 'main',
        stars: 19,
        updated_at: nowMinusMin(300),
        language: 'Markdown',
      },
    ];
    return search
      ? demoRepos.filter((r) => r.full_name.toLowerCase().includes(search.toLowerCase()))
      : demoRepos;
  }

  async listPulls(accountId: string): Promise<PullRequest[]> {
    const acc = this.accounts.find((a) => a.id === accountId);
    const token = this.accountTokens[accountId];
    if (acc && token && acc.kind === 'github') {
      const apiBase = acc.base_url || 'https://api.github.com';
      const resp = await fetch(`${apiBase}/repos/DuyDev1205/GitTD/pulls?state=open`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      });
      if (resp.ok) {
        const rows = (await resp.json()) as Array<{
          id: number;
          number: number;
          title: string;
          body?: string;
          state: string;
          user?: { login: string };
          head?: { ref: string };
          base?: { ref: string };
          html_url: string;
          created_at: string;
          draft?: boolean;
        }>;
        return rows.map((p) => ({
          id: p.id,
          number: p.number,
          title: p.title,
          body: p.body,
          state: p.state,
          author: p.user?.login ?? 'unknown',
          source_branch: p.head?.ref ?? '',
          target_branch: p.base?.ref ?? 'main',
          html_url: p.html_url,
          created_at: p.created_at,
          draft: p.draft,
          ci_status: 'success',
        }));
      }
    }
    return this.demoPullRequests;
  }

  listIssues(): IssueItem[] {
    return [
      {
        id: 101,
        number: 101,
        title: 'Support interactive rebase squash/reword drag-and-drop',
        state: 'open',
        author: 'Bryan Tran',
        labels: ['enhancement', 'graph'],
        html_url: 'https://github.com/DuyDev1205/GitTD/issues/101',
        created_at: nowMinusMin(480),
      },
      {
        id: 98,
        number: 98,
        title: 'Add macOS TouchID prompt option for Argon2id vault unlock',
        state: 'open',
        author: 'Marcus Chen',
        labels: ['security', 'macos'],
        html_url: 'https://github.com/DuyDev1205/GitTD/issues/98',
        created_at: nowMinusMin(1100),
      },
    ];
  }

  listCi(): CiCheck[] {
    return [
      { id: 1, name: 'cargo test --workspace (Windows GNU)', status: 'completed', conclusion: 'success', started_at: nowMinusMin(22), completed_at: nowMinusMin(19) },
      { id: 2, name: 'npm run build (Vite + React 19)', status: 'completed', conclusion: 'success', started_at: nowMinusMin(22), completed_at: nowMinusMin(21) },
      { id: 3, name: 'cargo clippy & secret-guard self-check', status: 'completed', conclusion: 'success', started_at: nowMinusMin(20), completed_at: nowMinusMin(19) },
      { id: 4, name: 'macos-universal-dmg-smoke', status: 'in_progress', conclusion: null, started_at: nowMinusMin(5) },
    ];
  }
}

function buildUnifiedDiff(path: string, oldText: string, newText: string): DiffResponse {
  const oldLines = oldText ? oldText.split('\n') : [];
  const newLines = newText ? newText.split('\n') : [];
  const lines: DiffResponse['hunks'][number]['lines'] = [];

  let i = 0;
  let j = 0;
  let additions = 0;
  let deletions = 0;

  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      lines.push({ kind: 'context', old_line: i + 1, new_line: j + 1, content: oldLines[i] });
      i += 1;
      j += 1;
    } else if (i < oldLines.length && (j >= newLines.length || oldLines[i] !== newLines[j])) {
      // Look ahead one line for clean pairing
      const matchNew = newLines.indexOf(oldLines[i], j);
      if (matchNew !== -1 && matchNew - j <= 4) {
        while (j < matchNew) {
          lines.push({ kind: 'add', old_line: null, new_line: j + 1, content: newLines[j] });
          additions += 1;
          j += 1;
        }
      } else {
        lines.push({ kind: 'del', old_line: i + 1, new_line: null, content: oldLines[i] });
        deletions += 1;
        i += 1;
      }
    } else if (j < newLines.length) {
      lines.push({ kind: 'add', old_line: null, new_line: j + 1, content: newLines[j] });
      additions += 1;
      j += 1;
    }
  }

  const patchLines = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
    ...lines.map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.content}`),
  ];

  return {
    path,
    old_path: null,
    is_binary: false,
    additions,
    deletions,
    hunks: lines.length
      ? [
          {
            header: `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
            old_start: 1,
            old_lines: oldLines.length,
            new_start: 1,
            new_lines: newLines.length,
            patch: patchLines.join('\n'),
            lines,
          },
        ]
      : [],
  };
}

export const demoBackend = new DemoBackendState();
