import type {
  AiHealth,
  NetworkHealthState,
  NetworkPartitionMetric,
  NetworkTelemetryState,
  SafetyMode,
} from './types';

const MAX_LATENCY_HISTORY = 48;

interface InterfaceSpec {
  iface: string;
  role: string;
  partition: string;
  budgetPct: number;
  isSafetyCritical: boolean;
  baseLatencyMs: number;
  baseJitterMs: number;
  pktsPerTick: number;
}

const INTERFACE_LAYOUT: InterfaceSpec[] = [
  {
    iface: 'lo0',
    role: 'Safety IPC & Plant Pulse',
    partition: 'aps_safety',
    budgetPct: 55,
    isSafetyCritical: true,
    baseLatencyMs: 0.14,
    baseJitterMs: 0.04,
    pktsPerTick: 12,
  },
  {
    iface: 'vlan10',
    role: 'Sensor Feeder Bus',
    partition: 'aps_feeder',
    budgetPct: 15,
    isSafetyCritical: false,
    baseLatencyMs: 0.62,
    baseJitterMs: 0.14,
    pktsPerTick: 20,
  },
  {
    iface: 'vtnet0',
    role: 'Host Telemetry Bridge',
    partition: 'aps_bridge',
    budgetPct: 10,
    isSafetyCritical: false,
    baseLatencyMs: 1.85,
    baseJitterMs: 0.35,
    pktsPerTick: 16,
  },
  {
    iface: 'vlan20',
    role: 'AI / SSH Control Plane',
    partition: 'aps_ai_mgmt',
    budgetPct: 20,
    isSafetyCritical: false,
    baseLatencyMs: 1.28,
    baseJitterMs: 0.28,
    pktsPerTick: 9,
  },
];

export function classifyNetworkStatus(
  latencyMs: number,
  recentDrops: number,
  isSafetyCritical: boolean,
): NetworkHealthState {
  if (recentDrops > 0 || latencyMs >= (isSafetyCritical ? 2.0 : 12.0)) {
    return 'DROPPING';
  }
  if (latencyMs >= (isSafetyCritical ? 0.8 : 4.5)) {
    return 'CONGESTED';
  }
  return 'NOMINAL';
}

export function createInitialNetworkTelemetry(): NetworkTelemetryState {
  const interfaces: NetworkPartitionMetric[] = INTERFACE_LAYOUT.map((spec) => ({
    iface: spec.iface,
    role: spec.role,
    partition: spec.partition,
    budgetPct: spec.budgetPct,
    isSafetyCritical: spec.isSafetyCritical,
    rxPackets: spec.pktsPerTick * 10,
    txPackets: spec.pktsPerTick * 10,
    rxErrors: 0,
    txErrors: 0,
    partitionDrops: 0,
    dropRatePct: 0,
    latencyMs: spec.baseLatencyMs,
    jitterMs: spec.baseJitterMs,
    latencyHistory: [spec.baseLatencyMs],
    status: 'NOMINAL',
  }));

  return {
    interfaces,
    totalPartitionDrops: 0,
    totalPacketErrors: 0,
    peakLatencyMs: 1.85,
    maxJitterMs: 0.35,
    safetyPartitionDrops: 0,
    floodStressActive: false,
  };
}

export interface NetworkStepInput {
  safetyMode: SafetyMode;
  aiHealth: AiHealth;
  aiRunning: boolean;
  rng: () => number;
}

