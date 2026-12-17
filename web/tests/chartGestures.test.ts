import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  initialGesture, initialWheel, ownsTouch, stepGesture, wheelStep,
  type GestureCtx, type GestureEffect, type GestureEvent, type GestureState, type WheelInput,
} from '../src/utils/chartGestures.ts';

// 48 slots of 10 px starting at x = 40.
const ctx = (zoomed = false, win = { start: 0, span: 48 }): GestureCtx =>
  ({ plot: { x: 40, y: 0, w: 480, h: 300 }, win, total: 48, zoomed });

type Kind = 'mouse' | 'touch' | 'pen';
const p = (type: 'down' | 'move' | 'up' | 'cancel', x: number, t: number, opts: { id?: number; kind?: Kind; y?: number; button?: number; buttons?: number } = {}): GestureEvent => ({
  type, pointerId: opts.id ?? 1, pointerType: opts.kind ?? 'touch', x, y: opts.y ?? 100, t,
  button: opts.button ?? 0, buttons: opts.buttons ?? (type === 'down' || type === 'move' ? 1 : 0),
});

function run(events: GestureEvent[], c: GestureCtx = ctx(), start: GestureState = initialGesture()) {
  let state = start;
  const effects: GestureEffect[] = [];
  for (const ev of events) {
    const r = stepGesture(state, ev, c);
    state = r.state;
    effects.push(...r.effects);
  }
  return { state, effects };
}

const pins = (e: GestureEffect[]) => e.filter((x) => x.type === 'pin').map((x) => (x as { slot: number }).slot);
const of = (e: GestureEffect[], type: GestureEffect['type']) => e.filter((x) => x.type === type);

test('touch: a tap pins the slot and shows nothing on down', () => {
  const down = run([p('down', 105, 0)]);
  assert.deepEqual(down.effects, [{ type: 'holdTimer', on: true }]);
  const r = run([p('down', 105, 0), p('up', 106, 80)]);
  assert.deepEqual(pins(r.effects), [6]);
  assert.equal(of(r.effects, 'preview').length, 0);
  assert.equal(r.state.mode, 'idle');
});

test('touch: a horizontal move scrubs and the release pins', () => {
  const r = run([p('down', 105, 0), p('move', 115, 30)]);
  assert.equal(r.state.mode, 'scrub');
  assert.ok(ownsTouch(r.state));
  assert.deepEqual(of(r.effects, 'preview'), [{ type: 'preview', slot: 7 }]);
  const more = run([p('move', 117, 40), p('move', 135, 100), p('move', 139, 120), p('up', 139, 300)], ctx(), r.state);
  assert.deepEqual(of(more.effects, 'preview'), [{ type: 'preview', slot: 9 }, { type: 'preview', slot: null }]);
  assert.deepEqual(pins(more.effects), [9]);
});

test('touch: a vertical first move yields and nothing is pinned', () => {
  const r = run([p('down', 105, 0), p('move', 107, 30, { y: 120 }), p('move', 150, 60, { y: 200 }), p('cancel', 150, 70)]);
  assert.equal(r.state.mode, 'idle');
  assert.deepEqual(pins(r.effects), []);
  assert.equal(of(r.effects, 'preview').length, 0);
  const lifted = run([p('down', 105, 0), p('move', 107, 30, { y: 120 }), p('up', 107, 90, { y: 120 })]);
  assert.deepEqual(pins(lifted.effects), []);
});

test('touch: hold then release pins', () => {
  const r = run([p('down', 205, 0), { type: 'hold' }]);
  assert.equal(r.state.mode, 'scrub');
  assert.deepEqual(of(r.effects, 'preview'), [{ type: 'preview', slot: 16 }]);
  const up = run([p('up', 206, 230)], ctx(), r.state);
  assert.deepEqual(pins(up.effects), [16]);
});

test('touch: cancel clears the preview and never pins', () => {
  const r = run([p('down', 105, 0), p('move', 125, 30), p('cancel', 125, 50)]);
  assert.deepEqual(pins(r.effects), []);
  assert.deepEqual(r.effects.at(-1), { type: 'preview', slot: null });
  assert.equal(r.state.mode, 'idle');
  assert.ok(!r.effects.some((e) => e.type === 'reset' || e.type === 'window' || e.type === 'zoomTo'));
});

