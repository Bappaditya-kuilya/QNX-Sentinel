#include <atomic>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <vector>

#include "qnx_sentinel/clock.hpp"
#include "qnx_sentinel/ipc.hpp"
#include "qnx_sentinel/shm_ring.hpp"
#include "sentinel/crc32.hpp"
#include "sentinel/protocol.hpp"

using namespace sentinel;
using namespace qnx_sentinel;

namespace {

std::atomic<bool> g_running{true};
void on_sigterm(int) { g_running.store(false); }

bool load_scenario(const char* path, ScenarioFileHeader& hdr, std::vector<ScenarioDiskFrame>& frames) {
  std::ifstream ifs(path, std::ios::binary);
  if (!ifs) return false;
  if (!ifs.read(reinterpret_cast<char*>(&hdr), sizeof(hdr))) return false;
  if (hdr.magic != kScenarioMagic || hdr.version != 1u || hdr.channels != kNumChannels || hdr.n_frames == 0u) {
    return false;
  }
  frames.resize(hdr.n_frames);
  const std::size_t body_bytes = static_cast<std::size_t>(hdr.n_frames) * sizeof(ScenarioDiskFrame);
  if (!ifs.read(reinterpret_cast<char*>(frames.data()), static_cast<std::streamsize>(body_bytes))) {
    return false;
  }
  return crc32_bytes(frames.data(), body_bytes) == hdr.body_crc32;
}

}  // namespace

// sentinel-feeder: replays scenario.bin at 100 Hz; writes SPSC SHM ring + pulse for AI,
// and MsgSend raw frames to safety.ctl without ever blocking on AI (FR-2).
int main(int argc, char** argv) {
  std::signal(SIGTERM, on_sigterm);
  std::signal(SIGINT, on_sigterm);

  const char* scen_path = "/opt/sentinel/scenarios/drift.bin";
  bool loop_replay = true;
  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--scenario") == 0 && i + 1 < argc) {
      scen_path = argv[++i];
    } else if (std::strcmp(argv[i], "--once") == 0) {
      loop_replay = false;
    } else if (std::strcmp(argv[i], "--loop") == 0) {
      loop_replay = true;
    }
  }

  ScenarioFileHeader hdr{};
  std::vector<ScenarioDiskFrame> frames;
  if (!load_scenario(scen_path, hdr, frames)) {
    std::fprintf(stderr, "sentinel-feeder: invalid or missing scenario file %s\n", scen_path);
    return EXIT_FAILURE;
  }

  auto* frame_ring = open_shm_rw<FrameShmRing>(kShmFrameRing);
  auto* events = open_shm_rw<EventShmRing>(kShmEventRing);
  if (frame_ring == nullptr) {
    std::fprintf(stderr, "sentinel-feeder: failed to open frame ring\n");
    return EXIT_FAILURE;
  }

  push_event(events, EventSrc::Feeder, 0u, 501u, "FEEDER_START",
             static_cast<int64_t>(hdr.seed), static_cast<int64_t>(hdr.n_frames));

#ifdef __QNXNTO__
  (void)set_thread_rt_policy(SCHED_FIFO, 40);

  int safety_ctl_coid = name_open(kChanSafetyCtl, 0);
  int ai_wake_coid = name_open(kChanAiWake, 0);

  const uint64_t period_ns = 1'000'000'000ull / (hdr.rate_hz > 0u ? hdr.rate_hz : 100u);
  uint64_t next_wake_ns = monotonic_ns();
  uint32_t seq = 0u;
  std::size_t idx = 0u;

  while (g_running.load()) {
    next_wake_ns += period_ns;
    sleep_until_ns(next_wake_ns);

    const auto& src = frames[idx];
    FrameMsg msg{};
    msg.payload.t_ns = monotonic_ns();
    for (std::size_t c = 0; c < kNumChannels; ++c) {
      msg.payload.ch[c] = src.ch[c];
    }
    msg.payload.flags = 0u;
    seal_message<FrameMsg, FramePayload>(msg, MsgType::Frame, ++seq);

    // 1. Critical path: raw frame directly to safety.ctl
    if (safety_ctl_coid < 0) safety_ctl_coid = name_open(kChanSafetyCtl, 0);
    if (safety_ctl_coid >= 0) {
      int ack = 0;
      if (msg_send_bounded(safety_ctl_coid, msg, ack, 5'000'000ull) < 0) {
        name_close(safety_ctl_coid);
        safety_ctl_coid = -1;
      }
    }

    // 2. Non-blocking path: SPSC SHM write + pulse to AI (Principle P4)
    const uint64_t w = frame_ring->write_seq.load(std::memory_order_relaxed);
    frame_ring->slots[w & (kFrameRingCap - 1u)] = msg.payload;
    frame_ring->write_seq.store(w + 1ull, std::memory_order_release);

    if (ai_wake_coid < 0) ai_wake_coid = name_open(kChanAiWake, 0);
    if (ai_wake_coid >= 0) {
      if (MsgSendPulse(ai_wake_coid, -1, kPulseNewFrame, static_cast<int>(seq)) != 0) {
        // AI died or restarted: reconnect lazily, NEVER block feeder
        name_close(ai_wake_coid);
        ai_wake_coid = -1;
      }
    }

    ++idx;
    if (idx >= frames.size()) {
      if (!loop_replay) break;
      idx = 0u;
    }
  }

  if (safety_ctl_coid >= 0) name_close(safety_ctl_coid);
  if (ai_wake_coid >= 0) name_close(ai_wake_coid);
#else
  (void)loop_replay;
  std::printf("sentinel-feeder: loaded %zu frames (compile with qcc for QNX target).\n", frames.size());
#endif

  return EXIT_SUCCESS;
}
