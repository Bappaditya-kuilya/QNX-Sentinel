import { useState } from 'react';
import type {
  NetworkHealthState,
  NetworkPartitionMetric,
  NetworkTelemetryState,
} from '../core/types';

interface NetworkTelemetryWidgetProps {
  network: NetworkTelemetryState;
  onToggleFlood: () => void;
  onInjectDrop: (ifaceIndex?: number) => void;
  onResetCounters: () => void;
}

type NetworkViewTab = 'all' | 'latency' | 'drops';

function formatNetStatus(status: NetworkHealthState): {
  glyph: string;
  label: string;
  color: string;
  stroke: string;
} {
  switch (status) {
    case 'NOMINAL':
      return { glyph: '●', label: 'Nominal', color: 'text-[#16A34A]', stroke: '#16A34A' };
    case 'CONGESTED':
      return { glyph: '▲', label: 'Congested', color: 'text-[#D97706]', stroke: '#D97706' };
    case 'DROPPING':
      return { glyph: '✖', label: 'Dropping', color: 'text-[#DC2626]', stroke: '#DC2626' };
  }
}

function LatencySparkline({ metric }: { metric: NetworkPartitionMetric }) {
  const w = 84;
  const h = 22;
  const maxL = metric.isSafetyCritical ? 2.5 : 22;
  const yFor = (v: number) => {
    const clamped = Math.max(0, Math.min(maxL, v));
    return 2 + (h - 4) * (1 - clamped / maxL);
  };

  const hist = metric.latencyHistory;
  const path = hist
    .map((v, i) => {
      const x = hist.length > 1 ? (i / (hist.length - 1)) * w : w;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${yFor(v).toFixed(1)}`;
    })
    .join(' ');

  const threshY = yFor(metric.isSafetyCritical ? 0.8 : 12.0);
  const st = formatNetStatus(metric.status);

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="w-[84px] h-[22px] shrink-0 overflow-visible"
      role="img"
      aria-label={`${metric.iface} latency history`}
    >
      <line
        x1="0"
        x2={w}
        y1={threshY}
        y2={threshY}
        stroke="#DC2626"
        strokeWidth="0.75"
        strokeDasharray="2 2"
        opacity="0.5"
      />
      {path && (
        <path
          d={path}
          fill="none"
          stroke={st.stroke}
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

export function NetworkTelemetryWidget({
  network,
  onToggleFlood,
  onInjectDrop,
  onResetCounters,
}: NetworkTelemetryWidgetProps) {
  const [viewTab, setViewTab] = useState<NetworkViewTab>('all');

  const droppingCount = network.interfaces.filter((i) => i.status === 'DROPPING').length;
  const safetyIface = network.interfaces.find((i) => i.isSafetyCritical) ?? network.interfaces[0];
  const hasCounters = network.totalPartitionDrops > 0 || network.totalPacketErrors > 0;
  const showDrops = viewTab === 'all' || viewTab === 'drops';
  const showLatency = viewTab === 'all' || viewTab === 'latency';

  const peakStatus =
    network.peakLatencyMs >= 12
      ? formatNetStatus('DROPPING')
      : network.peakLatencyMs >= 4.5
        ? formatNetStatus('CONGESTED')
        : formatNetStatus('NOMINAL');

  return (
    <section
      aria-label="Network interface packet error and adaptive partition latency monitor"
      data-testid="network-telemetry-widget"
      className="bg-white border border-slate-200 rounded-lg overflow-hidden"
    >
      {/* Header bar */}
      <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">
            Network Interface &amp; APS Drop Monitor
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            QNX io-sock packet errors · Adaptive partition drops &amp; latency · S8 flood isolation
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Network telemetry columns"
            className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md"
          >
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'drops', label: 'Errors & Drops' },
                { id: 'latency', label: 'Latency' },
              ] as Array<{ id: NetworkViewTab; label: string }>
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
            onClick={onToggleFlood}
            aria-pressed={network.floodStressActive}
            className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              network.floodStressActive
                ? 'bg-red-50 text-[#DC2626] border-red-200 hover:bg-red-100'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            {network.floodStressActive ? 'Stop APS Flood' : 'Simulate APS Flood'}
          </button>

          <button
            type="button"
            onClick={() => onInjectDrop(2)}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Inject Packet Drop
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
        <div className="min-w-0 px-3 sm:px-4 py-2.5" data-testid="net-total-drops">
          <div className="text-xs text-slate-500">APS Partition Drops</div>
          <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            <div className="flex items-baseline">
              <span
                className={`text-lg font-semibold font-mono tabular-nums ${
                  network.totalPartitionDrops > 0 ? 'text-[#DC2626]' : 'text-slate-900'
                }`}
              >
                {network.totalPartitionDrops}
              </span>
              <span className="ml-1 text-xs font-mono text-slate-400">pkts</span>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
              {droppingCount} shedding
            </span>
          </div>
        </div>

        <div className="min-w-0 px-3 sm:px-4 py-2.5" data-testid="net-total-errors">
          <div className="text-xs text-slate-500">Packet Errors (RX/TX)</div>
          <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            <div className="flex items-baseline">
              <span
                className={`text-lg font-semibold font-mono tabular-nums ${
                  network.totalPacketErrors > 0 ? 'text-[#D97706]' : 'text-slate-900'
                }`}
              >
                {network.totalPacketErrors}
              </span>
              <span className="ml-1 text-xs font-mono text-slate-400">CRC</span>
            </div>
            <span className="text-xs font-mono text-slate-500 whitespace-nowrap">
              io-sock counters
            </span>
          </div>
        </div>

        <div className="min-w-0 px-3 sm:px-4 py-2.5" data-testid="net-peak-latency">
          <div className="text-xs text-slate-500">Peak Interface Latency</div>
          <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            <div className="flex items-baseline">
              <span className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                {network.peakLatencyMs.toFixed(2)}
              </span>
              <span className="ml-1 text-xs font-mono text-slate-400">ms</span>
            </div>
            <span className={`text-xs font-medium font-mono whitespace-nowrap ${peakStatus.color}`}>
              <span aria-hidden="true" className="mr-1">{peakStatus.glyph}</span>
              {peakStatus.label}
            </span>
          </div>
        </div>

        <div className="min-w-0 px-3 sm:px-4 py-2.5" data-testid="net-safety-isolation">
          <div className="text-xs text-slate-500">Safety Partition ({safetyIface.iface})</div>
          <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            <div className="flex items-baseline">
              <span
                className={`text-lg font-semibold font-mono tabular-nums ${
                  network.safetyPartitionDrops === 0 ? 'text-[#16A34A]' : 'text-[#DC2626]'
                }`}
              >
                {network.safetyPartitionDrops}
              </span>
              <span className="ml-1 text-xs font-mono text-slate-400">drops</span>
            </div>
            <span className="text-xs font-mono tabular-nums text-[#16A34A] whitespace-nowrap">
              {safetyIface.latencyMs.toFixed(2)} ms · 55% APS
            </span>
          </div>
        </div>
      </div>

      {/* Interface & APS breakdown table */}
      <div className="p-4 overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
              <th className="py-1.5 pr-3 font-medium">Interface / APS Partition</th>
              <th className="py-1.5 px-2 text-right font-medium hidden md:table-cell">Traffic (RX / TX)</th>
              {showDrops && (
                <>
                  <th className="py-1.5 px-2 text-right font-medium" data-testid="col-net-errors">
                    Errors
                  </th>
                  <th className="py-1.5 px-2 text-right font-medium" data-testid="col-net-drops">
                    APS Drops
                  </th>
                </>
              )}
              {showLatency && (
                <>
                  <th className="py-1.5 px-2 text-right font-medium" data-testid="col-net-latency">
                    Latency
                  </th>
                  <th className="py-1.5 px-2 text-center font-medium hidden sm:table-cell">Trend</th>
                  <th className="py-1.5 px-2 text-right font-medium hidden lg:table-cell">Jitter</th>
                </>
              )}
              <th className="py-1.5 pl-2 text-right font-medium">State</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {network.interfaces.map((item, idx) => {
              const st = formatNetStatus(item.status);
              const totalErr = item.rxErrors + item.txErrors;
              return (
                <tr key={item.iface} className="hover:bg-slate-50/70 transition-colors">
                  <td className="py-2 pr-3">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold font-mono text-slate-900">{item.iface}</span>
                      <span className="text-[11px] font-mono text-slate-500 whitespace-nowrap">
                        {item.partition} · {item.budgetPct}%
                      </span>
                      {!item.isSafetyCritical && (
                        <button
                          type="button"
                          onClick={() => onInjectDrop(idx)}
                          aria-label={`Inject adaptive partition drop burst on ${item.iface}`}
                          className="text-[11px] text-[#2563EB] hover:underline cursor-pointer whitespace-nowrap"
                        >
                          +Drop
                        </button>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate max-w-[230px]">
                      {item.role}
                    </div>
                  </td>

                  <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-600 hidden md:table-cell whitespace-nowrap">
                    <div>{item.rxPackets.toLocaleString()} rx</div>
                    <div className="text-[11px] text-slate-400">{item.txPackets.toLocaleString()} tx</div>
                  </td>

                  {showDrops && (
                    <>
                      <td className="py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className={`font-semibold ${totalErr > 0 ? 'text-[#D97706]' : 'text-slate-900'}`}>
                          {totalErr}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {item.rxErrors}r / {item.txErrors}t
                        </div>
                      </td>

                      <td className="py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                        <div
                          className={`font-semibold ${
                            item.partitionDrops > 0 ? 'text-[#DC2626]' : 'text-slate-900'
                          }`}
                        >
                          {item.partitionDrops}
                        </div>
                        <div className="text-[11px] text-slate-400">{item.dropRatePct.toFixed(2)}%</div>
                      </td>
                    </>
                  )}

                  {showLatency && (
                    <>
                      <td className="py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                        <span className="font-semibold text-slate-900">
                          {item.latencyMs.toFixed(2)} ms
                        </span>
                      </td>
                      <td className="py-2 px-2 hidden sm:table-cell">
                        <div className="flex justify-center">
                          <LatencySparkline metric={item} />
                        </div>
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-600 hidden lg:table-cell whitespace-nowrap">
                        ±{item.jitterMs.toFixed(2)} ms
                      </td>
                    </>
                  )}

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
    </section>
  );
}
