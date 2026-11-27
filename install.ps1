# TermTether installer for Windows (WSL 2). Prepares Windows, then runs the normal Linux installer inside
# a WSL 2 distro. Paste the line from your dashboard into a normal (not admin) PowerShell window:
#
#   $env:TT_ENROLL='tte_...'; irm https://termtether.io/install.ps1 | iex
#
# With options:
#
#   & ([scriptblock]::Create((irm https://termtether.io/install.ps1))) -Repair
#
# Options: -Distro <name> (use that existing WSL 2 distro, no menu), -Fresh (install a fresh Ubuntu
# 24.04, no menu), -Mirrored / -NoMirrored (answer the networking question in advance), -Repair,
# -Uninstall [-RevertSystemd]. A switch never answers a consent question for you.
#
# What it does, in order, and nothing before you say yes to the summary screen:
#   1. Checks Windows (10 22H2 or 11, x64, virtualization on). Changes nothing.
#   2. Lets you pick an existing WSL 2 distro or a fresh Ubuntu 24.04. WSL 1 distros are listed as not
#      usable and are never converted.
#   3. Shows one summary of every change and asks once.
#   4. Turns on the two Windows features WSL needs, in ONE separate admin window (UAC prompt). That
#      window never sees your setup ticket. If Windows needs a restart, the ticket is kept encrypted for
#      your Windows account only (DPAPI) in %LOCALAPPDATA%\TermTether, and when you log in again a
#      PowerShell window shows the one line to paste to continue. Nothing is downloaded or run by itself.
#   5. Turns on systemd in the distro (/etc/wsl.conf), with your consent for an existing distro.
#   6. Runs the Linux one-line installer inside the distro, as the distro's own (non-root) user. The
#      ticket goes to it through WSLENV (an environment variable), never on a command line. Ticket
#      redemption, downloads and signature checks all happen in that installer.
#
# This script downloads no code of its own. It never changes the PowerShell execution policy, never
# converts a WSL 1 distro, and never writes the ticket to the registry, a scheduled task or its log.

param(
    [string]$Distro = '',
    [switch]$Fresh,
    [switch]$Repair,
    [switch]$Uninstall,
    [switch]$RevertSystemd,
    [switch]$Mirrored,
    [switch]$NoMirrored,
    [switch]$Resume
)

# ---- constants ------------------------------------------------------------------------------------------
$TtDefaultBase = 'termtether.io'
$TtFreshDistro = 'Ubuntu-24.04'
$TtFreshAltName = 'Ubuntu-24.04-TermTether'
$TtMinBuildWin10 = 19045
$TtMinBuildWin11 = 22000
$TtMinBuildMirrored = 22621
$TtWsl1UpgradeUrl = 'https://learn.microsoft.com/en-us/windows/wsl/install#upgrade-version-from-wsl-1-to-wsl-2'
$TtMarker = '# set by TermTether'
# Written into a distro this setup created, holding a random id that state.json also records. Only a
# distro carrying that id is ever adopted after a restart or offered for deletion.
$TtCreatedMarkerPath = '/etc/termtether-created'
$TtRunOnceName = 'TermTetherInstall'
$TtRunOnceKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
$TtResumeMaxAgeMinutes = 55
# A resume older than this is dropped. The 55-minute value only warns that the ticket may have expired.
$TtResumeStaleMinutes = 1440
$TtTicketPattern = '^tte_[A-Za-z0-9_-]{22,86}$'
$TtOwnerHintPattern = '^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
$TtHandlePattern = '^[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])?$'
$TtBasePattern = '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
$TtDistroNamePattern = '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
$TtLinuxUserPattern = '^[a-z_][a-z0-9_-]{0,31}$'
# Not user distros: their own tools manage them.
$TtHiddenDistroPatterns = @('^docker-desktop$', '^docker-desktop-data$', '^rancher-desktop')
# The package managers the Linux installer can drive (install.sh / container/setup.sh), in its order.
$TtPackageManagers = @('apt-get', 'dnf', 'pacman', 'apk', 'zypper')

# The fixed commands the admin window runs. No variable is ever spliced in, so nothing from this session
# (the ticket included) can reach the elevated process through its arguments; its environment never holds
# the ticket either, because TT_ENROLL is removed from this process before anything starts.
$TtElevatedFeatures = '$r = 0; $dism = Join-Path ([Environment]::SystemDirectory) ''dism.exe''; foreach ($f in @(''Microsoft-Windows-Subsystem-Linux'', ''VirtualMachinePlatform'')) { & $dism /online /enable-feature /featurename:$f /all /norestart; if ($LASTEXITCODE -eq 3010) { $r = 3010 } elseif ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }'
$TtElevatedUpdate = '& (Join-Path ([Environment]::SystemDirectory) ''wsl.exe'') --update'
$TtElevatedEnd = 'exit $r'

# ---- small helpers --------------------------------------------------------------------------------------
# System programs are always started by full path: a bare name would be looked up in the current
# directory first, where a planted wsl.exe would run as the user and receive the ticket at hand-off.
# A 32-bit PowerShell on 64-bit Windows sees SysWOW64 as System32 (no wsl.exe there): Sysnative is the
# real one.
function Get-TtSystemDir {
    if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
        return (Join-Path ([Environment]::GetFolderPath('Windows')) 'Sysnative')
    }
    return [Environment]::SystemDirectory
}
function Get-TtWslExe { Join-Path (Get-TtSystemDir) 'wsl.exe' }
function Get-TtPowerShellExe { Join-Path (Get-TtSystemDir) 'WindowsPowerShell\v1.0\powershell.exe' }

