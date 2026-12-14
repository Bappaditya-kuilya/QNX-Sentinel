#include <atomic>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <pthread.h>
#include <sstream>
#include <unistd.h>

#include "qnx_sentinel/clock.hpp"
#include "qnx_sentinel/ipc.hpp"
#include "qnx_sentinel/shm_ring.hpp"
#include "sentinel/config.hpp"
#include "sentinel/protocol.hpp"
#include "sentinel/safety_fsm.hpp"

using namespace sentinel;
using namespace qnx_sentinel;

namespace {

std::atomic<bool> g_running{true};
#ifdef __QNXNTO__
pthread_mutex_t g_fsm_mtx = PTHREAD_MUTEX_INITIALIZER;
int g_plant_coid = -1;
#endif
SafetyFsm* g_fsm = nullptr;
EventShmRing* g_events = nullptr;
SafetySharedState* g_shared = nullptr;
std::atomic<uint32_t> g_last_score_x10000{0u};

void on_sigterm(int) { g_running.store(false); }

void publish_shared_state() noexcept {
  if (g_shared == nullptr || g_fsm == nullptr) return;
  g_shared->last_update_ns.store(monotonic_ns(), std::memory_order_release);
  g_shared->mode.store(static_cast<uint32_t>(g_fsm->mode()), std::memory_order_release);
  g_shared->ai_health.store(static_cast<uint32_t>(g_fsm->ai_health()), std::memory_order_release);
  g_shared->actuator_pct.store(g_fsm->actuator_pct(), std::memory_order_release);
  g_shared->safety_pid.store(static_cast<int32_t>(getpid()), std::memory_order_release);
  g_shared->last_score_x10000.store(g_last_score_x10000.load(std::memory_order_relaxed), std::memory_order_release);
}

#ifdef __QNXNTO__

// Low-priority advisory receive thread (FIFO 30) — isolates FIFO 50 control thread ([V-07]).
void* advisory_thread_fn(void*) {
  (void)set_thread_rt_policy(SCHED_FIFO, 30);

  name_attach_t* attach = name_attach(nullptr, kChanSafetyAdv, 0);
  if (attach == nullptr) {
    std::fprintf(stderr, "sentinel-safety: name_attach(%s) failed\n", kChanSafetyAdv);
    return nullptr;
  }

  AdvisoryMsg msg{};
  struct _msg_info info {};

  while (g_running.load()) {
    const int rcvid = MsgReceive(attach->chid, &msg, sizeof(msg), &info);
    if (rcvid < 0) continue;
    if (rcvid == 0) continue;  // pulse

    int reply_code = 0;
    if (!validate_message<AdvisoryMsg, AdvisoryPayload>(msg, MsgType::Advisory)) {
      reply_code = -1;
    } else {
      const uint64_t now = monotonic_ns();
      g_last_score_x10000.store(static_cast<uint32_t>(msg.payload.score * 10000.0f), std::memory_order_relaxed);

      pthread_mutex_lock(&g_fsm_mtx);
      const FsmStepResult res = g_fsm->on_advisory(msg.payload, now);
      if (res.first_valid_advisory_after_lost) {
        push_event(g_events, EventSrc::Safety, 1u, 404u, "T4_SERVICE_RESTORED",
                   static_cast<int64_t>(info.pid), static_cast<int64_t>(msg.payload.infer_us));
      }
      if (res.ai_health_changed && g_fsm->ai_health() == AiHealth::Ok) {
        push_event(g_events, EventSrc::Safety, 1u, 405u, "T5_AI_HEALTH_OK",
                   static_cast<int64_t>(info.pid));
      }
      if (res.mode_changed) {
        push_event(g_events, EventSrc::Safety, 2u, static_cast<uint16_t>(res.reason),
                   mode_to_str(g_fsm->mode()), static_cast<int64_t>(g_fsm->actuator_pct()));
      }
      publish_shared_state();
      pthread_mutex_unlock(&g_fsm_mtx);
    }

    (void)MsgReply(rcvid, reply_code, nullptr, 0);
  }

  name_detach(attach, 0);
  return nullptr;
}

// Operator control thread (RESET / STATUS from sentinelctl via SSH).
void* control_cmd_thread_fn(void*) {
  name_attach_t* attach = name_attach(nullptr, kChanSafetyCmd, 0);
  if (attach == nullptr) return nullptr;

  ControlMsg msg{};
  struct _msg_info info {};
  while (g_running.load()) {
    const int rcvid = MsgReceive(attach->chid, &msg, sizeof(msg), &info);
    if (rcvid <= 0) continue;

    int reply = -1;
    if (validate_message<ControlMsg, ControlPayload>(msg, MsgType::Control) &&
        check_client_uid(info, 0u, true)) {
      if (msg.payload.cmd == static_cast<uint32_t>(ControlCmd::Reset)) {
        pthread_mutex_lock(&g_fsm_mtx);
        const auto res = g_fsm->on_operator_reset();
        publish_shared_state();
        pthread_mutex_unlock(&g_fsm_mtx);
        reply = res.mode_changed ? 0 : 1;
        push_event(g_events, EventSrc::Safety, res.mode_changed ? 1u : 2u,
                   static_cast<uint16_t>(res.reason),
                   res.mode_changed ? "OPERATOR_RESET_OK" : "OPERATOR_RESET_REJECTED");
      } else {
        reply = 0;
      }
    }
    (void)MsgReply(rcvid, reply, nullptr, 0);
  }

  name_detach(attach, 0);
  return nullptr;
}

#endif

}  // namespace

