import type { AiHealth, SafetyMode } from './types';

export type AudioAlertKind = 'warning' | 'critical' | 'confirm';

export interface AlertMonitorSnapshot {
  mode: SafetyMode;
  aiHealth: AiHealth;
  latestFaultSeq: number;
}

/**
 * Pure transition detector: determines whether a chime should sound when the
 * safety state drops below Nominal or a new fault event is injected.
 */
export function detectAudioAlertTrigger(
  prev: AlertMonitorSnapshot,
  next: AlertMonitorSnapshot,
): AudioAlertKind | null {
  // 1. Explicit fault injection or transition into latched SAFE -> critical chime
  if (next.latestFaultSeq > prev.latestFaultSeq) {
    return 'critical';
  }
  if (next.mode === 'SAFE' && prev.mode !== 'SAFE') {
    return 'critical';
  }

  // 2. Drop from Nominal/Boot into ALERT, or AI health degradation -> warning chime
  if (next.mode === 'ALERT' && (prev.mode === 'NORMAL' || prev.mode === 'BOOT')) {
    return 'warning';
  }
  if (next.aiHealth !== 'OK' && prev.aiHealth === 'OK') {
    return 'warning';
  }

  return null;
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

export function unlockAudioContext(): void {
  const ctx = getAudioContext();
  if (ctx && ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }
}

/**
 * Plays a short, crisp industrial instrumentation chime via Web Audio API.
 * Gracefully no-ops in headless/non-browser environments.
 */
export function playAlertChime(kind: AudioAlertKind): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }

  try {
    const now = ctx.currentTime;
    const notes: Array<{ freq: number; start: number; dur: number; gain: number; type: OscillatorType }> =
      kind === 'critical'
        ? [
            { freq: 880, start: 0.0, dur: 0.1, gain: 0.11, type: 'triangle' },
            { freq: 659.25, start: 0.12, dur: 0.1, gain: 0.11, type: 'triangle' },
            { freq: 880, start: 0.24, dur: 0.14, gain: 0.12, type: 'triangle' },
          ]
        : kind === 'warning'
          ? [
              { freq: 739.99, start: 0.0, dur: 0.1, gain: 0.09, type: 'sine' },
              { freq: 587.33, start: 0.12, dur: 0.13, gain: 0.08, type: 'sine' },
            ]
          : [{ freq: 587.33, start: 0.0, dur: 0.08, gain: 0.05, type: 'sine' }];

    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = n.type;
      osc.frequency.setValueAtTime(n.freq, now + n.start);

      gain.gain.setValueAtTime(0.0001, now + n.start);
      gain.gain.linearRampToValueAtTime(n.gain, now + n.start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    }
    return true;
  } catch {
    return false;
  }
}
