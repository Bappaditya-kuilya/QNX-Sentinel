#include <cassert>
#include <cmath>
#include <cstring>
#include <iostream>
#include <vector>

#include "sentinel/config.hpp"
#include "sentinel/crc32.hpp"
#include "sentinel/features.hpp"
#include "sentinel/iforest.hpp"
#include "sentinel/protocol.hpp"
#include "sentinel/safety_fsm.hpp"

using namespace sentinel;

static FramePayload make_nominal_frame(uint64_t t_ns) {
  FramePayload f{};
  f.t_ns = t_ns;
  f.ch[0] = 14.2f;
  f.ch[1] = 1.15f;
  f.ch[2] = 58.0f;
  f.ch[3] = 1480.0f;
  f.ch[4] = 420.0f;
  return f;
}

static void test_crc_and_codecs() {
  FrameMsg msg{};
  msg.payload = make_nominal_frame(1'000'000ull);
  seal_message<FrameMsg, FramePayload>(msg, MsgType::Frame, 7u);
  const bool valid_frame = validate_message<FrameMsg, FramePayload>(msg, MsgType::Frame);
  const bool valid_wrong_type = validate_message<FrameMsg, FramePayload>(msg, MsgType::Advisory);
  assert(valid_frame);
  assert(!valid_wrong_type);

  // Corrupt 1 bit -> must reject
  msg.payload.ch[2] += 0.5f;
  const bool valid_corrupted = validate_message<FrameMsg, FramePayload>(msg, MsgType::Frame);
  assert(!valid_corrupted);
  std::cout << "[PASS] test_crc_and_codecs\n";
}

