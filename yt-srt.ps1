<#
  Linecue - one script for everything.

    yt-srt.bat setup       one-time: download whisper, a model, ffmpeg, yt-dlp (and bun) into the data folder
                           options: -Model large-v3|large-v3-turbo|medium|small  -Cpu  -Login firefox|file|none
                                    -DryRun (show what it would fetch)  -Force (fetch again)
    yt-srt.bat start       start hidden, supervised
    yt-srt.bat stop        stop server and watchdog
    yt-srt.bat restart     stop, start, wait until it answers
    yt-srt.bat status      running? what address? recent log
    yt-srt.bat logs        tail the logs
    yt-srt.bat run         run in this window (no watchdog, for debugging)
    yt-srt.bat autostart   start at login    (add "off" to undo)
    yt-srt.bat app         put Linecue in the Start menu    (add "off" to undo; install.bat does the same)
                           options: -Open <address>  on another PC: an icon for the Linecue over there
                                    -Start           and open it
    yt-srt.bat update      get the newest release from GitHub    (-DryRun to only look)
    yt-srt.bat rollback    back to the version before the last update

  "open" is what that icon runs: start Linecue if needed, and say where it is.

  "watchdog" is used internally by start; you don't need to call it.
#>

param(
  [Parameter(Position = 0)]
  [ValidateSet('setup','start','stop','restart','status','logs','run','autostart','keepalive','watchdog','refresh','refresh-now','app','open','update','update-now','rollback','help')]
  [string]$Command = 'status',

  [Parameter(Position = 1)]
  [string]$Arg,

  [switch]$Force,

  # setup options
  [switch]$Public,      # use the download-based setup even when a private setup exists
  [switch]$DryRun,      # look up what would be downloaded, change nothing
  [switch]$Cpu,         # skip the GPU (CUDA) whisper build
  [ValidateSet('', 'large-v3', 'large-v3-turbo', 'medium', 'small', 'base')]
  [string]$Model = '',
  [ValidateSet('', 'firefox', 'file', 'none')]
  [string]$Login = '',
  [string]$Only = '',   # just these pieces, separated by commas (the setup page: server\setup.js)
  [switch]$Progress,    # also say what is happening in lines of "@@ {json}", for a program to read

  # app options
  [string]$Open = '',
  [switch]$Start,

  # update options
  [switch]$Get,         # download and check, do not install
  [switch]$Detach
)

$ErrorActionPreference = 'Stop'

# ------------------------------------------------------------------ paths
# $Root = the code (deployed copy, e.g. C:\yt-srt\app).
# $Data = everything else: bin, jobs, run, logs, config.json, secrets.json.
#         YTSRT_DATA env > C:\yt-srt-data (if it exists) > $Root if it has jobs\ (old single-folder
#         layout) > %LOCALAPPDATA%\yt-srt. Same rule as the server.
$Root     = Split-Path -Parent $PSCommandPath
$Data     = if ($env:YTSRT_DATA) { $env:YTSRT_DATA } elseif (Test-Path 'C:\yt-srt-data') { 'C:\yt-srt-data' }
             elseif (Test-Path (Join-Path $Root 'jobs')) { $Root } else { Join-Path $env:LOCALAPPDATA 'yt-srt' }
$env:YTSRT_DATA = $Data          # the server reads the same location
$Cfg      = $null
$CfgFile  = Join-Path $Data 'config.json'
if (Test-Path $CfgFile) { try { $Cfg = Get-Content $CfgFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $Cfg = $null } }
# Defaults and limits come from the table the server uses too.
$Table    = Get-Content (Join-Path $Root 'settings-table.json') -Raw -Encoding UTF8 | ConvertFrom-Json
function CfgDir($name) {
  $v = if ($Cfg) { $Cfg.$name } else { $null }
  if (-not $v -or "$v" -match '[<>|"?*]') { $v = $Table.$name.default }
  if ([IO.Path]::IsPathRooted($v)) { return $v } else { return (Join-Path $Data $v) }
}
# A whole number: environment variable, then config.json, then the default. Out of range = the default.
function CfgInt($name) {
  $t = $Table.$name
  $v = [Environment]::GetEnvironmentVariable($t.env)
  if (-not $v -and $Cfg) { $v = $Cfg.$name }
  $n = 0
  if ([int]::TryParse("$v", [ref]$n) -and $n -ge $t.min -and $n -le $t.max) { return $n }
  [int]$t.default
}
$Bin      = CfgDir 'binDir'
$Logs     = CfgDir 'logsDir'
$Run      = CfgDir 'runDir'
$Server   = Join-Path $Root 'yt-srt-server.js'

# This install's own additions (private\launcher.ps1): may define Find-PrivateBun and Do-PrivateSetup.
$PrivateLauncher = Join-Path $Root 'private\launcher.ps1'
# A fault in it must not stop Linecue: the watchdog runs this same file.
if (Test-Path $PrivateLauncher) {
  try { . $PrivateLauncher } catch { Write-Warning "private\launcher.ps1 was skipped: $($_.Exception.Message)" }
}

# Bun: our own in bin\ first, then one a private launcher knows about, then one on PATH.
function Find-Bun {
  $b = Join-Path $Bin 'bun.exe'
  if (Test-Path $b) { return $b }
  if (Get-Command Find-PrivateBun -ErrorAction SilentlyContinue) {
    try { $p = Find-PrivateBun; if ($p -and (Test-Path $p)) { return $p } } catch {}
  }
  $c = Get-Command bun.exe -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  $b
}
$Bun      = Find-Bun

$Port     = CfgInt 'port'
$TaskName = 'yt-srt keepalive'
$StopFlag = Join-Path $Run  'stop.flag'
# Set by `stop`, cleared by `start`/`restart`. Tells keepalive that being down is
# deliberate, so it doesn't drag the app back up two minutes after you stopped it.
$DownFlag = Join-Path $Run  'down.flag'
$WdPid    = Join-Path $Run  'watchdog.pid'
$SrvJson  = Join-Path $Run  'server.json'
$WdLog    = Join-Path $Logs 'watchdog.log'
$SrvOut   = Join-Path $Logs 'server.log'
$SrvErr   = Join-Path $Logs 'server.err.log'
$AppLog   = Join-Path $Logs 'yt-srt.log'      # written by the server itself (server\log.js)

if ($Command -ne 'app') { New-Item -ItemType Directory -Force -Path $Logs, $Run | Out-Null }

# ----------------------------------------------------------------- output
function Info($m) { Write-Host "  $m" }
function Good($m) { Write-Host "  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  $m" -ForegroundColor Yellow }
function Bad ($m) { Write-Host "  $m" -ForegroundColor Red }
function Tell($fields) {
  if (-not $Progress) { return }
  # ASCII only: the reader need not know this console's code page
  $j = [regex]::Replace(($fields | ConvertTo-Json -Compress), '[^\x00-\x7F]', { param($c) '\u{0:x4}' -f [int][char]$c.Value })
  Write-Host "@@ $j"
}
function Log ($m) {
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
  try { Add-Content -Path $WdLog -Value $line -Encoding utf8 } catch {}
}

# ---------------------------------------------------------------- helpers
# Is this file or folder of ours named in a command line? (Literally: a folder may be called "a [b]".)
function Test-Ours($commandLine) { "$commandLine".IndexOf($Root.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 }

# The watchdogs of this folder: this script, started with "watchdog". Nothing else that mentions the
# folder: that may be a window or a program of the person using this PC. Never this very process
# (restart would kill itself), nor this script doing anything else (setup, start, open): a new
# watchdog stops its rivals, and those are waiting for it.
function Get-Watchdogs {
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" |
    Where-Object { $_.ProcessId -ne $PID -and (Test-Ours $_.CommandLine) -and $_.CommandLine -match '\\yt-srt\.ps1["'']?\s+["'']?watchdog\b' }
}

function Wait-PortFree([int]$p, [int]$seconds = 15) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    $busy = Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue
    if (-not $busy) { return $true }
    Start-Sleep -Milliseconds 400
  }
  $false
}
function Get-Servers {
  Get-CimInstance Win32_Process -Filter "Name='bun.exe'" |
    Where-Object { $_.CommandLine -like '*yt-srt-server.js*' }
}
function Get-Workers {
  Get-CimInstance Win32_Process -Filter "Name='whisper-cli.exe' OR Name='yt-dlp.exe'" |
    Where-Object { Test-Ours $_.CommandLine }
}
function Get-Url {
  if (-not (Test-Path $SrvJson)) { return $null }
  try {
    $j = Get-Content $SrvJson -Raw | ConvertFrom-Json
    $h = if ($j.host -eq '0.0.0.0') { '127.0.0.1' } else { $j.host }   # "every address" is not one Windows can connect to
    "http://$($h):$($j.port)"
  } catch { $null }
}
function Get-Health {
  $u = Get-Url; if (-not $u) { return $null }
  try { Invoke-RestMethod "$u/healthz" -TimeoutSec 5 } catch { $null }
}

