#pragma once

#include <cstdint>
#include <pthread.h>
#include <sched.h>
#include <sys/mman.h>
#include <unistd.h>

#ifdef __QNXNTO__
#include <sys/dispatch.h>
#include <sys/neutrino.h>
#include <sys/procmgr.h>
#endif

namespace qnx_sentinel {

// Named QNX channels attached via name_attach() / opened via name_open() (§9.4, [V-08])
constexpr const char* kChanSafetyCtl = "sentinel/safety_ctl";
constexpr const char* kChanSafetyAdv = "sentinel/safety_adv";
constexpr const char* kChanSafetyCmd = "sentinel/safety_cmd";
constexpr const char* kChanAiWake = "sentinel/ai_wake";
constexpr const char* kChanPlant = "sentinel/plant";

#ifndef _PULSE_CODE_MINAVAIL
#define _PULSE_CODE_MINAVAIL 0
#endif

constexpr int8_t kPulseNewFrame = _PULSE_CODE_MINAVAIL + 1;
constexpr int8_t kPulseSafetyHeartbeat = _PULSE_CODE_MINAVAIL + 2;

inline bool set_thread_rt_policy(int policy, int priority) noexcept {
  struct sched_param sp {};
  sp.sched_priority = priority;
  return pthread_setschedparam(pthread_self(), policy, &sp) == 0;
}

inline bool lock_process_memory() noexcept {
  return mlockall(MCL_CURRENT | MCL_FUTURE) == 0;
}

#ifdef __QNXNTO__

// Drop root abilities after startup initialization (Security Threat S3, [V-13]).
inline bool drop_unprivileged_abilities() noexcept {
  const int rc = procmgr_ability(
      0,
      PROCMGR_ADN_NONROOT | PROCMGR_AOP_DENY | PROCMGR_AID_SPAWN,
      PROCMGR_ADN_NONROOT | PROCMGR_AOP_DENY | PROCMGR_AID_SETUID,
      PROCMGR_ADN_NONROOT | PROCMGR_AOP_DENY | PROCMGR_AID_SETGID,
      PROCMGR_ADN_NONROOT | PROCMGR_AOP_LOCK | PROCMGR_AID_EOL);
  return rc == 0;
}

// Validate peer UID on MsgReceive() using kernel-supplied _msg_info (Security Threat S1).
[[nodiscard]] inline bool check_client_uid(const struct _msg_info& info, uid_t expected_uid, bool allow_root = true) noexcept {
  struct _client_info cinfo {};
  if (ConnectClientInfoExt(info.scoid, &cinfo, 0) != 0) {
    return false;
  }
  const uid_t euid = cinfo.cred.euid;
  if (allow_root && euid == 0u) return true;
  return euid == expected_uid;
}

// Bounded MsgSend with TimerTimeout (PRD §9.4, [V-16]).
template <typename ReqT, typename RespT>
[[nodiscard]] inline int msg_send_bounded(int coid, const ReqT& req, RespT& resp, uint64_t timeout_ns) noexcept {
  struct sigevent ev {};
  SIGEV_UNBLOCK_INIT(&ev);
  if (TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY, &ev, &timeout_ns, nullptr) != 0) {
    return -1;
  }
  return MsgSend(coid, &req, sizeof(ReqT), &resp, sizeof(RespT));
}

#endif

}  // namespace qnx_sentinel
