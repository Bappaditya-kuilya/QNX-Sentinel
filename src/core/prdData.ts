import type { ProcessName, VerificationItem } from './types';

export interface ArchitectureNodeSpec {
  id: ProcessName;
  title: string;
  uid: string;
  priority: string;
  language: string;
  monitoredByHam: string;
  summary: string;
  ipcIn: string[];
  ipcOut: string[];
  securityControls: string[];
  fmeaIds: string[];
  x: number;
  y: number;
}

export const ARCHITECTURE_NODES: ArchitectureNodeSpec[] = [
  {
    id: 'ham',
    title: 'ham (+ Guardian)',
    uid: 'root',
    priority: 'QNX Default',
    language: 'QNX Native',
    monitoredByHam: 'Self-watched by Guardian [V-06]',
    summary: 'QNX High Availability Manager. Supervises ai-worker, safety, and bridge via CONDDEATH, CONDABNORMALDEATH, and progress heartbeats.',
    ipcIn: ['ham_attach_self() from ai-worker', 'ham_heartbeat() progress beats from inference loop'],
    ipcOut: ['ham_action_execute → sentinel-mark (T1)', 'ham_action_restart → ai / safety / bridge'],
    securityControls: ['S3: Minimal root footprint (hamcfg exits after attach)', 'F7: Guardian restarts HAM if killed'],
    fmeaIds: ['F1', 'F2', 'F5', 'F7'],
    x: 420,
    y: 52,
  },
  {
    id: 'sentinel-feeder',
    title: 'sentinel-feeder',
    uid: 'snt_feed',
    priority: 'FIFO 40',
    language: 'C++17',
    monitoredByHam: 'Optional (frame timeout catches silence)',
    summary: 'Deterministic 100 Hz scenario replay engine. Writes SPSC shared-memory ring for AI and sends raw frames directly to safety.ctl.',
    ipcIn: ['scenario.bin (read-only SHA-256 verified file)'],
    ipcOut: ['MsgSend (immediate reply) → safety.ctl', 'SHM SPSC ring write + MsgSendPulse → ai (never blocks)'],
    securityControls: ['S2: Only writer to frame SHM ring', 'P4: Drop-oldest overflow prevents lower-priority stalls'],
    fmeaIds: ['F8', 'F11'],
    x: 90,
    y: 210,
  },
  {
    id: 'sentinel-ai',
    title: 'sentinel-ai',
    uid: 'snt_ai',
    priority: 'RR 10',
    language: 'C++17 (no ML runtime)',
    monitoredByHam: 'P0: CONDDEATH, CONDABNORMALDEATH, CONDHBEATMISSEDHIGH',
    summary: 'Extracts 33 window features and runs flat-array Isolation Forest (≤50 trees). Emits advisory to safety and progress heartbeat to HAM only after inference finishes.',
    ipcIn: ['Read-only SHM ring + pulse from feeder', 'model.bin (CRC32 + SHA-256 checked)'],
    ipcOut: ['MsgSend (TimerTimeout bounded) → safety.adv', 'ham_heartbeat() progress beat → HAM'],
    securityControls: ['S2: Maps SHM read-only (write faults via MMU)', 'S3: procmgr_ability() dropped, no spawn', 'S5: Refuses start on corrupt model.bin'],
    fmeaIds: ['F1', 'F2', 'F3', 'F4', 'F5', 'F10'],
    x: 340,
    y: 335,
  },
  {
    id: 'sentinel-safety',
    title: 'sentinel-safety',
    uid: 'snt_safety',
    priority: 'FIFO 50 (ctl) / FIFO 30 (adv)',
    language: 'C++17 safety subset (<2 kLOC)',
    monitoredByHam: 'P1: Restart with --boot-safe',
    summary: 'Isolated safety controller. Checks hard limits on raw frames with zero dependency on AI. Separate low-priority thread handles monotonic advisories. No heap after init, mlockall.',
    ipcIn: ['MsgReceive (ctl, FIFO 50) ← feeder', 'MsgReceive (adv, FIFO 30) ← ai (_msg_info UID checked)'],
    ipcOut: ['Heartbeat pulse + actuator cmd → plant', 'Atomic read-only SHM state → bridge'],
    securityControls: ['S1: Validates _msg_info pid/uid + CRC32 on every message', 'S7: Priority-isolated ctl thread survives advisory flood', 'P1/P2: Never MsgSends to AI; AI cannot clear SAFE'],
    fmeaIds: ['F3', 'F4', 'F6', 'F9'],
    x: 590,
    y: 210,
  },
  {
    id: 'sentinel-plant',
    title: 'sentinel-plant',
    uid: 'snt_plant',
    priority: 'FIFO 45',
    language: 'C++17',
    monitoredByHam: 'No (self-safing dead-man)',
    summary: 'Simulated coupled pump-motor actuator with an autonomous hardware-style dead-man timer. Forces actuator output to 0% if safety heartbeat stops.',
    ipcIn: ['Safety heartbeat pulse + actuator derate/SAFE cmd'],
    ipcOut: ['Event ring log on dead-man trip'],
    securityControls: ['FR-14: Independent defence-in-depth if sentinel-safety dies'],
    fmeaIds: ['F6'],
    x: 840,
    y: 210,
  },
  {
    id: 'sentinel-bridge',
    title: 'sentinel-bridge',
    uid: 'snt_bridge',
    priority: 'RR 8',
    language: 'C++17',
    monitoredByHam: 'Restart (non-critical)',
    summary: 'Drains lock-free shared-memory event ring and atomic safety state to host dashboard as one-way JSONL over TCP. Never parses inbound bytes.',
    ipcIn: ['Read-only atomic safety SHM + lock-free event ring'],
    ipcOut: ['One-way TCP JSONL stream → Host Dashboard (127.0.0.1)'],
    securityControls: ['S6: Strictly one-way; ignores any inbound bytes', 'S10: Dashboard binds localhost only, offline-ready'],
    fmeaIds: ['F11'],
    x: 720,
    y: 355,
  },
];

