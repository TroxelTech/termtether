# TermTether installer for Windows (WSL 2). Prepares Windows, then runs the normal Linux installer inside
# a WSL 2 distro. Paste the line from your dashboard into a normal (not admin) PowerShell window:
#
#   $env:TT_ENROLL='tte_...'; irm https://termtether.io/install.ps1 | iex
#
# With TT_ENROLL='ask' the line holds no ticket: this script asks for it in a hidden prompt, so the ticket
# stays out of PowerShell's history file and any transcript.
#
# With options:
#
#   & ([scriptblock]::Create((irm https://termtether.io/install.ps1))) -Repair
#
# Options: -Distro <name> (use that existing WSL 2 distro, no menu), -Fresh (install a fresh Ubuntu
# 24.04, no menu), -Mirrored / -NoMirrored (answer the networking question in advance), -AtBoot /
# -NoAtBoot (start the box with Windows, or only when you log on; also with -Repair), -Repair
# [-Distro <name>] (that distro, not the one setup recorded), -Uninstall
# [-RevertSystemd]. -Mirrored and -AtBoot answer those two questions for a new setup; the summary screen still names
# every change and asks before anything is done.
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

# The switches are read by the functions below through script scope, which PSScriptAnalyzer does not follow.
# One suppression per parameter, by name: an empty target here would hide an unused parameter in every function.
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', 'Distro', Justification = 'read through script scope by the functions below')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', 'Fresh', Justification = 'read through script scope by the functions below')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', 'Repair', Justification = 'read through script scope by the functions below')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', 'Uninstall', Justification = 'read through script scope by the functions below')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', 'RevertSystemd', Justification = 'read through script scope by the functions below')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', 'Mirrored', Justification = 'read through script scope by the functions below')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', 'NoMirrored', Justification = 'read through script scope by the functions below')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', 'AtBoot', Justification = 'read through script scope by the functions below')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', 'NoAtBoot', Justification = 'read through script scope by the functions below')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', 'Resume', Justification = 'read through script scope by the functions below')]
param(
    [string]$Distro = '',
    [switch]$Fresh,
    [switch]$Repair,
    [switch]$Uninstall,
    [switch]$RevertSystemd,
    [switch]$Mirrored,
    [switch]$NoMirrored,
    [switch]$AtBoot,
    [switch]$NoAtBoot,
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
# A fresh Ubuntu image provisions itself on its first boot: with systemd on (the image's default), the first
# command boots systemd and cloud-init in the background, and they can hold the /etc/passwd and /etc/group locks
# while setup creates its user. Each wait is bounded, in the distro (timeout) and here (the capture backstop).
$TtFirstBootWaitSec = 240
$TtFirstBootScript = 'w=$1; if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then timeout $w systemctl is-system-running --wait >/dev/null 2>&1; fi; if command -v cloud-init >/dev/null 2>&1; then timeout $w cloud-init status --wait >/dev/null 2>&1; fi; exit 0'
# `wsl --exec` starts a program with no login shell, and the PATH it searches has no /usr/sbin: a program
# from there is named by its full path (Ubuntu 24.04, package passwd).
$TtUseraddExe = '/usr/sbin/useradd'
# useradd's exit codes for a passwd/shadow (1) or group/gshadow (10) file it could not lock or update: retried.
# wsl.exe also exits 1 when it cannot start the program at all; that error is not retried.
$TtUseraddRetryCodes = @(1, 10)
$TtUseraddTries = 5
# passwd as root asks twice (no old password). A mismatch or an empty answer exits non-zero; the person gets this
# many goes in all, then setup stops with passwd's exit code.
$TtPasswdTries = 3
$TtRunOnceName = 'TermTetherInstall'
$TtRunOnceKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
$TtResumeMaxAgeMinutes = 55
# A resume older than this is dropped. The 55-minute value only warns that the ticket may have expired.
$TtResumeStaleMinutes = 1440
# ---- BEGIN install/rules.json (generated by scripts/gen-install-rules.mjs; edit that file, not this block) ----
# A dashboard setup ticket is the prefix and then 32 random bytes in unpadded base64url, which is always 43
# characters. The installers check the shape before they send it, and install.sh puts it into a JSON body with
# printf, so the alphabet must stay this strict.
$TtTicketPattern = '^tte_[A-Za-z0-9_-]{43}\z'
# ---- END install/rules.json ----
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
    } catch { Write-Verbose ('the install log is best effort; a write that fails must not stop the install: ' + $_) }
}

