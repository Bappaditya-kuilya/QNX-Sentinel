import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPlantState, createRng, stepScenarioFrame } from './scenario';
import { extractWindowFeatures, getTrainedIsolationForest } from './detector';
import {
  DEFAULT_SAFETY_CONFIG,
  applyOperatorReset,
  checkSafetyTimeouts,
  createInitialSafetyState,
  processSafetyAdvisory,
  processSafetyFrame,
} from './safetyFsm';
import {
  generateSampleQnxJsonl,
  parseEventsJsonl,
  percentile,
  runAnomalyLeadTimeBenchmark,
  runRecoveryCampaign,
  serializeEventsJsonl,
  wilsonCI95,
} from './stats';
import { SentinelSimulationEngine } from './engine';
import {
  classifyEccBankStatus,
  classifyThermalState,
  computeCoreFreqMHz,
  createInitialHardwareTelemetry,
  injectEccCorrectionEvent,
  resetHardwareTelemetryCounters,
} from './hardwareTelemetry';
import { detectAudioAlertTrigger } from './audioAlert';
import {
  classifyNetworkStatus,
  createInitialNetworkTelemetry,
  injectPartitionDropBurst,
  resetNetworkTelemetryCounters,
} from './networkTelemetry';

test('FR-1: Scenario generator is strictly deterministic for identical seeds', () => {
  const runOnce = (seed: number) => {
    const rng = createRng(seed);
    const plant = createInitialPlantState();
    const out = [];
    for (let i = 0; i < 40; i++) {
      out.push(
        stepScenarioFrame({
          seq: i,
          t_ms: i * 40,
          dt_ms: 40,
          scenario: 'A2_drift',
          scenarioElapsedMs: i * 40,
          actuatorPct: 100,
          manualHardSpikeRemainingMs: 0,
          plant,
          rng,
        }),
      );
    }
    return out;
  };

  const a = runOnce(1337);
  const b = runOnce(1337);
  assert.deepEqual(a, b);
});

test('FR-5 & FR-6: Safety FSM monotonicity — AI can escalate NORMAL->ALERT, never clear latched SAFE', () => {
  let state = createInitialSafetyState(0, false);

  // Boot to NORMAL after 5 valid frames
  for (let i = 1; i <= 5; i++) {
    const res = processSafetyFrame(state, {
      seq: i,
      t_ms: i * 40,
      t_ns: i * 40_000_000,
      channels: {
        current_A: 14.2,
        vibration_rms_g: 1.15,
        bearing_temp_C: 58.0,
        speed_rpm: 1480,
        pressure_kPa: 420,
      },
      isAnomaly: false,
      scenario: 'normal',
    });
    state = res.next;
  }
  assert.equal(state.mode, 'NORMAL');

  // 4 high advisories trigger ALERT (k=4 of m=5) and derate actuator to 50%
  for (let i = 1; i <= 4; i++) {
    const res = processSafetyAdvisory(
      state,
      { seq: i, window_end_t_ns: i * 120_000_000, score: 0.72, ewmaScore: 0.4, model_id: 'm', infer_us: 250, valid: true },
      300 + i * 120,
    );
    state = res.next;
  }
  assert.equal(state.mode, 'ALERT');
  assert.equal(state.actuatorPct, 50);

  // 3 frames above hard limit latch SAFE (actuator 0%)
  for (let i = 1; i <= 3; i++) {
    const res = processSafetyFrame(state, {
      seq: 100 + i,
      t_ms: 800 + i * 40,
      t_ns: (800 + i * 40) * 1_000_000,
      channels: {
        current_A: 24.5,
        vibration_rms_g: 4.8,
        bearing_temp_C: 96.0,
        speed_rpm: 1480,
        pressure_kPa: 420,
      },
      isAnomaly: true,
      scenario: 'normal',
    });
    state = res.next;
  }
  assert.equal(state.mode, 'SAFE');
  assert.equal(state.actuatorPct, 0);

  // Monotonicity property: 50 consecutive low AI scores MUST NOT clear SAFE
  for (let i = 0; i < 50; i++) {
    const res = processSafetyAdvisory(
      state,
      { seq: 200 + i, window_end_t_ns: (1000 + i * 100) * 1_000_000, score: 0.1, ewmaScore: 0.05, model_id: 'm', infer_us: 220, valid: true },
      1000 + i * 100,
    );
    state = res.next;
    assert.equal(state.mode, 'SAFE');
    assert.equal(state.actuatorPct, 0);
  }

  // Operator RESET rejected while channels are still out of range
  const rejected = applyOperatorReset(state, {
    seq: 999,
    t_ms: 7000,
    t_ns: 7_000_000_000,
    channels: { current_A: 24.0, vibration_rms_g: 1.2, bearing_temp_C: 60, speed_rpm: 1480, pressure_kPa: 420 },
    isAnomaly: true,
    scenario: 'normal',
  });
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.next.mode, 'SAFE');

  // Operator RESET accepted once channels are nominal
  const accepted = applyOperatorReset(state, {
    seq: 1000,
    t_ms: 7100,
    t_ns: 7_100_000_000,
    channels: { current_A: 14.2, vibration_rms_g: 1.15, bearing_temp_C: 58, speed_rpm: 1480, pressure_kPa: 420 },
    isAnomaly: false,
    scenario: 'normal',
  });
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.next.mode, 'NORMAL');
  assert.equal(accepted.next.actuatorPct, 100);
});

