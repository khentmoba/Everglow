// Port of lib/features/ai/data/services/ai_service.dart.
import { AgentMode } from '../../core/agent/agentMode';
import { auth } from '../../core/services/firebaseApp';
import { fetchBounded } from '../../core/utils/abortTimeout';

/** `_cloudFunctionUrl` on web: the proxyAI v2 helper. */
export const AI_PROXY_URL = 'https://proxyaiv2-6pr4gqobxa-uc.a.run.app';

export type CompanionState = {
  preferences: CompanionPreferences;
  feedback: Record<string, unknown>[];
};
export type CompanionPreferences = { nudges: string; digests: boolean; quietStart: number; quietEnd: number };

const demoCompanions = new Map<string, CompanionState>();

async function token(): Promise<string> {
  return (await auth.currentUser?.getIdToken()) ?? '';
}

/**
 * POSTs and parses JSON with split budgets: `fetchBounded` bounds
 * time-to-headers by `ms`, then aborts only after `ms` with no body bytes,
 * so a slow-but-progressing response on flaky mobile data is not killed
 * mid-read. Token acquisition is raced against the same budget — the
 * AbortController alone cannot cancel a hung getIdToken().
 */
async function postJsonWithTimeout<T>(body: unknown, ms: number): Promise<{ status: number; data: T }> {
  let tokenTimer: ReturnType<typeof setTimeout> | undefined;
  const authToken = await Promise.race([
    token(),
    new Promise<string>((_, reject) => {
      tokenTimer = setTimeout(() => reject(new Error('token-timeout')), ms);
    }),
  ]).finally(() => clearTimeout(tokenTimer));
  const response = await fetchBounded(
    AI_PROXY_URL,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: JSON.stringify(body),
    },
    ms,
    ms,
  );
  const data = response.status === 200 ? ((await response.json()) as T) : (undefined as T);
  return { status: response.status, data };
}

/** Loads or saves Motchi's companion settings (`load`, `preferences`, `feedback`). */
export async function companionOperation(operation: string, value?: Record<string, unknown>): Promise<CompanionState> {
  if (AgentMode.isActive.value) {
    const profile = AgentMode.activeProfile.value;
    let demo = demoCompanions.get(profile);
    if (!demo) {
      demo = { preferences: { nudges: 'daily', digests: true, quietStart: 22, quietEnd: 8 }, feedback: [] };
      demoCompanions.set(profile, demo);
    }
    if (operation === 'preferences') demo.preferences = value as CompanionPreferences;
    if (operation === 'feedback') {
      demo.feedback.push({ ...value });
      if (demo.feedback.length > 20) demo.feedback.shift();
    }
    return demo;
  }
  const { status, data } = await postJsonWithTimeout<CompanionState>(
    { companionOperation: operation, ...(value ? { value } : {}) },
    20000,
  );
  if (status !== 200) throw new Error('Could not save your Motchi preferences. Try again.');
  return data;
}

export async function quickAsk(message: string, systemPrompt?: string): Promise<string> {
  if (AgentMode.isActive.value) return '';
  const { status, data } = await postJsonWithTimeout<{ reply?: unknown }>(
    {
      ...(systemPrompt ? { systemPrompt } : {}),
      messages: [{ role: 'user', content: message }],
    },
    30000,
  );
  if (status !== 200) return '';
  return typeof data.reply === 'string' ? data.reply.trim() : '';
}
