import type {
  Advisory,
  FaultType,
  HardwareTelemetryState,
  LeadTimeTracker,
  NetworkTelemetryState,
  ProcessInfo,
  RecoveryTimestamps,
  SafetyState,
  ScenarioId,
  ScorePoint,
  SensorFrame,
  TelemetryEvent,
} from './types';
import {
  createInitialHardwareTelemetry,
  injectEccCorrectionEvent,
  resetHardwareTelemetryCounters,
  stepHardwareTelemetry,
} from './hardwareTelemetry';
import {
  createInitialNetworkTelemetry,
  injectPartitionDropBurst,
  resetNetworkTelemetryCounters,
  stepNetworkTelemetry,
} from './networkTelemetry';
import {
  checkHardLimitBreach,
  createInitialPlantState,
  createRng,
  stepScenarioFrame,
  type PlantSimState,
} from './scenario';
import {
  EwmaBaselineDetector,
  extractWindowFeatures,
  getTrainedIsolationForest,
  type FlatIsolationForest,
} from './detector';
import {
  DEFAULT_SAFETY_CONFIG,
  applyOperatorReset,
  checkSafetyTimeouts,
  createInitialSafetyState,
  processSafetyAdvisory,
  processSafetyFrame,
} from './safetyFsm';

export interface SentinelSnapshot {
  tickMs: number;
  seed: number;
  scenario: ScenarioId;
  safety: SafetyState;
  processes: ProcessInfo[];
  frames: SensorFrame[];
  scores: ScorePoint[];
  events: TelemetryEvent[];
  recoveries: RecoveryTimestamps[];
  activeRecovery: RecoveryTimestamps | null;
  leadTime: LeadTimeTracker;
  latestInferUs: number;
  modelCorrupted: boolean;
  totalRestarts: number;
  hardware: HardwareTelemetryState;
  network: NetworkTelemetryState;
}

interface PendingHamAction {
  target: 'sentinel-ai' | 'sentinel-safety';
  fault: FaultType;
  triggerDetectAtMs: number;
  spawnMainAtMs: number;
  modelReadyAtMs: number;
  recoveryId: string;
  markedT1: boolean;
  markedT2: boolean;
  markedT3: boolean;
}

export class SentinelSimulationEngine {
  private readonly dtMs = 40; // 25 Hz visual digital-twin tick (smooth 60fps UI, 1s window = 25 samples)
  private readonly windowSize = 25;
  private readonly maxHistory = 160;
  private readonly maxEvents = 180;

  private seed: number;
  private rng: () => number;
  private plant: PlantSimState;
  private model: FlatIsolationForest;
  private ewma: EwmaBaselineDetector;

  private tickCount = 0;
  private tickMs = 0;
  private scenario: ScenarioId = 'normal';
  private scenarioStartedAtMs = 0;
  private manualHardSpikeRemainingMs = 0;
  private advisorySeq = 0;
  private eventSeq = 0;
  private nextPid = 1120;
  private latestInferUs = 284;
  private modelCorrupted = false;
  private crashLoopRemaining = 0;
  private crashLoopNextKillMs: number | null = null;
  private aiRestartTimestampsMs: number[] = [];

  private safety: SafetyState;
  private processes: ProcessInfo[];
  private frames: SensorFrame[] = [];
  private scores: ScorePoint[] = [];
  private events: TelemetryEvent[] = [];
  private recoveries: RecoveryTimestamps[] = [];
  private activeRecovery: RecoveryTimestamps | null = null;
  private pendingHam: PendingHamAction | null = null;
  private leadTime: LeadTimeTracker;
  private hardware: HardwareTelemetryState;
  private network: NetworkTelemetryState;

  constructor(seed = 20261214) {
    this.seed = seed;
    this.rng = createRng(seed);
    this.plant = createInitialPlantState();
    this.model = getTrainedIsolationForest();
    this.ewma = new EwmaBaselineDetector();
    this.safety = createInitialSafetyState(0, false);
    this.safety.lastAdvisoryAtMs = 1000; // Allow initial 1s sliding window to fill before advisory watchdog arms
    this.processes = this.createInitialProcesses();
    this.hardware = createInitialHardwareTelemetry();
    this.network = createInitialNetworkTelemetry();
    this.leadTime = {
      scenario: 'normal',
      onsetMs: null,
      iforestAlertMs: null,
      ewmaAlertMs: null,
      hardLimitMs: null,
    };

    this.pushEvent('ham', 'system', 'HAM_ATTACH_OK', 'HAM initialized; entities ai-worker, safety, bridge attached with HCONDNOWAIT.', 'info');
    // Warm up 45 ticks (~1.8s) so first paint shows populated traces and clean NORMAL + OK state immediately
    for (let i = 0; i < 45; i++) {
      this.step();
    }
  }

