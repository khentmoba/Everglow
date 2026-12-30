import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import { stripMediaToken } from '../../core/utils/mediaToken';
import { Icon } from '../../shared/widgets/Icon';
import { KATANA_CDN_MAX_FALLBACK_STEP, katanaCdnFallback, proxyKatanaImageUrl, resolveCorsProxyImageUrl } from './katanaService';
import { KatanaColors, KatanaType } from './katanaTokens';
import type { FitMode } from './readerSettings';
import { WIDE_ASPECT_THRESHOLD, type GuidedPanelRect } from './readerSpread';

const loadedReaderUrls = new Set<string>();
function rememberLoadedReaderUrl(url: string): void {
  const key = stripMediaToken(url);
  if (!key || loadedReaderUrls.has(key)) return;
  if (loadedReaderUrls.size >= 500) {
    const oldest = loadedReaderUrls.values().next().value;
    if (oldest) loadedReaderUrls.delete(oldest);
  }
  loadedReaderUrls.add(key);
}

export function isCorsEnabledReaderUrl(url: string): boolean {
  if (!url) return false;
  return (
    url.includes('proxyMangaKatana') ||
    url.includes('proxyMangaImage') ||
    url.includes('proxyMangaKakalotImage') ||
    url.includes('proxyScanlation')
  );
}

export function normalizeAssetUrl(src: string): string {
  if (src.startsWith('assets/')) return `/${src.slice('assets/'.length)}`;
  return src;
}

export function resolveReaderImageUrl(src: string, step = 0): string {
  if (!src) return '';
  if (src.startsWith('blob:') || src.startsWith('data:') || src.startsWith('/')) {
    return normalizeAssetUrl(src);
  }
  return proxyKatanaImageUrl(katanaCdnFallback(src, step));
}

interface CropInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface SampleAnalysis {
  insets: CropInsets | null;
  edgeColor: string | null;
  panels: GuidedPanelRect[];
}

/**
 * Samples a small offscreen canvas to detect uniform white/black scan margins (max 14%/side),
 * the dominant edge color for adaptive "Smart Background" matching (Komikku/TachiyomiSY style),
 * AND horizontal/vertical panel gutter lines for Guided Panel Zoom.
 */