test('touch: second finger then lifting one gives no pin', () => {
  const r = run([
    p('down', 100, 0), p('down', 200, 20, { id: 2 }),
    p('move', 80, 40), p('move', 240, 40, { id: 2 }),
    p('up', 240, 80, { id: 2 }), p('move', 60, 100), p('up', 60, 140),
  ], ctx());
  assert.deepEqual(pins(r.effects), []);
  assert.ok(of(r.effects, 'window').length > 0);
  assert.equal(r.state.mode, 'idle');
  const mid = run([p('down', 100, 0), p('down', 200, 20, { id: 2 }), p('up', 200, 60, { id: 2 })]);
  assert.equal(mid.state.mode, 'wait');
  assert.ok(ownsTouch(mid.state));
});

test('touch: two fingers pinch zooms around the centroid', () => {
  const r = run([
    p('down', 240, 0), p('down', 320, 10, { id: 2 }),
    p('move', 200, 20), p('move', 360, 20, { id: 2 }),
  ], ctx());
  const wins = of(r.effects, 'window') as { type: 'window'; win: { start: number; span: number } }[];
  const last = wins.at(-1)!.win;
  assert.equal(last.span, 24);
  assert.equal(last.start, 12);
});

test('touch: double tap resets only when zoomed', () => {
  const taps = [p('down', 105, 0), p('up', 105, 50), p('down', 110, 200), p('up', 110, 250)];
  const zoomed = run(taps, ctx(true, { start: 0, span: 48 }));
  assert.deepEqual(pins(zoomed.effects), [6]);
  assert.equal(of(zoomed.effects, 'reset').length, 1);
  const flat = run(taps, ctx(false));
  assert.equal(of(flat.effects, 'reset').length, 0);
  assert.deepEqual(pins(flat.effects), [6, 7]);
  const slow = run([p('down', 105, 0), p('up', 105, 50), p('down', 110, 400), p('up', 110, 450)], ctx(true));
  assert.equal(of(slow.effects, 'reset').length, 0);
  const far = run([p('down', 105, 0), p('up', 105, 50), p('down', 205, 200), p('up', 205, 250)], ctx(true));
  assert.equal(of(far.effects, 'reset').length, 0);
});

test('touch: the lift guard pins the previous slot after a late change', () => {
  const r = run([p('down', 105, 0), p('move', 125, 30), p('move', 128, 200), p('move', 131, 400), p('up', 131, 430)]);
  assert.deepEqual(pins(r.effects), [8]);
  const settled = run([p('down', 105, 0), p('move', 125, 30), p('move', 131, 400), p('up', 131, 480)]);
  assert.deepEqual(pins(settled.effects), [9]);
});

test('mouse: hover previews and leave clears', () => {
  const r = run([p('move', 105, 0, { kind: 'mouse', buttons: 0 }), p('move', 107, 10, { kind: 'mouse', buttons: 0 }), p('move', 125, 20, { kind: 'mouse', buttons: 0 }), { type: 'leave' }]);
  assert.deepEqual(of(r.effects, 'preview'), [
    { type: 'preview', slot: 6 }, { type: 'preview', slot: 8 }, { type: 'preview', slot: null },
  ]);
  const pen = run([p('move', 105, 0, { kind: 'pen', buttons: 0 })]);
  assert.deepEqual(pen.effects, [{ type: 'preview', slot: 6 }]);
});

test('mouse: click pins and captures', () => {
  const r = run([p('down', 105, 0, { kind: 'mouse' }), p('move', 106, 10, { kind: 'mouse' }), p('up', 106, 50, { kind: 'mouse' })]);
  assert.deepEqual(r.effects, [
    { type: 'capture', pointerId: 1 }, { type: 'pin', slot: 6 }, { type: 'release', pointerId: 1 },
  ]);
  const right = run([p('down', 105, 0, { kind: 'mouse', button: 2 }), p('up', 105, 50, { kind: 'mouse', button: 2 })]);
  assert.deepEqual(right.effects, []);
});

test('mouse: drag selects and release zooms', () => {
  const r = run([
    p('down', 205, 0, { kind: 'mouse' }), p('move', 210, 10, { kind: 'mouse' }),
    p('move', 165, 20, { kind: 'mouse' }), p('up', 145, 30, { kind: 'mouse' }),
  ]);
  assert.deepEqual(of(r.effects, 'selection'), [
    { type: 'selection', from: 16, to: 17 }, { type: 'selection', from: 12, to: 16 },
  ]);
  assert.deepEqual(of(r.effects, 'zoomTo'), [{ type: 'zoomTo', from: 10, to: 16 }]);
  assert.deepEqual(r.effects.slice(-2), [{ type: 'selectionEnd' }, { type: 'release', pointerId: 1 }]);
  assert.deepEqual(pins(r.effects), []);
});

