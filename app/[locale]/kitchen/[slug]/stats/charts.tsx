// Server-rendered SVG bar chart: no chart library, no client JavaScript.
// Time flows left to right in every language, so the chart is always dir="ltr".
// Screen readers get role="img" + an aria-label summary, plus a visually hidden table with
// the same data.

export type Bar = { label: string; value: number; display: string };

const W = 640;
const H = 220;
const PAD_TOP = 18;
const PAD_BOTTOM = 26;
const PAD_X = 6;

export function BarChart({
  title,
  summary,
  bars,
  maxDisplay,
  labelHeader,
  valueHeader,
  maxLabels = 8,
}: {
  title: string;
  summary: string;
  bars: Bar[];
  maxDisplay: string; // the largest value, formatted, shown at the top line
  labelHeader: string;
  valueHeader: string;
  maxLabels?: number;
}) {
  const max = Math.max(0, ...bars.map((b) => b.value));
  const slot = (W - 2 * PAD_X) / Math.max(1, bars.length);
  const barWidth = Math.max(2, Math.min(48, slot * 0.7));
  const plotH = H - PAD_TOP - PAD_BOTTOM;
  const every = Math.max(1, Math.ceil(bars.length / maxLabels));

  return (
    <figure className="rounded-xl border p-4">
      <figcaption className="font-semibold">{title}</figcaption>
      <div dir="ltr" className="mt-3">
        <svg role="img" aria-label={summary} viewBox={`0 0 ${W} ${H}`} className="h-auto w-full">
          {/* top reference line with the maximum value */}
          <line x1={PAD_X} x2={W - PAD_X} y1={PAD_TOP} y2={PAD_TOP} className="stroke-gray-200" strokeDasharray="4 4" />
          <text x={PAD_X} y={PAD_TOP - 5} fontSize="11" className="fill-gray-500">
            {maxDisplay}
          </text>
          {/* baseline */}
          <line x1={PAD_X} x2={W - PAD_X} y1={H - PAD_BOTTOM} y2={H - PAD_BOTTOM} className="stroke-gray-300" />
          {bars.map((b, i) => {
            const h = max > 0 ? (b.value / max) * plotH : 0;
            const x = PAD_X + i * slot + (slot - barWidth) / 2;
            return (
              <g key={`${b.label}-${i}`}>
                <rect
                  x={x}
                  y={H - PAD_BOTTOM - h}
                  width={barWidth}
                  height={h}
                  rx={2}
                  className="fill-gray-800"
                >
                  <title>{`${b.label}: ${b.display}`}</title>
                </rect>
                {i % every === 0 && (
                  <text
                    x={PAD_X + i * slot + slot / 2}
                    y={H - PAD_BOTTOM + 16}
                    fontSize="11"
                    textAnchor="middle"
                    className="fill-gray-500"
                  >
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
