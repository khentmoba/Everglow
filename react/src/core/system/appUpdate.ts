// Port of lib/core/system/app_update_service.dart.
import { useSyncExternalStore } from 'react';
import { NetworkQualityService } from '../network/networkQuality';
import { fetchBounded } from '../utils/abortTimeout';
import { Logger } from './logger';

export type LiveBuild = { build: string; core?: string | null };

declare global {
  interface Window {
    __EVERGLOW_BUILD__?: unknown;
  }
}

/** The build stamp baked into the served index.html — the bundle actually running, unlike the first version.json poll. */
function embeddedBuild(): string | null {
  try {
    const v = typeof window !== 'undefined' ? window.__EVERGLOW_BUILD__ : null;
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

const POLL_INTERVAL_MS = 15 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const WARM_TIMEOUT_MS = 150_000;

class AppUpdateService {
  private started = false;
  private checking = false;
  private checkQueued = false;
  private warming = false;
  private ready = false;
  private applied = false;
  private bootBuild: string | null = null;
  private latestBuild: string | null = null;
  private latestCore: string | null = null;
  private warmedBuild: string | null = null;
  private warmFailures = new Map<string, number>();
  private dismissedBuild: string | null = null;
  private pollTimer: number | null = null;
  private cleanupListeners: (() => void) | null = null;
  private listeners = new Set<() => void>();
  private version = 0;

  get updateAvailable(): boolean {
    return this.ready && !this.isDismissed && !this.applied;
  }

  get isDismissed(): boolean {
    return this.dismissedBuild != null && this.dismissedBuild === this.latestBuild;
  }

  get currentLatestBuild(): string | null {
    return this.latestBuild;
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getVersion = () => this.version;

  private notify() {
    this.version++;
    for (const l of this.listeners) l();
  }

  start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void this.checkNow();
      }
    };
    const onOnline = () => void this.checkNow();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    this.cleanupListeners = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
    void this.checkNow();
    this.pollTimer = window.setInterval(() => {
      if (!document.hidden) void this.checkNow();
    }, POLL_INTERVAL_MS);
  }

  async checkNow(): Promise<void> {
    if (this.applied || !navigator.onLine) return;
    if (this.checking) {
      this.checkQueued = true;
      return;
    }
    do {
      this.checkQueued = false;
      this.checking = true;
      try {
        const live = await this.fetchLiveBuild();
        await this.noteLiveBuild(live?.build ?? null, live?.core ?? null);
      } finally {
        this.checking = false;
      }
    } while (this.checkQueued && !this.applied && navigator.onLine);
  }

  async fetchLiveBuild(): Promise<LiveBuild | null> {
    if (!navigator.onLine) return null;
    try {
      const res = await fetchBounded(`/version.json?t=${Date.now()}`, { cache: 'no-store' }, FETCH_TIMEOUT_MS);
      if (!res.ok) return null;
      const body = (await res.json()) as Record<string, unknown>;
      const build = typeof body.build === 'string' && body.build ? body.build : null;
      if (!build) return null;
      const core = typeof body.core === 'string' && body.core ? body.core : null;
      return { build, core };
    } catch {
      return null;
    }
  }

  async noteLiveBuild(build: string | null, core?: string | null): Promise<void> {
    if (!build || this.applied) return;
    this.bootBuild ??= embeddedBuild();
    if (build === this.latestBuild) {
      if (build === this.bootBuild || this.warming) return;
      if (this.warmedBuild === build) {
        if (!this.ready && !this.checkQueued) {
          this.ready = true;
          this.notify();
        }
        return;
      }
      if (!this.ready) {
        // Repeatedly failing pre-warms must not loop forever: prompt
        // unwarmed (apply fetches on tap, like the slow-connection path).
        if ((this.warmFailures.get(build) ?? 0) >= 2) {
          this.ready = true;
          this.notify();
          return;
        }
        this.latestCore = core ?? null;
        await this.warmAndReady(core);
      }
      return;
    }
    this.latestBuild = build;
    this.latestCore = core ?? null;
    if (build === this.bootBuild) {
      this.ready = false;
      this.notify();
    } else {
      await this.warmAndReady(core);
    }
  }

  private async warmAndReady(core?: string | null): Promise<void> {
    if (this.warming || this.applied) return;
    this.ready = false;
    this.warming = true;
    this.notify();
    let readyBuild: string | null = null;
    let warmed = false;
    try {
      let targetBuild = this.latestBuild;
      let targetCore = core ?? null;
      while (!this.applied && targetBuild != null && targetBuild !== this.bootBuild) {
        warmed = false;
        // Skip the unprompted full-bundle pre-warm on slow/save-data
        // connections: prompt without warming (the apply fetch still runs
        // when the user taps Update).
        if (targetCore && NetworkQualityService.isSlowConnection) {
          warmed = true;
        } else if (targetCore) {
          try {
            const res = await fetch(targetCore, { signal: AbortSignal.timeout(WARM_TIMEOUT_MS) });
            warmed = res.ok;
            // The SW already cached its clone; don't leave this body dangling.
            await res.body?.cancel().catch(() => {});
          } catch {
            warmed = false;
          }
        } else {
          warmed = true;
        }
        readyBuild = warmed ? targetBuild : null;
        if (warmed) this.warmedBuild = targetBuild;
        if (this.latestBuild === targetBuild) break;
        targetBuild = this.latestBuild;
        targetCore = this.latestCore;
      }
    } finally {
      this.warming = false;
    }
    if (this.applied) return;
    if (
      readyBuild != null &&
      readyBuild === this.latestBuild &&
      this.latestBuild !== this.bootBuild &&
      !this.checkQueued
    ) {
      this.ready = true;
      this.warmFailures.delete(this.latestBuild);
      Logger.i(`Everglow update ready (${this.latestBuild}, pre-warmed: ${warmed})`);
    } else if (!this.ready && this.latestBuild && this.latestBuild !== this.bootBuild) {
      const failures = (this.warmFailures.get(this.latestBuild) ?? 0) + 1;
      this.warmFailures.set(this.latestBuild, failures);
      if (failures >= 2) {
        // Stop re-downloading/pre-warming every poll: offer the update
        // unwarmed so the user can still apply it (apply fetches on tap).
        this.ready = true;
        Logger.w(`Everglow update pre-warm failed ${failures}x for ${this.latestBuild}; prompting unwarmed`);
      }
    }
    this.notify();
  }

  applyNow = (): void => {
    if (this.applied) return;
    this.applied = true;
    if (this.pollTimer != null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.notify();
    window.location.reload();
  };

  dismiss = (): void => {
    this.dismissedBuild = this.latestBuild;
    this.notify();
  };

  dispose(): void {
    if (this.pollTimer != null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.cleanupListeners?.();
    this.cleanupListeners = null;
  }
}

export const appUpdateService = new AppUpdateService();

export function useAppUpdate(): AppUpdateService {
  useSyncExternalStore(appUpdateService.subscribe, appUpdateService.getVersion);
  return appUpdateService;
}
