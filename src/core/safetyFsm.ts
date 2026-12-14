import type { Advisory, SafetyConfig, SafetyState, SensorFrame } from './types';
import { checkHardLimitBreach } from './scenario';

export const DEFAULT_SAFETY_CONFIG: SafetyConfig = {
  thetaAlert: 0.595,
  thetaClear: 0.52,
  kOfM_k: 4,
  kOfM_m: 5,
  clearConsecutive: 14,
  tAlertMs: 10_000,
  debounceHardLimit: 3,
  tSensorTimeoutMs: 250,
  tAiTimeoutMs: 650,
  nOkRecover: 6,
  crashLoopMaxRestarts: 3,
  crashLoopWindowMs: 15_000,
  deadManTimeoutMs: 200,
  bootValidFrames: 5,
};

export interface SafetyTransitionEvent {
  code: string;
  message: string;
  severity: 'info' | 'warn' | 'critical' | 'ok';
}

export function createInitialSafetyState(nowMs = 0, bootSafe = false): SafetyState {
  return {
    mode: bootSafe ? 'SAFE' : 'BOOT',
    aiHealth: 'OK',
    actuatorPct: bootSafe ? 0 : 100,
    bootedSafe: bootSafe,
    lastReason: bootSafe ? 'BOOT_AFTER_HAM_RESTART' : 'INIT_SELF_TEST',
    hardLimitStreak: 0,
    advisoryWindow: [],
    clearStreak: 0,
    alertEnteredAtMs: null,
    lastFrameAtMs: nowMs,
    lastAdvisoryAtMs: nowMs,
    consecutiveValidAfterLost: 0,
    bootFrameCount: 0,
    inRangeSinceMs: null,
    deadlineMisses: 0,
    loopJitterMs: 0.14,
    maxJitterMs: 0.14,
    safetyPulseAtMs: nowMs,
    plantDeadManTripped: bootSafe,
  };
}

/**
 * Evaluates a raw sensor frame on the isolated safety control thread (FIFO 50).
 * Never calls or depends on AI (PRD Principle P1, FR-4, FR-5).
 */
export function processSafetyFrame(
  state: SafetyState,
  frame: SensorFrame,
  cfg: SafetyConfig = DEFAULT_SAFETY_CONFIG,
): { next: SafetyState; events: SafetyTransitionEvent[] } {
  const next: SafetyState = { ...state, advisoryWindow: [...state.advisoryWindow] };
  const events: SafetyTransitionEvent[] = [];

  next.lastFrameAtMs = frame.t_ms;
  next.safetyPulseAtMs = frame.t_ms;

  const limitCheck = checkHardLimitBreach(frame.channels);

  if (limitCheck.breached) {
    next.hardLimitStreak += 1;
    next.inRangeSinceMs = null;

    if (next.hardLimitStreak >= cfg.debounceHardLimit && next.mode !== 'SAFE') {
      next.mode = 'SAFE';
      next.actuatorPct = 0;
      next.alertEnteredAtMs = null;
      next.lastReason = `HARD_LIMIT_BREACH (${limitCheck.detail})`;
      events.push({
        code: 'MODE_SAFE_HARD_LIMIT',
        message: `Hard limit breached for ${next.hardLimitStreak} frames (${limitCheck.detail}). Latched SAFE, actuator 0%.`,
        severity: 'critical',
      });
    }
  } else {
    next.hardLimitStreak = 0;
    if (next.inRangeSinceMs === null) {
      next.inRangeSinceMs = frame.t_ms;
    }
  }

  // BOOT -> NORMAL once self-test and N valid frames pass (unless booted into SAFE after HAM restart)
  if (next.mode === 'BOOT') {
    if (next.bootedSafe) {
      next.mode = 'SAFE';
      next.actuatorPct = 0;
      next.lastReason = 'BOOT_INTO_SAFE';
    } else if (!limitCheck.breached) {
      next.bootFrameCount += 1;
      if (next.bootFrameCount >= cfg.bootValidFrames) {
        next.mode = 'NORMAL';
        next.actuatorPct = 100;
        next.lastReason = 'BOOT_SELFTEST_OK';
        events.push({
          code: 'MODE_NORMAL',
          message: `Safety controller passed self-test (${next.bootFrameCount} valid frames). Mode -> NORMAL.`,
          severity: 'ok',
        });
      }
    }
  }

  // ALERT held > T_alert escalates monotonically to SAFE (PRD §9.6)
  if (next.mode === 'ALERT' && next.alertEnteredAtMs !== null) {
    if (frame.t_ms - next.alertEnteredAtMs >= cfg.tAlertMs) {
      next.mode = 'SAFE';
      next.actuatorPct = 0;
      next.lastReason = 'ALERT_HOLD_TIMEOUT';
      events.push({
        code: 'MODE_SAFE_ALERT_TIMEOUT',
        message: `ALERT sustained for ${(cfg.tAlertMs / 1000).toFixed(0)}s without clearing. Escalated to latched SAFE.`,
        severity: 'critical',
      });
    }
  }

  return { next, events };
}