export const FMEA_ROWS = [
  { id: 'F1', failure: 'AI killed (SIGKILL)', detection: 'HAM CONDDEATH + safety timeout', response: 'HAM restart; ai_health LOST → OK', residual: 'Early-warning gap during outage' },
  { id: 'F2', failure: 'AI inference hang', detection: 'Progress heartbeat missed + timeout', response: 'HAM kill & restart', residual: 'Brief early-warning gap' },
  { id: 'F3', failure: 'AI false positive', detection: 'Hysteresis + k-of-m rule', response: 'Derate 50% only (no silent disable)', residual: 'Temporary availability loss' },
  { id: 'F4', failure: 'AI false negative', detection: 'Baseline benchmark (EWMA/Thresh)', response: 'Hard limits still latch SAFE', residual: 'Reduced lead time' },
  { id: 'F5', failure: 'AI crash loop', detection: '>R restarts in window W', response: 'QUARANTINED; rules-only continues', residual: 'No AI until operator intervention' },
  { id: 'F6', failure: 'Safety killed', detection: 'Plant dead-man + HAM CONDDEATH', response: 'Plant 0%; safety boots into SAFE', residual: 'Short dead-man window, measured' },
  { id: 'F7', failure: 'HAM dies', detection: 'HAM Guardian [V-06]', response: 'Guardian restarts HAM', residual: 'Brief unsupervised window' },
  { id: 'F8', failure: 'Feeder silent', detection: 'Safety frame timeout (T_sensor)', response: 'Mode → SAFE (latched)', residual: 'Availability loss' },
  { id: 'F9', failure: 'Advisory flood (DoS)', detection: 'Rate counter + priority split', response: 'Drop excess; FIFO 50 ctl unaffected', residual: 'Tested in S8 (P2)' },
  { id: 'F10', failure: 'Corrupt model.bin', detection: 'Magic, bounds, CRC32, SHA-256', response: 'AI refuses start; ai_health=LOST', residual: 'No crash loop; rules-only active' },
];

