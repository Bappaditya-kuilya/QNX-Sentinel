#!/usr/bin/env bash
set -euo pipefail

# Launches the full QNX Sentinel stack on a QNX OS 8.0 target and runs a scripted
# autonomous recovery demo (S1 SIGKILL AI, S3 Hang AI, S7 SIGKILL Safety).
#
# Usage:
#   ./scripts/demo.sh root@192.168.56.101 [ssh_port] [scenario_bin]

TARGET="${1:-}"
PORT="${2:-22}"
SCENARIO="${3:-/opt/sentinel/data/A2_temp_drift.bin}"

if [[ -z "$TARGET" ]]; then
  echo "Usage: $0 <user@qnx-target-ip> [ssh_port=22] [scenario=/opt/sentinel/data/A2_temp_drift.bin]"
  exit 1
fi

echo "[demo] Starting QNX Sentinel stack on ${TARGET}..."
ssh -p "$PORT" "$TARGET" "sh -s" <<EOF
set -e
slay -f sentinel-feeder sentinel-ai sentinel-safety sentinel-plant sentinel-bridge 2>/dev/null || true
rm -f /tmp/sentinel_events.jsonl

# Ensure QNX High Availability Manager is running
pidin | grep -q '[h]am' || ham &
sleep 0.5

/opt/sentinel/bin/sentinel-init
/opt/sentinel/bin/sentinel-plant >/tmp/plant.log 2>&1 &
/opt/sentinel/bin/sentinel-safety --config /opt/sentinel/config/safety.conf >/tmp/safety.log 2>&1 &
sleep 0.4
/opt/sentinel/bin/sentinel-ai --model /opt/sentinel/models/model.bin >/tmp/ai.log 2>&1 &
/opt/sentinel/bin/sentinel-bridge --port 9100 --log /tmp/sentinel_events.jsonl >/tmp/bridge.log 2>&1 &
sleep 0.4
/opt/sentinel/bin/sentinel-hamcfg --bin-dir /opt/sentinel/bin --model /opt/sentinel/models/model.bin --config /opt/sentinel/config/safety.conf
/opt/sentinel/bin/sentinel-feeder --scenario ${SCENARIO} --loop >/tmp/feeder.log 2>&1 &
sleep 1.0
/opt/sentinel/bin/sentinelctl status
EOF

echo "[demo] Waiting 3s for steady-state NORMAL + AI OK..."
sleep 3
ssh -p "$PORT" "$TARGET" "/opt/sentinel/bin/sentinelctl status"

echo "[demo] Injecting S1 (SIGKILL sentinel-ai)..."
ssh -p "$PORT" "$TARGET" "/opt/sentinel/bin/sentinelctl inject kill-ai"
sleep 2.5
ssh -p "$PORT" "$TARGET" "/opt/sentinel/bin/sentinelctl status"

echo "[demo] Injecting S3 (Hang sentinel-ai via SIGUSR2 -> HAM heartbeat timeout)..."
ssh -p "$PORT" "$TARGET" "/opt/sentinel/bin/sentinelctl inject hang-ai"
sleep 3.5
ssh -p "$PORT" "$TARGET" "/opt/sentinel/bin/sentinelctl status"

echo "[demo] Recent recovery timeline events:"
ssh -p "$PORT" "$TARGET" "grep -E 'T0_|T1_|T2_|T3_|T4_|T5_' /tmp/sentinel_events.jsonl | tail -n 15"
