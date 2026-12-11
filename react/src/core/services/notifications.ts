// Port of lib/core/services/notification_service.dart.
import type { Messaging } from 'firebase/messaging';
import { AgentMode } from '../agent/agentMode';
import { Logger } from '../system/logger';
import { Prefs } from '../system/prefs';
import { sha256Hex } from '../../shared/utils/text';
import { app, auth, loadFirestore } from './firebaseApp';
import { withGetTimeout } from '../utils/liveSource';

const COUPLE = new Set(['khentsgdz', 'clairjassen']);
export const FCM_TOKEN_STORAGE_KEY = 'fcm_device_token';
export const IOS_PWA_PUSH_HINT_KEY = 'everglow_ios_pwa_push_hint_shown_v1';
const TOKEN_STORAGE_KEY = FCM_TOKEN_STORAGE_KEY;
const DEFAULT_VAPID_KEY =
  'BL2l-ngjWKYYXNK5QKHRcLt4zUyHq-3wTgY5NO0MOcGEoI03Eh3A3Kk2us_hQdN4tXyOO4A6ldQ1T5L7DLTSrT0';

/** Returns true when the web app is running as an installed Home Screen PWA (standalone display mode). */
export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
    const nav = navigator as Navigator & { standalone?: boolean };
    return nav.standalone === true;
  } catch {
    return false;
  }
}

/**
 * Returns true on iPhone / iPad browsers when the app has NOT been added to the Home Screen yet.
 * On iOS / iPadOS, Web Push notifications are only delivered to installed Home Screen web apps.
 */
export function needsHomeScreenInstallForPush(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (isStandalonePwa()) return false;
  const ua = navigator.userAgent || '';
  const isIosDevice =
    /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return isIosDevice || typeof Notification === 'undefined';
}

export function getPushDeliveryGuidance(): {
  isStandalone: boolean;
  requiresHomeScreenInstall: boolean;
  permission: NotificationPermission | 'unsupported';
  steps: string;
} {
  const isStandalone = isStandalonePwa();
  const requiresHomeScreenInstall = needsHomeScreenInstallForPush();
  const permission: NotificationPermission | 'unsupported' =
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
  return {
    isStandalone,
    requiresHomeScreenInstall,
    permission,
    steps: 'On iPhone & iPad, tap Share in Safari → Add to Home Screen, then open Everglow from your Home Screen to receive instant chapter push alerts.',
  };
}

export function routeFromNotification(data: Record<string, string> | undefined): string | null {
  switch (data?.type) {
    case 'chat_message':
      return '/sanctuary';
    case 'mood_update':
    case 'milestone':
    case 'special_day':
    case 'special_day_upcoming':
    case 'mood_checkin':
      return '/dashboard';
    case 'watch_party_invite': {
      const roomId = data?.roomId?.trim();
      if (roomId) return `/watch-party?room=${encodeURIComponent(roomId)}`;
      return '/watch-party';
    }
    case 'starlight_drop':
      return '/starlight';
    case 'watchlist_update':
      return '/cinema';
    case 'motchi_note':
      return '/motchi';
    case 'daily_digest':
    case 'night_recap':
      return '/motchi-today';
    case 'gallery_photo':
      return '/gallery';
    case 'manga_update': {
      const slug = data?.slug?.trim();
      const chapterId = data?.chapterId?.trim();
      if (slug && chapterId) {
        return `/manga/series/${encodeURIComponent(slug)}/${encodeURIComponent(chapterId)}`;
      }
      if (slug) return `/manga/series/${encodeURIComponent(slug)}`;
      return '/manga';
    }
    default:
      return null;
  }
}

export type PushIdentity = { username: string; uid: string };
export type ForegroundNotification = {
  title: string;
  body: string;
  route: string | null;
};

class NotificationService {
  private messaging: Messaging | null = null;
  private messagingMod: typeof import('firebase/messaging') | null = null;
  private activeIdentity: PushIdentity | null = null;
  private registeredIdentity: PushIdentity | null = null;
  private registeredToken: string | null = null;
  private permissionGranted = false;
  private sessionGeneration = 0;
  private listenersStarted = false;
  private operations: Promise<void> = Promise.resolve();
  private onForeground: ((n: ForegroundNotification) => void) | null = null;

  setForegroundHandler(fn: ((n: ForegroundNotification) => void) | null): void {
    this.onForeground = fn;
  }

  private async ensureMessaging(): Promise<{ msg: Messaging; mod: typeof import('firebase/messaging') } | null> {
    if (this.messaging && this.messagingMod) return { msg: this.messaging, mod: this.messagingMod };
    if (AgentMode.demo) return null;
    try {
      const mod = await import('firebase/messaging');
      if (!(await mod.isSupported())) return null;
      this.messagingMod = mod;
      this.messaging = mod.getMessaging(app);
      return { msg: this.messaging, mod };
    } catch (e) {
      Logger.e('FCM init skipped', e);
      return null;
    }
  }

