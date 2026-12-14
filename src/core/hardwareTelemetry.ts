import type {
  AiHealth,
  CpuCoreMetric,
  EccBankStatus,
  HardwareTelemetryState,
  MemoryEccBankMetric,
  SafetyMode,
  SensorFrame,
  ThermalThrottleState,
} from './types';

const MAX_TEMP_HISTORY = 48;
const BASE_MAX_FREQ_MHZ = 2400;
const TJ_MAX_C = 95;

const CORE_LAYOUT: Array<{ coreId: number; label: string; affinityRole: string; baseTempC: number; baseUtil: number }> = [
  { coreId: 0, label: 'Core 0', affinityRole: 'sentinel-safety (FIFO 50)', baseTempC: 51.2, baseUtil: 28 },
  { coreId: 1, label: 'Core 1', affinityRole: 'feeder + plant (FIFO 45)', baseTempC: 49.6, baseUtil: 22 },
  { coreId: 2, label: 'Core 2', affinityRole: 'sentinel-ai (RR 10)', baseTempC: 57.4, baseUtil: 54 },
  { coreId: 3, label: 'Core 3', affinityRole: 'ham + bridge (RR 8)', baseTempC: 47.8, baseUtil: 16 },
];

const ECC_BANK_LAYOUT: Array<{ bankId: string; region: string; scrubRateMbS: number }> = [
  { bankId: 'DIMM-A0', region: 'Safety mlockall', scrubRateMbS: 512 },
  { bankId: 'DIMM-A1', region: 'SHM Frame Ring', scrubRateMbS: 512 },
  { bankId: 'DIMM-B0', region: 'AI Forest Heap', scrubRateMbS: 256 },
  { bankId: 'DIMM-B1', region: 'Event Log & OS', scrubRateMbS: 256 },
];

export function classifyThermalState(tempC: number): ThermalThrottleState {
  if (tempC >= 90) return 'CRITICAL';
  if (tempC >= 82) return 'THROTTLED';
  if (tempC >= 72) return 'WARNING';
  return 'NOMINAL';
}

export function computeCoreFreqMHz(state: ThermalThrottleState, maxFreqMHz = BASE_MAX_FREQ_MHZ): number {
  switch (state) {
    case 'CRITICAL':
      return Math.round(maxFreqMHz * 0.5);
    case 'THROTTLED':
      return Math.round(maxFreqMHz * 0.6875);
    case 'WARNING':
      return Math.round(maxFreqMHz * 0.875);
    case 'NOMINAL':
      return maxFreqMHz;
  }
}

export function classifyEccBankStatus(ce: number, ue: number): EccBankStatus {
  if (ue > 0) return 'FAULT';
  if (ce >= 8) return 'DEGRADED';
  return 'HEALTHY';
}

export function createInitialHardwareTelemetry(): HardwareTelemetryState {
  const cores: CpuCoreMetric[] = CORE_LAYOUT.map((c) => ({
    coreId: c.coreId,
    label: c.label,
    affinityRole: c.affinityRole,
    tempC: c.baseTempC,
    tjMaxC: TJ_MAX_C,
    freqMHz: BASE_MAX_FREQ_MHZ,
    maxFreqMHz: BASE_MAX_FREQ_MHZ,
    utilizationPct: c.baseUtil,
    throttleState: 'NOMINAL',
    throttleEvents: 0,
    tempHistory: [c.baseTempC],
  }));

  const eccBanks: MemoryEccBankMetric[] = ECC_BANK_LAYOUT.map((b) => ({
    bankId: b.bankId,
    region: b.region,
    scrubRateMbS: b.scrubRateMbS,
    correctableCe: 0,
    uncorrectableUe: 0,
    ceRatePerMin: 0,
    lastCorrectionMs: null,
    status: 'HEALTHY',
  }));

  return {
    cores,
    eccBanks,
    packageTempC: 57.4,
    throttledCoreCount: 0,
    totalCe: 0,
    totalUe: 0,
    thermalStressActive: false,
  };
}

