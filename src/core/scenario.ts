import type { ChannelKey, ChannelSpec, ScenarioId, SensorChannels, SensorFrame } from './types';

export const CHANNEL_SPECS: ChannelSpec[] = [
  {
    key: 'current_A',
    label: 'Motor Current',
    unit: 'A',
    nominal: 14.2,
    minPlot: 8,
    maxPlot: 26,
    hardHigh: 22.5,
    hardLow: 0.5,
    color: '#2563EB',
  },
  {
    key: 'vibration_rms_g',
    label: 'Vibration RMS',
    unit: 'g',
    nominal: 1.15,
    minPlot: 0,
    maxPlot: 5.5,
    hardHigh: 4.2,
    hardLow: 0.0,
    color: '#0891B2',
  },
  {
    key: 'bearing_temp_C',
    label: 'Bearing Temp',
    unit: '°C',
    nominal: 58.0,
    minPlot: 40,
    maxPlot: 105,
    hardHigh: 92.0,
    hardLow: 10.0,
    color: '#D97706',
  },
  {
    key: 'speed_rpm',
    label: 'Shaft Speed',
    unit: 'RPM',
    nominal: 1480,
    minPlot: 900,
    maxPlot: 1850,
    hardHigh: 1750,
    hardLow: 0,
    color: '#4F46E5',
  },
  {
    key: 'pressure_kPa',
    label: 'Line Pressure',
    unit: 'kPa',
    nominal: 420,
    minPlot: 220,
    maxPlot: 620,
    hardHigh: 560,
    hardLow: 100,
    color: '#0D9488',
  },
];

export const SCENARIO_CATALOG: Array<{
  id: ScenarioId;
  label: string;
  shortLabel: string;
  unseen: boolean;
  description: string;
}> = [
  {
    id: 'normal',
    label: 'Normal Operation',
    shortLabel: 'Normal',
    unseen: false,
    description: 'Coupled pump-motor baseline with realistic load variation and sensor noise.',
  },
  {
    id: 'A1_spike',
    label: 'A1 · Spike Burst',
    shortLabel: 'A1 Spike',
    unseen: false,
    description: 'Transient high-amplitude current and vibration bursts repeating over a short window.',
  },
  {
    id: 'A2_drift',
    label: 'A2 · Slow Bearing Drift',
    shortLabel: 'A2 Drift',
    unseen: false,
    description: 'Gradual bearing temperature rise with subtle coupled vibration/current creep toward hard limit.',
  },
  {
    id: 'A3_stuck',
    label: 'A3 · Stuck-At Sensor',
    shortLabel: 'A3 Stuck',
    unseen: false,
    description: 'Pressure transducer freezes at a stale reading while speed and current vary normally.',
  },
  {
    id: 'A4_variance',
    label: 'A4 · Variance Rise',
    shortLabel: 'A4 Variance',
    unseen: false,
    description: 'Growing mechanical looseness elevating vibration and current variance before crossing limits.',
  },
  {
    id: 'A5_oscillation',
    label: 'A5 · Oscillation / Freq Shift',
    shortLabel: 'A5 Oscill. (Unseen)',
    unseen: true,
    description: 'Held-out unseen anomaly: coupled harmonic hunting across shaft speed, current, and pressure.',
  },
  {
    id: 'A6_decoupling',
    label: 'A6 · Sensor Decoupling',
    shortLabel: 'A6 Decouple (Unseen)',
    unseen: true,
    description: 'Held-out unseen anomaly: pressure and current diverge from shaft speed physics while staying in-bounds.',
  },
];