/**
 * Evaluates an AI advisory on the low-priority advisory thread (FIFO 30).
 * Monotonic Safety Rule (FR-6 / Principle P2):
 *  - AI can escalate NORMAL -> ALERT (k-of-m >= thetaAlert).
 *  - AI can NEVER clear SAFE or lower a hard-limit protection.
 *  - Only hysteresis clearing (ALERT -> NORMAL) is allowed when score < thetaClear for n consecutive advisories.
 */
export function processSafetyAdvisory(
  state: SafetyState,
  advisory: Advisory,
  nowMs: number,
  cfg: SafetyConfig = DEFAULT_SAFETY_CONFIG,
): { next: SafetyState; events: SafetyTransitionEvent[]; isFirstValidAfterLost: boolean; reachedFullOk: boolean } {
  const next: SafetyState = { ...state, advisoryWindow: [...state.advisoryWindow] };
  const events: SafetyTransitionEvent[] = [];
  let isFirstValidAfterLost = false;
  let reachedFullOk = false;

  if (!advisory.valid) {
    return { next, events, isFirstValidAfterLost, reachedFullOk };
  }

  next.lastAdvisoryAtMs = nowMs;

  // Recovering ai_health from LOST -> OK requires n_ok consecutive valid advisories (T4 -> T5)
  if (next.aiHealth === 'LOST') {
    if (next.consecutiveValidAfterLost === 0) {
      isFirstValidAfterLost = true;
    }
    next.consecutiveValidAfterLost += 1;
    if (next.consecutiveValidAfterLost >= cfg.nOkRecover) {
      next.aiHealth = 'OK';
      reachedFullOk = true;
      events.push({
        code: 'AI_HEALTH_OK',
        message: `${cfg.nOkRecover} consecutive valid advisories accepted. ai_health -> OK.`,
        severity: 'ok',
      });
    }
  }

  // SAFE is strictly latched; AI can NEVER exit SAFE (FR-6)
  if (next.mode === 'SAFE' || next.mode === 'BOOT') {
    return { next, events, isFirstValidAfterLost, reachedFullOk };
  }

  const aboveAlert = advisory.score >= cfg.thetaAlert;
  next.advisoryWindow.push(aboveAlert);
  if (next.advisoryWindow.length > cfg.kOfM_m) {
    next.advisoryWindow.shift();
  }

  const hits = next.advisoryWindow.filter(Boolean).length;

  if (next.mode === 'NORMAL' && hits >= cfg.kOfM_k) {
    next.mode = 'ALERT';
    next.actuatorPct = 50;
    next.alertEnteredAtMs = nowMs;
    next.clearStreak = 0;
    next.lastReason = `AI_ADVISORY_K_OF_M (${hits}/${cfg.kOfM_m}, score=${advisory.score.toFixed(3)})`;
    events.push({
      code: 'MODE_ALERT',
      message: `AI score ${advisory.score.toFixed(3)} >= θ (${cfg.thetaAlert}) in ${hits}/${cfg.kOfM_m} windows. Mode -> ALERT, actuator derated 50%.`,
      severity: 'warn',
    });
  } else if (next.mode === 'ALERT') {
    if (advisory.score < cfg.thetaClear) {
      next.clearStreak += 1;
      if (next.clearStreak >= cfg.clearConsecutive) {
        next.mode = 'NORMAL';
        next.actuatorPct = 100;
        next.alertEnteredAtMs = null;
        next.clearStreak = 0;
        next.advisoryWindow = [];
        next.lastReason = 'AI_ADVISORY_HYSTERESIS_CLEAR';
        events.push({
          code: 'MODE_NORMAL_CLEAR',
          message: `Score below θ_clear (${cfg.thetaClear}) for ${cfg.clearConsecutive} windows. Mode -> NORMAL, actuator 100%.`,
          severity: 'ok',
        });
      }
    } else {
      next.clearStreak = 0;
    }
  }

  return { next, events, isFirstValidAfterLost, reachedFullOk };
}

