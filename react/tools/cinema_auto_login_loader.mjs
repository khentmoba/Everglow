// Mock loader for cinema_auto_login.test.mjs: feeds auth.ts a restored
// anonymous Firebase session so the startup auto-login guard can be tested
// without a live Firebase project.
import { existsSync } from 'node:fs';
import { dirname, extname, resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { load as loadTs } from './ai_chat_ts_loader.mjs';

export async function resolve(specifier, context, nextResolve) {
  if (specifier === './firebaseAuthApi' || specifier.endsWith('/services/firebaseAuthApi')) {
    return { url: 'mock:authApi', shortCircuit: true };
  }
  if (specifier === './notifications' || specifier.endsWith('/services/notifications')) {
    return { url: 'mock:notifications', shortCircuit: true };
  }
  if (specifier.endsWith('/agent/agentMode')) return { url: 'mock:agentMode', shortCircuit: true };
  if (specifier.endsWith('/system/logger')) return { url: 'mock:logger', shortCircuit: true };
  if (specifier.endsWith('/utils/mediaToken')) return { url: 'mock:mediaToken', shortCircuit: true };
  if (specifier.endsWith('/utils/liveSource')) return { url: 'mock:liveSource', shortCircuit: true };
  if (
    specifier.startsWith('.') &&
    !extname(specifier) &&
    context.parentURL?.startsWith('file:') &&
    /\.tsx?(\?|$)/.test(context.parentURL)
  ) {
    const path = resolvePath(dirname(fileURLToPath(context.parentURL)), specifier);
    for (const extension of ['.ts', '.tsx', '.js', '.jsx']) {
      if (existsSync(path + extension)) return { url: pathToFileURL(path + extension).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (!url.startsWith('mock:')) return loadTs(url, context, nextLoad);
  if (url === 'mock:authApi') {
    return {
      format: 'module',
      shortCircuit: true,
      source: `
        const state = () => globalThis.__authRestore;
        export const auth = {
          get currentUser() { return state().user; },
          authStateReady: async () => {},
        };
        export function onAuthStateChanged(_auth, cb) {
          state().authCallbacks.push(cb);
          queueMicrotask(() => cb(state().user));
          return () => {};
        }
        export function onIdTokenChanged(_auth, cb) {
          state().tokenCallbacks.push(cb);
          return () => {};
        }
        export async function signInWithCustomToken(_auth, token) {
          state().user = { uid: 'member-uid', isAnonymous: false, getIdTokenResult: async () => ({ claims: { username: state().username }, signInProvider: 'custom' }) };
          state().signOutCalls = 0;
          return state().user;
        }
        export async function signOut() {
          state().signOutCalls++;
          state().user = null;
          for (const cb of state().authCallbacks) cb(null);
        }
      `,
    };
  }
  if (url === 'mock:notifications') {
    return { format: 'module', shortCircuit: true, source: 'export const notificationService = { syncAuthSession() {} };' };
  }
  if (url === 'mock:agentMode') {
    return { format: 'module', shortCircuit: true, source: 'export const AgentMode = { isActive: { value: false } };' };
  }
  if (url === 'mock:logger') {
    return { format: 'module', shortCircuit: true, source: 'export const Logger = { e() {}, w() {}, i() {} };' };
  }
  if (url === 'mock:mediaToken') {
    return { format: 'module', shortCircuit: true, source: 'export function setCachedMediaToken() {}' };
  }
  if (url === 'mock:liveSource') {
    return {
      format: 'module',
      shortCircuit: true,
      source: [
        'export function clearInstantSnapshots() {}',
        'export function withGetTimeout(p) { return p; }',
      ].join('\n'),
    };
  }
  throw new Error(url);
}
