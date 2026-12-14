export type SafetyMode = 'BOOT' | 'NORMAL' | 'ALERT' | 'SAFE';
export type AiHealth = 'OK' | 'LOST' | 'QUARANTINED';

export type ScenarioId =
  | 'normal'
  | 'A1_spike'
  | 'A2_drift'
  | 'A3_stuck'
  | 'A4_variance'
  | 'A5_oscillation'
  | 'A6_decoupling';

export type FaultType =
  | 'kill-ai'
  | 'segv-ai'
  | 'hang-ai'
  | 'crashloop-ai'
  | 'kill-safety'
  | 'corrupt-model'
  | 'hard-limit-spike';

export type ProcessName =
  | 'ham'
  | 'sentinel-safety'
  | 'sentinel-ai'
  | 'sentinel-feeder'
  | 'sentinel-plant'
  | 'sentinel-bridge';

export type ProcessRunState = 'RUNNING' | 'DEAD' | 'HUNG' | 'RESTARTING' | 'QUARANTINED' | 'REFUSED';

export interface SensorChannels {
  current_A: number;
  vibration_rms_g: number;
  bearing_temp_C: number;
  speed_rpm: number;
  pressure_kPa: number;
}

export type ChannelKey = keyof SensorChannels;

export interface ChannelSpec {
  key: ChannelKey;
  label: string;
  unit: string;
  nominal: number;
  minPlot: number;
  maxPlot: number;
  hardHigh: number;
  hardLow: number;
  color: string;
}

export interface SensorFrame {
  seq: number;
  t_ms: number;
  t_ns: number;
  channels: SensorChannels;
  isAnomaly: boolean;
  scenario: ScenarioId;
}

export interface Advisory {
  seq: number;
  window_end_t_ns: number;
  score: number;
  ewmaScore: number;
  model_id: string;
  infer_us: number;
  valid: boolean;
}

export interface SafetyConfig {
  thetaAlert: number;
  thetaClear: number;
  kOfM_k: number;
  kOfM_m: number;
  clearConsecutive: number;
  tAlertMs: number;
  debounceHardLimit: number;
  tSensorTimeoutMs: number;
  tAiTimeoutMs: number;
  nOkRecover: number;
  crashLoopMaxRestarts: number;
  crashLoopWindowMs: number;
  deadManTimeoutMs: number;
  bootValidFrames: number;
}

export interface SafetyState {
  mode: SafetyMode;
  aiHealth: AiHealth;
  actuatorPct: number;
  bootedSafe: boolean;
  lastReason: string;
  hardLimitStreak: number;
  advisoryWindow: boolean[];
  clearStreak: number;
  alertEnteredAtMs: number | null;
  lastFrameAtMs: number;
  lastAdvisoryAtMs: number;
  consecutiveValidAfterLost: number;
  bootFrameCount: number;
  inRangeSinceMs: number | null;
  deadlineMisses: number;
  loopJitterMs: number;
  maxJitterMs: number;
  safetyPulseAtMs: number;
  plantDeadManTripped: boolean;
}

export interface ProcessInfo {
  name: ProcessName;
  role: string;
  uid: string;
  policy: string;
  pid: number;
  state: ProcessRunState;
  monitoredByHam: boolean;
  lastHeartbeatMs: number;
  restarts: number;
}

export interface RecoveryTimestamps {
  id: string;
  fault: FaultType;
  label: string;
  t0_inject_ms: number;
  t1_detect_ms: number | null;
  t2_main_ms: number | null;
  t3_ready_ms: number | null;
  t4_restored_ms: number | null;
  t5_full_ok_ms: number | null;
  safetyDeadlineMisses: number;
  oldPid: number;
  newPid: number | null;
  completed: boolean;
  observerEffectMs: number;
}

export interface TelemetryEvent {
  v: 1;
  seq: number;
  t_ns: number;
  t_ms: number;
  pid: number;
  src: 'safety' | 'ai' | 'ham' | 'feeder' | 'plant' | 'ctl' | 'bridge';
  type: 'state' | 'score' | 'fault' | 'ham' | 'recovery' | 'system';
  code: string;
  message: string;
  severity: 'info' | 'warn' | 'critical' | 'ok';
  arg?: Record<string, string | number | boolean>;
}

export interface ScorePoint {
  t_ms: number;
  iforest: number;
  ewma: number;
  thresholdAlert: number;
  mode: SafetyMode;
  aiHealth: AiHealth;
  hardBreach: boolean;
}

export interface LeadTimeTracker {
  scenario: ScenarioId;
  onsetMs: number | null;
  iforestAlertMs: number | null;
  ewmaAlertMs: number | null;
  hardLimitMs: number | null;
}

export interface ScenarioCampaignRow {
  id: string;
  name: string;
  priority: 'P0' | 'P1' | 'P2';
  runs: number;
  successes: number;
  wilsonLow: number;
  wilsonHigh: number;
  t1DetectP50: number;
  t1DetectP95: number;
  t2RestartP50: number;
  t4RestoreP50: number;
  t4RestoreP95: number;
  t4RestoreMax: number;
  t4Mean: number;
  t4Sd: number;
  observerDeltaMs: number;
  safetyMisses: number;
  notes: string;
}

export interface AnomalyBenchmarkRow {
  scenario: ScenarioId;
  label: string;
  unseen: boolean;
  iforestRecall: number;
  iforestFpr: number;
  ewmaRecall: number;
  thresholdRecall: number;
  iforestLeadMs: number | null;
  ewmaLeadMs: number | null;
  thresholdLeadMs: number;
  inferUsP50: number;
  inferUsP99: number;
}

export interface VerificationItem {
  id: string;
  question: string;
  expected: string;
  fallback: string;
  status: 'unverified' | 'verified' | 'fallback';
  note: string;
}

export type ThermalThrottleState = 'NOMINAL' | 'WARNING' | 'THROTTLED' | 'CRITICAL';

export interface CpuCoreMetric {
  coreId: number;
  label: string;
  affinityRole: string;
  tempC: number;
  tjMaxC: number;
  freqMHz: number;
  maxFreqMHz: number;
  utilizationPct: number;
  throttleState: ThermalThrottleState;
  throttleEvents: number;
  tempHistory: number[];
}

export type EccBankStatus = 'HEALTHY' | 'DEGRADED' | 'FAULT';

export interface MemoryEccBankMetric {
  bankId: string;
  region: string;
  scrubRateMbS: number;
  correctableCe: number;
  uncorrectableUe: number;
  ceRatePerMin: number;
  lastCorrectionMs: number | null;
  status: EccBankStatus;
}

export interface HardwareTelemetryState {
  cores: CpuCoreMetric[];
  eccBanks: MemoryEccBankMetric[];
  packageTempC: number;
  throttledCoreCount: number;
  totalCe: number;
  totalUe: number;
  thermalStressActive: boolean;
}

export type NetworkHealthState = 'NOMINAL' | 'CONGESTED' | 'DROPPING';

export interface NetworkPartitionMetric {
  iface: string;
  role: string;
  partition: string;
  budgetPct: number;
  isSafetyCritical: boolean;
  rxPackets: number;
  txPackets: number;
  rxErrors: number;
  txErrors: number;
  partitionDrops: number;
  dropRatePct: number;
  latencyMs: number;
  jitterMs: number;
  latencyHistory: number[];
  status: NetworkHealthState;
}

export interface NetworkTelemetryState {
  interfaces: NetworkPartitionMetric[];
  totalPartitionDrops: number;
  totalPacketErrors: number;
  peakLatencyMs: number;
  maxJitterMs: number;
  safetyPartitionDrops: number;
  floodStressActive: boolean;
}


