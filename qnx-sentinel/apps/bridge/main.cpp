#include <arpa/inet.h>
#include <cerrno>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include "qnx_sentinel/clock.hpp"
#include "qnx_sentinel/ipc.hpp"
#include "qnx_sentinel/shm_ring.hpp"
#include "sentinel/protocol.hpp"

namespace {

volatile sig_atomic_t g_stop = 0;
void on_signal(int) noexcept { g_stop = 1; }

void set_nonblocking(int fd) noexcept {
  const int flags = fcntl(fd, F_GETFL, 0);
  if (flags >= 0) {
    (void)fcntl(fd, F_SETFL, flags | O_NONBLOCK);
  }
}

bool send_all_nonblock(int fd, const char* buf, std::size_t len) noexcept {
  std::size_t sent = 0;
  while (sent < len) {
    const ssize_t n = send(fd, buf + sent, len - sent, MSG_NOSIGNAL);
    if (n > 0) {
      sent += static_cast<std::size_t>(n);
    } else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      // Drop line on slow consumer rather than blocking safety/telemetry drain (NFR-5, S6).
      return false;
    } else {
      return false;
    }
  }
  return true;
}

}  // namespace

int main(int argc, char** argv) {
  std::signal(SIGINT, on_signal);
  std::signal(SIGTERM, on_signal);
  std::signal(SIGPIPE, SIG_IGN);

  uint16_t port = 9100u;
  const char* bind_ip = "0.0.0.0";
  const char* jsonl_path = "/tmp/sentinel_events.jsonl";

  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--port") == 0 && i + 1 < argc) {
      port = static_cast<uint16_t>(std::strtoul(argv[++i], nullptr, 10));
    } else if (std::strcmp(argv[i], "--bind") == 0 && i + 1 < argc) {
      bind_ip = argv[++i];
    } else if (std::strcmp(argv[i], "--log") == 0 && i + 1 < argc) {
      jsonl_path = argv[++i];
    }
  }

  (void)qnx_sentinel::set_thread_rt_policy(SCHED_RR, 15);
#ifdef __QNXNTO__
  (void)qnx_sentinel::drop_unprivileged_abilities();