# RunOnce is started by 64-bit Windows, which has no Sysnative alias. This is %SystemRoot%\System32,
# not the directory a 32-bit installer uses when it starts a program itself.
function Get-TtRealSystemDir {
    $win = [Environment]::GetFolderPath('Windows')
    if (-not $win) { $win = 'C:\Windows' }
    return ($win.TrimEnd('\', '/') + '\System32')
}
function Get-TtRunOncePowerShell { (Get-TtRealSystemDir) + '\WindowsPowerShell\v1.0\powershell.exe' }

function Get-TtStateDir { Join-Path $env:LOCALAPPDATA 'TermTether' }
function Get-TtResumePath { Join-Path (Get-TtStateDir) 'install-resume.json' }
function Get-TtStatePath { Join-Path (Get-TtStateDir) 'state.json' }
function Get-TtLogPath { Join-Path (Get-TtStateDir) 'install-ps1.log' }

# Any setup ticket in a string becomes tte_[redacted]. Used on every line the log gets.
function Protect-TtText([string]$Text) {
    if ($null -eq $Text) { return '' }
    return ($Text -replace 'tte_[A-Za-z0-9_-]+', 'tte_[redacted]')
}

function Write-TtLog([string]$Text) {
    try {
        $dir = Get-TtStateDir
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        $line = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ssK') + ' ' + (Protect-TtText $Text)
        Add-Content -LiteralPath (Get-TtLogPath) -Value $line -Encoding UTF8
    } catch { }
}

function Write-TtSay([string]$Text, [string]$Color = '') {
    Write-TtLog $Text
    if ($Color) { Write-Host (Protect-TtText $Text) -ForegroundColor $Color } else { Write-Host (Protect-TtText $Text) }
}

function Test-TtInteractive {
    try { return ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected) } catch { return $false }
}

# [Y/n] or [y/N]. Without a console there is nobody to say yes, so the answer is the refusal.
function Read-TtYesNo([string]$Prompt, [bool]$Default) {
    if (-not (Test-TtInteractive)) { throw 'TermTether setup needs an interactive PowerShell window to ask for your consent.' }
    $hint = if ($Default) { '[Y/n]' } else { '[y/N]' }
    while ($true) {
        $a = Read-Host "$Prompt $hint"
        Write-TtLog "ask: $Prompt -> '$a'"
        if ($null -eq $a) { return $Default }
        $a = $a.Trim().ToLowerInvariant()
        if ($a -eq '') { return $Default }
        if ($a -eq 'y' -or $a -eq 'yes') { return $true }
        if ($a -eq 'n' -or $a -eq 'no') { return $false }
    }
}

# Windows command-line quoting (the rules CommandLineToArgvW and wsl.exe use) for ProcessStartInfo.
function ConvertTo-TtArgumentString([string[]]$ArgumentList) {
    $out = foreach ($a in $ArgumentList) {
        if ($a -ne '' -and $a -notmatch '[\s"]') { $a }
        else { '"' + (($a -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"' }
    }
    return ($out -join ' ')
}

# Runs a program with its output captured as raw bytes (wsl.exe's own messages are UTF-16LE, Linux
# programs print UTF-8; the caller decodes). Never used for anything that needs the console.
# Stdin is always redirected and then closed. The inbox wsl.exe stub on a PC without WSL waits for
# a key when stdin is the console, which left this window blank for about two minutes. -TimeoutSec
# (0 = wait) is the backstop for the probes; a real wsl --list returns well inside it.
function Invoke-TtProcess([string]$FilePath, [string[]]$ArgumentList, $InputBytes = $null, [int]$TimeoutSec = 0) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = ConvertTo-TtArgumentString $ArgumentList
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardInput = $true
    try { $p = [System.Diagnostics.Process]::Start($psi) } catch { return [pscustomobject]@{ ExitCode = -1; Bytes = [byte[]]@(); StdErr = $_.Exception.Message } }
    $err = $p.StandardError.ReadToEndAsync()
    $ms = New-Object System.IO.MemoryStream
    $outCopy = $p.StandardOutput.BaseStream.CopyToAsync($ms)
    try {
        if ($null -ne $InputBytes -and $InputBytes.Length -gt 0) {
            $p.StandardInput.BaseStream.Write($InputBytes, 0, $InputBytes.Length)
        }
        $p.StandardInput.Close()
    } catch { }
    $timedOut = $false
    if ($TimeoutSec -gt 0) {
        if (-not $p.WaitForExit($TimeoutSec * 1000)) {
            $timedOut = $true
            try { $p.Kill() } catch { }
        }
    } else {
        $p.WaitForExit()
    }
    try { $p.WaitForExit() } catch { }
    $outWait = $false
    $errWait = $false
    try { $outWait = $outCopy.Wait(5000) } catch { }
    try { $errWait = $err.Wait(5000) } catch { }
    # .Result waits until the read finishes. A grandchild that inherited the pipe keeps it open, so
    # reading it after the timeout would hang past the backstop. Read a task only once it has finished.
    $errText = ''
    if ($errWait -and $err.IsCompleted) {
        try { $errText = [string]$err.Result } catch { $errText = '' }
    }
    if ($outWait -and $outCopy.IsCompleted) {
        try { [void]$outCopy.Result } catch { }
    }
    $bytes = [byte[]]@()
    try { $bytes = $ms.ToArray() } catch { }
    if ($timedOut) { return [pscustomobject]@{ ExitCode = -1; Bytes = $bytes; StdErr = 'timed out' } }
    return [pscustomobject]@{ ExitCode = $p.ExitCode; Bytes = $bytes; StdErr = $errText }
}

# A command inside a distro, output captured as UTF-8 text. Linux side only, no console.
function Invoke-TtWslCapture([string]$Name, [string]$User, [string[]]$Command, $InputText = $null) {
    $a = @('-d', $Name)
    if ($User) { $a += @('-u', $User) }
    $a += '--exec'
    $a += $Command
    $in = $null
    if ($null -ne $InputText) { $in = (New-Object System.Text.UTF8Encoding $false).GetBytes([string]$InputText) }
    $r = Invoke-TtProcess (Get-TtWslExe) $a $in
    Write-TtLog ("wsl -d $Name -u ${User}: exit " + $r.ExitCode)
    return [pscustomobject]@{ ExitCode = $r.ExitCode; Text = [System.Text.Encoding]::UTF8.GetString($r.Bytes) }
}

# wsl.exe attached to this console (prompts, passwd, the Linux installer): no redirection, so it gets
# the real terminal and its output never lands in this function's return value. It inherits this
# process's environment, which is how WSLENV reaches it. Returns its exit code.
function Invoke-TtWslInteractive([string[]]$ArgumentList) {
    Write-TtLog ('wsl ' + ($ArgumentList -join ' '))
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = Get-TtWslExe
    $psi.Arguments = ConvertTo-TtArgumentString $ArgumentList
    $psi.UseShellExecute = $false
    $p = [System.Diagnostics.Process]::Start($psi)
    $p.WaitForExit()
    return $p.ExitCode
}

# ---- preflight (pure parts) -----------------------------------------------------------------------------
# Problems that stop the install, as text. Empty = fine.
# Arch is Win32_Processor.Architecture: 9 = x64, 12 = ARM64, 0 = x86, 5 = ARM.
function Get-TtPreflightProblems([int]$Build, [int]$Arch, [bool]$HypervisorPresent, [bool]$VirtualizationFirmwareEnabled) {
    $p = @()
    if ($Build -lt $TtMinBuildWin10 -or ($Build -gt $TtMinBuildWin10 -and $Build -lt $TtMinBuildWin11)) {
        $p += "Windows build $Build is too old. TermTether needs Windows 10 22H2 (build $TtMinBuildWin10) or Windows 11. Update Windows, then run this again."
    }
    if ($Arch -eq 12) { $p += 'Windows on ARM64 is not supported yet. TermTether needs an x64 PC.' }
    elseif ($Arch -ne 9) { $p += 'TermTether needs 64-bit (x64) Windows.' }
    if (-not ($HypervisorPresent -or $VirtualizationFirmwareEnabled)) {
        $p += 'Virtualization is off. Turn on virtualization (Intel VT-x or AMD-V/SVM) in your PC''s BIOS/UEFI settings, then run this again.'
    }
    return , $p
}

# Store WSL (wsl --version answers) needs only Virtual Machine Platform; the inbox WSL needs both
# features. Store WSL may leave the Microsoft-Windows-Subsystem-Linux feature off, which is fine.
function Test-TtNeedFeatures($Features, $WslVersion) {
    if (-not $Features['VirtualMachinePlatform']) { return $true }
    return (-not $Features['Microsoft-Windows-Subsystem-Linux'] -and $null -eq $WslVersion)
}

function Test-TtMirroredSupported([int]$Build, [version]$WslVersion) {
    return ($Build -ge $TtMinBuildMirrored -and $null -ne $WslVersion -and $WslVersion.Major -ge 2)
}

# The first a.b.c[.d] on wsl --version's first line (the label is localized; the number is not).
function ConvertFrom-TtWslVersion([string]$Text) {
    if (-not $Text) { return $null }
    $clean = $Text.Replace([string][char]0xFEFF, '').Replace([string][char]0, '')
    $first = ($clean -split "`r?`n" | Where-Object { $_.Trim() -ne '' } | Select-Object -First 1)
    if ($first -match '(\d+\.\d+\.\d+(\.\d+)?)') { return [version]$Matches[1] }
    return $null
}

# Reads the setup values from this process's environment and removes the ticket from it at once, so no
# child process (the admin window included) inherits it. Invalid values are dropped, not quoted.
function Read-TtSetupEnv {
    $ticket = $env:TT_ENROLL
    Remove-Item Env:TT_ENROLL -ErrorAction SilentlyContinue
    $r = [ordered]@{ Ticket = $null; OwnerHint = $null; Handle = $null; Base = $TtDefaultBase; Problems = @() }
    if ($ticket) {
        $ticket = $ticket.Trim()
        if ($ticket -cmatch $TtTicketPattern) { $r.Ticket = $ticket }
        else { $r.Problems += 'TT_ENROLL does not look like a setup ticket (tte_...). Copy the whole command from your dashboard again.' }
    }
    if ($env:TT_OWNER_HINT -and $env:TT_OWNER_HINT.Length -le 254 -and $env:TT_OWNER_HINT -cmatch $TtOwnerHintPattern) { $r.OwnerHint = $env:TT_OWNER_HINT }
    if ($env:TT_HANDLE -and $env:TT_HANDLE -cmatch $TtHandlePattern) { $r.Handle = $env:TT_HANDLE }
    if ($env:RELAY_BASE_DOMAIN) {
        $b = $env:RELAY_BASE_DOMAIN.Trim().ToLowerInvariant().TrimEnd('.')
        if ($b.Length -le 253 -and $b -cmatch $TtBasePattern) { $r.Base = $b }
        else { $r.Problems += 'RELAY_BASE_DOMAIN is not a valid domain name.' }
    }
    $ticket = $null
    return $r
}

# The product (CLI name, install root) the Linux installer derives from the base. Mirrors install.sh.
function Get-TtProduct([string]$Base) {
    $b = ([string]$Base).ToLowerInvariant().TrimEnd('.')
    if ($b -ne '' -and $b -notmatch $TtBasePattern) { throw "Not a valid relay domain: $b" }
    if ($b -eq '' -or $b -eq 'termtether.io') { return 'termtether' }
    if ($b -eq 'termtether.dev') { return 'termtether-dev' }
    if ($b.EndsWith('.termtether.io')) { return 'termtether-' + $b.Substring(0, $b.Length - '.termtether.io'.Length) }
    return 'termtether-' + (($b -replace '[^a-z0-9]', '-') -replace '-+', '-').Trim('-')
}

# ---- distro list ---------------------------------------------------------------------------------------
# wsl.exe --list --verbose prints UTF-16LE (sometimes with a BOM). Read as bytes, decoded here so the
# tests feed the same path raw bytes. Bytes with no BOM and mostly-NUL odd positions are UTF-16LE too.
function ConvertFrom-TtWslBytes([byte[]]$Bytes) {
    if ($null -eq $Bytes -or $Bytes.Length -eq 0) { return '' }
    if ($Bytes.Length -ge 2 -and $Bytes[0] -eq 0xFF -and $Bytes[1] -eq 0xFE) { return [System.Text.Encoding]::Unicode.GetString($Bytes, 2, $Bytes.Length - 2) }
    $odd = 0; $n = 0
    for ($i = 1; $i -lt $Bytes.Length; $i += 2) { $n++; if ($Bytes[$i] -eq 0) { $odd++ } }
    if ($n -gt 0 -and $odd * 2 -ge $n) { return [System.Text.Encoding]::Unicode.GetString($Bytes) }
    return [System.Text.Encoding]::UTF8.GetString($Bytes)
}

# Pure parser. Rows are matched from the right (`[*] name state version`), because the header and the
# state words are localized: never match on English words. Help text or a "no distributions" message has
# no row of that shape, so it yields an empty list.
function ConvertFrom-TtWslList([string]$Text) {
    $rows = @()
    if (-not $Text) { return , $rows }
    $clean = $Text.Replace([string][char]0xFEFF, '').Replace([string][char]0, '')
    $lines = @($clean -split "`r?`n|`r" | Where-Object { $_.Trim() -ne '' })
    if ($lines.Count -lt 2) { return , $rows }
    foreach ($line in $lines[1..($lines.Count - 1)]) {
        if ($line -match '^\s*(\*)?\s*(\S+)\s+(.+?)\s+([12])\s*$') {
            $rows += [pscustomobject]@{ Name = $Matches[2]; State = $Matches[3]; Version = [int]$Matches[4]; Default = ($Matches[1] -eq '*') }
        }
    }
    return , $rows
}

function Test-TtHiddenDistro([string]$Name) {
    foreach ($p in $TtHiddenDistroPatterns) { if ($Name -imatch $p) { return $true } }
    return $false
}

# Menu entries for every user distro: Eligible, or not with the reason. WSL 1 is never converted here:
# the entry points at Microsoft's own upgrade instructions instead.
function Get-TtDistroChoices($Rows) {
    $out = @()
    foreach ($r in @($Rows)) {
        if (Test-TtHiddenDistro $r.Name) { continue }
        $reason = ''
        if ($r.Version -ne 2) { $reason = "WSL 1 cannot run TermTether. To use this distro, upgrade it to WSL 2 yourself: $TtWsl1UpgradeUrl" }
        elseif ($r.Name -notmatch $TtDistroNamePattern) { $reason = 'TermTether does not support this distro name.' }
        $out += [pscustomobject]@{ Name = $r.Name; Version = $r.Version; Default = $r.Default; Eligible = ($reason -eq ''); Reason = $reason }
    }
    return , $out
}

function Read-TtWslList {
    try {
        $r = Invoke-TtProcess (Get-TtWslExe) @('--list', '--verbose') -TimeoutSec 45
        if ($r.ExitCode -ne 0) { return , @() }
        return (ConvertFrom-TtWslList (ConvertFrom-TtWslBytes $r.Bytes))
    } catch { return , @() }
}

function Get-TtWslVersion {
    try {
        $r = Invoke-TtProcess (Get-TtWslExe) @('--version') -TimeoutSec 45
        if ($r.ExitCode -ne 0) { return $null }
        return (ConvertFrom-TtWslVersion (ConvertFrom-TtWslBytes $r.Bytes))
    } catch { return $null }
}

# The name a fresh distro gets: Ubuntu-24.04 when nobody has it, else the first free
# Ubuntu-24.04-TermTether[-N] (needs `wsl --install --name`). $null when no name can be had.
function Get-TtFreshName($Rows, [bool]$NameSupported) {
    $taken = @{}
    foreach ($r in @($Rows)) { $taken[([string]$r.Name).ToLowerInvariant()] = $true }
    if (-not $taken.ContainsKey($TtFreshDistro.ToLowerInvariant())) { return $TtFreshDistro }
    if (-not $NameSupported) { return $null }
    foreach ($n in @($TtFreshAltName) + @(2..9 | ForEach-Object { "$TtFreshAltName-$_" })) {
        if (-not $taken.ContainsKey($n.ToLowerInvariant())) { return $n }
    }
    return $null
}

# Windows user name -> a Linux user name the fresh distro accepts.
function ConvertTo-TtLinuxUser([string]$WindowsUser) {
    $n = ([string]$WindowsUser).ToLowerInvariant() -replace '[^a-z0-9_-]', ''
    if ($n -eq '') { return 'termtether' }
    if ($n -notmatch '^[a-z_]') { $n = 'u' + $n }
    if ($n.Length -gt 32) { $n = $n.Substring(0, 32) }
    $n = $n.TrimEnd('-')
    if ($n -in @('root', 'daemon', 'bin', 'sys', 'sync', 'games', 'man', 'lp', 'mail', 'news', 'uucp', 'proxy', 'www-data', 'backup', 'list', 'irc', 'nobody', 'systemd-network', 'messagebus', 'syslog', 'ubuntu', 'admin', 'sudo')) {
        $n = 'tt-' + $n
    }
    if ($n -notmatch $TtLinuxUserPattern) { $n = 'termtether' }
    return $n
}

# ---- ini merge (/etc/wsl.conf and %UserProfile%\.wslconfig) ---------------------------------------------
# Sets [Section] Key=Value, keeping every other line. A changed or added key gets the marker line right
# above it ("# set by TermTether", plus "(was: <old>)" when it replaced a value) so a revert can find it.
function Set-TtIniKey([string]$Text, [string]$Section, [string]$Key, [string]$Value) {
    $nl = if ($Text -match "`r`n") { "`r`n" } else { "`n" }
    $lines = New-Object System.Collections.Generic.List[string]
    if ($Text) { foreach ($l in ($Text -split "`r?`n")) { $lines.Add($l) } }
    if ($lines.Count -gt 0 -and $lines[$lines.Count - 1] -eq '') { $lines.RemoveAt($lines.Count - 1) }
    $secRe = '^\s*\[\s*' + [regex]::Escape($Section) + '\s*\]\s*$'
    $keyRe = '^\s*' + [regex]::Escape($Key) + '\s*=\s*(.*?)\s*$'
    $start = -1
    for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -imatch $secRe) { $start = $i; break } }
    if ($start -lt 0) {
        if ($lines.Count -gt 0 -and $lines[$lines.Count - 1].Trim() -ne '') { $lines.Add('') }
        $lines.Add("[$Section]"); $lines.Add($TtMarker); $lines.Add("$Key=$Value")
        return (($lines -join $nl) + $nl)
    }
    $end = $lines.Count
    for ($i = $start + 1; $i -lt $lines.Count; $i++) { if ($lines[$i] -match '^\s*\[') { $end = $i; break } }
    for ($i = $start + 1; $i -lt $end; $i++) {
        if ($lines[$i] -imatch $keyRe) {
            $old = $Matches[1]
            if ($old -eq $Value) { return $Text }
            $lines[$i] = "$Key=$Value"
            if ($i -gt 0 -and $lines[$i - 1].StartsWith($TtMarker)) { return (($lines -join $nl) + $nl) }
            $lines.Insert($i, "$TtMarker (was: $old)")
            return (($lines -join $nl) + $nl)
        }
    }
    $lines.Insert($start + 1, "$Key=$Value")
    $lines.Insert($start + 1, $TtMarker)
    return (($lines -join $nl) + $nl)
}

# Undoes Set-TtIniKey for one key: only a key with our marker right above it is touched. "(was: x)"
# restores x; a key we added is removed. Everything else stays byte for byte.
function Remove-TtIniKey([string]$Text, [string]$Section, [string]$Key) {
    if (-not $Text) { return $Text }
    $nl = if ($Text -match "`r`n") { "`r`n" } else { "`n" }
    $trail = $Text.EndsWith("`n")
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($l in ($Text -split "`r?`n")) { $lines.Add($l) }
    if ($trail) { $lines.RemoveAt($lines.Count - 1) }
    $secRe = '^\s*\[\s*' + [regex]::Escape($Section) + '\s*\]\s*$'
    $keyRe = '^\s*' + [regex]::Escape($Key) + '\s*='
    $in = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^\s*\[') { $in = ($lines[$i] -imatch $secRe); continue }
        if (-not $in -or $i -eq 0 -or $lines[$i] -inotmatch $keyRe) { continue }
        $m = $lines[$i - 1]
        if (-not $m.StartsWith($TtMarker)) { continue }
        if ($m -match '\(was: (.*)\)\s*$') { $lines[$i] = "$Key=" + $Matches[1] } else { $lines.RemoveAt($i) }
        $lines.RemoveAt($i - 1)
        $out = $lines -join $nl
        if ($trail) { $out += $nl }
        return $out
    }
    return $Text
}

function Test-TtIniMarked([string]$Text, [string]$Section, [string]$Key) {
    return ((Remove-TtIniKey $Text $Section $Key) -ne $Text)
}

# ---- resume file and state ------------------------------------------------------------------------------
# A file only the current Windows user can open: inheritance off, one rule (the user, full control).
function Set-TtUserOnlyAcl([string]$Path) {
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = New-Object System.Security.AccessControl.FileSecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow')))
    Set-Acl -LiteralPath $Path -AclObject $acl
}

# Creates the file empty, locks it to the user, THEN writes, so the content never sits under a wider ACL.
function Write-TtPrivateFile([string]$Path, [string]$Text) {
    $dir = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Force }
    [System.IO.File]::WriteAllText($Path, '')
    Set-TtUserOnlyAcl $Path
    [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false))
}

