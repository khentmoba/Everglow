// Port of lib/shared/widgets/everglow/everglow_marquee.dart.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useViewport } from '../../core/system/viewport';
import { reduceAmbientMotion } from '../../core/theme/motion';
import { startVisibleRaf } from '../../core/utils/liveSource';

const MARQUEE_PX_PER_SEC = 34;
const MARQUEE_GAP = 12;

export function EverglowMarquee({ children, height }: { children: ReactNode[]; height: number }) {
  const { width: viewportWidth, height: viewportHeight } = useViewport();
  const reduceAmbient = reduceAmbientMotion(viewportWidth, viewportHeight);
  const outerRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const firstSetRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [touchPaused, setTouchPaused] = useState(false);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  const [interSetGap, setInterSetGap] = useState(MARQUEE_GAP);
  const offsetRef = useRef(0);
  const loopWidthRef = useRef(0);

  useEffect(() => {
    if (reduceAmbient) return;
    const outer = outerRef.current;
    if (!outer || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        setVisible(entries.some((e) => e.isIntersecting));
      },
      { rootMargin: '150px 0px' },
    );
    io.observe(outer);
    return () => io.disconnect();
  }, [reduceAmbient]);

  useEffect(() => {
    if (reduceAmbient || children.length === 0) return;
    const measure = () => {
      const outer = outerRef.current;
      const setEl = firstSetRef.current;
      if (!outer || !setEl) return;
      const vw = outer.clientWidth;
      const setWidth = setEl.scrollWidth;
      if (vw <= 0 || setWidth <= 0) return;
      const isShort = setWidth < vw;
      const gap = isShort ? vw - setWidth + MARQUEE_GAP : MARQUEE_GAP;
      const loopW = Math.max(1, setWidth + gap);
      loopWidthRef.current = loopW;
      setInterSetGap(gap);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && outerRef.current) ro.observe(outerRef.current);
    if (ro && firstSetRef.current) ro.observe(firstSetRef.current);
    return () => ro?.disconnect();
  }, [reduceAmbient, children.length]);

  useEffect(() => {
    if (reduceAmbient || children.length === 0 || hovered || touchPaused || !visible) return;
    let lastTs = performance.now();
    return startVisibleRaf(
      (now) => {
        const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
        lastTs = now;
        const loopW = loopWidthRef.current;
        if (loopW > 1 && trackRef.current) {
          offsetRef.current = (offsetRef.current + MARQUEE_PX_PER_SEC * dt) % loopW;
          trackRef.current.style.transform = `translate3d(${-offsetRef.current.toFixed(2)}px, 0, 0)`;
        }
      },
      () => {
        lastTs = performance.now();
      },
    );
  }, [reduceAmbient, children.length, hovered, touchPaused, visible]);

  if (children.length === 0) return null;

  if (reduceAmbient) {
    return (
      <div
        className="no-scrollbar"
        style={{
          overflowX: 'auto',
          height,
          paddingTop: 10,
          paddingBottom: 6,
          marginTop: -10,
          marginBottom: -6,
          boxSizing: 'content-box',
        }}
      >
        <div style={{ display: 'flex', gap: MARQUEE_GAP, width: 'max-content', height: '100%', alignItems: 'center' }}>
          {children}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={outerRef}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onTouchStart={() => setTouchPaused(true)}
      onTouchEnd={() => setTouchPaused(false)}
      onTouchCancel={() => setTouchPaused(false)}
      style={{
        position: 'relative',
        height,
        paddingTop: 10,
        paddingBottom: 6,
        marginTop: -10,
        marginBottom: -6,
        boxSizing: 'content-box',
        overflow: 'hidden',
        maskImage: 'linear-gradient(to right, transparent 0%, black 3.5%, black 96.5%, transparent 100%)',
        WebkitMaskImage: 'linear-gradient(to right, transparent 0%, black 3.5%, black 96.5%, transparent 100%)',
      }}
    >
      <div
        ref={trackRef}
        style={{
          display: 'flex',
          alignItems: 'center',
          height: '100%',
          width: 'max-content',
          willChange: 'transform',
        }}
      >
        {[0, 1].map((setIdx) => (
          <div
            key={setIdx}
            ref={setIdx === 0 ? firstSetRef : undefined}
            aria-hidden={setIdx > 0 || undefined}
            inert={setIdx > 0 || undefined}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: MARQUEE_GAP,
              marginRight: interSetGap,
              flexShrink: 0,
            }}
          >
            {children}
          </div>
        ))}
      </div>
    </div>
  );
}
