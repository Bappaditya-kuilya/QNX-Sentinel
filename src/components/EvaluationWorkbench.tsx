import { useState } from 'react';
import type { AnomalyBenchmarkRow, ScenarioCampaignRow } from '../core/types';
import { runAnomalyLeadTimeBenchmark, runRecoveryCampaign } from '../core/stats';

export function EvaluationWorkbench() {
  const [runsPerScenario, setRunsPerScenario] = useState(30);
  const [campaignSeed, setCampaignSeed] = useState(20261214);
  const [campaignRows, setCampaignRows] = useState<ScenarioCampaignRow[]>(() =>
    runRecoveryCampaign(30, 20261214),
  );
  const [benchmarkRows, setBenchmarkRows] = useState<AnomalyBenchmarkRow[]>(() =>
    runAnomalyLeadTimeBenchmark(500),
  );
  const [lastRunLabel, setLastRunLabel] = useState('Initial deterministic run (N=30, seed=20261214)');

  const handleRunCampaign = () => {
    const nextSeed = campaignSeed + 1;
    setCampaignSeed(nextSeed);
    setCampaignRows(runRecoveryCampaign(runsPerScenario, nextSeed));
    setBenchmarkRows(runAnomalyLeadTimeBenchmark(500 + (nextSeed % 100)));
    setLastRunLabel(`Completed N=${runsPerScenario} trials per scenario · seed ${nextSeed}`);
  };

  const handleDownloadReport = () => {
    const lines = [
      '# QNX Sentinel — Campaign & Lead-Time Evaluation Report',
      '',
      '> Environment: **Browser Digital Twin Simulation (not QNX hardware)**',
      `> Trials per scenario: N=${runsPerScenario} | Seed: ${campaignSeed}`,
      '',
      '## Recovery Campaign (T0–T5, ms)',
      '| Scenario | Priority | Success | Wilson 95% CI | T1 Detect p50 | T2 Restart p50 | T4 Restore p50 | T4 p95 | T4 Max | Safety Misses |',
      '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|',
      ...campaignRows.map(
        (r) =>
          `| ${r.id}: ${r.name} | ${r.priority} | ${r.successes}/${r.runs} | [${r.wilsonLow}%, ${r.wilsonHigh}%] | ${r.t1DetectP50} | ${r.t2RestartP50} | ${r.t4RestoreP50} | ${r.t4RestoreP95} | ${r.t4RestoreMax} | ${r.safetyMisses} |`,
      ),
      '',
      '## Anomaly Detection & Early-Warning Lead Time (AI vs. EWMA vs. Hard Limit)',
      '| Scenario | Split | IForest Recall | IForest FPR | EWMA Recall | Threshold Recall | IForest Lead (ms) | EWMA Lead (ms) |',
      '|---|---|---:|---:|---:|---:|---:|---:|',
      ...benchmarkRows.map(
        (b) =>
          `| ${b.label} | ${b.unseen ? 'Unseen Test' : 'Val/Test'} | ${b.iforestRecall}% | ${b.iforestFpr}% | ${b.ewmaRecall}% | ${b.thresholdRecall}% | ${b.iforestLeadMs !== null ? `+${b.iforestLeadMs}` : 'No limit breach'} | ${b.ewmaLeadMs !== null ? `+${b.ewmaLeadMs}` : '—'} |`,
      ),
    ];

    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qnx-sentinel-report-seed-${campaignSeed}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Control Header */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">
            Campaign & Early-Warning Evaluation Workbench
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Simulated N-trial recovery distributions (Wilson 95% CI, observer effect) and live Isolation Forest vs. EWMA vs. Hard-Limit benchmark.{' '}
            <span className="font-medium text-slate-700">Labelled as Digital Twin, not QNX hardware (§4.3).</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <span>Trials (N)</span>
            <select
              value={runsPerScenario}
              onChange={(e) => setRunsPerScenario(Number(e.target.value))}
              className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
            >
              <option value={30}>30</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </label>

          <button
            type="button"
            onClick={handleRunCampaign}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] rounded-md hover:bg-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Run N={runsPerScenario} Campaign
          </button>

          <button
            type="button"
            onClick={handleDownloadReport}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Download report.md
          </button>
        </div>
      </section>

      {/* Part 1: Recovery Campaigns S1-S7 */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 border-b border-slate-200">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Fault Recovery Campaigns (S1 – S7)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">{lastRunLabel}</p>
          </div>
          <span className="text-xs font-mono text-slate-500">
            Harness bound: 10,000 ms · Simulated QEMU profile
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse" data-testid="campaign-table">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 pl-4 pr-2">Scenario</th>
                <th className="py-2.5 px-2">Pri</th>
                <th className="py-2.5 px-2 text-right">Success</th>
                <th className="py-2.5 px-2 text-right">Wilson 95% CI</th>
                <th className="py-2.5 px-2 text-right">T1 Detect p50</th>
                <th className="py-2.5 px-2 text-right">T2 Restart p50</th>
                <th className="py-2.5 px-2 text-right">T4 Restore p50</th>
                <th className="py-2.5 px-2 text-right">T4 p95 / Max</th>
                <th className="py-2.5 px-2 text-right">Observer Δ</th>
                <th className="py-2.5 pl-2 pr-4 text-right">Safety Misses</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {campaignRows.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50/80">
                  <td className="py-2.5 pl-4 pr-2">
                    <div className="font-medium text-slate-900">
                      <span className="font-mono font-semibold text-slate-700 mr-1.5">{row.id}</span>
                      {row.name}
                    </div>
                    <div className="text-[11px] text-slate-500">{row.notes}</div>
                  </td>
                  <td className="py-2.5 px-2 font-mono text-slate-500">{row.priority}</td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[#16A34A] font-medium">
                    {row.successes}/{row.runs}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                    [{row.wilsonLow.toFixed(1)}%, {row.wilsonHigh.toFixed(1)}%]
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700">
                    {row.t1DetectP50 > 0 ? `${row.t1DetectP50.toFixed(1)} ms` : '—'}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700">
                    {row.t2RestartP50 > 0 ? `${row.t2RestartP50.toFixed(1)} ms` : '—'}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold text-[#2563EB]">
                    {row.t4RestoreP50 > 0 ? `${row.t4RestoreP50.toFixed(1)} ms` : 'Quarantined'}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                    {row.t4RestoreP95 > 0
                      ? `${row.t4RestoreP95.toFixed(1)} / ${row.t4RestoreMax.toFixed(1)} ms`
                      : '—'}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-500">
                    {row.observerDeltaMs > 0 ? `+${row.observerDeltaMs.toFixed(1)} ms` : '0.0 ms'}
                  </td>
                  <td className="py-2.5 pl-2 pr-4 text-right font-mono tabular-nums font-semibold text-[#16A34A]">
                    {row.safetyMisses}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Part 2: Early-Warning Lead Time & Anomaly Benchmark (Real trained IForest) */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 border-b border-slate-200">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Early-Warning Lead Time & Anomaly Benchmark (Isolation Forest vs. Baselines)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Evaluated live using normal-only trained FlatIsolationForest (40 trees, 33 features). A5 and A6 are unseen during training and threshold tuning (§10.3).
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">Lead time = t_hardlimit − t_first_alert</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse" data-testid="benchmark-table">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 pl-4 pr-2">Anomaly Scenario</th>
                <th className="py-2.5 px-2">Split</th>
                <th className="py-2.5 px-2 text-right">IForest Recall</th>
                <th className="py-2.5 px-2 text-right">IForest FPR</th>
                <th className="py-2.5 px-2 text-right">EWMA Recall</th>
                <th className="py-2.5 px-2 text-right">Threshold Recall</th>
                <th className="py-2.5 px-2 text-right">IForest Lead Time</th>
                <th className="py-2.5 px-2 text-right">EWMA Lead Time</th>
                <th className="py-2.5 pl-2 pr-4 text-right">Infer p50 / p99</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {benchmarkRows.map((b) => (
                <tr key={b.scenario} className="hover:bg-slate-50/80">
                  <td className="py-2.5 pl-4 pr-2 font-medium text-slate-900">{b.label}</td>
                  <td className="py-2.5 px-2 text-slate-600">
                    {b.unseen ? (
                      <span className="font-medium text-[#2563EB]">Unseen Test</span>
                    ) : (
                      <span>Seen Val/Test</span>
                    )}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {b.iforestRecall.toFixed(1)}%
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600">
                    {b.iforestFpr.toFixed(1)}%
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600">
                    {b.ewmaRecall.toFixed(1)}%
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-500">
                    {b.thresholdRecall.toFixed(1)}%
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold text-[#16A34A]">
                    {b.iforestLeadMs !== null
                      ? `+${(b.iforestLeadMs / 1000).toFixed(2)} s`
                      : 'Caught w/o limit breach'}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600">
                    {b.ewmaLeadMs !== null ? `+${(b.ewmaLeadMs / 1000).toFixed(2)} s` : '—'}
                  </td>
                  <td className="py-2.5 pl-2 pr-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                    {b.inferUsP50} / {b.inferUsP99} µs
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
