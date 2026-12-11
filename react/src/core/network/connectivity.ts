import { ValueNotifier } from '../system/store';
import { fetchBounded } from '../utils/abortTimeout';

class ConnectivityServiceImpl {
  readonly isOnlineNotifier = new ValueNotifier<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  );
  private initialized = false;
  private onOnline = () => {
    this.isOnlineNotifier.value = true;
  };
  private onOffline = () => {
    this.isOnlineNotifier.value = false;
  };

  get isOnline(): boolean {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    return this.isOnlineNotifier.value;
  }

  init(): void {
    if (this.initialized || typeof window === 'undefined') return;
    this.initialized = true;
    this.isOnlineNotifier.value = navigator.onLine !== false;
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
  }

  async checkConnectivity(): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.isOnlineNotifier.value = false;
      return false;
    }
    try {
      // Probe a file guaranteed in dist (regression guards require
      // version.json) instead of /favicon.ico, which does not ship and only
      // answered 200 via the SPA catch-all. Any non-5xx means the host
      // responded; fetchBounded splits header/body timeouts so a slow body
      // never reads as offline.
      const resp = await fetchBounded('/version.json', { method: 'HEAD', cache: 'no-store' }, 4000);
      const ok = resp.status < 500;
      this.isOnlineNotifier.value = ok;
      return ok;
    } catch {
      this.isOnlineNotifier.value = false;
      return false;
    }
  }
}

export const ConnectivityService = new ConnectivityServiceImpl();
