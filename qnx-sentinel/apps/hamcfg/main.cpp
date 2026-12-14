#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#ifdef __QNXNTO__
#include <ha/ham.h>
#endif

#include "qnx_sentinel/shm_ring.hpp"
#include "sentinel/protocol.hpp"

namespace {

#ifdef __QNXNTO__
bool configure_entity_recovery(const char* entity_name,
                               const char* restart_cmd,
                               const char* mark_bin,
                               bool include_heartbeat) noexcept {
  ham_entity_t* ehdl = ham_attach(entity_name, ND_LOCAL_NODE, -1, restart_cmd, 0);
  if (ehdl == nullptr) {
    std::fprintf(stderr, "[hamcfg] ham_attach(%s) failed\n", entity_name);
    return false;
  }

  // Condition 1: abnormal process death (SIGKILL / SIGSEGV / unexpected exit)
  ham_condition_t* c_death = ham_condition(ehdl, CONDABNORMALDEATH, "death", HREARMAFTERRESTART);
  if (c_death == nullptr) {
    std::fprintf(stderr, "[hamcfg] ham_condition(CONDABNORMALDEATH, %s) failed\n", entity_name);
    return false;
  }

  std::string mark_death_cmd = std::string(mark_bin) + " --tag T1_HAM_DETECT --entity " + entity_name + " --reason death";
  if (ham_action_execute(c_death, "stamp_t1_death", mark_death_cmd.c_str(), HCONDNOWAIT) == nullptr) {
    std::fprintf(stderr, "[hamcfg] ham_action_execute(death, %s) failed\n", entity_name);
    return false;
  }
  if (ham_action_restart(c_death, "restart_death", restart_cmd, HREARMAFTERRESTART) == nullptr) {
    std::fprintf(stderr, "[hamcfg] ham_action_restart(death, %s) failed\n", entity_name);
    return false;
  }

  // Condition 2: missed progress heartbeat (AI worker hang / infinite loop, Scenario S3)
  if (include_heartbeat) {
    ham_condition_t* c_hb = ham_condition(ehdl, CONDHBEATMISSEDHIGH, "hb_missed", HREARMAFTERRESTART);
    if (c_hb == nullptr) {
      std::fprintf(stderr, "[hamcfg] ham_condition(CONDHBEATMISSEDHIGH, %s) failed\n", entity_name);
      return false;
    }
    std::string mark_hb_cmd = std::string(mark_bin) + " --tag T1_HAM_DETECT --entity " + entity_name + " --reason hb_missed";
    if (ham_action_execute(c_hb, "stamp_t1_hb", mark_hb_cmd.c_str(), HCONDNOWAIT) == nullptr) {
      std::fprintf(stderr, "[hamcfg] ham_action_execute(hb, %s) failed\n", entity_name);
      return false;
    }
    if (ham_action_restart(c_hb, "restart_hb", restart_cmd, HREARMAFTERRESTART) == nullptr) {
      std::fprintf(stderr, "[hamcfg] ham_action_restart(hb, %s) failed\n", entity_name);
      return false;
    }
  }

  return true;
}
#endif

}  // namespace

int main(int argc, char** argv) {
  const char* bin_dir = "/opt/sentinel/bin";
  const char* model_path = "/opt/sentinel/models/model.bin";
  const char* conf_path = "/opt/sentinel/config/safety.conf";

  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--bin-dir") == 0 && i + 1 < argc) {
      bin_dir = argv[++i];
    } else if (std::strcmp(argv[i], "--model") == 0 && i + 1 < argc) {
      model_path = argv[++i];
    } else if (std::strcmp(argv[i], "--config") == 0 && i + 1 < argc) {
      conf_path = argv[++i];
    }
  }

  auto* event_ring = qnx_sentinel::open_shm_rw<qnx_sentinel::EventShmRing>(qnx_sentinel::kShmEventRing);

#ifdef __QNXNTO__
  if (ham_connect(0) != 0) {
    std::fprintf(stderr, "[hamcfg] ham_connect() failed — ensure QNX 'ham' daemon is running\n");
    return 1;
  }

  const std::string mark_bin = std::string(bin_dir) + "/sentinel-mark";
  const std::string ai_cmd = std::string(bin_dir) + "/sentinel-ai --model " + model_path;
  // Critical safety invariant (S7, FR-7): HAM restarts safety in --boot-safe mode!
  const std::string safety_cmd = std::string(bin_dir) + "/sentinel-safety --config " + conf_path + " --boot-safe";
  const std::string bridge_cmd = std::string(bin_dir) + "/sentinel-bridge";

  bool ok = true;
  ok = ok && configure_entity_recovery("sentinel-ai", ai_cmd.c_str(), mark_bin.c_str(), true);
  ok = ok && configure_entity_recovery("sentinel-safety", safety_cmd.c_str(), mark_bin.c_str(), false);
  ok = ok && configure_entity_recovery("sentinel-bridge", bridge_cmd.c_str(), mark_bin.c_str(), false);

  (void)ham_disconnect(0);

  if (!ok) {
    return 1;
  }

  if (event_ring != nullptr) {
    qnx_sentinel::push_event(event_ring, sentinel::EventSrc::Ham, 1u, 100u, "HAM_CONFIGURED", 3, 0);
  }
  std::fprintf(stdout, "[hamcfg] registered HAM entities: sentinel-ai (death+hb), sentinel-safety (--boot-safe), sentinel-bridge\n");
  return 0;
#else
  (void)bin_dir;
  (void)model_path;
  (void)conf_path;
  (void)event_ring;
  std::fprintf(stderr, "[hamcfg] built without __QNXNTO__; cross-compile with qcc -lham for QNX OS 8.0.\n");
  return 1;
#endif
}
