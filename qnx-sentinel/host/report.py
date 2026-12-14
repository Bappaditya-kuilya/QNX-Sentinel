#!/usr/bin/env python3
"""QNX Sentinel — Statistical Report & T0..T5 Recovery Waterfall Generator (PRD §12.1).

Reads trials.json + env.json produced by host/harness.py and emits:
  - summary.csv
  - report.md (p50, p95, max, mean +/- sd, Wilson 95% CI on recovery rate)
  - waterfall.png (stacked T0..T5 recovery latency breakdown per scenario)
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import pathlib
from typing import Dict, List, Tuple

import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402


def wilson_ci(successes: int, total: int, z: float = 1.959963984540054) -> Tuple[float, float]:
    if total == 0:
        return 0.0, 0.0
    p = successes / total
    denom = 1.0 + (z * z) / total
    center = (p + (z * z) / (2.0 * total)) / denom
    half = (z / denom) * math.sqrt((p * (1.0 - p) / total) + (z * z) / (4.0 * total * total))
    return max(0.0, center - half), min(1.0, center + half)


def summarize(vals: List[float]) -> Dict[str, float]:
    if not vals:
        return {"p50": 0.0, "p95": 0.0, "max": 0.0, "mean": 0.0, "sd": 0.0}
    arr = np.asarray(vals, dtype=np.float64)
    return {
        "p50": float(np.percentile(arr, 50)),
        "p95": float(np.percentile(arr, 95)),
        "max": float(np.max(arr)),
        "mean": float(np.mean(arr)),
        "sd": float(np.std(arr, ddof=1)) if len(arr) > 1 else 0.0,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate QNX Sentinel statistical report and plots.")
    parser.add_argument("--in-dir", type=pathlib.Path, required=True, help="Directory with trials.json & env.json")
    args = parser.parse_args()

    trials = json.loads((args.in_dir / "trials.json").read_text())
    env = json.loads((args.in_dir / "env.json").read_text()) if (args.in_dir / "env.json").exists() else {}

    by_sc: Dict[str, List[dict]] = {}
    for row in trials:
        by_sc.setdefault(row["scenario"], []).append(row)

    rows_out: List[Dict[str, object]] = []
    md_lines = [
        "# QNX Sentinel — Empirical Recovery Benchmark Report",
        "",
        f"- Target: `{env.get('target', 'unknown')}`",
        f"- Captured UTC: `{env.get('captured_utc', 'unknown')}`",
        f"- QNX `uname -a`: `{env.get('uname', 'unknown')}`",
        "",
        "| Scenario | Trials | Recovery Rate (Wilson 95% CI) | T1 Detect p50 (ms) | T5 Recovery p50 (ms) | T5 p95 (ms) | T5 Max (ms) | Mean ± SD (ms) |",
        "|---|---:|---|---:|---:|---:|---:|---|",
    ]

    stage_keys = ["T1_HAM_DETECT", "T2_AI_MAIN", "T3_MODEL_READY", "T4_SERVICE_RESTORED", "T5_AI_HEALTH_OK"]
    plot_scenarios: List[str] = []
    plot_medians: Dict[str, List[float]] = {k: [] for k in stage_keys}

    for sc, items in sorted(by_sc.items()):
        n = len(items)
        ok = sum(1 for x in items if x.get("recovered"))
        lo, hi = wilson_ci(ok, n)
        t1_vals = [float(x["deltas_ms"]["T1_HAM_DETECT"]) for x in items if "T1_HAM_DETECT" in x.get("deltas_ms", {})]
        t5_vals = [float(x["deltas_ms"]["T5_AI_HEALTH_OK"]) for x in items if "T5_AI_HEALTH_OK" in x.get("deltas_ms", {})]
        s1 = summarize(t1_vals)
        s5 = summarize(t5_vals)

        rows_out.append(
            {
                "scenario": sc,
                "n": n,
                "recovered": ok,
                "ci_low": round(lo, 4),
                "ci_high": round(hi, 4),
                "t1_p50_ms": round(s1["p50"], 2),
                "t5_p50_ms": round(s5["p50"], 2),
                "t5_p95_ms": round(s5["p95"], 2),
                "t5_max_ms": round(s5["max"], 2),
                "t5_mean_ms": round(s5["mean"], 2),
                "t5_sd_ms": round(s5["sd"], 2),
            }
        )
        md_lines.append(
            f"| {sc} | {n} | {ok}/{n} ({100*ok/n:.1f}%, [{100*lo:.1f}%, {100*hi:.1f}%]) | "
            f"{s1['p50']:.2f} | {s5['p50']:.2f} | {s5['p95']:.2f} | {s5['max']:.2f} | "
            f"{s5['mean']:.2f} ± {s5['sd']:.2f} |"
        )

        plot_scenarios.append(sc)
        for k in stage_keys:
            vals = [float(x["deltas_ms"][k]) for x in items if k in x.get("deltas_ms", {})]
            plot_medians[k].append(summarize(vals)["p50"])

    # Write CSV
    with (args.in_dir / "summary.csv").open("w", newline="") as f:
        if rows_out:
            w = csv.DictWriter(f, fieldnames=list(rows_out[0].keys()))
            w.writeheader()
            w.writerows(rows_out)

    # Write Markdown report
    (args.in_dir / "report.md").write_text("\n".join(md_lines) + "\n")

    # Render stacked T0..T5 waterfall chart
    if plot_scenarios:
        fig, ax = plt.subplots(figsize=(8.5, 4.2), dpi=150)
        y = np.arange(len(plot_scenarios))
        colors = ["#38bdf8", "#818cf8", "#a78bfa", "#34d399", "#10b981"]
        labels = ["T0->T1 HAM Detect", "T1->T2 AI Spawn", "T2->T3 Model Ready", "T3->T4 First Adv", "T4->T5 AI Recovered"]

        prev = np.zeros(len(plot_scenarios))
        for key, color, label in zip(stage_keys, colors, labels):
            cur = np.maximum(prev, np.asarray(plot_medians[key]))
            widths = cur - prev
            ax.barh(y, widths, left=prev, color=color, label=label, height=0.52)
            prev = cur

        ax.set_yticks(y)
        ax.set_yticklabels(plot_scenarios)
        ax.set_xlabel("Elapsed Time from T0 Fault Injection (ms, median)")
        ax.set_title("QNX Sentinel — T0..T5 Autonomous Recovery Waterfall")
        ax.grid(axis="x", linestyle="--", alpha=0.35)
        ax.legend(loc="lower right", fontsize=8)
        fig.tight_layout()
        fig.savefig(args.in_dir / "waterfall.png")
        plt.close(fig)

    print(f"[report] generated report.md, summary.csv, and waterfall.png in {args.in_dir}")


if __name__ == "__main__":
    main()