export interface HardwareStepInput {
  tickMs: number;
  frame: SensorFrame;
  safetyMode: SafetyMode;
  aiHealth: AiHealth;
  aiRunning: boolean;
  safetyRunning: boolean;
  rng: () => number;
}

export function stepHardwareTelemetry(
  prev: HardwareTelemetryState,
  input: HardwareStepInput,
): { next: HardwareTelemetryState; throttleTransitions: Array<{ coreId: number; state: ThermalThrottleState; tempC: number }>; newEccBank: string | null } {
  const { tickMs, frame, safetyMode, aiHealth, aiRunning, safetyRunning, rng } = input;

  // Ambient thermal coupling from plant bearing temperature & electrical current draw
  const plantThermalOffset = Math.max(0, (frame.channels.bearing_temp_C - 58) * 0.42);
  const loadOffset = Math.max(0, (frame.channels.current_A - 14) * 0.55);
  const stressBoost = prev.thermalStressActive ? 29.5 : 0;

  const throttleTransitions: Array<{ coreId: number; state: ThermalThrottleState; tempC: number }> = [];

  const cores: CpuCoreMetric[] = prev.cores.map((core, idx) => {
    const spec = CORE_LAYOUT[idx];

    // Core-specific utilization responds realistically to process state
    let targetUtil = spec.baseUtil + (rng() - 0.5) * 6;
    if (idx === 0) {
      targetUtil = safetyRunning ? (safetyMode === 'SAFE' ? 24 : 30) + (rng() - 0.5) * 4 : 2;
    } else if (idx === 2) {
      targetUtil = aiRunning ? (prev.thermalStressActive ? 92 : 56) + (rng() - 0.5) * 8 : 3;
    } else if (prev.thermalStressActive) {
      targetUtil += 32;
    }
    const utilizationPct = Math.max(1, Math.min(99, Math.round(core.utilizationPct * 0.7 + targetUtil * 0.3)));

    // Core thermal target (Core 2 AI worker runs warmest; Core 0 safety stays cooler unless stressed)
    const coreStressFactor = idx === 2 ? 1.12 : idx === 0 ? 0.88 : 0.96;
    const activeHeat = idx === 2 && !aiRunning ? -9.5 : 0;
    const targetTemp =
      spec.baseTempC +
      plantThermalOffset * coreStressFactor +
      loadOffset * 0.65 +
      stressBoost * coreStressFactor +
      activeHeat +
      (rng() - 0.5) * 0.9;

    // First-order thermal inertia (fast enough to observe smoothly within ~1.5s of stress toggle)
    const alpha = prev.thermalStressActive ? 0.16 : 0.12;
    const tempC = Number(Math.max(36, Math.min(98, core.tempC + (targetTemp - core.tempC) * alpha)).toFixed(1));
    const throttleState = classifyThermalState(tempC);
    const freqMHz = computeCoreFreqMHz(throttleState, core.maxFreqMHz);

    const wasThrottled = core.throttleState === 'THROTTLED' || core.throttleState === 'CRITICAL';
    const isThrottled = throttleState === 'THROTTLED' || throttleState === 'CRITICAL';
    const throttleEvents = !wasThrottled && isThrottled ? core.throttleEvents + 1 : core.throttleEvents;

    if (!wasThrottled && isThrottled) {
      throttleTransitions.push({ coreId: core.coreId, state: throttleState, tempC });
    }

    const tempHistory = [...core.tempHistory, tempC];
    if (tempHistory.length > MAX_TEMP_HISTORY) {
      tempHistory.shift();
    }

    return {
      ...core,
      tempC,
      freqMHz,
      utilizationPct,
      throttleState,
      throttleEvents,
      tempHistory,
    };
  });

  const packageTempC = Number(Math.max(...cores.map((c) => c.tempC)).toFixed(1));
  const throttledCoreCount = cores.filter(
    (c) => c.throttleState === 'THROTTLED' || c.throttleState === 'CRITICAL',
  ).length;

  // Background single-bit ECC correction rate rises slightly with thermal stress or high vibration
  const elapsedMin = Math.max(tickMs / 60_000, 1 / 60);
  const thermalRisk = packageTempC >= 82 ? 0.028 : packageTempC >= 72 ? 0.008 : 0.0012;
  const vibRisk = frame.channels.vibration_rms_g > 2.4 ? 0.01 : 0;
  let newEccBank: string | null = null;

  const eccBanks: MemoryEccBankMetric[] = prev.eccBanks.map((bank, idx) => {
    // AI heap bank (DIMM-B0) & SHM ring (DIMM-A1) experience higher bandwidth & scrub activity
    const bankWeight = idx === 2 ? 1.5 : idx === 1 ? 1.15 : 0.7;
    const hitCe = rng() < (thermalRisk + vibRisk) * bankWeight;
    const correctableCe = bank.correctableCe + (hitCe ? 1 : 0);
    if (hitCe && newEccBank === null) {
      newEccBank = bank.bankId;
    }

    const lastCorrectionMs = hitCe ? tickMs : bank.lastCorrectionMs;
    const ceRatePerMin = Number((correctableCe / elapsedMin).toFixed(1));
    const status = classifyEccBankStatus(correctableCe, bank.uncorrectableUe);

    // Slight scrub rate variation when AI health degrades
    const baseScrub = ECC_BANK_LAYOUT[idx].scrubRateMbS;
    const scrubRateMbS =
      idx === 2 && aiHealth !== 'OK'
        ? Math.round(baseScrub * 0.5)
        : Math.round(baseScrub + (rng() - 0.5) * 16);

    return {
      ...bank,
      scrubRateMbS,
      correctableCe,
      ceRatePerMin,
      lastCorrectionMs,
      status,
    };
  });

  const totalCe = eccBanks.reduce((sum, b) => sum + b.correctableCe, 0);
  const totalUe = eccBanks.reduce((sum, b) => sum + b.uncorrectableUe, 0);

  return {
    next: {
      ...prev,
      cores,
      eccBanks,
      packageTempC,
      throttledCoreCount,
      totalCe,
      totalUe,
    },
    throttleTransitions,
    newEccBank,
  };
}

