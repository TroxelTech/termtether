# TermTether on Windows 10/11 (via WSL2, beta)

TermTether runs on Windows through **WSL 2**, Microsoft's Linux VM. The box agent is the normal Linux agent,
running in a WSL 2 distro with systemd. Native Windows (no WSL) is not supported.

> **Status: beta.** Set it up from Windows with the PowerShell line on your dashboard's **Windows (WSL2, beta)**
> tab ([the Windows installer](#the-windows-installer-installps1)). It turns on WSL, sets up a distro and runs the
> Linux installer inside it. If you already have a WSL 2 distro, you can also run the Linux installer in it
> yourself ([below](#inside-a-wsl-2-distro-you-already-have)). The public guide is https://termtether.io/docs/windows.

## Requirements

- Windows 10 22H2 (build 19045) or Windows 11, **x64**. ARM64 Windows is not supported.
- Hardware virtualization turned on in the BIOS/UEFI (VT-x, AMD-V or SVM).
- WSL 2 from the Microsoft Store (version 2.0 or newer; `wsl --update` gets it), with a distro that runs
  **systemd**. A WSL 1 distro cannot run TermTether ([see below](#wsl-1)).

## Inside a WSL 2 distro you already have

Open your WSL 2 distro's own shell (its home, not `/mnt/c`) and run the Linux one-liner, as on any Linux machine
(the dashboard tile's **Linux / macOS** tab gives it with your setup ticket):

```sh
curl -fsSL https://termtether.io/install | bash
```

Before it redeems a ticket or downloads anything, the installer checks that it can work here. It stops, changing
nothing, when:

- the distro is **WSL 1**;
- **systemd** is not PID 1. It prints the two lines to add to `/etc/wsl.conf` (`[boot]` / `systemd=true`) and the
  Windows command that restarts the distro, `wsl --terminate <distro>` (this closes open sessions in that distro);
- your home or the install directory is on a **Windows drive** (`/mnt/c` and the like), where Linux file permissions
  do not hold;
- the distro has **no package manager it supports** (apt, dnf, pacman, apk, zypper).

TermTether installs as a normal user, not root, as on Linux.

### Keeping the box online

WSL stops its VM, and your box with it, shortly after the last Windows program using WSL exits. The Windows
installer sets up a keep-alive task for you ([below](#keep-alive-task)). If you installed from inside the distro
with the Linux installer, there is no task. Add it with [`-Repair`](#repair-and-uninstall), or **keep a Windows
terminal open on this distro** (for example a Windows Terminal tab running `wsl -d <distro>`). The installer's
summary says when no keep-alive task is set up, and `termtether doctor` reports it and offers the repair.

### WSL 1

TermTether never converts a WSL 1 distro. Upgrade it yourself with
[Microsoft's instructions](https://learn.microsoft.com/en-us/windows/wsl/install#upgrade-version-from-wsl-1-to-wsl-2)
or install a fresh Ubuntu 24.04 distro, which uses WSL 2.

## `termtether doctor` on WSL

Inside WSL, `termtether doctor` adds a **checking WSL…** section:

| Check | When it is a problem | What doctor does |
|---|---|---|
| WSL version | WSL 1 | points at Microsoft's upgrade instructions; runs nothing |
| systemd | not PID 1 | offers to add `[boot] systemd=true` to `/etc/wsl.conf`, then tells you to run `wsl --shutdown` in Windows |
| Install location | home or install under `/mnt/<drive>` | prints the reinstall steps |
| WSL interop | off | offers to add `[interop] enabled=true` to `/etc/wsl.conf`, then tells you to run `wsl --terminate <distro>` in Windows |
| Keep-alive task | missing or disabled (checking needs interop) | offers to run `install.ps1 -Repair` in Windows PowerShell, which registers the task again. When the task is fine, says whether it starts with Windows or at logon |
| Clock | more than 30 s off, usually after sleep | offers `sudo hwclock -s`; or run `w32tm /resync` in Windows |
| Networking | NAT (the default) | a note only |

Every fix shows the exact command and runs only after your yes.

## Known limits

- **Sleep, hibernate and Windows Update restarts take the box offline.** After a restart it comes back when you log
  on, or when Windows starts if you chose [start at boot](#keep-alive-task).
- **Networking**: in WSL's default NAT mode, devices on your LAN cannot reach the box directly, so connections go
  through STUN/TURN as from any NAT. Mirrored networking (Windows 11 22H2+, a global WSL setting in
  `%UserProfile%\.wslconfig`) allows direct LAN connections.
- **ARM64 Windows** is not supported.
- The clock in WSL can drift after sleep; doctor checks it.

## Windows-side agents and GPU model servers

None of these setups has been verified by us yet. What we expect:

- **(a) An agent CLI in WSL calling a model server on Windows** (Ollama, LM Studio): expected to work. With
  mirrored networking, `http://localhost:<port>` should reach it. In the default NAT mode, use the Windows host's
  address as seen from WSL (the default gateway, `ip route show default`), and make the server listen beyond
  127.0.0.1 (Ollama: `OLLAMA_HOST=0.0.0.0`; LM Studio: its option to serve on the local network). Windows Defender
  Firewall may need an inbound rule for that port, scoped to the private/WSL network. Do not expose it to the
  internet.
- **(b) A model running fully inside WSL on the GPU**: NVIDIA CUDA is expected to work through WSL 2's GPU
  passthrough, with the Windows NVIDIA driver and no GPU driver installed inside Linux. AMD is patchier and Intel
  less mature: they may work.
- **(c) A native Windows CLI agent started from a TermTether pane** (typing `foo.exe` in tmux, through WSL
  interop): expected to work, with caveats. Output goes through Windows' ConPTY translation (some TUI quirks);
  Ctrl-C and window resize can misbehave or lag; files under `/mnt/c` are slow; the Windows process is tied to the
  pane. WSL interop must be on (`termtether doctor` checks it and offers the fix).
- **Not supported**: attaching to a Windows console or agent that is already running (that would need a native
  Windows port), and GUI-only agents (TermTether drives terminals).

## The Windows installer (`install.ps1`)

### Install command

Sign in, press **+ Add a box**, then **Get setup command** on the new tile, and pick the **Windows (WSL2, beta)**
tab. Paste the line into a normal (not admin) PowerShell window. It has the form
`$env:TT_ENROLL='tte_…'; $env:TT_HANDLE='box'; $env:TT_OWNER_HINT='you@example.com'; irm https://termtether.io/install.ps1 | iex`
(on another tier also `$env:RELAY_BASE_DOMAIN='<base>'` and that tier's address).
`https://<base>/install.ps1` redirects to the tier's release channel on `get.termtether.io`, which serves the
`install.ps1` from that channel's release. The setup ticket travels in an environment variable, never in the URL,
and is redeemed only by the Linux installer inside WSL. The script removes it from its own process at once.
`irm | iex` is not subject to the PowerShell execution policy, so nothing asks you to change it.

PowerShell saves every line you paste to your history file (PSReadLine's `ConsoleHost_history.txt` in your
profile) before the script starts, so a line that holds the ticket leaves it there until the ticket expires or is
used. Where the dashboard offers it, the Windows tab gives a line with `$env:TT_ENROLL='ask'` instead, and a
second **Copy ticket** button. The script then asks for the ticket in a hidden prompt (`Read-Host -AsSecureString`):
paste it there and press Enter. Nothing you paste there reaches the history file, a transcript, the log or an
error message.

- The ticket gets the same format check as one given in `TT_ENROLL`. A value of the wrong shape is not shown; the
  prompt asks again, and after three tries setup stops with nothing changed.
- Pressing Enter on an empty prompt cancels setup with nothing changed. If a saved setup is waiting after the
  WSL restart, it stays, and the message gives the `irm https://<base>/install.ps1 | iex` line that continues it.
- Without an interactive console (input redirected, a scheduled job) it does not wait: it stops with a message
  that it needs a PowerShell window.
- `-Repair` and `-Uninstall` need no ticket and never ask.
- A line with the ticket itself in `TT_ENROLL` keeps working as before. An `install.ps1` older than this
  change stops on `'ask'` with "does not look like a setup ticket" and changes nothing.
- A copied ticket can stay in Windows clipboard history (Win+V) and, if it is on, the cloud clipboard. Clear it
  there after setup (Win+V, then Clear all), or paste it only at the hidden prompt.

To verify `install.ps1`, use the `server-v<version>` GitHub Release of the public TermTether repository, the
repository this source comes from. Each release lists `install.ps1` among its assets and in its `SHA256SUMS`:

```sh
gh release download server-v<version> --repo <owner>/<repo> --pattern install.ps1 --pattern SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS   # prints "install.ps1: OK"
```

In PowerShell, compare `(Get-FileHash .\install.ps1).Hash` with the `install.ps1` line of `SHA256SUMS`
(`Select-String install.ps1 .\SHA256SUMS`). The public release workflow also attests the build provenance of
`install.ps1`, so on such a release
`gh attestation verify install.ps1 --repo <owner>/<repo> --signer-workflow <owner>/<repo>/.github/workflows/release.yml`
checks where it was built (the release notes give the exact command for `source.tgz`). Releases cut in the private
development repository have no attestation, so that command fails for them; their `SHA256SUMS` check still works.

For a careful install, download the script and read it first (it is one plain-text file),
set `$env:TT_ENROLL` from the dashboard line in the same window, and run it with
`powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1` (that `Bypass` applies to that one process
only; never run `Set-ExecutionPolicy` for TermTether).

### What it changes on Windows

It shows one summary of every change before applying any of it, and asks once:

1. **Checks** (nothing changed): Windows version, x64, virtualization.
2. **WSL features**, if they are off, in one elevated (UAC) step that never sees your ticket.
3. **A restart, if Windows needs one**. After you log on, a PowerShell window shows the one line to paste to
   continue; nothing is downloaded or run by itself at logon. The ticket is kept across the restart only in a
   file encrypted for your Windows account and readable only by you, deleted as soon as the installer resumes.
   A ticket is valid for an hour; after a long restart, get a new command from the dashboard.
4. **The distro**: you choose between your existing WSL 2 distros (your default marked; Docker Desktop's and
   Rancher Desktop's own distros hidden) and **a fresh Ubuntu 24.04 for TermTether**. A fresh one gets a Linux user
   whose password you pick. An existing one is used as its default non-root user. If systemd is off there, it asks
   separately, default No, before enabling it in that distro's `/etc/wsl.conf`, because that restarts the distro
   and closes open sessions in it; declining means TermTether is not installed. WSL 1 distros are listed as not
   eligible, with the link above.
5. **Networking (optional, Windows 11 22H2+)**: it asks, default No, whether to turn on mirrored networking in
   `%UserProfile%\.wslconfig`. That changes networking for all your WSL distros, so it keeps a backup and marks the
   line it adds.
6. **The keep-alive task** ([below](#keep-alive-task)).
7. **The Linux installer**, inside the distro as your Linux user, exactly as in
   [Inside a WSL 2 distro you already have](#inside-a-wsl-2-distro-you-already-have), with one summary at the end.

### Keep-alive task

`install.ps1` carries its keep-alive code (a generated copy of `install/wsl-keepalive.ps1`), so the dashboard's
one-line `irm … | iex` and a single downloaded file both register the task. It is:

- Name: `\TermTether\KeepAlive-<distro>-<SID>`, for the distro you chose and your Windows account (its SID, which
  `whoami /user` shows), because all Windows accounts on a PC share the task names. The installer never changes
  another account's task. Older releases left the SID out; the next install or `-Repair` replaces such a task.
- Runs: a hidden PowerShell loop. It starts System32 `wsl.exe -d <distro> --exec /bin/sleep infinity` for only
  that distro, and about a minute after that `wsl.exe` exits (`wsl --shutdown` or `wsl --terminate`) it starts it
  again. At logon the loop is System32
  `conhost.exe --headless` around System32 `powershell.exe`, so no window shows. At boot it is System32
  `powershell.exe` directly, because that task has no desktop.
- When: at your logon. If you say yes to the installer's question (default No), also at boot, before anyone logs on
  (logon type S4U, so no password is stored). Only that choice needs admin: a separate window registers the task,
  and it never sees your ticket. That window only registers or removes the task. [`-Repair -AtBoot`](#repair-and-uninstall)
  turns it on later and `-Repair -NoAtBoot` turns it off. The window stays open for up to a
  minute to check the new task. If `wsl.exe` exits within 30 seconds while the admin window checks it, or Windows
  cannot keep the task running, the installer registers it for logon only and tells you so.
- What start at boot means for a locked or stolen PC: your signed-in devices can use the box while the PC is locked
  or nobody is logged on. If the PC is stolen and turned on, the box starts too, without your Windows password.
  BitLocker with a startup PIN stops the PC before that point. If you lose a PC, remove its box from your account in
  the dashboard.
- The loop is what brings the distro back. Task Scheduler is also asked to restart the task every minute (up to
  999 times) and to repeat the trigger every minute, but a clean `wsl.exe` exit is not a failure it restarts, and
  the repetition does not run until the logon or boot trigger itself has fired. The task has no time limit and
  keeps running on battery.
- One exception at boot: if the first `wsl.exe` exits within 30 seconds, the task ends, and the trigger's one-minute
  repetition starts it again.
- It holds no ticket, token or password.

### Repair and uninstall

Run these in PowerShell; neither needs a ticket:

```powershell
& ([scriptblock]::Create((irm https://termtether.io/install.ps1))) -Repair
& ([scriptblock]::Create((irm https://termtether.io/install.ps1))) -Uninstall
```

- **`-Repair`** re-runs every step that is safe to repeat on the distro the installer recorded (WSL features,
  its `wsl.conf` keys, the keep-alive task, its `.wslconfig` line), then runs
  `termtether doctor` in the distro. It needs no ticket, never enrolls a new box, and never converts WSL 1. Add
  `-Mirrored` to turn on mirrored networking, or `-AtBoot` / `-NoAtBoot` to start the box with Windows or only when
  you log on. Without either, the task keeps the start it has; one that starts with Windows asks for admin again.
  With TermTether in more than one distro, add `-Distro <name>` to say which one; `termtether doctor` gives you the
  command with its own distro's name.
- **`-Uninstall`** asks first, then removes the keep-alive task (with an admin prompt if it starts with Windows), runs
  TermTether's uninstall inside the distro, and reverts only the `.wslconfig` line it added. It leaves systemd on in the distro, because other things there
  may depend on it, unless you ask (`-RevertSystemd`, or a default-No question offered only when TermTether turned
  systemd on). Removing the distro itself is a separate question, offered only for a distro TermTether
  created. The WSL features, the log `%LOCALAPPDATA%\TermTether\install-ps1.log` and the Task Scheduler folder
  `\TermTether` stay. If you ran the Linux installer yourself and added the task with `-Repair`, it
  offers to remove only that task: run `termtether uninstall` in the distro for the rest. If another distro's task is
  left, it says so; run it again to remove that one.