  private createInitialProcesses(): ProcessInfo[] {
    return [
      {
        name: 'ham',
        role: 'High Availability Manager (+ Guardian)',
        uid: 'root',
        policy: 'QNX Default',
        pid: 1001,
        state: 'RUNNING',
        monitoredByHam: true,
        lastHeartbeatMs: 0,
        restarts: 0,
      },
      {
        name: 'sentinel-safety',
        role: 'Hard limits, state machine, actuator control',
        uid: 'snt_safety',
        policy: 'FIFO 50 / 30',
        pid: 1042,
        state: 'RUNNING',
        monitoredByHam: true,
        lastHeartbeatMs: 0,
        restarts: 0,
      },
      {
        name: 'sentinel-feeder',
        role: 'Deterministic scenario replay + shm ring',
        uid: 'snt_feed',
        policy: 'FIFO 40',
        pid: 1051,
        state: 'RUNNING',
        monitoredByHam: false,
        lastHeartbeatMs: 0,
        restarts: 0,
      },
      {
        name: 'sentinel-plant',
        role: 'Coupled pump-motor + dead-man timer',
        uid: 'snt_plant',
        policy: 'FIFO 45',
        pid: 1058,
        state: 'RUNNING',
        monitoredByHam: false,
        lastHeartbeatMs: 0,
        restarts: 0,
      },
      {
        name: 'sentinel-ai',
        role: 'Window features + Isolation Forest advisory',
        uid: 'snt_ai',
        policy: 'RR 10',
        pid: 1064,
        state: 'RUNNING',
        monitoredByHam: true,
        lastHeartbeatMs: 0,
        restarts: 0,
      },
      {
        name: 'sentinel-bridge',
        role: 'One-way JSONL telemetry exporter',
        uid: 'snt_bridge',
        policy: 'RR 8',
        pid: 1072,
        state: 'RUNNING',
        monitoredByHam: true,
        lastHeartbeatMs: 0,
        restarts: 0,
      },
    ];
  }

  private getProc(name: ProcessInfo['name']): ProcessInfo {
    return this.processes.find((p) => p.name === name)!;
  }

  private pushEvent(
    src: TelemetryEvent['src'],
    type: TelemetryEvent['type'],
    code: string,
    message: string,
    severity: TelemetryEvent['severity'],
    arg?: TelemetryEvent['arg'],
  ): void {
    const procMap: Record<TelemetryEvent['src'], number> = {
      ham: this.getProc('ham').pid,
      safety: this.getProc('sentinel-safety').pid,
      ai: this.getProc('sentinel-ai').pid,
      feeder: this.getProc('sentinel-feeder').pid,
      plant: this.getProc('sentinel-plant').pid,
      bridge: this.getProc('sentinel-bridge').pid,
      ctl: 1099,
    };
    this.eventSeq += 1;
    this.events.unshift({
      v: 1,
      seq: this.eventSeq,
      t_ns: Math.round(this.tickMs * 1_000_000),
      t_ms: Number(this.tickMs.toFixed(1)),
      pid: procMap[src],
      src,
      type,
      code,
      message,
      severity,
      arg,
    });
    if (this.events.length > this.maxEvents) {
      this.events.length = this.maxEvents;
    }
  }

  setScenario(nextScenario: ScenarioId): void {
    if (this.scenario === nextScenario) return;
    this.scenario = nextScenario;
    this.scenarioStartedAtMs = this.tickMs;
    this.leadTime = {
      scenario: nextScenario,
      onsetMs: nextScenario === 'normal' ? null : this.tickMs,
      iforestAlertMs: null,
      ewmaAlertMs: null,
      hardLimitMs: null,
    };
    this.pushEvent(
      'feeder',
      'system',
      'SCENARIO_SWITCH',
      `Scenario switched to ${nextScenario} (seed=${this.seed}).`,
      nextScenario === 'normal' ? 'info' : 'warn',
      { scenario: nextScenario },
    );
  }

  resetSimulation(newSeed?: number): void {
    if (typeof newSeed === 'number' && Number.isFinite(newSeed)) {
      this.seed = Math.max(1, Math.floor(newSeed));
    }
    this.rng = createRng(this.seed);
    this.plant = createInitialPlantState();
    this.ewma.reset();
    this.tickCount = 0;
    this.tickMs = 0;
    this.scenario = 'normal';
    this.scenarioStartedAtMs = 0;
    this.manualHardSpikeRemainingMs = 0;
    this.advisorySeq = 0;
    this.eventSeq = 0;
    this.nextPid = 1120;
    this.modelCorrupted = false;
    this.crashLoopRemaining = 0;
    this.crashLoopNextKillMs = null;
    this.aiRestartTimestampsMs = [];
    this.safety = createInitialSafetyState(0, false);
    this.safety.lastAdvisoryAtMs = 1000;
    this.processes = this.createInitialProcesses();
    this.frames = [];
    this.scores = [];
    this.events = [];
    this.recoveries = [];
    this.activeRecovery = null;
    this.pendingHam = null;
    this.hardware = createInitialHardwareTelemetry();
    this.network = createInitialNetworkTelemetry();
    this.leadTime = {
      scenario: 'normal',
      onsetMs: null,
      iforestAlertMs: null,
      ewmaAlertMs: null,
      hardLimitMs: null,
    };

    this.pushEvent('ham', 'system', 'SIM_RESET', `Simulation reset with seed=${this.seed}.`, 'info');
    for (let i = 0; i < 45; i++) {
      this.step();
    }
  }

