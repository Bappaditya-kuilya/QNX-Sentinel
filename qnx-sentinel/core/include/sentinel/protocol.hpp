#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include "sentinel/crc32.hpp"

namespace sentinel {

constexpr uint32_t kWireMagic = 0x514E5853u;      // "QNXS"
constexpr uint32_t kScenarioMagic = 0x5343454Eu;  // "SCEN"
constexpr uint32_t kModelMagic = 0x49464F52u;     // "IFOR"
constexpr uint16_t kWireVersion = 1u;
constexpr std::size_t kNumChannels = 5u;

enum class MsgType : uint16_t {
  Frame = 1,
  Advisory = 2,
  Control = 3,
  PlantCmd = 4,
};

enum class ControlCmd : uint32_t {
  Status = 1,
  Reset = 2,
};

enum class SafetyMode : uint8_t {
  Boot = 0,
  Normal = 1,
  Alert = 2,
  Safe = 3,
};

enum class AiHealth : uint8_t {
  Ok = 0,
  Lost = 1,
  Quarantined = 2,
};

enum class EventSrc : uint8_t {
  Safety = 1,
  Ai = 2,
  Ham = 3,
  Feeder = 4,
  Plant = 5,
  Ctl = 6,
  Bridge = 7,
  Mark = 8,
};

struct MsgHeader {
  uint32_t magic;
  uint16_t version;
  uint16_t type;
  uint32_t length;
  uint32_t seq;
  uint32_t crc32;  // CRC32 over payload bytes immediately following MsgHeader
};

struct FramePayload {
  uint64_t t_ns;
  float ch[kNumChannels];  // current_A, vibration_rms_g, bearing_temp_C, speed_rpm, pressure_kPa
  uint32_t flags;
};

struct FrameMsg {
  MsgHeader hdr;
  FramePayload payload;
};

struct AdvisoryPayload {
  uint64_t window_end_t_ns;
  float score;
  uint32_t model_id;
  uint32_t infer_us;
};

struct AdvisoryMsg {
  MsgHeader hdr;
  AdvisoryPayload payload;
};

struct ControlPayload {
  uint32_t cmd;
  uint32_t reserved;
};

struct ControlMsg {
  MsgHeader hdr;
  ControlPayload payload;
};

struct PlantCmdPayload {
  uint64_t t_ns;
  uint32_t actuator_pct;  // 0, 50, or 100
  uint8_t mode;
  uint8_t pad[3];
};

struct PlantCmdMsg {
  MsgHeader hdr;
  PlantCmdPayload payload;
};

struct EventRecord {
  uint64_t t_ns;
  int32_t pid;
  uint32_t seq;
  uint8_t src;
  uint8_t severity;  // 0=info, 1=ok, 2=warn, 3=critical
  uint16_t code;
  int64_t arg0;
  int64_t arg1;
  char tag[32];
};

// Binary scenario.bin format written by host/datagen.py and read by apps/feeder.
struct ScenarioFileHeader {
  uint32_t magic;
  uint32_t version;
  uint32_t seed;
  uint32_t rate_hz;
  uint32_t channels;
  uint32_t n_frames;
  uint32_t body_crc32;
  uint32_t reserved;
};

struct ScenarioDiskFrame {
  uint32_t t_ms;
  float ch[kNumChannels];
};

static_assert(sizeof(MsgHeader) == 20, "MsgHeader must be 20 bytes");
static_assert(sizeof(ScenarioFileHeader) == 32, "ScenarioFileHeader must be 32 bytes");
static_assert(sizeof(ScenarioDiskFrame) == 24, "ScenarioDiskFrame must be 24 bytes");

template <typename MsgT, typename PayloadT>
inline void seal_message(MsgT& msg, MsgType type, uint32_t seq) noexcept {
  msg.hdr.magic = kWireMagic;
  msg.hdr.version = kWireVersion;
  msg.hdr.type = static_cast<uint16_t>(type);
  msg.hdr.length = static_cast<uint32_t>(sizeof(PayloadT));
  msg.hdr.seq = seq;
  msg.hdr.crc32 = crc32_bytes(&msg.payload, sizeof(PayloadT));
}

template <typename MsgT, typename PayloadT>
[[nodiscard]] inline bool validate_message(const MsgT& msg, MsgType expected_type) noexcept {
  if (msg.hdr.magic != kWireMagic) return false;
  if (msg.hdr.version != kWireVersion) return false;
  if (msg.hdr.type != static_cast<uint16_t>(expected_type)) return false;
  if (msg.hdr.length != static_cast<uint32_t>(sizeof(PayloadT))) return false;
  const uint32_t expected_crc = crc32_bytes(&msg.payload, sizeof(PayloadT));
  return expected_crc == msg.hdr.crc32;
}

[[nodiscard]] inline const char* mode_to_str(SafetyMode m) noexcept {
  switch (m) {
    case SafetyMode::Boot:
      return "BOOT";
    case SafetyMode::Normal:
      return "NORMAL";
    case SafetyMode::Alert:
      return "ALERT";
    case SafetyMode::Safe:
      return "SAFE";
  }
  return "UNKNOWN";
}

[[nodiscard]] inline const char* ai_health_to_str(AiHealth h) noexcept {
  switch (h) {
    case AiHealth::Ok:
      return "OK";
    case AiHealth::Lost:
      return "LOST";
    case AiHealth::Quarantined:
      return "QUARANTINED";
  }
  return "UNKNOWN";
}

[[nodiscard]] inline const char* src_to_str(uint8_t src) noexcept {
  switch (static_cast<EventSrc>(src)) {
    case EventSrc::Safety:
      return "safety";
    case EventSrc::Ai:
      return "ai";
    case EventSrc::Ham:
      return "ham";
    case EventSrc::Feeder:
      return "feeder";
    case EventSrc::Plant:
      return "plant";
    case EventSrc::Ctl:
      return "ctl";
    case EventSrc::Bridge:
      return "bridge";
    case EventSrc::Mark:
      return "mark";
  }
  return "unknown";
}

}  // namespace sentinel
