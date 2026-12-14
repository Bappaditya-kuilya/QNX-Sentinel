#pragma once

#include <array>
#include <cmath>
#include <cstddef>
#include "sentinel/protocol.hpp"

namespace sentinel {

constexpr std::size_t kWindowSize = 100u;
constexpr std::size_t kWindowStride = 10u;
constexpr std::size_t kNumFeatures = 33u;  // 5 channels * 6 stats + 3 cross-channel correlations

struct FeatureVector {
  std::array<float, kNumFeatures> values{};
};

// Zero-heap sliding window feature extractor matching host/train.py bit-for-bit within float tolerance.
class WindowFeatureExtractor {
 public:
  void reset() noexcept {
    count_ = 0;
    head_ = 0;
  }

  void push(const FramePayload& frame) noexcept {
    ring_[head_] = frame;
    head_ = (head_ + 1u) % kWindowSize;
    if (count_ < kWindowSize) {
      ++count_;
    }
  }

  [[nodiscard]] bool ready() const noexcept { return count_ == kWindowSize; }

  [[nodiscard]] FeatureVector compute() const noexcept {
    FeatureVector out{};
    if (count_ < 2u) {
      return out;
    }

    const std::size_t n = count_;
    const double dn = static_cast<double>(n);
    const double x_mean = static_cast<double>(n - 1u) * 0.5;
    double x_var = 0.0;
    for (std::size_t i = 0; i < n; ++i) {
      const double dx = static_cast<double>(i) - x_mean;
      x_var += dx * dx;
    }

    std::array<double, kNumChannels> means{};
    std::array<double, kNumChannels> stds{};
    std::array<std::array<double, kWindowSize>, kNumChannels> series{};

    const std::size_t start = (count_ == kWindowSize) ? head_ : 0u;
    for (std::size_t i = 0; i < n; ++i) {
      const auto& f = ring_[(start + i) % kWindowSize];
      for (std::size_t c = 0; c < kNumChannels; ++c) {
        series[c][i] = static_cast<double>(f.ch[c]);
      }
    }

    std::size_t out_idx = 0u;
    for (std::size_t c = 0; c < kNumChannels; ++c) {
      double sum = 0.0;
      double min_v = series[c][0];
      double max_v = series[c][0];
      for (std::size_t i = 0; i < n; ++i) {
        const double v = series[c][i];
        sum += v;
        if (v < min_v) min_v = v;
        if (v > max_v) max_v = v;
      }
      const double mean = sum / dn;
      means[c] = mean;

      double sq_diff = 0.0;
      double cov_x = 0.0;
      double diff_sq = 0.0;
      for (std::size_t i = 0; i < n; ++i) {
        const double dv = series[c][i] - mean;
        sq_diff += dv * dv;
        cov_x += (static_cast<double>(i) - x_mean) * dv;
        if (i > 0u) {
          const double d1 = series[c][i] - series[c][i - 1u];
          diff_sq += d1 * d1;
        }
      }

      const double std_v = std::sqrt(sq_diff / dn);
      stds[c] = std_v;
      const double slope = (x_var > 0.0) ? (cov_x / x_var) : 0.0;
      const double rms_diff = std::sqrt(diff_sq / static_cast<double>(n - 1u));

      out.values[out_idx++] = static_cast<float>(mean);
      out.values[out_idx++] = static_cast<float>(std_v);
      out.values[out_idx++] = static_cast<float>(min_v);
      out.values[out_idx++] = static_cast<float>(max_v);
      out.values[out_idx++] = static_cast<float>(slope);
      out.values[out_idx++] = static_cast<float>(rms_diff);
    }

    auto corr = [&](std::size_t a, std::size_t b) noexcept -> float {
      const double denom = stds[a] * stds[b] * dn;
      if (denom < 1e-9) return 0.0f;
      double num = 0.0;
      for (std::size_t i = 0; i < n; ++i) {
        num += (series[a][i] - means[a]) * (series[b][i] - means[b]);
      }
      double r = num / denom;
      if (r > 1.0) r = 1.0;
      if (r < -1.0) r = -1.0;
      return static_cast<float>(r);
    };

    // (current, speed), (pressure, speed), (vibration, current)
    out.values[out_idx++] = corr(0u, 3u);
    out.values[out_idx++] = corr(4u, 3u);
    out.values[out_idx++] = corr(1u, 0u);

    return out;
  }

 private:
  std::array<FramePayload, kWindowSize> ring_{};
  std::size_t count_{0};
  std::size_t head_{0};
};

}  // namespace sentinel
