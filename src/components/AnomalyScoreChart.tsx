import { useState } from 'react';
import type { LeadTimeTracker, ScorePoint } from '../core/types';
import { DEFAULT_SAFETY_CONFIG } from '../core/safetyFsm';

interface AnomalyScoreChartProps {
  scores: ScorePoint[];
  leadTime: LeadTimeTracker;
}

export function AnomalyScoreChart({ scores, leadTime }: AnomalyScoreChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 960;
  const height = 220;
  const padL = 42;
  const padR = 16;
  const padT = 16;
  const padB = 26;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const yFor = (val: number) => padT + innerH * (1 - Math.max(0, Math.min(1, val)));
  const xFor = (idx: number) =>
    scores.length > 1 ? padL + (idx / (scores.length - 1)) * innerW : padL;

  // Build SVG paths (breaking Isolation Forest path when AI is offline / NaN)
  const ifSegments: string[] = [];
  let currentSeg: string[] = [];
  for (let i = 0; i < scores.length; i++) {
    const v = scores[i].iforest;
    if (Number.isFinite(v)) {
      currentSeg.push(`${currentSeg.length === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`);
    } else if (currentSeg.length > 0) {
      ifSegments.push(currentSeg.join(' '));
      currentSeg = [];
    }
  }
  if (currentSeg.length > 0) ifSegments.push(currentSeg.join(' '));

  const ewmaPath = scores
    .map((pt, i) => `${i === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${yFor(pt.ewma).toFixed(1)}`)
    .join(' ');

  // Contiguous ALERT / SAFE shading regions
  const alertRects: Array<{ x1: number; x2: number; mode: 'ALERT' | 'SAFE' }> = [];
  let activeBand: { startIdx: number; mode: 'ALERT' | 'SAFE' } | null = null;
  for (let i = 0; i < scores.length; i++) {
    const m = scores[i].mode;
    if (m === 'ALERT' || m === 'SAFE') {
      if (!activeBand || activeBand.mode !== m) {
        if (activeBand) {
          alertRects.push({ x1: xFor(activeBand.startIdx), x2: xFor(i), mode: activeBand.mode });
        }
        activeBand = { startIdx: i, mode: m };
      }
    } else if (activeBand) {
      alertRects.push({ x1: xFor(activeBand.startIdx), x2: xFor(i), mode: activeBand.mode });
      activeBand = null;
    }
  }
  if (activeBand) {
    alertRects.push({ x1: xFor(activeBand.startIdx), x2: xFor(scores.length - 1), mode: activeBand.mode });
  }

  const latest = scores[scores.length - 1];
  const inspected = hoverIdx !== null && scores[hoverIdx] ? scores[hoverIdx] : latest;

  // Compute early-warning lead time readout
  let leadSummary = 'Nominal — switch to A2 Drift to observe lead time';
  if (leadTime.onsetMs !== null) {
    if (leadTime.iforestAlertMs !== null && leadTime.hardLimitMs !== null) {
      const leadSec = ((leadTime.hardLimitMs - leadTime.iforestAlertMs) / 1000).toFixed(2);
      leadSummary = `IForest alerted ${leadSec}s before hard-limit crossing`;
    } else if (leadTime.iforestAlertMs !== null) {
      const sinceOnset = ((leadTime.iforestAlertMs - leadTime.onsetMs) / 1000).toFixed(2);
      leadSummary = `IForest alerted +${sinceOnset}s after onset (hard limit not yet breached)`;
    } else {
      leadSummary = 'Monitoring onset — awaiting threshold crossing';
    }
  }

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-slate-100">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Anomaly Score vs. Threshold (θ = {DEFAULT_SAFETY_CONFIG.thetaAlert.toFixed(2)})
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">{leadSummary}</p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
          <span className="text-[#2563EB] font-medium">
            ─ IForest: {inspected && Number.isFinite(inspected.iforest) ? inspected.iforest.toFixed(3) : 'OFFLINE'}
          </span>
          <span className="text-slate-500">
            ╌ EWMA: {inspected ? inspected.ewma.toFixed(3) : '—'}
          </span>
          <span className="text-[#D97706]">
            · θ_alert {DEFAULT_SAFETY_CONFIG.thetaAlert.toFixed(2)}
          </span>
        </div>
      </div>

      <div className="mt-3 relative">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-[228px] select-none cursor-crosshair"
          role="img"
          aria-label="Live anomaly score time series comparing Isolation Forest and EWMA baseline against safety alert threshold"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            if (scores.length < 2) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = ((e.clientX - rect.left) / rect.width) * width;
            const norm = (relX - padL) / innerW;
            const idx = Math.round(norm * (scores.length - 1));
            setHoverIdx(Math.max(0, Math.min(scores.length - 1, idx)));
          }}
        >
          {/* Horizontal grid ticks */}
          {[0.2, 0.4, 0.6, 0.8, 1.0].map((tick) => {
            const y = yFor(tick);
            return (
              <g key={tick}>
                <line x1={padL} x2={width - padR} y1={y} y2={y} stroke="#E2E8F0" strokeWidth="1" />
                <text
                  x={padL - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-slate-400 text-[10px] font-mono"
                >
                  {tick.toFixed(1)}
                </text>
              </g>
            );
          })}

          {/* ALERT / SAFE shading regions */}
          {alertRects.map((band, i) => (
            <rect
              key={i}
              x={band.x1}
              y={padT}
              width={Math.max(2, band.x2 - band.x1)}
              height={innerH}
              fill={band.mode === 'SAFE' ? 'rgba(220, 38, 38, 0.09)' : 'rgba(217, 119, 6, 0.10)'}
            />
          ))}

          {/* θ_clear hysteresis line */}
          <line
            x1={padL}
            x2={width - padR}
            y1={yFor(DEFAULT_SAFETY_CONFIG.thetaClear)}
            y2={yFor(DEFAULT_SAFETY_CONFIG.thetaClear)}
            stroke="#94A3B8"
            strokeWidth="1"
            strokeDasharray="3 4"
          />

          {/* θ_alert threshold line */}
          <line
            x1={padL}
            x2={width - padR}
            y1={yFor(DEFAULT_SAFETY_CONFIG.thetaAlert)}
            y2={yFor(DEFAULT_SAFETY_CONFIG.thetaAlert)}
            stroke="#D97706"
            strokeWidth="1.5"
            strokeDasharray="6 4"
          />
          <text
            x={width - padR - 4}
            y={yFor(DEFAULT_SAFETY_CONFIG.thetaAlert) - 5}
            textAnchor="end"
            className="fill-[#D97706] text-[10px] font-mono font-medium"
          >
            θ_alert ({DEFAULT_SAFETY_CONFIG.thetaAlert.toFixed(2)})
          </text>

          {/* EWMA baseline trace */}
          {ewmaPath && (
            <path d={ewmaPath} fill="none" stroke="#64748B" strokeWidth="1.4" strokeDasharray="4 3" />
          )}

          {/* Isolation Forest primary trace (gaps cleanly when AI worker is down) */}
          {ifSegments.map((seg, i) => (
            <path key={i} d={seg} fill="none" stroke="#2563EB" strokeWidth="2.2" strokeLinejoin="round" />
          ))}

          {/* Crosshair probe */}
          {hoverIdx !== null && scores[hoverIdx] && (
            <g>
              <line
                x1={xFor(hoverIdx)}
                x2={xFor(hoverIdx)}
                y1={padT}
                y2={height - padB}
                stroke="#0F172A"
                strokeWidth="1"
                strokeDasharray="2 2"
                opacity="0.45"
              />
              {Number.isFinite(scores[hoverIdx].iforest) && (
                <circle
                  cx={xFor(hoverIdx)}
                  cy={yFor(scores[hoverIdx].iforest)}
                  r="3.5"
                  fill="#2563EB"
                  stroke="#FFFFFF"
                  strokeWidth="1.5"
                />
              )}
            </g>
          )}

          {/* X-axis monotonic time markers */}
          {scores.length > 1 && (
            <>
              <text x={padL} y={height - 6} className="fill-slate-400 text-[10px] font-mono">
                {(scores[0].t_ms / 1000).toFixed(1)}s
              </text>
              <text
                x={padL + innerW / 2}
                y={height - 6}
                textAnchor="middle"
                className="fill-slate-400 text-[10px] font-mono"
              >
                {(scores[Math.floor(scores.length / 2)].t_ms / 1000).toFixed(1)}s
              </text>
              <text
                x={width - padR}
                y={height - 6}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono"
              >
                {(scores[scores.length - 1].t_ms / 1000).toFixed(1)}s
              </text>
            </>
          )}
        </svg>
      </div>
    </section>
  );
}
