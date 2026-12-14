#!/usr/bin/env bash
set -euo pipefail

echo "=== QNX Sentinel Environment Check ==="
fail=0

check_cmd() {
  local name="$1"
  local required="$2"
  if command -v "$name" >/dev/null 2>&1; then
    echo "[OK]   $name -> $(command -v "$name")"
  else
    if [[ "$required" == "req" ]]; then
      echo "[MISS] $name (required)"
      fail=1
    else
      echo "[WARN] $name (optional / needed for target execution)"
    fi
  fi
}

check_cmd g++ req
check_cmd make req
check_cmd python3 req
check_cmd ssh opt
check_cmd scp opt
check_cmd qcc opt
check_cmd qemu-system-x86_64 opt

if [[ -n "${QNX_HOST:-}" && -n "${QNX_TARGET:-}" ]]; then
  echo "[OK]   QNX_HOST=$QNX_HOST"
  echo "[OK]   QNX_TARGET=$QNX_TARGET"
  if [[ -f "$QNX_TARGET/usr/include/ha/ham.h" ]]; then
    echo "[OK]   QNX HAM header found: $QNX_TARGET/usr/include/ha/ham.h"
  else
    echo "[WARN] $QNX_TARGET/usr/include/ha/ham.h not found (verify QNX HA package in Software Center)"
  fi
else
  echo "[WARN] QNX_HOST / QNX_TARGET not set. Run: source ~/qnx800/qnxsdp-env.sh"
fi

exit "$fail"
