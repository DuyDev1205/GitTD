import type { SecretFinding } from '../types/api';

const STORAGE_PREFIX = 'gittd_vault_v1:';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function deriveAesKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations: 150_000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptVaultPayload(
  passphrase: string,
  plaintextJson: string,
): Promise<{ salt: string; iv: string; ciphertext: string }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt);
  const encoded = new TextEncoder().encode(plaintextJson);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(encoded),
  );
  return {
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptVaultPayload(
  passphrase: string,
  payload: { salt: string; iv: string; ciphertext: string },
): Promise<string> {
  const salt = fromBase64(payload.salt);
  const iv = fromBase64(payload.iv);
  const ciphertext = fromBase64(payload.ciphertext);
  const key = await deriveAesKey(passphrase, salt);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(ciphertext),
  );
  return new TextDecoder().decode(decrypted);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function saveEncryptedBlob(key: string, data: unknown): void {
  localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(data));
}

export function loadEncryptedBlob<T>(key: string): T | null {
  const raw = localStorage.getItem(`${STORAGE_PREFIX}${key}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function redactSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 8) return '••••••••';
  const head = trimmed.slice(0, 6);
  const tail = trimmed.slice(-4);
  return `${head}••••${tail}`;
}

interface SecretRule {
  id: string;
  severity: 'critical' | 'high' | 'medium';
  description: string;
  regex: RegExp;
}

const SECRET_RULES: SecretRule[] = [
  {
    id: 'github-pat',
    severity: 'critical',
    description: 'GitHub Personal Access Token',
    regex: /\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|ghu_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,})\b/g,
  },
  {
    id: 'gitlab-pat',
    severity: 'critical',
    description: 'GitLab Personal Access Token',
    regex: /\b(glpat-[A-Za-z0-9_-]{18,})\b/g,
  },
  {
    id: 'aws-access-key',
    severity: 'critical',
    description: 'AWS Access Key ID',
    regex: /\b(AKIA[0-9A-Z]{16})\b/g,
  },
  {
    id: 'private-key-pem',
    severity: 'critical',
    description: 'PEM Private Key Header',
    regex: /(-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----)/g,
  },
  {
    id: 'stripe-live-key',
    severity: 'critical',
    description: 'Stripe Live Secret Key',
    regex: /\b([sr]k_live_[0-9A-Za-z]{16,})\b/g,
  },
  {
    id: 'slack-token',
    severity: 'high',
    description: 'Slack API Token',
    regex: /\b(xox[baprs]-[0-9A-Za-z-]{10,})\b/g,
  },
  {
    id: 'openai-key',
    severity: 'high',
    description: 'OpenAI API Key',
    regex: /\b(sk-(?:proj-)?[A-Za-z0-9_-]{20,})\b/g,
  },
  {
    id: 'google-api-key',
    severity: 'high',
    description: 'Google API Key',
    regex: /\b(AIza[0-9A-Za-z_-]{30,})\b/g,
  },
  {
    id: 'jwt-token',
    severity: 'medium',
    description: 'JSON Web Token (JWT)',
    regex: /\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
  },
  {
    id: 'db-connection-uri',
    severity: 'high',
    description: 'Database URL with Embedded Credentials',
    regex: /\b((?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s]+:[^@\s]{4,}@[^\s]+)/gi,
  },
];

export function scanTextForSecrets(text: string, path?: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = text.split(/\r?\n/);

  lines.forEach((lineText, idx) => {
    for (const rule of SECRET_RULES) {
      rule.regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = rule.regex.exec(lineText)) !== null) {
        const raw = match[1] ?? match[0];
        findings.push({
          rule_id: rule.id,
          severity: rule.severity,
          path,
          line: idx + 1,
          preview: redactSecret(raw),
          description: rule.description,
        });
      }
    }
  });

  return findings;
}
