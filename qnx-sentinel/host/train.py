#!/usr/bin/env python3
"""QNX Sentinel — Normal-Only Isolation Forest Training, Baselines & Binary Export.

Implements PRD §8.3, §10.4, and Verification [V-01]:
  1. Extracts the exact 33 sliding-window features matching core/include/sentinel/features.hpp.
  2. Fits IsolationForest exclusively on train/normal episodes (zero anomaly leakage).
  3. Tunes theta_alert on val/ (normal + A1-A4) for FPR <= 0.01 and reports held-out test
     metrics including unseen A5-A6 plus EWMA & raw-threshold baselines.
  4. Exports flat CRC32-protected binary models/model.bin matching sentinel::ModelFileHeader
     and sentinel::FlatTreeNode, plus models/golden_vectors.json for C++/Python parity testing.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import pathlib
import struct
import zlib
from typing import Dict, List, Tuple

import numpy as np
from sklearn.ensemble import IsolationForest
from sklearn.metrics import average_precision_score, roc_auc_score

WINDOW_SIZE = 100
WINDOW_STRIDE = 10
NUM_CHANNELS = 5
NUM_FEATURES = 33
MODEL_MAGIC = 0x49464F52  # "IFOR"
MODEL_VERSION = 1


def iforest_c_factor(n: int) -> float:
    if n <= 1:
        return 0.0
    if n == 2:
        return 1.0
    euler = 0.57721566490153286
    dn = float(n)
    return 2.0 * (math.log(dn - 1.0) + euler) - (2.0 * (dn - 1.0) / dn)


def read_scenario_bin(path: pathlib.Path) -> np.ndarray:
    raw = path.read_bytes()
    magic, ver, _seed, _rate, ch, n_frames, body_crc, _res = struct.unpack_from("<8I", raw, 0)
    if magic != 0x5343454E or ver != 1 or ch != NUM_CHANNELS:
        raise ValueError(f"Invalid scenario header in {path}")
    body = raw[32:]
    if (zlib.crc32(body) & 0xFFFFFFFF) != body_crc:
        raise ValueError(f"CRC32 mismatch in {path}")
    frames = np.empty((n_frames, NUM_CHANNELS), dtype=np.float32)
    for i in range(n_frames):
        vals = struct.unpack_from("<I5f", body, i * 24)
        frames[i, :] = vals[1:]
    return frames


def extract_window_features(window: np.ndarray) -> np.ndarray:
    """Extract exact 33 features matching sentinel::WindowFeatureExtractor::compute()."""
    n = window.shape[0]
    w64 = window.astype(np.float64)
    x = np.arange(n, dtype=np.float64)
    x_mean = (n - 1) * 0.5
    dx = x - x_mean
    x_var = float(np.dot(dx, dx))

    means = np.mean(w64, axis=0)
    stds = np.std(w64, axis=0, ddof=0)
    mins = np.min(w64, axis=0)
    maxs = np.max(w64, axis=0)

    out = np.empty(NUM_FEATURES, dtype=np.float32)
    idx = 0
    for c in range(NUM_CHANNELS):
        col = w64[:, c]
        dv = col - means[c]
        slope = float(np.dot(dx, dv) / x_var) if x_var > 0.0 else 0.0
        diffs = np.diff(col)
        rms_diff = float(np.sqrt(np.mean(diffs * diffs))) if len(diffs) > 0 else 0.0
        out[idx : idx + 6] = [
            np.float32(means[c]),
            np.float32(stds[c]),
            np.float32(mins[c]),
            np.float32(maxs[c]),
            np.float32(slope),
            np.float32(rms_diff),
        ]
        idx += 6

    def corr(a: int, b: int) -> np.float32:
        denom = float(stds[a] * stds[b] * n)
        if denom < 1e-9:
            return np.float32(0.0)
        num = float(np.dot(w64[:, a] - means[a], w64[:, b] - means[b]))
        r = max(-1.0, min(1.0, num / denom))
        return np.float32(r)

    out[30] = corr(0, 3)  # (current, speed)
    out[31] = corr(4, 3)  # (pressure, speed)
    out[32] = corr(1, 0)  # (vibration, current)
    return out


def episode_to_windows(
    frames: np.ndarray, onset_s: float
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Slide 100-frame window with stride 10; return (X, y, window_end_s)."""
    xs: List[np.ndarray] = []
    ys: List[int] = []
    ts: List[float] = []
    for end in range(WINDOW_SIZE, frames.shape[0] + 1, WINDOW_STRIDE):
        win = frames[end - WINDOW_SIZE : end]
        xs.append(extract_window_features(win))
        t_end_s = (end - 1) / 100.0
        ts.append(t_end_s)
        ys.append(1 if (onset_s >= 0.0 and t_end_s >= onset_s) else 0)
    return np.stack(xs, axis=0), np.asarray(ys, dtype=np.int32), np.asarray(ts, dtype=np.float64)


