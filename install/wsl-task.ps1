# TermTether for Windows (WSL2): the keep-alive loop the Scheduled Task \TermTether\KeepAlive-<distro>-<SID> runs.
#
# WSL stops a distro's VM a little while after its last wsl.exe client exits (upstream:
# https://github.com/microsoft/WSL/issues/9968, and the timeout request https://github.com/microsoft/WSL/issues/6782),
# and the TermTether box inside it goes with it. This loop keeps one client attached:
#     <System32>\wsl.exe -d <distro> --exec /bin/sleep infinity
# and starts it again a minute after it exits (wsl --shutdown, wsl --terminate, an update).
#
# -FirstRunSeconds (the start-at-boot task): when the first wsl.exe exits sooner than that, the loop ends with its
# exit code instead of waiting, so the task stops and the admin window that registered it can tell from Task
# Scheduler alone, without a file. After a real boot the trigger's one-minute repetition starts the task again.
#
# Hack audit S12: this is a real script, linted by PSScriptAnalyzer and run by Pester against a fake wsl.exe
# (test/wsl-task.Tests.ps1), instead of a loop concatenated out of strings. The task does NOT run this file
# with -File, on purpose:
#   - A -File script is subject to the execution policy. Where Group Policy sets AllSigned or RemoteSigned, an
#     unsigned script on disk does not run, and `-ExecutionPolicy Bypass` on the command line does not override
#     a policy set by Group Policy. The task would then fail silently on exactly the managed machines where it
#     is hardest to notice. -Command is not subject to the execution policy.
#   - install.ps1 runs as `irm | iex` with no folder beside it, and an S4U task may run as another account; a
#     file would have to be written into that account's profile and kept in step with the task.
#   - -EncodedCommand is not used either: an encoded command in a Scheduled Task is what malware looks like to
#     Defender and other EDR tools.
# So scripts/embed-keepalive.mjs turns this file into ONE line (Get-TtKeepAliveLoop in install/wsl-keepalive.ps1)
# and the task runs   powershell.exe -NoProfile -WindowStyle Hidden -Command "& { <that line> } -Wsl ... -Distro ..."
#
# The one-line form has rules, which the generator checks: no comment after code on a line, no line
# continuation, no here-string, no double quotes, the param block on one line, and `} else {` on one line (a line that ends with
# `{` is joined to the next with a space, every other line with `; `, so a line starting with `else` would be
# cut off from its `if`). Works on Windows PowerShell 5.1 and PowerShell 7.
param([Parameter(Mandatory)][string]$Wsl, [Parameter(Mandatory)][string]$Distro, [int]$FirstRunSeconds = 0)
$up = [System.Diagnostics.Stopwatch]::StartNew()
while ($true) {
    & $Wsl -d $Distro --exec /bin/sleep infinity
    $code = $LASTEXITCODE
    if ($up.Elapsed.TotalSeconds -lt $FirstRunSeconds) {
        exit $code
    }
    Start-Sleep -Seconds 60
}
