import { useEffect, useRef, useState } from 'react';
import type { FaultType, ScenarioId } from './core/types';
import { SentinelSimulationEngine, type SentinelSnapshot } from './core/engine';
import { serializeEventsJsonl } from './core/stats';
import {
  detectAudioAlertTrigger,
  playAlertChime,
  unlockAudioContext,
  type AlertMonitorSnapshot,
} from './core/audioAlert';
import { StatusStrip } from './components/StatusStrip';
import { FaultInjectorSidebar } from './components/FaultInjectorSidebar';
import { AnomalyScoreChart } from './components/AnomalyScoreChart';
import { SensorTracesPanel } from './components/SensorTracesPanel';
import { HardwareTelemetryWidget } from './components/HardwareTelemetryWidget';
import { NetworkTelemetryWidget } from './components/NetworkTelemetryWidget';
import { RecoveryWaterfall } from './components/RecoveryWaterfall';
import { ProcessAndEventPanels } from './components/ProcessAndEventPanels';
import { EvaluationWorkbench } from './components/EvaluationWorkbench';
import { ArchitectureView } from './components/ArchitectureView';
import { ReplayView } from './components/ReplayView';

type ActiveTab = 'console' | 'evaluation' | 'architecture' | 'replay';

const NAV_ITEMS: Array<{ id: ActiveTab; label: string }> = [
  { id: 'console', label: 'Live Console' },
  { id: 'evaluation', label: 'Evaluation' },
  { id: 'architecture', label: 'Architecture' },
  { id: 'replay', label: 'Replay' },
];