# Three-way, for the watchdog. "unknown" means the server hasn't published its address
# yet (or something wiped run\server.json) - that is NOT evidence of a sick server, and
# counting it as one makes the watchdog kill perfectly healthy processes.
function Probe-Health {
  $u = Get-Url
  if (-not $u) { return 'unknown' }
  try {
    $r = Invoke-RestMethod "$u/healthz" -TimeoutSec 6
    if ($r.ok) { return 'ok' } else { return 'bad' }
  } catch { return 'bad' }
}
function Kill-All {
  $n = 0
  foreach ($p in @(Get-Watchdogs) + @(Get-Servers) + @(Get-Workers)) {
    try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; $n++ } catch {}
  }
  $n
}

# ================================================================== SETUP
# "setup" runs the private setup when private\launcher.ps1 provides one (use -Public to skip it),
# otherwise the public one below: it downloads what Linecue needs into the data folder.
#   bun       oven-sh/bun latest release           (only if no bun.exe is found; the build that also runs on older processors)
#   yt-dlp    yt-dlp/yt-dlp latest release         -> bin\yt-dlp.exe
#   ffmpeg    BtbN/FFmpeg-Builds, LGPL build       -> bin\ffmpeg\  (only if not on PATH)
#   whisper   ggml-org/whisper.cpp latest release  -> bin\whisper-gpu\ (CUDA, if Get-Card finds a card it can use) + bin\whisper-cpu\
#   model     huggingface.co/ggerganov/whisper.cpp -> models\ggml-<name>.bin
# Each piece is skipped when already there (-Force fetches it again). GitHub assets are checked
# against the SHA-256 GitHub publishes for them, models against the one Hugging Face reports.
# Downloads go through curl.exe (built into Windows 10+), which resumes a broken download.
$UA = 'yt-srt-setup'
$ModelChoices = [ordered]@{
  'large-v3'       = 'most accurate; needs a GPU to be quick (about 3.1 GB)'
  'large-v3-turbo' = 'nearly as accurate, several times faster (about 1.6 GB)'
  'medium'         = 'middle ground (about 1.5 GB)'
  'small'          = 'for computers without a GPU (about 0.5 GB)'
  'base'           = 'for old computers; many more mistakes (about 0.15 GB)'
}
$script:SetupFailed = $false

function Get-Release($repo, $tag) {
  $u = if ($tag) { "https://api.github.com/repos/$repo/releases/tags/$tag" } else { "https://api.github.com/repos/$repo/releases/latest" }
  try { Invoke-RestMethod $u -Headers @{ 'User-Agent' = $UA } -TimeoutSec 30 }
  catch { Bad ("could not read {0} releases: {1}" -f $repo, $_.Exception.Message); $null }
}
# A list of releases, newest first (whisper.cpp attaches its Windows builds to b#### pre-releases).
function Get-Releases($repo) {
  try { Invoke-RestMethod "https://api.github.com/repos/$repo/releases?per_page=15" -Headers @{ 'User-Agent' = $UA } -TimeoutSec 30 }
  catch { Bad ("could not read {0} releases: {1}" -f $repo, $_.Exception.Message); $null }
}
# $rel may be one release or a list; takes the first (newest) release that has a matching asset.
function Pick-Asset($rel, $pattern) {
  if (-not $rel) { return $null }
  $a = $null
  foreach ($r in @($rel)) {
    $a = $r.assets | Where-Object { $_.name -match $pattern } | Select-Object -First 1
    if ($a) { $rel = $r; break }
  }
  if (-not $a) { return $null }
  $sha = if ($a.digest -match '^sha256:([0-9a-fA-F]{64})$') { $Matches[1] } else { $null }
  [pscustomobject]@{ name = $a.name; size = [int64]$a.size; url = $a.browser_download_url; sha256 = $sha; tag = $rel.tag_name }
}
function Model-Asset($name) {
  $file = "ggml-$name.bin"
  $url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$file"
  $sha = $null; $size = 0
  $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
  if ($curl) {
    # the first response (a redirect to the CDN) carries the file's SHA-256 and size
    $h = & $curl.Source -sI -A $UA --max-time 30 $url
    foreach ($line in $h) {
      if ($line -match '^x-linked-etag:\s*"?([0-9a-f]{64})"?') { $sha = $Matches[1] }
      if ($line -match '^x-linked-size:\s*(\d+)') { $size = [int64]$Matches[1] }
    }
  }
  [pscustomobject]@{ name = $file; size = $size; url = $url; sha256 = $sha; tag = 'main' }
}
function Fmt-Size($bytes) {
  if (-not $bytes) { return 'size unknown' }
  if ($bytes -ge 1GB) { '{0:N1} GB' -f ($bytes / 1GB) } else { '{0:N0} MB' -f ($bytes / 1MB) }
}

function Get-Download($asset, $dest) {
  $part = "$dest.part"
  Tell @{ step = $script:Step; state = 'start'; size = $asset.size; part = $part }
  $quiet = @(if ($Progress) { '-sS' })
  $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
  # all of it is there already (stopped while it was being checked): asking for more would be an error
  $at = if (Test-Path $part) { (Get-Item $part).Length } else { -1 }
  if ($asset.size -and $at -gt $asset.size) { Remove-Item $part -Force }
  if ($asset.size -and $at -eq $asset.size) { }
  elseif ($curl) {
    & $curl.Source @quiet -L --fail --retry 3 -C - -A $UA -o $part $asset.url
    if ($LASTEXITCODE -ne 0) { Bad ("download failed (curl {0}): {1}" -f $LASTEXITCODE, $asset.url); return $false }
  } else {
    $old = $ProgressPreference; $ProgressPreference = 'SilentlyContinue'
    try { Invoke-WebRequest $asset.url -OutFile $part -UseBasicParsing -Headers @{ 'User-Agent' = $UA } }
    catch { Bad ("download failed: {0} - {1}" -f $asset.url, $_.Exception.Message); return $false }
    finally { $ProgressPreference = $old }
  }
  if ($asset.sha256) {
    $h = (Get-FileHash $part -Algorithm SHA256).Hash.ToLower()
    if ($h -ne $asset.sha256.ToLower()) {
      Bad ("{0}: checksum does not match - download deleted" -f $asset.name)
      Remove-Item $part -Force; return $false
    }
  } else { Warn ("{0}: no published checksum, not verified" -f $asset.name) }
  Move-Item $part $dest -Force
  $true
}

# Download a zip, find $anchor inside it, and copy either $files or the anchor's whole folder to $destDir.
function Install-Zip($asset, $destDir, $anchor, [string[]]$files) {
  # named after the content, so that a stopped download goes on where it was; unpacked afresh
  $id = if ($asset.sha256) { $asset.sha256.Substring(0, 16) } else { [guid]::NewGuid().ToString('N').Substring(0, 16) }
  $tmp = Join-Path $Run "setup-$id"
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $done = $false
  try {
    $zip = Join-Path $tmp $asset.name
    if (-not (Get-Download $asset $zip)) { return $false }
    $done = $true
    $x = Join-Path $tmp 'x'
    Remove-Item $x -Recurse -Force -ErrorAction SilentlyContinue
    Expand-Archive -LiteralPath $zip -DestinationPath $x -Force
    $hit = Get-ChildItem $x -Recurse -Filter $anchor | Select-Object -First 1
    if (-not $hit) { Bad ("{0} not found inside {1}" -f $anchor, $asset.name); return $false }
    New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    if ($files) { foreach ($f in $files) { Copy-Item (Join-Path $hit.DirectoryName $f) $destDir -Force } }
    else { Copy-Item (Join-Path $hit.DirectoryName '*') $destDir -Recurse -Force }
    $true
  } finally { if ($done -or -not (Get-ChildItem $tmp)) { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue } }
}

function Wanted($label) { -not $Only -or ($Only -split ',') -contains $label }

