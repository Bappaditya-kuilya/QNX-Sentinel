import type { RecoveryTimestamps } from '../core/types';

interface RecoveryWaterfallProps {
  activeRecovery: RecoveryTimestamps | null;
  recoveries: RecoveryTimestamps[];
  selectedRecoveryId: string | null;
  onSelectRecovery: (id: string) => void;
}

export function RecoveryWaterfall({
  activeRecovery,
  recoveries,
  selectedRecoveryId,
  onSelectRecovery,
}: RecoveryWaterfallProps) {
  const allList: RecoveryTimestamps[] = [];
  if (activeRecovery && !recoveries.some((r) => r.id === activeRecovery.id)) {
    allList.push(activeRecovery);
  }
  allList.push(...recoveries);

  const selected =
    allList.find((r) => r.id === selectedRecoveryId) ?? allList[0] ?? null;

  if (!selected) {
    return (
      <section className="bg-white border border-slate-200 rounded-lg p-4">
        <div className="flex items-baseline justify-between gap-2 pb-3 border-b border-slate-100">
          <h2 className="text-sm font-semibold text-slate-900">
            Recovery Waterfall (T0 – T5 Decomposition)
          </h2>
          <span className="text-xs text-slate-400">CLOCK_MONOTONIC</span>
        </div>
        <div className="py-10 text-center">
          <p className="text-sm text-slate-600 font-medium">No fault recovery captured yet</p>
          <p className="text-xs text-slate-500 mt-1">
            Trigger <span className="font-mono text-slate-700">Kill AI (SIGKILL)</span>,{' '}
            <span className="font-mono text-slate-700">Segfault AI</span>, or{' '}
            <span className="font-mono text-slate-700">Hang AI</span> in the Fault Injector to measure T0–T5 deltas.
          </p>
        </div>
      </section>
    );
  }

  const t0 = selected.t0_inject_ms;
  const stages = [
    {
      code: 'T1 − T0',
      label: 'HAM Detection (sentinel-mark)',
      start: 0,
      end: selected.t1_detect_ms !== null ? selected.t1_detect_ms - t0 : null,
      color: '#D97706',
    },
    {
      code: 'T2 − T0',
      label: 'Process Restart (main() entered)',
      start: selected.t1_detect_ms !== null ? selected.t1_detect_ms - t0 : 0,
      end: selected.t2_main_ms !== null ? selected.t2_main_ms - t0 : null,
      color: '#0891B2',
    },
    {
      code: 'T3 − T0',
      label: 'Model CRC Verified & Re-attached',
      start: selected.t2_main_ms !== null ? selected.t2_main_ms - t0 : 0,
      end: selected.t3_ready_ms !== null ? selected.t3_ready_ms - t0 : null,
      color: '#4F46E5',
    },
    {
      code: 'T4 − T0',
      label: 'Service Restored (1st valid advisory)',
      start: selected.t3_ready_ms !== null ? selected.t3_ready_ms - t0 : 0,
      end: selected.t4_restored_ms !== null ? selected.t4_restored_ms - t0 : null,
      color: '#2563EB',
    },
    {
      code: 'T5 − T0',
      label: 'Full Health OK (n_ok consecutive)',
      start: selected.t4_restored_ms !== null ? selected.t4_restored_ms - t0 : 0,
      end: selected.t5_full_ok_ms !== null ? selected.t5_full_ok_ms - t0 : null,
      color: '#16A34A',
    },
  ];

  const maxMs = Math.max(
    100,
    ...stages.map((s) => (s.end !== null ? s.end : 0)),
  );

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-4" data-testid="recovery-waterfall">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Recovery Waterfall (T0 – T5 Decomposition)
          </h2>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-medium text-slate-700">{selected.label}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              PID {selected.oldPid} → {selected.newPid ?? 'pending'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-[#16A34A]">
              {selected.safetyDeadlineMisses} safety misses
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              observer delta ~{selected.observerEffectMs.toFixed(1)} ms
            </span>
          </div>
        </div>

        {allList.length > 1 && (
          <label className="flex items-center gap-2 text-xs text-slate-500">
            <span>Run</span>
            <select
              value={selected.id}
              onChange={(e) => onSelectRecovery(e.target.value)}
              className="px-2 py-1 text-xs font-mono bg-white border border-slate-200 rounded text-slate-700"
            >
              {allList.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id}: {r.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="mt-3 space-y-2.5">
        {stages.map((st) => {
          const leftPct = st.end !== null ? Math.min(100, (st.start / maxMs) * 100) : 0;
          const widthPct =
            st.end !== null ? Math.max(1.5, ((st.end - st.start) / maxMs) * 100) : 0;

          return (
            <div key={st.code} className="grid grid-cols-12 items-center gap-3 text-xs">
              <div className="col-span-5 sm:col-span-4 flex items-baseline justify-between gap-2">
                <span className="font-mono font-semibold text-slate-800 whitespace-nowrap">
                  {st.code}
                </span>
                <span className="text-slate-500 truncate hidden sm:inline">{st.label}</span>
              </div>

              <div className="col-span-5 sm:col-span-6 h-5 bg-slate-100 rounded-sm relative overflow-hidden">
                {st.end !== null ? (
                  <div
                    className="h-full rounded-sm transition-transform duration-150"
                    style={{
                      marginLeft: `${leftPct}%`,
                      width: `${Math.min(100 - leftPct, widthPct)}%`,
                      backgroundColor: st.color,
                    }}
                  />
                ) : (
                  <div className="h-full flex items-center px-2 text-[11px] font-mono text-slate-400">
                    waiting…
                  </div>
                )}
              </div>

              <div className="col-span-2 text-right font-mono tabular-nums font-medium text-slate-800 whitespace-nowrap">
                {st.end !== null ? `${st.end.toFixed(1)} ms` : '—'}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
