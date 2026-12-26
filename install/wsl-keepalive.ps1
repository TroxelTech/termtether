# TermTether for Windows (WSL2): the keep-alive Scheduled Task.
#
# WSL stops its VM, and the TermTether box inside it, once no wsl.exe client is attached. This module keeps
# one attached: a Scheduled Task \TermTether\KeepAlive-<distro>-<SID> runs a hidden PowerShell loop that starts
#     <System32>\wsl.exe -d <distro> --exec /bin/sleep infinity
# and, about a minute after that wsl.exe exits, starts it again. One exception: a start-at-boot task whose first
# wsl.exe exits within 30 seconds ends, and the trigger's one-minute repetition starts the task again.
# It starts at logon (and, with -AtBoot, at startup). The task holds no secrets: no ticket, no token, no password.
#
# Task names are shared by every Windows user on the PC, and two users can both have a distro called Ubuntu. So the
# name ends with the SID of the user it runs as, and nothing here replaces or removes a task that runs as someone else.
#
# SAFETY: install.ps1's admin window runs these functions elevated. They talk only to Task Scheduler and must never
# read, write or delete a file: the user's folders can be redirected with a junction by a program that has no admin
# rights. Cleaning up files is install.ps1's job, without admin.
#
# Functions only, no side effects when loaded: install.ps1 carries a generated copy of this file
# (scripts/embed-keepalive.mjs) and the tests dot-source it.
# Works on Windows PowerShell 5.1 and PowerShell 7.
#
#   Get-TtTaskName <distro> <sid>      the task's full path; ONE rule, shared with `termtether doctor`
#   New-TtKeepAliveDefinition ...      pure: the task as plain data (action, triggers, principal, settings)
#   Register-TtKeepAlive ...           register (idempotent, replaces an existing one) and start it
#   Unregister-TtKeepAlive ...         remove it (no error when it is not there)
#   Invoke-TtBootChild ...             what install.ps1's admin window runs for the start-at-boot task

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

# The keep-alive task's full name for one user's distro: \TermTether\KeepAlive-<distro>-<SID>, or '' when nothing
# usable is left of the name or the SID is not one. It drops what Task Scheduler rejects in a task name
# (\ / : * ? " < > | and control characters), then trims. `termtether doctor` (ttWslTaskName in
# container/mobilebar/wsl-doctor.mjs) uses the same rule to find the task, and a test checks both against one
# table of names.
function Get-TtTaskName {
  [CmdletBinding()]
  param([AllowEmptyString()][AllowNull()][string]$Distro, [AllowEmptyString()][AllowNull()][string]$Sid)
  $invalid = '[\\/:*?"<>|\x00-\x1F\x7F]'
  $clean = ([regex]::Replace([string]$Distro, $invalid, '')).Trim()
  if ($clean -eq '' -or $Sid -cnotmatch '^S-1-[0-9]+(-[0-9]+)+\z') { return '' }
  return (Get-TtTaskFolder) + 'KeepAlive-' + $clean + '-' + $Sid
}

