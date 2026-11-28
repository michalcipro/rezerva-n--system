import { useEffect, useRef, useState } from 'react';

export interface ScrollEdgeAttrs {
  'data-more-left'?: '';
  'data-more-right'?: '';
}

/**
 * Vodorovně rolovatelný pás (tabulka, záložky, přepínač, čipy): zjistí, jestli za levým nebo pravým okrajem
 * pokračuje obsah. Atributy `data-more-left` / `data-more-right` okraj zeslabí (CSS maska), takže je vidět,
 * že jde posunout – hlavně na telefonu a tabletu, kde posuvník není vidět.
 *
 * `reveal` = selektor vybrané položky: když se změní `revealKey`, pás se posune tak, aby byla celá vidět
 * (vybraná záložka nezůstane schovaná za okrajem).
 */
export function useScrollEdges<T extends HTMLElement>(reveal?: { selector: string; key: unknown }): { ref: (el: T | null) => void; attrs: ScrollEdgeAttrs } {
  const [el, setEl] = useState<T | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const update = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!el) return;
    update.current = () => {
      const max = el.scrollWidth - el.clientWidth;
      const left = max > 1 && el.scrollLeft > 1;
      const right = max > 1 && el.scrollLeft < max - 1;
      setEdges((e) => (e.left === left && e.right === right ? e : { left, right }));
    };
    const run = (): void => update.current();
    run();
    el.addEventListener('scroll', run, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(run) : null;
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    return () => {
      el.removeEventListener('scroll', run);
      ro?.disconnect();
    };
  }, [el]);

  // obsah se mohl změnit (jiné položky, delší texty) – přepočítat po každém vykreslení
  useEffect(() => update.current());

  const revealKey = reveal?.key;
  const revealSelector = reveal?.selector;
  useEffect(() => {
    if (!el || !revealSelector) return;
    const item = el.querySelector<HTMLElement>(revealSelector);
    if (!item) return;
    const start = item.offsetLeft - el.offsetLeft;
    const end = start + item.offsetWidth;
    if (start < el.scrollLeft) el.scrollLeft = Math.max(0, start - 24);
    else if (end > el.scrollLeft + el.clientWidth) el.scrollLeft = end - el.clientWidth + 24;
  }, [el, revealKey, revealSelector]);

  const attrs: ScrollEdgeAttrs = {};
  if (edges.left) attrs['data-more-left'] = '';
  if (edges.right) attrs['data-more-right'] = '';
  return { ref: setEl, attrs };
}
