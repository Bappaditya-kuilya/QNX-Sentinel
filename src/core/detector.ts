import type { SensorChannels, SensorFrame } from './types';
import {
  CHANNEL_KEYS,
  CHANNEL_SPECS,
  createInitialPlantState,
  createRng,
  getChannelArray,
  stepScenarioFrame,
} from './scenario';

/**
 * Extracts 33 interpretable window features per PRD §10.4:
 * Per 5 channels: mean, std, min, max, OLS slope, RMS of first difference (30 features)
 * Plus 3 cross-channel correlations: (current, speed), (pressure, speed), (vibration, current)
 */
export function extractWindowFeatures(frames: SensorFrame[]): number[] {
  const n = frames.length;
  if (n < 2) {
    return new Array(33).fill(0);
  }

  const series: number[][] = CHANNEL_KEYS.map(() => new Array<number>(n));
  for (let i = 0; i < n; i++) {
    const vals = getChannelArray(frames[i].channels);
    for (let c = 0; c < 5; c++) {
      series[c][i] = vals[c];
    }
  }

  const features: number[] = [];
  const xMean = (n - 1) / 2;
  let xVar = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - xMean;
    xVar += dx * dx;
  }

  const means: number[] = [];
  const stds: number[] = [];

  for (let c = 0; c < 5; c++) {
    const arr = series[c];
    let sum = 0;
    let min = arr[0];
    let max = arr[0];
    for (let i = 0; i < n; i++) {
      const v = arr[i];
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const mean = sum / n;
    means.push(mean);

    let sqDiff = 0;
    let covX = 0;
    let diffSq = 0;
    for (let i = 0; i < n; i++) {
      const dv = arr[i] - mean;
      sqDiff += dv * dv;
      covX += (i - xMean) * dv;
      if (i > 0) {
        const d1 = arr[i] - arr[i - 1];
        diffSq += d1 * d1;
      }
    }
    const std = Math.sqrt(sqDiff / n);
    stds.push(std);
    const slope = xVar > 0 ? covX / xVar : 0;
    const rmsDiff = Math.sqrt(diffSq / (n - 1));

    features.push(mean, std, min, max, slope, rmsDiff);
  }

  const corr = (aIdx: number, bIdx: number): number => {
    const denom = stds[aIdx] * stds[bIdx] * n;
    if (denom < 1e-9) return 0;
    let num = 0;
    const arrA = series[aIdx];
    const arrB = series[bIdx];
    const mA = means[aIdx];
    const mB = means[bIdx];
    for (let i = 0; i < n; i++) {
      num += (arrA[i] - mA) * (arrB[i] - mB);
    }
    return Math.max(-1, Math.min(1, num / denom));
  };

  // 3 physical cross-channel correlations: (current, speed), (pressure, speed), (vibration, current)
  features.push(corr(0, 3), corr(4, 3), corr(1, 0));
  return features;
}

interface IsolationNode {
  isLeaf: boolean;
  featureIdx: number;
  threshold: number;
  left: number;
  right: number;
  size: number;
}

/**
 * Average path length of unsuccessful search in BST (Liu, Ting, Zhou 2008).
 */
export function harmonicC(n: number): number {
  if (n <= 1) return 0;
  if (n === 2) return 1;
  const eulerMascheroni = 0.5772156649;
  return 2 * (Math.log(n - 1) + eulerMascheroni) - (2 * (n - 1)) / n;
}

export class FlatIsolationForest {
  readonly modelId: string;
  readonly sampleSize: number;
  readonly numTrees: number;
  readonly featureMeans: number[];
  readonly featureStds: number[];
  private readonly trees: IsolationNode[][];

