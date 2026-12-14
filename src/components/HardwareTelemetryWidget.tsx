import { useState } from 'react';
import type {
  CpuCoreMetric,
  EccBankStatus,
  HardwareTelemetryState,
  ThermalThrottleState,
} from '../core/types';

interface HardwareTelemetryWidgetProps {
  hardware: HardwareTelemetryState;
  tickMs: number;
  onToggleThermalStress: () => void;
  onInjectEccCorrection: (bankIndex?: number) => void;
  onResetCounters: () => void;
}

type BreakdownTab = 'all' | 'thermal' | 'ecc';

function formatThrottle(state: ThermalThrottleState): { glyph: string; label: string; color: string; barColor: string } {
  switch (state) {
    case 'NOMINAL':
      return { glyph: '●', label: 'Nominal', color: 'text-[#16A34A]', barColor: '#16A34A' };
    case 'WARNING':
      return { glyph: '▲', label: 'Warm', color: 'text-[#D97706]', barColor: '#D97706' };
    case 'THROTTLED':
      return { glyph: '▲', label: 'Throttled', color: 'text-[#EA580C]', barColor: '#EA580C' };
    case 'CRITICAL':
      return { glyph: '✖', label: 'Critical', color: 'text-[#DC2626]', barColor: '#DC2626' };
  }
}

function formatEccStatus(status: EccBankStatus): { glyph: string; label: string; color: string } {
  switch (status) {
    case 'HEALTHY':
      return { glyph: '●', label: 'Healthy', color: 'text-[#16A34A]' };
    case 'DEGRADED':
      return { glyph: '▲', label: 'Elevated CE', color: 'text-[#D97706]' };
    case 'FAULT':
      return { glyph: '✖', label: 'UE Fault', color: 'text-[#DC2626]' };
  }
}

