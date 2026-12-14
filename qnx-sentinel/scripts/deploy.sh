#!/usr/bin/env bash
set -euo pipefail

# Deploys QNX Sentinel binaries, config, model.bin, and demo scenarios to a running
# QNX OS 8.0 target over SSH/SCP (following the QNX SDP 8.0 Quickstart workflow).
#
# Usage:
#   ./scripts/deploy.sh root@192.168.56.101 [ssh_port] [arch]

TARGET="${1:-}"
PORT="${2:-22}"
ARCH="${3:-x86_64}"

if [[ -z "$TARGET" ]]; then
  echo "Usage: $0 <user@qnx-target-ip> [ssh_port=22] [arch=x86_64]"
  exit 1
fi

BIN_DIR="build/qnx/${ARCH}"
if [[ ! -x "$BIN_DIR/sentinel-safety" ]]; then
  echo "ERROR: Missing QNX binaries in $BIN_DIR. Build first with:"
  echo "  source ~/qnx800/qnxsdp-env.sh && make target ARCH=${ARCH} FAULT_INJECTION=1"
  exit 1
fi

echo "[deploy] Creating /opt/sentinel directories on ${TARGET}..."
ssh -p "$PORT" "$TARGET" "mkdir -p /opt/sentinel/bin /opt/sentinel/config /opt/sentinel/models /opt/sentinel/data"

echo "[deploy] Copying binaries..."
scp -P "$PORT" "$BIN_DIR"/* "${TARGET}:/opt/sentinel/bin/"

echo "[deploy] Copying safety.conf..."
scp -P "$PORT" config/safety.conf "${TARGET}:/opt/sentinel/config/safety.conf"

if [[ -f models/model.bin ]]; then
  echo "[deploy] Copying models/model.bin..."
  scp -P "$PORT" models/model.bin "${TARGET}:/opt/sentinel/models/model.bin"
else
  echo "[WARN] models/model.bin not found — generate via host/datagen.py and host/train.py"
fi

if [[ -d data/demo ]]; then
  echo "[deploy] Copying demo scenarios..."
  scp -P "$PORT" data/demo/*.bin "${TARGET}:/opt/sentinel/data/"
fi

ssh -p "$PORT" "$TARGET" "chmod +x /opt/sentinel/bin/*"
echo "[deploy] Done. Verify on target with: ssh -p $PORT $TARGET '/opt/sentinel/bin/sentinelctl status'"