test('mouse: escape drops the selection', () => {
  const r = run([p('down', 205, 0, { kind: 'mouse' }), p('move', 250, 10, { kind: 'mouse' }), { type: 'escape' }, p('up', 250, 30, { kind: 'mouse' })]);
  assert.deepEqual(of(r.effects, 'zoomTo'), []);
  assert.deepEqual(pins(r.effects), []);
  assert.equal(of(r.effects, 'selectionEnd').length, 1);
  assert.equal(r.state.mode, 'idle');
});

test('mouse: double click resets', () => {
  assert.deepEqual(run([{ type: 'dblclick' }]).effects, [{ type: 'reset' }]);
});

test('context menu resets only for a mouse when zoomed', () => {
  const mouse = run([p('move', 105, 0, { kind: 'mouse', buttons: 0 }), { type: 'contextmenu', pointerType: 'mouse' }], ctx(true));
  assert.deepEqual(mouse.effects.slice(-2), [{ type: 'preventDefault' }, { type: 'reset' }]);
  const notZoomed = run([{ type: 'contextmenu', pointerType: 'mouse' }], ctx(false));
  assert.deepEqual(notZoomed.effects, []);
  const touch = run([p('down', 105, 0), { type: 'hold' }, { type: 'contextmenu', pointerType: 'touch' }], ctx(true));
  assert.deepEqual(touch.effects.slice(-1), [{ type: 'preventDefault' }]);
  assert.equal(of(touch.effects, 'reset').length, 0);
  // The browser may label a long-press menu as a mouse event: the last pointer was a finger.
  const mislabelled = run([p('down', 105, 0), { type: 'hold' }, { type: 'contextmenu', pointerType: 'mouse' }], ctx(true));
  assert.equal(of(mislabelled.effects, 'reset').length, 0);
});

const wheel = (o: Partial<WheelInput>): WheelInput => ({
  deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, x: 280, t: 0, ...o,
});

test('wheel: ctrl and meta zoom and are consumed, also at the limit', () => {
  const r = wheelStep(initialWheel(), wheel({ deltaY: -50, ctrlKey: true }), ctx());
  assert.equal(r.consume, true);
  assert.deepEqual(r.win, { start: 12, span: 24 });
  const meta = wheelStep(initialWheel(), wheel({ deltaY: -50, metaKey: true }), ctx());
  assert.equal(meta.consume, true);
  assert.equal(meta.win!.span, 42); // 48 * 2 ** -0.2
  const out = wheelStep(initialWheel(), wheel({ deltaY: 50, ctrlKey: true }), ctx());
  assert.equal(out.consume, true);
  assert.equal(out.win, undefined);
});

test('wheel: a dominant horizontal delta pans only when zoomed', () => {
  const zoomedCtx = ctx(true, { start: 10, span: 12 }); // 40 px per slot
  let s = initialWheel();
  let r = wheelStep(s, wheel({ deltaX: 30, deltaY: 5, t: 0 }), zoomedCtx);
  assert.equal(r.consume, true);
  assert.equal(r.win, undefined);
  s = r.state;
  r = wheelStep(s, wheel({ deltaX: 30, t: 16 }), zoomedCtx);
  assert.deepEqual(r.win, { start: 11, span: 12 });
  assert.equal(r.state.acc, 20);
  const back = wheelStep(initialWheel(), wheel({ deltaX: -100, t: 0 }), zoomedCtx);
  assert.deepEqual(back.win, { start: 8, span: 12 });
  const flat = wheelStep(initialWheel(), wheel({ deltaX: 100 }), ctx(false));
  assert.equal(flat.consume, false);
  assert.equal(flat.win, undefined);
});

test('wheel: plain vertical is never consumed', () => {
  for (const c of [ctx(false), ctx(true, { start: 10, span: 12 })]) {
    const r = wheelStep(initialWheel(), wheel({ deltaY: 120 }), c);
    assert.equal(r.consume, false);
    assert.equal(r.win, undefined);
  }
});

test('wheel: shift swaps the axes and line mode scales', () => {
  const zoomedCtx = ctx(true, { start: 10, span: 12 });
  const shift = wheelStep(initialWheel(), wheel({ deltaY: 80, shiftKey: true }), zoomedCtx);
  assert.equal(shift.consume, true);
  assert.deepEqual(shift.win, { start: 12, span: 12 });
  const lines = wheelStep(initialWheel(), wheel({ deltaX: 5, deltaMode: 1 }), zoomedCtx);
  assert.deepEqual(lines.win, { start: 12, span: 12 });
  const page = wheelStep(initialWheel(), wheel({ deltaX: 1, deltaMode: 2 }), zoomedCtx);
  assert.deepEqual(page.win, { start: 22, span: 12 });
});