  toggleNetworkFlood(): void {
    const nextActive = !this.network.floodStressActive;
    this.network = {
      ...this.network,
      floodStressActive: nextActive,
    };
    this.pushEvent(
      'bridge',
      'system',
      nextActive ? 'NW_APS_FLOOD_ON' : 'NW_APS_FLOOD_OFF',
      nextActive
        ? 'S8 APS network flood enabled on vtnet0/vlan20; aps_safety partition budget isolated.'
        : 'S8 APS network flood stopped; interface queues draining back to nominal latency.',
      nextActive ? 'warn' : 'info',
    );
  }

  injectNetworkDrop(ifaceIndex = 2): void {
    const idx = Math.max(0, Math.min(this.network.interfaces.length - 1, ifaceIndex));
    const target = this.network.interfaces[idx];
    this.network = injectPartitionDropBurst(this.network, idx, 6, 1);
    this.pushEvent(
      'bridge',
      'system',
      'NW_APS_DROP_INJECT',
      `Adaptive partition drop burst (+6 drops, +1 RX err) on ${target.iface} (${target.partition}).`,
      'warn',
      { iface: target.iface, partition: target.partition, total_drops: this.network.totalPartitionDrops },
    );
  }

  resetNetworkCounters(): void {
    this.network = resetNetworkTelemetryCounters(this.network);
    this.pushEvent(
      'ctl',
      'system',
      'NW_COUNTERS_CLEARED',
      'Network interface error and adaptive partition drop counters reset.',
      'info',
    );
  }

  toggleThermalStress(): void {
    const nextActive = !this.hardware.thermalStressActive;
    this.hardware = {
      ...this.hardware,
      thermalStressActive: nextActive,
    };
    this.pushEvent(
      'bridge',
      'system',
      nextActive ? 'HW_THERMAL_STRESS_ON' : 'HW_THERMAL_STRESS_OFF',
      nextActive
        ? 'CPU thermal stress profile enabled; monitoring core frequency throttling.'
        : 'CPU thermal stress profile disabled; cores returning to nominal thermal envelope.',
      nextActive ? 'warn' : 'info',
    );
  }

  injectEccCorrection(bankIndex = 2): void {
    const idx = Math.max(0, Math.min(this.hardware.eccBanks.length - 1, bankIndex));
    const bank = this.hardware.eccBanks[idx];
    this.hardware = injectEccCorrectionEvent(this.hardware, idx, this.tickMs, 1, false);
    this.pushEvent(
      'bridge',
      'system',
      'HW_ECC_CE_CORRECTED',
      `Single-bit ECC error corrected on ${bank.bankId} (${bank.region}); total CE=${this.hardware.totalCe}.`,
      'warn',
      { bank: bank.bankId, total_ce: this.hardware.totalCe },
    );
  }

  resetHardwareCounters(): void {
    this.hardware = resetHardwareTelemetryCounters(this.hardware);
    this.pushEvent(
      'ctl',
      'system',
      'HW_COUNTERS_CLEARED',
      'Hardware ECC correction and thermal throttle counters reset.',
      'info',
    );
  }

  operatorReset(): boolean {
    const latestFrame = this.frames[this.frames.length - 1] ?? null;
    const { next, accepted, event } = applyOperatorReset(this.safety, latestFrame);
    this.safety = next;

    // Also allow clearing corrupt model or quarantined AI on explicit operator intervention
    if (this.modelCorrupted || this.safety.aiHealth === 'QUARANTINED') {
      const ai = this.getProc('sentinel-ai');
      this.modelCorrupted = false;
      this.crashLoopRemaining = 0;
      this.crashLoopNextKillMs = null;
      this.aiRestartTimestampsMs = [];
      ai.pid = this.nextPid++;
      ai.state = 'RUNNING';
      ai.lastHeartbeatMs = this.tickMs;
      this.safety.aiHealth = 'LOST';
      this.safety.consecutiveValidAfterLost = 0;
      this.pushEvent(
        'ctl',
        'system',
        'AI_MODEL_RESTORED',
        `Operator restored valid model.bin & cleared quarantine. sentinel-ai launched (pid ${ai.pid}).`,
        'ok',
      );
    }

    this.pushEvent('ctl', 'state', event.code, event.message, event.severity);
    return accepted;
  }

