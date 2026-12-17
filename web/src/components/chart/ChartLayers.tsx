import { memo } from 'react';
import {
  barGeometry, barPath, eventGlyphs, niceTicks, priceMix, priceMixCss, scheduledBands, usageBars, visibleStats,
  xLabels, type Bands, type ChartMarker, type Hour, type Range, type Win,
} from '../../utils/priceChart';
import { fmtDay } from '../../utils/time';
import { EventGlyph } from './EventGlyph';
import { tickDecimals, usageLabel } from './model';

const crisp = (v: number) => Math.round(v) + 0.5;

interface StaticProps {
  hours: Hour[];
  win: Win;
  bands: Bands;
  low: number;
  mid: number;
  high: number;
  ranges: Range[];
  pastRanges: Range[];
  usage: { map: Map<number, number>; maxWh: number };
  markers: ChartMarker[];
  currentIdx: number;
  pastCount: number;
  locale: string;
  timezone: string;
}

// Everything that does not follow the pointer: re-rendered only when the data,
// the window, the size, the colour bounds or the current hour change.
export const ChartStatic = memo(function ChartStatic({
  hours, win, bands, low, mid, high, ranges, pastRanges, usage, markers, currentIdx, pastCount, locale, timezone,
}: StaticProps) {
  const { price, events, plot, axis } = bands;
  const geom = barGeometry(win, price);
  const { slotW } = geom;
  const end = Math.min(hours.length, win.start + win.span);
  const slots: number[] = [];
  for (let i = win.start; i < end; i++) slots.push(i);
  const left = (slot: number) => plot.x + (slot - win.start) * slotW;

  const stats = visibleStats(hours, win);
  const scale = niceTicks(stats.min, stats.max);
  const yOf = (v: number) => price.y + ((scale.max - v) / (scale.max - scale.min || 1)) * price.h;
  const y0 = yOf(0);
  const decimals = tickDecimals(scale.ticks);
  const radius = Math.min(2, geom.barW / 2);

  const midnights = slots.filter((i) => i > win.start && hours[i].dayKey !== hours[i - 1].dayKey);
  const labels = xLabels(hours, win, slotW);
  const dates = labels.filter((l) => l.date);
  const shownDates = dates.filter((l, i) => i === dates.length - 1 || (dates[i + 1].slot - l.slot) * slotW >= 56);
  const usageBand = bands.usage;
  const usageMark = usageBand && usage.maxWh > 0 ? usageLabel(usage.maxWh) : null;

  const barD = (i: number) => {
    let y1 = yOf(hours[i].price);
    if (Math.abs(y1 - y0) < 1) y1 = hours[i].price < 0 ? y0 + 1 : y0 - 1;
    return barPath(geom.x(i), geom.barW, y0, y1, radius);
  };

  return <g>
    <g>
      {scale.ticks.map((v) => <line key={v} className="pc-gridline" x1={price.x} x2={price.x + price.w} y1={crisp(yOf(v))} y2={crisp(yOf(v))} />)}
      {scale.ticks.map((v) => <text key={v} className="pc-tick" x={price.x - 6} y={yOf(v)} dy="0.32em" textAnchor="end">{v.toFixed(decimals)}</text>)}
    </g>
    <g>
      {scheduledBands(hours, win, pastRanges).map((b) => <g key={b.from}>
        <rect className="pc-band-past" x={left(b.from)} y={price.y} width={(b.to - b.from + 1) * slotW} height={3} />
        <rect className="pc-band-past" x={left(b.from)} y={events.y + events.h - 1} width={(b.to - b.from + 1) * slotW} height={1} />
      </g>)}
      {scheduledBands(hours, win, ranges).map((b) => <g key={b.from}>
        <rect className="pc-band" x={left(b.from)} y={plot.y} width={(b.to - b.from + 1) * slotW} height={plot.h} />
        <rect className="pc-band-rule" x={left(b.from)} y={plot.y} width={(b.to - b.from + 1) * slotW} height={2} />
      </g>)}
    </g>
    <g>
      {midnights.map((i) => <line key={i} className="pc-midnight" x1={crisp(left(i))} x2={crisp(left(i))} y1={plot.y} y2={axis.y + axis.h} />)}
    </g>
    <g>
      {slots.map((i) => <path key={hours[i].startMs} className={i < pastCount ? 'pc-bar is-past' : 'pc-bar'} d={barD(i)}
        style={{ fill: priceMixCss(priceMix(hours[i].price, low, mid, high)) }} />)}
    </g>
    {scale.min < 0 && <line className="pc-zero" x1={price.x} x2={price.x + price.w} y1={crisp(y0)} y2={crisp(y0)} />}
    {currentIdx >= win.start && currentIdx < end && <path className="pc-bar-now" d={barD(currentIdx)} />}
    <g>
      {eventGlyphs(markers, hours, win, events).map((g, i) => <EventGlyph key={`${g.time}${g.type}${i}`} type={g.type} x={g.x} y={events.y + events.h / 2} />)}
    </g>
    {usageBand && <g>
      <line className="pc-gridline" x1={usageBand.x} x2={usageBand.x + usageBand.w} y1={crisp(usageBand.y)} y2={crisp(usageBand.y)} />
      <line className="pc-usage-base" x1={usageBand.x} x2={usageBand.x + usageBand.w} y1={crisp(usageBand.y + usageBand.h)} y2={crisp(usageBand.y + usageBand.h)} />
      {usageBars(hours, win, usage.map, usage.maxWh, usageBand).filter((b) => b.h >= 0.5).map((b) => (
        <rect key={b.slot} className="pc-usage" x={geom.x(b.slot)} y={b.y} width={geom.barW} height={b.h} />
      ))}
      {usageMark && <text className="pc-tick" x={usageBand.x - 6} y={usageBand.y} textAnchor="end">
        <tspan x={usageBand.x - 6} dy="0.8em">{usageMark.value}</tspan>
        <tspan x={usageBand.x - 6} dy="1.2em">{usageMark.unit}</tspan>
      </text>}
    </g>}
    <g>
      {labels.map((l) => <text key={l.slot} className="pc-xlabel" x={left(l.slot) + slotW / 2} y={axis.y + 13} textAnchor="middle">{l.text}</text>)}
      {shownDates.map((l) => (
        <text key={l.slot} className="pc-xdate" x={Math.min(left(l.slot), plot.x + plot.w - 44)} y={axis.y + 27}>
          {fmtDay(hours[l.slot].startMs, locale, timezone)}
        </text>
      ))}
    </g>
  </g>;
});

