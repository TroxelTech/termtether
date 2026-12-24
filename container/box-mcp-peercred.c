/*
 * Peer pid and uids of an accepted unix socket. The daemon hands the socket to
 * this program as fd 3 (child_process stdio) and execs it with argv "3".
 * Stdout is one line, or nothing on failure:
 *   pid=<pid> uid=<euid> ruid=<ruid>
 * uid is the peer's effective uid when it connected. ruid is the real uid of the
 * process at that pid now; a pid that no longer runs under the connect-time euid
 * (exited, reused, or changed credentials) is not reported.
 *
 * macOS: LOCAL_PEERPID, getpeereid for the euid, and proc_pidinfo for the real
 * uid. getpeereid's second result is the egid, not a uid, so it is not reported.
 * Linux: SO_PEERCRED for the pid and euid, and /proc/<pid>/status for the real
 * uid. Linux boxes have no compiler: the release builds this statically
 * (scripts/build-peercred.mjs) and ships it inside the signed source tarball.
 */
/* struct ucred; it must be defined before the first system header. */
#ifdef __linux__
#define _GNU_SOURCE
#endif
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#ifdef __APPLE__
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/un.h>
#include <libproc.h>
#include <sys/proc_info.h>

int main(int argc, char **argv) {
  pid_t pid;
  socklen_t len;
  uid_t euid;
  gid_t egid;
  struct proc_bsdinfo bi;

  if (argc != 2 || strcmp(argv[1], "3") != 0) return 2;
  pid = (pid_t)-1;
  len = (socklen_t)sizeof(pid);
  if (getsockopt(3, SOL_LOCAL, LOCAL_PEERPID, &pid, &len) != 0) return 1;
  if (len != (socklen_t)sizeof(pid) || pid <= 1) return 1;
  if (getpeereid(3, &euid, &egid) != 0) return 1;
  /* The real uid is the process's, read by pid. A pid that no longer runs under the
   * connect-time euid is not reported (exited, reused, or changed credentials). */
  memset(&bi, 0, sizeof(bi));
  if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &bi, (int)sizeof(bi)) != (int)sizeof(bi)) return 1;
  if ((pid_t)bi.pbi_pid != pid || bi.pbi_uid != euid) return 1;
  if (printf("pid=%ld uid=%lu ruid=%lu\n", (long)pid, (unsigned long)euid, (unsigned long)bi.pbi_ruid) < 0) return 1;
  if (fflush(stdout) != 0) return 1;
  return 0;
}
#elif defined(__linux__)
#include <sys/socket.h>
#include <sys/types.h>

/* Real and effective uid from the "Uid:" line of /proc/<pid>/status. */
static int proc_uids(pid_t pid, unsigned long *ruid, unsigned long *euid) {
  char path[64];
  char line[256];
  FILE *f;
  int found = 0;

  if (snprintf(path, sizeof(path), "/proc/%ld/status", (long)pid) >= (int)sizeof(path)) return -1;
  f = fopen(path, "r");
  if (!f) return -1;
  while (fgets(line, sizeof(line), f)) {
    if (strncmp(line, "Uid:", 4) == 0) {
      found = sscanf(line + 4, "%lu %lu", ruid, euid) == 2;
      break;
    }
  }
  fclose(f);
  return found ? 0 : -1;
}

int main(int argc, char **argv) {
  struct ucred cred;
  socklen_t len;
  unsigned long ruid, euid;

  if (argc != 2 || strcmp(argv[1], "3") != 0) return 2;
  memset(&cred, 0, sizeof(cred));
  len = (socklen_t)sizeof(cred);
  if (getsockopt(3, SOL_SOCKET, SO_PEERCRED, &cred, &len) != 0) return 1;
  /* pid 0: the peer is in a pid namespace this process cannot see. */
  if (len != (socklen_t)sizeof(cred) || cred.pid <= 1) return 1;
  if (proc_uids(cred.pid, &ruid, &euid) != 0) return 1;
  if (euid != (unsigned long)cred.uid) return 1;
  if (printf("pid=%ld uid=%lu ruid=%lu\n", (long)cred.pid, (unsigned long)cred.uid, ruid) < 0) return 1;
  if (fflush(stdout) != 0) return 1;
  return 0;
}
#else
int main(void) {
  fprintf(stderr, "box-mcp-peercred: macOS and Linux only\n");
  return 2;
}
#endif
