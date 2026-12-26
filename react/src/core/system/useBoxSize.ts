// The border-box size of an element, for paints (diagonal gradients) that
// Flutter lays out against the box's real size.
import { useLayoutEffect, useRef, useState } from 'react';

type SizeListener = (w: number, h: number) => void;

const listeners = new WeakMap<Element, SizeListener>();
let sharedObserver: ResizeObserver | null = null;

function getSharedObserver(): ResizeObserver {
  if (!sharedObserver) {
    sharedObserver = new ResizeObserver((entries) => {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const cb = listeners.get(entry.target);
        if (!cb) continue;
        const box = entry.borderBoxSize?.[0];
        const w = Math.round(box ? box.inlineSize : entry.contentRect.width);
        const h = Math.round(box ? box.blockSize : entry.contentRect.height);
        cb(w, h);
      }
    });
  }
  return sharedObserver;
}

export function useBoxSize<T extends HTMLElement>(): [React.RefObject<T | null>, [number, number] | undefined] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState<[number, number]>();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply: SizeListener = (w, h) => {
      setSize((s) => (s && s[0] === w && s[1] === h ? s : [w, h]));
    };
    if (typeof ResizeObserver === 'undefined') {
      apply(el.offsetWidth, el.offsetHeight);
      return;
    }
    const ro = getSharedObserver();
    listeners.set(el, apply);
    ro.observe(el);
    return () => {
      listeners.delete(el);
      ro.unobserve(el);
    };
  }, []);
  return [ref, size];
}
