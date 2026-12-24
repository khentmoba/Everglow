export type FailoverReason = 'content-error' | 'load-error' | 'http-error' | 'probe-error-page';

export interface FailoverState<T extends string | number> {
  readonly providers: readonly T[];
  readonly current: T | null;
  readonly failed: ReadonlySet<T>;
  readonly showingError: boolean;
  readonly lastReason: FailoverReason | null;
}

export type FailoverEvent<T extends string | number> =
  | { type: 'providers-changed'; providers: readonly T[]; current: T | null }
  | { type: 'failed'; reason: FailoverReason; extraFailed?: readonly T[] }
  | { type: 'try-another' }
  | { type: 'retry' }
  | { type: 'user-picked'; provider: T }
  | { type: 'reset'; current?: T | null };

export type FailoverAction<T extends string | number> =
  | { type: 'stay' }
  | { type: 'show-error'; reason: FailoverReason }
  | { type: 'switch'; provider: T }
  | { type: 'retry'; provider: T | null };

export function createFailoverState<T extends string | number>(
  providers: readonly T[],
  current: T | null,
): FailoverState<T> {
  return {
    providers: [...providers],
    current,
    failed: new Set<T>(),
    showingError: false,
    lastReason: null,
  };
}

function retryFromPreferred<T extends string | number>(state: FailoverState<T>): {
  state: FailoverState<T>;
  action: FailoverAction<T>;
} {
  const preferred = state.providers[0] ?? state.current;
  return {
    state: { ...state, current: preferred, failed: new Set<T>(), showingError: false, lastReason: null },
    action: { type: 'retry', provider: preferred },
  };
}

export type ContentErrorAction = 'retry-token' | 'auto-switch' | 'show-error';

export function contentErrorAction(
  status: number | undefined,
  tokenRetryAttempted: boolean,
): ContentErrorAction {
  if (status === 401) return tokenRetryAttempted ? 'show-error' : 'retry-token';
  if (status === 502 || status === 503 || status === 504) return 'auto-switch';
  return 'show-error';
}

export function nextUntriedProvider<T extends string | number>(state: FailoverState<T>): T | null {
  return (
    state.providers.find((p) => p !== state.current && !state.failed.has(p)) ?? null
  );
}

export function nextAlternativeProvider<T extends string | number>(state: FailoverState<T>): T | null {
  return (
    nextUntriedProvider(state) ??
    state.providers.find((p) => p !== state.current) ??
    null
  );
}

export function stepFailover<T extends string | number>(
  state: FailoverState<T>,
  event: FailoverEvent<T>,
): { state: FailoverState<T>; action: FailoverAction<T> } {
  switch (event.type) {
    case 'providers-changed':
      return {
        state: {
          providers: [...event.providers],
          current: event.current,
          failed: new Set<T>(),
          showingError: false,
          lastReason: null,
        },
        action: { type: 'stay' },
      };

    case 'failed': {
      // Never automatically switch servers on failure; surface the error and let the user choose.
      const nextFailed = new Set<T>(state.failed);
      if (state.current != null) nextFailed.add(state.current);
      if (event.extraFailed) {
        for (const id of event.extraFailed) nextFailed.add(id);
      }
      return {
        state: {
          ...state,
          failed: nextFailed,
          showingError: true,
          lastReason: event.reason,
        },
        action: { type: 'show-error', reason: event.reason },
      };
    }

    case 'try-another': {
      if (!state.providers.length) return { state, action: { type: 'stay' } };
      const nextFailed = new Set<T>(state.failed);
      if (state.current != null) nextFailed.add(state.current);
      const untried = state.providers.find((p) => p !== state.current && !nextFailed.has(p));
      if (untried != null) {
        return {
          state: {
            ...state,
            current: untried,
            failed: nextFailed,
            showingError: false,
            lastReason: null,
          },
          action: { type: 'switch', provider: untried },
        };
      }
      return retryFromPreferred(state);
    }

    case 'retry':
      return retryFromPreferred(state);

    case 'user-picked':
      return {
        state: {
          ...state,
          current: event.provider,
          failed: new Set<T>(),
          showingError: false,
          lastReason: null,
        },
        action: { type: 'switch', provider: event.provider },
      };

    case 'reset':
      return {
        state: {
          ...state,
          current: event.current !== undefined ? event.current : state.current,
          failed: new Set<T>(),
          showingError: false,
          lastReason: null,
        },
        action: { type: 'stay' },
      };
  }
}