test('Principle P3: AI advisory timeout sets ai_health=LOST without altering safety mode', () => {
  let state = createInitialSafetyState(0, false);
  state.mode = 'NORMAL';
  state.lastFrameAtMs = 1000;
  state.lastAdvisoryAtMs = 100;

  const { next } = checkSafetyTimeouts(state, 1000, DEFAULT_SAFETY_CONFIG);
  assert.equal(next.aiHealth, 'LOST');
  assert.equal(next.mode, 'NORMAL');
  assert.equal(next.actuatorPct, 100);
});

test('G2: Trained Isolation Forest separates anomalies from normal and achieves positive early-warning lead time on A2 Drift', () => {
  const model = getTrainedIsolationForest();
  assert.equal(model.numTrees, 40);

  const benchmark = runAnomalyLeadTimeBenchmark(500);
  const driftRow = benchmark.find((r) => r.scenario === 'A2_drift');
  assert.ok(driftRow, 'A2_drift row exists');
  assert.ok(driftRow.iforestRecall > 40, `Expected IF recall > 40% on A2_drift, got ${driftRow.iforestRecall}`);
  assert.ok(
    driftRow.iforestLeadMs !== null && driftRow.iforestLeadMs > 1000,
    `Expected positive lead time > 1000ms on A2_drift, got ${driftRow.iforestLeadMs}`,
  );
});

test('FR-7 & FR-11: HAM kill-ai recovery records monotonic T0..T5 timestamps with 0 safety deadline misses', () => {
  const engine = new SentinelSimulationEngine(42);
  const initialSnap = engine.getSnapshot();
  assert.equal(initialSnap.safety.mode, 'NORMAL');
  const oldPid = initialSnap.processes.find((p) => p.name === 'sentinel-ai')!.pid;

  engine.injectFault('kill-ai');

  // Step ~3 seconds of simulation time (75 ticks @ 40ms)
  let snap = engine.getSnapshot();
  for (let i = 0; i < 80; i++) {
    snap = engine.step();
  }

  assert.equal(snap.safety.deadlineMisses, 0);
  assert.equal(snap.safety.mode, 'NORMAL');
  assert.equal(snap.safety.aiHealth, 'OK');
  assert.ok(snap.recoveries.length >= 1, 'Recovery trace should be recorded');

  const rec = snap.recoveries[0];
  assert.ok(rec.newPid !== null && rec.newPid !== oldPid, 'New PID assigned after HAM restart');
  assert.ok(rec.t1_detect_ms! > rec.t0_inject_ms, 'T1 > T0');
  assert.ok(rec.t2_main_ms! > rec.t1_detect_ms!, 'T2 > T1');
  assert.ok(rec.t3_ready_ms! > rec.t2_main_ms!, 'T3 > T2');
  assert.ok(rec.t4_restored_ms! > rec.t3_ready_ms!, 'T4 > T3');
  assert.ok(rec.t5_full_ok_ms! > rec.t4_restored_ms!, 'T5 > T4');
});