  async initialize(): Promise<void> {
    const resolved = await this.ensureMessaging();
    if (!resolved) return;
    const { msg, mod } = resolved;
    if (!this.listenersStarted) {
      this.listenersStarted = true;
      try {
        mod.onMessage(msg, (payload) => {
          if (!this.hasActiveCoupleSession) return;
          const title = payload.notification?.title ?? '';
          const body = payload.notification?.body ?? '';
          if (!title && !body) return;
          const route = routeFromNotification(payload.data);
          this.onForeground?.({ title, body, route });
        });
      } catch (e) {
        Logger.e('FCM listener setup failed', e);
      }
    }
    // Never request permission here: initialize() runs ~1.5s after load with
    // no user gesture, so browsers may auto-deny the prompt and Clair loses
    // push permanently with no in-app explanation. Permission is only asked
    // from explicit taps (Manga alerts toggle); syncAuthSession registers
    // the token once permission is already granted.
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        this.permissionGranted = true;
      }
    } catch (e) {
      Logger.e('FCM permission check failed', e);
      return;
    }
    if (this.permissionGranted && this.activeIdentity != null) {
      await this.syncAuthSession(true);
    }
  }

  private get hasActiveCoupleSession(): boolean {
    const id = this.activeIdentity;
    return id != null && auth.currentUser?.uid === id.uid;
  }

  private async verifiedIdentity(): Promise<PushIdentity | null> {
    if (AgentMode.demo) return null;
    const user = auth.currentUser;
    if (!user) return null;
    // Bound the token read like every other token path (getIdTokenBounded):
    // a hung refresh on flaky mobile data must not hold sync/unregister
    // open forever. A timeout THROWS (distinct from an authoritative null
    // identity): syncAuthSession aborts the sync on failure instead of
    // treating it as signed-out and deregistering a valid device.
    const result = await withGetTimeout(user.getIdTokenResult(), 'push identity', 5_000, true);
    const firebase = result.claims['firebase'] as Record<string, unknown> | undefined;
    const username = result.claims['username'];
    if (
      !firebase ||
      firebase['sign_in_provider'] !== 'custom' ||
      typeof username !== 'string' ||
      !COUPLE.has(username) ||
      auth.currentUser?.uid !== user.uid
    ) {
      return null;
    }
    return { username, uid: user.uid };
  }

  private isCurrent(generation: number, id: PushIdentity): boolean {
    return (
      generation === this.sessionGeneration &&
      this.activeIdentity?.uid === id.uid &&
      this.activeIdentity?.username === id.username &&
      auth.currentUser?.uid === id.uid
    );
  }

  private enqueue(op: () => Promise<void>): Promise<void> {
    const next = this.operations.then(op);
    this.operations = next.catch((e) => {
      Logger.e('FCM token operation failed', e);
    });
    return next;
  }

  private async getFcmToken(): Promise<string | null> {
    const resolved = await this.ensureMessaging();
    if (!resolved) return null;
    const { msg, mod } = resolved;
    const vapidKey = (import.meta.env.VITE_FCM_VAPID_KEY as string | undefined) || DEFAULT_VAPID_KEY;
    // serviceWorker.ready never rejects and never resolves if registration
    // failed or is stuck installing — awaiting it bare wedged the whole
    // serialized token queue (including logout unregister). Race it against
    // a timeout and proceed without an explicit registration if it stalls.
    let swReg: ServiceWorkerRegistration | undefined;
    if ('serviceWorker' in navigator) {
      swReg = await Promise.race([
        navigator.serviceWorker.ready.catch(() => undefined),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 3000)),
      ]);
      if (!swReg) {
        Logger.w('FCM: service worker not ready in 3s; fetching token without explicit registration');
      }
    }
    try {
      const token = await Promise.race([
        mod.getToken(msg, {
          vapidKey,
          ...(swReg ? { serviceWorkerRegistration: swReg } : {}),
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
      ]);
      return token || null;
    } catch (e) {
      Logger.e('FCM getToken failed', e);
      return null;
    }
  }

  private async deviceDoc(username: string, token: string) {
    const [{ db, fs }, hash] = await Promise.all([loadFirestore(), sha256Hex(token)]);
    return { ref: fs.doc(db, 'fcm_tokens', username, 'devices', hash), fs };
  }

  private async writeToken(id: PushIdentity, token: string): Promise<void> {
    const { ref, fs } = await this.deviceDoc(id.username, token);
    // Bounded: an unbounded write wedges the serialised enqueue chain forever,
    // including logout unregister. The underlying write may still land after
    // we give up; the next sync/refresh rewrites it idempotently.
    await withGetTimeout(
      fs.setDoc(
        ref,
        {
          token,
          uid: id.uid,
          updatedAt: fs.serverTimestamp(),
          platform: 'TargetPlatform.web',
        },
        { merge: true },
      ),
      'FCM token write',
      15_000,
      true,
    );
  }

  private async removeToken(username: string, token: string): Promise<void> {
    const { ref, fs } = await this.deviceDoc(username, token);
    await withGetTimeout(fs.deleteDoc(ref), 'FCM token delete', 15_000, true);
  }

  private async registerToken(id: PushIdentity, token: string, generation: number): Promise<void> {
    if (
      this.registeredIdentity &&
      this.registeredToken &&
      (this.registeredIdentity.username !== id.username || this.registeredToken !== token)
    ) {
      await this.removeToken(this.registeredIdentity.username, this.registeredToken);
      this.registeredIdentity = null;
      this.registeredToken = null;
    }
    if (!this.isCurrent(generation, id)) return;
    Prefs.set(TOKEN_STORAGE_KEY, token);
    await this.writeToken(id, token);
    if (!this.isCurrent(generation, id)) return;
    this.registeredIdentity = id;
    this.registeredToken = token;
  }

  private async removeRegisteredDevice(fallback: PushIdentity | null): Promise<void> {
    const id = this.registeredIdentity ?? fallback;
    if (!id) return;
    const token = this.registeredToken ?? Prefs.getString(TOKEN_STORAGE_KEY);
    if (!token) return;
    await this.removeToken(id.username, token);
    if (this.registeredIdentity?.username === id.username && this.registeredToken === token) {
      this.registeredIdentity = null;
      this.registeredToken = null;
    }
  }

  /**
   * Ask for notification permission from an explicit user tap, then register
   * the token. Returns the resulting permission ('granted' | 'denied' |
   * 'default' | 'unsupported'). Never call this automatically on load.
   */
  async requestPermissionFromUser(): Promise<NotificationPermission | 'unsupported'> {
    let permission: NotificationPermission | 'unsupported' = 'unsupported';
    try {
      if (typeof Notification !== 'undefined') {
        permission = Notification.permission;
        if (permission === 'default') {
          permission = await Notification.requestPermission();
        }
        this.permissionGranted = permission === 'granted';
      }
    } catch (e) {
      Logger.e('FCM requestPermissionFromUser failed', e);
    }
    if (this.permissionGranted && this.activeIdentity != null) {
      await this.syncAuthSession(true);
    }
    return permission;
  }

  async syncAuthSession(enabled: boolean): Promise<void> {
    const generation = ++this.sessionGeneration;
    let identity: PushIdentity | null = null;
    try {
      if (enabled) identity = await this.verifiedIdentity();
    } catch (e) {
      // Identity unknown (timeout/stuck read), NOT signed-out: abort the
      // sync, keep activeIdentity/registration, retry on the next sync.
      Logger.e('FCM auth identity check failed; keeping prior registration', e);
      if (generation === this.sessionGeneration) return;
      return;
    }
    if (generation !== this.sessionGeneration) return;

    const previous = this.activeIdentity;
    this.activeIdentity = identity;
    try {
      await this.enqueue(async () => {
        if (!identity) {
          await this.removeRegisteredDevice(previous);
          return;
        }
        if (this.registeredIdentity && this.registeredIdentity.username !== identity.username) {
          await this.removeRegisteredDevice(this.registeredIdentity);
        }
        if (!this.isCurrent(generation, identity) || !this.permissionGranted) return;
        const token = await this.getFcmToken();
        if (!token || !this.isCurrent(generation, identity)) return;
        await this.registerToken(identity, token, generation);
      });
    } catch (e) {
      Logger.e('FCM device registration failed', e);
    }
  }

  async unregisterForLogout(): Promise<void> {
    this.sessionGeneration++;
    const previous = this.activeIdentity;
    this.activeIdentity = null;
    await this.enqueue(async () => {
      // verifiedIdentity may throw on a stuck token read: fall back to the
      // in-memory identity (or none) instead of wedging the logout queue.
      const id =
        this.registeredIdentity ??
        previous ??
        (await this.verifiedIdentity().catch(() => null));
      const token = id ? (this.registeredToken ?? Prefs.getString(TOKEN_STORAGE_KEY)) : null;
      if (id && token) {
        await this.removeToken(id.username, token);
        const resolved = await this.ensureMessaging();
        if (resolved) await resolved.mod.deleteToken(resolved.msg).catch(() => {});
        Prefs.remove(TOKEN_STORAGE_KEY);
      }
      this.registeredIdentity = null;
      this.registeredToken = null;
    });
  }
}

export const notificationService = new NotificationService();