# One setup step: skip if present, else look up the download, show it, and (unless -DryRun) install it.
function Setup-Step($label, [bool]$have, [scriptblock]$find, [scriptblock]$install) {
  if (-not (Wanted $label)) { return }
  $l = '{0,-14}' -f $label
  $script:Step = $label
  if ($have -and -not $Force) { Good "$l already there"; Tell @{ step = $label; state = 'done' }; return }
  $a = & $find
  if (-not $a) { Bad "$l no matching download found"; Tell @{ step = $label; state = 'failed' }; $script:SetupFailed = $true; return }
  $v = if ($a.sha256) { 'sha256 published' } else { 'no checksum' }
  Info ("{0} {1}  [{2}, {3}, {4}]" -f $l, $a.name, $a.tag, (Fmt-Size $a.size), $v)
  if ($DryRun) { return }
  if (& $install $a) { Good "$l installed"; Tell @{ step = $label; state = 'done' } }
  else { Tell @{ step = $label; state = 'failed' }; $script:SetupFailed = $true }
}

function Ask-Choice($question, [string[]]$options, [string[]]$notes, [int]$default) {
  Write-Host ''
  Info $question
  for ($k = 0; $k -lt $options.Count; $k++) {
    $mark = if ($k -eq $default) { '*' } else { ' ' }
    Info ("  {0} {1}) {2,-16} {3}" -f $mark, ($k + 1), $options[$k], $notes[$k])
  }
  $r = Read-Host ("  Choose 1-{0} (Enter = {1})" -f $options.Count, ($default + 1))
  $n = 0
  if ([int]::TryParse($r, [ref]$n) -and $n -ge 1 -and $n -le $options.Count) { return $options[$n - 1] }
  $options[$default]
}