function Get-TtCurrentSid { return [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value }

# The SID of the account a Scheduled Task runs as, or '' when it cannot be read. From the task's XML: the
# UserId that Get-ScheduledTask shows can be a bare name, which a local and a domain account may share.
function Get-TtTaskSid {
  param($Task)
  try {
    $id = [string]([xml](Export-ScheduledTask -TaskName $Task.TaskName -TaskPath $Task.TaskPath -ErrorAction Stop)).Task.Principals.Principal.UserId
    if ($id -match '^S-1-[0-9-]+$') { return $id }
    if (-not $id) { return '' }
    return (New-Object System.Security.Principal.NTAccount($id)).Translate([System.Security.Principal.SecurityIdentifier]).Value
  } catch { return '' }
}

# True when a task with this user's name for -Distro exists but runs as another account, or its account cannot be
# read. Such a task is never replaced, stopped or removed.
function Test-TtForeignTask {
  param([Parameter(Mandatory)][string]$Distro, [Parameter(Mandatory)][string]$Sid)
  $leaf = (Get-TtTaskName $Distro $Sid).Substring((Get-TtTaskFolder).Length)
  $t = Get-ScheduledTask -TaskName $leaf -TaskPath (Get-TtTaskFolder) -ErrorAction SilentlyContinue
  if (-not $t) { return $false }
  return ((Get-TtTaskSid $t) -ne $Sid)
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

# ---- BEGIN install/wsl-task.ps1 (generated by scripts/embed-keepalive.mjs; edit that file, not this block) ----
# The loop the keep-alive task runs: install/wsl-task.ps1 as one line (hack audit S12).
function Get-TtKeepAliveLoop { return 'param([Parameter(Mandatory)][string]$Wsl, [Parameter(Mandatory)][string]$Distro, [int]$FirstRunSeconds = 0); $up = [System.Diagnostics.Stopwatch]::StartNew(); while ($true) { & $Wsl -d $Distro --exec /bin/sleep infinity; $code = $LASTEXITCODE; if ($up.Elapsed.TotalSeconds -lt $FirstRunSeconds) { exit $code; }; Start-Sleep -Seconds 60; }' }
# ---- END install/wsl-task.ps1 ----

# The task action. wsl.exe exits 0 (Interactive) or 1 (S4U) after `wsl --shutdown` / `wsl --terminate`.
# RestartCount does not treat exit 0 as a failure, and a trigger's repetition stays unarmed until that
# trigger itself has fired, so Start-ScheduledTask does not start the repetition. The action is therefore
# a loop: the task stays running, and wsl.exe is started again 60 seconds after it exits. The loop is
# install/wsl-task.ps1 (Get-TtKeepAliveLoop above), run as `-Command "& { <loop> } -Wsl ... -Distro ..."`;
# that file says why -Command and not -File (the execution policy a Group Policy can enforce).
# -Headless wraps it in `conhost.exe --headless` so an Interactive logon shows no window. S4U has no
# desktop and runs powershell.exe directly.
function Get-TtKeepAliveLaunch {
  param([Parameter(Mandatory)][string]$Distro, [bool]$Headless, [int]$FirstRunSeconds = 0)
  # PowerShell treats U+2018/U+2019 as quotes, and 5.1 mangles an embedded " on the way to wsl.exe.
  # Names outside this set never get embedded. \z, not $, so a trailing newline is refused too.
  # install.ps1 also checks before it calls in.
  if ($Distro -notmatch '^[A-Za-z0-9._-]+\z') { throw "keep-alive task: '$Distro' is not a usable distro name" }
  # PowerShell ends a single-quoted string at ' and also at the typographic quotes U+2018-U+201B, so a path with
  # one of those must have it doubled too, or the rest of it runs as code.
  $quote = { param($v) "'" + [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent([string]$v) + "'" }
  $wsl = Join-TtWinPath (Get-TtTaskSystemDir) 'wsl.exe'
  $ps = Join-TtWinPath (Get-TtTaskSystemDir) 'WindowsPowerShell\v1.0\powershell.exe'
  $command = '& { ' + (Get-TtKeepAliveLoop) + ' } -Wsl ' + (& $quote $wsl) + ' -Distro ' + (& $quote $Distro)
  if ($FirstRunSeconds -gt 0) { $command += ' -FirstRunSeconds ' + $FirstRunSeconds }
  $psArg = '-NoProfile -WindowStyle Hidden -Command ' + (ConvertTo-TtWinArg $command)
  if ($Headless) {
    $conhost = Join-TtWinPath (Get-TtTaskSystemDir) 'conhost.exe'
    return [pscustomobject]@{ Execute = $conhost; Argument = '--headless ' + (ConvertTo-TtWinArg $ps) + ' ' + $psArg }
  }
  return [pscustomobject]@{ Execute = $ps; Argument = $psArg }
}

# Pure: the task as plain data, so it can be checked without Windows. Register-TtKeepAlive turns it into
# ScheduledTasks objects.
#   -Distro    the distro the user chose, used verbatim in the action (never another distro)
#   -UserId    DOMAIN\user the task runs as and whose logon starts it
#   -Sid       that same user's SID, which ends the task's name
#   -AtBoot    also start at boot, "whether the user is logged on or not" (logon type S4U, no stored
#              password; registering it needs admin)
#   -NoHeadless  run wsl.exe directly instead of through `conhost.exe --headless` (a fallback in case the
#              headless console misbehaves; an Interactive task may then show a console window)
function New-TtKeepAliveDefinition {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Distro,
    [Parameter(Mandatory)][string]$UserId,
    [Parameter(Mandatory)][string]$Sid,
    [switch]$AtBoot,
    [switch]$NoHeadless
  )
  if ($Sid -cnotmatch '^S-1-[0-9]+(-[0-9]+)+\z') { throw 'keep-alive task: not a Windows account id' }
  $name = Get-TtTaskName $Distro $Sid
  if ($name -eq '') { throw "keep-alive task: '$Distro' is not a usable distro name" }
  # Secret check before the character set, so a value that is also an illegal name still reports the secret.
  Assert-TtNoSecret @($Distro, $UserId)
  if ($Distro -notmatch '^[A-Za-z0-9._-]+\z') { throw "keep-alive task: '$Distro' is not a usable distro name" }
  # S4U runs without a desktop, so no window can show; Interactive needs the headless console wrapper.
  $headless = (-not $AtBoot) -and (-not $NoHeadless)
  # At boot: a first wsl.exe that exits within 30 seconds ends the task, which is what Wait-TtTaskRunning looks for.
  $launch = Get-TtKeepAliveLaunch -Distro $Distro -Headless ([bool]$headless) -FirstRunSeconds $(if ($AtBoot) { 30 } else { 0 })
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
  Start-ScheduledTask -TaskName $Definition.TaskLeaf -TaskPath $Definition.TaskPath -ErrorAction Stop
}

# Register (or replace) and start the keep-alive task for -Distro. Returns
#   @{ TaskName; Mode = 'AtLogOn'|'AtBoot'; Notices = @( @{ Class; Text; Fix } ... ) }
# Notices use install.sh's TT_PRE_NOTICES classes (action, note, info); the caller writes them out.
# With -AtBoot (call it from an elevated process): if the S4U task cannot be registered or does not stay
# running after its first start, the task is registered logon-only instead and a notice says so.
# -StartCheckSeconds (only with -AtBoot) must be longer than the task's -FirstRunSeconds, plus PowerShell's own start:
# a task that ends after this check stays dead until the next logon or restart.
# -NoFallback: do not register the logon-only task then. Mode is 'None' and Reason says why ('Exited', 'Refused').
# install.ps1's admin window uses it, so the logon-only task is always the user's own, registered
# without admin, and a later repair or uninstall can change it without admin too.
# Errors registering the logon-only task are thrown: without it the box goes offline with the last window.
# A task with that name that runs as another account is left alone: that throws before anything is changed.
# -UserId and -Sid (one user, always both) default to the current user. From an elevated child, pass the user the
# non-elevated parent ran as: over-the-shoulder elevation runs the child as a different (admin) account.
function Register-TtKeepAlive {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Distro,
    [string]$UserId,
    [string]$Sid,
    [switch]$AtBoot,
    [switch]$NoFallback,
    [switch]$NoHeadless,
    [int]$StartCheckSeconds = 40
  )
  if (-not $UserId -and -not $Sid) { $UserId = Get-TtCurrentUserId; $Sid = Get-TtCurrentSid }
  $def = New-TtKeepAliveDefinition -Distro $Distro -UserId $UserId -Sid $Sid -AtBoot:$AtBoot -NoHeadless:$NoHeadless
  if (Test-TtForeignTask -Distro $Distro -Sid $Sid) { throw 'a task with this name belongs to another Windows account' }
  $notices = @()
  if ($AtBoot) {
    $why = $null
    $reason = ''
    try {
      Install-TtKeepAliveTask $def
      if (-not (Wait-TtTaskRunning -Definition $def -SettleSeconds $StartCheckSeconds)) { $why = 'it did not keep running after its first start'; $reason = 'Exited' }
    } catch {
      $why = 'Windows refused it (' + $_.Exception.Message + ')'
      $reason = 'Refused'
    }
    if (-not $why) { return [pscustomobject]@{ TaskName = $def.TaskName; Mode = 'AtBoot'; Notices = $notices } }
    try { Unregister-ScheduledTask -TaskName $def.TaskLeaf -TaskPath $def.TaskPath -Confirm:$false -ErrorAction Stop } catch { Write-Verbose ('no task registered yet: nothing to unregister: ' + $_) }
    if ($NoFallback) { return [pscustomobject]@{ TaskName = $def.TaskName; Mode = 'None'; Reason = $reason; Notices = $notices } }
    $notices += [pscustomobject]@{
      Class = 'note'
      Text = "The keep-alive task could not run at boot ($why), so it starts when you log on instead. The box is offline until you log on to Windows."
      Fix = ''
    }
    $def = New-TtKeepAliveDefinition -Distro $Distro -UserId $UserId -Sid $Sid -NoHeadless:$NoHeadless
  }
  Install-TtKeepAliveTask $def
  return [pscustomobject]@{ TaskName = $def.TaskName; Mode = 'AtLogOn'; Notices = $notices }
}

# True when the task started from -Definition is still running at the end of a settle window: Running at
# every check for -SettleSeconds (one check a second), registered with the definition's logon type, and
# its last result still "currently running" (0x41301) rather than an exit code. A boot task ends when its first
# wsl.exe exits early (-FirstRunSeconds in install/wsl-task.ps1), so it is then no longer Running. Up to
# -StartSeconds are allowed for the task to start.
function Wait-TtTaskRunning {
  param([Parameter(Mandatory)]$Definition, [int]$SettleSeconds = 10, [int]$StartSeconds = 5)
  $leaf = $Definition.TaskLeaf
  $path = $Definition.TaskPath
  $want = [string]$Definition.Principal.LogonType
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
  # It must stay running for the whole window.
  for ($i = 0; $i -lt [math]::Max(1, $SettleSeconds); $i++) {
    Start-Sleep -Seconds 1
    if ((& $state) -ne 'Running') { return $false }
  }
  $info = Get-ScheduledTaskInfo -TaskName $leaf -TaskPath $path -ErrorAction SilentlyContinue
  return [bool]($info -and [int64]$info.LastTaskResult -eq 0x41301)
}

# Remove the keep-alive task of the user with -Sid for -Distro. Returns $true when it removed one, $false when there
# was none. Throws, with nothing changed, when the task runs as another account.
function Unregister-TtKeepAlive {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$Distro, [Parameter(Mandatory)][string]$Sid)
  $name = Get-TtTaskName $Distro $Sid
  if ($name -eq '') { return $false }
  $leaf = $name.Substring((Get-TtTaskFolder).Length)
  $t = Get-ScheduledTask -TaskName $leaf -TaskPath (Get-TtTaskFolder) -ErrorAction SilentlyContinue
  if (-not $t) { return $false }
  if (Test-TtForeignTask -Distro $Distro -Sid $Sid) { throw 'it belongs to another Windows account' }
  try { Stop-ScheduledTask -TaskName $leaf -TaskPath (Get-TtTaskFolder) -ErrorAction SilentlyContinue } catch { Write-Verbose ('no task to stop: ' + $_) }
  Unregister-ScheduledTask -TaskName $leaf -TaskPath (Get-TtTaskFolder) -Confirm:$false -ErrorAction Stop
  return $true
}

