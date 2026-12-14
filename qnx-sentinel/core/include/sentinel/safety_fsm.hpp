#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include "sentinel/protocol.hpp"

namespace sentinel {

// Safety subset C++17: ZERO heap allocation, NO exceptions, NO RTTI, NO recursion (NFR-2, NFR-3).
struct HardLimits {
  std::array<float, kNumChannels> high{22.5f, 4.2f, 92.0f, 1750.0f, 560.0f};
  std::array<float, kNumChannels> low{0.5f, 0.0f, 10.0f, 0.0f, 100.0f};
};

struct SafetyConfig {
  HardLimits limits{};
  float theta_alert{0.60f};
  float theta_clear{0.52f};
  uint32_t k_of_m_k{3u};
  uint32_t k_of_m_m{5u};
  uint32_t clear_consecutive{20u};
  uint64_t t_alert_ns{10'000'000'000ull};   // 10 s
  uint32_t debounce_hard_limit{3u};
  uint64_t t_sensor_ns{50'000'000ull};      // 50 ms
  uint64_t t_ai_ns{500'000'000ull};         // 500 ms
  uint32_t n_ok_recover{10u};
  uint32_t boot_valid_frames{5u};
  uint32_t crash_loop_max_restarts{3u};
  uint64_t crash_loop_window_ns{15'000'000'000ull};  // 15 s
};

enum class TransitionReason : uint16_t {
  None = 0,
  BootSelftestOk = 1,
  BootIntoSafe = 2,
  AiAdvisoryAlert = 3,
  AiAdvisoryHysteresisClear = 4,
  AlertHoldTimeout = 5,
  HardLimitBreach = 6,
  SensorFrameTimeout = 7,
  OperatorResetAccepted = 8,
  OperatorResetRejected = 9,
  AiAdvisoryTimeout = 10,
  AiHealthRestored = 11,
  AiQuarantined = 12,
};

struct FsmStepResult {
  bool mode_changed{false};
  bool ai_health_changed{false};
  bool first_valid_advisory_after_lost{false};
  TransitionReason reason{TransitionReason::None};
};

class SafetyFsm {
 public:
  explicit SafetyFsm(const SafetyConfig& cfg = SafetyConfig{}, bool boot_safe = false) noexcept
      : cfg_(cfg), booted_safe_(boot_safe) {
    if (boot_safe) {
      mode_ = SafetyMode::Safe;
      actuator_pct_ = 0u;
    } else {
      mode_ = SafetyMode::Boot;
      actuator_pct_ = 100u;
    }
  }

  [[nodiscard]] SafetyMode mode() const noexcept { return mode_; }
  [[nodiscard]] AiHealth ai_health() const noexcept { return ai_health_; }
  [[nodiscard]] uint32_t actuator_pct() const noexcept { return actuator_pct_; }

  [[nodiscard]] bool is_hard_limit_breached(const FramePayload& frame) const noexcept {
    for (std::size_t c = 0; c < kNumChannels; ++c) {
      if (frame.ch[c] >= cfg_.limits.high[c] || frame.ch[c] <= cfg_.limits.low[c]) {
        return true;
      }
    }
    return false;
  }

  // Raw frame evaluation on FIFO 50 control thread (independent of AI, FR-4).
  [[nodiscard]] FsmStepResult on_frame(const FramePayload& frame, uint64_t now_ns) noexcept {
    FsmStepResult res{};
    last_frame_ns_ = now_ns;
    has_frame_ = true;
    last_frame_ = frame;

    const bool breached = is_hard_limit_breached(frame);
    if (breached) {
      ++hard_limit_streak_;
      if (hard_limit_streak_ >= cfg_.debounce_hard_limit && mode_ != SafetyMode::Safe) {
        mode_ = SafetyMode::Safe;
        actuator_pct_ = 0u;
        alert_entered_ns_ = 0u;
        res.mode_changed = true;
        res.reason = TransitionReason::HardLimitBreach;
        return res;
      }
    } else {
      hard_limit_streak_ = 0u;
    }

    if (mode_ == SafetyMode::Boot) {
      if (booted_safe_) {
        mode_ = SafetyMode::Safe;
        actuator_pct_ = 0u;
        res.mode_changed = true;
        res.reason = TransitionReason::BootIntoSafe;
      } else if (!breached) {
        ++boot_frame_count_;
        if (boot_frame_count_ >= cfg_.boot_valid_frames) {
          mode_ = SafetyMode::Normal;
          actuator_pct_ = 100u;
          res.mode_changed = true;
          res.reason = TransitionReason::BootSelftestOk;
        }
      }
    } else if (mode_ == SafetyMode::Alert && alert_entered_ns_ > 0u) {
      if (now_ns >= alert_entered_ns_ && (now_ns - alert_entered_ns_) >= cfg_.t_alert_ns) {
        mode_ = SafetyMode::Safe;
        actuator_pct_ = 0u;
        alert_entered_ns_ = 0u;
        res.mode_changed = true;
        res.reason = TransitionReason::AlertHoldTimeout;
      }
    }

    return res;
  }

  // Monotonic AI advisory evaluation (FR-6 / Principle P2):
  // Can NEVER clear SAFE or relax a hard limit.
  [[nodiscard]] FsmStepResult on_advisory(const AdvisoryPayload& adv, uint64_t now_ns) noexcept {
    FsmStepResult res{};
    last_advisory_ns_ = now_ns;
    has_advisory_ = true;

    if (ai_health_ == AiHealth::Lost) {
      if (consecutive_ok_after_lost_ == 0u) {
        res.first_valid_advisory_after_lost = true;
      }
      ++consecutive_ok_after_lost_;
      if (consecutive_ok_after_lost_ >= cfg_.n_ok_recover) {
        ai_health_ = AiHealth::Ok;
        res.ai_health_changed = true;
        res.reason = TransitionReason::AiHealthRestored;
      }
    }

    // Hard safety invariant: SAFE and BOOT can NEVER be exited by AI advisories.
    if (mode_ == SafetyMode::Safe || mode_ == SafetyMode::Boot) {
      return res;
    }

    const uint32_t m = (cfg_.k_of_m_m > 0u && cfg_.k_of_m_m <= kMaxKofM) ? cfg_.k_of_m_m : 5u;
    advisory_hits_[adv_head_] = (adv.score >= cfg_.theta_alert) ? 1u : 0u;
    adv_head_ = (adv_head_ + 1u) % m;
    if (adv_count_ < m) ++adv_count_;

    uint32_t hits = 0u;
    for (uint32_t i = 0; i < adv_count_; ++i) {
      hits += advisory_hits_[i];
    }

    if (mode_ == SafetyMode::Normal && hits >= cfg_.k_of_m_k) {
      mode_ = SafetyMode::Alert;
      actuator_pct_ = 50u;
      alert_entered_ns_ = now_ns;
      clear_streak_ = 0u;
      res.mode_changed = true;
      res.reason = TransitionReason::AiAdvisoryAlert;
    } else if (mode_ == SafetyMode::Alert) {
      if (adv.score < cfg_.theta_clear) {
        ++clear_streak_;
        if (clear_streak_ >= cfg_.clear_consecutive) {
          mode_ = SafetyMode::Normal;
          actuator_pct_ = 100u;
          alert_entered_ns_ = 0u;
          clear_streak_ = 0u;
          adv_count_ = 0u;
          res.mode_changed = true;
          res.reason = TransitionReason::AiAdvisoryHysteresisClear;
        }
      } else {
        clear_streak_ = 0u;
      }
    }

    return res;
  }

  // Dual-liveness independent timeout checks (Principle P3).
  // Note: ai_health transition NEVER modifies safety mode.
  [[nodiscard]] FsmStepResult check_timeouts(uint64_t now_ns) noexcept {
    FsmStepResult res{};

    if (has_frame_ && mode_ != SafetyMode::Safe && mode_ != SafetyMode::Boot) {
      if (now_ns > last_frame_ns_ && (now_ns - last_frame_ns_) > cfg_.t_sensor_ns) {
        mode_ = SafetyMode::Safe;
        actuator_pct_ = 0u;
        res.mode_changed = true;
        res.reason = TransitionReason::SensorFrameTimeout;
        return res;
      }
    }

    if (has_advisory_ && ai_health_ == AiHealth::Ok) {
      if (now_ns > last_advisory_ns_ && (now_ns - last_advisory_ns_) > cfg_.t_ai_ns) {
        ai_health_ = AiHealth::Lost;
        consecutive_ok_after_lost_ = 0u;
        res.ai_health_changed = true;
        res.reason = TransitionReason::AiAdvisoryTimeout;
      }
    }

    return res;
  }

  // Crash-loop quarantine guard (FR-16).
  [[nodiscard]] FsmStepResult on_ai_restart_observed(uint64_t now_ns) noexcept {
    FsmStepResult res{};
    restart_ring_[restart_head_] = now_ns;
    restart_head_ = (restart_head_ + 1u) % kMaxRestartRing;
    if (restart_count_ < kMaxRestartRing) ++restart_count_;

    uint32_t recent = 0u;
    for (uint32_t i = 0; i < restart_count_; ++i) {
      if (now_ns >= restart_ring_[i] && (now_ns - restart_ring_[i]) <= cfg_.crash_loop_window_ns) {
        ++recent;
      }
    }

    if (recent >= cfg_.crash_loop_max_restarts && ai_health_ != AiHealth::Quarantined) {
      ai_health_ = AiHealth::Quarantined;
      consecutive_ok_after_lost_ = 0u;
      res.ai_health_changed = true;
      res.reason = TransitionReason::AiQuarantined;
    }
    return res;
  }

  // Explicit operator RESET — ONLY exit path from latched SAFE (FR-5, FR-6).
  [[nodiscard]] FsmStepResult on_operator_reset() noexcept {
    FsmStepResult res{};
    if (mode_ != SafetyMode::Safe) {
      res.reason = TransitionReason::OperatorResetRejected;
      return res;
    }
    if (has_frame_ && is_hard_limit_breached(last_frame_)) {
      res.reason = TransitionReason::OperatorResetRejected;
      return res;
    }

    mode_ = SafetyMode::Normal;
    actuator_pct_ = 100u;
    booted_safe_ = false;
    hard_limit_streak_ = 0u;
    clear_streak_ = 0u;
    adv_count_ = 0u;
    alert_entered_ns_ = 0u;
    res.mode_changed = true;
    res.reason = TransitionReason::OperatorResetAccepted;
    return res;
  }

 private:
  static constexpr uint32_t kMaxKofM = 16u;
  static constexpr uint32_t kMaxRestartRing = 16u;

  SafetyConfig cfg_{};
  bool booted_safe_{false};
  SafetyMode mode_{SafetyMode::Boot};
  AiHealth ai_health_{AiHealth::Ok};
  uint32_t actuator_pct_{100u};

  bool has_frame_{false};
  bool has_advisory_{false};
  FramePayload last_frame_{};
  uint64_t last_frame_ns_{0u};
  uint64_t last_advisory_ns_{0u};
  uint64_t alert_entered_ns_{0u};

  uint32_t hard_limit_streak_{0u};
  uint32_t boot_frame_count_{0u};
  uint32_t clear_streak_{0u};
  uint32_t consecutive_ok_after_lost_{0u};

  std::array<uint8_t, kMaxKofM> advisory_hits_{};
  uint32_t adv_head_{0u};
  uint32_t adv_count_{0u};

  std::array<uint64_t, kMaxRestartRing> restart_ring_{};
  uint32_t restart_head_{0u};
  uint32_t restart_count_{0u};
};

}  // namespace sentinel