  injectFault(fault: FaultType): void {
    const ai = this.getProc('sentinel-ai');
    const safetyProc = this.getProc('sentinel-safety');

    if (fault === 'hard-limit-spike') {
      this.manualHardSpikeRemainingMs = 280;
      this.pushEvent(
        'ctl',
        'fault',
        'INJECT_HARD_SPIKE',
        'sentinelctl inject hard-limit-spike: forcing 3+ frames above bearing_temp & current hard limits.',
        'critical',
      );
      return;
    }

    if (fault === 'corrupt-model') {
      this.modelCorrupted = true;
      this.pendingHam = null;
      ai.state = 'REFUSED';
      this.safety = {
        ...this.safety,
        aiHealth: 'LOST',
        consecutiveValidAfterLost: 0,
      };
      this.pushEvent(
        'ctl',
        'fault',
        'INJECT_CORRUPT_MODEL',
        'sentinelctl inject corrupt-model: CRC32 tampered in model.bin.',
        'critical',
      );
      this.pushEvent(
        'ai',
        'fault',
        'MODEL_CRC_MISMATCH',
        'sentinel-ai refused startup (CRC32 mismatch). Exiting cleanly without crash-loop; safety unaffected.',
        'warn',
      );
      return;
    }

    if (fault === 'kill-safety') {
      const oldPid = safetyProc.pid;
      const recId = `rec-${this.recoveries.length + 1}`;
      const t0 = this.tickMs;
      const t1Offset = 11.2 + this.rng() * 5.0;
      const t2Offset = t1Offset + 32.0 + this.rng() * 14.0;
      const t3Offset = t2Offset + 45.0 + this.rng() * 15.0;

      safetyProc.state = 'DEAD';
      this.activeRecovery = {
        id: recId,
        fault,
        label: 'Kill Safety (P1 Dead-Man)',
        t0_inject_ms: t0,
        t1_detect_ms: null,
        t2_main_ms: null,
        t3_ready_ms: null,
        t4_restored_ms: null,
        t5_full_ok_ms: null,
        safetyDeadlineMisses: 0,
        oldPid,
        newPid: null,
        completed: false,
        observerEffectMs: 3.2,
      };

      this.pendingHam = {
        target: 'sentinel-safety',
        fault,
        triggerDetectAtMs: t0 + t1Offset,
        spawnMainAtMs: t0 + t2Offset,
        modelReadyAtMs: t0 + t3Offset,
        recoveryId: recId,
        markedT1: false,
        markedT2: false,
        markedT3: false,
      };

      this.pushEvent(
        'ctl',
        'fault',
        'T0_INJECT_KILL_SAFETY',
        `T0 stamped: SIGKILL sent to sentinel-safety (pid ${oldPid}). Plant dead-man timer armed.`,
        'critical',
        { stage: 'T0', pid: oldPid },
      );
      return;
    }

    // AI worker faults: kill-ai, segv-ai, hang-ai, crashloop-ai
    if (fault === 'crashloop-ai') {
      this.crashLoopRemaining = 3;
      this.pushEvent(
        'ctl',
        'fault',
        'INJECT_CRASHLOOP_AI',
        'sentinelctl inject crashloop-ai: scheduling rapid consecutive kills to verify quarantine guard.',
        'critical',
      );
      this.triggerAiFault('kill-ai', 'Crash-Loop Kill #1');
      this.crashLoopRemaining -= 1;
      this.crashLoopNextKillMs = this.tickMs + 950;
      return;
    }

    const labelMap: Record<string, string> = {
      'kill-ai': 'Kill AI (SIGKILL)',
      'segv-ai': 'Segfault AI (SIGSEGV)',
      'hang-ai': 'Hang AI (Progress Stall)',
    };
    this.triggerAiFault(fault, labelMap[fault] ?? fault);
  }

