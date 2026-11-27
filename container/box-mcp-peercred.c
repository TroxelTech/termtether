/*
 * Peer pid and uids of an accepted unix socket.
 * macOS only: LOCAL_PEERPID, getpeereid for the euid, and proc_pidinfo for the
 * real uid. getpeereid's second result is the egid, not a uid, so it is not
 * reported. The daemon dups the socket onto fd 3 and execs this with argv "3".
 * Stdout is one line, or nothing on failure:
 *   pid=<pid> uid=<euid> ruid=<ruid>
 */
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
#else
int main(void) {
  fprintf(stderr, "box-mcp-peercred: macOS only\n");
  return 2;
}
#endif