test('wheel: the burst lock keeps the class until a gap', () => {
  let r = wheelStep(initialWheel(), wheel({ deltaY: -10, ctrlKey: true, t: 0 }), ctx());
  assert.equal(r.consume, true);
  // Modifier released mid-burst: still a zoom, still consumed.
  r = wheelStep(r.state, wheel({ deltaY: -10, t: 50 }), ctx());
  assert.equal(r.consume, true);
  assert.equal(r.state.kind, 'zoom');
  // After a gap a plain vertical wheel scrolls the page again.
  r = wheelStep(r.state, wheel({ deltaY: -10, t: 400 }), ctx());
  assert.equal(r.consume, false);
  // A pass burst stays a pass even when the modifier appears mid-burst.
  r = wheelStep(r.state, wheel({ deltaY: -10, ctrlKey: true, t: 450 }), ctx());
  assert.equal(r.consume, false);
});

test('wheel: zoom keeps the float span over the burst', () => {
  let s = initialWheel();
  let c = ctx();
  for (let i = 0; i < 10; i++) {
    const r = wheelStep(s, wheel({ deltaY: -4, ctrlKey: true, t: i * 16 }), c);
    s = r.state;
    if (r.win) c = { ...c, win: r.win, zoomed: true };
  }
  assert.ok(Math.abs(s.spanF - 48 * 2 ** -0.8) < 1e-9);
  assert.equal(c.win.span, Math.round(48 * 2 ** -0.8));
});

test('dblclick resets for a mouse only; a double tap is decided by the touch path', () => {
  const touch = run([p('down', 105, 0), p('up', 105, 40), p('down', 106, 150), p('up', 106, 190), { type: 'dblclick' }], ctx(false));
  assert.equal(of(touch.effects, 'reset').length, 0);
  const mouse = run([p('move', 105, 0, { kind: 'mouse', buttons: 0 }), { type: 'dblclick' }], ctx(false));
  assert.equal(of(mouse.effects, 'reset').length, 1);
});

test('touch table: hold timer effects and late timers', () => {
  // The timer is cancelled on every exit from pending.
  for (const evs of [
    [p('down', 105, 0), p('up', 105, 50)],
    [p('down', 105, 0), p('move', 125, 50)],
    [p('down', 105, 0), p('move', 105, 50, { y: 130 })],
    [p('down', 105, 0), p('cancel', 105, 50)],
    [p('down', 105, 0), p('down', 200, 50, { id: 2 })],
  ]) {
    const r = run(evs);
    assert.deepEqual(of(r.effects, 'holdTimer'), [{ type: 'holdTimer', on: true }, { type: 'holdTimer', on: false }]);
  }
  // A timer that fires after the finger left pending does nothing.
  const late = run([p('down', 105, 0), p('move', 105, 50, { y: 130 }), { type: 'hold' }]);
  assert.equal(late.state.mode, 'yield');
  assert.equal(of(late.effects, 'preview').length, 0);
  // Moves under the slop keep it pending.
  const still = run([p('down', 105, 0), p('move', 110, 20, { y: 104 })]);
  assert.equal(still.state.mode, 'pending');
  assert.ok(!ownsTouch(still.state));
});

test('touch table: a scrub previews only when the slot changes', () => {
  const r = run([p('down', 105, 0), p('move', 125, 20), p('move', 126, 30), p('move', 129, 40), p('move', 131, 50)]);
  assert.deepEqual(of(r.effects, 'preview'), [{ type: 'preview', slot: 8 }, { type: 'preview', slot: 9 }]);
});