  constructor(
    trainingMatrix: number[][],
    options: { numTrees?: number; sampleSize?: number; seed?: number; modelId?: string } = {},
  ) {
    this.numTrees = options.numTrees ?? 40;
    this.sampleSize = Math.min(options.sampleSize ?? 128, trainingMatrix.length);
    this.modelId = options.modelId ?? 'iforest-v1-crc32-9a4f1c';

    const dims = trainingMatrix[0]?.length ?? 33;
    this.featureMeans = new Array(dims).fill(0);
    this.featureStds = new Array(dims).fill(1);

    for (let d = 0; d < dims; d++) {
      let sum = 0;
      for (let i = 0; i < trainingMatrix.length; i++) sum += trainingMatrix[i][d];
      const mean = sum / Math.max(1, trainingMatrix.length);
      this.featureMeans[d] = mean;
      let varSum = 0;
      for (let i = 0; i < trainingMatrix.length; i++) {
        const diff = trainingMatrix[i][d] - mean;
        varSum += diff * diff;
      }
      this.featureStds[d] = Math.max(1e-5, Math.sqrt(varSum / Math.max(1, trainingMatrix.length)));
    }

    const normalized = trainingMatrix.map((row) => this.normalize(row));
    const rng = createRng(options.seed ?? 20261214);
    const maxDepth = Math.ceil(Math.log2(Math.max(2, this.sampleSize)));

    this.trees = [];
    for (let t = 0; t < this.numTrees; t++) {
      const sample: number[][] = [];
      for (let s = 0; s < this.sampleSize; s++) {
        const idx = Math.floor(rng() * normalized.length);
        sample.push(normalized[idx]);
      }
      const nodes: IsolationNode[] = [];
      this.buildTree(sample, 0, maxDepth, nodes, rng);
      this.trees.push(nodes);
    }
  }

  private normalize(row: number[]): number[] {
    const out = new Array<number>(row.length);
    for (let d = 0; d < row.length; d++) {
      out[d] = (row[d] - this.featureMeans[d]) / this.featureStds[d];
    }
    return out;
  }

  private buildTree(
    data: number[][],
    depth: number,
    maxDepth: number,
    nodes: IsolationNode[],
    rng: () => number,
  ): number {
    const myIdx = nodes.length;
    if (depth >= maxDepth || data.length <= 1) {
      nodes.push({ isLeaf: true, featureIdx: -1, threshold: 0, left: -1, right: -1, size: data.length });
      return myIdx;
    }

    const dims = data[0].length;
    let chosenFeat = -1;
    let minVal = 0;
    let maxVal = 0;

    for (let attempt = 0; attempt < 8; attempt++) {
      const f = Math.floor(rng() * dims);
      let lo = data[0][f];
      let hi = data[0][f];
      for (let i = 1; i < data.length; i++) {
        const v = data[i][f];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (hi - lo > 1e-6) {
        chosenFeat = f;
        minVal = lo;
        maxVal = hi;
        break;
      }
    }

    if (chosenFeat === -1) {
      nodes.push({ isLeaf: true, featureIdx: -1, threshold: 0, left: -1, right: -1, size: data.length });
      return myIdx;
    }

    const split = minVal + rng() * (maxVal - minVal);
    const leftData: number[][] = [];
    const rightData: number[][] = [];
    for (let i = 0; i < data.length; i++) {
      if (data[i][chosenFeat] < split) leftData.push(data[i]);
      else rightData.push(data[i]);
    }

    nodes.push({ isLeaf: false, featureIdx: chosenFeat, threshold: split, left: -1, right: -1, size: data.length });
    const leftIdx = this.buildTree(leftData, depth + 1, maxDepth, nodes, rng);
    const rightIdx = this.buildTree(rightData, depth + 1, maxDepth, nodes, rng);
    nodes[myIdx].left = leftIdx;
    nodes[myIdx].right = rightIdx;
    return myIdx;
  }

  /**
   * Returns anomaly score in [0, 1] following Liu, Ting, Zhou (2008):
   * s(x, psi) = 2^(-E[h(x)] / c(psi)).
   * Values closer to 1.0 indicate stronger anomalies; normal nominal points cluster ~0.36–0.46.
   */
  scoreFeatures(rawFeatures: number[]): number {
    const x = this.normalize(rawFeatures);
    let totalPath = 0;

    for (let t = 0; t < this.trees.length; t++) {
      const nodes = this.trees[t];
      let idx = 0;
      let depth = 0;
      while (!nodes[idx].isLeaf) {
        const node = nodes[idx];
        idx = x[node.featureIdx] < node.threshold ? node.left : node.right;
        depth++;
      }
      totalPath += depth + harmonicC(nodes[idx].size);
    }

    const avgPath = totalPath / this.trees.length;
    const cPsi = harmonicC(this.sampleSize);
    const rawScore = Math.pow(2, -avgPath / Math.max(1e-6, cPsi));
    return Number(Math.max(0, Math.min(1, rawScore)).toFixed(4));
  }

  get totalNodes(): number {
    return this.trees.reduce((acc, t) => acc + t.length, 0);
  }
}

/**
 * EWMA residual baseline detector (PRD §10.4 baseline b).
 * Tracks exponentially weighted moving average per channel and computes normalized residual score in [0, 1].
 */
export class EwmaBaselineDetector {
  private ewma: number[] | null = null;
  private readonly alpha = 0.08;
  private readonly scales = [1.8, 0.55, 6.5, 55, 32];