export const INITIAL_VERIFICATION_ITEMS: VerificationItem[] = [
  { id: 'V-01', question: 'SDP 8.0 installs on Ubuntu host; qcc cross-builds', expected: 'Yes on Ubuntu 22.04/24.04', fallback: 'Use Ubuntu VM/host', status: 'unverified', note: '' },
  { id: 'V-02', question: 'mkqnximage QEMU boots; SSH key-only reaches target', expected: 'Yes via virbr0', fallback: 'Fix libvirt bridge', status: 'unverified', note: '' },
  { id: 'V-03', question: 'ham in image; CONDDEATH fires for self-attached AI & restarts', expected: 'Yes via ham_attach_self', fallback: 'Custom image; disclose supervisor', status: 'unverified', note: '' },
  { id: 'V-04', question: 'Progress heartbeat misses when inference loop hangs', expected: 'CONDHBEATMISSEDHIGH fires', fallback: 'Heartbeat from inference loop only', status: 'unverified', note: '' },
  { id: 'V-05', question: 'dumper present; SIGSEGV writes core → CONDABNORMALDEATH', expected: 'Yes', fallback: 'Use CONDDEATH only', status: 'unverified', note: '' },
  { id: 'V-06', question: 'Kill ham → Guardian restarts it automatically', expected: 'Per HAM overview', fallback: 'Mark F7 not demoed', status: 'unverified', note: '' },
  { id: 'V-07', question: 'Separate advisory thread isolates FIFO 50 ctl thread on MsgReceive', expected: 'Zero ctl jitter under AI load', fallback: 'Single-thread bounded work', status: 'unverified', note: '' },
  { id: 'V-08', question: 'name_attach permissions + _msg_info uid/pid authentication', expected: 'Wrong UID rejected', fallback: 'Resource manager endpoint', status: 'unverified', note: '' },
  { id: 'V-09', question: 'Death condition re-armed after restart (kill twice test)', expected: 'HREARMAFTERRESTART or re-create', fallback: 'Re-create conditions in wrapper', status: 'unverified', note: '' },
  { id: 'V-10', question: 'Kernel tracelogger captures death/create events for T0–T5 check', expected: 'SAT tracelogger available', fallback: 'Skip trace cross-check, disclose', status: 'unverified', note: '' },
  { id: 'V-13', question: 'procmgr_ability() minimal privilege list per non-root UID', expected: 'Small ability set, no spawn', fallback: 'Keep root for hamcfg only', status: 'unverified', note: '' },
  { id: 'V-16', question: 'TimerTimeout bounds MsgSend from AI to safety.adv', expected: 'Bounded return on stall', fallback: 'Pulse-only AI → safety', status: 'unverified', note: '' },
];

export const MILESTONE_GATES = [
  { id: 'G0', days: 'Days 1–2', pass: 'qcc binary runs on QEMU via key-only SSH', killCriteria: 'Day-2 stop: fix env or switch to Ubuntu' },
  { id: 'G1', days: 'Days 3–7', pass: 'HAM restarts dummy process + T0..T5 timestamps exist', killCriteria: 'Build custom image or disclose fallback supervisor' },
  { id: 'G2', days: 'Days 8–14', pass: 'feeder → AI → safety e2e + C++/Python model parity green', killCriteria: 'Drop IForest → EWMA+threshold, keep exporter pipeline' },
  { id: 'G3', days: 'Days 15–21', pass: 'S1–S4 automated campaigns + host dashboard streaming live', killCriteria: 'Drop dashboard polish to CLI, keep campaigns' },
  { id: 'G4', days: 'Days 22–28', pass: 'Clean-machine run by second person + final report & video', killCriteria: 'Fix docs; never ship unverified setup instructions' },
];
