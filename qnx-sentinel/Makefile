# QNX Sentinel — Unified Build System (Host Tests + QNX OS 8.0 Cross-Compilation)
#
# Usage:
#   make test-host                                   # Compile & run C++17 core unit tests locally
#   make check-apps-host                             # Verify zero warnings on all 9 apps on host GCC
#   source ~/qnx800/qnxsdp-env.sh && make target     # Cross-compile for QNX x86_64 (release)
#   make target ARCH=aarch64le FAULT_INJECTION=1     # Cross-compile for Raspberry Pi 4 (dev/benchmark)

ARCH ?= x86_64
FAULT_INJECTION ?= 0

HOST_CXX ?= g++
QNX_CC ?= qcc
QNX_VARIANT := gcc_nto$(ARCH)

COMMON_WARN := -Wall -Wextra -Wconversion -Werror
CORE_INC := -Icore/include
QNX_INC := -Iqnx/include
COMMON_CXXFLAGS := -std=c++17 -O2 $(COMMON_WARN) $(CORE_INC)

ifeq ($(FAULT_INJECTION),1)
FI_FLAG := -DSENTINEL_FAULT_INJECTION
else
FI_FLAG :=
endif

HOST_BUILD := build/host
QNX_BUILD := build/qnx/$(ARCH)

APPS := init safety ai feeder plant bridge hamcfg mark ctl

.PHONY: all test-host check-apps-host target clean

all: test-host

$(HOST_BUILD):
	mkdir -p $(HOST_BUILD)

$(QNX_BUILD):
	mkdir -p $(QNX_BUILD)

test-host: $(HOST_BUILD)
	$(HOST_CXX) $(COMMON_CXXFLAGS) core/tests/test_core.cpp -o $(HOST_BUILD)/test_core -lm
	./$(HOST_BUILD)/test_core

# Compile all 9 apps on host GCC (non-__QNXNTO__ paths) to catch syntax/type/warning issues before qcc.
check-apps-host: $(HOST_BUILD)
	@for app in $(APPS); do \
		echo "[host-check] apps/$$app/main.cpp (FAULT_INJECTION=$(FAULT_INJECTION))"; \
		$(HOST_CXX) $(COMMON_CXXFLAGS) $(QNX_INC) $(FI_FLAG) -c apps/$$app/main.cpp -o $(HOST_BUILD)/$$app.o || exit 1; \
	done
	@echo "[host-check] all 9 apps compiled cleanly with zero warnings."

target: $(QNX_BUILD)
	@command -v $(QNX_CC) >/dev/null 2>&1 || { \
		echo "ERROR: '$(QNX_CC)' not found. Run: source ~/qnx800/qnxsdp-env.sh"; \
		exit 1; \
	}
	@echo "[qnx] Building 9 target binaries for $(QNX_VARIANT) (FAULT_INJECTION=$(FAULT_INJECTION))"
	$(QNX_CC) -V$(QNX_VARIANT) $(COMMON_CXXFLAGS) $(QNX_INC) apps/init/main.cpp -o $(QNX_BUILD)/sentinel-init
	$(QNX_CC) -V$(QNX_VARIANT) $(COMMON_CXXFLAGS) -fno-exceptions -fno-rtti $(QNX_INC) apps/safety/main.cpp -o $(QNX_BUILD)/sentinel-safety -lm
	$(QNX_CC) -V$(QNX_VARIANT) $(COMMON_CXXFLAGS) $(QNX_INC) $(FI_FLAG) apps/ai/main.cpp -o $(QNX_BUILD)/sentinel-ai -lham -lm
	$(QNX_CC) -V$(QNX_VARIANT) $(COMMON_CXXFLAGS) $(QNX_INC) apps/feeder/main.cpp -o $(QNX_BUILD)/sentinel-feeder -lm
	$(QNX_CC) -V$(QNX_VARIANT) $(COMMON_CXXFLAGS) $(QNX_INC) apps/plant/main.cpp -o $(QNX_BUILD)/sentinel-plant
	$(QNX_CC) -V$(QNX_VARIANT) $(COMMON_CXXFLAGS) $(QNX_INC) apps/bridge/main.cpp -o $(QNX_BUILD)/sentinel-bridge -lsocket
	$(QNX_CC) -V$(QNX_VARIANT) $(COMMON_CXXFLAGS) $(QNX_INC) apps/hamcfg/main.cpp -o $(QNX_BUILD)/sentinel-hamcfg -lham
	$(QNX_CC) -V$(QNX_VARIANT) $(COMMON_CXXFLAGS) $(QNX_INC) apps/mark/main.cpp -o $(QNX_BUILD)/sentinel-mark
	$(QNX_CC) -V$(QNX_VARIANT) $(COMMON_CXXFLAGS) $(QNX_INC) $(FI_FLAG) apps/ctl/main.cpp -o $(QNX_BUILD)/sentinelctl
	@echo "[qnx] Build complete: $(QNX_BUILD)/"

clean:
	rm -rf build
