import type { Rect, Win } from './priceChart';
import { panBy, slotAtX, twoFingerWindow, zoomAround } from './priceChart.ts';

export type PointerKind = 'mouse' | 'touch' | 'pen';

export interface GestureCtx { plot: Rect; win: Win; total: number; zoomed: boolean }
export type GestureEvent =
  | { type: 'down' | 'move' | 'up' | 'cancel'; pointerId: number; pointerType: PointerKind; x: number; y: number; t: number; button: number; buttons: number }
  | { type: 'hold' }
  | { type: 'leave' } | { type: 'dblclick' } | { type: 'contextmenu'; pointerType: PointerKind } | { type: 'escape' };
export type GestureEffect =
  | { type: 'preview'; slot: number | null }
  | { type: 'selection'; from: number; to: number } | { type: 'selectionEnd' }
  | { type: 'pin'; slot: number }
  | { type: 'zoomTo'; from: number; to: number }
  | { type: 'window'; win: Win }
  | { type: 'reset' }
  | { type: 'capture'; pointerId: number } | { type: 'release'; pointerId: number }
  | { type: 'holdTimer'; on: boolean }
  | { type: 'preventDefault' };

export const TOUCH_SLOP_PX = 8;
export const HOLD_MS = 200;
export const LIFT_GUARD_MS = 60;
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_PX = 24;
export const MOUSE_DRAG_PX = 4;
export const MIN_PINCH_PX = 24;
export const WHEEL_GAP_MS = 180;

type Mode = 'idle' | 'pending' | 'scrub' | 'yield' | 'two' | 'wait' | 'press' | 'select';

interface Touch { id: number; x: number; y: number }
interface Tap { t: number; x: number; y: number }

export interface GestureState {
  mode: Mode;
  lastType: PointerKind;
  // Primary pointer of a single-pointer gesture and where it went down.
  id: number;
  x0: number;
  y0: number;
  t0: number;
  // Latest position of the primary pointer.
  px: number;
  py: number;
  preview: number | null;
  prevPreview: number | null;
  changedAt: number;
  lastTap: Tap | null;
  selFrom: number;
  selTo: number;
  // Contacts while two fingers are (or were) down.
  touches: readonly Touch[];
  two: { anchor: number; span0: number; d0: number } | null;
}

export function initialGesture(): GestureState {
  return {
    mode: 'idle', lastType: 'mouse', id: -1, x0: 0, y0: 0, t0: 0, px: 0, py: 0,
    preview: null, prevPreview: null, changedAt: -Infinity, lastTap: null,
    selFrom: 0, selTo: 0, touches: [], two: null,
  };
}

export function ownsTouch(state: GestureState): boolean {
  return state.mode === 'scrub' || state.mode === 'two' || state.mode === 'wait';
}

type Step = { state: GestureState; effects: GestureEffect[] };

function slotAt(x: number, ctx: GestureCtx): number {
  return slotAtX(x, ctx.plot, ctx.win);
}

function toIdle(state: GestureState, patch: Partial<GestureState> = {}): GestureState {
  return { ...state, mode: 'idle', id: -1, touches: [], two: null, prevPreview: null, ...patch };
}

