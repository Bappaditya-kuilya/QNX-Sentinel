#pragma once

#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstring>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include "qnx_sentinel/clock.hpp"
#include "sentinel/protocol.hpp"

namespace qnx_sentinel {

constexpr const char* kShmFrameRing = "/sentinel_frame_ring";
constexpr const char* kShmEventRing = "/sentinel_event_ring";
constexpr const char* kShmSafetyState = "/sentinel_safety_state";

constexpr uint32_t kFrameRingCap = 256u;   // Power of 2
constexpr uint32_t kEventRingCap = 1024u;  // Power of 2

// SPSC ring in /dev/shmem: feeder writes (RW), AI maps read-only (RO) per Security S2 & Principle P4.
struct FrameShmRing {
  std::atomic<uint64_t> write_seq;
  std::atomic<uint64_t> drop_count;
  sentinel::FramePayload slots[kFrameRingCap];
};

// Lock-free multi-producer event ring drained by sentinel-bridge (FR-10).
struct EventShmRing {
  std::atomic<uint64_t> write_idx;
  std::atomic<uint64_t> drop_count;
  sentinel::EventRecord slots[kEventRingCap];
};

// Atomic read-only safety status mapped by bridge and sentinelctl.
struct SafetySharedState {
  std::atomic<uint64_t> last_update_ns;
  std::atomic<uint32_t> mode;
  std::atomic<uint32_t> ai_health;
  std::atomic<uint32_t> actuator_pct;
  std::atomic<uint32_t> deadline_misses;
  std::atomic<uint32_t> last_jitter_us;
  std::atomic<uint32_t> max_jitter_us;
  std::atomic<int32_t> safety_pid;
  std::atomic<int32_t> ai_pid;
  std::atomic<uint32_t> ai_restarts;
  std::atomic<uint32_t> last_score_x10000;
};

template <typename T>
[[nodiscard]] inline T* create_shm(const char* name, mode_t perms) noexcept {
  (void)shm_unlink(name);
  const int fd = shm_open(name, O_CREAT | O_RDWR | O_EXCL, perms);
  if (fd < 0) return nullptr;
  if (ftruncate(fd, static_cast<off_t>(sizeof(T))) != 0) {
    close(fd);
    return nullptr;
  }
  void* ptr = mmap(nullptr, sizeof(T), PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  close(fd);
  if (ptr == MAP_FAILED) return nullptr;
  std::memset(ptr, 0, sizeof(T));
  return static_cast<T*>(ptr);
}

template <typename T>
[[nodiscard]] inline T* open_shm_rw(const char* name) noexcept {
  const int fd = shm_open(name, O_RDWR, 0);
  if (fd < 0) return nullptr;
  void* ptr = mmap(nullptr, sizeof(T), PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  close(fd);
  if (ptr == MAP_FAILED) return nullptr;
  return static_cast<T*>(ptr);
}

template <typename T>
[[nodiscard]] inline const T* open_shm_ro(const char* name) noexcept {
  const int fd = shm_open(name, O_RDONLY, 0);
  if (fd < 0) return nullptr;
  void* ptr = mmap(nullptr, sizeof(T), PROT_READ, MAP_SHARED, fd, 0);
  close(fd);
  if (ptr == MAP_FAILED) return nullptr;
  return static_cast<const T*>(ptr);
}

inline void push_event(EventShmRing* ring,
                       sentinel::EventSrc src,
                       uint8_t severity,
                       uint16_t code,
                       const char* tag,
                       int64_t arg0 = 0,
                       int64_t arg1 = 0) noexcept {
  if (ring == nullptr) return;
  const uint64_t idx = ring->write_idx.fetch_add(1ull, std::memory_order_acq_rel);
  auto& slot = ring->slots[idx & (kEventRingCap - 1u)];
  slot.t_ns = monotonic_ns();
  slot.pid = static_cast<int32_t>(getpid());
  slot.seq = static_cast<uint32_t>(idx + 1ull);
  slot.src = static_cast<uint8_t>(src);
  slot.severity = severity;
  slot.code = code;
  slot.arg0 = arg0;
  slot.arg1 = arg1;
  std::memset(slot.tag, 0, sizeof(slot.tag));
  if (tag != nullptr) {
    std::strncpy(slot.tag, tag, sizeof(slot.tag) - 1u);
  }
}

}  // namespace qnx_sentinel
