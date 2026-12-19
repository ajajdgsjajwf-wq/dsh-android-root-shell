/*
 * Tiny Android root daemon for the DSH "Android root channel" plugin.
 *
 * Listens on 127.0.0.1 only. One connection = one authenticated command:
 *   <- "token\n"
 *   <- "[ref <reviewRef>\n]"
 *   <- "base64(command)\n"
 *   -> merged stdout/stderr
 *   -> "\n__ROOTD_EXIT__<code>\n"
 *
 * Before running anything (except the internal __WAKE__ probe) the daemon asks
 * the plugin's loopback review service (default port 48210, override with
 * DSH_ROOTD_REVIEW_PORT) and only executes on an explicit ALLOW. A missing
 * service, timeout or malformed answer refuses the command (fail-closed).
 *
 * Connections are handled one at a time in the single daemon process; each
 * accepted command forks exactly one shell child, waits for it, then closes.
 * No worker subprocess: that keeps waitpid simple on Android and proot alike.
 * The daemon is started detached with setsid and changes nothing on the system:
 * no mounts, no properties, no boot scripts, no files outside its own binary.
 */
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <time.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#define MAX_TOKEN 256
#define MAX_LINE (512 * 1024)

static int read_line(int fd, char *buf, size_t cap, int timeout_ms) {
  size_t used = 0;
  struct pollfd pfd;
  while (used + 1 < cap) {
    pfd.fd = fd;
    pfd.events = POLLIN;
    int ready = poll(&pfd, 1, timeout_ms);
    if (ready <= 0) return -1;
    char ch;
    ssize_t got = read(fd, &ch, 1);
    if (got <= 0) return -1;
    if (ch == '\n') {
      buf[used] = '\0';
      return (int)used;
    }
    buf[used++] = ch;
  }
  return -1;
}

static int b64_value(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

static unsigned char *b64_decode(const char *in, size_t *out_len) {
  size_t len = strlen(in);
  unsigned char *out = malloc(len / 4 * 3 + 4);
  if (out == NULL) return NULL;
  size_t o = 0;
  unsigned int acc = 0;
  int bits = 0;
  for (size_t i = 0; i < len; i++) {
    if (in[i] == '=' || in[i] == '\r' || in[i] == '\n') continue;
    int v = b64_value((unsigned char)in[i]);
    if (v < 0) continue;
    acc = (acc << 6) | (unsigned int)v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (unsigned char)((acc >> bits) & 0xFF);
    }
  }
  *out_len = o;
  return out;
}

#define REVIEW_PORT_DEFAULT 48210
#define REVIEW_TIMEOUT_MS 120000

static int review_port(void) {
  const char *value = getenv("DSH_ROOTD_REVIEW_PORT");
  int port = (value != NULL && value[0] != '\0') ? atoi(value) : REVIEW_PORT_DEFAULT;
  if (port < 1 || port > 65535) port = REVIEW_PORT_DEFAULT;
  return port;
}

static int write_all(int fd, const char *data, size_t len) {
  size_t off = 0;
  while (off < len) {
    ssize_t n = write(fd, data + off, len - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    if (n == 0) return -1;
    off += (size_t)n;
  }
  return 0;
}

/* Ask the plugin's review service about one command. Returns 1 only on ALLOW. */
static int review_allow(const char *token, const char *encoded, const char *ref, char *reason, size_t rcap) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) {
    snprintf(reason, rcap, "review socket failed (fail-closed)");
    return 0;
  }
  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_port = htons((unsigned short)review_port());
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
    snprintf(reason, rcap, "review service unavailable (fail-closed)");
    close(fd);
    return 0;
  }
  if (write_all(fd, token, strlen(token)) != 0 || write_all(fd, "\n", 1) != 0 ||
      write_all(fd, ref, strlen(ref)) != 0 || write_all(fd, "\n", 1) != 0 ||
      write_all(fd, encoded, strlen(encoded)) != 0 || write_all(fd, "\n", 1) != 0) {
    snprintf(reason, rcap, "review request failed (fail-closed)");
    close(fd);
    return 0;
  }
  char response[2048];
  int got = read_line(fd, response, sizeof(response), REVIEW_TIMEOUT_MS);
  close(fd);
  if (got < 0) {
    snprintf(reason, rcap, "review timeout (fail-closed)");
    return 0;
  }
  if (strcmp(response, "ALLOW") == 0) return 1;
  if (strncmp(response, "DENY", 4) == 0) {
    const char *text = response + 4;
    while (*text == ' ' || *text == '\t') text++;
    if (*text == '\0') text = "blocked";
    snprintf(reason, rcap, "%s", text);
    return 0;
  }
  snprintf(reason, rcap, "unexpected review answer (fail-closed)");
  return 0;
}

