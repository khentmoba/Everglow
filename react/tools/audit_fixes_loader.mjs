// Mock loader for audit_fixes.test.mjs: intercepts Firebase + app singletons
// so the real service modules can run under node:test. State for the
// global-chat dedupe test lives on globalThis.__gc (set by the test).
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'firebase/firestore') return { url: 'mock:firestore', shortCircuit: true };
  if (specifier.endsWith('/agent/agentMode')) return { url: 'mock:agentMode', shortCircuit: true };
  if (specifier.endsWith('/services/firebase')) return { url: 'mock:firebase', shortCircuit: true };
  if (specifier.endsWith('/services/firebaseApp')) return { url: 'mock:firebaseApp', shortCircuit: true };
  if (specifier.endsWith('/system/logger')) return { url: 'mock:logger', shortCircuit: true };
  if (specifier.endsWith('/utils/liveSource')) return { url: 'mock:liveSource', shortCircuit: true };
  if (specifier.endsWith('/utils/mediaToken')) return { url: 'mock:mediaToken', shortCircuit: true };
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (!url.startsWith('mock:')) return nextLoad(url, context);
  if (url === 'mock:firestore') {
    return {
      format: 'module',
      shortCircuit: true,
      source: [
        'export const addDoc = async () => ({ id: "added" });',
        'export const collection = () => ({});',
        'export const deleteDoc = async () => {};',
        'export const doc = (db, col, id) => ({ col, id: id ?? null });',
        'export const getDoc = async (ref) => ({ exists: () => globalThis.__gc.docExists, ref });',
        'export const getDocs = async () => ({ docs: [], empty: true });',
        'export const limit = (n) => ({ part: "limit", n });',
        'export const onSnapshot = () => () => {};',
        'export const orderBy = () => ({ part: "orderBy" });',
        'export const query = (...p) => p;',
        'export const serverTimestamp = () => ({ server: true });',
        'export const setDoc = async (ref, payload) => { globalThis.__gc.setDocCalls.push({ ref, payload }); globalThis.__gc.docExists = true; };',
        'export const Timestamp = { fromDate: (d) => d, now: () => new Date() };',
        'export const writeBatch = () => ({ delete() {}, commit: async () => {} });',
      ].join('\n'),
    };
  }
  if (url === 'mock:agentMode') {
    return { format: 'module', shortCircuit: true, source: 'export const AgentMode = { demo: false, isActive: { value: false } };' };
  }
  if (url === 'mock:firebase') {
    return { format: 'module', shortCircuit: true, source: 'export const db = {}; export const auth = { currentUser: null };' };
  }
  if (url === 'mock:firebaseApp') {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'import * as fs from "firebase/firestore"; export const loadFirestore = async () => ({ db: {}, fs }); export const loadFirestoreLite = async () => ({ db: {}, fs });',
    };
  }
  if (url === 'mock:logger') {
    return { format: 'module', shortCircuit: true, source: 'export const Logger = { e() {}, w() {}, i() {} };' };
  }
  if (url === 'mock:liveSource') {
    return {
      format: 'module',
      shortCircuit: true,
      source: [
        'export class Changes { constructor(read) { this.read = read; } emit() {} source = () => () => {}; }',
        'export function just(v) { return (l) => { l.data(v); return () => {}; }; }',
        'export function snapshots() { return () => () => {}; }',
        'export function withFirestoreTimeout(s) { return s; }',
        'export function withGetTimeout(p) { return p; }',
        'export function isPermissionDeniedError(e) { return !!e && typeof e === \'object\' && e.code === \'permission-denied\'; }',
        'export function lazySource() { return () => () => {}; }',
      ].join('\n'),
    };
  }
  if (url === 'mock:mediaToken') {
    return { format: 'module', shortCircuit: true, source: 'export function stripMediaToken(u) { return u; }' };
  }
  throw new Error(url);
}