function Write-TtSay {
    # The installer talks to the person running it, in colour, in the console window: that is Write-Host's job, and
    # nothing reads this as pipeline output.
    [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'console messages to the person installing')]
    param([string]$Text, [string]$Color = '')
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
    } catch { Write-Verbose ('the child may exit before reading stdin; its exit code and output still say what happened: ' + $_) }
    $timedOut = $false
    if ($TimeoutSec -gt 0) {
        if (-not $p.WaitForExit($TimeoutSec * 1000)) {
            $timedOut = $true
            try { $p.Kill() } catch { Write-Verbose ('the process may already have exited: ' + $_) }
        }
    } else {
        $p.WaitForExit()
    }
    try { $p.WaitForExit() } catch { Write-Verbose ('the process may already be gone; the exit code is read below: ' + $_) }
    $outWait = $false
    $errWait = $false
    try { $outWait = $outCopy.Wait(5000) } catch { Write-Verbose ('a stdout copy still running after 5 s is reported as a timeout below: ' + $_) }
    try { $errWait = $err.Wait(5000) } catch { Write-Verbose ('a stderr copy still running after 5 s is reported as a timeout below: ' + $_) }
    # .Result waits until the read finishes. A grandchild that inherited the pipe keeps it open, so
    # reading it after the timeout would hang past the backstop. Read a task only once it has finished.
    $errText = ''
    if ($errWait -and $err.IsCompleted) {
        try { $errText = [string]$err.Result } catch { $errText = '' }
    }
    if ($outWait -and $outCopy.IsCompleted) {
        try { [void]$outCopy.Result } catch { Write-Verbose ('a failed stdout copy leaves what was read so far: ' + $_) }
    }
    $bytes = [byte[]]@()
    try { $bytes = $ms.ToArray() } catch { Write-Verbose ('no bytes read: the output is empty: ' + $_) }
    if ($timedOut) { return [pscustomobject]@{ ExitCode = -1; Bytes = $bytes; StdErr = 'timed out' } }
    return [pscustomobject]@{ ExitCode = $p.ExitCode; Bytes = $bytes; StdErr = $errText }
}