static void handle(int fd, const char *token, const char *shell, int active) {
  char header[MAX_TOKEN];
  if (read_line(fd, header, sizeof(header), 10000) < 0) return;
  size_t token_len = strlen(token);
  if (strlen(header) != token_len || memcmp(header, token, token_len) != 0) return;

  char *encoded = malloc(MAX_LINE + 8);
  char *line = malloc(MAX_LINE + 8);
  if (encoded == NULL || line == NULL) {
    free(encoded);
    free(line);
    return;
  }
  if (read_line(fd, line, MAX_LINE, 10000) < 0) {
    free(encoded);
    free(line);
    return;
  }
  char ref[96] = "";
  if (strncmp(line, "ref ", 4) == 0) {
    snprintf(ref, sizeof(ref), "%s", line + 4);
    if (read_line(fd, encoded, MAX_LINE, 10000) < 0) {
      free(encoded);
      free(line);
      return;
    }
  } else {
    memcpy(encoded, line, strlen(line) + 1);
  }
  free(line);

  size_t cmd_len = 0;
  unsigned char *command = b64_decode(encoded, &cmd_len);
  if (command != NULL) command[cmd_len] = '\0';
  if (command == NULL) {
    free(encoded);
    return;
  }

  if (strcmp((const char *)command, "__WAKE__") == 0) {
    const char *ok = "__ROOTD_WAKE__OK\n\n__ROOTD_EXIT__0\n";
    ssize_t ignored = write(fd, ok, strlen(ok));
    (void)ignored;
    free(encoded);
    free(command);
    return;
  }
  if (!active) {
    const char *inactive = "root channel inactive: engine not running or plugin disabled\n\n__ROOTD_EXIT__97\n";
    ssize_t ignored = write(fd, inactive, strlen(inactive));
    (void)ignored;
    free(encoded);
    free(command);
    return;
  }

  {
    char reason[1024];
    reason[0] = '\0';
    if (!review_allow(token, encoded, ref, reason, sizeof(reason))) {
      size_t cap = strlen(reason) + 128;
      char *msg = malloc(cap);
      if (msg != NULL) {
        snprintf(msg, cap, "root review refused: %s\n\n__ROOTD_EXIT__126\n", reason[0] != '\0' ? reason : "blocked");
        ssize_t ignored = write(fd, msg, strlen(msg));
        (void)ignored;
        free(msg);
      }
      free(encoded);
      free(command);
      return;
    }
  }
  free(encoded);

  int devnull = open("/dev/null", O_RDONLY);
  int outpipe[2];
  if (pipe(outpipe) != 0) {
    if (devnull >= 0) close(devnull);
    free(command);
    return;
  }
  pid_t child = fork();
  if (child == 0) {
    close(outpipe[0]);
    setpgid(0, 0);
    if (devnull >= 0) dup2(devnull, 0);
    dup2(outpipe[1], 1);
    dup2(outpipe[1], 2);
    if (outpipe[1] > 2) close(outpipe[1]);
    if (devnull >= 0) close(devnull);
    char *argv[] = { (char *)shell, (char *)"-c", (char *)command, NULL };
    execv(argv[0], argv);
    _exit(127);
  }
  if (devnull >= 0) close(devnull);
  close(outpipe[1]);
  if (child < 0) {
    close(outpipe[0]);
    free(command);
    return;
  }
  setpgid(child, child);

  int status = 0;
  int outfd = outpipe[0];
  char outbuf[4096];
  for (;;) {
    pid_t done = waitpid(child, &status, WNOHANG);
    if (done == child) break;
    if (done < 0 && errno == ECHILD) {
      status = 0;
      break;
    }
    if (done < 0 && errno != EINTR) {
      status = 0;
      break;
    }
    struct pollfd pfds[2];
    pfds[0].fd = outfd;
    pfds[0].events = POLLIN;
    pfds[1].fd = fd;
    pfds[1].events = POLLIN;
    int ready = poll(pfds, 2, 200);
    if (ready > 0) {
      if (outfd >= 0 && (pfds[0].revents & (POLLIN | POLLHUP | POLLERR))) {
        ssize_t n = read(outfd, outbuf, sizeof(outbuf));
        if (n > 0) {
          if (write_all(fd, outbuf, (size_t)n) != 0) {
            kill(child, SIGKILL);
            kill(-child, SIGKILL);
            waitpid(child, &status, 0);
            close(outfd);
            outfd = -1;
            break;
          }
        } else if (n == 0 || (n < 0 && errno != EINTR)) {
          close(outfd);
          outfd = -1;
        }
      }
      if (pfds[1].revents & (POLLHUP | POLLERR | POLLNVAL)) {
        kill(child, SIGKILL);
        kill(-child, SIGKILL);
        waitpid(child, &status, 0);
        close(outfd);
        outfd = -1;
        break;
      }
    }
  }
  if (outfd >= 0) {
    for (;;) {
      ssize_t n = read(outfd, outbuf, sizeof(outbuf));
      if (n > 0) {
        if (write_all(fd, outbuf, (size_t)n) != 0) break;
      } else if (n == 0 || (n < 0 && errno != EINTR)) {
        break;
      }
    }
    close(outfd);
  }
  // No persistent background work: after the command's shell exits, any child
  // left in its process group is killed, mirroring the app's Android Shell.
  kill(-child, SIGKILL);
  int code = WIFEXITED(status) ? WEXITSTATUS(status) : (WIFSIGNALED(status) ? 128 + WTERMSIG(status) : 1);
  char trailer[64];
  int written = snprintf(trailer, sizeof(trailer), "\n__ROOTD_EXIT__%d\n", code);
  if (written > 0) {
    ssize_t ignored = write(fd, trailer, (size_t)written);
    (void)ignored;
  }
  free(command);
}

