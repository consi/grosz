import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  HOLD_MS, initialGesture, initialWheel, ownsTouch, stepGesture, wheelStep,
  type GestureCtx, type GestureEvent, type PointerKind,
} from '../utils/chartGestures';
import type { Win } from '../utils/priceChart';

export interface PriceChartGestureOptions {
  el: HTMLElement | null;
  ctx: GestureCtx;
  onPin: (slot: number) => void;
  onZoomTo: (from: number, to: number) => void;
  onWindow: (win: Win) => void;
  onReset: () => void;
}

export interface SlotSelection { from: number; to: number }

function pointerKind(type: string): PointerKind {
  return type === 'touch' || type === 'pen' ? type : 'mouse';
}

type PointerPhase = 'down' | 'move' | 'up' | 'cancel';

// Feeds DOM events on the plot into the pure gesture and wheel machines and
// applies what they decide. Machine state lives in refs and is never read in render.
export function usePriceChartGestures(opts: PriceChartGestureOptions) {
  const [preview, setPreview] = useState<number | null>(null);
  const [selection, setSelection] = useState<SlotSelection | null>(null);
  const gesture = useRef(initialGesture());
  const wheel = useRef(initialWheel());
  const holdTimer = useRef<number | null>(null);
  const latest = useRef(opts);

  useEffect(() => { latest.current = opts; });

  const run = useCallback(function step(ev: GestureEvent, native?: { preventDefault(): void }) {
    const o = latest.current;
    const r = stepGesture(gesture.current, ev, o.ctx);
    gesture.current = r.state;
    for (const fx of r.effects) {
      switch (fx.type) {
        case 'preview':
          setPreview(fx.slot);
          break;
        case 'selection':
          setSelection((prev) => (prev && prev.from === fx.from && prev.to === fx.to ? prev : { from: fx.from, to: fx.to }));
          break;
        case 'selectionEnd':
          setSelection(null);
          break;
        case 'pin':
          o.onPin(fx.slot);
          break;
        case 'zoomTo':
          o.onZoomTo(fx.from, fx.to);
          break;
        case 'window':
          o.onWindow(fx.win);
          break;
        case 'reset':
          o.onReset();
          break;
        case 'capture':
          try { o.el?.setPointerCapture(fx.pointerId); } catch { /* pointer already gone */ }
          break;
        case 'release':
          try { o.el?.releasePointerCapture(fx.pointerId); } catch { /* not captured */ }
          break;
        case 'holdTimer':
          if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
          holdTimer.current = null;
          if (fx.on) {
            holdTimer.current = window.setTimeout(() => {
              holdTimer.current = null;
              step({ type: 'hold' });
            }, HOLD_MS);
          }
          break;
        case 'preventDefault':
          native?.preventDefault();
          break;
      }
    }
  }, []);

  const pointer = useCallback((type: PointerPhase, e: ReactPointerEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    run({
      type, pointerId: e.pointerId, pointerType: pointerKind(e.pointerType),
      x: e.clientX - rect.left, y: e.clientY - rect.top, t: e.timeStamp, button: e.button, buttons: e.buttons,
    });
  }, [run]);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>) => pointer('down', e), [pointer]);
  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLElement>) => pointer('move', e), [pointer]);
  const onPointerUp = useCallback((e: ReactPointerEvent<HTMLElement>) => pointer('up', e), [pointer]);
  const onPointerCancel = useCallback((e: ReactPointerEvent<HTMLElement>) => pointer('cancel', e), [pointer]);
  const onPointerLeave = useCallback(() => run({ type: 'leave' }), [run]);
  const onDoubleClick = useCallback(() => run({ type: 'dblclick' }), [run]);
  const onContextMenu = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    const native = e.nativeEvent as MouseEvent & { pointerType?: string };
    const type = native.pointerType ? pointerKind(native.pointerType) : gesture.current.lastType;
    run({ type: 'contextmenu', pointerType: type }, e);
  }, [run]);
  const onKeyDown = useCallback((e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') run({ type: 'escape' });
  }, [run]);

  const onWheel = useEffectEvent((e: WheelEvent) => {
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    const r = wheelStep(wheel.current, {
      deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode,
      ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey,
      x: e.clientX - rect.left, t: e.timeStamp,
    }, opts.ctx);
    wheel.current = r.state;
    if (r.consume) e.preventDefault();
    if (r.win) opts.onWindow(r.win);
  });

  // While a scrub or pinch owns the touch, the page must neither scroll nor pull to refresh.
  const onTouchMove = useEffectEvent((e: TouchEvent) => {
    if (!ownsTouch(gesture.current)) return;
    e.preventDefault();
    e.stopPropagation();
  });

  const { el } = opts;
  useEffect(() => {
    if (!el) return;
    const wheelListener = (e: WheelEvent) => onWheel(e);
    const touchListener = (e: TouchEvent) => onTouchMove(e);
    el.addEventListener('wheel', wheelListener, { passive: false });
    el.addEventListener('touchmove', touchListener, { passive: false });
    return () => {
      el.removeEventListener('wheel', wheelListener);
      el.removeEventListener('touchmove', touchListener);
    };
  }, [el]);

  useEffect(() => () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
  }, []);

  return {
    preview,
    selection,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onPointerLeave, onDoubleClick, onContextMenu },
    onKeyDown,
  };
}
