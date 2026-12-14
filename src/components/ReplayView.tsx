import { useMemo, useState } from 'react';
import type { TelemetryEvent } from '../core/types';
import { generateSampleQnxJsonl, parseEventsJsonl } from '../core/stats';

interface ReplayViewProps {
  liveEvents: TelemetryEvent[];
}

export function ReplayView({ liveEvents }: ReplayViewProps) {
  const [rawJsonl, setRawJsonl] = useState<string>(() => generateSampleQnxJsonl());
  const [sourceLabel, setSourceLabel] = useState('Sample S1 QNX Capture (built-in offline trace)');

  const parsed = useMemo(() => parseEventsJsonl(rawJsonl), [rawJsonl]);

  // Extract T0..T5 recovery deltas from parsed JSONL events if present
  const waterfallSummary = useMemo(() => {
    const findStage = (stage: string) =>
      parsed.events.find(
        (e) =>
          (e.arg && String(e.arg.stage) === stage) ||
          e.code.startsWith(`${stage}_`),
      );
    const t0 = findStage('T0');
    const t1 = findStage('T1');
    const t2 = findStage('T2');
    const t3 = findStage('T3');
    const t4 = findStage('T4');
    const t5 = findStage('T5');
    if (!t0) return null;
    const delta = (ev?: TelemetryEvent) =>
      ev ? Number(((ev.t_ns - t0.t_ns) / 1_000_000).toFixed(2)) : null;

    return {
      t0Ns: t0.t_ns,
      t1Delta: delta(t1),
      t2Delta: delta(t2),
      t3Delta: delta(t3),
      t4Delta: delta(t4),
      t5Delta: delta(t5),
    };
  }, [parsed.events]);

  const handleFileUpload = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setRawJsonl(reader.result);
        setSourceLabel(`Uploaded file: ${file.name}`);
      }
    };
    reader.readAsText(file);
  };

  const handleLoadLive = () => {
    const reversedChrono = [...liveEvents].reverse();
    const lines = reversedChrono.map((e) => JSON.stringify(e)).join('\n');
    setRawJsonl(lines);
    setSourceLabel(`Imported from current Live Console session (${reversedChrono.length} events)`);
  };

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-slate-100">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              Offline JSONL Telemetry Replay & Inspector
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Drop in real <span className="font-mono text-slate-700">events.jsonl</span> captured from your QNX QEMU target (<span className="font-mono">demo.sh --replay</span> fallback per PRD §10.5 & §17.1).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="px-3.5 py-2 text-xs font-semibold text-white bg-[#2563EB] rounded-md hover:bg-[#1D4ED8] transition-colors cursor-pointer whitespace-nowrap">
              Upload .jsonl File
              <input
                type="file"
                accept=".jsonl,.json,.log,.txt"
                className="sr-only"
                onChange={(e) => handleFileUpload(e.target.files?.[0])}
              />
            </label>
            <button
              type="button"
              onClick={handleLoadLive}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              Load Current Session
            </button>
            <button
              type="button"
              onClick={() => {
                setRawJsonl(generateSampleQnxJsonl());
                setSourceLabel('Sample S1 QNX Capture (built-in offline trace)');
              }}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              Load Sample S1 Trace
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Raw JSONL Editor */}
          <div className="lg:col-span-5">
            <div className="flex items-baseline justify-between mb-1.5">
              <label htmlFor="jsonl-input" className="text-xs font-medium text-slate-700">
                Raw JSONL Input
              </label>
              <span className="text-[11px] font-mono text-slate-500">
                {parsed.events.length} valid · {parsed.skippedLines} skipped
              </span>
            </div>
            <textarea
              id="jsonl-input"
              value={rawJsonl}
              onChange={(e) => {
                setRawJsonl(e.target.value);
                setSourceLabel('Manual JSONL input');
              }}
              rows={14}
              spellCheck={false}
              className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#2563EB]/30 focus:border-[#2563EB]"
            />
          </div>

          {/* Parsed Timeline & T0..T5 Extraction */}
          <div className="lg:col-span-7 space-y-4">
            <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/50">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-xs font-semibold text-slate-900">
                  Extracted T0 – T5 Recovery Deltas
                </h2>
                <span className="text-[11px] text-slate-500 truncate">{sourceLabel}</span>
              </div>

              {waterfallSummary ? (
                <div className="mt-3 grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                  {[
                    { label: 'T1 − T0 Detect', val: waterfallSummary.t1Delta },
                    { label: 'T2 − T0 Main', val: waterfallSummary.t2Delta },
                    { label: 'T3 − T0 Ready', val: waterfallSummary.t3Delta },
                    { label: 'T4 − T0 Restored', val: waterfallSummary.t4Delta },
                    { label: 'T5 − T0 Full OK', val: waterfallSummary.t5Delta },
                  ].map((item) => (
                    <div key={item.label} className="bg-white border border-slate-200 rounded px-2.5 py-2">
                      <div className="text-[11px] text-slate-500">{item.label}</div>
                      <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-slate-900">
                        {item.val !== null ? `${item.val.toFixed(1)} ms` : '—'}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-xs text-slate-500">
                  No T0–T5 recovery markers detected in the loaded JSONL stream.
                </p>
              )}
            </div>

            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="px-3.5 py-2.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800">Chronological Event Timeline</span>
                <span className="font-mono text-slate-500">Sorted by CLOCK_MONOTONIC (t_ns)</span>
              </div>
              <div className="max-h-[260px] overflow-y-auto divide-y divide-slate-100 text-xs">
                {parsed.events.length === 0 ? (
                  <div className="p-6 text-center text-slate-500">
                    Paste valid JSONL lines containing <span className="font-mono">t_ns</span> timestamps to inspect.
                  </div>
                ) : (
                  parsed.events.map((ev, idx) => (
                    <div key={`${ev.seq}-${idx}`} className="px-3.5 py-2 hover:bg-slate-50">
                      <div className="flex items-baseline justify-between gap-2 font-mono">
                        <span>
                          <span className="text-slate-400 tabular-nums mr-2">
                            {(ev.t_ns / 1_000_000_000).toFixed(4)}s
                          </span>
                          <span className="text-slate-700 font-medium mr-2">{ev.src}</span>
                          <span className="font-semibold text-[#2563EB]">{ev.code}</span>
                        </span>
                        <span className="text-[11px] text-slate-400 tabular-nums">pid {ev.pid}</span>
                      </div>
                      <p className="mt-0.5 text-slate-600">{ev.message}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
