#include <atomic>
#include <csignal>
#include <cstdio>
#include <cstdlib>

#include "qnx_sentinel/clock.hpp"
#include "qnx_sentinel/ipc.hpp"
#include "qnx_sentinel/shm_ring.hpp"

using namespace sentinel;
using namespace qnx_sentinel;

namespace {
std::atomic<bool> g_running{true};
void on_sigterm(int) { g_running.store(false); }
}  // namespace

// sentinel-plant (P1): simulated actuator with independent dead-man timer (FR-14).
// If safety heartbeat pulse is not received within 50 ms, plant forces output to 0% autonomously.
int main() {
  std::signal(SIGTERM, on_sigterm);
  std::signal(SIGINT, on_sigterm);

  auto* events = open_shm_rw<EventShmRing>(kShmEventRing);
  push_event(events, EventSrc::Plant, 0u, 601u, "PLANT_START");

#ifdef __QNXNTO__
  (void)set_thread_rt_policy(SCHED_FIFO, 45);
  name_attach_t* attach = name_attach(nullptr, kChanPlant, 0);
  if (attach == nullptr) {
    std::fprintf(stderr, "sentinel-plant: name_attach(%s) failed\n", kChanPlant);
    return EXIT_FAILURE;
  }

  uint32_t actuator_pct = 0u;
  bool dead_man_tripped = false;
  constexpr uint64_t kDeadManTimeoutNs = 50'000'000ull;  // 50 ms

  while (g_running.load()) {
    struct _pulse pulse {};
    uint64_t timeout = kDeadManTimeoutNs;
    struct sigevent ev {};
    SIGEV_UNBLOCK_INIT(&ev);
    (void)TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, &ev, &timeout, nullptr);

    const int rc = MsgReceivePulse(attach->chid, &pulse, sizeof(pulse), nullptr);
    if (rc == 0 && pulse.code == kPulseSafetyHeartbeat) {
      actuator_pct = static_cast<uint32_t>(pulse.value.sival_int);
      if (dead_man_tripped && actuator_pct > 0u) {
        dead_man_tripped = false;
        push_event(events, EventSrc::Plant, 1u, 603u, "PLANT_DEADMAN_CLEARED",
                   static_cast<int64_t>(actuator_pct));
      }
    } else if (!dead_man_tripped) {
      dead_man_tripped = true;
      actuator_pct = 0u;
      push_event(events, EventSrc::Plant, 3u, 602u, "PLANT_DEADMAN_TRIPPED", 0);
    }
  }

  name_detach(attach, 0);
#else
  std::printf("sentinel-plant: compile with qcc for QNX target.\n");
#endif
  return EXIT_SUCCESS;
}