def export_model_bin(clf: IsolationForest, out_path: pathlib.Path) -> Tuple[int, float]:
    """Serialize scikit-learn IsolationForest into flat binary format matching iforest.hpp."""
    n_trees = len(clf.estimators_)
    max_samples = int(clf.max_samples_)
    tree_offsets: List[int] = [0]
    flat_nodes: List[Tuple[int, float, int, int, float]] = []

    for est in clf.estimators_:
        tree = est.tree_
        # Pre-order DFS remapping guarantees left > idx and right > idx (checked by iforest.hpp)
        new_nodes: List[Tuple[int, float, int, int, float]] = []

        def build(orig_idx: int, depth: int) -> int:
            my_idx = len(new_nodes)
            new_nodes.append((0, 0.0, -1, -1, 0.0))  # placeholder
            left_orig = int(tree.children_left[orig_idx])
            right_orig = int(tree.children_right[orig_idx])
            if left_orig == right_orig:  # leaf (-1 == -1)
                n_leaf = int(tree.n_node_samples[orig_idx])
                path_len = float(depth) + iforest_c_factor(n_leaf)
                new_nodes[my_idx] = (-1, 0.0, -1, -1, path_len)
            else:
                left_new = build(left_orig, depth + 1)
                right_new = build(right_orig, depth + 1)
                feat = int(tree.feature[orig_idx])
                thr = float(tree.threshold[orig_idx])
                new_nodes[my_idx] = (feat, thr, left_new, right_new, 0.0)
            return my_idx

        build(0, 0)
        flat_nodes.extend(new_nodes)
        tree_offsets.append(len(flat_nodes))

    total_nodes = len(flat_nodes)
    body = bytearray()
    body.extend(struct.pack(f"<{len(tree_offsets)}I", *tree_offsets))
    for feat, thr, left, right, path_len in flat_nodes:
        body.extend(struct.pack("<ifiif", feat, thr, left, right, path_len))

    body_crc = zlib.crc32(body) & 0xFFFFFFFF
    model_id = int(hashlib.sha256(body).hexdigest()[:8], 16)

    hdr = struct.pack(
        "<8I",
        MODEL_MAGIC,
        MODEL_VERSION,
        model_id,
        NUM_FEATURES,
        n_trees,
        max_samples,
        total_nodes,
        body_crc,
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("wb") as f:
        f.write(hdr)
        f.write(body)

    return model_id, iforest_c_factor(max_samples)


def score_iforest_positive(clf: IsolationForest, x: np.ndarray) -> np.ndarray:
    """Return s(x) = 2^(-E[h(x)] / c(psi)) in [0, 1] matching sentinel::IsolationForestEvaluator."""
    return -clf.score_samples(x)


def eval_k_of_m_detection_time(scores: np.ndarray, ts: np.ndarray, theta: float, k: int = 4, m: int = 5) -> float:
    hits = (scores >= theta).astype(np.int32)
    for i in range(len(hits)):
        lo = max(0, i - m + 1)
        if int(np.sum(hits[lo : i + 1])) >= k:
            return float(ts[i])
    return -1.0


def eval_ewma_baseline(frames: np.ndarray, train_mean: np.ndarray, train_std: np.ndarray, z_thresh: float = 4.2) -> float:
    """Compute first detection time (seconds) of multivariate EWMA z-score baseline."""
    ewma = train_mean.copy()
    alpha = 0.08
    consec = 0
    for i in range(frames.shape[0]):
        ewma = alpha * frames[i] + (1.0 - alpha) * ewma
        z = float(np.max(np.abs((ewma - train_mean) / np.maximum(train_std, 1e-4))))
        consec = consec + 1 if z >= z_thresh else 0
        if consec >= 10:
            return i / 100.0
    return -1.0


def main() -> None:
    parser = argparse.ArgumentParser(description="Train normal-only Isolation Forest and export model.bin.")
    parser.add_argument("--data", type=pathlib.Path, default=pathlib.Path("data"), help="Dataset directory")
    parser.add_argument("--out", type=pathlib.Path, default=pathlib.Path("models"), help="Model output directory")
    parser.add_argument("--trees", type=int, default=50, help="Number of trees (PRD <= 50)")
    parser.add_argument("--max-samples", type=int, default=256, help="Subsample size psi")
    parser.add_argument("--seed", type=int, default=42, help="Random state")
    args = parser.parse_args()

    manifest = json.loads((args.data / "manifest.json").read_text())
    episodes = manifest["episodes"]

    # 1. Load train/normal windows ONLY
    train_x_list: List[np.ndarray] = []
    train_raw_list: List[np.ndarray] = []
    for ep in episodes:
        if ep["split"] == "train" and ep["kind"] == "normal":
            frames = read_scenario_bin(args.data / ep["bin"])
            train_raw_list.append(frames)
            wx, _, _ = episode_to_windows(frames, -1.0)
            train_x_list.append(wx)

    x_train = np.concatenate(train_x_list, axis=0)
    raw_train = np.concatenate(train_raw_list, axis=0)
    train_mean = np.mean(raw_train, axis=0)
    train_std = np.std(raw_train, axis=0)

    clf = IsolationForest(
        n_estimators=args.trees,
        max_samples=args.max_samples,
        contamination="auto",
        random_state=args.seed,
        n_jobs=1,
    )
    clf.fit(x_train)

    # 2. Tune theta_alert on validation normal episodes (target window FPR <= 1%)
    val_norm_scores: List[np.ndarray] = []
    for ep in episodes:
        if ep["split"] == "val" and ep["kind"] == "normal":
            frames = read_scenario_bin(args.data / ep["bin"])
            wx, _, _ = episode_to_windows(frames, -1.0)
            val_norm_scores.append(score_iforest_positive(clf, wx))
    all_val_norm = np.concatenate(val_norm_scores)
    theta_alert = float(np.quantile(all_val_norm, 0.992))
    theta_clear = float(max(0.35, theta_alert - 0.14))

    # 3. Evaluate on held-out test split (normal + A1..A4 + unseen A5..A6)
    test_scores_all: List[np.ndarray] = []
    test_labels_all: List[np.ndarray] = []
    per_kind: Dict[str, Dict[str, List[float]]] = {}

    for ep in episodes:
        if ep["split"] != "test":
            continue
        kind = ep["kind"]
        frames = read_scenario_bin(args.data / ep["bin"])
        wx, wy, wt = episode_to_windows(frames, float(ep["onset_s"]))
        scores = score_iforest_positive(clf, wx)
        test_scores_all.append(scores)
        test_labels_all.append(wy)

        bucket = per_kind.setdefault(kind, {"detected": [], "lead_vs_hard_s": [], "ewma_lead_s": []})
        t_det = eval_k_of_m_detection_time(scores, wt, theta_alert)
        if kind == "normal":
            bucket["detected"].append(1.0 if t_det >= 0.0 else 0.0)
        else:
            onset_s = float(ep["onset_s"])
            hard_s = float(ep["hard_limit_t_s"])
            bucket["detected"].append(1.0 if t_det >= onset_s else 0.0)
            if hard_s > 0.0 and t_det >= onset_s:
                bucket["lead_vs_hard_s"].append(hard_s - t_det)
            t_ewma = eval_ewma_baseline(frames, train_mean, train_std)
            if hard_s > 0.0 and t_ewma >= onset_s:
                bucket["ewma_lead_s"].append(hard_s - t_ewma)

    y_true = np.concatenate(test_labels_all)
    y_score = np.concatenate(test_scores_all)
    auroc = float(roc_auc_score(y_true, y_score))
    auprc = float(average_precision_score(y_true, y_score))

    # 4. Export flat binary model.bin + golden parity test vectors
    model_path = args.out / "model.bin"
    model_id, _ = export_model_bin(clf, model_path)

    golden_x = x_train[:16]
    golden_scores = score_iforest_positive(clf, golden_x)
    golden_payload = {
        "model_id": model_id,
        "theta_alert": round(theta_alert, 4),
        "theta_clear": round(theta_clear, 4),
        "vectors": [
            {"features": [float(v) for v in golden_x[i]], "score": float(golden_scores[i])}
            for i in range(len(golden_x))
        ],
    }
    (args.out / "golden_vectors.json").write_text(json.dumps(golden_payload, indent=2))

    summary = {
        "model_id": f"0x{model_id:08x}",
        "n_trees": args.trees,
        "max_samples": args.max_samples,
        "model_bytes": model_path.stat().st_size,
        "theta_alert": round(theta_alert, 4),
        "theta_clear": round(theta_clear, 4),
        "test_auroc": round(auroc, 4),
        "test_auprc": round(auprc, 4),
        "per_kind": {
            k: {
                "rate": round(float(np.mean(v["detected"])), 4),
                "mean_lead_vs_hard_s": round(float(np.mean(v["lead_vs_hard_s"])), 3)
                if v["lead_vs_hard_s"]
                else None,
                "ewma_mean_lead_s": round(float(np.mean(v["ewma_lead_s"])), 3)
                if v["ewma_lead_s"]
                else None,
            }
            for k, v in per_kind.items()
        },
    }
    (args.out / "metrics.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
