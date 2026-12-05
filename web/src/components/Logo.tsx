import type { ProviderKind } from '../types/api';

export function GitTdLogo({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0"
      aria-label="Git TD Logo"
    >
      <defs>
        <linearGradient id="gittd-grad" x1="12" y1="10" x2="54" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#10b981" />
          <stop offset="55%" stopColor="#06b6d4" />
          <stop offset="100%" stopColor="#8b5cf6" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill="var(--bg-card)" stroke="var(--border-strong)" strokeWidth="2.5" />
      <path d="M21 15v34" stroke="url(#gittd-grad)" strokeWidth="5" strokeLinecap="round" />
      <path d="M21 34C21 23 43 27 43 16" stroke="#8b5cf6" strokeWidth="4.6" strokeLinecap="round" />
      <path d="M21 34C21 44 43 40 43 48" stroke="#f59e0b" strokeWidth="4.6" strokeLinecap="round" />
      <circle cx="21" cy="15" r="5" fill="#06b6d4" stroke="var(--bg-canvas)" strokeWidth="2" />
      <circle cx="21" cy="49" r="5" fill="#10b981" stroke="var(--bg-canvas)" strokeWidth="2" />
      <circle cx="43" cy="16" r="5" fill="#8b5cf6" stroke="var(--bg-canvas)" strokeWidth="2" />
      <circle cx="43" cy="48" r="5" fill="#f59e0b" stroke="var(--bg-canvas)" strokeWidth="2" />
    </svg>
  );
}

export function ProviderGlyph({ kind, className = 'w-3.5 h-3.5' }: { kind: ProviderKind | 'generic'; className?: string }) {
  if (kind === 'github') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
        <path d="M12 .5C5.37.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.2 11.38.6.11.82-.26.82-.58v-2.05c-3.34.73-4.04-1.61-4.04-1.61-.55-1.38-1.33-1.75-1.33-1.75-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5 1 .11-.78.42-1.3.76-1.6-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.13-.3-.54-1.52.12-3.17 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.65.25 2.87.12 3.17.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.49 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.7.82.58A12.01 12.01 0 0 0 24 12.5C24 5.87 18.63.5 12 .5z" />
      </svg>
    );
  }
  if (kind === 'gitlab') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={`${className} text-orange-400`} aria-hidden="true">
        <path d="M22.65 14.39L12 22.13 1.35 14.39a.84.84 0 0 1-.3-.94l1.22-3.78 2.44-7.51A.42.42 0 0 1 4.82 2a.43.43 0 0 1 .58 0 .42.42 0 0 1 .11.18l2.44 7.49h8.1l2.44-7.51A.42.42 0 0 1 18.6 2a.43.43 0 0 1 .58 0 .42.42 0 0 1 .11.18l2.44 7.51L23 13.45a.84.84 0 0 1-.35.94z" />
      </svg>
    );
  }
  if (kind === 'bitbucket') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={`${className} text-sky-400`} aria-hidden="true">
        <path d="M2.65 3C2.1 3 1.67 3.49 1.76 4.03l2.7 16.36c.08.47.49.81.97.81h13.38c.36 0 .67-.26.73-.62L22.24 4.03C22.33 3.49 21.9 3 21.35 3H2.65zm11.2 11.75H10.2l-.98-5.12h5.58l-.95 5.12z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </svg>
  );
}
