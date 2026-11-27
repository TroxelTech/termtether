# TermTether for Windows (WSL2): the keep-alive Scheduled Task.
#
# WSL stops its VM, and the TermTether box inside it, once no wsl.exe client is attached. This module keeps
# one attached: a Scheduled Task \TermTether\KeepAlive-<distro> runs a hidden PowerShell loop that starts
#     <System32>\wsl.exe -d <distro> --exec /bin/sleep infinity
# and, about a minute after that wsl.exe exits, starts it again. The loop writes wsl.exe's exit code to
# a file under the task user's TermTether state folder (the -UserId profile, not the account that
# registered the task). The boot health check reads that same file, so an S4U
# wsl.exe that exits while the loop is still running is a failed boot and the task falls back to logon.
# It starts at logon (and, with -AtBoot, at startup). The task holds no secrets: no ticket, no token, no password.
#
# Functions only, no side effects when loaded: install.ps1 carries a generated copy of this file
# (scripts/embed-keepalive.mjs) and the tests dot-source it.
# Works on Windows PowerShell 5.1 and PowerShell 7.
#
#   Get-TtTaskName <distro>            the task's full path; ONE rule, shared with `termtether doctor`
#   New-TtKeepAliveDefinition ...      pure: the task as plain data (action, triggers, principal, settings)
#   Register-TtKeepAlive ...           register (idempotent, replaces an existing one) and start it
#   Unregister-TtKeepAlive <distro>    remove it (no error when it is not there)

# Every task this module makes lives in this Task Scheduler folder.
function Get-TtTaskFolder { return '\TermTether\' }

# True when this process is 32-bit on 64-bit Windows. Its System32 is SysWOW64, so a program this
# process starts itself uses Sysnative. Task Scheduler and RunOnce are not this process: they must
# not be given that path.
function Test-TtNarrowProcess {
    return ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess)
}

# System programs this process starts. pwsh on a non-Windows host reports an empty SystemDirectory;
# the fallback keeps the tests deterministic. Do not put this path in a scheduled task.
function Get-TtSystemDir {
    $win = [Environment]::GetFolderPath('Windows')
    if (-not $win) { $win = 'C:\Windows' }
    if (Test-TtNarrowProcess) { return (Join-TtWinPath $win 'Sysnative') }
    $dir = [Environment]::SystemDirectory
    if ($dir) { return $dir }
    return (Join-TtWinPath $win 'System32')
}

# The System32 a 64-bit process sees (%SystemRoot%\System32). Paths written into the task use this,
# never Sysnative: the alias exists only for a 32-bit caller.
function Get-TtTaskSystemDir {
    $win = [Environment]::GetFolderPath('Windows')
    if (-not $win) { $win = 'C:\Windows' }
    return (Join-TtWinPath $win 'System32')
}

