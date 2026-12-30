// Port of lib/core/services/auth_service.dart, including XP setup,
// letterbox seeding, push-notification sync, partner lookup, and logout
// cleanup (syncUserDoc, resolvePartnerInfo, logout below).
import type { User } from 'firebase/auth';
import type { DocumentData } from 'firebase/firestore';
import { useSyncExternalStore } from 'react';
import { AgentMode } from '../agent/agentMode';
import { RouteMemory } from '../router/routeMemory';
import { setCachedMediaToken } from '../utils/mediaToken';
import { setOptimisticAuthPending } from './optimisticAuth';
import { resetLogoutGeneration } from '../utils/boundedCache';
import { clearInstantSnapshots } from '../utils/liveSource';
import { fetchBounded, getIdTokenBounded } from '../utils/abortTimeout';
import { withGetTimeout } from '../utils/liveSource';
import { Logger } from '../system/logger';
import { Prefs } from '../system/prefs';
import { sha256Hex } from '../../shared/utils/text';

let firebaseAuthPromise: Promise<typeof import('./firebaseAuthApi')> | null = null;
function loadFirebaseAuth() {
  if (!firebaseAuthPromise) {
    firebaseAuthPromise = import('./firebaseAuthApi').catch((e: unknown) => {
      firebaseAuthPromise = null;
      throw e;
    });
  }
  return firebaseAuthPromise;
}

export class PasscodeConnectionError extends Error {}

export class AccountAuthError extends Error {
  readonly code: 'invalid' | 'pending' | 'rejected' | 'conflict' | 'rate_limited' | 'connection';
  constructor(
    message: string,
    code: 'invalid' | 'pending' | 'rejected' | 'conflict' | 'rate_limited' | 'connection' = 'invalid',
  ) {
    super(message);
    this.code = code;
  }
}

export function displayNameFor(username: string | null | undefined): string {
  if (!username) return 'Guest';
  if (username === 'khentsgdz') return 'Khent';
  if (username === 'clairjassen') return 'Clair';
  return username;
}

function functionUrls(endpoint: string): string[] {
  const host = window.location.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0';
  const isProdOrigin = window.location.origin === 'https://everglow-1c6db.web.app';
  return [
    ...(isLocal ? [] : [`/api/${endpoint}`]),
    `https://us-central1-everglow-1c6db.cloudfunctions.net/${endpoint}`,
    ...(isProdOrigin ? [] : [`https://everglow-1c6db.web.app/api/${endpoint}`]),
  ];
}

type OfflineVerifier = { v?: number; username: string; salt: string; digest: string; savedAt?: number };

const COUPLE = new Set(['khentsgdz', 'clairjassen']);
const PBKDF2_ITERATIONS = 310_000;

async function pbkdf2Hex(username: string, salt: string, passcode: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(`${username}:${passcode}`), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256,
  );
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

class AuthService {
  user: User | null = null;
  currentUser: string | null = null;
  lastAuthError: string | null = null;
  isSessionLoaded = false;
  hasResolvedAuthState = false;
  isAgentSession = false;
  isOfflineMode = false;
  partnerUid: string | null = null;
  private partnerNameResolved: string | null = null;
  private offlineVerifier: OfflineVerifier | null = null;
  private hasSyncedUserDoc = false;
  private userDocSyncRetries = 0;
  isResolvingPartner = false;
  private listeners = new Set<() => void>();
  private version = 0;
  private authReadyPromise: Promise<void> | null = null;
  private authListenerAttached = false;

  constructor() {
    this.loadSession();
    if (this.currentUser != null && !AgentMode.isActive.value) {
      void this.ensureFirebaseAuth();
    }
  }

  private ensureFirebaseAuth(): Promise<typeof import('./firebaseAuthApi')> {
    const task = loadFirebaseAuth();
    if (!this.authReadyPromise) {
      this.authReadyPromise = task
        .then(async ({ auth, onAuthStateChanged, onIdTokenChanged, signOut }) => {
          if (!this.authListenerAttached) {
            this.authListenerAttached = true;
            try {
              onIdTokenChanged(auth, (user) => {
                if (user) {
                  // Bounded refresh; on failure keep the previous cached token
                  // (still valid for a while) instead of clearing to null,
                  // which made the media proxies reject every image with 401.
                  void getIdTokenBounded(user, 15_000).then((token) => {
                    // Account switch/sign-out during the await: the late
                    // token belongs to the previous user and must not
                    // overwrite the current session's (or resurrect one
                    // after sign-out cleared it).
                    if (auth.currentUser?.uid !== user.uid) return;
                    if (token) setCachedMediaToken(token);
                    else Logger.w('[AuthService] media-token refresh timed out/failed, keeping previous token');
                  });
                } else {
                  setCachedMediaToken(null);
                }
              });
              onAuthStateChanged(auth, (user) => {
                this.user = user;
                this.hasResolvedAuthState = true;
                this.hasSyncedUserDoc = false;
                this.userDocSyncRetries = 0;
                // Anonymous tokens fail proxyTmdb and Firestore rules for every
                // profile; auto-login must not enter /cinema on one.
                if (user?.isAnonymous) {
                  Logger.e(`[AuthService] clearing anonymous session for ${this.currentUser ?? 'signed-out'} profile — real login required`);
                  void import('./notifications')
                    .then(({ notificationService }) => notificationService.syncAuthSession(false))
                    .catch((e) => Logger.e('[AuthService] FCM session clear after anonymous cleanup failed (bg)', e));
                  void withGetTimeout(signOut(auth), 'auth anonymous-session signOut', 15_000, true).catch((e) =>
                    Logger.e('[AuthService] anonymous-session signOut failed', e),
                  );
                } else if (user && this.currentUser != null) {
                  void this.syncUserDoc();
                } else if (Prefs.getString('fcm_device_token')) {
                  void import('./notifications')
                    .then(({ notificationService }) => notificationService.syncAuthSession(false))
                    .catch((e) => Logger.e('[AuthService] FCM session clear after sign-out failed (bg)', e));
                }
                this.notify();
              });
            } catch (e) {
              this.authListenerAttached = false;
              throw e;
            }
          }
          await auth.authStateReady().catch(() => {});
          this.user = auth.currentUser;
          this.hasResolvedAuthState = true;
          this.notify();
        })
        .catch((e) => {
          Logger.e('[AuthService] Firebase Auth init failed; next ensureFirebaseAuth() call will retry', e);
          if (!this.authListenerAttached) {
            this.authReadyPromise = null;
          }
          this.hasResolvedAuthState = true;
          this.notify();
        });
    }
    return task;
  }

