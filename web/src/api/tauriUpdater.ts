export type TauriUpdateEvent =
  | { event: 'Started'; data?: { contentLength?: number } }
  | { event: 'Progress'; data?: { chunkLength?: number } }
  | { event: 'Finished' };

export interface TauriUpdateHandle {
  version: string;
  currentVersion?: string;
  body?: string;
  date?: string;
  downloadAndInstall: (onEvent?: (ev: TauriUpdateEvent) => void) => Promise<void>;
}

export interface TauriUpdateProgress {
  phase: 'downloading' | 'installing' | 'relaunching';
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
}

interface TauriGlobal {
  updater?: {
    check: () => Promise<TauriUpdateHandle | null>;
  };
  process?: {
    relaunch: () => Promise<void>;
  };
}

declare global {
  interface Window {
    __TAURI__?: TauriGlobal;
  }
}

export function hasTauriUpdater(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI__?.updater?.check);
}

export async function checkNativeTauriUpdate(): Promise<TauriUpdateHandle | null> {
  const check = window.__TAURI__?.updater?.check;
  if (!check) return null;
  const handle = await check();
  return handle ?? null;
}

export async function installNativeTauriUpdate(
  handle: TauriUpdateHandle,
  onProgress?: (progress: TauriUpdateProgress) => void,
): Promise<void> {
  let totalBytes = 0;
  let downloadedBytes = 0;

  onProgress?.({
    phase: 'downloading',
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
  });

  await handle.downloadAndInstall((ev) => {
    if (ev.event === 'Started') {
      totalBytes = ev.data?.contentLength ?? 0;
      onProgress?.({
        phase: 'downloading',
        percent: 0,
        downloadedBytes,
        totalBytes,
      });
    } else if (ev.event === 'Progress') {
      downloadedBytes += ev.data?.chunkLength ?? 0;
      const percent =
        totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
      onProgress?.({
        phase: 'downloading',
        percent,
        downloadedBytes,
        totalBytes,
      });
    } else if (ev.event === 'Finished') {
      onProgress?.({
        phase: 'installing',
        percent: 100,
        downloadedBytes,
        totalBytes,
      });
    }
  });

  onProgress?.({
    phase: 'relaunching',
    percent: 100,
    downloadedBytes,
    totalBytes,
  });

  await window.__TAURI__?.process?.relaunch?.();
}
