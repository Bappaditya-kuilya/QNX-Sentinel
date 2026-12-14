import { useState } from 'react';
import type { FaultType, SafetyState, ScenarioId } from '../core/types';
import { SCENARIO_CATALOG } from '../core/scenario';

interface FaultInjectorSidebarProps {
  scenario: ScenarioId;
  seed: number;
  safety: SafetyState;
  modelCorrupted: boolean;
  onSelectScenario: (id: ScenarioId) => void;
  onChangeSeed: (seed: number) => void;
  onInjectFault: (fault: FaultType) => void;
  onOperatorReset: () => void;
}

const FAULT_ACTIONS: Array<{
  id: FaultType;
  label: string;
  detail: string;
  priority: 'P0' | 'P1';
  tone: 'danger' | 'warn';
}> = [
  {
    id: 'kill-ai',
    label: 'Kill AI (SIGKILL)',
    detail: 'CONDDEATH → HAM restart, T0–T5',
    priority: 'P0',
    tone: 'danger',
  },
  {
    id: 'segv-ai',
    label: 'Segfault AI (SIGSEGV)',
    detail: 'CONDABNORMALDEATH + dumper core',
    priority: 'P0',
    tone: 'danger',
  },
  {
    id: 'hang-ai',
    label: 'Hang AI (Inference Stall)',
    detail: 'Stops progress heartbeat → HAM kill',
    priority: 'P0',
    tone: 'warn',
  },
  {
    id: 'crashloop-ai',
    label: 'Crash-Loop AI (3× Kills)',
    detail: 'Triggers QUARANTINED guard; rules-only',
    priority: 'P1',
    tone: 'danger',
  },
  {
    id: 'kill-safety',
    label: 'Kill Safety (Dead-Man)',
    detail: 'Plant self-safes 0%; boots into SAFE',
    priority: 'P1',
    tone: 'danger',
  },
  {
    id: 'corrupt-model',
    label: 'Corrupt model.bin',
    detail: 'CRC32 fail → AI refuses cleanly',
    priority: 'P1',
    tone: 'warn',
  },
  {
    id: 'hard-limit-spike',
    label: 'Hard-Limit Spike',
    detail: '3-frame breach → SAFE even w/o AI',
    priority: 'P0',
    tone: 'danger',
  },
];

export function FaultInjectorSidebar({
  scenario,
  seed,
  safety,
  modelCorrupted,
  onSelectScenario,
  onChangeSeed,
  onInjectFault,
  onOperatorReset,
}: FaultInjectorSidebarProps) {
  const [seedInput, setSeedInput] = useState(String(seed));
  const activeSpec = SCENARIO_CATALOG.find((s) => s.id === scenario) ?? SCENARIO_CATALOG[0];
  const needsReset = safety.mode === 'SAFE' || safety.aiHealth === 'QUARANTINED' || modelCorrupted;

  return (
    <aside className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col gap-5 h-fit">
      {/* Scenario & Deterministic Seed Control */}
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Scenario Feeder</h2>
          <span className="text-xs font-mono text-slate-400">100 Hz model</span>
        </div>

        <label className="block mt-3">
          <span className="block text-xs font-medium text-slate-600 mb-1.5">Active Scenario</span>
          <select
            value={scenario}
            onChange={(e) => onSelectScenario(e.target.value as ScenarioId)}
            className="w-full px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#2563EB]/30 focus:border-[#2563EB]"
          >
            {SCENARIO_CATALOG.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label} {item.unseen ? '(Unseen)' : ''}
              </option>
            ))}
          </select>
        </label>

        <p className="mt-2 text-xs text-slate-500 leading-relaxed">{activeSpec.description}</p>

        <form
          className="mt-3 flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = Number(seedInput);
            if (Number.isFinite(parsed) && parsed > 0) {
              onChangeSeed(Math.floor(parsed));
            }
          }}
        >
          <label className="flex-1">
            <span className="block text-xs font-medium text-slate-600 mb-1">Deterministic Seed</span>
            <input
              type="number"
              min={1}
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#2563EB]/30 focus:border-[#2563EB]"
            />
          </label>
          <button
            type="submit"
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Apply Seed
          </button>
        </form>
      </div>

      <hr className="border-slate-200" />

      {/* Fault Injection Panel */}
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Fault Injector</h2>
          <span className="text-xs font-mono text-slate-400">sentinelctl</span>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          Inject target faults to verify safety isolation and HAM automatic recovery.
        </p>

        <div className="mt-3 space-y-2">
          {FAULT_ACTIONS.map((action) => (
            <button
              key={action.id}
              type="button"
              onClick={() => onInjectFault(action.id)}
              className="w-full text-left px-3 py-2 rounded-md border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer group"
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-xs font-semibold ${
                    action.tone === 'danger'
                      ? 'text-slate-900 group-hover:text-[#DC2626]'
                      : 'text-slate-900 group-hover:text-[#D97706]'
                  }`}
                >
                  {action.label}
                </span>
                <span className="text-[11px] font-mono text-slate-400 shrink-0">
                  {action.priority}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">{action.detail}</div>
            </button>
          ))}
        </div>
      </div>

      <hr className="border-slate-200" />

      {/* Operator RESET (Monotonic Safety Rule FR-6) */}
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Operator Authority</h2>
          <span className="text-xs font-mono text-slate-400">FR-6</span>
        </div>
        <p className="mt-1 text-xs text-slate-500 leading-relaxed">
          AI is strictly advisory and monotonic. Latched <span className="font-mono text-slate-700">SAFE</span> can only be cleared by explicit operator reset once sensors return in-range.
        </p>
        <button
          type="button"
          onClick={onOperatorReset}
          className={`mt-3 w-full px-4 py-2.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
            needsReset
              ? 'bg-[#2563EB] text-white hover:bg-[#1D4ED8]'
              : 'bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200'
          }`}
        >
          Operator RESET
        </button>
        <div className="mt-2 text-[11px] font-mono text-slate-500 truncate" title={safety.lastReason}>
          Last transition: {safety.lastReason}
        </div>
      </div>
    </aside>
  );
}