static void test_safety_fsm_and_monotonicity() {
  SafetyConfig cfg{};
  SafetyFsm fsm(cfg, false);
  assert(fsm.mode() == SafetyMode::Boot);

  // 5 valid frames -> NORMAL
  for (uint64_t i = 1; i <= 5; ++i) {
    auto res = fsm.on_frame(make_nominal_frame(i * 10'000'000ull), i * 10'000'000ull);
    if (i == 5) {
      assert(res.mode_changed);
      assert(res.reason == TransitionReason::BootSelftestOk);
    }
  }
  assert(fsm.mode() == SafetyMode::Normal);
  assert(fsm.actuator_pct() == 100u);

  // 3 high advisories -> ALERT (50% derate)
  for (uint64_t i = 1; i <= 3; ++i) {
    AdvisoryPayload adv{i * 100'000'000ull, 0.78f, 1u, 240u};
    auto res = fsm.on_advisory(adv, 100'000'000ull + i * 50'000'000ull);
    if (i == 3) {
      assert(res.mode_changed);
      assert(res.reason == TransitionReason::AiAdvisoryAlert);
    }
  }
  assert(fsm.mode() == SafetyMode::Alert);
  assert(fsm.actuator_pct() == 50u);

  // Hard limit breach (3 frames) -> latched SAFE (0% actuator)
  FramePayload hot = make_nominal_frame(500'000'000ull);
  hot.ch[2] = 96.5f;  // > 92.0°C hard limit
  for (uint64_t i = 0; i < 3; ++i) {
    (void)fsm.on_frame(hot, 500'000'000ull + i * 10'000'000ull);
  }
  assert(fsm.mode() == SafetyMode::Safe);
  assert(fsm.actuator_pct() == 0u);

  // FR-6 Monotonicity property test: 200 low AI advisories MUST NEVER clear SAFE
  for (uint64_t i = 0; i < 200; ++i) {
    AdvisoryPayload low{1'000'000'000ull + i * 20'000'000ull, 0.01f, 1u, 200u};
    (void)fsm.on_advisory(low, 1'000'000'000ull + i * 20'000'000ull);
    assert(fsm.mode() == SafetyMode::Safe);
    assert(fsm.actuator_pct() == 0u);
  }

  // Operator RESET rejected while still hot
  assert(!fsm.on_operator_reset().mode_changed);
  assert(fsm.mode() == SafetyMode::Safe);

  // Nominal frame + Operator RESET -> NORMAL
  (void)fsm.on_frame(make_nominal_frame(6'000'000'000ull), 6'000'000'000ull);
  auto reset_res = fsm.on_operator_reset();
  assert(reset_res.mode_changed);
  assert(reset_res.reason == TransitionReason::OperatorResetAccepted);
  assert(fsm.mode() == SafetyMode::Normal);
  assert(fsm.actuator_pct() == 100u);

  // Dual liveness: AI timeout sets LOST without touching mode
  auto to_res = fsm.check_timeouts(6'000'000'000ull);
  assert(to_res.ai_health_changed);
  assert(fsm.ai_health() == AiHealth::Lost);
  assert(fsm.mode() == SafetyMode::Normal);

  // Boot-safe policy (FR-15)
  SafetyFsm boot_safe_fsm(cfg, true);
  assert(boot_safe_fsm.mode() == SafetyMode::Safe);
  assert(boot_safe_fsm.actuator_pct() == 0u);

  std::cout << "[PASS] test_safety_fsm_and_monotonicity\n";
}

static void test_features_and_iforest() {
  WindowFeatureExtractor ext;
  for (std::size_t i = 0; i < kWindowSize; ++i) {
    FramePayload f = make_nominal_frame(static_cast<uint64_t>(i) * 10'000'000ull);
    f.ch[2] += static_cast<float>(i) * 0.1f;  // Linear temperature ramp
    ext.push(f);
  }
  assert(ext.ready());
  const FeatureVector fv = ext.compute();
  // Feature index for channel 2 slope = 2*6 + 4 = 16; slope should be ~0.1
  assert(std::fabs(fv.values[16] - 0.1f) < 1e-4f);

  // Construct valid 2-tree flat model buffer
  ModelFileHeader hdr{};
  hdr.magic = kModelMagic;
  hdr.version = 1u;
  hdr.model_id = 42u;
  hdr.n_features = static_cast<uint32_t>(kNumFeatures);
  hdr.n_trees = 2u;
  hdr.max_samples = 256u;
  hdr.total_nodes = 6u;

  std::vector<uint32_t> offsets{0u, 3u, 6u};
  std::vector<FlatTreeNode> nodes{
      // Tree 0: split on feature 16 (temp slope) <= 0.05
      {16, 0.05f, 1, 2, 0.0f},
      {-1, 0.0f, -1, -1, 11.0f},  // normal leaf (deep path)
      {-1, 0.0f, -1, -1, 2.0f},   // anomaly leaf (shallow path)
      // Tree 1: same split
      {16, 0.05f, 1, 2, 0.0f},
      {-1, 0.0f, -1, -1, 11.0f},
      {-1, 0.0f, -1, -1, 2.0f},
  };

  std::vector<uint8_t> body(offsets.size() * sizeof(uint32_t) + nodes.size() * sizeof(FlatTreeNode));
  std::memcpy(body.data(), offsets.data(), offsets.size() * sizeof(uint32_t));
  std::memcpy(body.data() + offsets.size() * sizeof(uint32_t), nodes.data(),
              nodes.size() * sizeof(FlatTreeNode));
  hdr.body_crc32 = crc32_bytes(body.data(), body.size());

  std::vector<uint8_t> full(sizeof(ModelFileHeader) + body.size());
  std::memcpy(full.data(), &hdr, sizeof(ModelFileHeader));
  std::memcpy(full.data() + sizeof(ModelFileHeader), body.data(), body.size());

  IsolationForestEvaluator eval;
  assert(eval.load_from_buffer(full.data(), full.size()));
  const float anom_score = eval.score(fv);
  assert(anom_score > 0.70f);  // shallow path -> high anomaly score

  // Corrupt 1 byte -> must refuse load (S5 / S9)
  full[sizeof(ModelFileHeader) + 4] ^= 0xFFu;
  assert(!eval.load_from_buffer(full.data(), full.size()));

  std::cout << "[PASS] test_features_and_iforest\n";
}

static void test_config_parser() {
  SafetyConfig cfg{};
  const std::string txt =
      "# QNX Sentinel safety.conf\n"
      "theta_alert = 0.62\n"
      "theta_clear = 0.53\n"
      "k_of_m_k = 4\n"
      "t_ai_ms = 550\n";
  assert(parse_safety_config(txt, cfg));
  assert(std::fabs(cfg.theta_alert - 0.62f) < 1e-5f);
  assert(cfg.k_of_m_k == 4u);
  assert(cfg.t_ai_ns == 550'000'000ull);
  std::cout << "[PASS] test_config_parser\n";
}

int main() {
  test_crc_and_codecs();
  test_safety_fsm_and_monotonicity();
  test_features_and_iforest();
  test_config_parser();
  std::cout << "All QNX Sentinel C++17 core tests passed.\n";
  return 0;
}
