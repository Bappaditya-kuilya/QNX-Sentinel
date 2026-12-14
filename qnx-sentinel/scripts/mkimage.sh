#!/usr/bin/env bash
set -euo pipefail

# Packages the compiled QNX Sentinel binaries, config, model, and demo scenarios into
# a clean deployment bundle ready for scp or QNX mkqnximage overlay.

ARCH="${ARCH:-x86_64}"
BUNDLE_DIR="build/bundle_${ARCH}"
BIN_DIR="build/qnx/${ARCH}"

if [[ ! -d "$BIN_DIR" ]]; then
  echo "ERROR: $BIN_DIR not found. Run: source ~/qnx800/qnxsdp-env.sh && make target ARCH=$ARCH FAULT_INJECTION=1"
  exit 1
fi

rm -rf "$BUNDLE_DIR"
mkdir -p "$BUNDLE_DIR/opt/sentinel/bin" "$BUNDLE_DIR/opt/sentinel/config" \
         "$BUNDLE_DIR/opt/sentinel/models" "$BUNDLE_DIR/opt/sentinel/data"

cp -a "$BIN_DIR"/* "$BUNDLE_DIR/opt/sentinel/bin/"
cp -a config/safety.conf "$BUNDLE_DIR/opt/sentinel/config/"

if [[ -f models/model.bin ]]; then
  cp -a models/model.bin "$BUNDLE_DIR/opt/sentinel/models/"
else
  echo "[WARN] models/model.bin not found yet. Run: python3 host/datagen.py && python3 host/train.py"
fi

if [[ -d data/demo ]]; then
  cp -a data/demo/*.bin "$BUNDLE_DIR/opt/sentinel/data/" 2>/dev/null || true
fi

TAR_OUT="build/qnx-sentinel-${ARCH}.tar.gz"
tar -czf "$TAR_OUT" -C "$BUNDLE_DIR" opt
echo "[mkimage] Created deployment archive: $TAR_OUT"
echo "[mkimage] To build a bootable QNX 8.0 QEMU image with SDP 8.0 installed:"
echo "          mkqnximage --type=qemu --arch=${ARCH} --ssh-ident=~/.ssh/id_rsa.pub"