/**
 * Checks independent safety timeouts (dual liveness Principle P3).
 * Changing ai_health NEVER changes safety mode by itself.
 */
export function checkSafetyTimeouts(
  state: SafetyState,
  nowMs: number,
  cfg: SafetyConfig = DEFAULT_SAFETY_CONFIG,
): { next: SafetyState; events: SafetyTransitionEvent[] } {
  const next: SafetyState = { ...state, advisoryWindow: [...state.advisoryWindow] };
  const events: SafetyTransitionEvent[] = [];

  // AI advisory timeout -> ai_health = LOST (mode untouched!)
  if (next.aiHealth === 'OK' && nowMs - next.lastAdvisoryAtMs > cfg.tAiTimeoutMs) {
    next.aiHealth = 'LOST';
    next.consecutiveValidAfterLost = 0;
    events.push({
      code: 'AI_ADVISORY_TIMEOUT',
      message: `No valid advisory for >${cfg.tAiTimeoutMs}ms. ai_health -> LOST (safety mode unchanged, rules-only active).`,
      severity: 'warn',
    });
  }

  // Feeder / sensor silence -> SAFE
  if (next.mode !== 'SAFE' && next.mode !== 'BOOT' && nowMs - next.lastFrameAtMs > cfg.tSensorTimeoutMs) {
    next.mode = 'SAFE';
    next.actuatorPct = 0;
    next.lastReason = 'SENSOR_FRAME_TIMEOUT';
    events.push({
      code: 'MODE_SAFE_SENSOR_TIMEOUT',
      message: `No sensor frame received for >${cfg.tSensorTimeoutMs}ms. Mode -> SAFE, actuator 0%.`,
      severity: 'critical',
    });
  }

  return { next, events };
}

/**
 * Operator RESET command (FR-5, §9.6): ONLY path out of latched SAFE,
 * and only allowed when all channels are currently within hard limits.
 */
export function applyOperatorReset(
  state: SafetyState,
  latestFrame: SensorFrame | null,
): { next: SafetyState; accepted: boolean; event: SafetyTransitionEvent } {
  if (state.mode !== 'SAFE') {
    return {
      next: state,
      accepted: false,
      event: {
        code: 'RESET_IGNORED',
        message: `Operator RESET ignored: system is in ${state.mode} (not SAFE).`,
        severity: 'info',
      },
    };
  }

  if (latestFrame) {
    const check = checkHardLimitBreach(latestFrame.channels);
    if (check.breached) {
      return {
        next: state,
        accepted: false,
        event: {
          code: 'RESET_REJECTED_OUT_OF_RANGE',
          message: `Operator RESET rejected: channel still breaching hard limit (${check.detail}).`,
          severity: 'warn',
        },
      };
    }
  }

  const next: SafetyState = {
    ...state,
    mode: 'NORMAL',
    actuatorPct: 100,
    bootedSafe: false,
    hardLimitStreak: 0,
    advisoryWindow: [],
    clearStreak: 0,
    alertEnteredAtMs: null,
    plantDeadManTripped: false,
    lastReason: 'OPERATOR_RESET_ACCEPTED',
  };

  return {
    next,
    accepted: true,
    event: {
      code: 'OPERATOR_RESET_OK',
      message: 'Operator RESET accepted (all channels nominal). Mode -> NORMAL, actuator 100%.',
      severity: 'ok',
    },
  };
}
