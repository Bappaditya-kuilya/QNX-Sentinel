#pragma once

#include <cstdint>
#include <ctime>

namespace qnx_sentinel {

[[nodiscard]] inline uint64_t monotonic_ns() noexcept {
  struct timespec ts {};
  if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) {
    return 0ull;
  }
  return static_cast<uint64_t>(ts.tv_sec) * 1'000'000'000ull +
         static_cast<uint64_t>(ts.tv_nsec);
}

inline void sleep_until_ns(uint64_t abs_ns) noexcept {
  struct timespec ts {};
  ts.tv_sec = static_cast<time_t>(abs_ns / 1'000'000'000ull);
  ts.tv_nsec = static_cast<long>(abs_ns % 1'000'000'000ull);
  (void)clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &ts, nullptr);
}

inline void sleep_ns(uint64_t rel_ns) noexcept {
  struct timespec ts {};
  ts.tv_sec = static_cast<time_t>(rel_ns / 1'000'000'000ull);
  ts.tv_nsec = static_cast<long>(rel_ns % 1'000'000'000ull);
  (void)nanosleep(&ts, nullptr);
}

}  // namespace qnx_sentinel