#endif

  // Read-only SHM mapping guarantees telemetry bridge cannot alter safety state (Security S2, S6).
  const auto* event_ring = qnx_sentinel::open_shm_ro<qnx_sentinel::EventShmRing>(qnx_sentinel::kShmEventRing);
  const auto* state_shm = qnx_sentinel::open_shm_ro<qnx_sentinel::SafetySharedState>(qnx_sentinel::kShmSafetyState);
  if (event_ring == nullptr || state_shm == nullptr) {
    std::fprintf(stderr, "[bridge] failed to open shared memory rings (run sentinel-init first)\n");
    return 1;
  }

  FILE* log_fp = std::fopen(jsonl_path, "a");
  if (log_fp == nullptr) {
    std::fprintf(stderr, "[bridge] warning: cannot open %s for append (errno=%d)\n", jsonl_path, errno);
  }

  const int listen_fd = socket(AF_INET, SOCK_STREAM, 0);
  if (listen_fd < 0) {
    std::fprintf(stderr, "[bridge] socket() failed (errno=%d)\n", errno);
    if (log_fp != nullptr) std::fclose(log_fp);
    return 1;
  }

  int opt = 1;
  (void)setsockopt(listen_fd, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));

  struct sockaddr_in addr {};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(port);
  if (inet_pton(AF_INET, bind_ip, &addr.sin_addr) != 1) {
    addr.sin_addr.s_addr = INADDR_ANY;
  }

  if (bind(listen_fd, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr)) != 0 || listen(listen_fd, 4) != 0) {
    std::fprintf(stderr, "[bridge] bind/listen failed on %s:%u (errno=%d)\n", bind_ip, static_cast<unsigned>(port), errno);
    close(listen_fd);
    if (log_fp != nullptr) std::fclose(log_fp);
    return 1;
  }
  set_nonblocking(listen_fd);

  std::fprintf(stdout, "[bridge] one-way JSONL telemetry server listening on %s:%u (log=%s)\n",
               bind_ip, static_cast<unsigned>(port), jsonl_path);

  constexpr int kMaxClients = 4;
  int clients[kMaxClients] = {-1, -1, -1, -1};

  uint64_t read_idx = event_ring->write_idx.load(std::memory_order_acquire);
  if (read_idx > 64ull) {
    read_idx -= 64ull;  // Replay recent startup events for immediate observability.
  } else {
    read_idx = 0ull;
  }

  uint64_t last_status_ns = 0ull;
  char line[512];
  char discard_buf[128];

  while (!g_stop) {
    // Accept any pending telemetry subscriber (read-only outbound stream).
    for (;;) {
      const int cfd = accept(listen_fd, nullptr, nullptr);
      if (cfd < 0) break;
      set_nonblocking(cfd);
      bool placed = false;
      for (int i = 0; i < kMaxClients; ++i) {
        if (clients[i] < 0) {
          clients[i] = cfd;
          placed = true;
          break;
        }
      }
      if (!placed) {
        close(cfd);
      }
    }

    // Explicitly discard any inbound client bytes (one-way bridge, Security S6).
    for (int i = 0; i < kMaxClients; ++i) {
      if (clients[i] >= 0) {
        const ssize_t r = recv(clients[i], discard_buf, sizeof(discard_buf), 0);
        if (r == 0 || (r < 0 && errno != EAGAIN && errno != EWOULDBLOCK)) {
          close(clients[i]);
          clients[i] = -1;
        }
      }
    }

    // Drain new EventRecords from EventShmRing.
    const uint64_t write_idx = event_ring->write_idx.load(std::memory_order_acquire);
    if (write_idx > read_idx + qnx_sentinel::kEventRingCap) {
      read_idx = write_idx - qnx_sentinel::kEventRingCap;
    }

    while (read_idx < write_idx) {
      const auto& ev = event_ring->slots[read_idx & (qnx_sentinel::kEventRingCap - 1u)];
      ++read_idx;

      const int len = std::snprintf(
          line, sizeof(line),
          "{\"v\":1,\"kind\":\"event\",\"seq\":%u,\"t_ns\":%llu,\"pid\":%d,\"src\":\"%s\","
          "\"sev\":%u,\"code\":%u,\"tag\":\"%.31s\",\"arg0\":%lld,\"arg1\":%lld}\n",
          static_cast<unsigned>(ev.seq),
          static_cast<unsigned long long>(ev.t_ns),
          static_cast<int>(ev.pid),
          sentinel::src_to_str(ev.src),
          static_cast<unsigned>(ev.severity),
          static_cast<unsigned>(ev.code),
          ev.tag,
          static_cast<long long>(ev.arg0),
          static_cast<long long>(ev.arg1));

      if (len > 0) {
        const std::size_t ulen = static_cast<std::size_t>(len);
        if (log_fp != nullptr) {
          (void)std::fwrite(line, 1u, ulen, log_fp);
          (void)std::fflush(log_fp);
        }
        for (int i = 0; i < kMaxClients; ++i) {
          if (clients[i] >= 0) {
            if (!send_all_nonblock(clients[i], line, ulen)) {
              if (errno != EAGAIN && errno != EWOULDBLOCK) {
                close(clients[i]);
                clients[i] = -1;
              }
            }
          }
        }
      }
    }

    // Emit periodic 20 Hz status snapshot for live dashboards.
    const uint64_t now_ns = qnx_sentinel::monotonic_ns();
    if (now_ns - last_status_ns >= 50'000'000ull) {
      last_status_ns = now_ns;
      const auto mode = static_cast<sentinel::SafetyMode>(state_shm->mode.load(std::memory_order_acquire));
      const auto ai_health = static_cast<sentinel::AiHealth>(state_shm->ai_health.load(std::memory_order_acquire));
      const double score = static_cast<double>(state_shm->last_score_x10000.load(std::memory_order_acquire)) / 10000.0;

      const int len = std::snprintf(
          line, sizeof(line),
          "{\"v\":1,\"kind\":\"status\",\"t_ns\":%llu,\"mode\":\"%s\",\"ai_health\":\"%s\","
          "\"actuator_pct\":%u,\"score\":%.4f,\"deadline_misses\":%u,\"jitter_us\":%u,"
          "\"max_jitter_us\":%u,\"safety_pid\":%d,\"ai_pid\":%d,\"ai_restarts\":%u}\n",
          static_cast<unsigned long long>(now_ns),
          sentinel::mode_to_str(mode),
          sentinel::ai_health_to_str(ai_health),
          static_cast<unsigned>(state_shm->actuator_pct.load(std::memory_order_acquire)),
          score,
          static_cast<unsigned>(state_shm->deadline_misses.load(std::memory_order_acquire)),
          static_cast<unsigned>(state_shm->last_jitter_us.load(std::memory_order_acquire)),
          static_cast<unsigned>(state_shm->max_jitter_us.load(std::memory_order_acquire)),
          static_cast<int>(state_shm->safety_pid.load(std::memory_order_acquire)),
          static_cast<int>(state_shm->ai_pid.load(std::memory_order_acquire)),
          static_cast<unsigned>(state_shm->ai_restarts.load(std::memory_order_acquire)));

      if (len > 0) {
        const std::size_t ulen = static_cast<std::size_t>(len);
        for (int i = 0; i < kMaxClients; ++i) {
          if (clients[i] >= 0) {
            (void)send_all_nonblock(clients[i], line, ulen);
          }
        }
      }
    }

    qnx_sentinel::sleep_ns(10'000'000ull);  // 10 ms poll cadence
  }

  for (int i = 0; i < kMaxClients; ++i) {
    if (clients[i] >= 0) close(clients[i]);
  }
  close(listen_fd);
  if (log_fp != nullptr) std::fclose(log_fp);
  return 0;
}
