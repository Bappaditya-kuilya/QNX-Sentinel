#pragma once

#include <cstdint>

#ifdef __QNXNTO__
#include <ha/ham.h>
#endif

namespace qnx_sentinel {

// Thin wrapper over QNX SDP 8.0 High Availability Manager (<ha/ham.h>, link -lham).
// Proves [V-03] self-attach, [V-04] progress heartbeat, and [V-09] re-arming.
class HamClient {
 public:
  [[nodiscard]] bool attach_self(const char* entity_name, uint64_t hb_period_ns, int hb_low, int hb_high) noexcept {
#ifdef __QNXNTO__
    if (ham_connect(0) != 0) {
      return false;
    }
    connected_ = true;
    ehdl_ = ham_attach_self(entity_name, hb_period_ns, hb_low, hb_high, 0);
    return ehdl_ != nullptr;
#else
    (void)entity_name;
    (void)hb_period_ns;
    (void)hb_low;
    (void)hb_high;
    return false;
#endif
  }

  // Must ONLY be called from the inference loop after a window completes (FR-9).
  void beat_progress() noexcept {
#ifdef __QNXNTO__
    if (ehdl_ != nullptr) {
      (void)ham_heartbeat();
    }
#endif
  }

  void detach() noexcept {
#ifdef __QNXNTO__
    if (ehdl_ != nullptr) {
      (void)ham_detach_self(ehdl_, 0);
      ehdl_ = nullptr;
    }
    if (connected_) {
      (void)ham_disconnect(0);
      connected_ = false;
    }
#endif
  }

  ~HamClient() { detach(); }

 private:
#ifdef __QNXNTO__
  ham_entity_t* ehdl_{nullptr};
  bool connected_{false};
#endif
};

}  // namespace qnx_sentinel