int main(int argc, char** argv) {
  std::signal(SIGTERM, on_sigterm);
  std::signal(SIGINT, on_sigterm);

  bool boot_safe = false;
  const char* conf_path = "/opt/sentinel/config/safety.conf";
  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--boot-safe") == 0) {
      boot_safe = true;
    } else if (std::strcmp(argv[i], "--config") == 0 && i + 1 < argc) {
      conf_path = argv[++i];
    }
  }

  SafetyConfig cfg{};
  {
    std::ifstream ifs(conf_path);
    if (ifs) {
      std::ostringstream oss;
      oss << ifs.rdbuf();
      (void)parse_safety_config(oss.str(), cfg);
    }
  }

  g_events = open_shm_rw<EventShmRing>(kShmEventRing);
  g_shared = open_shm_rw<SafetySharedState>(kShmSafetyState);

  static SafetyFsm fsm_storage(cfg, boot_safe);
  g_fsm = &fsm_storage;
  publish_shared_state();

  push_event(g_events, EventSrc::Safety, boot_safe ? 2u : 0u, boot_safe ? 202u : 201u,
             boot_safe ? "SAFETY_BOOT_SAFE" : "SAFETY_BOOT_START");

#ifdef __QNXNTO__
  // Lock pages before entering real-time loop (NFR-2: no heap allocation after init).
  (void)lock_process_memory();
  (void)set_thread_rt_policy(SCHED_FIFO, 50);

  pthread_t adv_tid{};
  pthread_t cmd_tid{};
  (void)pthread_create(&adv_tid, nullptr, advisory_thread_fn, nullptr);
  (void)pthread_create(&cmd_tid, nullptr, control_cmd_thread_fn, nullptr);

  name_attach_t* ctl_attach = name_attach(nullptr, kChanSafetyCtl, 0);
  if (ctl_attach == nullptr) {
    std::fprintf(stderr, "sentinel-safety: name_attach(%s) failed\n", kChanSafetyCtl);
    return EXIT_FAILURE;
  }

  g_plant_coid = name_open(kChanPlant, 0);

  FrameMsg fmsg{};
  struct _msg_info info {};
  uint64_t prev_loop_ns = monotonic_ns();
  constexpr uint64_t kExpectedPeriodNs = 10'000'000ull;  // 10 ms (100 Hz)
  constexpr uint64_t kBudgetNs = 2'000'000ull;           // 2 ms budget (NFR-1)

  while (g_running.load()) {
    uint64_t recv_timeout = 20'000'000ull;  // 20 ms watchdog wake
    struct sigevent ev {};
    SIGEV_UNBLOCK_INIT(&ev);
    (void)TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, &ev, &recv_timeout, nullptr);

    const int rcvid = MsgReceive(ctl_attach->chid, &fmsg, sizeof(fmsg), &info);
    const uint64_t now = monotonic_ns();

    if (rcvid > 0) {
      const bool valid = validate_message<FrameMsg, FramePayload>(fmsg, MsgType::Frame);
      (void)MsgReply(rcvid, valid ? 0 : -1, nullptr, 0);

      if (valid) {
        const uint64_t period_ns = (now > prev_loop_ns) ? (now - prev_loop_ns) : kExpectedPeriodNs;
        prev_loop_ns = now;
        const uint64_t jitter_ns = (period_ns > kExpectedPeriodNs) ? (period_ns - kExpectedPeriodNs)
                                                                   : (kExpectedPeriodNs - period_ns);
        const uint32_t jitter_us = static_cast<uint32_t>(jitter_ns / 1000ull);
        if (g_shared != nullptr) {
          g_shared->last_jitter_us.store(jitter_us, std::memory_order_relaxed);
          uint32_t cur_max = g_shared->max_jitter_us.load(std::memory_order_relaxed);
          if (jitter_us > cur_max) {
            g_shared->max_jitter_us.store(jitter_us, std::memory_order_relaxed);
          }
          if (jitter_ns > kBudgetNs) {
            g_shared->deadline_misses.fetch_add(1u, std::memory_order_relaxed);
          }
        }

        pthread_mutex_lock(&g_fsm_mtx);
        const auto res = g_fsm->on_frame(fmsg.payload, now);
        const uint32_t act = g_fsm->actuator_pct();
        if (res.mode_changed) {
          push_event(g_events, EventSrc::Safety, g_fsm->mode() == SafetyMode::Safe ? 3u : 1u,
                     static_cast<uint16_t>(res.reason), mode_to_str(g_fsm->mode()),
                     static_cast<int64_t>(act));
        }
        publish_shared_state();
        pthread_mutex_unlock(&g_fsm_mtx);

        // Send heartbeat pulse + actuator pct to plant dead-man timer (FR-14)
        if (g_plant_coid >= 0) {
          (void)MsgSendPulse(g_plant_coid, -1, kPulseSafetyHeartbeat, static_cast<int>(act));
        }
      }
    }

    // Periodic independent timeout checks (sensor silence + AI advisory timeout)
    pthread_mutex_lock(&g_fsm_mtx);
    const auto to = g_fsm->check_timeouts(now);
    if (to.mode_changed) {
      push_event(g_events, EventSrc::Safety, 3u, static_cast<uint16_t>(to.reason),
                 "MODE_SAFE_TIMEOUT");
    }
    if (to.ai_health_changed) {
      push_event(g_events, EventSrc::Safety, 2u, static_cast<uint16_t>(to.reason),
                 "AI_ADVISORY_TIMEOUT");
    }
    publish_shared_state();
    pthread_mutex_unlock(&g_fsm_mtx);
  }

  name_detach(ctl_attach, 0);
  if (g_plant_coid >= 0) name_close(g_plant_coid);
  pthread_join(adv_tid, nullptr);
  pthread_join(cmd_tid, nullptr);
#else
  std::printf("sentinel-safety: built without __QNXNTO__; compile with qcc for QNX target.\n");
#endif

  return EXIT_SUCCESS;
}