interface OverlayProps {
  bands: Bands;
  win: Win;
  nowSlot: number | null;
  preview: number | null;
  pinned: number | null;
  selection: { from: number; to: number } | null;
}

// The thin layer that follows the pointer: now line, preview, pin and drag selection.
export function ChartOverlay({ bands, win, nowSlot, preview, pinned, selection }: OverlayProps) {
  const { plot } = bands;
  const slotW = win.span > 0 ? plot.w / win.span : plot.w;
  const inWin = (s: number | null): s is number => s !== null && s >= win.start && s < win.start + win.span;
  const left = (slot: number) => plot.x + (slot - win.start) * slotW;
  const nowVisible = nowSlot !== null && nowSlot >= win.start && nowSlot <= win.start + win.span;
  const sel = selection
    ? { from: Math.max(selection.from, win.start), to: Math.min(selection.to, win.start + win.span - 1) }
    : null;
  return <g>
    {nowVisible && <line className="pc-now" x1={crisp(left(nowSlot))} x2={crisp(left(nowSlot))} y1={plot.y} y2={plot.y + plot.h} />}
    {inWin(pinned) && <rect className="pc-col pc-col--pin" x={left(pinned) + 0.5} y={plot.y + 0.5} width={Math.max(1, slotW - 1)} height={plot.h - 1} />}
    {inWin(preview) && preview !== pinned && <rect className="pc-col pc-col--preview" x={left(preview)} y={plot.y} width={slotW} height={plot.h} />}
    {sel && sel.to >= sel.from && <rect className="pc-sel" x={left(sel.from) + 0.5} y={plot.y + 0.5}
      width={Math.max(1, (sel.to - sel.from + 1) * slotW - 1)} height={plot.h - 1} />}
  </g>;
}