function CoreTempSparkline({ core }: { core: CpuCoreMetric }) {
  const w = 72;
  const h = 22;
  const minT = 38;
  const maxT = 98;
  const range = maxT - minT;
  const yFor = (v: number) => {
    const clamped = Math.max(minT, Math.min(maxT, v));
    return 2 + (h - 4) * (1 - (clamped - minT) / range);
  };

  const hist = core.tempHistory;
  const path = hist
    .map((v, i) => {
      const x = hist.length > 1 ? (i / (hist.length - 1)) * w : w;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${yFor(v).toFixed(1)}`;
    })
    .join(' ');

  const throttleLineY = yFor(82);
  const meta = formatThrottle(core.throttleState);

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="w-[72px] h-[22px] shrink-0 overflow-visible"
      role="img"
      aria-label={`${core.label} thermal history`}
    >
      <line
        x1="0"
        x2={w}
        y1={throttleLineY}
        y2={throttleLineY}
        stroke="#EA580C"
        strokeWidth="0.75"
        strokeDasharray="2 2"
        opacity="0.55"
      />
      {path && (
        <path
          d={path}
          fill="none"
          stroke={meta.barColor}
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

export function HardwareTelemetryWidget({
  hardware,
  tickMs,
  onToggleThermalStress,
  onInjectEccCorrection,
  onResetCounters,
}: HardwareTelemetryWidgetProps) {
  const [viewTab, setViewTab] = useState<BreakdownTab>('all');

  const pkgState =
    hardware.packageTempC >= 90
      ? formatThrottle('CRITICAL')
      : hardware.packageTempC >= 82
        ? formatThrottle('THROTTLED')
        : hardware.packageTempC >= 72
          ? formatThrottle('WARNING')
          : formatThrottle('NOMINAL');

  const totalThrottleEvents = hardware.cores.reduce((acc, c) => acc + c.throttleEvents, 0);
  const hasCounters = hardware.totalCe > 0 || hardware.totalUe > 0 || totalThrottleEvents > 0;
  const showThermal = viewTab === 'all' || viewTab === 'thermal';
  const showEcc = viewTab === 'all' || viewTab === 'ecc';

  return (
    <section
      aria-label="Hardware telemetry sensor metrics breakdown"
      data-testid="hardware-telemetry-widget"
      className="bg-white border border-slate-200 rounded-lg overflow-hidden"
    >
      {/* Header bar: Title + unboxed metadata on left, filter tabs & controls on right */}
      <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">
            Hardware Telemetry Breakdown
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            CPU core thermal throttle states · Memory ECC correction counters · TjMax 95 °C
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Interactive segmented filter control */}
          <div
            role="tablist"
            aria-label="Hardware telemetry view"
            className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md"
          >
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'thermal', label: 'CPU Thermal' },
                { id: 'ecc', label: 'Memory ECC' },
              ] as Array<{ id: BreakdownTab; label: string }>
            ).map((tab) => {
              const active = viewTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setViewTab(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onToggleThermalStress}
            aria-pressed={hardware.thermalStressActive}
            className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              hardware.thermalStressActive
                ? 'bg-amber-50 text-[#B45309] border-amber-300 hover:bg-amber-100'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            {hardware.thermalStressActive ? 'Stop Thermal Load' : 'Simulate Thermal Load'}
          </button>

          <button
            type="button"
            onClick={() => onInjectEccCorrection(2)}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Inject ECC Event
          </button>

          {hasCounters && (
            <button
              type="button"
              onClick={onResetCounters}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Clear Counters
            </button>
          )}
        </div>
      </div>

      {/* 4-column summary strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/50">
        <div className="px-4 py-2.5" data-testid="hw-package-temp">
          <div className="text-xs text-slate-500">Package Peak Temp</div>
          <div className="mt-0.5 flex items-baseline justify-between gap-2">
            <div className="flex items-baseline">
              <span className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                {hardware.packageTempC.toFixed(1)}
              </span>
              <span className="ml-1 text-xs font-mono text-slate-400">°C</span>
            </div>
            <span className={`text-xs font-medium font-mono ${pkgState.color}`}>
              <span aria-hidden="true" className="mr-1">{pkgState.glyph}</span>
              {pkgState.label}
            </span>
          </div>
        </div>

        <div className="px-4 py-2.5" data-testid="hw-throttled-cores">
          <div className="text-xs text-slate-500">Throttled Cores</div>
          <div className="mt-0.5 flex items-baseline justify-between gap-2">
            <div className="flex items-baseline">
              <span
                className={`text-lg font-semibold font-mono tabular-nums ${
                  hardware.throttledCoreCount > 0 ? 'text-[#EA580C]' : 'text-slate-900'
                }`}
              >
                {hardware.throttledCoreCount}
              </span>
              <span className="ml-1 text-xs font-mono text-slate-400">/ {hardware.cores.length}</span>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {totalThrottleEvents} events
            </span>
          </div>
        </div>

        <div className="px-4 py-2.5" data-testid="hw-total-ce">
          <div className="text-xs text-slate-500">ECC Correctable (CE)</div>
          <div className="mt-0.5 flex items-baseline justify-between gap-2">
            <div className="flex items-baseline">
              <span
                className={`text-lg font-semibold font-mono tabular-nums ${
                  hardware.totalCe >= 8 ? 'text-[#D97706]' : 'text-slate-900'
                }`}
              >
                {hardware.totalCe}
              </span>
              <span className="ml-1 text-xs font-mono text-slate-400">bits</span>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              Single-bit scrubbed
            </span>
          </div>
        </div>

        <div className="px-4 py-2.5" data-testid="hw-total-ue">
          <div className="text-xs text-slate-500">ECC Uncorrectable (UE)</div>
          <div className="mt-0.5 flex items-baseline justify-between gap-2">
            <div className="flex items-baseline">
              <span
                className={`text-lg font-semibold font-mono tabular-nums ${
                  hardware.totalUe > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'
                }`}
              >
                {hardware.totalUe}
              </span>
              <span className="ml-1 text-xs font-mono text-slate-400">faults</span>
            </div>
            <span
              className={`text-xs font-medium font-mono ${
                hardware.totalUe > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'
              }`}
            >
              <span aria-hidden="true" className="mr-1">{hardware.totalUe > 0 ? '✖' : '●'}</span>
              {hardware.totalUe > 0 ? 'Fatal' : 'Zero UE'}
            </span>
          </div>
        </div>
      </div>

      {/* Breakdown Grid: CPU Thermal Table + Memory ECC Counter Table */}
      <div
        className={`grid grid-cols-1 ${
          showThermal && showEcc ? 'xl:grid-cols-2 xl:divide-x' : ''
        } divide-y xl:divide-y-0 divide-slate-200`}
      >
        {showThermal && (
          <div className="p-4" data-testid="hw-cpu-thermal-panel">
            <div className="flex items-baseline justify-between gap-2 mb-2.5">
              <h3 className="text-xs font-semibold text-slate-800">
                CPU Core Thermal &amp; Throttle States
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                Throttle threshold 82 °C · Crit 90 °C
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
                    <th className="py-1.5 pr-2 font-medium">Core / Affinity</th>
                    <th className="py-1.5 px-2 text-right font-medium">Temp</th>
                    <th className="py-1.5 px-2 text-center font-medium hidden sm:table-cell">Trend</th>
                    <th className="py-1.5 px-2 text-right font-medium">Clock</th>
                    <th className="py-1.5 pl-2 text-right font-medium">State</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {hardware.cores.map((core) => {
                    const st = formatThrottle(core.throttleState);
                    const freqPct = Math.round((core.freqMHz / core.maxFreqMHz) * 100);
                    return (
                      <tr key={core.coreId} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-2 pr-2">
                          <div className="font-medium text-slate-900 font-mono tabular-nums">
                            {core.label}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[155px]">
                            {core.affinityRole}
                          </div>
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">
                          <div className="font-semibold text-slate-900">
                            {core.tempC.toFixed(1)} °C
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {core.utilizationPct}% load
                          </div>
                        </td>
                        <td className="py-2 px-2 hidden sm:table-cell">
                          <div className="flex justify-center">
                            <CoreTempSparkline core={core} />
                          </div>
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">
                          <div className="text-slate-900">{core.freqMHz} MHz</div>
                          <div className="text-[11px] text-slate-400">{freqPct}% cap</div>
                        </td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap">
                          <div className={`font-medium font-mono ${st.color}`}>
                            <span aria-hidden="true" className="mr-1">{st.glyph}</span>
                            {st.label}
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-slate-400">
                            {core.throttleEvents} trip{core.throttleEvents === 1 ? '' : 's'}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {showEcc && (
          <div className="p-4" data-testid="hw-memory-ecc-panel">
            <div className="flex items-baseline justify-between gap-2 mb-2.5">
              <h3 className="text-xs font-semibold text-slate-800">
                Memory ECC Correction Counters
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                EDAC scrub telemetry · 4 banks
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
                    <th className="py-1.5 pr-2 font-medium">Bank / Region</th>
                    <th className="py-1.5 px-2 text-right font-medium">CE</th>
                    <th className="py-1.5 px-2 text-right font-medium">UE</th>
                    <th className="py-1.5 px-2 text-right font-medium hidden sm:table-cell">Scrub</th>
                    <th className="py-1.5 pl-2 text-right font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {hardware.eccBanks.map((bank, idx) => {
                    const st = formatEccStatus(bank.status);
                    const ageSec =
                      bank.lastCorrectionMs !== null
                        ? Math.max(0, (tickMs - bank.lastCorrectionMs) / 1000).toFixed(1)
                        : null;
                    return (
                      <tr key={bank.bankId} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-2 pr-2">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-slate-900 font-mono">
                              {bank.bankId}
                            </span>
                            <button
                              type="button"
                              onClick={() => onInjectEccCorrection(idx)}
                              aria-label={`Inject single-bit ECC correction on ${bank.bankId}`}
                              className="text-[11px] text-[#2563EB] hover:underline cursor-pointer whitespace-nowrap"
                            >
                              +1 CE
                            </button>
                          </div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[140px]">
                            {bank.region}
                          </div>
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">
                          <div
                            className={`font-semibold ${
                              bank.correctableCe > 0 ? 'text-[#D97706]' : 'text-slate-900'
                            }`}
                          >
                            {bank.correctableCe}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {bank.ceRatePerMin.toFixed(1)}/m
                          </div>
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">
                          <span
                            className={`font-semibold ${
                              bank.uncorrectableUe > 0 ? 'text-[#DC2626]' : 'text-slate-600'
                            }`}
                          >
                            {bank.uncorrectableUe}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums hidden sm:table-cell">
                          <div className="text-slate-900">{bank.scrubRateMbS} MB/s</div>
                          <div className="text-[11px] text-slate-400">
                            {ageSec !== null ? `${ageSec}s ago` : 'No events'}
                          </div>
                        </td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap">
                          <span className={`font-medium font-mono ${st.color}`}>
                            <span aria-hidden="true" className="mr-1">{st.glyph}</span>
                            {st.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
