#!/usr/bin/env python3
"""QNX Sentinel — Deterministic 5-Channel Synthetic Industrial Plant Data Generator.

Generates coupled 100 Hz telemetry episodes for Normal (S0) and anomaly classes A1-A6
per PRD §8.3, with strict episode-level train/val/test separation (anti-leakage).
Writes binary scenario.bin files compatible with sentinel::ScenarioFileHeader and
sentinel::ScenarioDiskFrame, plus CSV metadata sidecars.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import pathlib
import struct
import zlib
from typing import Dict, List, Tuple

import numpy as np

SCENARIO_MAGIC = 0x5343454E  # "SCEN"
SCENARIO_VERSION = 1
RATE_HZ = 100
CHANNELS = 5
CHANNEL_NAMES = [
    "current_A",
    "vibration_rms_g",
    "bearing_temp_C",
    "speed_rpm",
    "pressure_kPa",
]

# Coupled nominal operating points and physical safety limits (PRD §8.3)
NOMINAL_SPEED_RPM = 1800.0
NOMINAL_CURRENT_A = 14.2
NOMINAL_VIB_G = 0.42
NOMINAL_TEMP_C = 58.0
NOMINAL_PRESSURE_KPA = 240.0


def generate_episode(
    kind: str,
    seed: int,
    duration_s: float = 40.0,
    onset_s: float = 12.0,
) -> Tuple[np.ndarray, np.ndarray, Dict[str, float]]:
    """Generate one deterministic 100 Hz 5-channel episode.

    Returns:
      frames: shape (N, 5) float32
      labels: shape (N,) int32 (0=normal, 1=anomalous)
      meta:   dict with onset_s, severity, and hard-limit crossing timestamp (if any)
    """
    rng = np.random.default_rng(seed)
    n = int(round(duration_s * RATE_HZ))
    t = np.arange(n, dtype=np.float64) / RATE_HZ

    # Smooth quasi-periodic operating load profile (cycle ~ 28-34 s)
    phase = rng.uniform(0.0, 2.0 * math.pi)
    period = rng.uniform(28.0, 34.0)
    load = 0.5 + 0.35 * np.sin(2.0 * math.pi * t / period + phase) + 0.1 * np.sin(
        2.0 * math.pi * t / (period * 0.41) + 0.5 * phase
    )
    load = np.clip(load, 0.15, 0.95)

    # First-order AR(1) colored sensor noise
    def ar1(sigma: float, phi: float = 0.85) -> np.ndarray:
        eps = rng.normal(0.0, sigma * math.sqrt(1.0 - phi * phi), size=n)
        out = np.empty(n, dtype=np.float64)
        acc = 0.0
        for i in range(n):
            acc = phi * acc + eps[i]
            out[i] = acc
        return out

    speed = NOMINAL_SPEED_RPM + 120.0 * (load - 0.5) + ar1(4.5, 0.80)
    current = NOMINAL_CURRENT_A + 3.8 * (load - 0.5) + 0.008 * (speed - NOMINAL_SPEED_RPM) + ar1(0.14, 0.78)
    pressure = NOMINAL_PRESSURE_KPA + 22.0 * (load - 0.5) + 0.035 * (speed - NOMINAL_SPEED_RPM) + ar1(1.2, 0.82)
    vib = NOMINAL_VIB_G + 0.09 * (load - 0.5) + 0.015 * (current - NOMINAL_CURRENT_A) + ar1(0.018, 0.70)
    temp = NOMINAL_TEMP_C + 5.5 * (load - 0.5) + ar1(0.18, 0.95)

    labels = np.zeros(n, dtype=np.int32)
    onset_idx = int(round(onset_s * RATE_HZ))
    elapsed = np.maximum(0.0, t - onset_s)

    if kind == "A1_vib_ramp":
        # Bearing wear: progressive vibration ramp + harmonic tremor
        mask = t >= onset_s
        labels[mask] = 1
        vib += 0.16 * elapsed + 0.08 * np.sin(2.0 * math.pi * 6.5 * elapsed) * (elapsed > 0)
        temp += 0.35 * elapsed
        current += 0.12 * elapsed
    elif kind == "A2_temp_drift":
        # Lubrication loss: thermal drift crossing 92 C hard limit
        mask = t >= onset_s
        labels[mask] = 1
        temp += 1.95 * elapsed + 0.04 * (elapsed ** 1.35)
        vib += 0.04 * elapsed
        current += 0.09 * elapsed
    elif kind == "A3_current_osc":
        # Rotor winding fault: sustained current oscillation + torque ripple
        mask = t >= onset_s
        labels[mask] = 1
        osc = np.sin(2.0 * math.pi * 2.4 * elapsed)
        env = np.minimum(1.0, elapsed / 4.0)
        current += (3.2 * env * osc) + 0.18 * elapsed
        vib += 0.32 * env * np.abs(osc)
        speed -= 45.0 * env * osc
    elif kind == "A4_pressure_drop":
        # Hydraulic leak: steady pressure drop toward 140 kPa low hard limit
        mask = t >= onset_s
        labels[mask] = 1
        pressure -= 4.8 * elapsed + 1.5 * np.sin(2.0 * math.pi * 1.1 * elapsed) * (elapsed > 0)
        speed += 18.0 * np.minimum(1.0, elapsed / 6.0)
        current -= 0.25 * np.minimum(1.0, elapsed / 5.0)
    elif kind == "A5_corr_break":
        # Unseen held-out test anomaly: sensor decoupling (pressure/speed & current/speed break)
        # Stays inside individual hard limits early while breaking cross-channel correlations.
        mask = t >= onset_s
        labels[mask] = 1
        env = np.minimum(1.0, elapsed / 2.5)
        decouple_wave = np.sin(2.0 * math.pi * 0.45 * elapsed)
        pressure -= 26.0 * env * decouple_wave
        current += 2.6 * env * (-decouple_wave)
        vib += 0.22 * env * np.sin(2.0 * math.pi * 3.1 * elapsed)
    elif kind == "A6_micro_bursts":
        # Unseen held-out test anomaly: intermittent cavitation / impeller micro-bursts
        mask = t >= onset_s
        labels[mask] = 1
        for b_start in np.arange(onset_s, duration_s - 1.0, 2.2):
            burst = np.exp(-0.5 * ((t - (b_start + 0.35)) / 0.14) ** 2)
            vib += 1.45 * burst
            pressure -= 28.0 * burst
            current += 3.1 * burst
    elif kind != "normal":
        raise ValueError(f"Unknown scenario kind: {kind}")

    frames = np.stack([current, vib, temp, speed, pressure], axis=1).astype(np.float32)

    # Compute first hard-limit crossing (3 consecutive frames) for lead-time evaluation
    hard_breach = (
        (frames[:, 0] > 28.0)
        | (frames[:, 1] > 4.5)
        | (frames[:, 2] > 92.0)
        | (frames[:, 3] > 2350.0)
        | (frames[:, 3] < 800.0)
        | (frames[:, 4] < 140.0)
        | (frames[:, 4] > 340.0)
    )
    consec = 0
    hard_limit_t_s = -1.0
    for i, b in enumerate(hard_breach):
        consec = consec + 1 if b else 0
        if consec >= 3:
            hard_limit_t_s = i / RATE_HZ
            break

    meta = {
        "kind": kind,
        "seed": seed,
        "duration_s": duration_s,
        "onset_s": onset_s if kind != "normal" else -1.0,
        "hard_limit_t_s": hard_limit_t_s,
        "n_frames": n,
    }
    return frames, labels, meta


def write_scenario_bin(path: pathlib.Path, frames: np.ndarray, seed: int) -> None:
    """Write binary scenario file matching sentinel::ScenarioFileHeader + ScenarioDiskFrame."""
    path.parent.mkdir(parents=True, exist_ok=True)
    n_frames = frames.shape[0]
    body = bytearray(n_frames * 24)
    for i in range(n_frames):
        t_ms = int(round(i * (1000.0 / RATE_HZ)))
        struct.pack_into(
            "<I5f",
            body,
            i * 24,
            t_ms,
            float(frames[i, 0]),
            float(frames[i, 1]),
            float(frames[i, 2]),
            float(frames[i, 3]),
            float(frames[i, 4]),
        )
    body_crc = zlib.crc32(body) & 0xFFFFFFFF
    hdr = struct.pack(
        "<8I",
        SCENARIO_MAGIC,
        SCENARIO_VERSION,
        seed & 0xFFFFFFFF,
        RATE_HZ,
        CHANNELS,
        n_frames,
        body_crc,
        0,
    )
    with path.open("wb") as f:
        f.write(hdr)
        f.write(body)


def write_labels_csv(path: pathlib.Path, frames: np.ndarray, labels: np.ndarray) -> None:
    with path.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["t_ms", *CHANNEL_NAMES, "is_anomaly"])
        for i in range(frames.shape[0]):
            w.writerow(
                [
                    int(round(i * (1000.0 / RATE_HZ))),
                    *(f"{float(frames[i, c]):.5f}" for c in range(CHANNELS)),
                    int(labels[i]),
                ]
            )


def build_dataset(out_dir: pathlib.Path, base_seed: int, duration_s: float) -> None:
    """Create full episode-separated train / val / test benchmark dataset (PRD §8.3)."""
    manifest: List[Dict[str, object]] = []

    splits = [
        # Training: NORMAL ONLY (strictly normal-only training, zero anomaly leakage)
        ("train", "normal", 20, 1000),
        # Validation: normal + A1..A4 for threshold theta & k-of-m tuning
        ("val", "normal", 8, 2000),
        ("val", "A1_vib_ramp", 6, 2100),
        ("val", "A2_temp_drift", 6, 2200),
        ("val", "A3_current_osc", 6, 2300),
        ("val", "A4_pressure_drop", 6, 2400),
        # Held-out test: fresh normal + A1..A4 + UNSEEN A5, A6
        ("test", "normal", 10, 3000),
        ("test", "A1_vib_ramp", 6, 3100),
        ("test", "A2_temp_drift", 6, 3200),
        ("test", "A3_current_osc", 6, 3300),
        ("test", "A4_pressure_drop", 6, 3400),
        ("test", "A5_corr_break", 8, 3500),
        ("test", "A6_micro_bursts", 8, 3600),
    ]

    for split, kind, count, seed_offset in splits:
        split_dir = out_dir / split
        split_dir.mkdir(parents=True, exist_ok=True)
        for idx in range(count):
            seed = base_seed + seed_offset + idx
            onset_s = 12.0 + (idx % 4) * 1.5
            frames, labels, meta = generate_episode(kind, seed=seed, duration_s=duration_s, onset_s=onset_s)
            stem = f"{kind}_{idx:02d}"
            bin_path = split_dir / f"{stem}.bin"
            csv_path = split_dir / f"{stem}.csv"
            write_scenario_bin(bin_path, frames, seed)
            write_labels_csv(csv_path, frames, labels)
            manifest.append(
                {
                    "split": split,
                    "bin": str(bin_path.relative_to(out_dir)),
                    "csv": str(csv_path.relative_to(out_dir)),
                    **meta,
                }
            )

    # Also emit canonical single demo scenarios for quick deployment onto QNX target
    demo_dir = out_dir / "demo"
    for name, kind, seed in [
        ("S0_nominal", "normal", base_seed + 9000),
        ("A1_vib_ramp", "A1_vib_ramp", base_seed + 9001),
        ("A2_temp_drift", "A2_temp_drift", base_seed + 9002),
        ("A5_corr_break", "A5_corr_break", base_seed + 9005),
    ]:
        frames, labels, meta = generate_episode(kind, seed=seed, duration_s=60.0, onset_s=15.0)
        write_scenario_bin(demo_dir / f"{name}.bin", frames, seed)
        write_labels_csv(demo_dir / f"{name}.csv", frames, labels)

    with (out_dir / "manifest.json").open("w") as f:
        json.dump({"base_seed": base_seed, "rate_hz": RATE_HZ, "episodes": manifest}, f, indent=2)

    print(f"[datagen] generated {len(manifest)} episodes + 4 demo scenarios in {out_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate QNX Sentinel binary telemetry scenarios.")
    parser.add_argument("--out", type=pathlib.Path, default=pathlib.Path("data"), help="Output dataset directory")
    parser.add_argument("--seed", type=int, default=42, help="Deterministic master seed")
    parser.add_argument("--duration", type=float, default=40.0, help="Episode duration in seconds")
    args = parser.parse_args()
    build_dataset(args.out, args.seed, args.duration)


if __name__ == "__main__":
    main()