export function stepNetworkTelemetry(
  prev: NetworkTelemetryState,
  input: NetworkStepInput,
): {
  next: NetworkTelemetryState;
  dropAlerts: Array<{ iface: string; partition: string; drops: number; latencyMs: number }>;
} {
  const { safetyMode, aiHealth, aiRunning, rng } = input;
  const dropAlerts: Array<{ iface: string; partition: string; drops: number; latencyMs: number }> = [];

  const interfaces: NetworkPartitionMetric[] = prev.interfaces.map((item, idx) => {
    const spec = INTERFACE_LAYOUT[idx];

    const floodMultiplier =
      prev.floodStressActive && !spec.isSafetyCritical
        ? spec.iface === 'vtnet0'
          ? 7.5
          : spec.iface === 'vlan20'
            ? 4.2
            : 2.1
        : 1.0;

    const rxDelta = Math.max(1, Math.round(spec.pktsPerTick * floodMultiplier + (rng() - 0.5) * 3));
    const txDelta = Math.max(
      1,
      Math.round(
        spec.pktsPerTick * (spec.iface === 'vlan20' && !aiRunning ? 0.25 : 1) * (prev.floodStressActive && spec.iface === 'vtnet0' ? 4.0 : 1) +
          (rng() - 0.5) * 3,
      ),
    );

    const rxPackets = item.rxPackets + rxDelta;
    const txPackets = item.txPackets + txDelta;

    // QNX Adaptive Partitioning (APS) guarantees lo0 (aps_safety, 55% budget) stays isolated with 0 drops.
    let dropDelta = 0;
    let rxErrDelta = 0;
    let txErrDelta = 0;

    if (!spec.isSafetyCritical) {
      if (prev.floodStressActive) {
        if (spec.iface === 'vtnet0') {
          dropDelta = rng() < 0.72 ? 2 + Math.floor(rng() * 5) : 1;
          if (rng() < 0.22) rxErrDelta = 1;
        } else if (spec.iface === 'vlan20') {
          dropDelta = rng() < 0.42 ? 1 + Math.floor(rng() * 2) : 0;
          if (rng() < 0.1) txErrDelta = 1;
        } else if (spec.iface === 'vlan10') {
          dropDelta = rng() < 0.15 ? 1 : 0;
        }
      } else if (aiHealth !== 'OK' && spec.iface === 'vtnet0' && rng() < 0.04) {
        dropDelta = 1;
      } else if (safetyMode === 'ALERT' && spec.iface === 'vtnet0' && rng() < 0.02) {
        rxErrDelta = 1;
      }
    }

    const partitionDrops = item.partitionDrops + dropDelta;
    const rxErrors = item.rxErrors + rxErrDelta;
    const txErrors = item.txErrors + txErrDelta;

    const totalTraffic = Math.max(1, rxPackets + txPackets);
    const dropRatePct = Number(((partitionDrops / totalTraffic) * 100).toFixed(2));

    // Target latency responds smoothly to APS congestion while keeping safety partition deterministic
    const targetLatency = spec.isSafetyCritical
      ? spec.baseLatencyMs + (prev.floodStressActive ? 0.05 : 0) + (rng() - 0.5) * 0.04
      : spec.baseLatencyMs * (prev.floodStressActive ? (spec.iface === 'vtnet0' ? 9.2 : spec.iface === 'vlan20' ? 4.8 : 2.6) : 1) +
        (rng() - 0.5) * (prev.floodStressActive ? 1.8 : 0.22);

    const alpha = prev.floodStressActive ? 0.26 : 0.18;
    const latencyMs = Number(Math.max(0.05, item.latencyMs + (targetLatency - item.latencyMs) * alpha).toFixed(2));

    const targetJitter = spec.isSafetyCritical
      ? spec.baseJitterMs + rng() * 0.03
      : spec.baseJitterMs * (prev.floodStressActive ? (spec.iface === 'vtnet0' ? 6.5 : 3.2) : 1) + rng() * 0.12;
    const jitterMs = Number(Math.max(0.01, item.jitterMs * 0.75 + targetJitter * 0.25).toFixed(2));

    const status = classifyNetworkStatus(latencyMs, dropDelta, spec.isSafetyCritical);
    if (item.status !== 'DROPPING' && status === 'DROPPING') {
      dropAlerts.push({ iface: spec.iface, partition: spec.partition, drops: partitionDrops, latencyMs });
    }

    const latencyHistory = [...item.latencyHistory, latencyMs];
    if (latencyHistory.length > MAX_LATENCY_HISTORY) {
      latencyHistory.shift();
    }

    return {
      ...item,
      rxPackets,
      txPackets,
      rxErrors,
      txErrors,
      partitionDrops,
      dropRatePct,
      latencyMs,
      jitterMs,
      latencyHistory,
      status,
    };
  });

  const totalPartitionDrops = interfaces.reduce((acc, i) => acc + i.partitionDrops, 0);
  const totalPacketErrors = interfaces.reduce((acc, i) => acc + i.rxErrors + i.txErrors, 0);
  const peakLatencyMs = Number(Math.max(...interfaces.map((i) => i.latencyMs)).toFixed(2));
  const maxJitterMs = Number(Math.max(prev.maxJitterMs, ...interfaces.map((i) => i.jitterMs)).toFixed(2));
  const safetyPartitionDrops = interfaces
    .filter((i) => i.isSafetyCritical)
    .reduce((acc, i) => acc + i.partitionDrops, 0);

  return {
    next: {
      ...prev,
      interfaces,
      totalPartitionDrops,
      totalPacketErrors,
      peakLatencyMs,
      maxJitterMs,
      safetyPartitionDrops,
    },
    dropAlerts,
  };
}