test('FR-14 & FR-15: Kill safety triggers plant dead-man and boots latched into SAFE until operator RESET', () => {
  const engine = new SentinelSimulationEngine(99);
  engine.injectFault('kill-safety');

  let snap = engine.getSnapshot();
  for (let i = 0; i < 15; i++) {
    snap = engine.step();
  }
  assert.equal(snap.safety.mode, 'SAFE');
  assert.equal(snap.safety.actuatorPct, 0);

  const resetOk = engine.operatorReset();
  assert.equal(resetOk, true);
  assert.equal(engine.getSnapshot().safety.mode, 'NORMAL');
});

test('Stats, Wilson 95% CI, Campaign runner, and JSONL round-trip', () => {
  assert.equal(percentile([10, 20, 30, 40, 50], 50), 30);
  const ci = wilsonCI95(30, 30);
  assert.ok(ci.low > 85 && ci.high === 100);

  const campaign = runRecoveryCampaign(30, 123);
  assert.equal(campaign.length, 7);
  assert.equal(campaign[0].runs, 30);

  const sampleJsonl = generateSampleQnxJsonl();
  const parsed = parseEventsJsonl(sampleJsonl);
  assert.equal(parsed.skippedLines, 0);
  assert.equal(parsed.events.length, 7);

  const reserialized = serializeEventsJsonl(parsed.events);
  const reparsed = parseEventsJsonl(reserialized);
  assert.equal(reparsed.events.length, 7);
  assert.equal(extractWindowFeatures([]).length, 33);
});

test('S0 Baseline: 45s nominal run maintains NORMAL mode, OK ai_health, and 0 false alarms', () => {
  const engine = new SentinelSimulationEngine(20261214);
  for (let i = 0; i < 1100; i++) {
    const snap = engine.step();
    assert.equal(snap.safety.mode, 'NORMAL', `Unexpected mode ${snap.safety.mode} at t=${snap.tickMs}ms`);
    assert.equal(snap.safety.aiHealth, 'OK', `Unexpected aiHealth ${snap.safety.aiHealth} at t=${snap.tickMs}ms`);
  }
});

test('Hardware telemetry: CPU thermal throttle states and Memory ECC counters respond accurately', () => {
  assert.equal(classifyThermalState(62), 'NOMINAL');
  assert.equal(classifyThermalState(75), 'WARNING');
  assert.equal(classifyThermalState(84), 'THROTTLED');
  assert.equal(classifyThermalState(91), 'CRITICAL');

  assert.equal(computeCoreFreqMHz('NOMINAL', 2400), 2400);
  assert.equal(computeCoreFreqMHz('WARNING', 2400), 2100);
  assert.equal(computeCoreFreqMHz('THROTTLED', 2400), 1650);
  assert.equal(computeCoreFreqMHz('CRITICAL', 2400), 1200);

  assert.equal(classifyEccBankStatus(0, 0), 'HEALTHY');
  assert.equal(classifyEccBankStatus(8, 0), 'DEGRADED');
  assert.equal(classifyEccBankStatus(0, 1), 'FAULT');

  const initHw = createInitialHardwareTelemetry();
  assert.equal(initHw.cores.length, 4);
  assert.equal(initHw.eccBanks.length, 4);

  const afterCe = injectEccCorrectionEvent(initHw, 2, 12000, 3, false);
  assert.equal(afterCe.eccBanks[2].correctableCe, 3);
  assert.equal(afterCe.totalCe, 3);
  assert.equal(afterCe.totalUe, 0);

  const cleared = resetHardwareTelemetryCounters(afterCe);
  assert.equal(cleared.totalCe, 0);
  assert.equal(cleared.eccBanks[2].status, 'HEALTHY');

  // Engine integration: thermal stress escalates core throttling and ECC injection increments counters
  const engine = new SentinelSimulationEngine(20261214);
  const beforeCe = engine.getSnapshot().hardware.totalCe;
  engine.injectEccCorrection(2);
  assert.equal(engine.getSnapshot().hardware.totalCe, beforeCe + 1);

  engine.toggleThermalStress();
  let snap = engine.getSnapshot();
  for (let i = 0; i < 40; i++) {
    snap = engine.step();
  }
  assert.ok(snap.hardware.packageTempC >= 82, `Expected throttled temp >= 82C, got ${snap.hardware.packageTempC}`);
  assert.ok(snap.hardware.throttledCoreCount >= 1, 'Expected at least 1 throttled CPU core under thermal stress');
  assert.ok(snap.hardware.cores.some((c) => c.freqMHz < c.maxFreqMHz), 'Expected frequency step-down when throttled');
});

