#pragma once

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>
#include "sentinel/crc32.hpp"
#include "sentinel/features.hpp"
#include "sentinel/protocol.hpp"

namespace sentinel {

// Flat binary Isolation Forest format exported by host/train.py (PRD §10.4, S5).
struct ModelFileHeader {
  uint32_t magic;       // kModelMagic ("IFOR")
  uint32_t version;     // 1
  uint32_t model_id;    // Hash/ID embedded in AdvisoryMsg
  uint32_t n_features;  // Must equal kNumFeatures (33)
  uint32_t n_trees;     // <= 64
  uint32_t max_samples; // psi (e.g. 256)
  uint32_t total_nodes; // Sum of nodes across all trees
  uint32_t body_crc32;  // CRC32 over tree_offsets[] + nodes[]
};

struct FlatTreeNode {
  int32_t feature;     // -1 indicates leaf node
  float threshold;     // Split threshold for internal nodes
  int32_t left;        // Local node index within tree (-1 if leaf)
  int32_t right;       // Local node index within tree (-1 if leaf)
  float leaf_path_len; // Precomputed depth + c(n_leaf) for leaves
};

static_assert(sizeof(ModelFileHeader) == 32, "ModelFileHeader must be 32 bytes");
static_assert(sizeof(FlatTreeNode) == 20, "FlatTreeNode must be 20 bytes");

[[nodiscard]] inline double iforest_c_factor(uint32_t n) noexcept {
  if (n <= 1u) return 0.0;
  if (n == 2u) return 1.0;
  constexpr double kEulerMascheroni = 0.57721566490153286;
  const double dn = static_cast<double>(n);
  return 2.0 * (std::log(dn - 1.0) + kEulerMascheroni) - (2.0 * (dn - 1.0) / dn);
}

class IsolationForestEvaluator {
 public:
  // Strict bounds & CRC32 validation (Security threat S5 / scenario S9).
  [[nodiscard]] bool load_from_buffer(const uint8_t* buf, std::size_t len) noexcept {
    loaded_ = false;
    tree_offsets_.clear();
    nodes_.clear();

    if (buf == nullptr || len < sizeof(ModelFileHeader)) {
      return false;
    }

    std::memcpy(&hdr_, buf, sizeof(ModelFileHeader));
    if (hdr_.magic != kModelMagic || hdr_.version != 1u) {
      return false;
    }
    if (hdr_.n_features != kNumFeatures || hdr_.n_trees == 0u || hdr_.n_trees > 64u) {
      return false;
    }
    if (hdr_.max_samples < 2u || hdr_.total_nodes == 0u || hdr_.total_nodes > 65536u) {
      return false;
    }

    const std::size_t offsets_bytes = static_cast<std::size_t>(hdr_.n_trees + 1u) * sizeof(uint32_t);
    const std::size_t nodes_bytes = static_cast<std::size_t>(hdr_.total_nodes) * sizeof(FlatTreeNode);
    const std::size_t expected_len = sizeof(ModelFileHeader) + offsets_bytes + nodes_bytes;
    if (len != expected_len) {
      return false;
    }

    const uint8_t* body = buf + sizeof(ModelFileHeader);
    const uint32_t computed_crc = crc32_bytes(body, offsets_bytes + nodes_bytes);
    if (computed_crc != hdr_.body_crc32) {
      return false;
    }

    tree_offsets_.resize(hdr_.n_trees + 1u);
    std::memcpy(tree_offsets_.data(), body, offsets_bytes);

    if (tree_offsets_[0] != 0u || tree_offsets_[hdr_.n_trees] != hdr_.total_nodes) {
      return false;
    }
    for (uint32_t t = 0; t < hdr_.n_trees; ++t) {
      if (tree_offsets_[t] >= tree_offsets_[t + 1u] || tree_offsets_[t + 1u] > hdr_.total_nodes) {
        return false;
      }
    }

    nodes_.resize(hdr_.total_nodes);
    std::memcpy(nodes_.data(), body + offsets_bytes, nodes_bytes);

    // Validate every node index & feature index upfront so inference is guaranteed bounds-safe & cycle-free.
    for (uint32_t t = 0; t < hdr_.n_trees; ++t) {
      const uint32_t base = tree_offsets_[t];
      const uint32_t count = tree_offsets_[t + 1u] - base;
      for (uint32_t i = 0; i < count; ++i) {
        const auto& node = nodes_[base + i];
        if (node.feature == -1) {
          if (!std::isfinite(node.leaf_path_len) || node.leaf_path_len < 0.0f) {
            return false;
          }
        } else {
          if (node.feature < 0 || static_cast<uint32_t>(node.feature) >= hdr_.n_features) {
            return false;
          }
          if (!std::isfinite(node.threshold)) {
            return false;
          }
          if (node.left <= static_cast<int32_t>(i) || static_cast<uint32_t>(node.left) >= count) {
            return false;
          }
          if (node.right <= static_cast<int32_t>(i) || static_cast<uint32_t>(node.right) >= count) {
            return false;
          }
        }
      }
    }

    c_psi_ = iforest_c_factor(hdr_.max_samples);
    if (c_psi_ <= 0.0) {
      return false;
    }

    loaded_ = true;
    return true;
  }

  [[nodiscard]] bool is_loaded() const noexcept { return loaded_; }
  [[nodiscard]] uint32_t model_id() const noexcept { return hdr_.model_id; }

  // Returns anomaly score s(x) = 2^(-E[h(x)] / c(psi)) in [0, 1]. Higher = more anomalous.
  // Note: scikit-learn score_samples() returns -s(x); sign negation matches PRD §10.4.
  [[nodiscard]] float score(const FeatureVector& fv) const noexcept {
    if (!loaded_) return 0.0f;

    double total_path = 0.0;
    for (uint32_t t = 0; t < hdr_.n_trees; ++t) {
      const uint32_t base = tree_offsets_[t];
      const uint32_t count = tree_offsets_[t + 1u] - base;
      uint32_t cur = 0u;
      uint32_t guard = 0u;

      while (guard < count) {
        const auto& node = nodes_[base + cur];
        if (node.feature < 0) {
          total_path += static_cast<double>(node.leaf_path_len);
          break;
        }
        const float val = fv.values[static_cast<std::size_t>(node.feature)];
        cur = (val <= node.threshold) ? static_cast<uint32_t>(node.left)
                                      : static_cast<uint32_t>(node.right);
        ++guard;
      }
    }

    const double mean_path = total_path / static_cast<double>(hdr_.n_trees);
    const double s = std::pow(2.0, -mean_path / c_psi_);
    if (s < 0.0) return 0.0f;
    if (s > 1.0) return 1.0f;
    return static_cast<float>(s);
  }

 private:
  bool loaded_{false};
  ModelFileHeader hdr_{};
  double c_psi_{1.0};
  std::vector<uint32_t> tree_offsets_{};
  std::vector<FlatTreeNode> nodes_{};
};

}  // namespace sentinel