export function injectEccCorrectionEvent(
  prev: HardwareTelemetryState,
  bankIndex: number,
  tickMs: number,
  count = 1,
  uncorrectable = false,
): HardwareTelemetryState {
  const safeIdx = Math.max(0, Math.min(prev.eccBanks.length - 1, bankIndex));
  const elapsedMin = Math.max(tickMs / 60_000, 1 / 60);

  const eccBanks = prev.eccBanks.map((bank, idx) => {
    if (idx !== safeIdx) return bank;
    const correctableCe = uncorrectable ? bank.correctableCe : bank.correctableCe + count;
    const uncorrectableUe = uncorrectable ? bank.uncorrectableUe + 1 : bank.uncorrectableUe;
    return {
      ...bank,
      correctableCe,
      uncorrectableUe,
      ceRatePerMin: Number((correctableCe / elapsedMin).toFixed(1)),
      lastCorrectionMs: tickMs,
      status: classifyEccBankStatus(correctableCe, uncorrectableUe),
    };
  });

  return {
    ...prev,
    eccBanks,
    totalCe: eccBanks.reduce((sum, b) => sum + b.correctableCe, 0),
    totalUe: eccBanks.reduce((sum, b) => sum + b.uncorrectableUe, 0),
  };
}

export function resetHardwareTelemetryCounters(prev: HardwareTelemetryState): HardwareTelemetryState {
  return {
    ...prev,
    cores: prev.cores.map((c) => ({ ...c, throttleEvents: 0 })),
    eccBanks: prev.eccBanks.map((b) => ({
      ...b,
      correctableCe: 0,
      uncorrectableUe: 0,
      ceRatePerMin: 0,
      lastCorrectionMs: null,
      status: 'HEALTHY',
    })),
    totalCe: 0,
    totalUe: 0,
  };
}