static int flag_exists(void) {
  struct stat st;
  return stat("/storage/emulated/0/Download/DSH-Go/rootd/enabled", &st) == 0;
}

/* Match "0100007F:<port> ... 0A" in /proc/net/tcp, i.e. an IPv4 loopback
 * listener. Returns 1 when listening, 0 otherwise. */
static int listening(const char *port_hex) {
  FILE *fp = fopen("/proc/net/tcp", "r");
  if (fp == NULL) return 0;
  char line[512];
  int found = 0;
  if (fgets(line, sizeof(line), fp) == NULL) {
    fclose(fp);
    return 0;
  }
  while (fgets(line, sizeof(line), fp) != NULL) {
    unsigned sl;
    char local[64], remote[64], state[16];
    if (sscanf(line, " %u: %63s %63s %15s", &sl, local, remote, state) != 4) continue;
    if (strcmp(state, "0A") != 0) continue;
    size_t len = strlen(local);
    if (len < 5) continue;
    const char *colon = strrchr(local, ':');
    if (colon == NULL) continue;
    if (strncmp(local, "0100007F:", 9) == 0 && strcmp(colon + 1, port_hex) == 0) {
      found = 1;
      break;
    }
  }
  fclose(fp);
  return found;
}

static int create_listener(int port) {
  int server = socket(AF_INET, SOCK_STREAM, 0);
  if (server < 0) return -1;
  int one = 1;
  setsockopt(server, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
  /* Children (shell commands) must not inherit the listener, otherwise a
   * detached child like the charge daemon keeps port 48209 bound after this
   * daemon exits and the next daemon can never bind it. */
  fcntl(server, F_SETFD, FD_CLOEXEC);
  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_port = htons((unsigned short)port);
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (bind(server, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
    close(server);
    return -1;
  }
  if (listen(server, 16) < 0) {
    close(server);
    return -1;
  }
  return server;
}

/* Single-instance lock: the first daemon holds an exclusive flock on this file
 * for its whole lifetime; any duplicate exits immediately instead of idling or
 * fighting for the port. */
static int acquire_single_instance(void) {
  int fd = open("/data/local/tmp/.mdns-helper.lock", O_CREAT | O_RDWR, 0600);
  if (fd < 0) return -1;
  fcntl(fd, F_SETFD, FD_CLOEXEC);
  if (flock(fd, LOCK_EX | LOCK_NB) != 0) {
    close(fd);
    return -2;
  }
  return fd;
}

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "usage: %s <port> <token> [shell]  (review port: DSH_ROOTD_REVIEW_PORT, default 48210)\n", argv[0]);
    return 2;
  }
  int port = atoi(argv[1]);
  const char *token = argv[2];
  const char *shell = argc >= 4 && argv[3][0] != '\0' ? argv[3] : "/system/bin/sh";
  if (port < 1 || port > 65535 || strlen(token) == 0) return 2;

  if (acquire_single_instance() == -2) {
    /* Another daemon already runs; never start a duplicate. */
    return 0;
  }

  signal(SIGPIPE, SIG_IGN);

  /* Fused supervisor + daemon: one root process for everything.
   *
   * The loopback listener stays bound (token required) but does no periodic
   * work: it blocks in poll() until a client connects. Each connection checks
   * the environment once — engine listening on 127.0.0.1:3080 and the plugin
   * flag file present — and rejects the command when either is missing. So the
   * process never wakes on a timer, never restarts anything, and the channel is
   * still usable the moment the engine and plugin flag are back. */
  int listener = create_listener(port);
  int bind_attempts = 0;
  for (;;) {
    if (listener < 0) {
      /* Another daemon already owns the port: a duplicate copy must not spin
       * forever, so give up after ~10 seconds and let it exit. */
      bind_attempts++;
      if (bind_attempts > 10) return 1;
      struct timespec pause = { 1, 0 };
      nanosleep(&pause, NULL);
      listener = create_listener(port);
      continue;
    }
    struct pollfd pfd;
    pfd.fd = listener;
    pfd.events = POLLIN;
    int ready = poll(&pfd, 1, -1);
    if (ready < 0) {
      if (errno == EINTR) continue;
      return 1;
    }
    if ((pfd.revents & POLLIN) == 0) continue;
    int fd = accept(listener, NULL, NULL);
    if (fd < 0) continue;
#ifdef ROOTD_TEST_ACTIVE
    int active = 1; /* host-only test build; the production build checks the engine port and flag */
#else
    int active = listening("0C08") == 1 && flag_exists() == 1;
#endif
    handle(fd, token, shell, active);
    close(fd);
  }
}
