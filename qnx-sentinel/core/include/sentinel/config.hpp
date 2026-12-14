#pragma once

#include <cstdint>
#include <cstdlib>
#include <string>
#include "sentinel/safety_fsm.hpp"

namespace sentinel {

// Minimal zero-dependency key=value config parser for safety.conf (PRD Decision D13).
[[nodiscard]] inline bool parse_safety_config(const std::string& text, SafetyConfig& out) noexcept {
  std::size_t pos = 0;
  bool parsed_any = false;

  while (pos < text.size()) {
    std::size_t eol = text.find('\n', pos);
    if (eol == std::string::npos) eol = text.size();

    std::string line = text.substr(pos, eol - pos);
    pos = eol + 1;

    // Strip CR and comments
    if (!line.empty() && line.back() == '\r') line.pop_back();
    const std::size_t hash = line.find('#');
    if (hash != std::string::npos) line = line.substr(0, hash);

    const std::size_t eq = line.find('=');
    if (eq == std::string::npos) continue;

    auto trim = [](std::string s) {
      while (!s.empty() && (s.front() == ' ' || s.front() == '\t')) s.erase(s.begin());
      while (!s.empty() && (s.back() == ' ' || s.back() == '\t')) s.pop_back();
      return s;
    };

    const std::string key = trim(line.substr(0, eq));
    const std::string val = trim(line.substr(eq + 1));
    if (key.empty() || val.empty()) continue;

    char* endp = nullptr;
    if (key == "theta_alert") {
      out.theta_alert = std::strtof(val.c_str(), &endp);
      parsed_any = (endp != val.c_str());
    } else if (key == "theta_clear") {
      out.theta_clear = std::strtof(val.c_str(), &endp);
      parsed_any = (endp != val.c_str());
    } else if (key == "k_of_m_k") {
      out.k_of_m_k = static_cast<uint32_t>(std::strtoul(val.c_str(), &endp, 10));
      parsed_any = (endp != val.c_str());
    } else if (key == "k_of_m_m") {
      out.k_of_m_m = static_cast<uint32_t>(std::strtoul(val.c_str(), &endp, 10));
      parsed_any = (endp != val.c_str());
    } else if (key == "clear_consecutive") {
      out.clear_consecutive = static_cast<uint32_t>(std::strtoul(val.c_str(), &endp, 10));
      parsed_any = (endp != val.c_str());
    } else if (key == "t_alert_ms") {
      out.t_alert_ns = std::strtoull(val.c_str(), &endp, 10) * 1'000'000ull;
      parsed_any = (endp != val.c_str());
    } else if (key == "t_sensor_ms") {
      out.t_sensor_ns = std::strtoull(val.c_str(), &endp, 10) * 1'000'000ull;
      parsed_any = (endp != val.c_str());
    } else if (key == "t_ai_ms") {
      out.t_ai_ns = std::strtoull(val.c_str(), &endp, 10) * 1'000'000ull;
      parsed_any = (endp != val.c_str());
    } else if (key == "debounce_hard_limit") {
      out.debounce_hard_limit = static_cast<uint32_t>(std::strtoul(val.c_str(), &endp, 10));
      parsed_any = (endp != val.c_str());
    } else if (key == "n_ok_recover") {
      out.n_ok_recover = static_cast<uint32_t>(std::strtoul(val.c_str(), &endp, 10));
      parsed_any = (endp != val.c_str());
    }
  }

  return parsed_any;
}

}  // namespace sentinel
