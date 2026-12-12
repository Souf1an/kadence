// Server-rendered bar chart: no chart library, no client JavaScript.
// Time flows left to right in every language, so the chart is always dir="ltr".
// Screen readers get role="img" + an aria-label summary, plus a visually hidden table with
// the same data.
//
// Warm look (slice 4): soft bars with an edge, the highest bar filled and labelled with its value,
// gridlines at round values (0, half, top) labelled on the start side.
//
// HTML and CSS, not SVG (Dec 12, owner: in production "10,000" was cut to "),000"). The SVG had a fixed gutter
// for the axis labels and scaled its text with the card, so the full-width "Sales per day" drew 11 px labels at
// about 19 px. Now the axis column is as wide as its widest formatted label (any language, any amount), and
// every label is real text at the dashboard's sizes (globals.css "Chart"). scripts/ui-snapshots.ts fails on any
// clipped chart label.
import type { CSSProperties } from "react";

export type Bar = { label: string; value: number; display: string };

/** A round top for the axis: 1, 2, 2.5 or 5 times a power of ten, split in two steps. */
function niceTop(max: number): { top: number; step: number } {
  if (max <= 0) return { top: 1, step: 1 };
  const rough = max / 2;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? 10 * pow;
  return { top: step * Math.ceil(max / step), step };
}

const pct = (v: number) => `${Math.round(v * 10000) / 100}%`;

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
  const every = Math.max(1, Math.ceil(bars.length / maxLabels));
  const grid = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  // The peak's value label sits above its bar, centred; near either end it is anchored to that end instead, so it
  // never runs past the chart.
  const peakAlign = peak < 0 ? "center" : peak < bars.length * 0.15 ? "start" : peak >= bars.length * 0.85 ? "end" : "center";

  return (
    <figure className="sales-card min-w-0">
      <div className="sales-card-head">
        <figcaption className="sales-card-title">{title}</figcaption>
        {aside && <span className="chart-aside">{aside}</span>}
      </div>
      {/* Never narrower than 36rem, so the labels stay readable; on a phone the chart scrolls sideways INSIDE its
          card (keyboard-focusable), the page does not. */}
      <div dir="ltr" className="chart-scroll mt-3" tabIndex={0}>
        <div role="img" aria-label={summary} className="chart">
          <div className="chart-y" aria-hidden="true">
            {grid.map((v) => (
              <span key={v} data-chart-label="" style={{ "--p": v / top } as CSSProperties}>
                {format(v)}
              </span>
            ))}
          </div>
          <div className="chart-plot" aria-hidden="true">
            {grid.map((v) => (
              <i key={v} className={v === 0 ? "chart-base" : "chart-grid"} style={{ bottom: pct(v / top) }} />
            ))}
            {bars.map((b, i) => {
              const isPeak = i === peak;
              return (
                <div key={`${b.label}-${i}`} className="chart-slot">
                  {b.value > 0 && <span className={isPeak ? "chart-bar chart-peak" : "chart-bar"} style={{ height: pct(b.value / top) }} title={`${b.label}: ${b.display}`} />}
                  {isPeak && (
                    <span data-chart-label="" className="chart-peak-label" data-align={peakAlign} style={{ bottom: `calc(${pct(b.value / top)} + 0.375rem)` }}>
                      {b.display}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          <div className="chart-x" aria-hidden="true">
            {bars.map((b, i) => (
              <span key={`${b.label}-${i}`}>{i % every === 0 && <span data-chart-label="">{b.label}</span>}</span>
            ))}
          </div>
        </div>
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