  get isCoupleUser(): boolean {
    return this.currentUser != null && COUPLE.has(this.currentUser);
  }

  get isCinemaOnlyUser(): boolean {
    return this.currentUser != null && !COUPLE.has(this.currentUser);
  }

  get isAnonymousSession(): boolean {
    return !this.isAgentSession && this.user?.isAnonymous === true;
  }

  get hasActiveSession(): boolean {
    if (this.isAgentSession || this.isOfflineMode) return true;
    if (this.user == null || this.user.isAnonymous) return false;
    return true;
  }

  async refreshMediaToken(): Promise<string | null> {
    if (this.isAgentSession || AgentMode.isActive.value) return null;
    try {
      const { auth } = await this.ensureFirebaseAuth();
      const user = auth.currentUser;
      if (!user) return null;
      const token = await withGetTimeout(
        user.getIdToken(true),
        'auth media token refresh',
        15_000,
        true,
      );
      if (auth.currentUser?.uid !== user.uid) return null;
      if (token) setCachedMediaToken(token);
      return token || null;
    } catch (e) {
      Logger.w(`[AuthService] media token refresh failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  async waitForAuthReady(timeoutMs = 2500): Promise<void> {
    if (this.isAgentSession || this.isOfflineMode || this.hasResolvedAuthState) return;
    void this.ensureFirebaseAuth();
    await Promise.race([
      this.authReadyPromise!,
      new Promise<void>((resolve) => {
        setTimeout(resolve, timeoutMs);
      }),
    ]);
  }

  get hasOfflineRememberedCode(): boolean {
    return (
      this.isCoupleUser &&
      this.offlineVerifier?.username === this.currentUser &&
      !this.offlineVerifierExpired(this.offlineVerifier)
    );
  }

  get uid(): string | null {
    return this.isAgentSession ? `agent_${this.currentUser}_uid` : (this.user?.uid ?? null);
  }

  get isReady(): boolean {
    return this.currentUser != null && ((this.user != null && !this.user.isAnonymous) || this.isOfflineMode);
  }

  get hasOptimisticSession(): boolean {
    return !this.hasResolvedAuthState && this.currentUser != null && !this.isAgentSession;
  }

  get partnerName(): string {
    return this.partnerNameResolved ?? 'Partner';
  }

  get partnerUsername(): string | null {
    if (this.currentUser === 'clairjassen') return 'khentsgdz';
    if (this.currentUser === 'khentsgdz') return 'clairjassen';
    return null;
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getVersion = () => this.version;

  private notify() {
    setOptimisticAuthPending(this.hasOptimisticSession);
    this.version++;
    for (const l of this.listeners) l();
  }

  private loadSession() {
    if (this.isAgentSession) return;
    this.currentUser = Prefs.getString('current_user_name');
    const saved = Prefs.get('offline_passcode_verifier');
    if (saved) {
      try {
        this.offlineVerifier = (typeof saved === 'string' ? JSON.parse(saved) : saved) as OfflineVerifier;
      } catch (e) {
        Logger.e('Failed to read offline verifier', e);
      }
    }
    if (this.currentUser) Logger.i(`Restored session for: ${this.currentUser}`);
    // The offline verifier is a 4-digit PIN digest sitting in localStorage:
    // anyone with device/storage access can brute-force its 10k candidates
    // offline (the 5-fail wipe only counts UI attempts). Bound that window:
    // a verifier older than 7 days (or with no stamp — pre-expiry saves) is
    // dropped on load, forcing one online login to mint a fresh one.
    if (this.offlineVerifier && this.offlineVerifierExpired(this.offlineVerifier)) {
      Logger.w('[AuthService] offline verifier expired/invalid — forcing online login');
      this.offlineVerifier = null;
      Prefs.remove('offline_passcode_verifier');
    }
    this.isSessionLoaded = true;
    this.notify();
  }

  enableAgentSession(profile = 'khentsgdz') {
    if (!AgentMode.canActivate) return;
    if (this.isAgentSession && this.currentUser === profile) return;
    this.isAgentSession = true;
    this.hasResolvedAuthState = true;
    this.currentUser = profile;
    resetLogoutGeneration();
    this.isOfflineMode = true;
    this.isSessionLoaded = true;
    this.lastAuthError = null;
    if (!COUPLE.has(profile)) {
      this.partnerUid = null;
      this.partnerNameResolved = null;
    } else {
      this.partnerUid = 'agent_demo_partner_uid';
      this.partnerNameResolved = profile === 'khentsgdz' ? 'Clair' : 'Khent';
    }
    Logger.i(`[AuthService] Agent session enabled as ${profile}`);
    this.notify();
  }

  /**
   * Drop the previous profile's instant snapshots + cached media token when
   * signing in as a different uid without logging out first. Server rules
   * still block live reads, so this is UI-only hygiene: without it the next
   * profile on a shared device briefly sees the previous profile's cached
   * previews (and a stale media token the refresh path deliberately keeps).
   */
  private clearPreviousProfileCaches(
    prevUid: string | null,
    nextUid: string | null | undefined,
    nextUsername?: string | null,
  ) {
    const storedUserName = Prefs.getString('current_user_name');
    const profileChanged =
      (prevUid != null && nextUid != null && prevUid !== nextUid) ||
      (storedUserName != null && nextUsername != null && storedUserName !== nextUsername);
    if (!profileChanged) return;
    clearInstantSnapshots();
    setCachedMediaToken(null);
  }

  /** Returns the username, null for a wrong code, or throws when unreachable. */
  async verifyCouplePasscode(passcode: string): Promise<string | null> {
    const urls = functionUrls('verifyPasscode');
    // All candidate URLs race under one 12s deadline (same-origin rewrite
    // first in array order, but only as a tie-break preference): the old
    // sequential loop could sit silent for ~20s+ on bad mobile data when the
    // first endpoint black-holed. A definitive auth answer (wrong code, 429)
    // from a fast responder still wins — see `definitive` below. One shared
    // AbortController cancels every loser once a winner lands.
    const controller = new AbortController();
    const attempt = async (url: string): Promise<{ kind: 'ok'; token: string; username: string } | { kind: 'wrong' } | { kind: 'rateLimited' } | { kind: 'error'; error: unknown }> => {
      try {
        const resp = await fetchBounded(
          url,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passcode }),
            signal: controller.signal,
          },
          10_000,
        );
        if (resp.status === 401 || resp.status === 400) return { kind: 'wrong' };
        if (resp.status === 429) return { kind: 'rateLimited' };
        if (resp.status !== 200) {
          Logger.e(`verifyCouplePasscode ${url} -> ${resp.status}`);
          return { kind: 'error', error: `HTTP ${resp.status}` };
        }
        const data = (await resp.json()) as { token?: string; username?: string };
        if (!data.token || !data.username) {
          Logger.e(`verifyCouplePasscode missing token/username from ${url}`);
          return { kind: 'error', error: 'missing token/username' };
        }
        return { kind: 'ok', token: data.token, username: data.username };
      } catch (e) {
        Logger.e(`verifyCouplePasscode ${url} failed`, e);
        return { kind: 'error', error: e };
      }
    };
    type AttemptResult = Awaited<ReturnType<typeof attempt>>;
    const { winner, lastError } = await this.raceEndpoints<AttemptResult>(urls, controller, attempt, (v) =>
      v.kind === 'error' ? { retry: true, error: v.error } : { retry: false },
    );
    const sawWrong = winner?.kind === 'wrong';
    const sawRateLimited = winner?.kind === 'rateLimited';
    if (winner?.kind === 'ok') {
      return this.finishTokenSignIn(winner.token, winner.username, {
        passcode,
        wrapSignInError: (e) => {
          Logger.e('verifyCouplePasscode sign-in failed', e);
          return new PasscodeConnectionError(String(e));
        },
        awaitSync: false,
      });
    }
    if (sawWrong) return null;
    if (sawRateLimited) throw new PasscodeConnectionError('HTTP 429');
    throw new PasscodeConnectionError(String(lastError ?? 'unreachable'));
  }

  async registerAccount(
    username: string,
    password: string,
    confirmPassword: string,
  ): Promise<{ status: 'pending'; username: string }> {
    const cleanUser = username.trim();
    if (!/^[a-zA-Z0-9_-]{3,24}$/.test(cleanUser)) {
      throw new AccountAuthError(
        'Username must be 3–24 characters using letters, numbers, hyphens, or underscores.',
        'invalid',
      );
    }
    if (password.length < 6) {
      throw new AccountAuthError('Password must be at least 6 characters.', 'invalid');
    }
    if (password !== confirmPassword) {
      throw new AccountAuthError('Passwords do not match.', 'invalid');
    }

    const urls = functionUrls('registerAccount');
    // Register is NOT idempotent, so it cannot use the plain first-answer
    // race: two concurrent POSTs to the same backend can make the second
    // answer 409 ("just taken" — by the first) before the first's 201 lands.
    // All URLs still start together under one 12s deadline, but a success
    // outranks a concurrent error: an error surfaces only when every attempt
    // has settled (or the 12s deadline fires). Finishing early on a timer
    // would reintroduce the phantom-409 race for a slow 201. Two URLs share
    // one backend, so both answers describe the same account — a 201
    // anywhere means the account WAS created.
    type RegisterResult =
      | { kind: 'ok'; username: string }
      | { kind: 'error'; error: AccountAuthError }
      | { kind: 'transport'; error: unknown };
    // One shared AbortController cancels every loser once a winner lands.
    const controller = new AbortController();
    const attempt = (url: string): Promise<RegisterResult> =>
      (async (): Promise<RegisterResult> => {
        try {
          const resp = await fetchBounded(
            url,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ username: cleanUser, password, confirmPassword }),
              signal: controller.signal,
            },
            10_000,
          );
          const data = (await resp.json().catch(() => ({}))) as {
            status?: string;
            username?: string;
            error?: string;
          };
          if (resp.status === 201 || resp.status === 200) return { kind: 'ok', username: data.username || cleanUser };
          if (resp.status === 409)
            return { kind: 'error', error: new AccountAuthError(data.error || 'Username is already taken.', 'conflict') };
          if (resp.status === 429)
            return { kind: 'error', error: new AccountAuthError(data.error || 'Too many attempts — try again shortly.', 'rate_limited') };
          if (resp.status === 400)
            return { kind: 'error', error: new AccountAuthError(data.error || 'Please check your username and password.', 'invalid') };
          return { kind: 'transport', error: `HTTP ${resp.status}` };
        } catch (e) {
          Logger.e(`registerAccount ${url} failed`, e);
          return { kind: 'transport', error: e };
        }
      })();
    let lastError: unknown = null;
    const winner = await new Promise<RegisterResult | null>((resolve) => {
      let decided = false;
      let pending = urls.length;
      let firstError: RegisterResult | null = null;
      const finish = (v: RegisterResult | null) => {
        if (decided) return;
        decided = true;
        window.clearTimeout(timer);
        controller.abort();
        resolve(v);
      };
      const timer = window.setTimeout(() => finish(firstError), 12_000);
      for (const url of urls) {
        void attempt(url).then((v) => {
          if (decided) return;
          pending -= 1;
          if (v.kind === 'ok') {
            finish(v);
            return;
          }
          if (v.kind === 'transport') {
            lastError = v.error;
          } else if (!firstError) {
            // error held as fallback: it may be a phantom 409 (the username
            // was "just taken" by our own concurrent POST). It surfaces only
            // when every attempt has settled or the 12s deadline fires.
            firstError = v;
          }
          if (pending === 0) finish(firstError);
        });
      }
    });
    if (winner?.kind === 'ok') return { status: 'pending', username: winner.username };
    if (winner?.kind === 'error') throw winner.error;
    throw new AccountAuthError(
      lastError ? 'Could not reach the server. Check your connection and try again.' : 'Could not create account.',
      'connection',
    );
  }

  async loginWithAccount(username: string, password: string): Promise<string> {
    const cleanUser = username.trim();
    if (!cleanUser || !password) {
      throw new AccountAuthError('Enter your username and password.', 'invalid');
    }

    const urls = functionUrls('loginAccount');
    // Race the candidate URLs under one 12s deadline (same rationale as
    // verifyCouplePasscode): the first definitive answer (token / pending /
    // rejected / invalid / rate-limited) settles; transport errors wait.
    type LoginResult =
      | { kind: 'ok'; token: string; username: string }
      | { kind: 'error'; error: AccountAuthError }
      | { kind: 'transport'; error: unknown };
    // One shared AbortController cancels every loser once a winner lands.
    const controller = new AbortController();
    const attempt = (url: string): Promise<LoginResult> =>
      (async (): Promise<LoginResult> => {
        try {
          const resp = await fetchBounded(
            url,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ username: cleanUser, password }),
              signal: controller.signal,
            },
            10_000,
          );
          const data = (await resp.json().catch(() => ({}))) as {
            token?: string;
            username?: string;
            status?: string;
            error?: string;
          };
          if (resp.status === 403) {
            const code = data.status === 'pending' ? 'pending' : 'rejected';
            return {
              kind: 'error',
              error: new AccountAuthError(
                data.error ||
                  (code === 'pending'
                    ? 'Your account is pending approval. Ask Khent to approve it.'
                    : 'This account is not approved to sign in.'),
                code,
              ),
            };
          }
          if (resp.status === 401 || resp.status === 400)
            return {
              kind: 'error',
              error: new AccountAuthError(data.error || 'Invalid username or password.', 'invalid'),
            };
          if (resp.status === 429)
            return {
              kind: 'error',
              error: new AccountAuthError(data.error || 'Too many attempts — try again later.', 'rate_limited'),
            };
          if (resp.status !== 200 || !data.token || !data.username) return { kind: 'transport', error: `HTTP ${resp.status}` };
          return { kind: 'ok', token: data.token, username: data.username };
        } catch (e) {
          Logger.e(`loginWithAccount ${url} failed`, e);
          return { kind: 'transport', error: e };
        }
      })();
    const { winner, lastError } = await this.raceEndpoints<LoginResult>(urls, controller, attempt, (v) =>
      v.kind === 'transport' ? { retry: true, error: v.error } : { retry: false },
    );
    if (winner?.kind === 'error') throw winner.error;
    if (winner?.kind === 'ok') {
      return this.finishTokenSignIn(winner.token, winner.username, { awaitSync: true });
    }
    throw new AccountAuthError(
      lastError ? 'Could not reach the server. Check your connection and try again.' : 'Sign in failed.',
      'connection',
    );
  }

  private raceEndpoints<T>(
    urls: string[],
    controller: AbortController,
    attempt: (url: string) => Promise<T>,
    classify: (v: T) => { retry: true; error: unknown } | { retry: false },
  ): Promise<{ winner: T | null; lastError: unknown }> {
    let lastError: unknown = null;
    return new Promise((resolve) => {
      let decided = false;
      let pending = urls.length;
      const finish = (winner: T | null) => {
        if (decided) return;
        decided = true;
        window.clearTimeout(timer);
        controller.abort();
        resolve({ winner, lastError });
      };
      const timer = window.setTimeout(() => finish(null), 12_000);
      for (const url of urls) {
        void attempt(url).then((v) => {
          if (decided) return;
          const res = classify(v);
          if (res.retry) {
            lastError = res.error;
            pending -= 1;
            if (pending === 0) finish(null);
            return;
          }
          finish(v);
        });
      }
    });
  }

  private async finishTokenSignIn(
    token: string,
    username: string,
    opts: { passcode?: string; wrapSignInError?: (e: unknown) => Error; awaitSync: boolean },
  ): Promise<string> {
    const prevUid = this.user?.uid ?? null;
    const { auth, signInWithCustomToken } = await this.ensureFirebaseAuth();
    try {
      await signInWithCustomToken(auth, token);
    } catch (e) {
      throw opts.wrapSignInError ? opts.wrapSignInError(e) : e;
    }
    this.clearPreviousProfileCaches(prevUid, auth.currentUser?.uid, username);
    this.user = auth.currentUser;
    this.hasResolvedAuthState = true;
    this.currentUser = username;
    resetLogoutGeneration();
    this.isAgentSession = false;
    await this.saveSession(username, opts.passcode && this.isCoupleUser ? opts.passcode : null);
    if (opts.awaitSync) await this.syncUserDoc();
    else void this.syncUserDoc();
    this.lastAuthError = null;
    this.isOfflineMode = false;
    this.notify();
    return username;
  }

  /** True when the saved offline verifier is missing/unstamped, non-finite, future-dated beyond clock skew, or older than 7 days (a 4-digit PIN digest in localStorage is brute-forceable offline, so its useful window is bounded). */
  private offlineVerifierExpired(v: OfflineVerifier | null): boolean {
    if (!v) return true;
    const savedAt = v.savedAt;
    const now = Date.now();
    return (
      typeof savedAt !== 'number' ||
      !Number.isFinite(savedAt) ||
      savedAt > now + 5 * 60 * 1000 ||
      now - savedAt > 7 * 24 * 60 * 60 * 1000
    );
  }

  async tryOfflineRememberedLogin(passcode: string): Promise<string | null> {
    const remembered = this.currentUser;
    const v = this.offlineVerifier;
    if (!remembered || !COUPLE.has(remembered) || !/^\d{4}$/.test(passcode) || v?.username !== remembered) {
      return null;
    }
    // Re-check expiry here too: a session left open past mint+7d without a
    // reload must not keep accepting the offline PIN (loadSession checks
    // once at construction).
    if (this.offlineVerifierExpired(v)) {
      Logger.w('[AuthService] offline verifier expired/invalid at login — forcing online login');
      this.offlineVerifier = null;
      Prefs.remove('offline_passcode_verifier');
      return null;
    }
    if (!v.salt) return null;
    const recordFailure = () => {
      const fails = (Number(Prefs.get('offline_passcode_fails') ?? '0') || 0) + 1;
      if (fails >= 5) {
        this.offlineVerifier = null;
        Prefs.remove('offline_passcode_verifier');
        Prefs.remove('offline_passcode_fails');
        Logger.w('[AuthService] offline verifier wiped after 5 failed attempts');
      } else {
        Prefs.set('offline_passcode_fails', String(fails));
      }
    };
    if (v.v === 2) {
      if ((await pbkdf2Hex(remembered, v.salt, passcode)) !== v.digest) {
        recordFailure();
        return null;
      }
    } else {
      if ((await sha256Hex(`${remembered}:${v.salt}:${passcode}`)) !== v.digest) {
        recordFailure();
        return null;
      }
      await this.saveSession(remembered, passcode);
    }
    Prefs.remove('offline_passcode_fails');
    resetLogoutGeneration();
    this.isOfflineMode = true;
    this.lastAuthError = null;
    Logger.i(`[AuthService] offline remembered login for ${remembered}`);
    this.notify();
    return remembered;
  }

  private async saveSession(name: string | null, passcode: string | null) {
    if (name) Prefs.set('current_user_name', name);
    else Prefs.remove('current_user_name');
    Prefs.remove('offline_passcode_fails');
    if (!name || !passcode) {
      this.offlineVerifier = null;
      Prefs.remove('offline_passcode_verifier');
      return;
    }
    const salt = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    this.offlineVerifier = {
      v: 2,
      username: name,
      salt,
      digest: await pbkdf2Hex(name, salt, passcode),
      savedAt: Date.now(),
    };
    Prefs.set('offline_passcode_verifier', this.offlineVerifier);
  }

  private async syncUserDoc() {
    if (this.isAgentSession || this.hasSyncedUserDoc) return;
    const { auth, signOut } = await this.ensureFirebaseAuth();
    const me = auth.currentUser;
    if (!me || !this.currentUser) return;
    const username = this.currentUser;
    const partnerUsername = this.partnerUsername;
    // Mirror resolvePartnerInfo: capture identity up front and discard stale
    // completions after every await, so an account switch mid-flight cannot
    // mark the new session synced (which would suppress its own sync) or
    // fire side effects for the old identity.
    const capturedUid = me.uid;
    const isStale = () => this.user?.uid !== capturedUid || this.currentUser !== username;
    // Claim the sync only after it succeeds (set just below): claiming it up
    // front meant a hung token read/write wedged user-doc sync for the whole
    // session, and a missing users doc can trip the rules' existence rule.
    try {
      // Force-refresh on retries: getIdTokenResult() alone returns the
      // cached decoded token, whose claims can still be stale after a
      // fresh sign-in — the retry would fail identically forever.
      const force = this.userDocSyncRetries > 0;
      const identity = await withGetTimeout(me.getIdTokenResult(force), 'auth user-doc token read', 15_000, true);
      if (isStale()) return;
      if (identity.signInProvider === 'password' && !COUPLE.has(username)) {
        this.currentUser = null;
        this.user = null;
        this.hasSyncedUserDoc = false;
        await this.saveSession(null, null);
        // Guard on the Firebase session rather than isStale(): the nulling
        // above makes isStale() unconditionally true, which would skip the
        // ejection entirely. Only sign out if the captured user still holds
        // the session — never end whoever succeeded them mid-switch.
        if (auth.currentUser?.uid !== capturedUid) return;
        await signOut(auth);
        this.notify();
        return;
      }
      if (identity.claims['username'] !== username) {
        this.hasSyncedUserDoc = false;
        Logger.w(`[AuthService] users doc sync skipped: token claims username ${String(identity.claims['username'])} != ${username} (${capturedUid})`);
        // Stale cached claims right after sign-in: bounded retries under
        // the same stale guard instead of wedging (rules' isRegistered()
        // needs the doc, so every read denies until then).
        if (this.userDocSyncRetries < 3) {
          this.userDocSyncRetries++;
          window.setTimeout(() => {
            if (isStale()) return;
            void this.syncUserDoc().catch((e) => Logger.e('[AuthService] users doc retry failed (bg)', e));
          }, 1500);
        }
        return;
      }
      if (identity.claims['accountType'] === 'member') {
        void import('../../features/xp/xpService')
          .then(({ initializeProgress }) => initializeProgress(me.uid))
          .catch((e) => Logger.e('XP init failed (bg)', e));
        // Cinema/member profiles have no partner to resolve: their token
        // cannot read the partner's /users doc (rules allow isCouple only),
        // so skip the lookup instead of letting it fail as a permission error.
        // Mark synced like the couple path below — returning without it made
        // every auth event re-run the token read (the XP import dedupes
        // internally, the token read does not).
        this.hasSyncedUserDoc = true;
        return;
      }
      const [{ doc, serverTimestamp, setDoc }, { db }] = await Promise.all([
        import('firebase/firestore'),
        import('./firebase'),
      ]);
      await withGetTimeout(
        setDoc(doc(db, 'users', me.uid), { username, partnerUsername, updatedAt: serverTimestamp() }, { merge: true }),
        'auth user-doc write',
        15_000,
        true,
      );
      if (isStale()) return;
      this.hasSyncedUserDoc = true;
      Logger.i(`[AuthService] users doc synced for ${username} (${me.uid})`);
      void Promise.all([
        this.resolvePartnerInfo().catch((e) => Logger.e('AuthService._resolvePartnerInfo failed (bg)', e)),
        import('../../features/xp/xpService')
          .then(({ initializeProgress }) => initializeProgress(me.uid))
          .catch((e) => Logger.e('XP init failed (bg)', e)),
        ...(COUPLE.has(username)
          ? [
              import('../../features/dashboard/letterboxService')
                .then(({ letterboxService }) => letterboxService.ensureSeeded())
                .catch((e) => Logger.e('Letterbox seed failed (bg)', e)),
              import('./notifications')
                .then(({ notificationService }) => notificationService.syncAuthSession(true))
                .catch((e) => Logger.e('FCM sync failed (bg)', e)),
            ]
          : []),
      ]);
    } catch (e) {
      // Stale completion: never repair for the old identity or clobber the
      // new session's sync flag — the new session syncs under its own call.
      if (isStale()) return;
      let repaired = false;
      try {
        repaired = await this.repairStaleUserDoc(me.uid, username, partnerUsername);
      } catch (e2) {
        Logger.e(`[AuthService] users doc repair failed for ${username} (${me.uid})`, e2);
      }
      if (isStale()) return;
      if (!repaired) {
        this.hasSyncedUserDoc = false;
        Logger.e(`[AuthService] _syncUserDoc failed for ${username} (${me.uid})`, e);
      }
    }
  }

  private async repairStaleUserDoc(myUid: string, username: string, partnerUsername: string | null): Promise<boolean> {
    const [{ deleteDoc, deleteField, doc, serverTimestamp, setDoc }, { db }] = await Promise.all([
      import('firebase/firestore'),
      import('./firebase'),
    ]);
    const ref = doc(db, 'users', myUid);
    const snap = await getDocServerFirst(ref, 'auth stale user-doc check');
    if (!snap.exists()) return false;
    const data: DocumentData = snap.data() ?? {};
    if (!needsUserDocRepair(data, username)) return false;
    Logger.i(`[AuthService] repairing stale users doc for ${username} (${myUid})`);
    if (data['username'] === username) {
      const allowed = new Set(['username', 'partnerUsername', 'updatedAt', 'createdAt']);
      const patch: Record<string, unknown> = { username, partnerUsername, updatedAt: serverTimestamp() };
      for (const key of Object.keys(data)) {
        if (!allowed.has(key)) patch[key] = deleteField();
      }
      await withGetTimeout(setDoc(ref, patch, { merge: true }), 'auth user-doc repair patch', 15_000, true);
    } else {
      await withGetTimeout(deleteDoc(ref), 'auth user-doc repair delete', 15_000, true);
      await withGetTimeout(
        setDoc(ref, { username, partnerUsername, updatedAt: serverTimestamp() }, { merge: true }),
        'auth user-doc repair write',
        15_000,
        true,
      );
    }
    Logger.i(`[AuthService] users doc repaired for ${username} (${myUid})`);
    return true;
  }

  refreshPartnerLink(): Promise<void> {
    return this.resolvePartnerInfo();
  }

  private async resolvePartnerInfo(): Promise<void> {
    if (this.isAgentSession || this.isResolvingPartner) return;
    const me = this.user;
    if (this.currentUser == null || me == null) return;
    // Cinema/member profiles have no partner (partnerUsername is null for
    // them), and their token cannot read the partner's /users doc anyway
    // (rules require isCouple). Skip the lookup rather than failing it.
    if (this.partnerUsername == null) return;
    const capturedUid = me.uid;
    const capturedUsername = this.currentUser;
    const isStale = () => this.user?.uid !== capturedUid || this.currentUser !== capturedUsername;
    this.isResolvingPartner = true;
    this.notify();
    try {
      const [{ collection, doc, limit, query, where }, { db }] = await Promise.all([
        import('firebase/firestore'),
        import('./firebase'),
      ]);
      if (isStale()) return;
      let partnerUser = this.partnerUsername;
      try {
        const own = await getDocServerFirst(doc(db, 'users', me.uid), 'auth own user-doc read');
        const stored = (own.data() as DocumentData | undefined)?.['partnerUsername'];
        if (typeof stored === 'string' && stored !== '') partnerUser = stored;
      } catch (e) {
        Logger.e('AuthService._resolvePartnerInfo own doc read failed', e);
      }
      if (isStale()) return;
      if (partnerUser == null) {
        this.partnerUid = null;
        this.partnerNameResolved = null;
        return;
      }
      try {
        const q = query(collection(db, 'users'), where('username', '==', partnerUser), limit(10));
        const snap = await getQueryServerFirst(q, 'auth partner lookup');
        if (isStale()) return;
        const uid = pickPartnerUid(
          snap.docs.map((d) => ({ id: d.id, data: d.data() as DocumentData })),
          capturedUsername,
        );
        if (uid != null) {
          this.partnerUid = uid;
          this.partnerNameResolved = partnerUser === 'khentsgdz' ? 'Khent' : 'Clair';
        } else {
          this.partnerUid = null;
          this.partnerNameResolved = null;
        }
      } catch (e) {
        Logger.e('AuthService._resolvePartnerInfo failed', e);
      }
    } finally {
      this.isResolvingPartner = false;
      this.notify();
    }
  }

  async logout() {
    const wasAgent = this.isAgentSession;
    this.isAgentSession = false;
    this.lastAuthError = null;
    // Every cleanup step below is bounded: a hung promise (dead network,
    // blocked IndexedDB) must not strand the user on a dead logout button
    // before the forced reload.
    const bounded = async <T>(label: string, task: Promise<T>, ms = 3000): Promise<T | undefined> =>
      Promise.race([
        task.catch((e) => {
          Logger.w(`Logout: ${label} failed: ${String(e)}`);
          return undefined;
        }),
        new Promise<undefined>((resolve) => {
          setTimeout(() => {
            Logger.w(`Logout: timed out after ${ms}ms: ${label}`);
            resolve(undefined);
          }, ms);
        }),
      ]);
    try {
      const { presenceService } = await import('./presence');
      await bounded('presence stopHeartbeat', presenceService.stopHeartbeat());
    } catch (e) {
      Logger.w(`Presence logout cleanup warning: ${String(e)}`);
    }
    try {
      const { notificationService } = await import('./notifications');
      await bounded('FCM unregisterForLogout', notificationService.unregisterForLogout());
    } catch (e) {
      Logger.w(`FCM logout cleanup warning: ${String(e)}`);
    }
    try {
      const { auth, signOut } = await this.ensureFirebaseAuth();
      await bounded('signOut', signOut(auth));
    } catch (e) {
      Logger.w(`signOut warning: ${String(e)}`);
    }
    RouteMemory.clear();
    Prefs.remove('spotify_code_verifier');
    Prefs.remove('spotify_oauth_state');
    Prefs.remove('recent_book_searches');
    Prefs.remove('katana_reader_settings_v3');
    Prefs.remove('reader_settings');
    Prefs.remove('katana_reader_hint_seen_v1');
    try {
      localStorage.removeItem('everglow_katana_recent_searches_v1');
    } catch {
      // Storage blocked.
    }
    Prefs.remove('letterbox_notes_cache_v1');
    Prefs.remove('journal_preview_cache_v1');
    Prefs.remove('cinema_home_rows_v1');
    // Signed milestone storage URLs: milestoneService clears this key from
    // its own logout listener, but only if that chunk was ever imported this
    // session — otherwise a signed URL survives logout and rehydrates for
    // the next user. Remove it here directly so logout never depends on
    // which chunks happened to load.
    try {
      localStorage.removeItem('everglow:storage-urls:v1');
    } catch {
      // Storage blocked.
    }
    Prefs.remove('everglow_offline_media_positions_v1');
    Prefs.remove('journal_pending_id');
    for (const draftKey of Prefs.keysWithPrefix('draft:')) {
      Prefs.remove(draftKey);
    }
    for (const bookTextKey of Prefs.keysWithPrefix('book_text::')) {
      Prefs.remove(bookTextKey);
    }
    // Scroll depths are per-profile position state; without this the next
    // signed-in profile on this device reopens lists mid-scroll.
    for (const scrollKey of Prefs.keysWithPrefix('scroll:')) {
      Prefs.remove(scrollKey);
    }
    for (const readerPrefix of [
      'reader_progress::',
      'reader_bookmarks::',
      'reader_highlights::',
      'katana_reader_resume_v1_',
      'katana_reader_page_bm_v1_',
      'katana_reader_series_v3_',
      'katana_reader_aspects_v1_',
      'katana_reader_ch_filter_v1_',
    ]) {
      for (const readerKey of Prefs.keysWithPrefix(readerPrefix)) {
        Prefs.remove(readerKey);
      }
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('everglow:logout'));
    }
    this.currentUser = null;
    this.user = null;
    this.partnerUid = null;
    this.partnerNameResolved = null;
    this.hasSyncedUserDoc = false;
    this.isOfflineMode = false;
    await this.saveSession(null, null);
    AgentMode.clearPersistedState();
    try {
      const { OfflinePhotos } = await import('../../features/gallery/offlinePhotos');
      await bounded('OfflinePhotos.clear', OfflinePhotos.clear());
    } catch (e) {
      Logger.e('Logout: could not load offline photos cleanup', e);
    }
    try {
      const { offlineMedia } = await import('./offlineMedia');
      await bounded('offlineMedia.clearAll', offlineMedia.clearAll());
    } catch (e) {
      Logger.e('Logout: could not load offline downloads cleanup', e);
    }
    if (typeof caches !== 'undefined') {
      await bounded('cache delete', Promise.all([
        caches.delete('everglow-private-media-v1').catch(() => undefined),
        caches.delete('everglow-media-img-v1').catch(() => undefined),
        caches.delete('everglow-manga-img-v1').catch(() => undefined),
        caches.delete('everglow-book-text-v1').catch(() => undefined),
        caches.delete('everglow-offline-photos-v1').catch(() => undefined),
        caches.delete('everglow-offline-media-v1').catch(() => undefined),
        caches.delete('everglow-offline-manga-v1').catch(() => undefined),
      ]));
    }
    if (!wasAgent) {
      try {
        const { clearFirestoreCache } = await import('./firebase');
        await bounded('clearFirestoreCache', clearFirestoreCache());
      } catch (e) {
        Logger.e('Logout: could not clear firestore cache', e);
      }
    }
    // Raw localStorage keys (no `flutter.` prefix) holding per-profile manga
    // state, swept last so no write during the async cleanup above can
    // re-create them: history, alert prefs, tracker tokens, custom/hidden
    // categories, the manga home cache, and the pending download queue.
    // Without this the signed-out profile's history stays readable on this
    // device, and history deleted server-side resurrects from the local
    // copy on next sign-in.
    try {
      const katanaPrefixes = [
        'katana_history_v1_',
        'katana_history_paused_v1_',
        'katana_notified_alerts_v1_',
        'katana_last_digest_v1_',
        'katana_alert_prefs_v1_',
        'katana_user_prefs_v1_',
        'katana_tracker_tokens_v1_',
        'katana.customCategories.v1.',
        'katana_hidden_cats_v1_',
      ];
      const katanaExactKeys = ['katana_pending_dl_queue_v1', 'everglow_katana_home_cache_v1'];
      const katanaKeys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (katanaExactKeys.includes(key) || katanaPrefixes.some((p) => key.startsWith(p)))) {
          katanaKeys.push(key);
        }
      }
      for (const key of katanaKeys) localStorage.removeItem(key);
    } catch {
      // Storage blocked.
    }
    this.notify();
    if (!wasAgent && typeof window !== 'undefined') {
      window.location.replace('/');
    }
  }
}

/**
 * Server-first read with a short, respectable budget: the old form called
 * withGetTimeout with no ms/respectMs, so the server attempt waited out the
 * 25s floor, then the cache-miss fallback waited another 25s — resolvePartnerInfo
 * could sit unresolved ~50s on flaky data with no error surfaced. Server gets
 * 4s (respectMs beats the floor); offline goes straight to cache; a cache hit
 * resolves without the second bounded wait.
 */
async function getDocServerFirst(ref: Parameters<typeof import('firebase/firestore').getDoc>[0], label: string) {
  const [{ getDoc, getDocFromCache, getDocFromServer }, { withGetTimeout }] = await Promise.all([
    import('firebase/firestore'),
    import('../utils/liveSource'),
  ]);
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (!offline) {
    try {
      return await withGetTimeout(getDocFromServer(ref), label, 4000, true);
    } catch (e) {
      Logger.w(`getDocServerFirst server read failed for ${label}, falling back to cache: ${String(e)}`);
    }
  }
  try {
    return await getDocFromCache(ref);
  } catch {
    return withGetTimeout(getDoc(ref), label, 4000, true);
  }
}

async function getQueryServerFirst(q: Parameters<typeof import('firebase/firestore').getDocs>[0], label: string) {
  const [{ getDocs, getDocsFromCache, getDocsFromServer }, { withGetTimeout }] = await Promise.all([
    import('firebase/firestore'),
    import('../utils/liveSource'),
  ]);
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (!offline) {
    try {
      return await withGetTimeout(getDocsFromServer(q), label, 4000, true);
    } catch (e) {
      Logger.w(`getQueryServerFirst server read failed for ${label}, falling back to cache: ${String(e)}`);
    }
  }
  try {
    return await getDocsFromCache(q);
  } catch {
    // ci:unbounded-getdocs — q is the caller's query (the partner lookup builds limit(10) inline); this helper only executes it server-first, cache-fallback.
    return withGetTimeout(getDocs(q), label, 4000, true);
  }
}

export function needsUserDocRepair(data: DocumentData, currentUser: string | null): boolean {
  const allowed = new Set(['username', 'partnerUsername', 'updatedAt', 'createdAt']);
  if (data['username'] !== currentUser) return true;
  return !Object.keys(data).every((k) => allowed.has(k));
}

function docUpdatedAt(data: DocumentData): number {
  const v = data['updatedAt'];
  if (v && typeof (v as { toMillis?: unknown }).toMillis === 'function') {
    return (v as { toMillis: () => number }).toMillis();
  }
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return 0;
}

/** AuthService.pickPartnerUid: the doc that links back to me wins, then the newest, then the smallest id. */
export function pickPartnerUid(docs: { id: string; data: DocumentData }[], myUsername: string | null): string | null {
  if (docs.length === 0) return null;
  const linksBack = (d: DocumentData) => myUsername != null && myUsername !== '' && d['partnerUsername'] === myUsername;
  const ranked = [...docs].sort((a, b) => {
    const al = linksBack(a.data);
    const bl = linksBack(b.data);
    if (al !== bl) return al ? -1 : 1;
    const byUpdated = docUpdatedAt(b.data) - docUpdatedAt(a.data);
    if (byUpdated !== 0) return byUpdated;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return ranked[0].id;
}

export const authService = new AuthService();

/** Re-renders when the session changes (like `context.watch<AuthService>()`). */
export function useAuth(): AuthService {
  useSyncExternalStore(authService.subscribe, authService.getVersion);
  return authService;
}
