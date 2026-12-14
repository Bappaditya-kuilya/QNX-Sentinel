import type { SensorFrame } from '../core/types';
import { CHANNEL_SPECS } from '../core/scenario';

interface SensorTracesPanelProps {
  frames: SensorFrame[];
}

export function SensorTracesPanel({ frames }: SensorTracesPanelProps) {
  const latest = frames[frames.length - 1];

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-slate-100">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            5-Channel Coupled Pump-Motor Traces
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Raw frames evaluated directly by sentinel-safety (FIFO 50); dashed red line indicates hard safety limit.
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-slate-500">
          Frame #{latest?.seq ?? 0}
        </span>
      </div>

      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
        {CHANNEL_SPECS.map((spec) => {
          const val = latest ? latest.channels[spec.key] : spec.nominal;
          const breached = val >= spec.hardHigh || val <= spec.hardLow;
          const w = 180;
          const h = 64;
          const range = Math.max(1e-6, spec.maxPlot - spec.minPlot);
          const yFor = (v: number) => {
            const clamped = Math.max(spec.minPlot, Math.min(spec.maxPlot, v));
            return 4 + (h - 8) * (1 - (clamped - spec.minPlot) / range);
          };

          const path = frames
            .map((f, i) => {
              const x = frames.length > 1 ? (i / (frames.length - 1)) * w : 0;
              return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${yFor(f.channels[spec.key]).toFixed(1)}`;
            })
            .join(' ');

          const limitY = yFor(spec.hardHigh);

          return (
            <div
              key={spec.key}
              className={`border rounded-md px-3 py-2.5 ${
                breached ? 'border-[#DC2626] bg-red-50/40' : 'border-slate-200 bg-slate-50/40'
              }`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-medium text-slate-600 truncate">{spec.label}</span>
                <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                  max {spec.hardHigh}
                </span>
              </div>

              <div className="mt-1 flex items-baseline">
                <span
                  className={`text-lg font-semibold font-mono tabular-nums ${
                    breached ? 'text-[#DC2626]' : 'text-slate-900'
                  }`}
                >
                  {spec.key === 'vibration_rms_g' ? val.toFixed(2) : val.toFixed(1)}
                </span>
                <span className="ml-1 text-xs font-mono text-slate-400">{spec.unit}</span>
              </div>

              <svg
                viewBox={`0 0 ${w} ${h}`}
                className="w-full h-14 mt-1.5 overflow-visible"
                role="img"
                aria-label={`${spec.label} live trace`}
              >
                <line
                  x1="0"
                  x2={w}
                  y1={limitY}
                  y2={limitY}
                  stroke="#DC2626"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  opacity="0.7"
                />
                {path && (
                  <path
                    d={path}
                    fill="none"
                    stroke={breached ? '#DC2626' : spec.color}
                    strokeWidth="1.75"
                    strokeLinejoin="round"
                  />
                )}
              </svg>
            </div>
          );
        })}
      </div>
    </section>
  );
}
