#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "qnx_sentinel/clock.hpp"
#include "qnx_sentinel/ipc.hpp"
#include "qnx_sentinel/shm_ring.hpp"
#include "sentinel/protocol.hpp"

namespace {

void print_usage() {
  std::fprintf(stdout,
               "Usage: sentinelctl <command>\n"
               "  status              Print current safety mode, AI health, PIDs, and jitter\n"
               "  reset               Send authenticated operator RESET to sentinel-safety\n"
#ifdef SENTINEL_FAULT_INJECTION
               "  inject kill-ai      Stamp T0 and send SIGKILL to sentinel-ai (S1)\n"
               "  inject segv-ai      Stamp T0 and send SIGUSR1 (SEGV) to sentinel-ai (S2)\n"
               "  inject hang-ai      Stamp T0 and send SIGUSR2 (hang) to sentinel-ai (S3)\n"
               "  inject kill-safety  Stamp T0 and send SIGKILL to sentinel-safety (S7)\n"
#endif
  );
}

int cmd_status() {
  const auto* state = qnx_sentinel::open_shm_ro<qnx_sentinel::SafetySharedState>(qnx_sentinel::kShmSafetyState);
  if (state == nullptr) {
    std::fprintf(stderr, "[sentinelctl] cannot open %s (is sentinel-init running?)\n", qnx_sentinel::kShmSafetyState);
    return 1;
  }

  const auto mode = static_cast<sentinel::SafetyMode>(state->mode.load(std::memory_order_acquire));
  const auto ai_health = static_cast<sentinel::AiHealth>(state->ai_health.load(std::memory_order_acquire));
  const double score = static_cast<double>(state->last_score_x10000.load(std::memory_order_acquire)) / 10000.0;

  std::fprintf(stdout,
               "mode=%s ai_health=%s actuator_pct=%u score=%.4f "
               "deadline_misses=%u jitter_us=%u max_jitter_us=%u "
               "safety_pid=%d ai_pid=%d ai_restarts=%u\n",
               sentinel::mode_to_str(mode),
               sentinel::ai_health_to_str(ai_health),
               static_cast<unsigned>(state->actuator_pct.load(std::memory_order_acquire)),
               score,
               static_cast<unsigned>(state->deadline_misses.load(std::memory_order_acquire)),
               static_cast<unsigned>(state->last_jitter_us.load(std::memory_order_acquire)),
               static_cast<unsigned>(state->max_jitter_us.load(std::memory_order_acquire)),
               static_cast<int>(state->safety_pid.load(std::memory_order_acquire)),
               static_cast<int>(state->ai_pid.load(std::memory_order_acquire)),
               static_cast<unsigned>(state->ai_restarts.load(std::memory_order_acquire)));
  return 0;
}

int cmd_reset() {
#ifdef __QNXNTO__
  const int coid = name_open(qnx_sentinel::kChanSafetyCmd, 0);
  if (coid < 0) {
    std::fprintf(stderr, "[sentinelctl] cannot open channel %s\n", qnx_sentinel::kChanSafetyCmd);
    return 1;
  }

  sentinel::ControlMsg msg{};
  msg.payload.cmd = static_cast<uint32_t>(sentinel::ControlCmd::Reset);
  msg.payload.reserved = 0u;
  sentinel::seal_message<sentinel::ControlMsg, sentinel::ControlPayload>(msg, sentinel::MsgType::Control, 1u);

  int32_t ack = -1;
  const int rc = qnx_sentinel::msg_send_bounded(coid, msg, ack, 250'000'000ull);
  (void)name_close(coid);

  if (rc < 0 || ack != 0) {
    std::fprintf(stderr, "[sentinelctl] RESET rejected by sentinel-safety (rc=%d, ack=%d)\n", rc, ack);
    return 1;
  }
  std::fprintf(stdout, "[sentinelctl] RESET accepted\n");
  return 0;
#else
  std::fprintf(stderr, "[sentinelctl] RESET requires QNX Neutrino IPC (__QNXNTO__)\n");
  return 1;
#endif
}

#ifdef SENTINEL_FAULT_INJECTION
int cmd_inject(const char* fault) {
  const auto* state = qnx_sentinel::open_shm_ro<qnx_sentinel::SafetySharedState>(qnx_sentinel::kShmSafetyState);
  auto* event_ring = qnx_sentinel::open_shm_rw<qnx_sentinel::EventShmRing>(qnx_sentinel::kShmEventRing);
  if (state == nullptr || event_ring == nullptr) {
    std::fprintf(stderr, "[sentinelctl] failed to open shared memory\n");
    return 1;
  }

  int32_t target_pid = 0;
  int sig = 0;
  int64_t scenario_id = 0;

  if (std::strcmp(fault, "kill-ai") == 0) {
    target_pid = state->ai_pid.load(std::memory_order_acquire);
    sig = SIGKILL;
    scenario_id = 1;
  } else if (std::strcmp(fault, "segv-ai") == 0) {
    target_pid = state->ai_pid.load(std::memory_order_acquire);
    sig = SIGUSR1;
    scenario_id = 2;
  } else if (std::strcmp(fault, "hang-ai") == 0) {
    target_pid = state->ai_pid.load(std::memory_order_acquire);
    sig = SIGUSR2;
    scenario_id = 3;
  } else if (std::strcmp(fault, "kill-safety") == 0) {
    target_pid = state->safety_pid.load(std::memory_order_acquire);
    sig = SIGKILL;
    scenario_id = 7;
  } else {
    std::fprintf(stderr, "[sentinelctl] unknown fault '%s'\n", fault);
    print_usage();
    return 1;
  }

  if (target_pid <= 1) {
    std::fprintf(stderr, "[sentinelctl] invalid target pid=%d for fault '%s'\n", target_pid, fault);
    return 1;
  }

  // Stamp T0 immediately before sending signal so T0..T5 recovery deltas are exact (PRD §10.6, FR-8).
  qnx_sentinel::push_event(event_ring, sentinel::EventSrc::Ctl, 3u, 900u, "T0_FAULT_INJECT", scenario_id, target_pid);
  if (kill(static_cast<pid_t>(target_pid), sig) != 0) {
    std::fprintf(stderr, "[sentinelctl] kill(%d, %d) failed\n", target_pid, sig);
    return 1;
  }

  std::fprintf(stdout, "[sentinelctl] injected %s -> pid=%d sig=%d (T0 stamped)\n", fault, target_pid, sig);
  return 0;
}
#endif

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    print_usage();
    return 1;
  }

  if (std::strcmp(argv[1], "status") == 0) {
    return cmd_status();
  }
  if (std::strcmp(argv[1], "reset") == 0) {
    return cmd_reset();
  }
  if (std::strcmp(argv[1], "inject") == 0) {
#ifdef SENTINEL_FAULT_INJECTION
    if (argc < 3) {
      print_usage();
      return 1;
    }
    return cmd_inject(argv[2]);
#else
    std::fprintf(stderr, "[sentinelctl] fault injection disabled in release build (Security S4)\n");
    return 1;
#endif
  }

  print_usage();
  return 1;
}
