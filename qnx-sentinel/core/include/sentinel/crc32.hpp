#pragma once

#include <cstddef>
#include <cstdint>

namespace sentinel {

// Standard IEEE 802.3 CRC32 (no heap, deterministic, portable C++17).
[[nodiscard]] inline uint32_t crc32_bytes(const void* data, std::size_t len) noexcept {
  const auto* bytes = static_cast<const uint8_t*>(data);
  uint32_t crc = 0xFFFFFFFFu;
  for (std::size_t i = 0; i < len; ++i) {
    crc ^= static_cast<uint32_t>(bytes[i]);
    for (int bit = 0; bit < 8; ++bit) {
      const uint32_t mask = (crc & 1u) ? 0xEDB88320u : 0u;
      crc = (crc >> 1u) ^ mask;
    }
  }
  return ~crc;
}

}  // namespace sentinel