export function injectPartitionDropBurst(
  prev: NetworkTelemetryState,
  ifaceIndex: number,
  dropCount = 6,
  errorCount = 1,
): NetworkTelemetryState {
  const safeIdx = Math.max(0, Math.min(prev.interfaces.length - 1, ifaceIndex));
  const interfaces = prev.interfaces.map((item, idx) => {
    if (idx !== safeIdx) return item;
    const partitionDrops = item.partitionDrops + dropCount;
    const rxErrors = item.rxErrors + errorCount;
    const totalTraffic = Math.max(1, item.rxPackets + item.txPackets);
    const latencyMs = Number((item.latencyMs + (item.isSafetyCritical ? 0.45 : 7.5)).toFixed(2));
    const latencyHistory = [...item.latencyHistory, latencyMs];
    if (latencyHistory.length > MAX_LATENCY_HISTORY) latencyHistory.shift();
    return {
      ...item,
      rxErrors,
      partitionDrops,
      dropRatePct: Number(((partitionDrops / totalTraffic) * 100).toFixed(2)),
      latencyMs,
      latencyHistory,
      status: classifyNetworkStatus(latencyMs, dropCount, item.isSafetyCritical),
    };
  });

  return {
    ...prev,
    interfaces,
    totalPartitionDrops: interfaces.reduce((acc, i) => acc + i.partitionDrops, 0),
    totalPacketErrors: interfaces.reduce((acc, i) => acc + i.rxErrors + i.txErrors, 0),
    peakLatencyMs: Number(Math.max(...interfaces.map((i) => i.latencyMs)).toFixed(2)),
    safetyPartitionDrops: interfaces
      .filter((i) => i.isSafetyCritical)
      .reduce((acc, i) => acc + i.partitionDrops, 0),
  };
}

export function resetNetworkTelemetryCounters(prev: NetworkTelemetryState): NetworkTelemetryState {
  const interfaces = prev.interfaces.map((item, idx) => {
    const spec = INTERFACE_LAYOUT[idx];
    return {
      ...item,
      rxErrors: 0,
      txErrors: 0,
      partitionDrops: 0,
      dropRatePct: 0,
      status: classifyNetworkStatus(item.latencyMs, 0, spec.isSafetyCritical),
    };
  });

  return {
    ...prev,
    interfaces,
    totalPartitionDrops: 0,
    totalPacketErrors: 0,
    safetyPartitionDrops: 0,
    maxJitterMs: Number(Math.max(...interfaces.map((i) => i.jitterMs)).toFixed(2)),
  };
}
