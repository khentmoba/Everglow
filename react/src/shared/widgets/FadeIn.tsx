// animate_do's FadeInDown / FadeInUp (package animate_do 3.3.9), as Flutter
// uses them: slides `from` px over `duration` with Curves.easeOut while the
// opacity runs linearly over the first 65%. Moves the picture only, never the
// layout (Flutter's Transform.translate). Writes go to the DOM node on tick,
// never React state, so a one-shot entrance costs no subtree re-renders.
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { useDomController } from '../../core/anim/controller';
import { Curves } from '../../core/theme/motion';

export function FadeIn({
  direction,
  children,
  duration = 800,
  delay = 0,
  from = 100,
  style,
}: {
  direction: 'down' | 'up';
  children: ReactNode;
  duration?: number;
  delay?: number;
  from?: number;
  style?: CSSProperties;
}) {
  const controller = useDomController(duration);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => void controller.forward(), delay);
    return () => window.clearTimeout(timer);
  }, [controller, delay]);
  useEffect(() => {
    const write = () => {
      const el = ref.current;
      if (!el) return;
      const t = controller.value;
      const start = direction === 'down' ? -from : from;
      const dy = start * (1 - Curves.easeOut(t));
      el.style.transform = dy ? `translateY(${dy}px)` : '';
      el.style.opacity = String(Math.min(1, t / 0.65));
    };
    write();
    return controller.addListener(write);
  }, [controller, direction, from]);
  return (
    <div ref={ref} style={{ ...style, opacity: style?.opacity ?? 0 }}>
      {children}
    </div>
  );
}