# DPAPI, CurrentUser scope: only this Windows user on this PC can decrypt it. The ProtectedData API is
# called directly, so the ticket is never a cmdlet parameter (module logging would record one).
function Initialize-TtDpapi {
    try { Add-Type -AssemblyName System.Security -ErrorAction Stop } catch { }
}

function Protect-TtTicket([string]$Ticket) {
    Initialize-TtDpapi
    $plain = [System.Text.Encoding]::UTF8.GetBytes($Ticket)
    try {
        $enc = [System.Security.Cryptography.ProtectedData]::Protect($plain, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
        return [Convert]::ToBase64String($enc)
    } finally { [Array]::Clear($plain, 0, $plain.Length) }
}

function Unprotect-TtTicket([string]$Blob) {
    Initialize-TtDpapi
    $plain = [System.Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($Blob), $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    try { return [System.Text.Encoding]::UTF8.GetString($plain) }
    finally { [Array]::Clear($plain, 0, $plain.Length) }
}

function Save-TtResume($Plan, [string]$Ticket) {
    $o = [ordered]@{
        v = 1; base = $Plan.Base; distro = $Plan.Distro; user = $Plan.User; fresh = [bool]$Plan.Fresh
        mirrored = [bool]$Plan.Mirrored; enable_systemd = [bool]$Plan.EnableSystemd; create_id = $Plan.CreateId
        owner_hint = $Plan.OwnerHint; handle = $Plan.Handle
        ticket_dpapi = $(if ($Ticket) { Protect-TtTicket $Ticket } else { $null })
        created_at = (Get-Date).ToUniversalTime().ToString('o')
    }
    Write-TtPrivateFile (Get-TtResumePath) ($o | ConvertTo-Json -Compress)
}

# Deletes the resume file. Called only after the step that uses the ticket succeeds, or after
# Read-TtResume has already said the ticket is lost.
function Remove-TtResume {
    # No state directory (LOCALAPPDATA unset) means there is no file to remove.
    try { $p = Get-TtResumePath } catch { return }
    if ($p) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }
}

# Reads the resume file and leaves it on disk. A failed wsl --install must not throw the ticket
# away. Remove-TtResume runs once the hand-off succeeds.
function Read-TtResume {
    $p = Get-TtResumePath
    if (-not (Test-Path -LiteralPath $p)) { return $null }
    try { $o = Get-Content -LiteralPath $p -Raw | ConvertFrom-Json } catch { $o = $null }
    if ($null -eq $o -or $o.v -ne 1) {
        Write-TtSay 'The saved setup file could not be read, so that setup ticket is lost. Get a new setup command from your dashboard.' 'Red'
        Remove-TtResume
        return $null
    }
    $ticket = $null
    $ticketLost = $false
    if ($o.ticket_dpapi) { try { $ticket = Unprotect-TtTicket $o.ticket_dpapi } catch { $ticketLost = $true } }
    if ($ticketLost) {
        Write-TtSay 'The saved setup ticket could not be decrypted for this Windows account, so it is lost. Get a new setup command from your dashboard.' 'Red'
        Remove-TtResume
        return $null
    }
    $age = 0
    $dated = $false
    try {
        $c = $o.created_at
        if ($c) {
            if ($c -isnot [datetime]) { $c = [datetime]::Parse([string]$c, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::RoundtripKind) }
            $age = ((Get-Date).ToUniversalTime() - $c.ToUniversalTime()).TotalMinutes
            $dated = $true
        }
    } catch { $dated = $false }
    # A later run with no new ticket used to skip the distro and consent questions. Drop a resume that
    # is older than a day, has no usable date, or has no ticket, and ask again.
    if (-not $dated -or $age -gt $TtResumeStaleMinutes) {
        Write-TtSay 'The saved setup is more than a day old, so it was set aside. Setup will ask again.'
        Remove-TtResume
        return $null
    }
    if (-not $ticket) {
        Write-TtSay 'The saved setup has no ticket, so it was set aside. Setup will ask again.'
        Remove-TtResume
        return $null
    }
    return [pscustomobject]@{
        Base = $o.base; Distro = $o.distro; User = $o.user; Fresh = [bool]$o.fresh; Mirrored = [bool]$o.mirrored
        EnableSystemd = [bool]$o.enable_systemd; CreateId = [string]$o.create_id
        OwnerHint = $o.owner_hint; Handle = $o.handle; Ticket = $ticket; AgeMinutes = $age
    }
}

function Get-TtRunOnceScriptPath { Join-Path (Get-TtStateDir) 'install-runonce.ps1' }

# The logon reminder. RunOnce's value is limited to 260 characters, so this text is a file in the
# user-only state folder, not the registry value. It holds no ticket, and it downloads and runs nothing:
# an unattended `irm | iex` at logon would run whatever the site served then, unverified.
# It only shows the line to paste. Pasted with no TT_ENROLL, this script resumes from the saved setup, so
# the person who started setup is the one who decides to run the served script again.
function Get-TtRunOnceScript([string]$Base) {
    if ($Base -notmatch $TtBasePattern) { throw 'Not a valid relay domain.' }
    $q = "'"
    $line = 'irm https://' + $Base + '/install.ps1 | iex'
    return 'Write-Host ' + $q + 'TermTether setup is waiting to finish after the restart. Your saved setup is still on this PC.' + $q + '; Write-Host ' + $q + 'To continue, paste this line into this window and press Enter:' + $q + '; Write-Host ' + $q + '  ' + $line + $q
}

# Run and RunOnce registry values are command lines of at most 260 characters. The value starts
# powershell with -Command and runs the reminder file's text (iex of ReadAllText). That is a command,
# not a script-file load, so an AllSigned or Restricted policy does not block it. Bypass covers that
# one process only; it does not override a MachinePolicy or UserPolicy. A double quote in either path
# would break the command line. An apostrophe, or U+2018 through U+201B, in the script path is doubled
# inside the single-quoted ReadAllText argument. The length check runs on that escaped command.
function Get-TtRunOnceCommand([string]$Base, [string]$PowerShellExe = '', [string]$ScriptPath = '') {
    if (-not $PowerShellExe) { $PowerShellExe = Get-TtRunOncePowerShell }
    if (-not $ScriptPath) { $ScriptPath = Get-TtRunOnceScriptPath }
    if ($Base -notmatch $TtBasePattern) { throw 'Not a valid relay domain.' }
    if ($PowerShellExe.Contains('"') -or $ScriptPath.Contains('"')) {
        throw 'The RunOnce path cannot contain a quote.'
    }
    # PowerShell treats ' and U+2018-U+201B as single quotes. Doubling one keeps it inside the literal.
    $safe = $ScriptPath -replace "['\u2018-\u201B]", '$0$0'
    $c = '"' + $PowerShellExe + '" -NoExit -NoProfile -ExecutionPolicy Bypass -Command "iex ([IO.File]::ReadAllText(''' + $safe + '''))"'
    if ($c.Length -gt 260) { throw 'The RunOnce command is longer than 260 characters, which Windows would truncate.' }
    return $c
}

function Read-TtState {
    $p = Get-TtStatePath
    if (-not (Test-Path -LiteralPath $p)) { return $null }
    try { return (Get-Content -LiteralPath $p -Raw | ConvertFrom-Json) } catch { return $null }
}

function Save-TtState($State) {
    Write-TtPrivateFile (Get-TtStatePath) ($State | ConvertTo-Json -Compress)
}

# Notices for the Linux installer's end summary: `class<TAB>text<TAB>fix` per line (class action, note
# or info). Tabs and line breaks inside a field would break the format, so they become spaces.
function Format-TtNotices($Notices) {
    $sb = New-Object System.Text.StringBuilder
    foreach ($n in @($Notices)) {
        if ($n.Class -notin @('action', 'note', 'info')) { continue }
        $t = (Protect-TtText $n.Text) -replace '[\t\r\n]', ' '
        $f = (Protect-TtText $n.Fix) -replace '[\t\r\n]', ' '
        [void]$sb.Append($n.Class + "`t" + $t + "`t" + $f + "`n")
    }
    return $sb.ToString()
}

# The keep-alive task (Register-TtKeepAlive, Unregister-TtKeepAlive and the one Get-TtTaskName, the full
# path \TermTether\KeepAlive-<distro>). Its source is install/wsl-keepalive.ps1; the block below is a copy,
# so that `irm https://<base>/install.ps1 | iex`, which has no folder beside it, still registers the task.
# scripts/embed-keepalive.mjs writes it and its test fails when it drifts from the source.
# Code outside the block must not define those functions: a second Get-TtTaskName once won inside the
# install and registered \TermTether\untu-24.04. The block comes after Get-TtSystemDir above and replaces it.
# ---- BEGIN install/wsl-keepalive.ps1 (generated by scripts/embed-keepalive.mjs; edit that file, not this block) ----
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
# ---- END install/wsl-keepalive.ps1 ----

# Appends the notices Register-TtKeepAlive returns (the S4U fallback note) to $Notices.
# The caller has already checked that the command exists.
function Merge-TtKeepAliveNotices($Notices, [string]$Distro) {
    $list = @($Notices)
    $ka = Register-TtKeepAlive -Distro $Distro
    foreach ($n in @($ka.Notices)) { $list += $n }
    return , $list
}

# The environment the Linux installer gets, and the WSLENV that carries it into the distro (/u = from
# Windows into WSL only; /p = translate the path). Values only ever travel as environment variables.
function Get-TtHandoffEnv($Plan, [string]$Ticket, [string]$NoticesPath) {
    $vars = [ordered]@{}
    if ($Ticket) { $vars['TT_ENROLL'] = $Ticket }
    if ($Plan.Handle) { $vars['TT_HANDLE'] = $Plan.Handle }
    if ($Plan.OwnerHint) { $vars['TT_OWNER_HINT'] = $Plan.OwnerHint }
    $vars['RELAY_BASE_DOMAIN'] = $Plan.Base
    $vars['TT_WSL_BOOTSTRAP'] = '1'
    if ($NoticesPath) { $vars['TT_PRE_NOTICES'] = $NoticesPath }
    $spec = @()
    foreach ($k in $vars.Keys) { if ($k -eq 'TT_PRE_NOTICES') { $spec += "$k/up" } else { $spec += "$k/u" } }
    return [pscustomobject]@{ Vars = $vars; WslEnv = ($spec -join ':') }
}

# ---- Windows-side actions -------------------------------------------------------------------------------
function Get-TtFeatureState {
    $on = @{}
    foreach ($f in @('Microsoft-Windows-Subsystem-Linux', 'VirtualMachinePlatform')) {
        $on[$f] = $false
        try {
            $c = Get-CimInstance -ClassName Win32_OptionalFeature -Filter "Name='$f'" -ErrorAction Stop
            $on[$f] = ($null -ne $c -and $c.InstallState -eq 1)
        } catch { }
    }
    return $on
}

# One UAC prompt, one admin window, a fixed command. Returns its exit code (3010 = restart needed).
function Invoke-TtElevated([bool]$Features, [bool]$Update) {
    $parts = @()
    if ($Features) { $parts += $TtElevatedFeatures } else { $parts += '$r = 0' }
    if ($Update) { $parts += $TtElevatedUpdate }
    $parts += $TtElevatedEnd
    $cmd = $parts -join '; '
    Write-TtSay 'Windows will ask for admin permission (UAC) to turn on WSL. That window does not get your setup ticket.'
    try {
        $p = Start-Process -FilePath (Get-TtPowerShellExe) -ArgumentList @('-NoProfile', '-Command', $cmd) -Verb RunAs -Wait -PassThru
        return $p.ExitCode
    } catch {
        Write-TtLog ('elevation failed: ' + $_.Exception.Message)
        return -1
    }
}

function Set-TtRunOnce([string]$Base) {
    Write-TtPrivateFile (Get-TtRunOnceScriptPath) (Get-TtRunOnceScript $Base)
    if (-not (Test-Path $TtRunOnceKey)) { New-Item -Path $TtRunOnceKey -Force | Out-Null }
    New-ItemProperty -Path $TtRunOnceKey -Name $TtRunOnceName -Value (Get-TtRunOnceCommand $Base) -PropertyType String -Force | Out-Null
}

function Remove-TtRunOnce {
    Remove-ItemProperty -Path $TtRunOnceKey -Name $TtRunOnceName -ErrorAction SilentlyContinue
    try {
        $p = Get-TtRunOnceScriptPath
        if ($p) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }
    } catch { }
}

function Get-TtWslConfigPath { Join-Path $env:USERPROFILE '.wslconfig' }

function Set-TtMirrored {
    $p = Get-TtWslConfigPath
    $old = ''
    if (Test-Path -LiteralPath $p) {
        $old = [System.IO.File]::ReadAllText($p)
        Copy-Item -LiteralPath $p -Destination ($p + '.termtether-bak') -Force
    }
    $new = Set-TtIniKey $old 'wsl2' 'networkingMode' 'mirrored'
    if ($new -ne $old) { [System.IO.File]::WriteAllText($p, $new, (New-Object System.Text.UTF8Encoding $false)); return $true }
    return $false
}

function Remove-TtMirrored {
    $p = Get-TtWslConfigPath
    if (-not (Test-Path -LiteralPath $p)) { return $false }
    $old = [System.IO.File]::ReadAllText($p)
    $new = Remove-TtIniKey $old 'wsl2' 'networkingMode'
    if ($new -ne $old) { [System.IO.File]::WriteAllText($p, $new, (New-Object System.Text.UTF8Encoding $false)); return $true }
    return $false
}

# ---- distro-side actions ---------------------------------------------------------------------------------
# Read-only facts about an existing distro, as its default user: one wsl start, key=value lines out.
$TtProbeScript = 'echo user=$(id -un); echo uid=$(id -u); echo groups=$(id -nG); echo pid1=$(cat /proc/1/comm 2>/dev/null); for m in apt-get dnf pacman apk zypper; do if command -v $m >/dev/null 2>&1; then echo pkg=$m; break; fi; done; . /etc/os-release 2>/dev/null; echo os=${ID:-unknown}; case $HOME in /mnt/[a-z]/*) echo homefs=windrive ;; *) echo homefs=$(stat -f -c %T $HOME 2>/dev/null) ;; esac; if sudo -n true 2>/dev/null; then echo sudo=nopass; fi'

function ConvertFrom-TtProbe([string]$Text) {
    $h = @{}
    foreach ($l in ($Text -split "`r?`n")) { if ($l -match '^([a-z0-9]+)=(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } }
    return $h
}

# Why this distro cannot take TermTether, or '' when it can. Pure: works on the probe's answers.
function Get-TtDistroRefusal([string]$Name, $Probe) {
    $u = [string]$Probe['user']
    if ($u -eq '') { return "Could not start $Name to check it." }
    if ($u -eq 'root' -or [string]$Probe['uid'] -eq '0') { return "$Name logs in as root. TermTether never installs as root: set a default user in $Name, or pick a fresh Ubuntu 24.04." }
    if ($u -notmatch $TtLinuxUserPattern) { return "${Name}'s default user name ($u) is not supported." }
    if (-not $Probe['pkg']) {
        return "$Name ($([string]$Probe['os'])) has no package manager TermTether supports (it needs one of: $($TtPackageManagers -join ', ')). Pick another distro or install a fresh Ubuntu 24.04. Nothing was changed."
    }
    $fs = [string]$Probe['homefs']
    if ($fs -in @('windrive', '9p', 'v9fs', 'drvfs')) { return "${Name}'s home folder is on a Windows drive, where Linux file permissions do not hold. Pick another distro or install a fresh Ubuntu 24.04." }
    $groups = ' ' + [string]$Probe['groups'] + ' '
    if ($Probe['sudo'] -ne 'nopass' -and $groups -notmatch ' (sudo|wheel|admin) ') { return "$u in $Name cannot use sudo, which the installer needs. Add $u to the sudo (or wheel) group, or pick a fresh Ubuntu 24.04." }
    return ''
}

function Get-TtDistroProbe([string]$Name) {
    $r = Invoke-TtWslCapture $Name '' @('sh', '-c', $TtProbeScript)
    return (ConvertFrom-TtProbe $r.Text)
}

function Get-TtPid1([string]$Name, [string]$User) {
    return (Invoke-TtWslCapture $Name $User @('cat', '/proc/1/comm')).Text.Trim()
}

function Read-TtWslConf([string]$Name) {
    $r = Invoke-TtWslCapture $Name 'root' @('sh', '-c', 'cat /etc/wsl.conf 2>/dev/null; true')
    return $r.Text
}

# The one place this script runs anything as root in an existing distro: writing /etc/wsl.conf, with a
# backup of the old file next to it.
function Write-TtWslConf([string]$Name, [string]$Text) {
    $r = Invoke-TtWslCapture $Name 'root' @('sh', '-c', 'umask 022; [ -f /etc/wsl.conf ] && cp -p /etc/wsl.conf /etc/wsl.conf.termtether-bak; cat > /etc/wsl.conf.termtether-new && mv /etc/wsl.conf.termtether-new /etc/wsl.conf') $Text
    if ($r.ExitCode -ne 0) { throw "Could not write /etc/wsl.conf in $Name." }
}

function Stop-TtDistro([string]$Name) { Invoke-TtProcess (Get-TtWslExe) @('--terminate', $Name) | Out-Null }

# ---- menu and plan -------------------------------------------------------------------------------------
function Select-TtDistro($Choices) {
    $eligible = @($Choices | Where-Object { $_.Eligible })
    Write-TtSay ''
    Write-TtSay 'Where should TermTether run?'
    $i = 0
    foreach ($c in $eligible) {
        $i++
        $d = if ($c.Default) { ' (your default WSL distro)' } else { '' }
        Write-TtSay ("  [$i] existing WSL 2 distro: " + $c.Name + $d)
    }
    $freshNo = $i + 1
    Write-TtSay "  [$freshNo] Install a fresh Ubuntu 24.04 for TermTether"
    foreach ($c in @($Choices | Where-Object { -not $_.Eligible })) {
        Write-TtSay ('      not usable: ' + $c.Name + ' - ' + $c.Reason) 'DarkGray'
    }
    if (-not (Test-TtInteractive)) { throw 'TermTether setup needs an interactive PowerShell window to choose a distro.' }
    while ($true) {
        $prompt = if ($eligible.Count -eq 0) { "Choose [$freshNo]" } else { "Choose 1-$freshNo" }
        $a = Read-Host $prompt
        $a = ([string]$a).Trim()
        if ($a -eq '' -and $eligible.Count -eq 0) { return $null }
        $n = 0
        if ([int]::TryParse($a, [ref]$n)) {
            if ($n -eq $freshNo) { return $null }
            if ($n -ge 1 -and $n -le $eligible.Count) { return $eligible[$n - 1].Name }
        }
    }
}

# The one-screen summary: every change, before anything is applied.
function Get-TtSummaryLines($Plan) {
    $l = @('', 'TermTether setup will:')
    if ($Plan.NeedFeatures) { $l += '  - turn on the Windows features "Windows Subsystem for Linux" and "Virtual Machine Platform" (admin prompt)' }
    if ($Plan.NeedUpdate) { $l += '  - update WSL to the current version from Microsoft (wsl --update, admin prompt)' }
    if ($Plan.NeedFeatures) { $l += '  - probably restart Windows; after you log in, a window shows the line to paste to continue (a one-time RunOnce entry in your user registry, no secrets in it)' }
    if ($Plan.Fresh) {
        $l += "  - install a fresh Ubuntu 24.04 as WSL distro '$($Plan.Distro)' (from Microsoft, wsl --install)"
        $l += "  - create the Linux user '$($Plan.User)' in it (you choose its password) and make it the default user"
        $l += "  - set [boot] systemd=true and [user] default=$($Plan.User) in /etc/wsl.conf of '$($Plan.Distro)', then restart it"
    } else {
        $l += "  - use your existing WSL 2 distro '$($Plan.Distro)' as its user '$($Plan.User)' (not root)"
        if ($Plan.EnableSystemd) { $l += "  - as root, add [boot] systemd=true to /etc/wsl.conf in '$($Plan.Distro)' and restart it (closes open sessions in it)" }
    }
    if ($Plan.Mirrored) { $l += '  - set networkingMode=mirrored in %UserProfile%\.wslconfig (ALL your WSL distros; backup kept) and restart WSL' }
    $l += "  - set up a task that keeps '$($Plan.Distro)' running while you are logged in, if this version has it"
    $l += "  - run the TermTether Linux installer in '$($Plan.Distro)' as '$($Plan.User)'; it asks before installing anything"
    return , $l
}

# ---- the flows -----------------------------------------------------------------------------------------
function Test-TtIdentity {
    $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    if ($id.IsSystem) { return 'Do not run this as SYSTEM. Run it in a normal PowerShell window as yourself.' }
    $admin = (New-Object System.Security.Principal.WindowsPrincipal($id)).IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($admin) {
        try {
            $logged = (Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop).UserName
            if ($logged -and $logged -ne $id.Name) { return "This window runs as $($id.Name), but $logged is logged on. Run it in a normal (not admin) PowerShell window as $logged." }
        } catch { }
    }
    return ''
}

function Invoke-TtPreflight {
    $build = [Environment]::OSVersion.Version.Build
    $arch = -1; $hv = $false; $vf = $false
    try { $cpu = @(Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop)[0]; $arch = [int]$cpu.Architecture; $vf = [bool]$cpu.VirtualizationFirmwareEnabled } catch { }
    try { $hv = [bool](Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop).HypervisorPresent } catch { }
    return [pscustomobject]@{ Build = $build; Problems = (Get-TtPreflightProblems $build $arch $hv $vf) }
}

# The id this setup wrote into a distro it created, or '' (not ours, or not readable).
function Get-TtCreatedMarker([string]$Name) {
    $r = Invoke-TtWslCapture $Name 'root' @('cat', $TtCreatedMarkerPath)
    if ($r.ExitCode -ne 0) { return '' }
    return $r.Text.Trim()
}

# Installs the fresh distro, or adopts it only when it carries this plan's creation marker (a run that
# stopped after `wsl --install`). A distro of that name without our marker is somebody's: nothing in it is
# touched and setup stops.
function Install-TtFreshDistro($Plan) {
    if ([string]$Plan.CreateId -notmatch '^[0-9a-f]{32}$') { throw 'Internal error: no creation id for the fresh distro.' }
    $rows = Read-TtWslList
    if (@($rows | Where-Object { $_.Name -ieq $Plan.Distro }).Count -gt 0) {
        if ((Get-TtCreatedMarker $Plan.Distro) -ne $Plan.CreateId) {
            throw "A WSL distro named '$($Plan.Distro)' already exists and this setup did not create it. Nothing in it was changed. Run the setup command again to choose a distro."
        }
    } else {
        $a = @('--install', '-d', $TtFreshDistro, '--no-launch')
        if ($Plan.Distro -ne $TtFreshDistro) { $a += @('--name', $Plan.Distro) }
        Write-TtSay "Installing Ubuntu 24.04 as '$($Plan.Distro)'..."
        if ((Invoke-TtWslInteractive $a) -ne 0) {
            $more = ''
            if (Test-Path -LiteralPath (Get-TtResumePath)) { $more = ' Your saved setup is still on this PC and the setup ticket was not used. When this distro can be installed, setup continues from that saved setup.' }
            throw "wsl --install failed (see above).$more"
        }
        if (@(Read-TtWslList | Where-Object { $_.Name -ieq $Plan.Distro }).Count -eq 0) {
            throw "Ubuntu 24.04 was installed but '$($Plan.Distro)' is not registered yet. Open it once from the Start menu, close it, then run this setup again."
        }
        $m = Invoke-TtWslCapture $Plan.Distro 'root' @('sh', '-c', "umask 022; cat > $TtCreatedMarkerPath") $Plan.CreateId
        if ($m.ExitCode -ne 0) { throw "Could not mark '$($Plan.Distro)' as created by this setup." }
    }
    $u = $Plan.User
    $has = Invoke-TtWslCapture $Plan.Distro 'root' @('id', '-u', $u)
    if ($has.ExitCode -ne 0) {
        $r = Invoke-TtWslCapture $Plan.Distro 'root' @('useradd', '-m', '-s', '/bin/bash', '-G', 'sudo', $u)
        if ($r.ExitCode -ne 0) { throw "Could not create the Linux user $u." }
        Write-TtSay "Choose a password for the Linux user '$u' (needed for sudo inside the distro)."
        $tries = 0
        while ((Invoke-TtWslInteractive @('-d', $Plan.Distro, '-u', 'root', '--exec', 'passwd', $u)) -ne 0) {
            $tries++
            if ($tries -ge 3) { throw "No password was set for $u." }
        }
    }
    $conf = Read-TtWslConf $Plan.Distro
    $new = Set-TtIniKey (Set-TtIniKey $conf 'boot' 'systemd' 'true') 'user' 'default' $u
    if ($new -ne $conf) { Write-TtWslConf $Plan.Distro $new }
    Stop-TtDistro $Plan.Distro
}

function Enable-TtSystemd($Plan) {
    $conf = Read-TtWslConf $Plan.Distro
    $new = Set-TtIniKey $conf 'boot' 'systemd' 'true'
    if ($new -ne $conf) { Write-TtWslConf $Plan.Distro $new }
    Stop-TtDistro $Plan.Distro
}

function Invoke-TtHandoff($Plan, [string]$Ticket, $Notices) {
    $noticesPath = $null
    if (@($Notices).Count -gt 0) {
        $noticesPath = Join-Path (Get-TtStateDir) ('notices-' + [guid]::NewGuid().ToString('N') + '.txt')
        Write-TtPrivateFile $noticesPath (Format-TtNotices $Notices)
    }
    $h = Get-TtHandoffEnv $Plan $Ticket $noticesPath
    $oldWslEnv = $env:WSLENV
    try {
        foreach ($k in $h.Vars.Keys) { [Environment]::SetEnvironmentVariable($k, $h.Vars[$k], 'Process') }
        $env:WSLENV = if ($oldWslEnv) { $oldWslEnv + ':' + $h.WslEnv } else { $h.WslEnv }
        Write-TtLog 'handing off to the Linux installer'
        $code = Invoke-TtWslInteractive @('-d', $Plan.Distro, '-u', $Plan.User, '--cd', '~', '--exec', 'bash', '-lc', 'curl --proto =https --tlsv1.2 -fsSL https://$RELAY_BASE_DOMAIN/install | bash')
    } finally {
        foreach ($k in $h.Vars.Keys) { [Environment]::SetEnvironmentVariable($k, $null, 'Process') }
        $env:WSLENV = $oldWslEnv
        if ($noticesPath) { Remove-Item -LiteralPath $noticesPath -Force -ErrorAction SilentlyContinue }
    }
    Write-TtLog "Linux installer exit $code"
    return $code
}

# Makes sure the WSL features and a current WSL are there. Returns 'ready', 'restart' or 'failed'.
function Initialize-TtWsl($Plan) {
    if (-not ($Plan.NeedFeatures -or $Plan.NeedUpdate)) { return 'ready' }
    $code = Invoke-TtElevated $Plan.NeedFeatures $Plan.NeedUpdate
    if ($code -eq -1) { Write-TtSay 'Admin permission was not given, so WSL could not be turned on. Nothing else was changed.' 'Red'; return 'failed' }
    if ($code -ne 0 -and $code -ne 3010) { Write-TtSay "Turning on WSL failed (exit $code)." 'Red'; return 'failed' }
    $f = Get-TtFeatureState
    if ($code -eq 3010 -or -not ($f['Microsoft-Windows-Subsystem-Linux'] -and $f['VirtualMachinePlatform'])) { return 'restart' }
    if ($null -eq (Get-TtWslVersion)) {
        if ($Plan.NeedUpdate) { return 'restart' }
        $code = Invoke-TtElevated $false $true
        if ($null -eq (Get-TtWslVersion)) { return 'restart' }
    }
    return 'ready'
}

function Invoke-TtInstall($Opts, $Setup, $Resumed) {
    $notices = @()
    $plan = [pscustomobject]@{
        Base = $Setup.Base; OwnerHint = $Setup.OwnerHint; Handle = $Setup.Handle; Distro = ''; User = ''; Fresh = $false
        Mirrored = $false; EnableSystemd = $false; NeedFeatures = $false; NeedUpdate = $false; CreateId = ''
    }
    $ticket = $Setup.Ticket
    if ($Resumed) {
        $plan.Base = $Resumed.Base; $plan.OwnerHint = $Resumed.OwnerHint; $plan.Handle = $Resumed.Handle
        $plan.Distro = $Resumed.Distro; $plan.User = $Resumed.User; $plan.Fresh = $Resumed.Fresh
        $plan.Mirrored = $Resumed.Mirrored; $plan.EnableSystemd = $Resumed.EnableSystemd; $plan.CreateId = $Resumed.CreateId
        $ticket = $Resumed.Ticket
        if ($Resumed.AgeMinutes -gt $TtResumeMaxAgeMinutes) {
            $notices += [pscustomobject]@{ Class = 'action'; Text = 'Setup resumed more than 55 minutes after the restart, so the setup command may have expired.'; Fix = "get a new command from your dashboard at https://$($plan.Base)/ and paste it into PowerShell again" }
        }
        if ([string]$plan.Base -notmatch $TtBasePattern -or [string]$plan.Distro -notmatch $TtDistroNamePattern -or [string]$plan.User -notmatch $TtLinuxUserPattern -or $plan.User -eq 'root' -or ($plan.Fresh -and [string]$plan.CreateId -notmatch '^[0-9a-f]{32}$')) {
            throw 'The saved setup state is not valid. Run the setup command from your dashboard again.'
        }
        Write-TtSay 'Continuing TermTether setup after the restart.'
    }
    if (-not $ticket) { Write-TtSay 'No setup ticket: the Linux installer will tell you how to enroll this box from your dashboard.' }

    $f = Get-TtFeatureState
    Write-TtSay 'Checking whether WSL is installed...'
    $wslVersion = Get-TtWslVersion
    $plan.NeedFeatures = Test-TtNeedFeatures $f $wslVersion
    $plan.NeedUpdate = ($null -eq $wslVersion -or $wslVersion.Major -lt 2)
    $build = [Environment]::OSVersion.Version.Build
    $winUser = $env:USERNAME

    if (-not $Resumed) {
        # Distro choice. Nothing is changed by any of this. The list is always read, so a fresh install
        # never picks a name somebody's distro already has (even when a feature reads as off).
        $rows = Read-TtWslList
        $choices = Get-TtDistroChoices $rows
        while ($true) {
            $pick = $null
            if ($Opts.Fresh) { $pick = $null }
            elseif ($Opts.Distro) {
                $c = @($choices | Where-Object { $_.Name -ieq $Opts.Distro })
                if ($c.Count -eq 0) { throw "There is no WSL distro named '$($Opts.Distro)'." }
                if (-not $c[0].Eligible) { throw ($c[0].Name + ': ' + $c[0].Reason) }
                $pick = $c[0].Name
            } else { $pick = Select-TtDistro $choices }
            if ($null -eq $pick) {
                $plan.Fresh = $true
                $plan.CreateId = [guid]::NewGuid().ToString('N')
                $nameOk = $false
                if (@($rows | Where-Object { $_.Name -ieq $TtFreshDistro }).Count -gt 0) {
                    $help = [string](ConvertFrom-TtWslBytes (Invoke-TtProcess (Get-TtWslExe) @('--help')).Bytes)
                    $nameOk = ($help -match '--name')
                }
                $plan.Distro = Get-TtFreshName $rows $nameOk
                if (-not $plan.Distro) { throw "You already have a distro named $TtFreshDistro, and this WSL version cannot install a second copy under another name. Pick $TtFreshDistro from the menu instead, or update WSL (wsl --update)." }
                $plan.User = ConvertTo-TtLinuxUser $winUser
                break
            }
            $probe = Get-TtDistroProbe $pick
            $why = Get-TtDistroRefusal $pick $probe
            if ($why -eq '') {
                $plan.Distro = $pick; $plan.User = $probe['user']
                $plan.EnableSystemd = ($probe['pid1'] -ne 'systemd')
                break
            }
            Write-TtSay $why 'Yellow'
            if ($Opts.Distro) { return 1 }
            foreach ($c in $choices) { if ($c.Name -eq $pick) { $c.Eligible = $false; $c.Reason = $why } }
        }

        # Networking: global to every distro, so it is asked (default No), never assumed.
        if (Test-TtMirroredSupported $build $wslVersion) {
            if ($Opts.Mirrored) { $plan.Mirrored = $true }
            elseif (-not $Opts.NoMirrored) {
                $plan.Mirrored = Read-TtYesNo 'Use mirrored networking? It lets devices on your LAN reach this box directly. It changes networking for ALL your WSL distros.' $false
            }
        }

        # systemd in an existing distro: its own consent, default No. No = stop with nothing changed.
        if (-not $plan.Fresh -and $plan.EnableSystemd) {
            $scope = if ($plan.Mirrored) { 'this restarts WSL and closes open sessions in ALL your WSL distros' } else { "this closes open sessions in $($plan.Distro)" }
            $ok = Read-TtYesNo "TermTether needs systemd, which is off in $($plan.Distro). Enable it? This adds [boot] systemd=true to /etc/wsl.conf in $($plan.Distro) and restarts $($plan.Distro); $scope." $false
            if (-not $ok) {
                Write-TtSay "TermTether cannot run without systemd, so setup stopped. Nothing was changed and your setup ticket was not used." 'Yellow'
                return 1
            }
        }

        foreach ($l in (Get-TtSummaryLines $plan)) { Write-TtSay $l }
        if (-not (Read-TtYesNo 'Go ahead?' $true)) { Write-TtSay 'Stopped. Nothing was changed.'; return 1 }
    }

    $st = Initialize-TtWsl $plan
    if ($st -eq 'failed') { return 1 }
    if ($st -eq 'restart') {
        if ($Resumed) { Write-TtSay "WSL is still not ready after the restart. Restart Windows once more, then get a new setup command from your dashboard at https://$($plan.Base)/ and paste it again (the one from before the restart has been used up here)." 'Red'; return 1 }
        Save-TtResume $plan $ticket
        Set-TtRunOnce $plan.Base
        Write-TtSay "Windows needs a restart to finish turning on WSL. After you log in again, a window shows this line; paste it to continue:  irm https://$($plan.Base)/install.ps1 | iex"
        if (Read-TtYesNo 'Restart now?' $true) { Restart-Computer -Force; return 0 }
        Write-TtSay 'Restart Windows when you are ready, then paste that line after you log in.'
        return 0
    }
    Remove-TtRunOnce

    $state = [ordered]@{ v = 1; base = $plan.Base; distro = $plan.Distro; user = $plan.User; created_distro = $false; created_marker = ''; systemd_set_by_us = $false; mirrored_set_by_us = $false }
    $old = Read-TtState
    if ($old -and $old.distro -eq $plan.Distro) {
        if ($old.created_distro -and $old.created_marker) { $state.created_distro = $true; $state.created_marker = [string]$old.created_marker }
        $state.systemd_set_by_us = [bool]$old.systemd_set_by_us
        $state.mirrored_set_by_us = [bool]$old.mirrored_set_by_us
    }

    if ($plan.Fresh) {
        Install-TtFreshDistro $plan
        $state.created_distro = $true; $state.created_marker = $plan.CreateId
        $state.systemd_set_by_us = $true
    } elseif ($plan.EnableSystemd) {
        Enable-TtSystemd $plan
        $state.systemd_set_by_us = $true
    }
    Save-TtState $state
    if ($plan.Mirrored) {
        if (Set-TtMirrored) { $state.mirrored_set_by_us = $true; Save-TtState $state }
        Invoke-TtProcess (Get-TtWslExe) @('--shutdown') | Out-Null
    } elseif (Test-TtMirroredSupported $build $wslVersion) {
        $notices += [pscustomobject]@{ Class = 'note'; Text = 'WSL uses NAT networking, so devices on your LAN connect through the relay instead of directly.'; Fix = 'mirrored networking: & ([scriptblock]::Create((irm https://' + $plan.Base + '/install.ps1))) -Repair -Mirrored' }
    }

    if ((Get-TtPid1 $plan.Distro $plan.User) -ne 'systemd') {
        Write-TtSay "systemd did not start in $($plan.Distro). Run 'wsl --shutdown' in PowerShell and run this setup again. Your setup ticket was not used." 'Red'
        return 1
    }

    $notices = Merge-TtKeepAliveNotices $notices $plan.Distro

    $code = Invoke-TtHandoff $plan $ticket $notices
    $ticket = $null
    if ($code -eq 0) { Remove-TtResume }
    return $code
}

function Invoke-TtRepair($Setup) {
    $s = Read-TtState
    $base = if ($s -and $s.base) { [string]$s.base } else { $Setup.Base }
    if ($base -notmatch $TtBasePattern) { Write-TtSay 'The saved setup state is not valid (relay domain).' 'Red'; return 1 }
    $distro = if ($s) { [string]$s.distro } else { '' }
    Write-TtSay 'Checking whether WSL is installed...'
    $rows = Read-TtWslList
    $row = @($rows | Where-Object { $_.Name -eq $distro })
    if ($row.Count -eq 0) {
        $distro = Select-TtDistro (Get-TtDistroChoices $rows)
        if ($null -eq $distro) { Write-TtSay 'Nothing to repair: run the setup command from your dashboard to install.'; return 1 }
        $row = @($rows | Where-Object { $_.Name -eq $distro })
    }
    if ($row[0].Version -ne 2) { Write-TtSay "$distro is a WSL 1 distro, which cannot run TermTether. To upgrade it yourself: $TtWsl1UpgradeUrl" 'Yellow'; return 1 }
    $f = Get-TtFeatureState
    $v = Get-TtWslVersion
    $plan = [pscustomobject]@{ NeedFeatures = (Test-TtNeedFeatures $f $v); NeedUpdate = ($null -eq $v) }
    $st = Initialize-TtWsl $plan
    if ($st -ne 'ready') { Write-TtSay 'Restart Windows, then run -Repair again.'; return 1 }
    $user = if ($s -and $s.user) { [string]$s.user } else { (Get-TtDistroProbe $distro)['user'] }
    if (-not $user -or $user -eq 'root' -or $user -notmatch $TtLinuxUserPattern) { Write-TtSay "$distro has no usable non-root default user." 'Yellow'; return 1 }

    if ($s -and $s.systemd_set_by_us -and (Get-TtPid1 $distro $user) -ne 'systemd') {
        $conf = Read-TtWslConf $distro
        $new = Set-TtIniKey $conf 'boot' 'systemd' 'true'
        if ($new -ne $conf -and (Read-TtYesNo "Turn systemd back on in ${distro}? This restarts $distro and closes open sessions in it." $false)) {
            Write-TtWslConf $distro $new
            Stop-TtDistro $distro
        }
    }
    if ($s -and $s.mirrored_set_by_us) {
        $p = Get-TtWslConfigPath
        $t = if (Test-Path -LiteralPath $p) { [System.IO.File]::ReadAllText($p) } else { '' }
        if (-not (Test-TtIniMarked $t 'wsl2' 'networkingMode')) { Set-TtMirrored | Out-Null }
    } elseif ($Mirrored) {
        if (Read-TtYesNo 'Use mirrored networking? It changes networking for ALL your WSL distros and restarts WSL.' $false) {
            if ((Set-TtMirrored) -and $s) { $s.mirrored_set_by_us = $true; Save-TtState $s }
            Invoke-TtProcess (Get-TtWslExe) @('--shutdown') | Out-Null
        }
    }
    foreach ($n in @(Merge-TtKeepAliveNotices @() $distro)) { if ($n.Text) { Write-TtSay $n.Text 'Yellow' } }
    $product = Get-TtProduct $base
    return (Invoke-TtWslInteractive @('-d', $distro, '-u', $user, '--cd', '~', '--exec', 'bash', '-lc', "$product doctor"))
}

# The systemd USER units the Linux installer creates for one product (container/product.sh:
# tt_term_unit, tt_proxy_unit). Exact names, never a glob: another product's units (termtether-dev-*
# next to termtether-*) are not ours to stop.
function Get-TtProductUnits([string]$Product) {
    return @("$Product-term.service", "$Product-mobilebar.service")
}

# The shell text -Uninstall runs in the distro as the user. $Product comes from Get-TtProduct (a
# validated domain, so [a-z0-9.-] only).
function Get-TtUninstallScript([string]$Product) {
    if ($Product -notmatch '^[a-z0-9][a-z0-9.-]*$') { throw "Not a valid product name: $Product" }
    $units = Get-TtProductUnits $Product
    $files = ($units | ForEach-Object { '$HOME/.config/systemd/user/' + $_ }) -join ' '
    return "systemctl --user disable --now $($units -join ' ') 2>/dev/null; rm -f $files; systemctl --user daemon-reload 2>/dev/null; rm -rf `$HOME/.local/share/$Product"
}

function Invoke-TtUninstall {
    # A pending resume is cancelled first, whatever else is (or is not) recorded: otherwise the next logon
    # would carry on with the saved plan.
    Remove-TtRunOnce
    Remove-Item -LiteralPath (Get-TtResumePath) -Force -ErrorAction SilentlyContinue
    $s = Read-TtState
    if (-not $s -or -not $s.distro) { Write-TtSay 'No TermTether setup from this script was found on this Windows account (any pending setup after a restart was cancelled).'; return 1 }
    if ([string]$s.base -notmatch $TtBasePattern -or [string]$s.distro -notmatch $TtDistroNamePattern) { Write-TtSay 'The saved setup state is not valid.' 'Red'; return 1 }
    $distro = [string]$s.distro; $user = [string]$s.user; $product = Get-TtProduct ([string]$s.base)
    if (-not (Read-TtYesNo "Remove TermTether from $distro and its Windows-side setup?" $false)) { return 1 }

    # The same name Register-TtKeepAlive used (the keep-alive block above defines both). A failed removal
    # (access denied, say) is a notice, not a stop: the distro cleanup below still runs.
    $taskFailed = $false
    try { [void](Unregister-TtKeepAlive -Distro $distro) }
    catch { $taskFailed = $true; Write-TtSay "Could not remove the keep-alive Scheduled Task for $distro ($($_.Exception.Message)). Remove it in Task Scheduler under \TermTether. The rest of the uninstall continues." 'Yellow' }

    $exists = @(Read-TtWslList | Where-Object { $_.Name -eq $distro }).Count -gt 0
    if ($exists -and $user -match $TtLinuxUserPattern -and $user -ne 'root') {
        # There is no uninstall command inside the distro yet: stop and disable this product's own user
        # units (no sudo: they are the user's), remove their unit files and the install root. Its config
        # is left in place.
        Write-TtSay "Removing TermTether ($product) from $distro."
        $sh = Get-TtUninstallScript $product
        Invoke-TtWslInteractive @('-d', $distro, '-u', $user, '--exec', 'bash', '-lc', $sh) | Out-Null
    }

    if ($s.mirrored_set_by_us -and (Remove-TtMirrored)) { Write-TtSay 'Removed the mirrored networking setting this setup added to .wslconfig.' }

    if ($exists -and $s.systemd_set_by_us) {
        $off = $RevertSystemd
        if (-not $off) { $off = Read-TtYesNo "Also turn systemd off in ${distro}? Only do this if nothing else there needs it. This restarts $distro and closes open sessions in it." $false }
        if ($off) {
            $conf = Read-TtWslConf $distro
            $new = Remove-TtIniKey $conf 'boot' 'systemd'
            if ($new -ne $conf) { Write-TtWslConf $distro $new; Stop-TtDistro $distro }
        }
    }
    # Offered only for a distro this setup created: its creation marker must still match state.json.
    if ($exists -and $s.created_distro -and $s.created_marker -and (Get-TtCreatedMarker $distro) -eq [string]$s.created_marker) {
        if (Read-TtYesNo "Delete the WSL distro $distro that this setup created? This deletes EVERYTHING in it." $false) {
            Invoke-TtProcess (Get-TtWslExe) @('--unregister', $distro) | Out-Null
        }
    }
    # A task that could not be removed keeps state.json, so running -Uninstall again retries it.
    if ($taskFailed) {
        Write-TtSay "Uninstall is NOT complete: the keep-alive Scheduled Task for $distro is still registered. Remove it in Task Scheduler under \TermTether, or run install.ps1 -Uninstall again to retry." 'Yellow'
        return 1
    }
    Remove-Item -LiteralPath (Get-TtStatePath) -Force -ErrorAction SilentlyContinue
    Write-TtSay 'Done. The Windows WSL features were left on.'
    return 0
}

function Main {
    Set-StrictMode -Version 1
    $ErrorActionPreference = 'Stop'
    # Before any probe. On a PC without WSL the inbox wsl.exe stub used to leave this window blank.
    Write-TtSay 'TermTether setup: checking this PC...'
    # Before anything else, so no child process can inherit the ticket.
    $envv = Read-TtSetupEnv
    try {
        $who = Test-TtIdentity
        if ($who) { Write-TtSay $who 'Red'; return 1 }
        if ($Uninstall) { return (Invoke-TtUninstall) }
        $pre = Invoke-TtPreflight
        if ($pre.Problems.Count -gt 0) { foreach ($p in $pre.Problems) { Write-TtSay $p 'Red' }; return 1 }
        if ($envv.Problems.Count -gt 0) { foreach ($p in $envv.Problems) { Write-TtSay $p 'Red' }; return 1 }
        if ($Repair) { return (Invoke-TtRepair $envv) }
        $resumed = $null
        if ($envv.Ticket) {
            # A new command wins over a half-finished earlier one.
            Remove-Item -LiteralPath (Get-TtResumePath) -Force -ErrorAction SilentlyContinue
        } else {
            $resumed = Read-TtResume
            if ($Resume -and -not $resumed) { Write-TtSay 'Nothing to resume.'; return 1 }
        }
        $opts = [pscustomobject]@{ Distro = $Distro; Fresh = [bool]$Fresh; Mirrored = [bool]$Mirrored; NoMirrored = [bool]$NoMirrored }
        return (Invoke-TtInstall $opts $envv $resumed)
    } catch {
        Write-TtSay ('TermTether setup stopped: ' + $_.Exception.Message) 'Red'
        return 1
    } finally {
        $envv.Ticket = $null
    }
}

# Tests dot-source this file with $TtInstallPs1NoMain set, to load the functions without running.
if (-not (Get-Variable -Name TtInstallPs1NoMain -ValueOnly -ErrorAction SilentlyContinue)) {
    # The last value is Main's exit code; anything a command let slip into the pipeline before it is not.
    $ttCode = [int](Main | Select-Object -Last 1)
    if ($PSCommandPath) { exit $ttCode }
    # Under `irm | iex` an exit would close the user's PowerShell window: report through $LASTEXITCODE.
    $global:LASTEXITCODE = $ttCode
}