export default function App() {
  const engineRef = useRef<SentinelSimulationEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new SentinelSimulationEngine(20261214);
  }

  const [activeTab, setActiveTab] = useState<ActiveTab>('console');
  const [isPaused, setIsPaused] = useState(false);
  const [audioAlertsEnabled, setAudioAlertsEnabled] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('qnx-sentinel-audio-alert') === 'true';
    } catch {
      return false;
    }
  });
  const [selectedRecoveryId, setSelectedRecoveryId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<SentinelSnapshot>(() => engineRef.current!.getSnapshot());

  const prevAlertStateRef = useRef<AlertMonitorSnapshot>({
    mode: snapshot.safety.mode,
    aiHealth: snapshot.safety.aiHealth,
    latestFaultSeq: snapshot.events.find((e) => e.type === 'fault')?.seq ?? 0,
  });

  // Trigger audio alert chime whenever safety state drops below Nominal or a new fault is logged
  useEffect(() => {
    const latestFaultSeq = snapshot.events.find((e) => e.type === 'fault')?.seq ?? 0;
    const current: AlertMonitorSnapshot = {
      mode: snapshot.safety.mode,
      aiHealth: snapshot.safety.aiHealth,
      latestFaultSeq,
    };
    const trigger = detectAudioAlertTrigger(prevAlertStateRef.current, current);
    prevAlertStateRef.current = current;

    if (audioAlertsEnabled && trigger) {
      playAlertChime(trigger);
    }
  }, [snapshot, audioAlertsEnabled]);

  const handleToggleAudioAlerts = () => {
    setAudioAlertsEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('qnx-sentinel-audio-alert', String(next));
      } catch {
        // ignore storage errors in restricted environments
      }
      if (next) {
        unlockAudioContext();
        playAlertChime('confirm');
      }
      return next;
    });
  };

  // 100ms UI tick drives the simulation cleanly without 60Hz React churn
  useEffect(() => {
    if (isPaused) return;
    const timer = window.setInterval(() => {
      const eng = engineRef.current;
      if (!eng) return;
      // Advance 2 ticks (80ms simulated monotonic time) per 100ms real interval for responsive pacing
      eng.step();
      setSnapshot(eng.step());
    }, 100);
    return () => window.clearInterval(timer);
  }, [isPaused]);

  const handleSelectScenario = (id: ScenarioId) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.setScenario(id);
    setSnapshot(eng.getSnapshot());
  };

  const handleChangeSeed = (newSeed: number) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.resetSimulation(newSeed);
    setSelectedRecoveryId(null);
    setSnapshot(eng.getSnapshot());
  };

  const handleResetSim = () => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.resetSimulation();
    setSelectedRecoveryId(null);
    setSnapshot(eng.getSnapshot());
  };

  const handleInjectFault = (fault: FaultType) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.injectFault(fault);
    setSelectedRecoveryId(null);
    setSnapshot(eng.getSnapshot());
  };

  const handleOperatorReset = () => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.operatorReset();
    setSnapshot(eng.getSnapshot());
  };

  const handleToggleThermalStress = () => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.toggleThermalStress();
    setSnapshot(eng.getSnapshot());
  };

  const handleInjectEccCorrection = (bankIndex?: number) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.injectEccCorrection(bankIndex);
    setSnapshot(eng.getSnapshot());
  };

  const handleResetHardwareCounters = () => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.resetHardwareCounters();
    setSnapshot(eng.getSnapshot());
  };

  const handleToggleNetworkFlood = () => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.toggleNetworkFlood();
    setSnapshot(eng.getSnapshot());
  };

  const handleInjectNetworkDrop = (ifaceIndex?: number) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.injectNetworkDrop(ifaceIndex);
    setSnapshot(eng.getSnapshot());
  };

  const handleResetNetworkCounters = () => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.resetNetworkCounters();
    setSnapshot(eng.getSnapshot());
  };

  const handleExportJsonl = () => {
    const ordered = [...snapshot.events].reverse();
    const content = serializeEventsJsonl(ordered);
    const blob = new Blob([content], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qnx-sentinel-events-seed-${snapshot.seed}.jsonl`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleTabChange = (tab: ActiveTab) => {
    setActiveTab(tab);
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-20 bg-white border-b border-slate-200">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-3 sm:gap-8">
          {/* Zone 1: Single wordmark */}
          <a
            href="#console"
            onClick={(e) => {
              e.preventDefault();
              handleTabChange('console');
            }}
            className="text-sm sm:text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            QNX Sentinel
          </a>

          {/* Zone 2: 4 clean single-line text nav links */}
          <nav aria-label="Primary navigation" className="flex items-center gap-3 sm:gap-7">
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleTabChange(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`py-4 text-xs sm:text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'border-[#2563EB] text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {item.id === 'console' ? (
                    <>
                      <span className="sm:hidden">Console</span>
                      <span className="hidden sm:inline">Live Console</span>
                    </>
                  ) : item.id === 'architecture' ? (
                    <>
                      <span className="sm:hidden">Arch</span>
                      <span className="hidden sm:inline">Architecture</span>
                    </>
                  ) : item.id === 'evaluation' ? (
                    <>
                      <span className="sm:hidden">Eval</span>
                      <span className="hidden sm:inline">Evaluation</span>
                    </>
                  ) : (
                    item.label
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="shrink-0 hidden sm:block">
            <button
              type="button"
              onClick={handleExportJsonl}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] rounded-md hover:bg-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Export JSONL
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5">
        {activeTab === 'console' && (
          <div className="space-y-4">
            <StatusStrip
              safety={snapshot.safety}
              tickMs={snapshot.tickMs}
              totalRestarts={snapshot.totalRestarts}
              latestInferUs={snapshot.latestInferUs}
              seed={snapshot.seed}
              isPaused={isPaused}
              audioAlertsEnabled={audioAlertsEnabled}
              onToggleAudioAlerts={handleToggleAudioAlerts}
              onTogglePause={() => setIsPaused((p) => !p)}
              onResetSim={handleResetSim}
            />

            {/* Asymmetric Split Console: 320px Control Column + Flex Main Telemetry Stage */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <div className="lg:col-span-3">
                <FaultInjectorSidebar
                  scenario={snapshot.scenario}
                  seed={snapshot.seed}
                  safety={snapshot.safety}
                  modelCorrupted={snapshot.modelCorrupted}
                  onSelectScenario={handleSelectScenario}
                  onChangeSeed={handleChangeSeed}
                  onInjectFault={handleInjectFault}
                  onOperatorReset={handleOperatorReset}
                />
              </div>

              <div className="lg:col-span-9 space-y-4">
                <AnomalyScoreChart scores={snapshot.scores} leadTime={snapshot.leadTime} />
                <SensorTracesPanel frames={snapshot.frames} />
                <HardwareTelemetryWidget
                  hardware={snapshot.hardware}
                  tickMs={snapshot.tickMs}
                  onToggleThermalStress={handleToggleThermalStress}
                  onInjectEccCorrection={handleInjectEccCorrection}
                  onResetCounters={handleResetHardwareCounters}
                />
                <NetworkTelemetryWidget
                  network={snapshot.network}
                  onToggleFlood={handleToggleNetworkFlood}
                  onInjectDrop={handleInjectNetworkDrop}
                  onResetCounters={handleResetNetworkCounters}
                />
                <RecoveryWaterfall
                  activeRecovery={snapshot.activeRecovery}
                  recoveries={snapshot.recoveries}
                  selectedRecoveryId={selectedRecoveryId}
                  onSelectRecovery={setSelectedRecoveryId}
                />
                <ProcessAndEventPanels
                  processes={snapshot.processes}
                  events={snapshot.events}
                  tickMs={snapshot.tickMs}
                />
              </div>
            </div>
          </div>
        )}

        {activeTab === 'evaluation' && <EvaluationWorkbench />}
        {activeTab === 'architecture' && <ArchitectureView />}
        {activeTab === 'replay' && <ReplayView liveEvents={snapshot.events} />}
      </main>

      <footer className="border-t border-slate-200 bg-white mt-8">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>QNX Sentinel Reference Pattern · Not safety-certified (IEC 61508 / ISO 26262)</span>
          <span>Offline-ready prototype · Real QNX timings must be captured on SDP 8.0 target</span>
        </div>
      </footer>
    </div>
  );
}