# The account name for a SID ('DOMAIN\user'). Throws when Windows cannot resolve it.
function Get-TtUserIdFromSid {
  param([Parameter(Mandatory)][string]$Sid)
  return (New-Object System.Security.Principal.SecurityIdentifier $Sid).Translate([System.Security.Principal.NTAccount]).Value
}

# Runs in install.ps1's admin window, and only there: registers (or removes) the start-at-boot task of the user
# with -Sid, who is not always the account that answered the admin prompt. Returns that window's exit code:
#   0   done
#   11  not registered: the task did not keep running after its first start
#   12  not registered: Windows refused it
#   13  the task could not be removed, so it is still there
#   14  the user could not be looked up; nothing was changed
#   15  a task with this name runs as another account, or its account cannot be read; nothing was changed
# After 11 and 12 no task with this name is left, so the caller can register the logon-only one.
# The values are checked here again: Task Scheduler's cmdlets take wildcards in a name.
function Invoke-TtBootChild {
  [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'tells the person at the admin window what it waits for; the output is the exit code')]
  param(
    [Parameter(Mandatory)][ValidateSet('Register', 'Remove')][string]$Action,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\z')][string]$Distro,
    [Parameter(Mandatory)][ValidatePattern('^S-1-[0-9]+(-[0-9]+)+\z')][string]$Sid
  )
  if (Test-TtForeignTask -Distro $Distro -Sid $Sid) { return 15 }
  if ($Action -eq 'Register') {
    try { $user = Get-TtUserIdFromSid -Sid $Sid } catch { return 14 }
    [Console]::WriteLine('TermTether is checking that your box keeps running. This takes up to a minute, then this window closes by itself.')
    $r = Register-TtKeepAlive -Distro $Distro -UserId $user -Sid $Sid -AtBoot -NoFallback
    if ($r.Mode -eq 'AtBoot') { return 0 }
  }
  try { [void](Unregister-TtKeepAlive -Distro $Distro -Sid $Sid) } catch { return 13 }
  if ($Action -eq 'Remove') { return 0 }
  if ($r.Reason -eq 'Exited') { return 11 }
  return 12
}
