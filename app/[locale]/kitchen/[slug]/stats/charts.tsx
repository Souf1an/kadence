// Server-rendered SVG bar chart: no chart library, no client JavaScript.
// Time flows left to right in every language, so the chart is always dir="ltr".
// Screen readers get role="img" + an aria-label summary, plus a visually hidden table with
// the same data.
//
// Warm look (slice 4): soft bars with an edge, the highest bar filled and labelled with its value,
// gridlines at round values (0, half, top) labelled on the start side.

export type Bar = { label: string; value: number; display: string };

const W = 640;
const H = 230;
const PAD_TOP = 22;
const PAD_BOTTOM = 26;
const PAD_START = 34; // room for the gridline labels
const PAD_END = 6;

/** A round top for the axis: 1, 2, 2.5 or 5 times a power of ten, split in two steps. */
function niceTop(max: number): { top: number; step: number } {
  if (max <= 0) return { top: 1, step: 1 };
  const rough = max / 2;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? 10 * pow;
  return { top: step * Math.ceil(max / step), step };
}

export function BarChart({
  title,
  aside,
  summary,
  bars,
  labelHeader,
  valueHeader,
  format,
  maxLabels = 8,
}: {
  title: string;
  aside?: string; // one short line next to the title (for example the busiest hour)
  summary: string;
  bars: Bar[];
  labelHeader: string;
  valueHeader: string;
  format: (value: number) => string; // gridline labels
  maxLabels?: number;
}) {
  const max = Math.max(0, ...bars.map((b) => b.value));
  const peak = bars.findIndex((b) => b.value === max && max > 0);
  const { top, step } = niceTop(max);
  const plotW = W - PAD_START - PAD_END;
  const plotH = H - PAD_TOP - PAD_BOTTOM;
  const slot = plotW / Math.max(1, bars.length);
  const barWidth = Math.max(3, Math.min(30, slot * 0.66));
  const every = Math.max(1, Math.ceil(bars.length / maxLabels));
  const y = (v: number) => H - PAD_BOTTOM - (v / top) * plotH;
  const grid = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);

  return (
    <figure className="sales-card min-w-0">
      <div className="sales-card-head">
        <figcaption className="sales-card-title">{title}</figcaption>
        {aside && <span className="chart-aside">{aside}</span>}
      </div>
      {/* Never drawn narrower than the viewBox (640 px), so the 11 px axis labels stay readable; on a
          phone the chart scrolls sideways INSIDE its card (keyboard-focusable), the page does not. */}
      <div dir="ltr" className="mt-3 overflow-x-auto" tabIndex={0}>
        <svg role="img" aria-label={summary} viewBox={`0 0 ${W} ${H}`} className="chart h-auto w-full min-w-[40rem]">
          {grid.map((v) => (
            <g key={v}>
              <line x1={PAD_START} x2={W - PAD_END} y1={y(v)} y2={y(v)} className={v === 0 ? "chart-base" : "chart-grid"} />
              <text x={PAD_START - 6} y={y(v) + 4} fontSize="11" textAnchor="end" className="chart-tick">
                {format(v)}
              </text>
            </g>
          ))}
          {bars.map((b, i) => {
            const h = (b.value / top) * plotH;
            const x = PAD_START + i * slot + (slot - barWidth) / 2;
            const isPeak = i === peak;
            return (
              <g key={`${b.label}-${i}`}>
                {h > 0 && (
                  <rect x={x} y={H - PAD_BOTTOM - h} width={barWidth} height={h} rx={Math.min(5, barWidth / 3)} className={isPeak ? "chart-bar chart-peak" : "chart-bar"}>
                    <title>{`${b.label}: ${b.display}`}</title>
                  </rect>
                )}
                {isPeak && (
                  <text x={x + barWidth / 2} y={H - PAD_BOTTOM - h - 6} fontSize="11" fontWeight="600" textAnchor="middle" className="chart-peak-label">
                    {b.display}
                  </text>
                )}
                {i % every === 0 && (
                  <text x={PAD_START + i * slot + slot / 2} y={H - PAD_BOTTOM + 16} fontSize="11" textAnchor="middle" className="chart-tick">
                    {b.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{labelHeader}</th>
            <th scope="col">{valueHeader}</th>
          </tr>
        </thead>
        <tbody>
          {bars.map((b, i) => (
            <tr key={`${b.label}-${i}`}>
              <td>{b.label}</td>
              <td>{b.display}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