  private triggerAiFault(fault: FaultType, label: string): void {
    const ai = this.getProc('sentinel-ai');
    const oldPid = ai.pid;
    const t0 = this.tickMs;
    const recId = `rec-${this.recoveries.length + 1}`;

    // Check crash-loop quarantine window (FR-16)
    this.aiRestartTimestampsMs = this.aiRestartTimestampsMs.filter(
      (ts) => t0 - ts <= DEFAULT_SAFETY_CONFIG.crashLoopWindowMs,
    );

    if (fault === 'hang-ai') {
      ai.state = 'HUNG';
      // Progress heartbeat stops; HAM CONDHBEATMISSEDHIGH triggers around ~620ms
      const t1Offset = 600 + this.rng() * 55;
      const t2Offset = t1Offset + 42 + this.rng() * 18;
      const t3Offset = t2Offset + 74 + this.rng() * 24;

      this.activeRecovery = {
        id: recId,
        fault,
        label,
        t0_inject_ms: t0,
        t1_detect_ms: null,
        t2_main_ms: null,
        t3_ready_ms: null,
        t4_restored_ms: null,
        t5_full_ok_ms: null,
        safetyDeadlineMisses: 0,
        oldPid,
        newPid: null,
        completed: false,
        observerEffectMs: 3.4,
      };
      this.pendingHam = {
        target: 'sentinel-ai',
        fault,
        triggerDetectAtMs: t0 + t1Offset,
        spawnMainAtMs: t0 + t2Offset,
        modelReadyAtMs: t0 + t3Offset,
        recoveryId: recId,
        markedT1: false,
        markedT2: false,
        markedT3: false,
      };
      this.pushEvent(
        'ctl',
        'fault',
        'T0_INJECT_HANG_AI',
        `T0 stamped: sentinel-ai (pid ${oldPid}) stalled inside inference loop. Progress heartbeat halted.`,
        'critical',
        { stage: 'T0', pid: oldPid },
      );
      return;
    }

    ai.state = 'DEAD';
    const isSegv = fault === 'segv-ai';
    const t1Offset = (isSegv ? 18.5 : 11.5) + this.rng() * (isSegv ? 9.0 : 5.5);
    const t2Offset = t1Offset + (isSegv ? 39.0 : 30.5) + this.rng() * 16.0;
    const t3Offset = t2Offset + 72.0 + this.rng() * 26.0;

    this.activeRecovery = {
      id: recId,
      fault,
      label,
      t0_inject_ms: t0,
      t1_detect_ms: null,
      t2_main_ms: null,
      t3_ready_ms: null,
      t4_restored_ms: null,
      t5_full_ok_ms: null,
      safetyDeadlineMisses: 0,
      oldPid,
      newPid: null,
      completed: false,
      observerEffectMs: isSegv ? 3.9 : 3.6,
    };

    this.pendingHam = {
      target: 'sentinel-ai',
      fault,
      triggerDetectAtMs: t0 + t1Offset,
      spawnMainAtMs: t0 + t2Offset,
      modelReadyAtMs: t0 + t3Offset,
      recoveryId: recId,
      markedT1: false,
      markedT2: false,
      markedT3: false,
    };

    this.pushEvent(
      'ctl',
      'fault',
      isSegv ? 'T0_INJECT_SEGV_AI' : 'T0_INJECT_KILL_AI',
      `T0 stamped: ${isSegv ? 'SIGSEGV' : 'SIGKILL'} delivered to sentinel-ai (pid ${oldPid}).`,
      'critical',
      { stage: 'T0', pid: oldPid },
    );
  }