function centroid(touches: readonly Touch[]): { cx: number; d: number } {
  const [a, b] = touches;
  return { cx: (a.x + b.x) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
}

function clearPreview(state: GestureState, effects: GestureEffect[]): GestureState {
  if (state.preview !== null) effects.push({ type: 'preview', slot: null });
  return { ...state, preview: null, prevPreview: null };
}

function setPreview(state: GestureState, slot: number, t: number, effects: GestureEffect[]): GestureState {
  if (state.preview === slot) return state;
  effects.push({ type: 'preview', slot });
  return { ...state, preview: slot, prevPreview: state.preview, changedAt: t };
}

type PointerEv = Extract<GestureEvent, { pointerId: number }>;

function startTwo(state: GestureState, ev: PointerEv, ctx: GestureCtx): Step {
  const effects: GestureEffect[] = [];
  if (state.mode === 'pending') effects.push({ type: 'holdTimer', on: false });
  effects.push({ type: 'preview', slot: null });
  const touches: Touch[] = [{ id: state.id, x: state.px, y: state.py }, { id: ev.pointerId, x: ev.x, y: ev.y }];
  const { cx, d } = centroid(touches);
  const frac = ctx.plot.w > 0 ? (cx - ctx.plot.x) / ctx.plot.w : 0;
  const two = { anchor: ctx.win.start + frac * ctx.win.span, span0: ctx.win.span, d0: Math.max(MIN_PINCH_PX, d) };
  return { state: { ...state, mode: 'two', preview: null, prevPreview: null, touches, two, lastTap: null }, effects };
}

function stepPointer(prev: GestureState, ev: PointerEv, ctx: GestureCtx): Step {
  const effects: GestureEffect[] = [];
  const own = ev.pointerId === prev.id;
  const tracking = prev.mode === 'pending' || prev.mode === 'scrub' || prev.mode === 'yield';
  const state = own && tracking && ev.type === 'move' ? { ...prev, px: ev.x, py: ev.y } : prev;
  const touchLike = ev.pointerType !== 'mouse';

  if (ev.type === 'cancel') {
    switch (state.mode) {
      case 'two': return stepPointer(state, { ...ev, type: 'up' }, ctx);
      case 'wait': return stepPointer(state, { ...ev, type: 'up' }, ctx);
      case 'idle': {
        const s = clearPreview(state, effects);
        return { state: s, effects };
      }
      default: {
        if (!own) return { state, effects };
        if (state.mode === 'pending') effects.push({ type: 'holdTimer', on: false });
        if (state.mode === 'select') effects.push({ type: 'selectionEnd' });
        if (state.mode === 'press' || state.mode === 'select') effects.push({ type: 'release', pointerId: state.id });
        const s = clearPreview(state, effects);
        return { state: toIdle(s, { lastTap: null }), effects };
      }
    }
  }

  switch (state.mode) {
    case 'idle': {
      if (ev.type === 'down') {
        if (touchLike) {
          effects.push({ type: 'holdTimer', on: true });
          return {
            state: { ...state, mode: 'pending', lastType: ev.pointerType, id: ev.pointerId, x0: ev.x, y0: ev.y, t0: ev.t, px: ev.x, py: ev.y },
            effects,
          };
        }
        if (ev.button !== 0) return { state: { ...state, lastType: 'mouse' }, effects };
        effects.push({ type: 'capture', pointerId: ev.pointerId });
        return {
          state: { ...state, mode: 'press', lastType: 'mouse', id: ev.pointerId, x0: ev.x, y0: ev.y, t0: ev.t, px: ev.x, py: ev.y },
          effects,
        };
      }
      if (ev.type === 'move' && ev.buttons === 0 && ev.pointerType !== 'touch') {
        const s = setPreview({ ...state, lastType: ev.pointerType }, slotAt(ev.x, ctx), ev.t, effects);
        return { state: s, effects };
      }
      return { state, effects };
    }

    case 'pending': {
      if (ev.type === 'down' && touchLike && !own) return startTwo(state, ev, ctx);
      if (!own) return { state, effects };
      if (ev.type === 'move') {
        const dx = ev.x - state.x0;
        const dy = ev.y - state.y0;
        if (Math.hypot(dx, dy) < TOUCH_SLOP_PX) return { state, effects };
        effects.push({ type: 'holdTimer', on: false });
        if (Math.abs(dx) > Math.abs(dy)) {
          const s = setPreview({ ...state, mode: 'scrub', preview: null }, slotAt(ev.x, ctx), ev.t, effects);
          return { state: { ...s, prevPreview: null }, effects };
        }
        return { state: { ...state, mode: 'yield' }, effects };
      }
      if (ev.type === 'up') {
        effects.push({ type: 'holdTimer', on: false });
        const last = state.lastTap;
        const double = last !== null && ev.t - last.t <= DOUBLE_TAP_MS &&
          Math.hypot(ev.x - last.x, ev.y - last.y) <= DOUBLE_TAP_PX;
        if (double && ctx.zoomed) {
          effects.push({ type: 'reset' });
          return { state: toIdle(state, { lastTap: null }), effects };
        }
        effects.push({ type: 'pin', slot: slotAt(state.x0, ctx) });
        return { state: toIdle(state, { lastTap: { t: ev.t, x: ev.x, y: ev.y } }), effects };
      }
      return { state, effects };
    }

    case 'scrub': {
      if (ev.type === 'down' && touchLike && !own) return startTwo(state, ev, ctx);
      if (!own) return { state, effects };
      if (ev.type === 'move') return { state: setPreview(state, slotAt(ev.x, ctx), ev.t, effects), effects };
      if (ev.type === 'up') {
        const guarded = ev.t - state.changedAt < LIFT_GUARD_MS && state.prevPreview !== null;
        const slot = guarded ? state.prevPreview : state.preview;
        if (slot !== null) effects.push({ type: 'pin', slot });
        const s = clearPreview(state, effects);
        return { state: toIdle(s, { lastTap: null }), effects };
      }
      return { state, effects };
    }

    case 'yield': {
      if (ev.type === 'down' && touchLike && !own) return startTwo(state, ev, ctx);
      if (own && ev.type === 'up') return { state: toIdle(state, { lastTap: null }), effects };
      return { state, effects };
    }

    case 'two': {
      const known = state.touches.some((p) => p.id === ev.pointerId);
      if (ev.type === 'down') {
        if (!touchLike || known) return { state, effects };
        return { state: { ...state, touches: [...state.touches, { id: ev.pointerId, x: ev.x, y: ev.y }] }, effects };
      }
      if (!known) return { state, effects };
      const index = state.touches.findIndex((p) => p.id === ev.pointerId);
      if (ev.type === 'up') {
        const touches = state.touches.filter((p) => p.id !== ev.pointerId);
        // Only one of the first two fingers ends the pinch; an extra finger just leaves.
        if (index >= 2) return { state: { ...state, touches }, effects };
        return { state: { ...state, mode: 'wait', touches, two: null }, effects };
      }
      if (ev.type === 'move' && index < 2 && state.two) {
        const touches = state.touches.map((p) => (p.id === ev.pointerId ? { ...p, x: ev.x, y: ev.y } : p));
        const { cx, d } = centroid(touches);
        const win = twoFingerWindow(state.two, cx - ctx.plot.x, d, ctx.plot.w, ctx.total, ctx.win);
        if (win.start !== ctx.win.start || win.span !== ctx.win.span) effects.push({ type: 'window', win });
        return { state: { ...state, touches }, effects };
      }
      return { state, effects };
    }

    case 'wait': {
      const known = state.touches.some((p) => p.id === ev.pointerId);
      if (ev.type === 'down' && touchLike && !known) {
        return { state: { ...state, touches: [...state.touches, { id: ev.pointerId, x: ev.x, y: ev.y }] }, effects };
      }
      if (ev.type === 'up' && known) {
        const touches = state.touches.filter((p) => p.id !== ev.pointerId);
        if (touches.length) return { state: { ...state, touches }, effects };
        return { state: toIdle(state, { lastTap: null }), effects };
      }
      return { state, effects };
    }

    case 'press': {
      if (!own) return { state, effects };
      if (ev.type === 'move') {
        if (Math.hypot(ev.x - state.x0, ev.y - state.y0) < MOUSE_DRAG_PX) return { state, effects };
        const from = slotAt(state.x0, ctx);
        const to = slotAt(ev.x, ctx);
        const s = clearPreview(state, effects);
        effects.push({ type: 'selection', from: Math.min(from, to), to: Math.max(from, to) });
        return { state: { ...s, mode: 'select', selFrom: from, selTo: to }, effects };
      }
      if (ev.type === 'up') {
        effects.push({ type: 'pin', slot: slotAt(state.x0, ctx) });
        effects.push({ type: 'release', pointerId: state.id });
        return { state: toIdle(state), effects };
      }
      return { state, effects };
    }

    case 'select': {
      if (!own) return { state, effects };
      if (ev.type === 'move') {
        const to = slotAt(ev.x, ctx);
        if (to === state.selTo) return { state, effects };
        effects.push({ type: 'selection', from: Math.min(state.selFrom, to), to: Math.max(state.selFrom, to) });
        return { state: { ...state, selTo: to }, effects };
      }
      if (ev.type === 'up') {
        const to = slotAt(ev.x, ctx);
        effects.push({ type: 'zoomTo', from: Math.min(state.selFrom, to), to: Math.max(state.selFrom, to) });
        effects.push({ type: 'selectionEnd' });
        effects.push({ type: 'release', pointerId: state.id });
        return { state: toIdle(state, { selTo: to }), effects };
      }
      return { state, effects };
    }
  }
}

export function stepGesture(state: GestureState, ev: GestureEvent, ctx: GestureCtx): Step {
  switch (ev.type) {
    case 'hold': {
      if (state.mode !== 'pending') return { state, effects: [] };
      const effects: GestureEffect[] = [];
      const s = setPreview({ ...state, mode: 'scrub', preview: null }, slotAt(state.x0, ctx), state.t0 + HOLD_MS, effects);
      return { state: { ...s, prevPreview: null }, effects };
    }
    case 'leave': {
      if (state.mode !== 'idle') return { state, effects: [] };
      const effects: GestureEffect[] = [];
      return { state: clearPreview(state, effects), effects };
    }
    case 'dblclick':
      // Mobile browsers also fire dblclick for a double tap; the touch path decides that one itself.
      return { state, effects: state.lastType === 'mouse' ? [{ type: 'reset' }] : [] };
    case 'contextmenu': {
      const mouse = ev.pointerType === 'mouse' && state.lastType === 'mouse';
      if (!mouse) return { state, effects: [{ type: 'preventDefault' }] };
      if (!ctx.zoomed) return { state, effects: [] };
      return { state, effects: [{ type: 'preventDefault' }, { type: 'reset' }] };
    }
    case 'escape': {
      if (state.mode === 'select') {
        return { state: toIdle(state), effects: [{ type: 'selectionEnd' }, { type: 'release', pointerId: state.id }] };
      }
      if (state.mode === 'press') {
        return { state: toIdle(state), effects: [{ type: 'release', pointerId: state.id }] };
      }
      return { state, effects: [] };
    }
    default:
      return stepPointer(state, ev, ctx);
  }
}

export interface WheelInput { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; x: number; t: number }

export interface WheelState {
  kind: 'zoom' | 'pan' | 'pass' | null;
  lastT: number;
  spanF: number;
  anchor: number;
  frac: number;
  acc: number;
}

export function initialWheel(): WheelState {
  return { kind: null, lastT: -Infinity, spanF: 0, anchor: 0, frac: 0, acc: 0 };
}

export function wheelStep(state: WheelState, ev: WheelInput, ctx: GestureCtx): { state: WheelState; win?: Win; consume: boolean } {
  const scale = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? ctx.plot.w : 1;
  let dx = ev.deltaX * scale;
  let dy = ev.deltaY * scale;
  if (ev.shiftKey && dx === 0) [dx, dy] = [dy, dx];

  let s: WheelState = { ...state, lastT: ev.t };
  if (state.kind === null || ev.t - state.lastT >= WHEEL_GAP_MS) {
    const kind = ev.ctrlKey || ev.metaKey ? 'zoom'
      : Math.abs(dx) > 1.5 * Math.abs(dy) && ctx.zoomed ? 'pan'
        : 'pass';
    const frac = ctx.plot.w > 0 ? Math.min(Math.max((ev.x - ctx.plot.x) / ctx.plot.w, 0), 0.999999) : 0;
    s = { ...s, kind, spanF: ctx.win.span, frac, anchor: ctx.win.start + frac * ctx.win.span, acc: 0 };
  }

  const same = (w: Win) => w.start === ctx.win.start && w.span === ctx.win.span;

  if (s.kind === 'zoom') {
    const minSpan = Math.min(6, ctx.total);
    const factor = 2 ** (Math.min(Math.max(dy, -50), 50) * (ev.ctrlKey ? 0.02 : 0.004));
    const spanF = Math.min(Math.max(s.spanF * factor, minSpan), Math.max(ctx.total, minSpan));
    s = { ...s, spanF };
    const win = zoomAround(ctx.total, s.anchor, s.frac, spanF, 6);
    return same(win) ? { state: s, consume: true } : { state: s, win, consume: true };
  }

  if (s.kind === 'pan') {
    const slotW = ctx.win.span > 0 ? ctx.plot.w / ctx.win.span : 0;
    if (slotW <= 0) return { state: s, consume: true };
    const acc = s.acc + dx;
    const slots = Math.trunc(acc / slotW);
    s = { ...s, acc: acc - slots * slotW };
    if (slots === 0) return { state: s, consume: true };
    const win = panBy(ctx.win, slots, ctx.total);
    return same(win) ? { state: s, consume: true } : { state: s, win, consume: true };
  }

  return { state: s, consume: false };
}