# Save one setting. Like the Settings page: the old file goes to backups\, and the new one is
# written beside it first, so a crash never leaves half a config.json. False = not saved.
function Set-ConfigValue($key, $value) {
  $obj = [pscustomobject]@{}
  $had = Test-Path $CfgFile
  if ($had) {
    try { $obj = Get-Content $CfgFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $obj = $null }
    if ($obj -isnot [pscustomobject]) { Bad "config.json can't be read, so nothing was saved. Repair it first: $CfgFile"; return $false }
    $bak = Join-Path $Data 'backups'
    New-Item -ItemType Directory -Force -Path $bak | Out-Null
    Copy-Item $CfgFile (Join-Path $bak ('config-' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ss-fffZ') + '.json'))
  }
  $obj | Add-Member -NotePropertyName $key -NotePropertyValue $value -Force
  $tmp = "$CfgFile.$PID.tmp"
  try {
    [IO.File]::WriteAllText($tmp, ($obj | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding $false))
    if ($had) { [IO.File]::Replace($tmp, $CfgFile, [NullString]::Value) } else { [IO.File]::Move($tmp, $CfgFile) }
  } finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
  $true
}

# Windows on ARM? Asked of Windows itself: in an x64 console there, the environment says AMD64.
function Test-Arm {
  if ($env:YTSRT_ARCH) { return $env:YTSRT_ARCH -eq 'ARM64' }
  try { (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').PROCESSOR_ARCHITECTURE -eq 'ARM64' } catch { $false }
}
# The NVIDIA card and whether the CUDA 12 build can use it. The same rule as readCards in server\hardware.js.
function Get-Card {
  $smi = @($env:YTSRT_SMI, "$env:SystemRoot\System32\nvidia-smi.exe", "$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe") |
    Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  if (-not $smi) { $smi = (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue).Source }
  if (-not $smi) { return $null }
  foreach ($also in ',compute_cap', '') {                # an old driver does not know compute_cap
    $said = try { & $smi "--query-gpu=name,memory.total,driver_version$also" '--format=csv,noheader,nounits' } catch { $null }
    $cards = foreach ($l in @($said)) {
      if ("$l".Trim() -match '^(.+?),\s*(\d+),\s*(\d+)\.[\d.]+(?:,\s*(\d+)\.\d+)?$') {
        $why = if ($Matches[4] -and [int]$Matches[4] -lt 5) { 'old' } elseif ([int]$Matches[2] -lt 1900) { 'memory' } elseif ([int]$Matches[3] -lt 528) { 'driver' } else { '' }
        [pscustomobject]@{ name = $Matches[1]; mb = [int]$Matches[2]; why = $why }
      }
    }
    if ($cards) { return $cards | Sort-Object @{ e = { [bool]$_.why } }, @{ e = 'mb'; Descending = $true } | Select-Object -First 1 }
  }
  $null
}

function Do-PublicSetup {
  if ($DryRun) { Run-PublicSetup; return }
  # one at a time: a second one would write to the same half-finished downloads
  $one = New-Object System.Threading.Mutex($false, 'Local\yt-srt-setup')
  $mine = try { $one.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $true }
  if (-not $mine) { Bad 'setup is already running; try again when it is done'; $script:SetupFailed = $true; return }
  try { Run-PublicSetup } finally { $one.ReleaseMutex(); $one.Dispose() }
}
function Run-PublicSetup {
  Write-Host ''
  Info "Setting up Linecue in $Data"
  if ($DryRun) { Warn 'dry run: looks up the downloads, changes nothing' }
  $ModelsDir = CfgDir 'modelsDir'
  if (-not $DryRun) { New-Item -ItemType Directory -Force -Path $Bin, $ModelsDir | Out-Null }

  if (-not [Environment]::Is64BitOperatingSystem) { Bad 'Linecue needs a 64-bit Windows, and this one is 32-bit'; $script:SetupFailed = $true; return }
  $arm = Test-Arm
  $card = if (-not $Cpu -and -not $arm) { Get-Card }
  $hasGpu = [bool]($card -and -not $card.why)
  Info ("GPU (NVIDIA)   {0}" -f $(if ($Cpu) { 'skipped (-Cpu)' } elseif ($hasGpu) { "$($card.name), $($card.mb) MB - will use the CUDA build" }
    elseif ($card) { "$($card.name) - CPU only: " + @{ old = 'the card is too old for CUDA 12'; memory = 'less than 2 GB of graphics memory'; driver = 'its driver is too old. Update it from nvidia.com and run setup again' }[$card.why] }
    else { 'none that can be used - CPU only' }))
  Write-Host ''

  Setup-Step 'bun' (Test-Path $Bun) { Pick-Asset (Get-Release 'oven-sh/bun') $(if ($arm) { '^bun-windows-aarch64\.zip$' } else { '^bun-windows-x64-baseline\.zip$' }) } {
    param($a)
    $ok = Install-Zip $a $Bin 'bun.exe' @('bun.exe')
    if ($ok) { $script:Bun = Join-Path $Bin 'bun.exe' }
    $ok
  }

  $ytdlp = Join-Path $Bin 'yt-dlp.exe'
  Setup-Step 'yt-dlp' (Test-Path $ytdlp) { Pick-Asset (Get-Release 'yt-dlp/yt-dlp') $(if ($arm) { '^yt-dlp_arm64\.exe$' } else { '^yt-dlp\.exe$' }) } {
    param($a); Get-Download $a $ytdlp
  }

  $ffDir = Join-Path $Bin 'ffmpeg'
  $ffHave = ((Test-Path (Join-Path $ffDir 'ffmpeg.exe')) -and (Test-Path (Join-Path $ffDir 'ffprobe.exe'))) -or
            ((Get-Command ffmpeg.exe -ErrorAction SilentlyContinue) -and (Get-Command ffprobe.exe -ErrorAction SilentlyContinue))
  Setup-Step 'ffmpeg' $ffHave { Pick-Asset (Get-Release 'BtbN/FFmpeg-Builds' 'latest') $(if ($arm) { '^ffmpeg-master-latest-winarm64-lgpl\.zip$' } else { '^ffmpeg-master-latest-win64-lgpl\.zip$' }) } {
    param($a); Install-Zip $a $ffDir 'ffmpeg.exe' @('ffmpeg.exe', 'ffprobe.exe')
  }

  $getW = { if (-not $script:wrelCache) { $script:wrelCache = Get-Releases 'ggml-org/whisper.cpp' }; $script:wrelCache }
  if ($hasGpu) {
    $gpuDir = Join-Path $Bin 'whisper-gpu'
    Setup-Step 'whisper GPU' (Test-Path (Join-Path $gpuDir 'whisper-cli.exe')) { Pick-Asset (& $getW) '^whisper-(cublas-12[\d.]*-bin|bin-win-cuda-12[\d.]*)-x64\.zip$' } {
      param($a)
      $ok = Install-Zip $a $gpuDir 'whisper-cli.exe'
      if ($ok -and -not (Get-ChildItem $gpuDir -Filter 'cublas64_*.dll' -ErrorAction SilentlyContinue)) {
        Warn 'whisper GPU    the CUDA runtime DLLs were not in the zip; install the NVIDIA CUDA 12 runtime, or Linecue falls back to CPU'
      }
      $ok
    }
  }
  $cpuDir = Join-Path $Bin 'whisper-cpu'
  Setup-Step 'whisper CPU' (Test-Path (Join-Path $cpuDir 'whisper-cli.exe')) { Pick-Asset (& $getW) $(if ($arm) { '^whisper-bin-win-cpu-arm64\.zip$' } else { '^whisper-bin-x64\.zip$' }) } {
    param($a); Install-Zip $a $cpuDir 'whisper-cli.exe'
  }

  # model: -Model, or ask; skipped when the models folder already has one (unless -Model/-Force)
  $haveModels = @(Get-ChildItem $ModelsDir -Filter 'ggml-*.bin' -ErrorAction SilentlyContinue)
  $m = $Model
  if (-not $m -and (Wanted 'model') -and ($haveModels.Count -eq 0 -or $Force)) {
    $names = [string[]]$ModelChoices.Keys
    $def = if (-not $hasGpu) { 3 } elseif ($card.mb -ge 5500) { 0 } elseif ($card.mb -ge 3500) { 1 } else { 3 }      # as advise() in server\hardware.js
    $m = if ($DryRun) { $names[$def] } else { Ask-Choice 'Which Whisper model?' $names ([string[]]$ModelChoices.Values) $def }
  }
  if ($m) {
    $dest = Join-Path $ModelsDir "ggml-$m.bin"
    Setup-Step "model" (Test-Path $dest) { Model-Asset $m } { param($a); Get-Download $a $dest }
  } elseif (Wanted 'model') {
    Good ('{0,-14} already there ({1})' -f 'model', (($haveModels | ForEach-Object { $_.Name }) -join ', '))
  }

  # YouTube login: asks if config.json has none (or -Login given)
  $cur = if ($Cfg) { $Cfg.cookieBrowser } else { $null }
  $lg = $Login
  if (-not $lg -and (Wanted 'login') -and (-not $cur -or $Force)) {
    $opts = [string[]]@('firefox', 'file', 'none')
    $notes = [string[]]@('you are signed in to YouTube in Firefox',
                         ('a cookies.txt you export yourself, saved as ' + (Join-Path $Data 'cookies.txt')),
                         'no login (YouTube may ask "confirm you are not a bot")')
    $lg = if ($DryRun) { 'none' } else { Ask-Choice 'How should Linecue sign in to YouTube? (Edge/Chrome cookies are locked by Windows)' $opts $notes 0 }
  }
  if ($lg) {
    if ($DryRun) { Info ('{0,-14} would set cookieBrowser = {1} in {2}' -f 'login', $lg, $CfgFile) }
    elseif (Set-ConfigValue 'cookieBrowser' $lg) { Good ('{0,-14} {1} (saved in config.json; change it any time on the Settings page)' -f 'login', $lg) }
    else { $script:SetupFailed = $true }
  } elseif (Wanted 'login') { Good ('{0,-14} {1} (from config.json)' -f 'login', $cur) }

  if (-not $script:SetupFailed -and -not $DryRun) {
    # half of something that is not wanted any more (another model, an older release)
    Get-ChildItem $Run -Directory -Filter 'setup-*' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    foreach ($n in $ModelChoices.Keys) { Remove-Item (Join-Path $ModelsDir "ggml-$n.bin.part") -Force -ErrorAction SilentlyContinue }
  }
  Write-Host ''
  if ($script:SetupFailed) { Bad 'Some steps failed. Run setup again: finished pieces are skipped and downloads resume.' }
  elseif ($DryRun) { Info 'Dry run done. Run without -DryRun to download.' }
  elseif (-not $Only) { Info 'Done. Now:  yt-srt.bat start' }
  Write-Host ''
}

function Do-Setup {
  if (-not $Public -and (Get-Command Do-PrivateSetup -ErrorAction SilentlyContinue)) {
    Info '(private setup from private\launcher.ps1; add -Public for the download-based one)'
    Do-PrivateSetup
  } else { Do-PublicSetup }
  if ($script:SetupFailed) { exit 1 }
}

# ================================================================== START
function Do-Start {
  if (Get-Watchdogs) { Warn 'already running (use restart)'; return }
  if (-not (Test-Path $Bun))    { Bad "bun.exe not found at $Bun"; return }
  if (-not (Test-Path $Server)) { Bad 'yt-srt-server.js missing'; return }
  if (-not (Test-Path (Join-Path $Bin 'yt-dlp.exe'))) { Warn 'not set up yet - open Linecue to finish, or run: yt-srt.bat setup' }

  Remove-Item $StopFlag, $DownFlag -Force -ErrorAction SilentlyContinue

  # WScript.Shell.Run with window style 0 = genuinely hidden, no flash,
  # and detached so it survives this process exiting.
  $cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" watchdog' -f $PSCommandPath
  (New-Object -ComObject WScript.Shell).Run($cmd, 0, $false) | Out-Null

  Write-Host ''
  Info 'starting...'
  $u = Wait-Healthy 45
  if ($u) { Good "up at $u" } else { Warn 'not answering yet - check: yt-srt.bat logs' }
  Write-Host ''
}

function Wait-Healthy([int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    $h = Get-Health
    if ($h -and $h.ok) { return Get-Url }
    Start-Sleep -Milliseconds 700
  }
  $null
}

# =================================================================== OPEN
# Run by the Start menu icon (launcher\yt-srt.cs). Also for someone who has nothing yet: gets Bun,
# which the server runs on; the server's own setup page gets the rest.
function Do-Open {
  if (-not (Test-Path $Bun)) {
    $script:Only = 'bun'
    Do-PublicSetup
    if (-not (Test-Path $Bun)) { exit 1 }
  }
  Tell @{ step = 'server'; state = 'start' }
  $deadline = (Get-Date).AddSeconds(60); $tried = $false
  while ((Get-Date) -lt $deadline) {
    $h = Get-Health
    if ($h -and $h.ok) { Tell @{ url = (Get-Url) }; Good "up at $(Get-Url)"; return }
    if (-not $tried -and -not (Get-Watchdogs)) { $tried = $true; Do-Start } else { Start-Sleep -Milliseconds 500 }
  }
  if (Test-Path $SrvErr) { Get-Content $SrvErr -Tail 5 -Encoding UTF8 | ForEach-Object { Write-Host $_ } }
  Bad 'Linecue is not answering'
  exit 1
}

# ==================================================================== APP
# The Start menu icon: a small program built here from launcher\yt-srt.cs with the compiler that is
# part of Windows, and a shortcut to it. Per user; nothing needs an administrator.
$IconNames = 'Linecue.lnk', 'Linecue app.lnk', 'yt-srt.lnk', 'yt-srt app.lnk'      # yt-srt: its name until 2026-12
function Remove-Icons($menu, $exe, $names) {
  $shell = New-Object -ComObject WScript.Shell
  foreach ($f in $names) {
    $l = Join-Path $menu $f
    if ((Test-Path $l) -and $shell.CreateShortcut($l).TargetPath -eq $exe) { Remove-Item $l -Force }
  }
}
function Do-App([string]$mode) {
  $dir = Join-Path $env:LOCALAPPDATA 'yt-srt\launcher'
  $exe = Join-Path $dir 'yt-srt.exe'
  $shell = New-Object -ComObject WScript.Shell
  $menu = [Environment]::GetFolderPath('Programs')
  # Edge names its own icon for an installed page Linecue too: leave that one alone.
  $lnk = Join-Path $menu 'Linecue.lnk'
  if ((Test-Path $lnk) -and $shell.CreateShortcut($lnk).TargetPath -ne $exe) { $lnk = Join-Path $menu 'Linecue app.lnk' }

  if ($mode -eq 'off') {
    Remove-Icons $menu $exe $IconNames
    Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
    Good 'removed from the Start menu (Linecue itself and its data stay)'
    return
  }

  if ($Open) {
    $at = if ($Open -match '^https?://') { $Open } else { "http://$Open" }
    $uri = $null
    if (-not [Uri]::TryCreate($at, [UriKind]::Absolute, [ref]$uri) -or -not $uri.Host) { Bad "not an address: $Open"; exit 1 }
    $arguments = '--open "{0}"' -f $uri.GetLeftPart([UriPartial]::Authority)
  } else {
    if ($Root -match '\\Temp\\.*\.zip') { Bad 'Take the files out of the zip first (right-click it, Extract All), then run install.bat there.'; exit 1 }
    $arguments = '--app "{0}" "{1}"' -f $Root.TrimEnd('\'), $Data.TrimEnd('\')
  }

  $net = Join-Path $env:WINDIR 'Microsoft.NET'
  $csc = 'Framework64', 'Framework' | ForEach-Object { Join-Path $net "$_\v4.0.30319\csc.exe" } | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $csc) { Bad 'the C# compiler of Windows (.NET Framework 4) was not found'; exit 1 }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $new = Join-Path $dir ('new-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.exe')
  $src = Join-Path $Root 'launcher'
  $out = & $csc /nologo /target:winexe /optimize+ /codepage:65001 "/win32icon:$src\yt-srt.ico" "/out:$new" `
           /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "$src\yt-srt.cs"
  if ($LASTEXITCODE -ne 0) { $out | ForEach-Object { Info $_ }; Bad 'could not build the launcher'; exit 1 }
  Remove-Item (Join-Path $dir 'old-*.exe') -Force -ErrorAction SilentlyContinue
  # one that is open right now can be renamed, though not replaced
  if (Test-Path $exe) { Move-Item $exe (Join-Path $dir ('old-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.exe')) -Force }
  Move-Item $new $exe
  Remove-Item (Join-Path $dir 'old-*.exe') -Force -ErrorAction SilentlyContinue

  $s = $shell.CreateShortcut($lnk)
  $s.TargetPath = $exe; $s.Arguments = $arguments; $s.WorkingDirectory = $dir
  $s.IconLocation = "$exe,0"; $s.Description = 'Videos to subtitles'
  $s.Save()
  Remove-Icons $menu $exe ($IconNames -like 'yt-srt*')
  Good "in the Start menu: $([IO.Path]::GetFileNameWithoutExtension($lnk))"
  Tell @{ app = $true }
  if ($Start) { Start-Process $lnk }
}

# =================================================================== STOP
function Do-Stop([switch]$Quiet) {
  $running = @(Get-Servers)
  $h = Get-Health
  if ($h -and $h.jobs.running -gt 0 -and -not $Quiet) {
    Warn "$($h.jobs.running) job(s) transcribing - they will be interrupted"
  }

  Set-Content -Path $StopFlag -Value 'stop' -Encoding ascii
  Set-Content -Path $DownFlag -Value 'stopped deliberately' -Encoding ascii
  for ($i = 0; $i -lt 10 -and (Get-Watchdogs); $i++) { Start-Sleep -Milliseconds 400 }
  $n = Kill-All

  Remove-Item $StopFlag, $WdPid, $SrvJson, (Join-Path $Run 'server.pid') `
              -Force -ErrorAction SilentlyContinue
  # NB: $DownFlag is deliberately left in place - see its definition.
  if (-not $Quiet) {
    Write-Host ''
    if ($n -or $running) { Good "stopped ($n process(es))" } else { Info 'was not running' }
    # Verify rather than assume - a supervisor we failed to match would still hold this.
    $held = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
    if ($held) {
      Bad "port $Port is STILL held by pid $($held[0].OwningProcess)"
      $op = Get-CimInstance Win32_Process -Filter "ProcessId=$($held[0].OwningProcess)" -ErrorAction SilentlyContinue
      if ($op) { Info "  that process is: $($op.Name)" ; Info "  $($op.CommandLine)" }
      Info "kill it with:  Stop-Process -Id $($held[0].OwningProcess) -Force"
    }
    Write-Host ''
  }
}

# ================================================================ RESTART
function Do-Restart {
  Write-Host ''
  Info 'restarting Linecue'
  Do-Stop -Quiet
  Start-Sleep -Milliseconds 600
  Remove-Item $StopFlag, $DownFlag -Force -ErrorAction SilentlyContinue

  # A lingering listener means the old server is still holding the port; starting
  # now just produces EADDRINUSE and a crash loop.
  if (-not (Wait-PortFree $Port 15)) {
    Bad "port $Port is still in use - something else is holding it"
    Info "find it with:  Get-NetTCPConnection -State Listen -LocalPort $Port"
    Write-Host ''
    return
  }

  $cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" watchdog' -f $PSCommandPath
  (New-Object -ComObject WScript.Shell).Run($cmd, 0, $false) | Out-Null

  $u = Wait-Healthy 45
  if ($u) {
    $h = Get-Health
    Good "up at $u"
    Info  "$($h.jobs.total) job(s) restored"
  } else {
    Bad 'did not come back - last lines:'
    if (Test-Path $SrvErr) { Get-Content $SrvErr -Tail 8 -Encoding UTF8 | ForEach-Object { Write-Host "    $_" } }
    if (Test-Path $WdLog)  { Get-Content $WdLog  -Tail 5 | ForEach-Object { Write-Host "    $_" } }
  }
  Write-Host ''
}

# ================================================================= STATUS
function Do-Status {
  $wd = @(Get-Watchdogs); $sv = @(Get-Servers)
  Write-Host ''
  Info ('watchdog : ' + $(if ($wd) { "running (pid $($wd[0].ProcessId))" } else { 'not running' }))
  Info ('server   : ' + $(if ($sv) { "running (pid $($sv[0].ProcessId))" } else { 'not running' }))
  $u = Get-Url
  if ($u) {
    Info "address  : $u"
    $h = Get-Health
    if ($h) { Good "health   : ok, up $($h.uptimeSec)s, $($h.jobs.running) running, $($h.jobs.queued) queued" }
    else    { Bad  'health   : NOT ANSWERING' }
  } else { Info 'address  : unknown' }

  $task = Get-KeepaliveTask
  if ($task) {
    $st = (Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue)
    Good ("keepalive: registered ({0}); next run {1}" -f $task.State, $st.NextRunTime)
  } else {
    Warn 'keepalive: not registered - run:  yt-srt.bat autostart'
  }
  if (Test-Path $DownFlag) { Warn 'stopped deliberately - keepalive will not restart it until you start it' }

  if (Test-Path $WdLog) {
    Write-Host ''
    Info '--- watchdog log ---'
    Get-Content $WdLog -Tail 10 | ForEach-Object { Write-Host "    $_" }
  }
  Write-Host ''
}

# =================================================================== LOGS
function Do-Logs {
  foreach ($f in @(@{n='watchdog'; p=$WdLog}, @{n='server'; p=$AppLog}, @{n='server errors'; p=$SrvErr})) {
    Write-Host ''
    Info "--- $($f.n) ---"
    if (Test-Path $f.p) { Get-Content $f.p -Tail 20 -Encoding UTF8 | ForEach-Object { Write-Host "    $_" } }
    else { Write-Host '    (empty)' }
  }
  Write-Host ''
}

# ==================================================================== RUN
function Do-Run {
  if (-not (Test-Path $Bun)) { Bad "bun.exe not found at $Bun"; return }
  Write-Host ''
  Info 'foreground mode - Ctrl+C to quit, no watchdog'
  Write-Host ''
  & $Bun run $Server
}

# ============================================================== KEEPALIVE
# Run by the scheduled task every few minutes. Cheap and silent when all is well;
# this is the thing that brings the *watchdog* back, since the watchdog can only
# bring the server back.
function Do-Keepalive {
  if (Test-Path $DownFlag) { return }            # stopped on purpose - leave it alone
  if (Test-Swapping) { return }                  # being updated
  if ((Probe-Health) -eq 'ok') { return }        # healthy - nothing to do
  if (Get-Watchdogs) { return }                  # a supervisor exists, give it time

  Log 'keepalive: nothing is running - starting'
  Remove-Item $StopFlag -Force -ErrorAction SilentlyContinue
  $cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" watchdog' -f $PSCommandPath
  try { (New-Object -ComObject WScript.Shell).Run($cmd, 0, $false) | Out-Null }
  catch { Log "keepalive: could not start - $($_.Exception.Message)" }
}

# ================================================================ REFRESH
# Used by the server (server\watchdog.js) when this file is newer than the watchdog that is
# running. A program the server starts may be stopped together with it, so `refresh` only
# starts `refresh-now`, which is on its own. The server goes first: if this were cut short
# there, the old watchdog would simply bring the server back. No down.flag is set, so after
# that the keepalive task is still there to help.
function Do-Refresh {
  $cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" refresh-now' -f $PSCommandPath
  (New-Object -ComObject WScript.Shell).Run($cmd, 0, $false) | Out-Null
}
function Do-RefreshNow {
  Log 'replacing the watchdog with the updated one'
  Start-Sleep -Seconds 1
  $old = @(Get-Watchdogs)
  $srv = if (Test-Path $SrvJson) { try { (Get-Content $SrvJson -Raw | ConvertFrom-Json).pid } catch { $null } } else { $null }
  if ($srv) { Stop-Process -Id $srv -Force -ErrorAction SilentlyContinue }
  foreach ($w in $old) { Stop-Process -Id $w.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 600
  if (-not (Wait-PortFree $Port 15)) { Log "refresh: port $Port is still in use" }
  $cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" watchdog' -f $PSCommandPath
  (New-Object -ComObject WScript.Shell).Run($cmd, 0, $false) | Out-Null
}

# ================================================================= UPDATE
# For a copy that came from a GitHub release: RELEASE.json beside this file says which repo, which
# version, and the SHA-256 of every file. (A source folder has none, nor does a copy filled by `deploy`.)
#   update        looks, downloads, checks, then swaps        -Get: not the swap (server\update.js)
#   rollback      back to the version before
#   update-now X  the swap itself. The files of the running version are kept in versions\<version>
#                 first; if the new one does not answer, they are put back.
# run\update.json says how the last swap went. "swapping" with nobody at it means it was cut off (a
# power cut): the next start puts the old version back. Only the program is swapped, never the data,
# and never private\.
$Versions  = Join-Path $Data 'versions'
$SwapFile  = Join-Path $Run 'update.json'

function Read-Release($dir) {
  $f = Join-Path $dir 'RELEASE.json'
  if (-not (Test-Path -LiteralPath $f) -or (Test-Path -LiteralPath (Join-Path $dir 'DEPLOYED.json'))) { return $null }
  try {
    $r = [IO.File]::ReadAllText($f) | ConvertFrom-Json
    if ($r.repo -notmatch '^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$' -or $r.version -notmatch '^\d{1,5}\.\d{1,5}\.\d{1,5}$') { return $null }
    $names = @($r.files.PSObject.Properties | ForEach-Object { $_.Name })
    # inside the program's folder, and nothing that is the user's
    foreach ($n in $names) {
      if ($n -notmatch '^[A-Za-z0-9_][A-Za-z0-9._-]*(/[A-Za-z0-9_][A-Za-z0-9._-]*)*$' -or
          $n -match '^(private|jobs|run|logs|bin|models|versions|backups)/|^(config|secrets|settings)\.json$') { return $null }
    }
    if ($names -notcontains 'yt-srt.ps1' -or $names -notcontains 'yt-srt-server.js') { return $null }
    $r | Add-Member -NotePropertyName names -NotePropertyValue $names -PassThru
  } catch { $null }
}
# Every file there, and as it was released?
function Test-Release($dir) {
  $r = Read-Release $dir
  if (-not $r) { return $false }
  foreach ($n in $r.names) {
    $f = Join-Path $dir $n
    if (-not (Test-Path -LiteralPath $f) -or (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash -ne $r.files.$n) { return $false }
  }
  $true
}
# One file at a time, each the whole old one or the whole new one. Same content: left alone.
function Copy-Release($from, $to, $names) {
  foreach ($n in @($names) + 'RELEASE.json') {
    $src = Join-Path $from $n; $dst = Join-Path $to $n
    if (-not (Test-Path -LiteralPath $src)) { continue }
    if ((Test-Path -LiteralPath $dst) -and (Get-FileHash -LiteralPath $src).Hash -eq (Get-FileHash -LiteralPath $dst).Hash) { continue }
    [IO.Directory]::CreateDirectory((Split-Path -Parent $dst)) | Out-Null
    for ($try = 1; ; $try++) {
      try {
        [IO.File]::Copy($src, "$dst.new", $true)
        if (Test-Path -LiteralPath $dst) { [IO.File]::Replace("$dst.new", $dst, [NullString]::Value) } else { [IO.File]::Move("$dst.new", $dst) }
        break
      } catch { if ($try -ge 8) { throw }; Start-Sleep -Milliseconds 400 }     # a virus scanner, or OneDrive
    }
  }
}
function Remove-Names($dir, $names) {
  foreach ($n in $names) { Remove-Item -LiteralPath (Join-Path $dir $n) -Force -ErrorAction SilentlyContinue }
}
function Write-Swap($state, $from, $to, $why) {
  $o = [ordered]@{ state = $state; from = $from; to = $to; why = "$why"; at = (Get-Date).ToUniversalTime().ToString('o') }
  $tmp = "$SwapFile.$PID.tmp"
  [IO.File]::WriteAllText($tmp, ($o | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
  if (Test-Path -LiteralPath $SwapFile) { [IO.File]::Replace($tmp, $SwapFile, [NullString]::Value) } else { [IO.File]::Move($tmp, $SwapFile) }
}
# Held during a swap. Global, because the keepalive task runs in another session. One lock per install.
function Enter-Swap {
  $id = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($Root.ToLowerInvariant()))).Replace('-', '').Substring(0, 16)
  foreach ($n in "Global\yt-srt-update-$id", "Local\yt-srt-update-$id") {
    try { $m = New-Object System.Threading.Mutex($false, $n) } catch { continue }
    $mine = try { $m.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $true }
    if ($mine) { return $m }
    $m.Dispose(); return $null
  }
  $null
}
function Exit-Swap($m) { try { $m.ReleaseMutex() } catch {}; $m.Dispose() }

# The version before this one, if it is still here.
function Get-Previous {
  $cur = Read-Release $Root
  if (-not $cur -or -not (Test-Path $Versions)) { return $null }
  Get-ChildItem $Versions -Directory | Sort-Object LastWriteTime -Descending |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' -and [version]$_.Name -lt [version]$cur.version -and
                   (Test-Path (Join-Path $_.FullName 'kept')) -and (Read-Release $_.FullName) } |
    Select-Object -First 1 | ForEach-Object { $_.Name }
}

# Looks for a newer release and gets it into versions\<version>, checked. -> its version, or nothing.
function Get-Update {
  $script:Step = 'update'
  $cur = Read-Release $Root
  if (-not $cur) { Bad 'this copy did not come from a GitHub release, so there is nothing to update it from'; $script:SetupFailed = $true; return }
  $rel = Get-Release $cur.repo
  if (-not $rel) { $script:SetupFailed = $true; return }
  $ver = "$($rel.tag_name)" -replace '^v', ''
  if ($ver -notmatch '^\d{1,5}\.\d{1,5}\.\d{1,5}$') { Bad "not a version: $($rel.tag_name)"; $script:SetupFailed = $true; return }
  if ([version]$ver -le [version]$cur.version) { Good "up to date ($($cur.version))"; return }
  $a = Pick-Asset $rel ('^Linecue-' + [regex]::Escape($ver) + '\.zip$')
  if (-not $a -or -not $a.sha256) { Bad "release $ver has no Linecue-$ver.zip with a published checksum"; $script:SetupFailed = $true; return }
  Info "$($cur.version) -> $ver  ($(Fmt-Size $a.size))"
  if ($DryRun) { return }
  $to = Join-Path $Versions $ver
  if (-not (Test-Release $to)) {
    $new = Join-Path $Versions ('new-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    try {
      if (-not (Install-Zip $a $new 'RELEASE.json')) { $script:SetupFailed = $true; return }
      $r = Read-Release $new
      if (-not $r -or $r.version -ne $ver -or $r.repo -ne $cur.repo -or -not (Test-Release $new)) {
        Bad "release $ver is not complete, or not what it says it is; nothing was changed"; $script:SetupFailed = $true; return
      }
      Remove-Item -LiteralPath $to -Recurse -Force -ErrorAction SilentlyContinue
      Move-Item -LiteralPath $new $to
    } finally { Remove-Item -LiteralPath $new -Recurse -Force -ErrorAction SilentlyContinue }
  }
  Tell @{ step = 'update'; state = 'done'; version = $ver }
  $ver
}

# This install's server and watchdog, and no other's.
function Stop-This {
  $ids = @(Get-Watchdogs | ForEach-Object { $_.ProcessId })                # first: it would start the server again
  $ids += @(Get-Servers | Where-Object { $_.CommandLine -like "*$Server*" } | ForEach-Object { $_.ProcessId })
  $id = if (Test-Path $SrvJson) { try { (Get-Content $SrvJson -Raw | ConvertFrom-Json).pid } catch { $null } } else { $null }
  if ($id -and (Get-Servers | Where-Object { $_.ProcessId -eq $id })) { $ids += $id }
  foreach ($i in $ids) { Stop-Process -Id $i -Force -ErrorAction SilentlyContinue }
  Remove-Item $SrvJson, $StopFlag, $DownFlag -Force -ErrorAction SilentlyContinue
  Wait-PortFree $Port 15 | Out-Null
}
# -> does that version answer? What it said when it fell over is kept in $script:Said: every new try
# of the watchdog empties the file, perhaps just when we give up.
function Start-This($version, [int]$seconds) {
  $script:Said = ''
  $cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" watchdog' -f $PSCommandPath
  (New-Object -ComObject WScript.Shell).Run($cmd, 0, $false) | Out-Null
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    $h = Get-Health
    if ($h -and $h.ok -and $h.version -eq $version) { return $true }
    $e = try { ((Get-Content $SrvErr -Tail 6 -Encoding UTF8 -ErrorAction Stop) -join ' ').Trim() } catch { '' }
    if ($e) { $script:Said = $e }
    Start-Sleep -Milliseconds 500
  }
  $false
}

# -> $true when version $to runs
function Swap-To([string]$to) {
  $cur = Read-Release $Root
  $dir = Join-Path $Versions $to
  $new = if ($to -match '^\d+\.\d+\.\d+$') { Read-Release $dir } else { $null }
  if (-not $cur -or -not $new -or $new.version -ne $to -or $to -eq $cur.version) { Bad "version $to is not here"; return $false }
  $lock = Enter-Swap
  if (-not $lock) { Bad 'an update is already running'; return $false }
  $from = $cur.version
  $kept = Join-Path $Versions $from
  $added = @($new.names | Where-Object { $cur.names -notcontains $_ })
  $gone  = @($cur.names | Where-Object { $new.names -notcontains $_ })
  try {
    # the files as they are now, with any change of your own
    $tmp = Join-Path $Versions ('new-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    try {
      Copy-Release $Root $tmp $cur.names
      Set-Content -LiteralPath (Join-Path $tmp 'kept') -Value $from -Encoding ascii
      Remove-Item -LiteralPath $kept -Recurse -Force -ErrorAction SilentlyContinue
      Move-Item -LiteralPath $tmp $kept
    } catch {
      Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
      Write-Swap 'failed' $from $to "could not keep the old version: $($_.Exception.Message)"
      Bad "could not keep the old version, so nothing was changed: $($_.Exception.Message)"
      return $false
    }
    Log "update: $from -> $to"
    Info "changing $from to $to"
    Write-Swap 'swapping' $from $to ''
    $why = ''
    try {
      Stop-This
      Copy-Release $dir $Root $new.names
      Remove-Names $Root $gone
      if (-not (Start-This $to 60)) {
        $why = 'it did not answer'
        if ($script:Said) { $why += ': ' + $script:Said }
      }
    } catch { $why = $_.Exception.Message }
    if ($why) {
      if ($why.Length -gt 600) { $why = $why.Substring(0, 600) }
      Log "update: $to failed, going back to $from - $why"
      Bad "$to did not work, going back to $from"
      Stop-This
      Copy-Release $kept $Root $cur.names
      Remove-Names $Root $added
      Write-Swap 'failed' $from $to $why
      if (-not (Start-This $from 60)) { Log "update: $from does not answer either"; Bad 'the old version does not answer either - see: yt-srt.bat logs' }
      Info $why
      return $false
    }
    Write-Swap 'done' $from $to ''
    Log "update: now $to"
    # only the version before this one is kept
    Get-ChildItem $Versions -Directory | Where-Object { $_.Name -ne $from } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    Update-Launcher $kept
    Good "now version $to"
    return $true
  } finally { Exit-Swap $lock }
}
# The Start menu program is built from launcher\yt-srt.cs: built again when that changed, and only
# where the icon opens this install.
function Update-Launcher($before) {
  try {
    $a = Join-Path $before 'launcher\yt-srt.cs'; $b = Join-Path $Root 'launcher\yt-srt.cs'
    if ((Get-FileHash -LiteralPath $a).Hash -eq (Get-FileHash -LiteralPath $b).Hash) { return }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($f in $IconNames) {
      $l = Join-Path ([Environment]::GetFolderPath('Programs')) $f
      if ((Test-Path $l) -and $shell.CreateShortcut($l).Arguments.Contains('--app "{0}"' -f $Root.TrimEnd('\'))) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath app | Out-Null; return
      }
    }
  } catch { Log "update: the Start menu program was not renewed - $($_.Exception.Message)" }
}

# A swap that was cut off: the old version back. -> $true when it did, so that the caller starts over
# with the files that are here now.
function Repair-Swap {
  if (-not (Test-Path -LiteralPath $SwapFile)) { return $false }
  $s = try { [IO.File]::ReadAllText($SwapFile) | ConvertFrom-Json } catch { $null }
  if (-not $s -or $s.state -ne 'swapping') { return $false }
  $lock = Enter-Swap
  if (-not $lock) { return $false }                       # it is still going on
  try {
    $kept = Join-Path $Versions "$($s.from)"
    $old = if ("$($s.from)" -match '^\d+\.\d+\.\d+$') { Read-Release $kept } else { $null }
    if (-not $old) { Log "update: was cut off, and version $($s.from) is not here to go back to"; Write-Swap 'failed' $s.from $s.to 'it was cut off'; return $false }
    Log "update: was cut off, going back to $($s.from)"
    # what the new version brought: its list is in versions\, and here too if it got that far
    $brought = foreach ($d in (Join-Path $Versions "$($s.to)"), $Root) { $r = Read-Release $d; if ($r) { $r.names } }
    Copy-Release $kept $Root $old.names
    Remove-Names $Root @($brought | Where-Object { $old.names -notcontains $_ })
    Write-Swap 'failed' $s.from $s.to 'it was cut off'
    return $true
  } finally { Exit-Swap $lock }
}
# Is a swap going on right now? Then the keepalive task stays out of it.
function Test-Swapping {
  $s = try { [IO.File]::ReadAllText($SwapFile) | ConvertFrom-Json } catch { $null }
  if (-not $s -or $s.state -ne 'swapping') { return $false }
  $lock = Enter-Swap
  if ($lock) { Exit-Swap $lock; return $false }
  $true
}

function Test-Idle {
  $h = Get-Health
  if (-not $h -or $Force -or ($h.jobs.running + $h.jobs.queued) -eq 0) { return $true }
  Bad 'a video is being transcribed; try again when it is done (or add -Force to interrupt it)'
  $false
}
function Do-Update {
  Write-Host ''
  $ver = Get-Update
  if ($script:SetupFailed) { exit 1 }
  if (-not $ver -or $Get) { return }
  if (-not (Test-Idle) -or -not (Swap-To $ver)) { exit 1 }
  Write-Host ''
}
function Do-Rollback {
  Write-Host ''
  $ver = Get-Previous
  if (-not $ver) { Bad 'there is no earlier version to go back to'; exit 1 }
  if (-not (Test-Idle) -or -not (Swap-To $ver)) { exit 1 }
  Write-Host ''
}
# From the server: -Detach, as in Do-Refresh, because the swap stops the server.
function Do-UpdateNow([string]$to) {
  if ($to -notmatch '^\d+\.\d+\.\d+$') { Bad 'which version?'; exit 1 }
  if ($Detach) {
    $cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" update-now {1}' -f $PSCommandPath, $to
    (New-Object -ComObject WScript.Shell).Run($cmd, 0, $false) | Out-Null
    return
  }
  Start-Sleep -Seconds 1                                  # let the page get its answer
  if (-not (Swap-To $to)) { exit 1 }
}

# ============================================================== AUTOSTART
function Get-KeepaliveTask { Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }

function Do-Autostart([string]$mode) {
  $lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'yt-srt.lnk'
  Write-Host ''

  if ($mode -eq 'off') {
    if (Get-KeepaliveTask) {
      Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
      Good 'keepalive task removed'
    } else { Info 'no keepalive task was registered' }
    if (Test-Path $lnk) { Remove-Item $lnk -Force; Info 'also removed the old Startup shortcut' }
    Write-Host ''
    return
  }

  # A scheduled task beats a Startup shortcut: it fires at logon AND on a repeating
  # interval, so it recovers from a reboot *and* from the watchdog itself dying.
  $arg = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" keepalive' -f $PSCommandPath
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg -WorkingDirectory $Root

  $triggers = @()
  $triggers += New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2)
  try {
    $repeat.Repetition.Interval = 'PT5M'
    $repeat.Repetition.Duration = ''          # empty = indefinitely
    $triggers += $repeat
  } catch { Warn 'could not add the 5-minute repeat; logon trigger only' }

  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
                -StartWhenAvailable -MultipleInstances IgnoreNew `
                -ExecutionTimeLimit ([TimeSpan]::Zero)

  # S4U runs the task without a visible window and without storing a password.
  $ok = $false
  try {
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers `
      -Settings $settings -Principal $principal -Force `
      -Description 'Keeps the Linecue transcription server running' | Out-Null
    $ok = $true
  } catch {
    try {
      Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers `
        -Settings $settings -Force `
        -Description 'Keeps the Linecue transcription server running' | Out-Null
      $ok = $true
      Warn 'registered in interactive mode - you may see a brief window every 5 minutes'
    } catch { Bad "could not register the task: $($_.Exception.Message)" }
  }

  if ($ok) {
    Good "keepalive task registered: '$TaskName'"
    Info  'runs at logon and every 5 minutes; starts Linecue if it is not answering'
    Info  'a deliberate `yt-srt.bat stop` stays stopped - keepalive respects it'
    Info  'remove with:  yt-srt.bat autostart off'
    if (Test-Path $lnk) { Remove-Item $lnk -Force; Info 'removed the old Startup shortcut (superseded)' }
  }
  Write-Host ''
}

# =============================================================== WATCHDOG
function Do-Watchdog {
  # A kernel mutex is the only single-instance check that can't be defeated by a
  # renamed script, a stale pid file, or a copy running from another folder.
  # Global\ so it also excludes a copy started by the scheduled task, which may run
  # in a different session; fall back to Local\ where Global isn't permitted.
  $created = $false
  $mutex = $null
  foreach ($n in @('Global\yt-srt-watchdog', 'Local\yt-srt-watchdog')) {
    try { $mutex = New-Object System.Threading.Mutex($true, $n, [ref]$created); break } catch {}
  }
  if (-not $mutex) { Log 'could not take a lock - exiting'; return }
  if (-not $created) { Log 'another watchdog already holds the lock - exiting'; return }

  # If something is already serving on the port, don't fight it for control.
  if ((Probe-Health) -eq 'ok') {
    Log 'a healthy server is already running - exiting rather than competing'
    $mutex.ReleaseMutex(); $mutex.Dispose()
    return
  }

  # Clear out any other watchdog of this folder
  # before we start anything, or we'll fight it for the port.
  $rivals = @(Get-Watchdogs)
  foreach ($r in $rivals) {
    Log "stopping rival supervisor pid $($r.ProcessId)"
    try { Stop-Process -Id $r.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
  }
  if ($rivals.Count) { Start-Sleep -Seconds 1 }

  Set-Content -Path $WdPid -Value $PID -Encoding ascii
  try {
  Remove-Item $StopFlag -Force -ErrorAction SilentlyContinue
  $MyVersion = (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash
  Log '=========== watchdog start ==========='

  # Starting the server empties its two output files, so the last run's go to .1 first:
  # they may say why it stopped. (The server's own log, yt-srt.log, keeps everything.)
  function Keep-Last($p) {
    if ((Test-Path $p) -and ((Get-Item $p).Length -gt 0)) {
      Move-Item $p "$($p).1" -Force -ErrorAction SilentlyContinue
    }
  }
  function Rotate($p) {
    if ((Test-Path $p) -and ((Get-Item $p).Length -gt 2MB)) {
      # "$p.1" is a parse error in Windows PowerShell 5.1 - it reads $p. as a
      # property access. Braces make the variable boundary explicit.
      Move-Item $p "$($p).1" -Force -ErrorAction SilentlyContinue
    }
  }

  $backoff = 5
  while (-not (Test-Path $StopFlag)) {
    Rotate $WdLog; Keep-Last $SrvOut; Keep-Last $SrvErr
    Remove-Item $SrvJson -Force -ErrorAction SilentlyContinue

    Log 'starting server'
    $env:YTSRT_WATCHDOG = $MyVersion  # so the server can tell when this script has been updated
    $env:YTSRT_SUPERVISED = '1'     # the server offers "restart" only when something brings it back
    try {
      $p = Start-Process -FilePath $Bun -ArgumentList ('run "{0}"' -f $Server) `
             -WorkingDirectory $Root -WindowStyle Hidden -PassThru `
             -RedirectStandardOutput $SrvOut -RedirectStandardError $SrvErr
      $null = $p.Handle             # without this, Windows PowerShell never gets to see the exit code
    } catch {
      Log "launch failed: $($_.Exception.Message)"; Start-Sleep -Seconds $backoff; continue
    }

    Set-Content -Path (Join-Path $Run 'server.pid') -Value $p.Id -Encoding ascii
    $startedAt = Get-Date; $sick = 0; $announced = $false

    while (-not $p.HasExited) {
      if (Test-Path $StopFlag) {
        Log 'stop requested'
        try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}
        break
      }
      if ($p.WaitForExit(20000)) { break }      # notices an exit at once

      if (-not $announced) {
        $u = Get-Url
        if ($u) { Log "listening on $u (pid $($p.Id))"; $announced = $true }
      }
      if (((Get-Date) - $startedAt).TotalSeconds -lt 45) { continue }

      # NB: a bare `break` inside a switch exits the switch, not this while loop.
      $probe = Probe-Health
      if ($probe -eq 'ok') {
        if ($sick -gt 0) { Log 'health recovered'; $sick = 0 }
      } elseif ($probe -eq 'bad') {
        $sick++
        Log "health check failed ($sick/3)"
        if ($sick -ge 3) {
          Log 'unresponsive - restarting'
          try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}
          break
        }
      }
      # 'unknown' -> address not published yet, not a failure
    }

    if (Test-Path $StopFlag) { break }

    $ran  = ((Get-Date) - $startedAt).TotalSeconds
    $code = try { $p.ExitCode } catch { $null }

    # Exit code 0 is the server asking to be restarted (a code change, or the
    # restart button). Deliberate, so no backoff - come straight back.
    if ($code -eq 0) {
      Log 'server requested a restart - bringing it back now'
      $backoff = 5
      Start-Sleep -Milliseconds 400
      continue
    }

    Log ("server exited (code $code) after {0:N0}s" -f $ran)
    if ($ran -gt 120) { $backoff = 5 }
    else { $backoff = [Math]::Min($backoff * 2, 120); Log "crash loop - waiting ${backoff}s" }
    Start-Sleep -Seconds $backoff
  }

  Log 'watchdog stopped'
  Remove-Item $WdPid, $StopFlag -Force -ErrorAction SilentlyContinue
  }
  finally {
    try { $mutex.ReleaseMutex() } catch {}
    try { $mutex.Dispose() } catch {}
  }
}

# =================================================================== help
function Do-Help {
  Write-Host @'

  Linecue

    yt-srt.bat setup           one-time: download what it needs (-DryRun to preview)
    yt-srt.bat start           start hidden, supervised
    yt-srt.bat stop            stop everything
    yt-srt.bat restart         stop, start, wait until it answers
    yt-srt.bat status          running? address? recent log
    yt-srt.bat logs            tail all three logs
    yt-srt.bat run             foreground, no watchdog (debugging)
    yt-srt.bat app             put Linecue in the Start menu ("app off" to undo)
    yt-srt.bat autostart       keep it running always ("autostart off" to undo)
    yt-srt.bat update          get the newest release (-DryRun to only look)
    yt-srt.bat rollback        back to the version before

  Or double-click restart.bat after changing the code.

  Two layers keep it up:
    watchdog   restarts the server if it dies or stops answering
    keepalive  a scheduled task that restarts the watchdog, at logon and
               every 5 minutes - survives reboots and logouts

'@
}

# An update that was cut off leaves a mixture: put it right, then do what was asked with those files.
if ($Command -in 'start', 'restart', 'run', 'open', 'keepalive', 'watchdog', 'update', 'rollback' -and (Repair-Swap)) {
  $more = @(if ($Arg) { $Arg }) + @(foreach ($k in 'Progress', 'DryRun', 'Force', 'Get') { if ($PSBoundParameters[$k]) { "-$k" } })
  if ($Command -eq 'watchdog') {           # on its own: a watchdog stops the others, this one too
    (New-Object -ComObject WScript.Shell).Run(('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" watchdog' -f $PSCommandPath), 0, $false) | Out-Null
    exit
  }
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath $Command @more
  exit $LASTEXITCODE
}

switch ($Command) {
  'setup'     { Do-Setup }
  'start'     { Do-Start }
  'stop'      { Do-Stop }
  'restart'   { Do-Restart }
  'status'    { Do-Status }
  'logs'      { Do-Logs }
  'run'       { Do-Run }
  'autostart' { Do-Autostart $Arg }
  'keepalive' { Do-Keepalive }
  'watchdog'  { Do-Watchdog }
  'refresh'     { Do-Refresh }
  'refresh-now' { Do-RefreshNow }
  'app'       { Do-App $Arg }
  'open'      { Do-Open }
  'update'      { Do-Update }
  'update-now'  { Do-UpdateNow $Arg }
  'rollback'    { Do-Rollback }
  'help'      { Do-Help }
}