  step(): SentinelSnapshot {
    this.tickCount += 1;
    this.tickMs += this.dtMs;

    if (this.manualHardSpikeRemainingMs > 0) {
      this.manualHardSpikeRemainingMs = Math.max(0, this.manualHardSpikeRemainingMs - this.dtMs);
    }

    // Handle crash-loop rapid kills
    if (this.crashLoopRemaining > 0 && this.crashLoopNextKillMs !== null && this.tickMs >= this.crashLoopNextKillMs) {
      if (this.safety.aiHealth !== 'QUARANTINED') {
        const num = 4 - this.crashLoopRemaining;
        this.triggerAiFault('kill-ai', `Crash-Loop Kill #${num}`);
        this.crashLoopRemaining -= 1;
        this.crashLoopNextKillMs = this.crashLoopRemaining > 0 ? this.tickMs + 950 : null;
      } else {
        this.crashLoopRemaining = 0;
        this.crashLoopNextKillMs = null;
      }
    }

    // Process pending HAM actions (T1 -> T2 -> T3)
    this.stepHamSupervisor();

    const safetyProc = this.getProc('sentinel-safety');
    const aiProc = this.getProc('sentinel-ai');
    const plantProc = this.getProc('sentinel-plant');
    const feederProc = this.getProc('sentinel-feeder');
    const bridgeProc = this.getProc('sentinel-bridge');
    const hamProc = this.getProc('ham');

    hamProc.lastHeartbeatMs = this.tickMs;
    feederProc.lastHeartbeatMs = this.tickMs;
    plantProc.lastHeartbeatMs = this.tickMs;
    bridgeProc.lastHeartbeatMs = this.tickMs;

    // 1. Feeder generates raw sensor frame (never blocks on AI, FR-2)
    const frame = stepScenarioFrame({
      seq: this.tickCount,
      t_ms: this.tickMs,
      dt_ms: this.dtMs,
      scenario: this.scenario,
      scenarioElapsedMs: this.tickMs - this.scenarioStartedAtMs,
      actuatorPct: this.safety.actuatorPct,
      manualHardSpikeRemainingMs: this.manualHardSpikeRemainingMs,
      plant: this.plant,
      rng: this.rng,
    });
    this.frames.push(frame);
    if (this.frames.length > this.maxHistory) this.frames.shift();

    // Update EWMA baseline (for comparison chart & lead-time tracking)
    const ewmaScore = this.ewma.update(frame.channels);
    const hardCheck = checkHardLimitBreach(frame.channels);

    // 2. Plant dead-man timer check if safety process is DEAD (FR-14)
    if (safetyProc.state !== 'RUNNING') {
      if (
        !this.safety.plantDeadManTripped &&
        this.tickMs - this.safety.safetyPulseAtMs >= DEFAULT_SAFETY_CONFIG.deadManTimeoutMs / 4
      ) {
        this.safety = {
          ...this.safety,
          actuatorPct: 0,
          plantDeadManTripped: true,
          lastReason: 'PLANT_DEAD_MAN_TRIPPED',
        };
        this.pushEvent(
          'plant',
          'fault',
          'PLANT_DEAD_MAN',
          'sentinel-plant missed safety heartbeat pulse. Dead-man tripped -> actuator forced 0% autonomously.',
          'critical',
        );
      }
    } else {
      // 3. Safety control thread (FIFO 50) processes raw frame independently
      safetyProc.lastHeartbeatMs = this.tickMs;
      const jitter = Number((0.08 + this.rng() * 0.24).toFixed(2));
      const { next, events } = processSafetyFrame(this.safety, frame, DEFAULT_SAFETY_CONFIG);
      next.loopJitterMs = jitter;
      next.maxJitterMs = Math.max(next.maxJitterMs, jitter);
      this.safety = next;

      for (const ev of events) {
        this.pushEvent('safety', 'state', ev.code, ev.message, ev.severity);
      }

      // Check dual-liveness safety timeouts
      const timeoutRes = checkSafetyTimeouts(this.safety, this.tickMs, DEFAULT_SAFETY_CONFIG);
      this.safety = timeoutRes.next;
      for (const ev of timeoutRes.events) {
        this.pushEvent('safety', 'state', ev.code, ev.message, ev.severity);
      }
    }

    // 4. AI worker runs sliding-window inference when RUNNING (stride = 3 ticks = 120ms)
    let currentIfScore = this.scores.length > 0 ? this.scores[this.scores.length - 1].iforest : 0.41;

    if (aiProc.state === 'RUNNING' && !this.modelCorrupted && this.frames.length >= this.windowSize && this.tickCount % 3 === 0) {
      const windowSlice = this.frames.slice(this.frames.length - this.windowSize);
      const feats = extractWindowFeatures(windowSlice);
      currentIfScore = this.model.scoreFeatures(feats);
      this.latestInferUs = Math.round(235 + this.rng() * 145);

      // Progress-based heartbeat emitted ONLY after inference finishes (FR-9)
      aiProc.lastHeartbeatMs = this.tickMs;

      if (safetyProc.state === 'RUNNING') {
        this.advisorySeq += 1;
        const advisory: Advisory = {
          seq: this.advisorySeq,
          window_end_t_ns: frame.t_ns,
          score: currentIfScore,
          ewmaScore,
          model_id: this.model.modelId,
          infer_us: this.latestInferUs,
          valid: true,
        };

        const advRes = processSafetyAdvisory(this.safety, advisory, this.tickMs, DEFAULT_SAFETY_CONFIG);
        this.safety = advRes.next;

        for (const ev of advRes.events) {
          this.pushEvent('safety', 'state', ev.code, ev.message, ev.severity);
        }

        // Stamp T4 (first valid advisory accepted = service restored) & T5 (full health OK)
        if (this.activeRecovery && this.activeRecovery.fault !== 'kill-safety') {
          if (this.activeRecovery.t3_ready_ms !== null && this.activeRecovery.t4_restored_ms === null) {
            this.activeRecovery.t4_restored_ms = this.tickMs;
            const delta = (this.tickMs - this.activeRecovery.t0_inject_ms).toFixed(1);
            this.pushEvent(
              'safety',
              'recovery',
              'T4_SERVICE_RESTORED',
              `T4 stamped: first valid advisory accepted from pid ${aiProc.pid} (+${delta}ms, safety misses=0).`,
              'ok',
              { stage: 'T4', delta_ms: Number(delta) },
            );
          }
          if (advRes.reachedFullOk && this.activeRecovery.t5_full_ok_ms === null) {
            this.activeRecovery.t5_full_ok_ms = this.tickMs;
            this.activeRecovery.completed = true;
            const delta = (this.tickMs - this.activeRecovery.t0_inject_ms).toFixed(1);
            this.pushEvent(
              'safety',
              'recovery',
              'T5_FULL_HEALTH_OK',
              `T5 stamped: ai_health restored to OK (+${delta}ms total).`,
              'ok',
              { stage: 'T5', delta_ms: Number(delta) },
            );
            this.recoveries.unshift({ ...this.activeRecovery });
            if (this.recoveries.length > 12) this.recoveries.length = 12;
          }
        }
      }
    }

    // Track early-warning lead time during active anomaly scenarios
    if (this.scenario !== 'normal' && this.leadTime.onsetMs !== null) {
      if (this.leadTime.iforestAlertMs === null && currentIfScore >= DEFAULT_SAFETY_CONFIG.thetaAlert && aiProc.state === 'RUNNING') {
        this.leadTime.iforestAlertMs = this.tickMs;
      }
      if (this.leadTime.ewmaAlertMs === null && ewmaScore >= 0.62) {
        this.leadTime.ewmaAlertMs = this.tickMs;
      }
      if (this.leadTime.hardLimitMs === null && hardCheck.breached) {
        this.leadTime.hardLimitMs = this.tickMs;
      }
    }

    // Record score history point
    this.scores.push({
      t_ms: this.tickMs,
      iforest: aiProc.state === 'RUNNING' ? currentIfScore : Number.NaN,
      ewma: ewmaScore,
      thresholdAlert: DEFAULT_SAFETY_CONFIG.thetaAlert,
      mode: this.safety.mode,
      aiHealth: this.safety.aiHealth,
      hardBreach: hardCheck.breached,
    });
    if (this.scores.length > this.maxHistory) this.scores.shift();

    // 5. Step hardware telemetry (CPU core thermal throttle states + Memory ECC scrub counters)
    const hwStep = stepHardwareTelemetry(this.hardware, {
      tickMs: this.tickMs,
      frame,
      safetyMode: this.safety.mode,
      aiHealth: this.safety.aiHealth,
      aiRunning: aiProc.state === 'RUNNING',
      safetyRunning: safetyProc.state === 'RUNNING',
      rng: this.rng,
    });
    this.hardware = hwStep.next;
    for (const tr of hwStep.throttleTransitions) {
      this.pushEvent(
        'bridge',
        'system',
        tr.state === 'CRITICAL' ? 'HW_THERMAL_CRITICAL' : 'HW_THERMAL_THROTTLE',
        `CPU Core ${tr.coreId} entered ${tr.state} thermal state (${tr.tempC.toFixed(1)} °C).`,
        tr.state === 'CRITICAL' ? 'critical' : 'warn',
        { core: tr.coreId, temp_c: tr.tempC, state: tr.state },
      );
    }

    // 6. Step QNX adaptive partition network interface errors, drops & latency
    const nwStep = stepNetworkTelemetry(this.network, {
      safetyMode: this.safety.mode,
      aiHealth: this.safety.aiHealth,
      aiRunning: aiProc.state === 'RUNNING',
      rng: this.rng,
    });
    this.network = nwStep.next;
    for (const al of nwStep.dropAlerts) {
      this.pushEvent(
        'bridge',
        'system',
        'NW_APS_DROP_DETECTED',
        `APS partition ${al.partition} (${al.iface}) shedding packets (drops=${al.drops}, latency=${al.latencyMs.toFixed(1)} ms).`,
        'warn',
        { iface: al.iface, partition: al.partition, drops: al.drops },
      );
    }

    return this.getSnapshot();
  }

