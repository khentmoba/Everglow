// Port of lib/features/books/data/services/web_tts_service_web.dart.
// Long chapters are split so mobile speechSynthesis keeps running, and each
// utterance drives the next through onend (with a watchdog for browsers that
// never fire it). Pause/resume and a per-character boundary callback let the
// reader show play/pause state and follow the narration.
type SpeakOptions = {
  rate?: number;
  onBoundary?: (charIndex: number) => void;
  onComplete?: () => void;
};

const CHUNK_SIZE = 1600;

let chunks: string[] = [];
let chunkOffsets: number[] = [];
let chunkIdx = 0;
let current: SpeechSynthesisUtterance | null = null;
let activeOnComplete: (() => void) | undefined;
let session = 0;
let currentSession = 0;
let active = false;
let watchdog: number | null = null;
let idleTicks = 0;
let rate = 1.0;
let voiceURI = '';

const supported = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

function chunkTextWithOffsets(text: string): { chunks: string[]; offsets: number[] } {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const chunks: string[] = [];
  const offsets: number[] = [];
  let rest = normalized;
  let consumed = 0;
  while (rest.length > CHUNK_SIZE) {
    let cut = rest.lastIndexOf('. ', CHUNK_SIZE);
    if (cut < CHUNK_SIZE * 0.4) cut = rest.lastIndexOf(' ', CHUNK_SIZE);
    if (cut < CHUNK_SIZE * 0.4) cut = CHUNK_SIZE;
    const rawSlice = rest.slice(0, cut + 1);
    const chunk = rawSlice.trim();
    // Real start index of this trimmed chunk in the normalized text,
    // measured from the chars actually dropped while slicing.
    const leadingTrim = rawSlice.length - rawSlice.trimStart().length;
    offsets.push(consumed + leadingTrim);
    chunks.push(chunk);
    const remainder = rest.slice(cut + 1);
    const remainderTrimmed = remainder.trimStart();
    const gapDropped = remainder.length - remainderTrimmed.length;
    consumed += (cut + 1) + gapDropped;
    rest = remainderTrimmed;
  }
  if (rest) {
    offsets.push(consumed);
    chunks.push(rest);
  }
  return { chunks, offsets };
}

function chunkText(text: string): string[] {
  return chunkTextWithOffsets(text).chunks;
}
void chunkText;

function clearWatchdog() {
  if (watchdog != null) window.clearInterval(watchdog);
  watchdog = null;
}

function stopInternal() {
  const prevOnComplete = activeOnComplete;
  activeOnComplete = undefined;
  active = false;
  session++;
  chunks = [];
  chunkOffsets = [];
  chunkIdx = 0;
  current = null;
  clearWatchdog();
  if (supported()) window.speechSynthesis.cancel();
  prevOnComplete?.();
}

function finishChunk(opts: SpeakOptions, token: number) {
  if (!active || token !== currentSession) return;
  chunkIdx++;
  if (chunkIdx < chunks.length) {
    speakCurrent(opts);
  } else {
    active = false;
    current = null;
    activeOnComplete = undefined;
    clearWatchdog();
    opts.onComplete?.();
  }
}

function speakCurrent(opts: SpeakOptions) {
  const token = ++session;
  currentSession = token;
  const text = chunks[chunkIdx] ?? '';
  const offset = chunkOffsets[chunkIdx] ?? 0;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = rate;
  utterance.pitch = 1;
  utterance.volume = 1;
  utterance.onend = () => finishChunk(opts, token);
  utterance.onerror = () => finishChunk(opts, token);
  utterance.onboundary = (e) => {
    if (token === currentSession) opts.onBoundary?.(offset + e.charIndex);
  };
  if (voiceURI) {
    const chosen = window.speechSynthesis.getVoices().find((v) => v.voiceURI === voiceURI);
    if (chosen) utterance.voice = chosen;
  }
  current = utterance;
  idleTicks = 0;
  window.speechSynthesis.speak(utterance);
}

function startWatchdog(opts: SpeakOptions) {
  clearWatchdog();
  watchdog = window.setInterval(() => {
    if (!active) {
      clearWatchdog();
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) return;
    if (window.speechSynthesis.speaking || window.speechSynthesis.paused) {
      idleTicks = 0;
      return;
    }
    idleTicks++;
    if (idleTicks >= 3) finishChunk(opts, currentSession);
  }, 500);
}

export const WebTts = {
  get isSupported() {
    return supported();
  },
  get isSpeaking() {
    return supported() && window.speechSynthesis.speaking;
  },
  get isPaused() {
    return supported() && window.speechSynthesis.paused;
  },
  get rate() {
    return rate;
  },
  get voices(): { uri: string; name: string; lang: string }[] {
    if (!supported()) return [];
    return window.speechSynthesis.getVoices().map((v) => ({ uri: v.voiceURI, name: v.name, lang: v.lang }));
  },
  setVoice(uri: string) {
    voiceURI = uri;
  },

  speak(text: string, opts: SpeakOptions = {}) {
    if (!supported() || text.trim() === '') return;
    stopInternal();
    rate = opts.rate ?? 1;
    const chunked = chunkTextWithOffsets(text);
    chunks = chunked.chunks;
    // Real start indexes measured while slicing; assuming length+1 drifted
    // +1 per hard cut where the spoken gap is 0 chars.
    chunkOffsets = chunked.offsets;
    chunkIdx = 0;
    active = true;
    activeOnComplete = opts.onComplete;
    speakCurrent(opts);
    startWatchdog(opts);
  },

  pause() {
    if (supported() && window.speechSynthesis.speaking) window.speechSynthesis.pause();
  },

  resume() {
    if (supported() && window.speechSynthesis.paused) window.speechSynthesis.resume();
  },

  setRate(next: number) {
    rate = next;
    if (current) current.rate = next;
  },

  stop() {
    stopInternal();
  },
};
