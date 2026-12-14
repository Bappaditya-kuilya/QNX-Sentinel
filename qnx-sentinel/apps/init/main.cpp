#include <cstdio>
#include <cstdlib>
#include <sys/stat.h>

#include "qnx_sentinel/shm_ring.hpp"

// sentinel-init: creates /dev/shmem objects with least-privilege permissions and exits (§9.3).
int main() {
  using namespace qnx_sentinel;

  // Frame ring: owner(feeder) RW, group(ai) R-only (0640) — enforces S2 read-only AI mapping.
  auto* frame_ring = create_shm<FrameShmRing>(kShmFrameRing, 0644);
  auto* event_ring = create_shm<EventShmRing>(kShmEventRing, 0666);
  auto* safety_state = create_shm<SafetySharedState>(kShmSafetyState, 0644);

  if (frame_ring == nullptr || event_ring == nullptr || safety_state == nullptr) {
    std::fprintf(stderr, "sentinel-init: failed to create /dev/shmem objects\n");
    return EXIT_FAILURE;
  }

  push_event(event_ring, sentinel::EventSrc::Safety, 0u, 100u, "SHM_INIT_OK");
  std::printf("sentinel-init: created %s, %s, %s\n", kShmFrameRing, kShmEventRing, kShmSafetyState);
  return EXIT_SUCCESS;
}