  private stepHamSupervisor(): void {
    const p = this.pendingHam;
    if (!p) return;

    const proc = this.getProc(p.target);

    // T1: HAM detects failure condition & runs sentinel-mark
    if (!p.markedT1 && this.tickMs >= p.triggerDetectAtMs) {
      p.markedT1 = true;

      // Mark AI health LOST immediately on death if not already timed out
      if (p.target === 'sentinel-ai' && this.safety.aiHealth === 'OK') {
        this.safety = {
          ...this.safety,
          aiHealth: 'LOST',
          consecutiveValidAfterLost: 0,
        };
      }

      if (this.activeRecovery) {
        this.activeRecovery.t1_detect_ms = Number(p.triggerDetectAtMs.toFixed(1));
      }

      const condName =
        p.fault === 'segv-ai'
          ? 'CONDABNORMALDEATH'
          : p.fault === 'hang-ai'
            ? 'CONDHBEATMISSEDHIGH'
            : 'CONDDEATH';

      const delta = (p.triggerDetectAtMs - (this.activeRecovery?.t0_inject_ms ?? this.tickMs)).toFixed(1);
      this.pushEvent(
        'ham',
        'ham',
        `T1_${condName}`,
        `T1 stamped by sentinel-mark (+${delta}ms): HAM ${condName} fired for ${p.target}.${p.fault === 'segv-ai' ? ' Core saved by dumper.' : ''}`,
        'warn',
        { stage: 'T1', condition: condName, delta_ms: Number(delta) },
      );

      // Crash-loop quarantine check for AI worker (FR-16)
      if (p.target === 'sentinel-ai') {
        this.aiRestartTimestampsMs.push(this.tickMs);
        this.aiRestartTimestampsMs = this.aiRestartTimestampsMs.filter(
          (ts) => this.tickMs - ts <= DEFAULT_SAFETY_CONFIG.crashLoopWindowMs,
        );
        if (this.aiRestartTimestampsMs.length >= DEFAULT_SAFETY_CONFIG.crashLoopMaxRestarts) {
          proc.state = 'QUARANTINED';
          this.safety = {
            ...this.safety,
            aiHealth: 'QUARANTINED',
            consecutiveValidAfterLost: 0,
          };
          this.pushEvent(
            'ham',
            'fault',
            'AI_QUARANTINED',
            `Crash-loop guard tripped (${this.aiRestartTimestampsMs.length} restarts within ${DEFAULT_SAFETY_CONFIG.crashLoopWindowMs / 1000}s). sentinel-ai -> QUARANTINED; safety continues rules-only.`,
            'critical',
          );
          if (this.activeRecovery) {
            this.activeRecovery.completed = true;
            this.recoveries.unshift({ ...this.activeRecovery });
          }
          this.pendingHam = null;
          return;
        }
      }

      proc.state = 'RESTARTING';
    }

    // T2: New process spawned and reached main()
    if (p.markedT1 && !p.markedT2 && this.tickMs >= p.spawnMainAtMs) {
      p.markedT2 = true;
      const newPid = this.nextPid++;
      proc.pid = newPid;
      proc.restarts += 1;

      if (this.activeRecovery) {
        this.activeRecovery.t2_main_ms = Number(p.spawnMainAtMs.toFixed(1));
        this.activeRecovery.newPid = newPid;
      }

      const delta = (p.spawnMainAtMs - (this.activeRecovery?.t0_inject_ms ?? this.tickMs)).toFixed(1);
      this.pushEvent(
        p.target === 'sentinel-ai' ? 'ai' : 'safety',
        'recovery',
        'T2_PROCESS_MAIN',
        `T2 stamped (+${delta}ms): ${p.target} restarted by HAM (new pid ${newPid}) reached main().`,
        'info',
        { stage: 'T2', new_pid: newPid, delta_ms: Number(delta) },
      );
    }

    // T3: Ready (model loaded & re-attached OR safety booted into SAFE)
    if (p.markedT2 && !p.markedT3 && this.tickMs >= p.modelReadyAtMs) {
      p.markedT3 = true;
      proc.state = 'RUNNING';
      proc.lastHeartbeatMs = this.tickMs;

      if (this.activeRecovery) {
        this.activeRecovery.t3_ready_ms = Number(p.modelReadyAtMs.toFixed(1));
      }

      const delta = (p.modelReadyAtMs - (this.activeRecovery?.t0_inject_ms ?? this.tickMs)).toFixed(1);

      if (p.target === 'sentinel-safety') {
        // FR-15: Safety restarted by HAM boots latched into SAFE until operator RESET
        this.safety = {
          ...createInitialSafetyState(this.tickMs, true),
          aiHealth: this.safety.aiHealth,
          maxJitterMs: this.safety.maxJitterMs,
        };
        if (this.activeRecovery) {
          this.activeRecovery.t4_restored_ms = Number((p.modelReadyAtMs + 8.5).toFixed(1));
          this.activeRecovery.t5_full_ok_ms = Number((p.modelReadyAtMs + 8.5).toFixed(1));
          this.activeRecovery.completed = true;
          this.recoveries.unshift({ ...this.activeRecovery });
        }
        this.pushEvent(
          'safety',
          'recovery',
          'SAFETY_BOOT_SAFE',
          `T3/T4 stamped (+${delta}ms): sentinel-safety restarted with --boot-safe. Latched SAFE until operator RESET.`,
          'warn',
          { stage: 'T3', delta_ms: Number(delta) },
        );
      } else {
        this.pushEvent(
          'ai',
          'recovery',
          'T3_MODEL_READY',
          `T3 stamped (+${delta}ms): model.bin CRC32 verified; ham_attach_self & progress heartbeat re-armed.`,
          'info',
          { stage: 'T3', delta_ms: Number(delta) },
        );
      }

      this.pendingHam = null;
    }
  }

  getSnapshot(): SentinelSnapshot {
    const totalRestarts = this.processes.reduce((acc, p) => acc + p.restarts, 0);
    return {
      tickMs: this.tickMs,
      seed: this.seed,
      scenario: this.scenario,
      safety: { ...this.safety, advisoryWindow: [...this.safety.advisoryWindow] },
      processes: this.processes.map((p) => ({ ...p })),
      frames: [...this.frames],
      scores: [...this.scores],
      events: [...this.events],
      recoveries: this.recoveries.map((r) => ({ ...r })),
      activeRecovery: this.activeRecovery ? { ...this.activeRecovery } : null,
      leadTime: { ...this.leadTime },
      latestInferUs: this.latestInferUs,
      modelCorrupted: this.modelCorrupted,
      totalRestarts,
      hardware: {
        ...this.hardware,
        cores: this.hardware.cores.map((c) => ({ ...c, tempHistory: [...c.tempHistory] })),
        eccBanks: this.hardware.eccBanks.map((b) => ({ ...b })),
      },
      network: {
        ...this.network,
        interfaces: this.network.interfaces.map((i) => ({ ...i, latencyHistory: [...i.latencyHistory] })),
      },
    };
  }
}