test('touch table: a second finger from yield or scrub, extra fingers, cancel in two', () => {
  const fromYield = run([p('down', 105, 0), p('move', 105, 30, { y: 140 }), p('down', 300, 40, { id: 2 })]);
  assert.equal(fromYield.state.mode, 'two');
  const fromScrub = run([p('down', 105, 0), p('move', 125, 30), p('down', 300, 40, { id: 2 })]);
  assert.equal(fromScrub.state.mode, 'two');
  assert.deepEqual(fromScrub.effects.at(-1), { type: 'preview', slot: null });
  // A cancel of one of the two fingers ends the pinch like a lift.
  const cancelled = run([p('cancel', 300, 60, { id: 2 })], ctx(), fromScrub.state);
  assert.equal(cancelled.state.mode, 'wait');
  // A finger added while waiting must also lift before the machine is idle; no pin, no tap.
  const w = run([p('down', 200, 70, { id: 3 }), p('up', 105, 80), p('move', 220, 85, { id: 3 })], ctx(), cancelled.state);
  assert.equal(w.state.mode, 'wait');
  const done = run([p('up', 220, 90, { id: 3 })], ctx(), w.state);
  assert.equal(done.state.mode, 'idle');
  assert.equal(done.state.lastTap, null);
  assert.deepEqual(pins([...cancelled.effects, ...w.effects, ...done.effects]), []);
  // A tap right after a pinch is a plain tap, not the second half of a double tap.
  const tap = run([p('down', 105, 100), p('up', 105, 120)], ctx(true), done.state);
  assert.equal(of(tap.effects, 'reset').length, 0);
  assert.deepEqual(pins(tap.effects), [6]);
});

test('touch table: pure two-finger pan keeps the span', () => {
  const c = ctx(true, { start: 12, span: 24 }); // 20 px per slot
  const r = run([
    p('down', 200, 0), p('down', 300, 10, { id: 2 }),
    p('move', 160, 20), p('move', 260, 20, { id: 2 }),
  ], c);
  const wins = of(r.effects, 'window') as { type: 'window'; win: { start: number; span: number } }[];
  assert.deepEqual(wins.at(-1)!.win, { start: 14, span: 24 });
});

test('mouse table: cancel and escape during press and select', () => {
  const press = run([p('down', 205, 0, { kind: 'mouse' }), { type: 'escape' }]);
  assert.deepEqual(press.effects, [{ type: 'capture', pointerId: 1 }, { type: 'release', pointerId: 1 }]);
  assert.equal(press.state.mode, 'idle');
  const sel = run([p('down', 205, 0, { kind: 'mouse' }), p('move', 250, 10, { kind: 'mouse' }), p('cancel', 250, 20, { kind: 'mouse' })]);
  assert.deepEqual(sel.effects.slice(-2), [{ type: 'selectionEnd' }, { type: 'release', pointerId: 1 }]);
  assert.equal(of(sel.effects, 'zoomTo').length, 0);
  // A drag that ends on its start slot zooms to one slot.
  const one = run([p('down', 205, 0, { kind: 'mouse' }), p('move', 209, 10, { kind: 'mouse' }), p('up', 205, 20, { kind: 'mouse' })]);
  assert.deepEqual(of(one.effects, 'zoomTo'), [{ type: 'zoomTo', from: 16, to: 16 }]);
  // Touch moves never hover.
  assert.deepEqual(run([p('move', 105, 0, { kind: 'touch', buttons: 0 })]).effects, []);
});

test('wheel: tiny data, negative pan remainder, anchor held over a burst', () => {
  const tiny: GestureCtx = { plot: { x: 40, y: 0, w: 480, h: 300 }, win: { start: 0, span: 4 }, total: 4, zoomed: false };
  for (const dy of [-50, 50]) {
    const r = wheelStep(initialWheel(), wheel({ deltaY: dy, ctrlKey: true }), tiny);
    assert.equal(r.consume, true);
    assert.equal(r.win, undefined);
  }
  const zoomedCtx = ctx(true, { start: 10, span: 12 });
  const left = wheelStep(initialWheel(), wheel({ deltaX: -50 }), zoomedCtx);
  assert.deepEqual(left.win, { start: 9, span: 12 });
  assert.equal(left.state.acc, -10);
  const edge = wheelStep(initialWheel(), wheel({ deltaX: -1000 }), ctx(true, { start: 0, span: 12 }));
  assert.equal(edge.consume, true);
  assert.equal(edge.win, undefined);
  // Zoom in at a cursor over slot 30 of 48: the slot under the cursor stays put for the whole burst.
  let s = initialWheel();
  let c = ctx();
  const x = 40 + 30.5 * 10;
  const frac = (x - 40) / 480;
  for (let i = 0; i < 40; i++) {
    const r = wheelStep(s, wheel({ deltaY: -10, ctrlKey: true, x, t: i * 16 }), c);
    s = r.state;
    if (r.win) c = { ...c, win: r.win, zoomed: true };
    assert.equal(c.win.start + Math.floor(frac * c.win.span), 30);
  }
  assert.equal(c.win.span, 6);
});
