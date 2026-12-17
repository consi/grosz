import type { ChartMarker } from '../../utils/priceChart';

// 8 px shape-coded event marks: start triangle, stop square, plug dot, unplug ring.
export function EventGlyph({ type, x, y }: { type: ChartMarker['type']; x: number; y: number }) {
  switch (type) {
    case 'start':
      return <path className="pc-glyph" d={`M${x - 3.5} ${y - 4}L${x + 4} ${y}L${x - 3.5} ${y + 4}Z`} />;
    case 'stop':
      return <rect className="pc-glyph" x={x - 3.5} y={y - 3.5} width={7} height={7} />;
    case 'plug':
      return <circle className="pc-glyph" cx={x} cy={y} r={4} />;
    case 'unplug':
      return <circle className="pc-glyph pc-glyph--ring" cx={x} cy={y} r={3.25} />;
  }
}
