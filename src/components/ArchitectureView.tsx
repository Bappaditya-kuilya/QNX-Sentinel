import { useEffect, useState } from 'react';
import type { ProcessName, VerificationItem } from '../core/types';
import {
  ARCHITECTURE_NODES,
  FMEA_ROWS,
  INITIAL_VERIFICATION_ITEMS,
  MILESTONE_GATES,
} from '../core/prdData';

const STORAGE_KEY = 'qnx-sentinel-verification-v1';

export function ArchitectureView() {
  const [selectedNodeId, setSelectedNodeId] = useState<ProcessName>('sentinel-safety');
  const [verification, setVerification] = useState<VerificationItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as VerificationItem[];
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return INITIAL_VERIFICATION_ITEMS;
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(verification));
    } catch {
      // ignore storage errors
    }
  }, [verification]);

  const selectedNode =
    ARCHITECTURE_NODES.find((n) => n.id === selectedNodeId) ?? ARCHITECTURE_NODES[0];

  const cycleStatus = (id: string) => {
    setVerification((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const nextStatus =
          item.status === 'unverified'
            ? 'verified'
            : item.status === 'verified'
              ? 'fallback'
              : 'unverified';
        return { ...item, status: nextStatus };
      }),
    );
  };

  const verifiedCount = verification.filter((v) => v.status === 'verified').length;

  return (
    <div className="space-y-6">
      {/* Interactive QNX Process Isolation & IPC Map */}
      <section className="bg-white border border-slate-200 rounded-lg p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-slate-100">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              QNX Process Isolation & IPC Topology
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Principle P1: Dependency arrows point toward safety, never away. Select any process to inspect UID isolation, scheduling priority, IPC contracts, and security controls.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">SDP 8.0 · Native IPC + HAM</span>
        </div>

        <div className="mt-4 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Interactive SVG Architecture Canvas */}
          <div className="lg:col-span-7 border border-slate-200 rounded-md bg-slate-50/50 p-3 overflow-x-auto">
            <svg
              viewBox="0 0 1020 430"
              className="w-full min-w-[640px] h-auto"
              role="img"
              aria-label="QNX Sentinel process isolation and IPC topology diagram"
            >
              <defs>
                <marker
                  id="arrow-blue"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563EB" />
                </marker>
                <marker
                  id="arrow-slate"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748B" />
                </marker>
                <marker
                  id="arrow-amber"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#D97706" />
                </marker>
              </defs>

              {/* IPC Arrows */}
              {/* Feeder -> Safety (MsgSend critical path) */}
              <line x1="250" y1="238" x2="585" y2="238" stroke="#2563EB" strokeWidth="2.2" markerEnd="url(#arrow-blue)" />
              <text x="415" y="229" textAnchor="middle" className="fill-[#2563EB] text-[11px] font-mono font-medium">
                MsgSend (raw frames, FIFO 50)
              </text>

              {/* Feeder -> AI (SHM ring + Pulse) */}
              <path d="M 170 272 L 170 365 L 335 365" fill="none" stroke="#64748B" strokeWidth="1.8" strokeDasharray="5 3" markerEnd="url(#arrow-slate)" />
              <text x="248" y="382" textAnchor="middle" className="fill-slate-500 text-[11px] font-mono">
                SHM SPSC ring + MsgSendPulse
              </text>

              {/* AI -> Safety (Bounded advisory) */}
              <path d="M 505 365 L 650 365 L 650 276" fill="none" stroke="#2563EB" strokeWidth="1.8" markerEnd="url(#arrow-blue)" />
              <text x="585" y="355" textAnchor="middle" className="fill-slate-700 text-[11px] font-mono">
                Advisory (TimerTimeout)
              </text>

              {/* Safety -> Plant (Heartbeat pulse + actuator) */}
              <line x1="750" y1="238" x2="835" y2="238" stroke="#16A34A" strokeWidth="2.2" markerEnd="url(#arrow-slate)" />
              <text x="792" y="226" textAnchor="middle" className="fill-slate-600 text-[10px] font-mono">
                pulse/cmd
              </text>

              {/* Safety -> Bridge (Read-only atomic SHM) */}
              <path d="M 705 272 L 705 382 L 716 382" fill="none" stroke="#64748B" strokeWidth="1.5" strokeDasharray="3 3" markerEnd="url(#arrow-slate)" />

              {/* HAM -> AI & Safety supervision */}
              <path d="M 480 116 L 420 330" fill="none" stroke="#D97706" strokeWidth="1.6" strokeDasharray="4 3" markerEnd="url(#arrow-amber)" />
              <path d="M 530 116 L 640 205" fill="none" stroke="#D97706" strokeWidth="1.6" strokeDasharray="4 3" markerEnd="url(#arrow-amber)" />
              <text x="405" y="160" textAnchor="end" className="fill-[#D97706] text-[10px] font-mono">
                CONDDEATH / HB
              </text>
              <text x="605" y="152" textAnchor="start" className="fill-[#D97706] text-[10px] font-mono">
                --boot-safe (P1)
              </text>

              {/* Interactive Process Boxes */}
              {ARCHITECTURE_NODES.map((node) => {
                const isSelected = node.id === selectedNode.id;
                const isSafety = node.id === 'sentinel-safety';
                const shortPolicy =
                  node.id === 'sentinel-safety' ? 'FIFO 50 / FIFO 30' : node.priority;
                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    onClick={() => setSelectedNodeId(node.id)}
                    role="button"
                    tabIndex={0}
                    aria-label={`Inspect ${node.title}`}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedNodeId(node.id);
                      }
                    }}
                    className="cursor-pointer focus:outline-none"
                  >
                    <rect
                      width="162"
                      height="62"
                      rx="6"
                      fill={isSelected ? '#EFF6FF' : '#FFFFFF'}
                      stroke={isSelected ? '#2563EB' : isSafety ? '#16A34A' : '#CBD5E1'}
                      strokeWidth={isSelected ? '2.2' : '1.4'}
                    />
                    <text x="12" y="23" className="fill-slate-900 text-[12px] font-mono font-semibold">
                      {node.title}
                    </text>
                    <text x="12" y="40" className="fill-slate-500 text-[10px] font-mono">
                      uid: {node.uid}
                    </text>
                    <text x="12" y="54" className="fill-slate-600 text-[10px] font-mono">
                      {shortPolicy}
                    </text>
                  </g>
                );
              })}
            </svg>

            {/* Accessible node selector strip for keyboard & touch ergonomics */}
            <div className="mt-3 flex flex-wrap gap-1.5 pt-3 border-t border-slate-200">
              {ARCHITECTURE_NODES.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => setSelectedNodeId(node.id)}
                  className={`px-2.5 py-1 text-xs font-mono rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                    node.id === selectedNode.id
                      ? 'bg-[#2563EB] text-white border-[#2563EB]'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {node.id}
                </button>
              ))}
            </div>
          </div>

          {/* Inspector Details Drawer */}
          <div className="lg:col-span-5 border border-slate-200 rounded-md p-4 bg-white" data-testid="architecture-inspector">
            <div className="flex items-baseline justify-between gap-2 pb-2.5 border-b border-slate-100">
              <h2 className="text-base font-semibold font-mono text-slate-900">
                {selectedNode.title}
              </h2>
              <span className="text-xs font-mono text-slate-500">{selectedNode.language}</span>
            </div>

            <div className="mt-2.5 flex flex-wrap gap-2 text-xs text-slate-600">
              <span>UID: <strong className="font-mono text-slate-900">{selectedNode.uid}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Policy: <strong className="font-mono text-slate-900">{selectedNode.priority}</strong></span>
            </div>

            <p className="mt-3 text-xs text-slate-600 leading-relaxed">{selectedNode.summary}</p>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <h3 className="font-semibold text-slate-800">HAM Supervision</h3>
                <p className="mt-0.5 text-slate-600">{selectedNode.monitoredByHam}</p>
              </div>

              <div>
                <h3 className="font-semibold text-slate-800">IPC Inbound / Outbound</h3>
                <ul className="mt-1 space-y-1 text-slate-600 list-disc pl-4">
                  {selectedNode.ipcIn.map((item) => (
                    <li key={item}><span className="font-mono text-[11px]">IN:</span> {item}</li>
                  ))}
                  {selectedNode.ipcOut.map((item) => (
                    <li key={item}><span className="font-mono text-[11px]">OUT:</span> {item}</li>
                  ))}
                </ul>
              </div>

              <div>
                <h3 className="font-semibold text-slate-800">Security & Isolation Controls</h3>
                <ul className="mt-1 space-y-1 text-slate-600 list-disc pl-4">
                  {selectedNode.securityControls.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Verification Register (V-01..V-16) & Milestone Gates */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <section className="xl:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 border-b border-slate-200">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Week-1 Verification Register (§19)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Click any status to track real QNX SDP 8.0 spike outcomes (persisted locally).
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-600">
              {verifiedCount}/{verification.length} verified
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 pl-4 pr-2">ID</th>
                  <th className="py-2.5 px-2">QNX Behaviour to Prove</th>
                  <th className="py-2.5 px-2">Fallback</th>
                  <th className="py-2.5 pl-2 pr-4 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {verification.map((item) => {
                  const statusColor =
                    item.status === 'verified'
                      ? 'text-[#16A34A]'
                      : item.status === 'fallback'
                        ? 'text-[#D97706]'
                        : 'text-slate-500';
                  const statusLabel =
                    item.status === 'verified'
                      ? '● Verified'
                      : item.status === 'fallback'
                        ? '▲ Fallback'
                        : '○ Pending';

                  return (
                    <tr key={item.id} className="hover:bg-slate-50/80">
                      <td className="py-2.5 pl-4 pr-2 font-mono font-semibold text-slate-800 whitespace-nowrap">
                        {item.id}
                      </td>
                      <td className="py-2.5 px-2 text-slate-700">{item.question}</td>
                      <td className="py-2.5 px-2 text-slate-500">{item.fallback}</td>
                      <td className="py-2.5 pl-2 pr-4 text-right">
                        <button
                          type="button"
                          onClick={() => cycleStatus(item.id)}
                          aria-label={`Toggle status for ${item.id}`}
                          className={`font-mono text-xs font-medium hover:underline whitespace-nowrap cursor-pointer ${statusColor}`}
                        >
                          {statusLabel}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* FMEA & Gates */}
        <div className="xl:col-span-4 space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg p-4">
            <h2 className="text-sm font-semibold text-slate-900 pb-2.5 border-b border-slate-100">
              Milestone Gates & Kill Criteria (§16.2)
            </h2>
            <div className="mt-3 space-y-3 text-xs">
              {MILESTONE_GATES.map((g) => (
                <div key={g.id} className="pb-2.5 border-b border-slate-100 last:border-b-0 last:pb-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-900">{g.id}</span>
                    <span className="font-mono text-[11px] text-slate-400">{g.days}</span>
                  </div>
                  <p className="mt-0.5 text-slate-700 font-medium">{g.pass}</p>
                  <p className="mt-0.5 text-slate-500">If fail: {g.killCriteria}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-4">
            <h2 className="text-sm font-semibold text-slate-900 pb-2.5 border-b border-slate-100">
              FMEA Summary (§9.10)
            </h2>
            <div className="mt-2.5 space-y-2 text-xs max-h-[300px] overflow-y-auto pr-1">
              {FMEA_ROWS.map((f) => (
                <div key={f.id} className="pb-2 border-b border-slate-100 last:border-b-0">
                  <div className="font-medium text-slate-900">
                    <span className="font-mono text-slate-500 mr-1.5">{f.id}</span>
                    {f.failure}
                  </div>
                  <div className="text-[11px] text-slate-600 mt-0.5">
                    Detect: {f.detection} · Response: {f.response}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