# A command inside a distro, output captured as UTF-8 text. Linux side only, no console.
# StdErr is the program's error text (wsl.exe's own messages too), for messages and the log.
function Invoke-TtWslCapture([string]$Name, [string]$User, [string[]]$Command, $InputText = $null, [int]$TimeoutSec = 0) {
    $a = @('-d', $Name)
    if ($User) { $a += @('-u', $User) }
    $a += '--exec'
    $a += $Command
    $in = $null
    if ($null -ne $InputText) { $in = (New-Object System.Text.UTF8Encoding $false).GetBytes([string]$InputText) }
    $r = Invoke-TtProcess (Get-TtWslExe) $a $in $TimeoutSec
    Write-TtLog ("wsl -d $Name -u ${User}: exit " + $r.ExitCode)
    return [pscustomobject]@{ ExitCode = $r.ExitCode; Text = [System.Text.Encoding]::UTF8.GetString($r.Bytes); StdErr = [string]$r.StdErr }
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
    $r = [ordered]@{ Ticket = $null; AskTicket = $false; OwnerHint = $null; Handle = $null; Base = $TtDefaultBase; Problems = @() }
    if ($ticket) {
        $ticket = $ticket.Trim()
        if ($ticket -ceq 'ask') { $r.AskTicket = $true }
        elseif ($ticket -cmatch $TtTicketPattern) { $r.Ticket = $ticket }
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

# The text of a SecureString, for the format check and the hand-off. The unmanaged copy is zeroed at once.
function ConvertFrom-TtSecureString([Security.SecureString]$Secure) {
    if ($null -eq $Secure -or $Secure.Length -eq 0) { return '' }
    $p = [Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($Secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringUni($p) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeGlobalAllocUnicode($p) }
}

# TT_ENROLL='ask': the dashboard line carries no ticket, because PSReadLine saves a pasted line to the history
# file before this script starts. The ticket is pasted here instead, into a hidden prompt that neither the
# history nor a transcript records, and gets the same format check as a ticket in TT_ENROLL. An empty answer
# cancels ($null); three answers of the wrong shape stop. No message or log line quotes what was pasted.
function Read-TtTicketPrompt {
    if (-not (Test-TtInteractive)) { throw "TT_ENROLL='ask' needs an interactive PowerShell window to paste the setup ticket into. Run the line from your dashboard in a normal PowerShell window." }
    Write-TtSay 'Paste the setup ticket from your dashboard (its Copy ticket button), then press Enter. It stays hidden while you paste. Press Enter alone to cancel.'
    for ($try = 1; $try -le 3; $try++) {
        $plain = ConvertFrom-TtSecureString (Read-Host -AsSecureString 'Setup ticket')
        if ([string]::IsNullOrWhiteSpace($plain)) { return $null }
        $plain = $plain.Trim()
        if ($plain -cmatch $TtTicketPattern) { return $plain }
        $plain = $null
        Write-TtSay 'That is not a setup ticket (tte_ and 43 more letters, digits, - or _). Press Copy ticket on the dashboard and paste again.' 'Yellow'
    }
    throw 'No valid setup ticket after three tries. Nothing was changed. Get a new command from your dashboard and run it again.'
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
    try { Add-Type -AssemblyName System.Security -ErrorAction Stop } catch { Write-Verbose ('System.Security is already loaded on PowerShell 7; a real absence fails at first use: ' + $_) }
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
        mirrored = [bool]$Plan.Mirrored; enable_systemd = [bool]$Plan.EnableSystemd; at_boot = [bool]$Plan.AtBoot; create_id = $Plan.CreateId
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
        EnableSystemd = [bool]$o.enable_systemd; AtBoot = [bool]$o.at_boot; CreateId = [string]$o.create_id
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
# path \TermTether\KeepAlive-<distro>-<SID>). Its source is install/wsl-keepalive.ps1; the block below is a copy,
# so that `irm https://<base>/install.ps1 | iex`, which has no folder beside it, still registers the task.
# scripts/embed-keepalive.mjs writes it and its test fails when it drifts from the source.
# Code outside the block must not define those functions: a second Get-TtTaskName once won inside the
# install and registered \TermTether\untu-24.04. The block comes after Get-TtSystemDir above and replaces it.
# ---- BEGIN install/wsl-keepalive.ps1 (generated by scripts/embed-keepalive.mjs; edit that file, not this block) ----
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
# ---- END install/wsl-keepalive.ps1 ----

# Appends the notices Register-TtKeepAlive returns (the S4U fallback note) to $Notices.
# The caller has already checked that the command exists.
function Merge-TtKeepAliveNotices($Notices, [string]$Distro) {
    $list = @($Notices)
    $ka = Register-TtKeepAlive -Distro $Distro
    foreach ($n in @($ka.Notices)) { $list += $n }
    return , $list
}

# ---- start at boot --------------------------------------------------------------------------------------
# A task that starts before anyone logs on needs admin to register, change or remove. That happens in its own
# admin window, which gets the keep-alive functions above as a file and nothing else. The file is in the user's
# temp folder, where any program of the user's could swap it before the admin prompt is answered, so the window
# reads it once, checks that text against the SHA-256 on its own command line, and runs only that text. That is the
# only file it touches: it registers or removes one task, and this process, without admin, does everything else.
$TtBootChildFunctions = @(
    'Get-TtTaskFolder', 'Test-TtNarrowProcess', 'Get-TtSystemDir', 'Get-TtTaskSystemDir', 'Join-TtWinPath',
    'Get-TtTaskName', 'Get-TtCurrentSid', 'Get-TtTaskSid', 'Test-TtForeignTask',
    'ConvertTo-TtWinArg', 'Assert-TtNoSecret', 'Get-TtKeepAliveLoop', 'Get-TtKeepAliveLaunch',
    'New-TtKeepAliveDefinition', 'ConvertFrom-TtIsoDuration', 'ConvertTo-TtScheduledTaskParts',
    'Get-TtCurrentUserId', 'Install-TtKeepAliveTask', 'Register-TtKeepAlive', 'Wait-TtTaskRunning',
    'Unregister-TtKeepAlive', 'Get-TtUserIdFromSid', 'Invoke-TtBootChild'
)

function Get-TtBootChildText {
    $l = foreach ($n in $TtBootChildFunctions) { 'function ' + $n + ' {' + "`n" + (Get-Command -Name $n -CommandType Function).Definition + "`n}" }
    return (($l -join "`n") + "`n")
}

# The admin window's command. Every value in it is checked first: a fixed word, a distro name, a SID, a hex hash, and
# a path quoted as one literal. Modules load only from Windows' own folder, never from the user's Documents.
function Get-TtBootChildCommand([string]$Action, [string]$Name, [string]$Sid, [string]$Path, [string]$Hash) {
    if ($Action -cnotmatch '^(Register|Remove)\z') { throw 'Not a start-at-boot action.' }
    if ($Name -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\z') { throw 'Not a usable distro name.' }
    if ($Sid -cnotmatch '^S-1-[0-9]+(-[0-9]+)+\z') { throw 'Not a Windows account id.' }
    if ($Hash -cnotmatch '^[0-9A-F]{64}\z') { throw 'Not a SHA-256.' }
    if ($Path.Contains('"')) { throw 'The path cannot contain a quote.' }
    $q = "'" + [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($Path) + "'"
    return ('$ErrorActionPreference = ''Stop''; $env:PSModulePath = [IO.Path]::Combine($PSHOME, ''Modules''); ' +
        '$b = [IO.File]::ReadAllBytes(' + $q + '); ' +
        '$h = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace(''-'', ''''); ' +
        'if ($h -cne ''' + $Hash + ''') { exit 20 }; ' +
        '. ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($b))); ' +
        'exit (Invoke-TtBootChild -Action ' + $Action + ' -Distro ''' + $Name + ''' -Sid ' + $Sid + ')')
}

# One UAC prompt for the start-at-boot task. Returns Invoke-TtBootChild's code, -1 when the window did not run, or
# another number when it was closed half way.
function Invoke-TtBootTask([string]$Action, [string]$Name) {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes((Get-TtBootChildText))
    $hash = [BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '')
    $path = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'termtether-boot-' + [guid]::NewGuid().ToString('N') + '.txt')
    $cmd = Get-TtBootChildCommand $Action $Name (Get-TtCurrentSid) $path $hash
    Write-TtSay 'Windows will ask for admin permission (UAC) to change the task that starts your box with Windows. That window does not get your setup ticket.'
    if ($Action -eq 'Register') { Write-TtSay 'It stays open for up to a minute, to check that the box keeps running, and closes by itself.' }
    try {
        [System.IO.File]::WriteAllBytes($path, $bytes)
        $p = Start-Process -FilePath (Get-TtPowerShellExe) -ArgumentList @('-NoProfile', '-Command', ('"' + $cmd + '"')) -Verb RunAs -Wait -PassThru
        if ($null -eq $p.ExitCode) { return -2 }
        return $p.ExitCode
    } catch {
        Write-TtLog ('start at boot: elevation failed: ' + $_.Exception.Message)
        return -1
    } finally { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
}

# When this user's own task for a distro starts: 'boot' or 'logon'. '' when none can be seen: there is none, or an
# admin window made it and Windows does not show it to this process. Another account's task is 'other'.
function Get-TtTaskStart([string]$Name) {
    try {
        $me = Get-TtCurrentSid
        # No task yet is the usual answer on a first install: SilentlyContinue, so the transcript shows no error.
        $t = Get-ScheduledTask -TaskName (Get-TtTaskName $Name $me).Substring((Get-TtTaskFolder).Length) -TaskPath (Get-TtTaskFolder) -ErrorAction SilentlyContinue
    } catch { return '' }
    if (-not $t) { return '' }
    if ((Get-TtTaskSid $t) -ne $me) { return 'other' }
    if ([string]$t.Principal.LogonType -eq 'S4U') { return 'boot' }
    return 'logon'
}

# Does this user's task for the distro start at boot? Task Scheduler decides; state.json only when it shows no task.
function Test-TtAtBoot([string]$Name, $State) {
    $now = Get-TtTaskStart $Name
    if ($now) { return ($now -eq 'boot') }
    return [bool]($State -and $State.distro -eq $Name -and $State.at_boot)
}

# Is this task one that Register-TtKeepAlive made for this user and distro? Our folder, the description it writes,
# and this user as the account it runs as.
function Test-TtOurTask($Task, [string]$Name, [string]$Sid) {
    if ([string]$Task.TaskPath -ne (Get-TtTaskFolder)) { return $false }
    if (-not ([string]$Task.Description).StartsWith("Keeps WSL running for TermTether in '$Name' ", [StringComparison]::Ordinal)) { return $false }
    return [bool]($Sid -and (Get-TtTaskSid $Task) -eq $Sid)
}

# Older releases named the task \TermTether\KeepAlive-<distro>, without the user's SID, and its loop wrote an
# exit file. Those tasks start at logon and were made without admin, so this needs none. Another user's is left alone.
function Test-TtOldTask([string]$Name) {
    $t = Get-ScheduledTask -TaskName ('KeepAlive-' + $Name) -TaskPath (Get-TtTaskFolder) -ErrorAction SilentlyContinue
    return [bool]($t -and (Test-TtOurTask $t $Name (Get-TtCurrentSid)))
}

function Remove-TtOldTask([string]$Name) {
    $leaf = 'KeepAlive-' + $Name
    if (Test-TtOldTask $Name) {
        Stop-ScheduledTask -TaskName $leaf -TaskPath (Get-TtTaskFolder) -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $leaf -TaskPath (Get-TtTaskFolder) -Confirm:$false -ErrorAction Stop
    }
    Remove-Item -LiteralPath (Join-Path (Get-TtStateDir) ('keepalive-' + $Name + '.exit')) -Force -ErrorAction SilentlyContinue
}

# Removes this user's keep-alive task for a distro, under both names. Throws the reason when one is still there.
function Remove-TtKeepAlive([string]$Name, $State) {
    if (Test-TtAtBoot $Name $State) {
        $seen = Get-TtTaskStart $Name
        $code = Invoke-TtBootTask 'Remove' $Name
        if ($code -eq 15) { throw 'it belongs to another Windows account' }
        # A window that was closed half way may have removed it: look, if it could be seen before.
        if ($code -ne 0 -and -not ($seen -and -not (Get-TtTaskStart $Name))) { throw 'it starts with Windows, so removing it needs admin permission' }
    } else { [void](Unregister-TtKeepAlive -Distro $Name -Sid (Get-TtCurrentSid)) }
    Remove-TtOldTask $Name
}

# Did Windows refuse for lack of permission? Not by the message, which is in the language of the PC.
function Test-TtDenied($ErrorRecord) {
    return ([string]$ErrorRecord.CategoryInfo.Category -eq 'PermissionDenied' -or [string]$ErrorRecord.FullyQualifiedErrorId -match '0x80070005' -or $ErrorRecord.Exception -is [System.UnauthorizedAccessException])
}

# Registers the keep-alive task the way the person chose. Returns { AtBoot = what is registered now; Notices }.
# Going to or from start-at-boot needs the admin window. When that window did not finish, what Task Scheduler shows
# decides what is reported. A task that could not be registered is a notice: setup goes on and the box is enrolled.
function Set-TtKeepAlive($Notices, [string]$Distro, [bool]$Want, [bool]$Was, [string]$Base) {
    $list = @($Notices)
    $retry = 'in Windows PowerShell run   & ([scriptblock]::Create((irm https://' + $Base + '/install.ps1))) -Repair -Distro ' + $Distro
    $again = $retry + $(if ($Want) { ' -AtBoot' } else { ' -NoAtBoot' })
    $code = 0
    $why = ''
    if ($Want -or $Was) {
        $code = Invoke-TtBootTask $(if ($Want) { 'Register' } else { 'Remove' }) $Distro
        $why = switch ($code) {
            -1 { 'admin permission was not given' }
            11 { 'it did not keep running after its first start' }
            12 { 'Windows refused it' }
            13 { 'Windows did not remove the task' }
            14 { 'Windows could not look up your account' }
            default { "the admin window stopped with code $code" }
        }
        if ($code -eq 15) {
            $list += [pscustomobject]@{ Class = 'action'; Text = "Another Windows account has the keep-alive task with this box's name ($(Get-TtTaskName $Distro (Get-TtCurrentSid))), so nothing was changed."; Fix = "ask an admin of this PC to check that task in Task Scheduler, then $again" }
            return [pscustomobject]@{ AtBoot = $false; Notices = $list }
        }
        $done = ($code -eq 0 -and $Want)
        if ($done -or ($code -ne 0 -and (Get-TtTaskStart $Distro) -eq 'boot')) {
            if (-not $done) {
                $text = if (-not $Want) { "This box still starts with Windows ($why)." }
                elseif ($Was) { "The task that starts this box with Windows was not renewed ($why). It is still there." }
                else { "This box is set to start with Windows, but setup could not check that it works ($why)." }
                $list += [pscustomobject]@{ Class = 'note'; Text = $text; Fix = $again }
            }
            try { Remove-TtOldTask $Distro } catch { Write-TtLog ('old keep-alive task: ' + $_.Exception.Message) }
            return [pscustomobject]@{ AtBoot = $true; Notices = $list }
        }
    }
    try { $list = Merge-TtKeepAliveNotices $list $Distro }
    catch {
        Write-TtLog ('keep-alive task: ' + $_.Exception.Message)
        # An admin-made task that this process can neither see nor replace: the one it had, or one from a window that
        # was closed half way. After 11 and 12 the window left none, and after -1, 14 and 20 it made none.
        $hidden = @(0, 11, 12) -notcontains $code -and ($Was -or @(-1, 14, 20) -notcontains $code)
        if ($hidden -and (Test-TtDenied $_)) {
            $list += [pscustomobject]@{ Class = 'note'; Text = "The task that starts this box with Windows could not be changed ($why). It is still there."; Fix = $again }
            return [pscustomobject]@{ AtBoot = $true; Notices = $list }
        }
        $then = if (Test-TtOldTask $Distro) { '. The one from an older version is still there.' } else { ', so this box goes offline when no WSL window is open.' }
        $list += [pscustomobject]@{ Class = 'action'; Text = "The keep-alive task could not be set up ($($_.Exception.Message))$then"; Fix = $retry }
        return [pscustomobject]@{ AtBoot = $false; Notices = $list }
    }
    try { Remove-TtOldTask $Distro } catch { Write-TtLog ('old keep-alive task: ' + $_.Exception.Message) }
    if ($Want) { $list += [pscustomobject]@{ Class = 'note'; Text = "This box could not be set to start with Windows ($why), so it starts when you log on. After a restart it is offline until then."; Fix = "to try again, $again" } }
    return [pscustomobject]@{ AtBoot = $false; Notices = $list }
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
        } catch { Write-Verbose ('no CIM (or no such feature): reported as off: ' + $_) }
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
    } catch { Write-Verbose ('a missing resume script is nothing to remove: ' + $_) }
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
    if ($Plan.AtBoot) { $l += "  - set up a task that keeps '$($Plan.Distro)' running from when Windows starts, before anyone logs on (admin prompt). Your signed-in devices can then use it while the PC is locked, and a stolen PC that is turned on starts it too. To undo: run this installer again with -Repair -NoAtBoot" }
    else { $l += "  - set up a task that keeps '$($Plan.Distro)' running while you are logged in" }
    $l += "  - run the TermTether Linux installer in '$($Plan.Distro)' as '$($Plan.User)'; it asks before installing anything"
    return , $l
}

# ---- the flows -----------------------------------------------------------------------------------------
# Who this window runs as: { Name = 'DOMAIN\user'; IsSystem; IsAdmin } (elevated, in the Administrators role).
function Get-TtProcessIdentity {
    $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $admin = (New-Object System.Security.Principal.WindowsPrincipal($id)).IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
    return [pscustomobject]@{ Name = [string]$id.Name; IsSystem = [bool]$id.IsSystem; IsAdmin = [bool]$admin }
}

# The user at the console, from CIM ('' when nobody is, as over RDP). Throws when CIM cannot be read.
function Get-TtConsoleUser {
    return [string](Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop).UserName
}

# The user signed in to THIS window's Windows session, 'DOMAIN\user': the account its desktop (explorer.exe) runs
# as. From the Remote Desktop Services API (wtsapi32), which any process may ask about its own session, elevated or
# not, with no CIM. '' when it cannot be read (the API refused, or Add-Type is not allowed here).
function Get-TtSessionUser {
    try {
        if (-not ('TermTether.TtWts' -as [type])) {
            $src = @(
                '[DllImport("wtsapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
                'public static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int infoClass, out IntPtr buffer, out int bytes);',
                '[DllImport("wtsapi32.dll")]',
                'public static extern void WTSFreeMemory(IntPtr memory);',
                'public static string Query(int infoClass) {',
                '    IntPtr buf; int n;',
                '    if (!WTSQuerySessionInformationW(IntPtr.Zero, -1, infoClass, out buf, out n)) return "";',
                '    try { return Marshal.PtrToStringUni(buf) ?? ""; } finally { WTSFreeMemory(buf); }',
                '}'
            ) -join "`n"
            Add-Type -Namespace TermTether -Name TtWts -ErrorAction Stop -MemberDefinition $src
        }
        # WTSUserName = 5, WTSDomainName = 7; session -1 is WTS_CURRENT_SESSION, this process's own.
        $user = [TermTether.TtWts]::Query(5)
        $domain = [TermTether.TtWts]::Query(7)
        if (-not $user) { return '' }
        if ($domain) { return $domain + '\' + $user }
        return $user
    } catch {
        Write-Verbose ('the session user cannot be read: ' + $_)
        return ''
    }
}

# '' when this window may install, else why not. Everything the install does belongs to the account the window runs
# as (its WSL distro, state, RunOnce resume and keep-alive task), so that has to be the person signed in here.
#   - Never SYSTEM.
#   - Elevated: it must be the signed-in user. The console user from CIM, else (no CIM, or nobody at the console, as
#     over RDP) this session's user. When neither can be read, it refuses rather than guess: an admin window opened
#     with another account would install into that account.
#   - Not elevated: when this session's user can be read and is someone else (a `runas` as another account), it
#     refuses; when it cannot be read, it goes on (an ordinary window is the person's own).
function Test-TtIdentity {
    $me = Get-TtProcessIdentity
    if ($me.IsSystem) { return 'Do not run this as SYSTEM. Run it in a normal PowerShell window as yourself.' }
    $mismatch = { param($who) "This window runs as $($me.Name), but $who is signed in. Run it in a normal (not admin) PowerShell window as $who." }
    if ($me.IsAdmin) {
        $who = ''
        try { $who = Get-TtConsoleUser } catch { Write-Verbose ('no CIM: falling back to the session user: ' + $_) }
        if (-not $who) { $who = Get-TtSessionUser }
        if (-not $who) { return "This is an admin window, and TermTether cannot tell who is signed in to this PC, so it cannot check that this window runs as you. Run it in a normal (not admin) PowerShell window." }
        if ($who -ne $me.Name) { return (& $mismatch $who) }
        return ''
    }
    $who = Get-TtSessionUser
    if ($who -and $who -ne $me.Name) { return (& $mismatch $who) }
    return ''
}

function Invoke-TtPreflight {
    $build = [Environment]::OSVersion.Version.Build
    $arch = -1; $hv = $false; $vf = $false
    try { $cpu = @(Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop)[0]; $arch = [int]$cpu.Architecture; $vf = [bool]$cpu.VirtualizationFirmwareEnabled } catch { Write-Verbose ('no CIM: the processor is reported as unknown: ' + $_) }
    try { $hv = [bool](Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop).HypervisorPresent } catch { Write-Verbose ('no CIM: the hypervisor is reported as unknown: ' + $_) }
    return [pscustomobject]@{ Build = $build; Problems = (Get-TtPreflightProblems $build $arch $hv $vf) }
}

# The id this setup wrote into a distro it created, or '' (not ours, or not readable).
function Get-TtCreatedMarker([string]$Name) {
    $r = Invoke-TtWslCapture $Name 'root' @('cat', $TtCreatedMarkerPath)
    if ($r.ExitCode -ne 0) { return '' }
    return $r.Text.Trim()
}

# An error text on one line, short enough for a message: NULs (wsl.exe writes UTF-16LE) and line breaks go.
function Format-TtErrText($Text) {
    $t = (([string]$Text) -replace '\x00', '' -replace '\s+', ' ').Trim()
    if ($t.Length -gt 300) { $t = $t.Substring(0, 300) + '...' }
    return (Protect-TtText $t)
}

# Lets a freshly booted distro finish its first-boot provisioning (systemd start-up, cloud-init) where those
# exist. Never fails: a wait that times out or errors leaves useradd's own retries and message to say more.
function Wait-TtDistroFirstBoot([string]$Name) {
    $r = Invoke-TtWslCapture $Name 'root' @('sh', '-c', $TtFirstBootScript, 'sh', [string]$TtFirstBootWaitSec) -TimeoutSec (2 * $TtFirstBootWaitSec + 60)
    Write-TtLog ('first-boot wait: exit ' + $r.ExitCode)
}

# Creates the Linux user, after the first-boot wait. A lock or update failure is retried a few times; the last
# failure's exit code and error text go into the message and the log.
function New-TtLinuxUser([string]$Name, [string]$User) {
    Wait-TtDistroFirstBoot $Name
    $try = 0
    while ($true) {
        $try++
        $r = Invoke-TtWslCapture $Name 'root' @($TtUseraddExe, '-m', '-s', '/bin/bash', '-G', 'sudo', $User)
        if ($r.ExitCode -eq 0) { return }
        $err = Format-TtErrText $r.StdErr
        Write-TtLog ("useradd $User exit $($r.ExitCode), try ${try}: $err")
        if ($try -ge $TtUseraddTries -or $TtUseraddRetryCodes -notcontains $r.ExitCode -or $err -match 'execvpe\(') { break }
        Start-Sleep -Seconds (3 * $try)
    }
    $why = "useradd exit $($r.ExitCode)"
    if ($err) { $why += ": $err" }
    throw "Could not create the Linux user $User ($why)."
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
        New-TtLinuxUser $Plan.Distro $u
        Write-TtSay "Choose a password for the Linux user '$u' (needed for sudo inside the distro)."
        $try = 0
        while ($true) {
            $try++
            $code = Invoke-TtWslInteractive @('-d', $Plan.Distro, '-u', 'root', '--exec', 'passwd', $u)
            if ($code -eq 0) { break }
            Write-TtLog "passwd $u exit $code, try $try of $TtPasswdTries"
            if ($try -ge $TtPasswdTries) { throw "No password was set for the Linux user $u (passwd exit $code, $try tries)." }
            Write-TtSay "The password was not set (passwd exit $code; the two entries must match and must not be empty). Try again ($($try + 1) of $TtPasswdTries)." 'Yellow'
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
        Mirrored = $false; EnableSystemd = $false; NeedFeatures = $false; NeedUpdate = $false; AtBoot = $false; CreateId = ''
    }
    $ticket = $Setup.Ticket
    if ($Resumed) {
        $plan.Base = $Resumed.Base; $plan.OwnerHint = $Resumed.OwnerHint; $plan.Handle = $Resumed.Handle
        $plan.Distro = $Resumed.Distro; $plan.User = $Resumed.User; $plan.Fresh = $Resumed.Fresh
        $plan.Mirrored = $Resumed.Mirrored; $plan.EnableSystemd = $Resumed.EnableSystemd; $plan.AtBoot = [bool]$Resumed.AtBoot; $plan.CreateId = $Resumed.CreateId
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

        # Start at boot: needs admin, so it is asked (default No, or Yes when this distro's task already does).
        if ($Opts.AtBoot) { $plan.AtBoot = $true }
        elseif (-not $Opts.NoAtBoot) {
            $plan.AtBoot = Read-TtYesNo 'Start this box when Windows starts, before anyone logs on? Your signed-in devices can then use it while the PC is locked or nobody is logged on. If the PC is stolen and turned on, the box starts too, without your Windows password. Otherwise it is offline after a restart until you log on. This needs admin permission (one more prompt). To undo it, run this installer again with -Repair -NoAtBoot.' (Test-TtAtBoot $plan.Distro (Read-TtState))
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

    $state = [ordered]@{ v = 1; base = $plan.Base; distro = $plan.Distro; user = $plan.User; created_distro = $false; created_marker = ''; systemd_set_by_us = $false; mirrored_set_by_us = $false; at_boot = $false }
    $old = Read-TtState
    if ($old -and $old.distro -eq $plan.Distro) {
        if ($old.created_distro -and $old.created_marker) { $state.created_distro = $true; $state.created_marker = [string]$old.created_marker }
        $state.systemd_set_by_us = [bool]$old.systemd_set_by_us
        $state.mirrored_set_by_us = [bool]$old.mirrored_set_by_us
        $state.at_boot = [bool]$old.at_boot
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
        $notices += [pscustomobject]@{ Class = 'note'; Text = 'WSL uses NAT networking, so devices on your LAN connect through the relay instead of directly.'; Fix = 'mirrored networking: & ([scriptblock]::Create((irm https://' + $plan.Base + '/install.ps1))) -Repair -Distro ' + $plan.Distro + ' -Mirrored' }
    }

    if ((Get-TtPid1 $plan.Distro $plan.User) -ne 'systemd') {
        Write-TtSay "systemd did not start in $($plan.Distro). Run 'wsl --shutdown' in PowerShell and run this setup again. Your setup ticket was not used." 'Red'
        return 1
    }

    $ka = Set-TtKeepAlive $notices $plan.Distro $plan.AtBoot (Test-TtAtBoot $plan.Distro $old) $plan.Base
    $notices = $ka.Notices
    $state.at_boot = $ka.AtBoot
    Save-TtState $state

    $code = Invoke-TtHandoff $plan $ticket $notices
    $ticket = $null
    if ($code -eq 0) { Remove-TtResume; return 0 }
    # The Linux installer writes straight to this window, so its own reason is above; this line says that it ended.
    Write-TtSay "TermTether setup stopped: the Linux installer in '$($plan.Distro)' ended with exit code $code (its messages are above)." 'Red'
    return $code
}

# $Only is -Distro. state.json holds one distro, so its user, domain and systemd flag count only for that one.
# Mirrored networking is one setting for the whole Windows user, so that flag counts for every distro.
function Invoke-TtRepair($Setup, [string]$Only = '') {
    $saved = Read-TtState
    $s = $saved
    if ($Only) {
        if ($Only -notmatch $TtDistroNamePattern) { Write-TtSay 'TermTether does not support this distro name.' 'Red'; return 1 }
        if ($s -and [string]$s.distro -ne $Only) { $s = $null }
    }
    $base = if ($s -and $s.base) { [string]$s.base } else { $Setup.Base }
    if ($base -notmatch $TtBasePattern) { Write-TtSay 'The saved setup state is not valid (relay domain).' 'Red'; return 1 }
    $distro = if ($Only) { $Only } elseif ($s) { [string]$s.distro } else { '' }
    Write-TtSay 'Checking whether WSL is installed...'
    $rows = Read-TtWslList
    $row = @($rows | Where-Object { $_.Name -eq $distro })
    if ($row.Count -eq 0) {
        if ($Only) { Write-TtSay "There is no WSL distro named $Only." 'Red'; return 1 }
        $s = $null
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
    if ($saved -and $saved.mirrored_set_by_us) {
        $p = Get-TtWslConfigPath
        $t = if (Test-Path -LiteralPath $p) { [System.IO.File]::ReadAllText($p) } else { '' }
        if (-not (Test-TtIniMarked $t 'wsl2' 'networkingMode')) { Set-TtMirrored | Out-Null }
    } elseif ($Mirrored) {
        if (Read-TtYesNo 'Use mirrored networking? It changes networking for ALL your WSL distros and restarts WSL.' $false) {
            if ((Set-TtMirrored) -and $saved) { $saved.mirrored_set_by_us = $true; Save-TtState $saved }
            Invoke-TtProcess (Get-TtWslExe) @('--shutdown') | Out-Null
        }
    }
    # Without a switch the task keeps the start it has.
    $was = Test-TtAtBoot $distro $s
    $want = if ($AtBoot) { $true } elseif ($NoAtBoot) { $false } else { $was }
    # -AtBoot skips the install question, so what it means is said here.
    if ($want -and -not $was) { Write-TtSay "$distro will start with Windows. Your signed-in devices can then use it while the PC is locked or nobody is logged on, and a stolen PC that is turned on starts it too. To undo it, run this installer again with -Repair -NoAtBoot." }
    $ka = Set-TtKeepAlive @() $distro $want $was $base
    foreach ($n in @($ka.Notices)) { if ($n.Text) { Write-TtSay $n.Text 'Yellow'; if ($n.Fix) { Write-TtSay ('  ' + $n.Fix) } } }
    if ($s -and $s.distro -eq $distro) { $s | Add-Member -NotePropertyName at_boot -NotePropertyValue $ka.AtBoot -Force; Save-TtState $s }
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

# The distros that have a keep-alive task of ours for this Windows user, under the name with this user's SID or the
# older one without.
function Get-TtOwnTaskDistros {
    $me = Get-TtCurrentSid
    $found = foreach ($t in @(Get-ScheduledTask -TaskPath (Get-TtTaskFolder) -ErrorAction SilentlyContinue)) {
        if ([string]$t.TaskName -notmatch '^KeepAlive-([A-Za-z0-9._-]+)\z') { continue }
        $d = $Matches[1]
        if ($me -and $d.EndsWith('-' + $me, [StringComparison]::Ordinal)) { $d = $d.Substring(0, $d.Length - $me.Length - 1) }
        if ($d -and (Test-TtOurTask $t $d $me)) { $d }
    }
    $found | Select-Object -Unique
}

# -Uninstall without state.json: the Linux installer was run by hand and -Repair added the task, so the task
# is all this script put on the PC. The distro is left alone.
function Invoke-TtUninstallTaskOnly([string[]]$Distros, [string]$Product) {
    $code = 0
    foreach ($d in $Distros) {
        if (-not (Read-TtYesNo "Remove the keep-alive Scheduled Task for ${d}? Its box then goes offline when no WSL window is open." $false)) { $code = 1; continue }
        try { Remove-TtKeepAlive $d $null }
        catch { $code = 1; Write-TtSay "Could not remove the keep-alive Scheduled Task for $d ($($_.Exception.Message)). Remove it in Task Scheduler under \TermTether." 'Yellow'; continue }
        Write-TtSay "Removed the keep-alive Scheduled Task for $d. TermTether inside $d was not changed: to remove it too, run '$Product uninstall' there."
    }
    return $code
}

function Invoke-TtUninstall($Setup) {
    # A pending resume is cancelled first, whatever else is (or is not) recorded: otherwise the next logon
    # would carry on with the saved plan.
    Remove-TtRunOnce
    Remove-Item -LiteralPath (Get-TtResumePath) -Force -ErrorAction SilentlyContinue
    $s = Read-TtState
    if (-not $s -or -not $s.distro) {
        $own = @(Get-TtOwnTaskDistros)
        if ($own.Count -gt 0) { return (Invoke-TtUninstallTaskOnly $own (Get-TtProduct $(if ($Setup) { $Setup.Base } else { $TtDefaultBase }))) }
        Write-TtSay 'No TermTether setup from this script was found on this Windows account (any pending setup after a restart was cancelled).'
        return 1
    }
    if ([string]$s.base -notmatch $TtBasePattern -or [string]$s.distro -notmatch $TtDistroNamePattern) { Write-TtSay 'The saved setup state is not valid.' 'Red'; return 1 }
    $distro = [string]$s.distro; $user = [string]$s.user; $product = Get-TtProduct ([string]$s.base)
    if (-not (Read-TtYesNo "Remove TermTether from $distro and its Windows-side setup?" $false)) { return 1 }

    # A failed removal (access denied, say) is a notice, not a stop: the distro cleanup below still runs.
    $taskFailed = $false
    try { Remove-TtKeepAlive $distro $s }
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
    $left = @(Get-TtOwnTaskDistros)
    if ($left.Count -gt 0) { Write-TtSay "Still there: the keep-alive Scheduled Task for $($left -join ', '). Run -Uninstall again to remove it." 'Yellow' }
    Write-TtSay "Done with $distro. Left in place: the Windows WSL features, the log $(Get-TtLogPath) and the Task Scheduler folder \TermTether."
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
        if ($AtBoot -and $NoAtBoot) { Write-TtSay 'Use -AtBoot or -NoAtBoot, not both.' 'Red'; return 1 }
        $who = Test-TtIdentity
        if ($who) { Write-TtSay $who 'Red'; return 1 }
        if ($Uninstall) { return (Invoke-TtUninstall $envv) }
        $pre = Invoke-TtPreflight
        if ($pre.Problems.Count -gt 0) { foreach ($p in $pre.Problems) { Write-TtSay $p 'Red' }; return 1 }
        if ($envv.Problems.Count -gt 0) { foreach ($p in $envv.Problems) { Write-TtSay $p 'Red' }; return 1 }
        if ($Repair) { return (Invoke-TtRepair $envv $Distro) }
        if ($envv.AskTicket) {
            $envv.Ticket = Read-TtTicketPrompt
            if (-not $envv.Ticket) {
                Write-TtSay 'Setup cancelled: no setup ticket was entered. Nothing was changed.' 'Yellow'
                # After the WSL restart the dashboard line asks again; the reminder line goes on from the saved setup.
                $saved = $false
                try { $saved = Test-Path -LiteralPath (Get-TtResumePath) } catch { $saved = $false }
                if ($saved) { Write-TtSay "Your saved setup is still on this PC. To continue it, paste this line instead:  irm https://$($envv.Base)/install.ps1 | iex" 'Yellow' }
                return 1
            }
        }
        $resumed = $null
        if ($envv.Ticket) {
            # A new command wins over a half-finished earlier one.
            Remove-Item -LiteralPath (Get-TtResumePath) -Force -ErrorAction SilentlyContinue
        } else {
            $resumed = Read-TtResume
            if ($Resume -and -not $resumed) { Write-TtSay 'Nothing to resume.'; return 1 }
        }
        $opts = [pscustomobject]@{ Distro = $Distro; Fresh = [bool]$Fresh; Mirrored = [bool]$Mirrored; NoMirrored = [bool]$NoMirrored; AtBoot = [bool]$AtBoot; NoAtBoot = [bool]$NoAtBoot }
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