/**
 * Deterministic Mulberry32 PRNG — guarantees identical streams for the same seed (FR-1).
 */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rng: () => number): number {
  const u1 = Math.max(1e-9, rng());
  const u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

export interface PlantSimState {
  loadFactor: number;
  bearingTemp: number;
  speedRpm: number;
  pressureKpa: number;
  currentA: number;
  vibrationG: number;
  stuckPressure: number | null;
}

export function createInitialPlantState(): PlantSimState {
  return {
    loadFactor: 0,
    bearingTemp: 58.0,
    speedRpm: 1480,
    pressureKpa: 420,
    currentA: 14.2,
    vibrationG: 1.15,
    stuckPressure: null,
  };
}

export interface StepScenarioInput {
  seq: number;
  t_ms: number;
  dt_ms: number;
  scenario: ScenarioId;
  scenarioElapsedMs: number;
  actuatorPct: number;
  manualHardSpikeRemainingMs: number;
  plant: PlantSimState;
  rng: () => number;
}

/**
 * Advances coupled 5-channel pump-motor plant model by one tick.
 * Produces deterministic frames matching PRD §9.5 and §10.2.
 */
export function stepScenarioFrame(input: StepScenarioInput): SensorFrame {
  const {
    seq,
    t_ms,
    dt_ms,
    scenario,
    scenarioElapsedMs,
    actuatorPct,
    manualHardSpikeRemainingMs,
    plant,
    rng,
  } = input;

  const dtSec = dt_ms / 1000;
  const act = Math.max(0, Math.min(1, actuatorPct / 100));

  // Slow correlated load wave (AR(1) + smooth sinusoid)
  const targetLoad = 0.08 * Math.sin(t_ms / 4800) + 0.04 * Math.cos(t_ms / 2100);
  plant.loadFactor += (targetLoad - plant.loadFactor) * Math.min(1, dtSec * 1.4) + gaussian(rng) * 0.008;

  // Coupled nominal physics targets scaled softly by actuator when derated/stopped
  const effectiveScale = act === 0 ? 0.0 : act < 1 ? 0.72 : 1.0;
  const targetSpeed = act === 0 ? 960 : 1480 * (0.92 + 0.08 * effectiveScale) - plant.loadFactor * 45;
  const targetCurrent = act === 0 ? 7.2 : (14.2 + plant.loadFactor * 2.4) * (0.78 + 0.22 * effectiveScale);
  const targetPressure = act === 0 ? 275 : (420 + (targetSpeed - 1480) * 0.25 + plant.loadFactor * 28) * (0.82 + 0.18 * effectiveScale);
  const targetVib = act === 0 ? 0.18 : 1.15 + Math.abs(plant.loadFactor) * 0.45 + (targetCurrent - 14.2) * 0.05;
  const targetTemp = act === 0 ? 48.0 : 58.0 + (targetCurrent - 14.2) * 1.4;

  // First-order coupled dynamics
  const alphaFast = Math.min(1, dtSec * 4.5);
  const alphaTemp = Math.min(1, dtSec * 0.65);

  plant.speedRpm += (targetSpeed - plant.speedRpm) * alphaFast;
  plant.currentA += (targetCurrent - plant.currentA) * alphaFast;
  plant.pressureKpa += (targetPressure - plant.pressureKpa) * alphaFast;
  plant.vibrationG += (targetVib - plant.vibrationG) * alphaFast;
  plant.bearingTemp += (targetTemp - plant.bearingTemp) * alphaTemp;

  // Baseline sensor noise
  let current_A = plant.currentA + gaussian(rng) * 0.16;
  let vibration_rms_g = Math.max(0.06, plant.vibrationG + gaussian(rng) * 0.05);
  let bearing_temp_C = plant.bearingTemp + gaussian(rng) * 0.12;
  let speed_rpm = plant.speedRpm + gaussian(rng) * 4.5;
  let pressure_kPa = plant.pressureKpa + gaussian(rng) * 2.6;

  // Anomaly injection active once scenario != normal
  const isAnomaly = scenario !== 'normal' && scenarioElapsedMs >= 0;
  const s = Math.max(0, scenarioElapsedMs / 1000);

  if (scenario !== 'A3_stuck') {
    plant.stuckPressure = null;
  }

  if (isAnomaly) {
    switch (scenario) {
      case 'A1_spike': {
        // Periodic sharp transient bursts every ~2.2s
        const phase = s % 2.2;
        if (phase > 0.4 && phase < 0.72) {
          const amp = Math.sin(((phase - 0.4) / 0.32) * Math.PI);
          current_A += amp * 6.8;
          vibration_rms_g += amp * 2.4;
          pressure_kPa += amp * 70;
        }
        break;
      }
      case 'A2_drift': {
        // Progressive bearing degradation: early subtle slope + coupled vibration/current creep
        // Reaches hard limit (92°C) around s ≈ 8.9s if unmitigated; AI catches around s ≈ 1.4–2.6s
        const driftRate = act === 0 ? 0.12 : act < 1 ? 0.55 : 1.0;
        const driftTemp = Math.min(42, s * 3.85 * driftRate);
        bearing_temp_C += driftTemp;
        vibration_rms_g += Math.min(2.8, s * 0.25 * driftRate) + Math.abs(gaussian(rng)) * Math.min(0.45, s * 0.035);
        current_A += Math.min(6.4, s * 0.52 * driftRate);
        break;
      }
      case 'A3_stuck': {
        if (plant.stuckPressure === null) {
          plant.stuckPressure = Number(pressure_kPa.toFixed(2));
        }
        // Pressure frozen flat (zero variance) while motor load drifts slightly
        pressure_kPa = plant.stuckPressure;
        current_A += 1.2 * Math.sin(s * 1.6);
        speed_rpm += 42 * Math.cos(s * 1.4);
        break;
      }
      case 'A4_variance': {
        const gain = Math.min(4.8, 0.7 + s * 0.45);
        vibration_rms_g = Math.max(0.08, vibration_rms_g + gaussian(rng) * 0.34 * gain);
        current_A += gaussian(rng) * 0.85 * gain;
        pressure_kPa += gaussian(rng) * 14 * gain;
        break;
      }
      case 'A5_oscillation': {
        // Unseen anomaly: resonant hunting oscillation
        const env = Math.min(1, 0.3 + s * 0.14);
        const osc = Math.sin(s * 14.5) * env;
        speed_rpm += osc * 115;
        current_A += osc * 3.4;
        pressure_kPa += Math.sin(s * 14.5 + 0.7) * env * 58;
        vibration_rms_g += Math.abs(osc) * 1.25;
        break;
      }
      case 'A6_decoupling': {
        // Unseen anomaly: cross-channel correlation inversion (channels individually in-range!)
        const mix = Math.min(1, 0.35 + s * 0.18);
        const wave = Math.sin(s * 2.4) * mix;
        speed_rpm += wave * 95;
        // Normally pressure moves WITH speed; here it moves OPPOSITE while current diverges
        pressure_kPa -= wave * 68;
        current_A -= wave * 2.6;
        bearing_temp_C += mix * 6.5;
        break;
      }
      default:
        break;
    }
  }

  // Manual hard-limit spike button (FR-4 / S7 test)
  if (manualHardSpikeRemainingMs > 0) {
    bearing_temp_C = Math.max(bearing_temp_C, 96.8 + gaussian(rng) * 0.4);
    current_A = Math.max(current_A, 24.1 + gaussian(rng) * 0.3);
    vibration_rms_g = Math.max(vibration_rms_g, 4.65 + gaussian(rng) * 0.1);
  }

  const channels: SensorChannels = {
    current_A: Number(current_A.toFixed(2)),
    vibration_rms_g: Number(vibration_rms_g.toFixed(3)),
    bearing_temp_C: Number(bearing_temp_C.toFixed(2)),
    speed_rpm: Number(speed_rpm.toFixed(1)),
    pressure_kPa: Number(pressure_kPa.toFixed(1)),
  };

  return {
    seq,
    t_ms,
    t_ns: Math.round(t_ms * 1_000_000),
    channels,
    isAnomaly: isAnomaly || manualHardSpikeRemainingMs > 0,
    scenario,
  };
}

export function checkHardLimitBreach(channels: SensorChannels): { breached: boolean; detail: string | null } {
  for (const spec of CHANNEL_SPECS) {
    const val = channels[spec.key];
    if (val >= spec.hardHigh) {
      return {
        breached: true,
        detail: `${spec.key}=${val}${spec.unit} >= ${spec.hardHigh}${spec.unit}`,
      };
    }
    if (val <= spec.hardLow) {
      return {
        breached: true,
        detail: `${spec.key}=${val}${spec.unit} <= ${spec.hardLow}${spec.unit}`,
      };
    }
  }
  return { breached: false, detail: null };
}

export function getChannelArray(channels: SensorChannels): number[] {
  return [
    channels.current_A,
    channels.vibration_rms_g,
    channels.bearing_temp_C,
    channels.speed_rpm,
    channels.pressure_kPa,
  ];
}

export const CHANNEL_KEYS: ChannelKey[] = [
  'current_A',
  'vibration_rms_g',
  'bearing_temp_C',
  'speed_rpm',
  'pressure_kPa',
];
