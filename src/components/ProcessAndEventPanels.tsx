import { useState } from 'react';
import type { ProcessInfo, TelemetryEvent } from '../core/types';

interface ProcessAndEventPanelsProps {
  processes: ProcessInfo[];
  events: TelemetryEvent[];
  tickMs: number;
}

function formatProcState(state: ProcessInfo['state']): { text: string; color: string } {
  switch (state) {
    case 'RUNNING':
      return { text: '● RUNNING', color: 'text-[#16A34A]' };
    case 'RESTARTING':
      return { text: '▲ RESTARTING', color: 'text-[#D97706]' };
    case 'HUNG':
      return { text: '▲ HUNG', color: 'text-[#D97706]' };
    case 'DEAD':
      return { text: '✖ DEAD', color: 'text-[#DC2626]' };
    case 'QUARANTINED':
      return { text: '✖ QUARANTINED', color: 'text-[#DC2626]' };
    case 'REFUSED':
      return { text: '✖ REFUSED', color: 'text-[#DC2626]' };
  }
}

export function ProcessAndEventPanels({ processes, events, tickMs }: ProcessAndEventPanelsProps) {
  const [sourceFilter, setSourceFilter] = useState<string>('all');

  const filteredEvents =
    sourceFilter === 'all' ? events : events.filter((e) => e.src === sourceFilter);

  const filterOptions: Array<{ id: string; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'safety', label: 'Safety' },
    { id: 'ham', label: 'HAM' },
    { id: 'ai', label: 'AI' },
    { id: 'ctl', label: 'Injector' },
    { id: 'plant', label: 'Plant' },
  ];

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
      {/* Process Supervision Table */}
      <section className="xl:col-span-6 bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="flex items-baseline justify-between gap-2 px-4 py-3 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">QNX Process Supervision</h2>
          <span className="text-xs text-slate-500">Isolated UIDs · Native HAM</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 pl-4 pr-2">Process</th>
                <th className="py-2.5 px-2 text-right">PID</th>
                <th className="py-2.5 px-2">Policy</th>
                <th className="py-2.5 px-2">State</th>
                <th className="py-2.5 px-2 text-right">HB Age</th>
                <th className="py-2.5 pl-2 pr-4 text-right">Restarts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {processes.map((proc) => {
                const st = formatProcState(proc.state);
                const hbAge = Math.max(0, tickMs - proc.lastHeartbeatMs);
                return (
                  <tr key={proc.name} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 pl-4 pr-2">
                      <div className="font-mono font-medium text-slate-900">{proc.name}</div>
                      <div className="text-[11px] text-slate-500">{proc.uid}</div>
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700">
                      {proc.pid}
                    </td>
                    <td className="py-2.5 px-2 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                      {proc.policy}
                    </td>
                    <td className={`py-2.5 px-2 font-mono font-medium whitespace-nowrap ${st.color}`}>
                      {st.text}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600">
                      {hbAge.toFixed(0)} ms
                    </td>
                    <td className="py-2.5 pl-2 pr-4 text-right font-mono tabular-nums text-slate-800">
                      {proc.restarts}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Shared Event Ring Log */}
      <section className="xl:col-span-6 bg-white border border-slate-200 rounded-lg flex flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Shared Event Ring Log</h2>
          <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-md" role="group" aria-label="Filter events by source">
            {filterOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSourceFilter(opt.id)}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  sourceFilter === opt.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="h-[268px] overflow-y-auto divide-y divide-slate-100 text-xs" data-testid="event-log">
          {filteredEvents.length === 0 ? (
            <div className="p-8 text-center text-slate-500">
              No events recorded for filter <span className="font-mono">{sourceFilter}</span>.
            </div>
          ) : (
            filteredEvents.slice(0, 60).map((ev) => {
              const sevColor =
                ev.severity === 'critical'
                  ? 'text-[#DC2626]'
                  : ev.severity === 'warn'
                    ? 'text-[#D97706]'
                    : ev.severity === 'ok'
                      ? 'text-[#16A34A]'
                      : 'text-slate-600';

              return (
                <div key={ev.seq} className="px-4 py-2 hover:bg-slate-50/80">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex items-center gap-2 font-mono">
                      <span className="tabular-nums text-slate-400">
                        {(ev.t_ms / 1000).toFixed(3)}s
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-700 font-medium">{ev.src}</span>
                      <span className="text-slate-300">·</span>
                      <span className={`font-semibold ${sevColor}`}>{ev.code}</span>
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-slate-400">
                      pid {ev.pid}
                    </span>
                  </div>
                  <p className="mt-0.5 text-slate-600 leading-relaxed">{ev.message}</p>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