test('Audio alert chime triggers on drop below Nominal or fault injection without repeat spam', () => {
  const nominal = { mode: 'NORMAL' as const, aiHealth: 'OK' as const, latestFaultSeq: 0 };

  // Staying nominal -> null
  assert.equal(detectAudioAlertTrigger(nominal, nominal), null);

  // Drop NORMAL -> ALERT -> warning
  const alertState = { mode: 'ALERT' as const, aiHealth: 'OK' as const, latestFaultSeq: 0 };
  assert.equal(detectAudioAlertTrigger(nominal, alertState), 'warning');
  // Staying in ALERT -> null
  assert.equal(detectAudioAlertTrigger(alertState, alertState), null);

  // Drop ALERT -> SAFE -> critical
  const safeState = { mode: 'SAFE' as const, aiHealth: 'OK' as const, latestFaultSeq: 0 };
  assert.equal(detectAudioAlertTrigger(alertState, safeState), 'critical');
  // Staying in SAFE -> null
  assert.equal(detectAudioAlertTrigger(safeState, safeState), null);
  // Recovery SAFE -> NORMAL -> null
  assert.equal(detectAudioAlertTrigger(safeState, nominal), null);

  // AI health drop OK -> LOST -> warning
  const aiLost = { mode: 'NORMAL' as const, aiHealth: 'LOST' as const, latestFaultSeq: 0 };
  assert.equal(detectAudioAlertTrigger(nominal, aiLost), 'warning');

  // New fault injected -> critical
  const faulted = { mode: 'NORMAL' as const, aiHealth: 'OK' as const, latestFaultSeq: 5 };
  assert.equal(detectAudioAlertTrigger(nominal, faulted), 'critical');
});

test('QNX APS network telemetry tracks partition drops and isolates safety partition under S8 flood', () => {
  assert.equal(classifyNetworkStatus(0.2, 0, true), 'NOMINAL');
  assert.equal(classifyNetworkStatus(1.1, 0, true), 'CONGESTED');
  assert.equal(classifyNetworkStatus(5.5, 0, false), 'CONGESTED');
  assert.equal(classifyNetworkStatus(1.5, 3, false), 'DROPPING');

  const initNet = createInitialNetworkTelemetry();
  assert.equal(initNet.interfaces.length, 4);
  assert.equal(initNet.totalPartitionDrops, 0);

  const afterBurst = injectPartitionDropBurst(initNet, 2, 6, 2);
  assert.equal(afterBurst.totalPartitionDrops, 6);
  assert.equal(afterBurst.totalPacketErrors, 2);
  assert.equal(afterBurst.interfaces[2].status, 'DROPPING');
  assert.equal(afterBurst.safetyPartitionDrops, 0);

  const cleared = resetNetworkTelemetryCounters(afterBurst);
  assert.equal(cleared.totalPartitionDrops, 0);
  assert.equal(cleared.totalPacketErrors, 0);

  // Engine integration: S8 APS flood sheds vtnet0 traffic while lo0 (aps_safety) retains 0 drops & low latency
  const engine = new SentinelSimulationEngine(20261214);
  engine.toggleNetworkFlood();
  let snap = engine.getSnapshot();
  for (let i = 0; i < 30; i++) {
    snap = engine.step();
  }
  const safetyIface = snap.network.interfaces.find((i) => i.iface === 'lo0')!;
  const bridgeIface = snap.network.interfaces.find((i) => i.iface === 'vtnet0')!;

  assert.equal(snap.network.safetyPartitionDrops, 0, 'aps_safety must remain isolated with 0 drops');
  assert.ok(safetyIface.latencyMs < 0.8, `Expected lo0 safety latency < 0.8ms, got ${safetyIface.latencyMs}`);
  assert.ok(bridgeIface.partitionDrops > 0, 'Expected vtnet0 non-critical partition to drop packets under flood');
  assert.ok(bridgeIface.latencyMs > 5.0, `Expected elevated vtnet0 latency under flood, got ${bridgeIface.latencyMs}`);
});



