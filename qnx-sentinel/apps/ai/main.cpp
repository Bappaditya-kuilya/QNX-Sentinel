#include <atomic>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <unistd.h>
#include <vector>

#include "qnx_sentinel/clock.hpp"
#include "qnx_sentinel/ham_helper.hpp"
#include "qnx_sentinel/ipc.hpp"
#include "qnx_sentinel/shm_ring.hpp"
#include "sentinel/features.hpp"
#include "sentinel/iforest.hpp"
#include "sentinel/protocol.hpp"

using namespace sentinel;
using namespace qnx_sentinel;

namespace {

std::atomic<bool> g_running{true};
#ifdef SENTINEL_FAULT_INJECTION
std::atomic<bool> g_segv_injected{false};
std::atomic<bool> g_hang_injected{false};

void on_sigusr1(int) { g_segv_injected.store(true); }
void on_sigusr2(int) { g_hang_injected.store(true); }
#endif

void on_sigterm(int) { g_running.store(false); }

bool load_file_bytes(const char* path, std::vector<uint8_t>& out) {
  std::ifstream ifs(path, std::ios::binary | std::ios::ate);
  if (!ifs) return false;
  const auto sz = ifs.tellg();
  if (sz <= 0) return false;
  out.resize(static_cast<std::size_t>(sz));
  ifs.seekg(0, std::ios::beg);
  return static_cast<bool>(ifs.read(reinterpret_cast<char*>(out.data()), sz));
}

}  // namespace

int main(int argc, char** argv) {
  // Stamp T2 at the very first line of main() (PRD §9.9)
  auto* events = open_shm_rw<EventShmRing>(kShmEventRing);
  auto* shared = open_shm_rw<SafetySharedState>(kShmSafetyState);
  push_event(events, EventSrc::Ai, 0u, 302u, "T2_AI_MAIN", static_cast<int64_t>(getpid()));

  if (shared != nullptr) {
    shared->ai_pid.store(static_cast<int32_t>(getpid()), std::memory_order_release);
  }

  std::signal(SIGTERM, on_sigterm);
  std::signal(SIGINT, on_sigterm);
#ifdef SENTINEL_FAULT_INJECTION
  std::signal(SIGUSR1, on_sigusr1);  // Segfault injection (S2, dev-gated, FR-8 / S4)
  std::signal(SIGUSR2, on_sigusr2);  // Hang injection (S3, dev-gated, FR-8 / S4)
#endif

  const char* model_path = "/opt/sentinel/models/model.bin";
  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--model") == 0 && i + 1 < argc) {
      model_path = argv[++i];
    }
  }

  // Load and strictly CRC32/bounds-verify model.bin (S5 / S9)
  std::vector<uint8_t> model_bytes;
  IsolationForestEvaluator iforest;
  if (!load_file_bytes(model_path, model_bytes) ||
      !iforest.load_from_buffer(model_bytes.data(), model_bytes.size())) {
    push_event(events, EventSrc::Ai, 2u, 399u, "MODEL_CRC_REFUSED");
    std::fprintf(stderr, "sentinel-ai: model validation failed (%s); exiting cleanly.\n", model_path);
    return EXIT_FAILURE;
  }

  // Map frame ring strictly READ-ONLY (Security S2)
  const FrameShmRing* frame_ring = open_shm_ro<FrameShmRing>(kShmFrameRing);
  if (frame_ring == nullptr) {
    std::fprintf(stderr, "sentinel-ai: failed to open read-only frame ring\n");
    return EXIT_FAILURE;
  }

#ifdef __QNXNTO__
  (void)set_thread_rt_policy(SCHED_RR, 10);

  // Self-attach to HAM with progress heartbeat (250 ms period, low=2, high=4) [V-03][V-04]
  HamClient ham;
  (void)ham.attach_self("sentinel-ai", 250'000'000ull, 2, 4);

  // Drop privileges after init (Security S3)
  (void)drop_unprivileged_abilities();

  name_attach_t* wake_attach = name_attach(nullptr, kChanAiWake, 0);
  int safety_adv_coid = name_open(kChanSafetyAdv, 0);

  // Stamp T3: model loaded + HAM attached + IPC open (PRD §9.9)
  push_event(events, EventSrc::Ai, 1u, 303u, "T3_MODEL_READY",
             static_cast<int64_t>(iforest.model_id()));

  WindowFeatureExtractor extractor;
  uint64_t read_seq = frame_ring->write_seq.load(std::memory_order_acquire);
  uint32_t stride_counter = 0u;
  uint32_t adv_seq = 0u;

  while (g_running.load()) {
#ifdef SENTINEL_FAULT_INJECTION
    if (g_segv_injected.load()) {
      volatile int* null_ptr = nullptr;
      *null_ptr = 0xDEAD;  // Intentional SIGSEGV for S2 dumper test
    }
    if (g_hang_injected.load()) {
      // Simulate inference loop hang: process stays alive, progress heartbeat stops (FR-9 / S3)
      pause();
      continue;
    }
#endif

    // Wait for pulse from feeder (or 100 ms timeout)
    if (wake_attach != nullptr) {
      struct _pulse pulse {};
      uint64_t wait_ns = 100'000'000ull;
      struct sigevent ev {};
      SIGEV_UNBLOCK_INIT(&ev);
      (void)TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, &ev, &wait_ns, nullptr);
      (void)MsgReceivePulse(wake_attach->chid, &pulse, sizeof(pulse), nullptr);
    } else {
      usleep(10'000);
    }

    const uint64_t latest_seq = frame_ring->write_seq.load(std::memory_order_acquire);
    if (latest_seq > read_seq + kFrameRingCap) {
      read_seq = latest_seq - kFrameRingCap;
    }

    while (read_seq < latest_seq) {
      const FramePayload f = frame_ring->slots[read_seq & (kFrameRingCap - 1u)];
      ++read_seq;
      extractor.push(f);
      ++stride_counter;

      if (extractor.ready() && stride_counter >= kWindowStride) {
        stride_counter = 0u;

        const uint64_t t_start = monotonic_ns();
        const FeatureVector fv = extractor.compute();
        const float score = iforest.score(fv);
        const uint64_t t_end = monotonic_ns();
        const uint32_t infer_us = static_cast<uint32_t>((t_end > t_start ? (t_end - t_start) : 0ull) / 1000ull);

        if (safety_adv_coid < 0) {
          safety_adv_coid = name_open(kChanSafetyAdv, 0);
        }
        if (safety_adv_coid >= 0) {
          AdvisoryMsg adv{};
          adv.payload.window_end_t_ns = f.t_ns;
          adv.payload.score = score;
          adv.payload.model_id = iforest.model_id();
          adv.payload.infer_us = infer_us;
          seal_message<AdvisoryMsg, AdvisoryPayload>(adv, MsgType::Advisory, ++adv_seq);
          int ack = 0;
          (void)msg_send_bounded(safety_adv_coid, adv, ack, 50'000'000ull);
        }

        // Progress heartbeat emitted strictly AFTER completing inference window (FR-9)
        ham.beat_progress();
      }
    }
  }

  if (safety_adv_coid >= 0) name_close(safety_adv_coid);
  if (wake_attach != nullptr) name_detach(wake_attach, 0);
#else
  std::printf("sentinel-ai: built without __QNXNTO__; compile with qcc for QNX target.\n");
#endif

  return EXIT_SUCCESS;
}