function analyzePageCanvas(img: HTMLImageElement): SampleAnalysis {
  try {
    const sampleW = 32;
    const sampleH = Math.max(24, Math.min(64, Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * sampleW)));
    const canvas = document.createElement('canvas');
    canvas.width = sampleW;
    canvas.height = sampleH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { insets: null, edgeColor: null, panels: [] };
    ctx.drawImage(img, 0, 0, sampleW, sampleH);
    const data = ctx.getImageData(0, 0, sampleW, sampleH).data;

    // Sample perimeter pixels for adaptive background tint
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;
    const addPx = (x: number, y: number) => {
      const i = (y * sampleW + x) * 4;
      rSum += data[i];
      gSum += data[i + 1];
      bSum += data[i + 2];
      count++;
    };
    for (let x = 0; x < sampleW; x += 4) {
      addPx(x, 0);
      addPx(x, sampleH - 1);
    }
    for (let y = 0; y < sampleH; y += 4) {
      addPx(0, y);
      addPx(sampleW - 1, y);
    }
    const edgeColor =
      count > 0
        ? `rgb(${Math.round(rSum / count)}, ${Math.round(gSum / count)}, ${Math.round(bSum / count)})`
        : null;

    const isBorderPixel = (x: number, y: number): boolean => {
      const i = (y * sampleW + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const maxDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
      if (maxDiff > 22) return false;
      const lum = (r + g + b) / 3;
      return lum >= 232 || lum <= 22;
    };

    let minX = sampleW;
    let maxX = -1;
    let minY = sampleH;
    let maxY = -1;
    for (let y = 0; y < sampleH; y += 2) {
      for (let x = 0; x < sampleW; x += 2) {
        if (!isBorderPixel(x, y)) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX <= minX || maxY <= minY) return { insets: null, edgeColor, panels: [] };

    const maxPct = 14;
    const insets: CropInsets = {
      top: Number(Math.min(maxPct, (minY / sampleH) * 100).toFixed(2)),
      bottom: Number(Math.min(maxPct, ((sampleH - 1 - maxY) / sampleH) * 100).toFixed(2)),
      left: Number(Math.min(maxPct, (minX / sampleW) * 100).toFixed(2)),
      right: Number(Math.min(maxPct, ((sampleW - 1 - maxX) / sampleW) * 100).toFixed(2)),
    };

    // Detect horizontal & vertical gutter lines inside [minX..maxX, minY..maxY] for Guided Panel Zoom
    const panels: GuidedPanelRect[] = [];
    const contentW = Math.max(1, maxX - minX + 1);
    const contentH = Math.max(1, maxY - minY + 1);
    const minRowH = Math.max(8, Math.round(contentH * 0.16));
    const minColW = Math.max(10, Math.round(contentW * 0.22));
    const yCuts: number[] = [minY];
    let yGutterStart = -1;
    for (let y = minY + minRowH; y <= maxY - minRowH; y++) {
      let gutterPx = 0;
      let totalPx = 0;
      for (let x = minX; x <= maxX; x += 2) {
        totalPx++;
        if (isBorderPixel(x, y)) gutterPx++;
      }
      const isGutterRow = totalPx > 0 && gutterPx / totalPx >= 0.86;
      if (isGutterRow) {
        if (yGutterStart < 0) yGutterStart = y;
      } else if (yGutterStart >= 0) {
        const midY = Math.round((yGutterStart + y - 1) / 2);
        if (midY - yCuts[yCuts.length - 1] >= minRowH && yCuts.length < 4) {
          yCuts.push(midY);
        }
        yGutterStart = -1;
      }
    }
    yCuts.push(maxY);

    for (let r = 0; r < yCuts.length - 1; r++) {
      const ry0 = yCuts[r];
      const ry1 = yCuts[r + 1];
      if (ry1 - ry0 < minRowH) continue;
      const xCuts: number[] = [minX];
      let xGutterStart = -1;
      for (let x = minX + minColW; x <= maxX - minColW; x++) {
        let gutterPx = 0;
        let totalPx = 0;
        for (let y = ry0; y <= ry1; y += 2) {
          totalPx++;
          if (isBorderPixel(x, y)) gutterPx++;
        }
        const isGutterCol = totalPx > 0 && gutterPx / totalPx >= 0.85;
        if (isGutterCol) {
          if (xGutterStart < 0) xGutterStart = x;
        } else if (xGutterStart >= 0) {
          const midX = Math.round((xGutterStart + x - 1) / 2);
          if (midX - xCuts[xCuts.length - 1] >= minColW && xCuts.length < 3) {
            xCuts.push(midX);
          }
          xGutterStart = -1;
        }
      }
      xCuts.push(maxX);

      for (let c = 0; c < xCuts.length - 1; c++) {
        const cx0 = xCuts[c];
        const cx1 = xCuts[c + 1];
        const nx0 = Math.max(0, cx0 / sampleW - 0.025);
        const ny0 = Math.max(0, ry0 / sampleH - 0.02);
        const nx1 = Math.min(1, cx1 / sampleW + 0.025);
        const ny1 = Math.min(1, ry1 / sampleH + 0.02);
        panels.push({
          x: Number(nx0.toFixed(3)),
          y: Number(ny0.toFixed(3)),
          w: Number(Math.max(0.18, nx1 - nx0).toFixed(3)),
          h: Number(Math.max(0.14, ny1 - ny0).toFixed(3)),
        });
      }
    }

    return {
      insets: insets.top + insets.bottom + insets.left + insets.right < 1 ? null : insets,
      edgeColor,
      panels,
    };
  } catch {
    return { insets: null, edgeColor: null, panels: [] };
  }
}

export interface ReaderPageImageProps {
  src: string;
  pageNumber: number;
  fitMode: FitMode;
  isWebtoon: boolean;
  isDoubleSpread?: boolean;
  cropHalf?: 'left' | 'right';
  rotateWide?: boolean;
  eager?: boolean;
  lowPriority?: boolean;
  cropBorders?: boolean;
  knownAspect?: number;
  defaultAspect?: number;
  containerWidth?: number;
  reloadToken?: number;
  sampleEdgeColor?: boolean;
  detectPanels?: boolean;
  colorFilter?: string;
  onDimensions?: (naturalWidth: number, naturalHeight: number) => void;
  onEdgeColor?: (cssColor: string) => void;
  onPanelsDetected?: (panels: GuidedPanelRect[]) => void;
  onCdnStepResolved?: (step: number) => void;
  onErrorChange?: (errored: boolean) => void;
  onLongPress?: (resolvedUrl: string, pageNumber: number) => void;
}

const ReaderPageImageImpl = function ReaderPageImage({
  src,
  pageNumber,
  fitMode,
  isWebtoon,
  isDoubleSpread = false,
  cropHalf,
  rotateWide = false,
  eager = false,
  lowPriority = false,
  cropBorders = false,
  knownAspect,
  defaultAspect = 0.68,
  containerWidth: _containerWidth = 430,
  reloadToken = 0,
  sampleEdgeColor = false,
  detectPanels = false,
  colorFilter,
  onDimensions,
  onEdgeColor,
  onPanelsDetected,
  onCdnStepResolved,
  onErrorChange,
  onLongPress,
}: ReaderPageImageProps) {
  const callbacksRef = useRef({
    onDimensions,
    onEdgeColor,
    onPanelsDetected,
    onCdnStepResolved,
    onErrorChange,
    onLongPress,
  });
  useEffect(() => {
    callbacksRef.current = {
      onDimensions,
      onEdgeColor,
      onPanelsDetected,
      onCdnStepResolved,
      onErrorChange,
      onLongPress,
    };
  }, [onDimensions, onEdgeColor, onPanelsDetected, onCdnStepResolved, onErrorChange, onLongPress]);

  const [step, setStep] = useState(0);
  const [retryCount, setRetryCount] = useState(0);
  const [loadTick, setLoadTick] = useState(0);
  const initialResolved = resolveReaderImageUrl(src, 0);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(() =>
    loadedReaderUrls.has(initialResolved) ? 'loaded' : 'loading',
  );
  const [hasNaturalDims, setHasNaturalDims] = useState(false);
  const [aspect, setAspect] = useState<number | undefined>(knownAspect);
  const [cropInsets, setCropInsets] = useState<CropInsets | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const dimsReportedRef = useRef(false);
  const longPressTimer = useRef<number | null>(null);
  const touchMoved = useRef(false);

  useEffect(() => {
    setStep(0);
    setCropInsets(null);
    dimsReportedRef.current = false;
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      rememberLoadedReaderUrl(img.currentSrc || resolveReaderImageUrl(src, 0));
      setStatus('loaded');
      setHasNaturalDims(true);
      callbacksRef.current.onErrorChange?.(false);
      callbacksRef.current.onCdnStepResolved?.(0);
      const ratio = img.naturalWidth / img.naturalHeight;
      setAspect(ratio);
      if (!dimsReportedRef.current) {
        dimsReportedRef.current = true;
        callbacksRef.current.onDimensions?.(img.naturalWidth, img.naturalHeight);
      }
      return;
    }
    if (loadedReaderUrls.has(stripMediaToken(resolveReaderImageUrl(src, 0))) && reloadToken === 0) {
      setStatus('loaded');
      setHasNaturalDims(false);
      // Previously-loaded URL remounted in a fresh component (chapter
      // reopen / seamless remount): the img may not be decoded yet, so the
      // guessed aspect still reserves space. When the image actually
      // decodes, report its natural dims so the parent can re-anchor for
      // the height change instead of silently teleporting the reader.
      // Guard with a once-flag shared with handleLoad: the native load
      // listener and React's synthetic onLoad fire for the same load, and
      // a second above-anchor report would fold the settle delta twice.
      const probe = () => {
        if (dimsReportedRef.current) return;
        const current = imgRef.current;
        if (current && current.complete && current.naturalWidth > 0 && current.naturalHeight > 0) {
          dimsReportedRef.current = true;
          setHasNaturalDims(true);
          const ratio = current.naturalWidth / current.naturalHeight;
          setAspect(ratio);
          callbacksRef.current.onDimensions?.(current.naturalWidth, current.naturalHeight);
        }
      };
      const onLoad = () => {
        probe();
      };
      const current = imgRef.current;
      if (current) current.addEventListener('load', onLoad);
      const retry = window.setTimeout(probe, 300);
      return () => {
        window.clearTimeout(retry);
        current?.removeEventListener('load', onLoad);
      };
    }
    setStatus('loading');
    setHasNaturalDims(false);
  }, [src, reloadToken]);

  useEffect(() => {
    if (knownAspect && !aspect) setAspect(knownAspect);
  }, [knownAspect, aspect]);

  const baseResolved = resolveReaderImageUrl(src, step);
  const resolved =
    retryCount > 0 && baseResolved && !baseResolved.startsWith('blob:') && !baseResolved.startsWith('data:')
      ? `${baseResolved}${baseResolved.includes('?') ? '&' : '?'}_r=${retryCount}`
      : baseResolved;
  // Evicted offline page: src='' placeholder kept by the reader so page
  // indices stay aligned. Render the retry tile in place instead of an
  // <img src=""> (which resolves to the page URL and spams an error).
  const isMissingPage = !src;

  // Report the evicted page to the parent once so its failed-page tracking
  // (and retry-all) includes it. The reset effect below would otherwise park
  // status at 'loading' forever for src=''.
  useEffect(() => {
    if (isMissingPage) callbacksRef.current.onErrorChange?.(true);
  }, [isMissingPage, pageNumber]);

  // Catch cached/data-URL images that finish decoding before React attaches or flushes the reset effect.
  useEffect(() => {
    const img = imgRef.current;
    if (dimsReportedRef.current) return;
    if ((status === 'loading' || !hasNaturalDims) && img && img.complete && img.naturalWidth > 0) {
      dimsReportedRef.current = true;
      rememberLoadedReaderUrl(resolved);
      setStatus('loaded');
      setHasNaturalDims(true);
      callbacksRef.current.onErrorChange?.(false);
      callbacksRef.current.onCdnStepResolved?.(step);
      const ratio = img.naturalWidth / img.naturalHeight;
      setAspect(ratio);
      callbacksRef.current.onDimensions?.(img.naturalWidth, img.naturalHeight);
    }
  }, [resolved, reloadToken, status, hasNaturalDims, step]);

  const shouldCrop = cropBorders;
  const needsCanvasSample = shouldCrop || sampleEdgeColor || detectPanels;
  const useCorsAttr = isCorsEnabledReaderUrl(resolved);

  useEffect(() => {
    if (!needsCanvasSample || status !== 'loaded') {
      if (!shouldCrop) setCropInsets(null);
      return;
    }
    const img = imgRef.current;
    if (!img) return;
    let alive = true;
    let cancelIdle: (() => void) | null = null;
    const scheduleIdle = (fn: () => void) => {
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (typeof ric === 'function') {
        const id = ric(fn, { timeout: 400 });
        return () => {
          const cic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
          cic?.(id);
        };
      }
      const id = window.setTimeout(fn, 40);
      return () => window.clearTimeout(id);
    };
    const applyAnalysis = (res: SampleAnalysis) => {
      if (!alive) return;
      if (shouldCrop) setCropInsets(res.insets);
      if (sampleEdgeColor && res.edgeColor) callbacksRef.current.onEdgeColor?.(res.edgeColor);
      if (detectPanels && res.panels.length >= 2) callbacksRef.current.onPanelsDetected?.(res.panels);
    };
    const isLocalUrl = resolved.startsWith('data:') || resolved.startsWith('blob:') || resolved.startsWith('/');
    if (isLocalUrl || useCorsAttr) {
      if (!img.complete || img.naturalWidth === 0) return;
      cancelIdle = scheduleIdle(() => {
        if (!alive || !img.complete || img.naturalWidth === 0) return;
        applyAnalysis(analyzePageCanvas(img));
      });
      return () => {
        alive = false;
        cancelIdle?.();
      };
    }
    // Non-proxy remote fallback: probe via detached CORS image routed through Everglow's CORS-enabled image proxy.
    const probe = new Image();
    probe.decoding = 'async';
    probe.crossOrigin = 'anonymous';
    probe.onload = () => {
      if (!alive) return;
      cancelIdle = scheduleIdle(() => {
        if (alive) applyAnalysis(analyzePageCanvas(probe));
      });
    };
    probe.onerror = () => {
      if (alive && shouldCrop) setCropInsets(null);
    };
    probe.src = resolveCorsProxyImageUrl(resolved);
    return () => {
      alive = false;
      cancelIdle?.();
    };
  }, [needsCanvasSample, shouldCrop, sampleEdgeColor, detectPanels, status, resolved, useCorsAttr, loadTick]);

  useEffect(() => () => {
    if (longPressTimer.current != null) window.clearTimeout(longPressTimer.current);
  }, []);

  const handleRetry = (e: React.MouseEvent) => {
    e.stopPropagation();
    setStep(0);
    setStatus('loading');
    setRetryCount((c) => c + 1);
  };

  const handleError = () => {
    if (step < KATANA_CDN_MAX_FALLBACK_STEP && !src.startsWith('blob:') && !src.startsWith('data:') && !src.startsWith('/')) {
      setStep((s) => s + 1);
    } else {
      setStatus('error');
      callbacksRef.current.onErrorChange?.(true);
    }
  };

  const handleLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    rememberLoadedReaderUrl(resolved);
    setStatus('loaded');
    setLoadTick((n) => n + 1);
    callbacksRef.current.onErrorChange?.(false);
    callbacksRef.current.onCdnStepResolved?.(step);
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setHasNaturalDims(true);
      const ratio = img.naturalWidth / img.naturalHeight;
      setAspect(ratio);
      if (!dimsReportedRef.current) {
        dimsReportedRef.current = true;
        callbacksRef.current.onDimensions?.(img.naturalWidth, img.naturalHeight);
      }
    }
  };

  const clearLongPress = () => {
    if (longPressTimer.current != null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const startLongPress = () => {
    if (!callbacksRef.current.onLongPress) return;
    touchMoved.current = false;
    clearLongPress();
    longPressTimer.current = window.setTimeout(() => {
      if (!touchMoved.current) callbacksRef.current.onLongPress?.(resolved, pageNumber);
    }, 520);
  };

  const isWide = (aspect ?? 0) >= WIDE_ASPECT_THRESHOLD;
  const effectiveFit: Exclude<FitMode, 'smart-fit'> =
    fitMode === 'smart-fit' ? (isWide && !cropHalf ? 'fit-screen' : 'fit-width') : fitMode;

  const shouldRotate = rotateWide && !isWebtoon && !isDoubleSpread && !cropHalf && isWide;

  const cropReclaimTransform = (() => {
    if (!shouldCrop || !cropInsets) return '';
    const hTrim = cropInsets.left + cropInsets.right;
    const vTrim = cropInsets.top + cropInsets.bottom;
    const scaleX = hTrim > 0 && hTrim < 28 ? 1 / (1 - hTrim / 100) : 1;
    const scaleY = vTrim > 0 && vTrim < 28 ? 1 / (1 - vTrim / 100) : 1;
    const reclaimScale = Math.min(1.3, Math.max(scaleX, scaleY));
    return reclaimScale > 1.005 ? `scale(${reclaimScale.toFixed(3)})` : '';
  })();

  const cropStyle: CSSProperties = shouldCrop && cropInsets
    ? {
        clipPath: `inset(${cropInsets.top}% ${cropInsets.right}% ${cropInsets.bottom}% ${cropInsets.left}%)`,
        transform: cropReclaimTransform || undefined,
        transformOrigin: 'center center',
      }
    : {};

  const composeTransform = (extra: string) => (cropReclaimTransform ? `${extra} ${cropReclaimTransform}` : extra);

  const imgStyle: CSSProperties = (() => {
    const base: CSSProperties = {
      display: 'block',
      userSelect: 'none',
      WebkitUserSelect: 'none',
      opacity: status === 'loaded' ? 1 : 0,
      transition: 'opacity 160ms ease',
      ...(colorFilter ? { filter: colorFilter } : {}),
      ...cropStyle,
    };

    if (cropHalf) {
      return {
        ...base,
        width: '200%',
        maxWidth: 'none',
        height: effectiveFit === 'fit-height' || effectiveFit === 'fit-screen' ? '100%' : 'auto',
        objectFit: 'contain',
        transform: composeTransform(cropHalf === 'right' ? 'translateX(-50%)' : 'translateX(0)'),
      };
    }

    if (shouldRotate) {
      return {
        ...base,
        maxWidth: '92dvh',
        maxHeight: '92vw',
        width: 'auto',
        height: 'auto',
        objectFit: 'contain',
        transform: composeTransform('rotate(90deg)'),
      };
    }

    if (isWebtoon) {
      if (effectiveFit === 'original') {
        return { ...base, width: 'auto', maxWidth: 'none', height: 'auto', margin: '0 auto' };
      }
      if (effectiveFit === 'fit-height') {
        return { ...base, height: '100dvh', width: 'auto', maxWidth: '100%', objectFit: 'contain', margin: '0 auto' };
      }
      return { ...base, width: '100%', height: 'auto', aspectRatio: String(Math.max(0.05, aspect ?? defaultAspect)) };
    }

    if (isDoubleSpread) {
      if (effectiveFit === 'fit-width') {
        return { ...base, width: '100%', height: 'auto', maxHeight: 'none', objectFit: 'contain' };
      }
      if (effectiveFit === 'original') {
        return { ...base, width: 'auto', height: 'auto', maxWidth: 'none', maxHeight: 'none' };
      }
      return {
        ...base,
        maxHeight: '100%',
        maxWidth: '100%',
        width: 'auto',
        height: effectiveFit === 'fit-height' ? '100%' : 'auto',
        objectFit: 'contain',
      };
    }

    switch (effectiveFit) {
      case 'fit-height':
        return { ...base, height: '100%', width: 'auto', maxWidth: '100%', objectFit: 'contain' };
      case 'fit-screen':
        return { ...base, maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto', objectFit: 'contain' };
      case 'stretch':
        return { ...base, width: '100%', height: '100%', objectFit: 'fill' };
      case 'original':
        return { ...base, width: 'auto', height: 'auto', maxWidth: 'none', maxHeight: 'none' };
      case 'fit-width':
      default:
        return { ...base, width: '100%', height: 'auto' };
    }
  })();

  // Keep the reserved aspect box even after natural dims arrive for
  // fit-width webtoon pages (matching the img aspectRatio above): the img
  // keeps its pre-settle height until React commits the new aspect, so a
  // late settle's height change lands AFTER handlePageDimensions captures
  // the scroll anchor (beforeTop/drift) instead of before it.
  const reserveBox = isWebtoon && effectiveFit === 'fit-width';
  const fallbackAspect = Math.max(0.05, aspect ?? defaultAspect);
  const wrapperStyle: CSSProperties = isWebtoon
    ? {
        position: 'relative',
        width: '100%',
        overflow: 'hidden',
        aspectRatio: reserveBox ? String(fallbackAspect) : !hasNaturalDims ? String(fallbackAspect) : undefined,
        background: status !== 'loaded' ? 'rgba(255, 255, 255, 0.03)' : undefined,
      }
    : cropHalf
      ? {
          position: 'relative',
          width: '100%',
          height: effectiveFit === 'fit-height' || effectiveFit === 'fit-screen' ? '100%' : 'auto',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-start',
        }
      : {
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'visible',
          width: isDoubleSpread ? '50%' : effectiveFit === 'fit-width' && !shouldRotate ? '100%' : 'auto',
          height: effectiveFit === 'fit-height' || effectiveFit === 'fit-screen' || shouldRotate ? '100%' : 'auto',
          maxWidth: '100%',
          maxHeight: effectiveFit === 'fit-height' || effectiveFit === 'fit-screen' || shouldRotate ? '100%' : undefined,
          minHeight: status !== 'loaded' ? 280 : undefined,
          minWidth: status !== 'loaded' && !isDoubleSpread ? 220 : undefined,
        };

  // WebKit skipped content does not reliably reserve its aspect box, so
  // rect measurements inherit wrong heights (iOS has no content-visibility
  // guard — see the gallery carve-out). Enable only where supported, always
  // with an intrinsic-size reserve matching the aspect box.
  const supportsCV =
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('content-visibility', 'auto');
  const cvStyle: CSSProperties = isWebtoon && supportsCV ? { contentVisibility: 'auto', containIntrinsicSize: `auto ${Math.round(_containerWidth / Math.max(0.05, fallbackAspect))}px` } : {};

  return (
    <div
      style={{ ...wrapperStyle, ...cvStyle }}
      onTouchStart={startLongPress}
      onTouchMove={() => {
        touchMoved.current = true;
        clearLongPress();
      }}
      onTouchEnd={clearLongPress}
      onTouchCancel={clearLongPress}
      onContextMenu={(e) => {
        if (!onLongPress) return;
        e.preventDefault();
        onLongPress(resolved, pageNumber);
      }}
    >
      {status === 'loading' && !isMissingPage && (
        <div
          className="anx-shimmer"
          aria-label={`Loading page ${pageNumber}`}
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            color: KatanaColors.textLight,
            pointerEvents: 'none',
          }}
        >
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              padding: '4px 10px',
              borderRadius: 99,
              background: 'rgba(9, 6, 12, 0.72)',
              border: `1px solid ${KatanaColors.border}`,
              color: KatanaColors.textMuted,
            }}
          >
            Page {pageNumber}
          </span>
        </div>
      )}

      {isMissingPage || status === 'error' ? (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            width: '100%',
            minHeight: 260,
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            background: KatanaColors.surface,
            border: `1px solid ${KatanaColors.border}`,
            borderRadius: isWebtoon ? 0 : 12,
            textAlign: 'center',
          }}
        >
          <Icon name="broken_image" size={32} color={KatanaColors.accentSoft} />
          <div style={{ ...KatanaType.title, fontSize: 14 }}>
            {isMissingPage ? `Page ${pageNumber} isn't downloaded` : `Page ${pageNumber} failed to load`}
          </div>
          <div style={{ ...KatanaType.small, maxWidth: 260 }}>
            {isMissingPage
              ? 'This page was evicted from the offline cache. Re-download the chapter to restore it.'
              : 'All image mirrors timed out. Tap below to retry or switch servers in settings.'}
          </div>
          {!isMissingPage && (
          <button
            type="button"
            className="bare-button player-focusable"
            onClick={handleRetry}
            style={{
              marginTop: 4,
              minHeight: 44,
              padding: '0 20px',
              borderRadius: 99,
              background: KatanaColors.accent,
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Icon name="refresh" size={18} color="#FFFFFF" />
            Retry Page {pageNumber}
          </button>
          )}
        </div>
      ) : (
        <img
          key={`${resolved}#${reloadToken}`}
          ref={imgRef}
          src={resolved}
          crossOrigin={useCorsAttr ? 'anonymous' : undefined}
          alt={cropHalf ? `Page ${pageNumber} (${cropHalf} half)` : `Page ${pageNumber}`}
          loading={eager ? 'eager' : 'lazy'}
          fetchPriority={lowPriority ? 'low' : eager ? 'high' : 'auto'}
          decoding="async"
          draggable={false}
          onLoad={handleLoad}
          onError={handleError}
          style={imgStyle}
        />
      )}
    </div>
  );
};

export const ReaderPageImage = memo(ReaderPageImageImpl);
