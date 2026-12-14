#include <cstdint>
#include <cstdio>
#include <cstring>

#include "qnx_sentinel/ipc.hpp"
#include "qnx_sentinel/shm_ring.hpp"
#include "sentinel/protocol.hpp"

// Ultra-lightweight helper invoked by QNX HAM via ham_action_execute(..., HCONDNOWAIT)
// to stamp T1 (HAM failure detection timestamp) on CLOCK_MONOTONIC into EventShmRing (PRD §10.6, [V-03]).
int main(int argc, char** argv) {
  const char* tag = "T1_HAM_DETECT";
  const char* entity = "sentinel-ai";
  const char* reason = "death";

  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--tag") == 0 && i + 1 < argc) {
      tag = argv[++i];
    } else if (std::strcmp(argv[i], "--entity") == 0 && i + 1 < argc) {
      entity = argv[++i];
    } else if (std::strcmp(argv[i], "--reason") == 0 && i + 1 < argc) {
      reason = argv[++i];
    }
  }

  (void)qnx_sentinel::set_thread_rt_policy(SCHED_FIFO, 45);

  auto* event_ring = qnx_sentinel::open_shm_rw<qnx_sentinel::EventShmRing>(qnx_sentinel::kShmEventRing);
  if (event_ring == nullptr) {
    return 1;
  }

  int64_t entity_code = 0;
  if (std::strcmp(entity, "sentinel-ai") == 0) entity_code = 1;
  else if (std::strcmp(entity, "sentinel-safety") == 0) entity_code = 2;
  else if (std::strcmp(entity, "sentinel-bridge") == 0) entity_code = 3;

  int64_t reason_code = (std::strcmp(reason, "hb_missed") == 0) ? 2 : 1;

  qnx_sentinel::push_event(event_ring, sentinel::EventSrc::Mark, 2u, 101u, tag, entity_code, reason_code);
  return 0;
}