# Join with a backslash. Join-Path on a non-Windows host treats C: as a drive and refuses it, and these
# paths are Windows paths even when the tests run elsewhere.
function Join-TtWinPath {
    param([AllowEmptyString()][string]$Dir, [Parameter(Mandatory)][string]$Name)
    if (-not $Dir) { return $Name }
    if ($Dir.EndsWith('\') -or $Dir.EndsWith('/')) { return $Dir + $Name }
    return $Dir + '\' + $Name
}

# True when -UserId is a different account from this process. Unknown here (no Windows identity)
# stays false, so a test user is not treated as someone else.
function Test-TtOtherAccount {
    param([AllowEmptyString()][string]$UserId)
    if (-not $UserId) { return $false }
    try { $me = Get-TtCurrentUserId } catch { return $false }
    return ($UserId -ne $me)
}

# ProfileImagePath for a Windows account: NTAccount, then SID, then the profile list.
# Empty when the account or the key cannot be read. Administrators can read another user's key.
function Get-TtProfileImagePath {
    param([Parameter(Mandatory)][string]$UserId)
    try {
        $acc = New-Object System.Security.Principal.NTAccount($UserId)
        $sid = $acc.Translate([System.Security.Principal.SecurityIdentifier]).Value
        $key = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\' + $sid
        return [string](Get-ItemProperty -LiteralPath $key -Name ProfileImagePath -ErrorAction Stop).ProfileImagePath
    } catch { return '' }
}

# LocalAppData for the account the task runs as. The registering process may be a different admin
# (over-the-shoulder elevation). The S4U task writes the exit file here, and that admin reads it.
function Get-TtUserLocalAppData {
    param([AllowEmptyString()][string]$UserId)
    if (Test-TtOtherAccount $UserId) {
        $profile = Get-TtProfileImagePath $UserId
        if (-not $profile) { return '' }
        return (Join-TtWinPath (Join-TtWinPath $profile 'AppData') 'Local')
    }
    return [Environment]::GetFolderPath('LocalApplicationData')
}

# Exit-code file for one distro. The loop writes it when wsl.exe returns. Wait-TtTaskRunning reads it.
# No $env: here: the launch text embeds the path this returns, and that text is scanned for secrets.
function Get-TtKeepAliveMarkerPath {
    param([AllowEmptyString()][string]$Distro, [AllowEmptyString()][string]$UserId)
    $local = Get-TtUserLocalAppData $UserId
    if (-not $local) { return '' }
    $safe = ([regex]::Replace([string]$Distro, '[^A-Za-z0-9._-]', ''))
    if (-not $safe) { $safe = 'distro' }
    $name = 'keepalive-' + $safe + '.exit'
    if (Test-TtOtherAccount $UserId) { return (Join-TtWinPath (Join-TtWinPath $local 'TermTether') $name) }
    return (Join-Path (Join-Path $local 'TermTether') $name)
}

# The keep-alive task's full name for a distro: \TermTether\KeepAlive-<distro>, or '' when nothing usable is
# left of the name. It drops what Task Scheduler rejects in a task name (\ / : * ? " < > | and control
# characters), then trims. `termtether doctor` (ttWslTaskName in container/mobilebar/wsl-doctor.mjs) uses
# the same rule to find the task, and a test checks both against one table of names.
function Get-TtTaskName {
  [CmdletBinding()]
  param([AllowEmptyString()][AllowNull()][string]$Distro)
  $invalid = '[\\/:*?"<>|\x00-\x1F\x7F]'
  $clean = ([regex]::Replace([string]$Distro, $invalid, '')).Trim()
  if ($clean -eq '') { return '' }
  return (Get-TtTaskFolder) + 'KeepAlive-' + $clean
}

# One argument for a Windows command line, quoted so CommandLineToArgvW (which wsl.exe uses) gives it back
# unchanged: a name with a space or a quote stays ONE argument and names exactly that distro.
function ConvertTo-TtWinArg {
  param([AllowEmptyString()][string]$Value)
  if ($Value -ne '' -and $Value -notmatch '[\s"]') { return $Value }
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  $bs = 0
  foreach ($ch in $Value.ToCharArray()) {
    if ($ch -eq '\') { $bs++; continue }
    if ($ch -eq '"') { [void]$sb.Append('\' * (2 * $bs + 1)); [void]$sb.Append('"') }
    else { if ($bs) { [void]$sb.Append('\' * $bs) }; [void]$sb.Append($ch) }
    $bs = 0
  }
  [void]$sb.Append('\' * (2 * $bs))
  [void]$sb.Append('"')
  return $sb.ToString()
}

# The task must never carry a secret: anything shaped like a dashboard ticket (tte_ followed by a long
# token, not merely a name like latte_dev), or the value install.ps1 was started with in TT_ENROLL or
# TT_OWNER_HINT. Task XML is readable by every admin and shows up in event logs; a
# secret there would outlive the install.
function Assert-TtNoSecret {
  param([string[]]$Text)
  $secrets = @()
  foreach ($n in 'TT_ENROLL', 'TT_OWNER_HINT') {
    $v = [Environment]::GetEnvironmentVariable($n)
    if ($v -and $v.Length -ge 4) { $secrets += $v }
  }
  foreach ($t in $Text) {
    if ([string]$t -cmatch '(?<![A-Za-z0-9_])tte_[A-Za-z0-9_-]{16,}') { throw 'keep-alive task: refusing to register a value that contains a ticket (tte_...)' }
    foreach ($s in $secrets) {
      if (([string]$t).Contains($s)) { throw 'keep-alive task: refusing to register a value that contains TT_ENROLL or TT_OWNER_HINT' }
    }
  }
}

# The task action. wsl.exe exits 0 (Interactive) or 1 (S4U) after `wsl --shutdown` / `wsl --terminate`.
# RestartCount does not treat exit 0 as a failure, and a trigger's repetition stays unarmed until that
# trigger itself has fired, so Start-ScheduledTask does not start the repetition. The action is therefore
# a loop: the task stays running, and wsl.exe is started again 60 seconds after it exits.
# -Headless wraps it in `conhost.exe --headless` so an Interactive logon shows no window. S4U has no
# desktop and runs powershell.exe directly.
function Get-TtKeepAliveLaunch {
  param([Parameter(Mandatory)][string]$Distro, [AllowEmptyString()][string]$UserId, [bool]$Headless)
  # PowerShell treats U+2018/U+2019 as quotes, and 5.1 mangles an embedded " on the way to wsl.exe.
  # Names outside this set never get embedded. \z, not $, so a trailing newline is refused too.
  # install.ps1 also checks before it calls in.
  if ($Distro -notmatch '^[A-Za-z0-9._-]+\z') { throw "keep-alive task: '$Distro' is not a usable distro name" }
  $quoted = "'" + ($Distro.Replace("'", "''")) + "'"
  $lb = [char]123
  $rb = [char]125
  $wsl = Join-TtWinPath (Get-TtTaskSystemDir) 'wsl.exe'
  $ps = Join-TtWinPath (Get-TtTaskSystemDir) 'WindowsPowerShell\v1.0\powershell.exe'
  $wslQ = "'" + ($wsl.Replace("'", "''")) + "'"
  $marker = Get-TtKeepAliveMarkerPath -Distro $Distro -UserId $UserId
  $tail = 'Start-Sleep -Seconds 60 '
  if ($marker) {
    $markerQ = "'" + ($marker.Replace("'", "''")) + "'"
    # The exit code is written only after wsl.exe returns. A sleep that stays up writes nothing.
    $tail = '$md = Split-Path -Parent ' + $markerQ + '; if (-not (Test-Path -LiteralPath $md)) ' + $lb + ' New-Item -ItemType Directory -Path $md -Force | Out-Null ' + $rb + '; Set-Content -LiteralPath ' + $markerQ + ' -Value $LASTEXITCODE; Start-Sleep -Seconds 60 '
  }
  $loop = 'while ($true) ' + $lb + ' & ' + $wslQ + ' -d ' + $quoted + ' --exec /bin/sleep infinity; ' + $tail + $rb
  $psArg = '-NoProfile -WindowStyle Hidden -Command ' + (ConvertTo-TtWinArg $loop)
  $markerOut = [string]$marker
  if ($Headless) {
    $conhost = Join-TtWinPath (Get-TtTaskSystemDir) 'conhost.exe'
    return [pscustomobject]@{ Execute = $conhost; Argument = '--headless ' + (ConvertTo-TtWinArg $ps) + ' ' + $psArg; MarkerPath = $markerOut }
  }
  return [pscustomobject]@{ Execute = $ps; Argument = $psArg; MarkerPath = $markerOut }
}

# Pure: the task as plain data, so it can be checked without Windows. Register-TtKeepAlive turns it into
# ScheduledTasks objects.
#   -Distro    the distro the user chose, used verbatim in the action (never another distro)
#   -UserId    DOMAIN\user the task runs as and whose logon starts it
#   -AtBoot    also start at boot, "whether the user is logged on or not" (logon type S4U, no stored
#              password; registering it needs admin)
#   -NoHeadless  run wsl.exe directly instead of through `conhost.exe --headless` (a fallback in case the
#              headless console misbehaves; an Interactive task may then show a console window)
function New-TtKeepAliveDefinition {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Distro,
    [Parameter(Mandatory)][string]$UserId,
    [switch]$AtBoot,
    [switch]$NoHeadless
  )
  $name = Get-TtTaskName $Distro
  if ($name -eq '') { throw "keep-alive task: '$Distro' is not a usable distro name" }
  # Secret check before the character set, so a value that is also an illegal name still reports the secret.
  Assert-TtNoSecret @($Distro, $UserId)
  if ($Distro -notmatch '^[A-Za-z0-9._-]+\z') { throw "keep-alive task: '$Distro' is not a usable distro name" }
  # S4U runs without a desktop, so no window can show; Interactive needs the headless console wrapper.
  $headless = (-not $AtBoot) -and (-not $NoHeadless)
  $launch = Get-TtKeepAliveLaunch -Distro $Distro -UserId $UserId -Headless ([bool]$headless)
  $execute = $launch.Execute
  $arguments = $launch.Argument
  Assert-TtNoSecret @($Distro, $execute, $arguments, $UserId)

  # Backstop once the trigger itself has fired. Repetition is not armed by Start-ScheduledTask, and
  # RestartCount does not see a clean wsl.exe exit, so the loop above is what comes back in a minute.
  # With MultipleInstances IgnoreNew a running copy makes a later repetition a no-op.
  $triggers = @([pscustomobject]@{ Kind = 'AtLogOn'; UserId = $UserId; RepetitionInterval = 'PT1M' })
  if ($AtBoot) { $triggers += [pscustomobject]@{ Kind = 'AtStartup'; UserId = $null; RepetitionInterval = 'PT1M' } }

  $leaf = $name.Substring((Get-TtTaskFolder).Length)
  return [pscustomobject]@{
    TaskName = $name
    TaskPath = (Get-TtTaskFolder)
    TaskLeaf = $leaf
    Distro = $Distro
    Mode = $(if ($AtBoot) { 'AtBoot' } else { 'AtLogOn' })
    Action = [pscustomobject]@{ Execute = $execute; Argument = $arguments }
    Triggers = $triggers
    Principal = [pscustomobject]@{
      UserId = $UserId
      LogonType = $(if ($AtBoot) { 'S4U' } else { 'Interactive' })
      RunLevel = 'Limited'
    }
    Settings = [pscustomobject]@{
      RestartCount = 999
      RestartInterval = 'PT1M'
      ExecutionTimeLimit = 'PT0S'
      AllowStartIfOnBatteries = $true
      DontStopIfGoingOnBatteries = $true
      MultipleInstances = 'IgnoreNew'
      Hidden = $true
      StartWhenAvailable = $true
    }
    Description = "Keeps WSL running for TermTether in '$Distro' (runs: wsl.exe -d <distro> --exec /bin/sleep infinity). Remove with install.ps1 -Uninstall."
    MarkerPath = [string]$launch.MarkerPath
  }
}

function ConvertFrom-TtIsoDuration {
  param([string]$Iso)
  return [System.Xml.XmlConvert]::ToTimeSpan($Iso)
}

# The definition as ScheduledTasks objects (Windows only).
function ConvertTo-TtScheduledTaskParts {
  param([Parameter(Mandatory)]$Definition)
  $d = $Definition
  $action = New-ScheduledTaskAction -Execute $d.Action.Execute -Argument $d.Action.Argument
  $triggers = @()
  foreach ($t in $d.Triggers) {
    if ($t.Kind -eq 'AtLogOn') { $trg = New-ScheduledTaskTrigger -AtLogOn -User $t.UserId }
    else { $trg = New-ScheduledTaskTrigger -AtStartup }
    if ($t.RepetitionInterval) {
      # -AtLogOn/-AtStartup take no repetition parameters on Windows PowerShell 5.1; borrow the pattern
      # from a -Once trigger. No duration means "indefinitely".
      $rep = (New-ScheduledTaskTrigger -Once -At ([datetime]::Today) -RepetitionInterval (ConvertFrom-TtIsoDuration $t.RepetitionInterval)).Repetition
      $rep.Duration = ''
      $trg.Repetition = $rep
    }
    $triggers += $trg
  }
  $principal = New-ScheduledTaskPrincipal -UserId $d.Principal.UserId -LogonType $d.Principal.LogonType -RunLevel $d.Principal.RunLevel
  $s = $d.Settings
  $settings = New-ScheduledTaskSettingsSet `
    -RestartCount $s.RestartCount `
    -RestartInterval (ConvertFrom-TtIsoDuration $s.RestartInterval) `
    -ExecutionTimeLimit (ConvertFrom-TtIsoDuration $s.ExecutionTimeLimit) `
    -MultipleInstances $s.MultipleInstances `
    -AllowStartIfOnBatteries:$s.AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries:$s.DontStopIfGoingOnBatteries `
    -StartWhenAvailable:$s.StartWhenAvailable `
    -Hidden:$s.Hidden
  return [pscustomobject]@{ Action = $action; Triggers = $triggers; Principal = $principal; Settings = $settings }
}

function Get-TtCurrentUserId {
  return [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
}

function Install-TtKeepAliveTask {
  param([Parameter(Mandatory)]$Definition)
  $p = ConvertTo-TtScheduledTaskParts $Definition
  # Stop an instance of an earlier definition first. -Force replaces the definition but not a running
  # instance, and with IgnoreNew the Start below would then be skipped: the old instance (say, the logon
  # task under -Repair -AtBoot) would keep running and the new one would never be tried.
  $old = Get-ScheduledTask -TaskName $Definition.TaskLeaf -TaskPath $Definition.TaskPath -ErrorAction SilentlyContinue
  if ($old -and [string]$old.State -eq 'Running') {
    Stop-ScheduledTask -TaskName $Definition.TaskLeaf -TaskPath $Definition.TaskPath -ErrorAction SilentlyContinue
  }
  # -Force replaces an existing task of the same name, so a repair or a re-run is idempotent.
  Register-ScheduledTask -TaskName $Definition.TaskLeaf -TaskPath $Definition.TaskPath -Action $p.Action `
    -Trigger $p.Triggers -Principal $p.Principal -Settings $p.Settings -Description $Definition.Description `
    -Force -ErrorAction Stop | Out-Null
  # The old loop can still write the exit file while its wsl.exe is stopping. Delete that file after
  # the stop and before Start, so the boot check does not treat the old exit as this start's.
  if ($Definition.MarkerPath) { Remove-Item -LiteralPath $Definition.MarkerPath -Force -ErrorAction SilentlyContinue }
  Start-ScheduledTask -TaskName $Definition.TaskLeaf -TaskPath $Definition.TaskPath -ErrorAction Stop
}

# Register (or replace) and start the keep-alive task for -Distro. Returns
#   @{ TaskName; Mode = 'AtLogOn'|'AtBoot'; Notices = @( @{ Class; Text; Fix } ... ) }
# Notices use install.sh's TT_PRE_NOTICES classes (action, note, info); the caller writes them out.
# With -AtBoot (call it from an elevated process): if the S4U task cannot be registered or does not stay
# running after its first start, the task is registered logon-only instead and a notice says so.
# Errors registering the logon-only task are thrown: without it the box goes offline with the last window.
# -UserId defaults to the current user. From an elevated child, pass the user the non-elevated parent ran
# as: over-the-shoulder elevation runs the child as a different (admin) account.
function Register-TtKeepAlive {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Distro,
    [string]$UserId,
    [switch]$AtBoot,
    [switch]$NoHeadless,
    [int]$StartCheckSeconds = 10
  )
  if (-not $UserId) { $UserId = Get-TtCurrentUserId }
  $notices = @()
  if ($AtBoot) {
    $def = New-TtKeepAliveDefinition -Distro $Distro -UserId $UserId -AtBoot -NoHeadless:$NoHeadless
    $why = $null
    # No shared exit file means the boot check would be looking at the wrong profile, or at none.
    if (-not $def.MarkerPath -and (Test-TtOtherAccount $UserId)) {
      $why = 'the boot check cannot see that account''s profile'
    } else {
      try {
        Install-TtKeepAliveTask $def
        if (-not (Wait-TtTaskRunning -Definition $def -SettleSeconds $StartCheckSeconds)) { $why = 'it did not keep running after its first start' }
      } catch {
        $why = 'Windows refused it (' + $_.Exception.Message + ')'
      }
    }
    if (-not $why) { return [pscustomobject]@{ TaskName = $def.TaskName; Mode = 'AtBoot'; Notices = $notices } }
    try { Unregister-ScheduledTask -TaskName $def.TaskLeaf -TaskPath $def.TaskPath -Confirm:$false -ErrorAction Stop } catch { }
    $notices += [pscustomobject]@{
      Class = 'note'
      Text = "The keep-alive task could not run at boot ($why), so it starts when you log on instead. The box is offline until you log on to Windows."
      Fix = ''
    }
  }
  $def = New-TtKeepAliveDefinition -Distro $Distro -UserId $UserId -NoHeadless:$NoHeadless
  Install-TtKeepAliveTask $def
  return [pscustomobject]@{ TaskName = $def.TaskName; Mode = 'AtLogOn'; Notices = $notices }
}

# True when the task started from -Definition is still running at the end of a settle window: Running at
# every check for -SettleSeconds (one check a second), registered with the definition's logon type, and
# its last result still "currently running" (0x41301) rather than an exit code. The action is a loop, so
# the task stays Running after wsl.exe exits. The loop writes that exit code to MarkerPath; a file there
# means the child already exited. A missing path or a missing file means the child is still up. Up to
# -StartSeconds are allowed for the task to start.
function Wait-TtTaskRunning {
  param([Parameter(Mandatory)]$Definition, [int]$SettleSeconds = 10, [int]$StartSeconds = 5)
  $leaf = $Definition.TaskLeaf
  $path = $Definition.TaskPath
  $want = [string]$Definition.Principal.LogonType
  $childExited = {
    $m = [string]$Definition.MarkerPath
    if (-not $m) { return $false }
    return (Test-Path -LiteralPath $m)
  }
  $state = {
    $t = Get-ScheduledTask -TaskName $leaf -TaskPath $path -ErrorAction SilentlyContinue
    if (-not $t) { return 'missing' }
    if ($want -and [string]$t.Principal.LogonType -ne $want) { return 'other-principal' }
    return [string]$t.State
  }
  # Wait for it to start.
  $polls = [math]::Max(1, 2 * $StartSeconds)
  $s = & $state
  while ($s -ne 'Running' -and $polls -gt 0) {
    if ($s -eq 'missing' -or $s -eq 'other-principal') { return $false }
    Start-Sleep -Milliseconds 500
    $polls--
    $s = & $state
  }
  if ($s -ne 'Running') { return $false }
  if (& $childExited) { return $false }
  # It must stay running for the whole window, and wsl.exe must not have exited under it.
  for ($i = 0; $i -lt [math]::Max(1, $SettleSeconds); $i++) {
    Start-Sleep -Seconds 1
    if ((& $state) -ne 'Running') { return $false }
    if (& $childExited) { return $false }
  }
  $info = Get-ScheduledTaskInfo -TaskName $leaf -TaskPath $path -ErrorAction SilentlyContinue
  if (& $childExited) { return $false }
  return [bool]($info -and [int64]$info.LastTaskResult -eq 0x41301)
}

# Remove the keep-alive task for -Distro. Returns $true when it removed one, $false when there was none.
function Unregister-TtKeepAlive {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$Distro)
  $name = Get-TtTaskName $Distro
  if ($name -eq '') { return $false }
  $leaf = $name.Substring((Get-TtTaskFolder).Length)
  $t = Get-ScheduledTask -TaskName $leaf -TaskPath (Get-TtTaskFolder) -ErrorAction SilentlyContinue
  if (-not $t) { return $false }
  try { Stop-ScheduledTask -TaskName $leaf -TaskPath (Get-TtTaskFolder) -ErrorAction SilentlyContinue } catch { }
  Unregister-ScheduledTask -TaskName $leaf -TaskPath (Get-TtTaskFolder) -Confirm:$false -ErrorAction Stop
  return $true
}
