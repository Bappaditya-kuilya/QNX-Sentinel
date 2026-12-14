import { Volume2, VolumeX } from 'lucide-react';
import type { AiHealth, SafetyMode, SafetyState } from '../core/types';

interface StatusStripProps {
  safety: SafetyState;
  tickMs: number;
  totalRestarts: number;
  latestInferUs: number;
  seed: number;
  isPaused: boolean;
  audioAlertsEnabled: boolean;
  onToggleAudioAlerts: () => void;
  onTogglePause: () => void;
  onResetSim: () => void;
}

function formatMode(mode: SafetyMode): { glyph: string; color: string; sub: string } {
  switch (mode) {
    case 'NORMAL':
      return { glyph: '●', color: 'text-[#16A34A]', sub: 'Nominal operation' };
    case 'ALERT':
      return { glyph: '▲', color: 'text-[#D97706]', sub: 'Early warning derate' };
    case 'SAFE':
      return { glyph: '✖', color: 'text-[#DC2626]', sub: 'Latched · RESET req.' };
    default:
      return { glyph: '○', color: 'text-slate-600', sub: 'Self-test active' };
  }
}

function formatAiHealth(health: AiHealth): { glyph: string; color: string; sub: string } {
  switch (health) {
    case 'OK':
      return { glyph: '●', color: 'text-[#16A34A]', sub: 'Advisories nominal' };
    case 'LOST':
      return { glyph: '▲', color: 'text-[#D97706]', sub: 'Rules-only fallback' };
    case 'QUARANTINED':
      return { glyph: '✖', color: 'text-[#DC2626]', sub: 'Crash-loop guarded' };
  }
}

export function StatusStrip({
  safety,
  tickMs,
  totalRestarts,
  latestInferUs,
  seed,
  isPaused,
  audioAlertsEnabled,
  onToggleAudioAlerts,
  onTogglePause,
  onResetSim,
}: StatusStripProps) {
  const modeMeta = formatMode(safety.mode);
  const aiMeta = formatAiHealth(safety.aiHealth);

  return (
    <section aria-label="System telemetry status" className="bg-white border border-slate-200 rounded-lg">
      {/* Honest provenance bar per PRD §4.3 */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-200 bg-slate-50/70">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span className="font-semibold text-slate-900">Digital Twin Simulation</span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span>Browser physics + real Isolation Forest (not QNX hardware)</span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span className="font-mono tabular-nums text-slate-500">Seed {seed}</span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span className="font-mono tabular-nums text-slate-500">
            {isPaused ? 'Paused' : 'Streaming 25 Hz'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleAudioAlerts}
            aria-pressed={audioAlertsEnabled}
            data-testid="audio-alert-toggle"
            title="Play audio chime when safety drops below Nominal or a fault is injected"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              audioAlertsEnabled
                ? 'bg-blue-50 text-[#1D4ED8] border-blue-200 hover:bg-blue-100'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            {audioAlertsEnabled ? (
              <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <VolumeX className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{audioAlertsEnabled ? 'Alert Chime: On' : 'Alert Chime: Off'}</span>
          </button>
          <button
            type="button"
            onClick={onTogglePause}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isPaused ? 'Resume Stream' : 'Pause Stream'}
          </button>
          <button
            type="button"
            onClick={onResetSim}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Reset Session
          </button>
        </div>
      </div>

      {/* 6-column KPI ribbon separated by clean hairlines */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 divide-y md:divide-y-0 md:divide-x divide-slate-200">
        <div className="px-4 py-3.5" data-testid="kpi-safety-mode">
          <div className="text-xs font-medium text-slate-500">Safety Mode</div>
          <div className={`mt-1 text-xl font-semibold font-mono tabular-nums ${modeMeta.color}`}>
            <span aria-hidden="true" className="mr-1.5">{modeMeta.glyph}</span>
            {safety.mode}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 truncate">{modeMeta.sub}</div>
        </div>

        <div className="px-4 py-3.5" data-testid="kpi-ai-health">
          <div className="text-xs font-medium text-slate-500">AI Health</div>
          <div className={`mt-1 text-xl font-semibold font-mono tabular-nums ${aiMeta.color}`}>
            <span aria-hidden="true" className="mr-1.5">{aiMeta.glyph}</span>
            {safety.aiHealth}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 truncate">{aiMeta.sub}</div>
        </div>

        <div className="px-4 py-3.5" data-testid="kpi-actuator">
          <div className="text-xs font-medium text-slate-500">Actuator Command</div>
          <div className="mt-1 flex items-baseline">
            <span className="text-xl font-semibold font-mono tabular-nums text-slate-900">
              {safety.actuatorPct}
            </span>
            <span className="ml-1 text-xs font-mono text-slate-400">%</span>
          </div>
          <div className="mt-0.5 text-xs text-slate-500 truncate">
            {safety.plantDeadManTripped
              ? 'Dead-man tripped'
              : safety.actuatorPct === 0
                ? 'Output zeroed'
                : safety.actuatorPct === 50
                  ? 'Derated (ALERT)'
                  : 'Full authority'}
          </div>
        </div>

        <div className="px-4 py-3.5" data-testid="kpi-safety-misses">
          <div className="text-xs font-medium text-slate-500">Safety Loop Jitter</div>
          <div className="mt-1 flex items-baseline">
            <span className="text-xl font-semibold font-mono tabular-nums text-slate-900">
              {safety.loopJitterMs.toFixed(2)}
            </span>
            <span className="ml-1 text-xs font-mono text-slate-400">ms</span>
          </div>
          <div className="mt-0.5 text-xs font-mono tabular-nums text-[#16A34A]">
            {safety.deadlineMisses} deadline misses
          </div>
        </div>

        <div className="px-4 py-3.5" data-testid="kpi-ham-restarts">
          <div className="text-xs font-medium text-slate-500">HAM Restarts</div>
          <div className="mt-1 flex items-baseline">
            <span className="text-xl font-semibold font-mono tabular-nums text-slate-900">
              {totalRestarts}
            </span>
            <span className="ml-1.5 text-xs font-mono text-slate-400">
              / {latestInferUs} µs infer
            </span>
          </div>
          <div className="mt-0.5 text-xs text-slate-500 truncate">Progress heartbeat armed</div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-xs font-medium text-slate-500">Monotonic Clock</div>
          <div className="mt-1 flex items-baseline">
            <span className="text-xl font-semibold font-mono tabular-nums text-slate-900">
              {(tickMs / 1000).toFixed(2)}
            </span>
            <span className="ml-1 text-xs font-mono text-slate-400">s</span>
          </div>
          <div className="mt-0.5 text-xs font-mono tabular-nums text-slate-500 truncate">
            {Math.round(tickMs * 1_000_000).toLocaleString()} ns
          </div>
        </div>
      </div>
    </section>
  );
}