  reset(): void {
    this.ewma = null;
  }

  update(channels: SensorChannels): number {
    const vals = getChannelArray(channels);
    if (!this.ewma) {
      this.ewma = CHANNEL_SPECS.map((s) => s.nominal);
    }
    let maxZ = 0;
    for (let i = 0; i < 5; i++) {
      const residual = Math.abs(vals[i] - this.ewma[i]) / this.scales[i];
      if (residual > maxZ) maxZ = residual;
      // Slow tracking of nominal baseline
      this.ewma[i] = this.alpha * vals[i] + (1 - this.alpha) * this.ewma[i];
    }
    // Map residual z-magnitude cleanly into [0, 1] comparable to IF score scale
    const score = 1 - Math.exp(-maxZ * 0.55);
    return Number(Math.max(0, Math.min(1, score)).toFixed(4));
  }
}

let cachedModel: FlatIsolationForest | null = null;

/**
 * Trains the deterministic normal-only Isolation Forest on host-generated normal episodes (seeds 1..8)
 * per PRD §10.3 anti-leakage protocol (train = normal only).
 */
export function getTrainedIsolationForest(): FlatIsolationForest {
  if (cachedModel) return cachedModel;

  const windowSize = 25; // Equivalent 1s window at 25 Hz digital-twin tick rate (same time horizon)
  const stride = 16;
  const trainingFeatures: number[][] = [];

  for (let seed = 1; seed <= 10; seed++) {
    const rng = createRng(seed * 7919 + 17);
    const plant = createInitialPlantState();
    const buffer: SensorFrame[] = [];

    // Cover >1 full nominal load cycle (32s) so both positive & negative load swings are in-distribution
    for (let step = 0; step < 800; step++) {
      const frame = stepScenarioFrame({
        seq: step,
        t_ms: step * 40,
        dt_ms: 40,
        scenario: 'normal',
        scenarioElapsedMs: 0,
        actuatorPct: 100,
        manualHardSpikeRemainingMs: 0,
        plant,
        rng,
      });
      buffer.push(frame);
      if (buffer.length > windowSize) buffer.shift();
      if (buffer.length === windowSize && step % stride === 0) {
        trainingFeatures.push(extractWindowFeatures(buffer));
      }
    }
  }

  cachedModel = new FlatIsolationForest(trainingFeatures, {
    numTrees: 40,
    sampleSize: 128,
    seed: 20261214,
    modelId: 'iforest-40t-256s-crc32',
  });
  return cachedModel;
}
