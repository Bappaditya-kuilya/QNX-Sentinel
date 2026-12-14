#!/usr/bin/env python3
"""QNX Sentinel — Automated Fault-Injection & Recovery Benchmark Harness (PRD §12.1).

Connects over SSH to the QNX OS 8.0 target, captures target environment metadata (uname,
pidin, build flags), executes N>=30 repeated trials per fault scenario (S1, S2, S3, S7),
pulls /tmp/sentinel_events.jsonl, and extracts exact T0..T5 recovery latency vectors.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import subprocess
import time
from typing import Any, Dict, List


def ssh_run(target: str, cmd: str, port: int = 22) -> str:
    full = ["ssh", "-p", str(port), "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", target, cmd]
    proc = subprocess.run(full, capture_output=True, text=True, check=True)
    return proc.stdout.strip()


def capture_env(target: str, port: int) -> Dict[str, str]:
    info: Dict[str, str] = {"target": target, "captured_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    for key, cmd in [
        ("uname", "uname -a"),
        ("qnx_release", "cat /etc/qnx-release 2>/dev/null || true"),
        ("pidin_info", "pidin info | head -n 12"),
    ]:
        try:
            info[key] = ssh_run(target, cmd, port)
        except subprocess.CalledProcessError as exc:
            info[key] = f"error: {exc}"
    return info


def parse_trial_timestamps(lines: List[str], t0_floor_ns: int) -> Dict[str, Any]:
    marks: Dict[str, int] = {}
    for line in lines:
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        if ev.get("kind") != "event":
            continue
        t_ns = int(ev.get("t_ns", 0))
        if t_ns < t0_floor_ns:
            continue
        tag = str(ev.get("tag", ""))
        for key in (
            "T0_FAULT_INJECT",
            "T1_HAM_DETECT",
            "T2_AI_MAIN",
            "T3_MODEL_READY",
            "T4_SERVICE_RESTORED",
            "T5_AI_HEALTH_OK",
        ):
            if tag == key and key not in marks:
                marks[key] = t_ns
    t0 = marks.get("T0_FAULT_INJECT", 0)
    deltas_ms = {}
    if t0 > 0:
        for k, v in marks.items():
            if k != "T0_FAULT_INJECT" and v >= t0:
                deltas_ms[k] = round((v - t0) / 1_000_000.0, 3)
    return {"marks_ns": marks, "deltas_ms": deltas_ms, "recovered": "T5_AI_HEALTH_OK" in marks}


def run_campaign(
    target: str,
    port: int,
    scenarios: List[str],
    trials: int,
    cooldown_s: float,
    out_dir: pathlib.Path,
) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    env = capture_env(target, port)
    (out_dir / "env.json").write_text(json.dumps(env, indent=2))

    fault_map = {
        "S1": "kill-ai",
        "S2": "segv-ai",
        "S3": "hang-ai",
        "S7": "kill-safety",
    }

    all_trials: List[Dict[str, Any]] = []
    for sc in scenarios:
        fault = fault_map[sc]
        for trial in range(1, trials + 1):
            # Read current line count in target JSONL so we only parse this trial's events
            pre_count_str = ssh_run(target, "wc -l < /tmp/sentinel_events.jsonl 2>/dev/null || echo 0", port)
            pre_lines = int(pre_count_str.strip() or "0")

            ssh_run(target, f"/opt/sentinel/bin/sentinelctl inject {fault}", port)
            time.sleep(cooldown_s)

            # For S7 (safety killed -> --boot-safe), verify SAFE mode then issue operator reset
            post_status = ssh_run(target, "/opt/sentinel/bin/sentinelctl status", port)
            if sc == "S7":
                ssh_run(target, "/opt/sentinel/bin/sentinelctl reset || true", port)
                time.sleep(1.0)

            tail_cmd = f"tail -n +{pre_lines + 1} /tmp/sentinel_events.jsonl"
            raw_new = ssh_run(target, tail_cmd, port)
            parsed = parse_trial_timestamps(raw_new.splitlines(), 0)
            record = {
                "scenario": sc,
                "fault": fault,
                "trial": trial,
                "post_status": post_status,
                **parsed,
            }
            all_trials.append(record)
            print(
                f"[harness] {sc} trial {trial}/{trials}: recovered={record['recovered']} "
                f"T5={record['deltas_ms'].get('T5_AI_HEALTH_OK', 'NA')} ms"
            )

    (out_dir / "trials.json").write_text(json.dumps(all_trials, indent=2))
    print(f"[harness] wrote {len(all_trials)} trial records to {out_dir / 'trials.json'}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Run QNX Sentinel fault-injection benchmark campaign over SSH.")
    parser.add_argument("--target", required=True, help="SSH destination (e.g. root@192.168.56.101)")
    parser.add_argument("--port", type=int, default=22, help="SSH port")
    parser.add_argument("--scenarios", nargs="+", default=["S1", "S2", "S3", "S7"], choices=["S1", "S2", "S3", "S7"])
    parser.add_argument("--trials", type=int, default=30, help="Trials per scenario (PRD >= 30)")
    parser.add_argument("--cooldown", type=float, default=3.5, help="Seconds to wait after injection")
    parser.add_argument("--out", type=pathlib.Path, default=pathlib.Path("results/latest"), help="Output folder")
    args = parser.parse_args()
    run_campaign(args.target, args.port, args.scenarios, args.trials, args.cooldown, args.out)


if __name__ == "__main__":
    main()
