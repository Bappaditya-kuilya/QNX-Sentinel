# QNX Sentinel — Native QNX OS 8.0 Codebase

Predictive failure detection and autonomous recovery for QNX OS 8.0, built with a strict separation between the real-time safety core (`sentinel-safety`, `SCHED_FIFO` 50), the untrusted Isolation Forest anomaly worker (`sentinel-ai`, `SCHED_RR` 20), and QNX High Availability Manager (`ham` / `libham`).

## Repository Layout

- `core/` — Portable C++17 library (`crc32`, wire `protocol`, 33-feature `features`, flat binary `iforest`, zero-heap `safety_fsm`, `config`) + host unit & monotonicity tests (`core/tests/test_core.cpp`).
- `qnx/` — Native QNX OS 8.0 platform layer (`CLOCK_MONOTONIC`, `/dev/shmem` rings, Neutrino named channels, `TimerTimeout`, `procmgr_ability`, `<ha/ham.h>` `HamClient`).
- `apps/` — 9 QNX target binaries:
  - `sentinel-init`: provisions `/dev/shmem` rings & permissions.
  - `sentinel-safety`: deterministic 100 Hz safety monitor (FIFO 50 ctl, FIFO 30 advisory, `--boot-safe`, `mlockall`).
  - `sentinel-ai`: untrusted Isolation Forest inference worker with read-only SHM mapping & progress `ham_heartbeat()`.
  - `sentinel-feeder`: 100 Hz binary `scenario.bin` player.
  - `sentinel-plant`: simulated actuator with autonomous 50 ms dead-man timer.
  - `sentinel-bridge`: read-only one-way TCP JSONL telemetry server (port 9100).
  - `sentinel-hamcfg`: registers HAM entities, `CONDABNORMALDEATH`, `CONDHBEATMISSEDHIGH`, `ham_action_execute`, and `ham_action_restart`.
  - `sentinel-mark`: HAM action helper stamping `T1_HAM_DETECT` on `CLOCK_MONOTONIC`.
  - `sentinelctl`: operator CLI (`status`, `reset`, and `-DSENTINEL_FAULT_INJECTION`-gated `inject`).
- `host/` — Python 3.11 data generator (`datagen.py`), normal-only Isolation Forest trainer & binary exporter (`train.py`), SSH benchmark harness (`harness.py`), statistical report & waterfall plotter (`report.py`), and one-way WebSocket relay (`bridge_ws.py`).
- `config/safety.conf` — Tunable safety FSM thresholds.
- `scripts/` — `check_env.sh`, `mkimage.sh`, `deploy.sh`, `demo.sh`.

## Quickstart

### 1. Host Verification (no QNX SDP required)

```bash
cd qnx-sentinel
make test-host
make check-apps-host FAULT_INJECTION=1
```

### 2. Generate Scenarios & Train Normal-Only Model (Python 3.11)

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r host/requirements.txt
python3 host/datagen.py --out data --seed 42
python3 host/train.py --data data --out models --trees 50 --max-samples 256
```

### 3. Cross-Compile for QNX OS 8.0 (on your SDP 8.0 host)

Following the QNX SDP 8.0 Quickstart workflow:

```bash
source ~/qnx800/qnxsdp-env.sh
./scripts/check_env.sh

# Release build (fault injection compiled out):
make target ARCH=x86_64 FAULT_INJECTION=0

# Dev/Benchmark build (enables sentinelctl inject & SIGUSR1/SIGUSR2 test hooks):
make target ARCH=x86_64 FAULT_INJECTION=1
# Or for Raspberry Pi 4 (ARM64):
make target ARCH=aarch64le FAULT_INJECTION=1
```

### 4. Deploy & Run on QNX Target (QEMU or Raspberry Pi 4)

```bash
./scripts/deploy.sh root@<QNX_TARGET_IP> 22 x86_64
./scripts/demo.sh root@<QNX_TARGET_IP> 22 /opt/sentinel/data/A2_temp_drift.bin
```

### 5. Run Full N=30 Recovery Benchmark & Generate Report

```bash
python3 host/harness.py --target root@<QNX_TARGET_IP> --trials 30 --out results/run01
python3 host/report.py --in-dir results/run01
```

## Licence & Claims Hygiene

- **Never commit QNX SDP headers, libraries, boot images (`*.img`/`*.ifs`), or licence keys.** Only this repository's original source code and scripts belong in version control.
- All latency and recovery numbers (`T0..T5`, jitter, deadline misses) must come exclusively from empirical QNX target logs captured by `host/harness.py` and summarized by `host/report.py`.
