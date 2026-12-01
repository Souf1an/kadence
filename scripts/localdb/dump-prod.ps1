# Dumps the PUBLIC schema of the PRODUCTION database to a file. READ ONLY (pg_dump reads one snapshot and
# writes nothing to the server). Run it yourself, in a PowerShell window you close afterwards:
#   powershell -ExecutionPolicy Bypass -File scripts\localdb\dump-prod.ps1
#
# Which URL to paste: the production SESSION-mode pooler URL, i.e. the value production's DIRECT_URL has
# (.env.example: "SESSION pooler (port 5432)"; DEPLOY.md section 3):
#   postgresql://postgres.<project-ref>:<password>@aws-<n>-<region>.pooler.supabase.com:5432/postgres
# NOT the transaction pooler (port 6543; pg_dump needs session mode) and NOT the direct host
# db.<ref>.supabase.co (can be IPv6-only). The password may stay percent-encoded as Supabase's string has it.
#
# What it does: prompts for the URL (hidden), refuses anything but a session-pooler URL and refuses the DEV
# project (its ref is read from the repo's .env), prints the MASKED ref and asks you to type "yes", then runs
# PostgreSQL 17's pg_dump (full path, never PATH: a PostgreSQL 18 is installed too) in custom format
# (-Fc), --schema=public only, with owners and privileges KEPT (a faithful archive, so it is also the C4
# backup; the restore script decides what to do with them locally). Writes, in kadence-handoff:
#   prod-public-<yyyyMMdd-HHmm>.dump       the archive
#   prod-public-<yyyyMMdd-HHmm>.toc.txt    pg_restore --list of it
# and prints the size. It prints no secret: the URL is never echoed, tool messages are scrubbed of IPs,
# host names and the user name before they are shown.
# The archive CONTAINS PASSWORD HASHES and live SESSION TOKENS (tables account and session) and e-mail
# addresses: never commit it, never copy it elsewhere, delete old ones (DEPLOY.md section R2).
$ErrorActionPreference = "Stop"
$Bin = "C:\Program Files\PostgreSQL\17\bin"
$PgDump = Join-Path $Bin "pg_dump.exe"
$PgRestore = Join-Path $Bin "pg_restore.exe"
$Psql = Join-Path $Bin "psql.exe"
$OutDir = "C:\Users\soufi\Desktop\kadence-handoff"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
foreach ($exe in $PgDump, $PgRestore, $Psql) { if (-not (Test-Path $exe)) { throw "PostgreSQL 17 tool not found: $exe" } }

function Invoke-Native {
  param([string]$Exe, [string[]]$ToolArguments, [string]$StdoutFile, [string]$StderrFile)
  $p = Start-Process -FilePath $Exe -ArgumentList $ToolArguments -NoNewWindow -Wait -PassThru -RedirectStandardOutput $StdoutFile -RedirectStandardError $StderrFile
  return $p.ExitCode
}
function Write-Scrubbed {
  param([string]$Path, [int]$Last = 12)
  if (-not (Test-Path $Path)) { return }
  Get-Content $Path | Select-Object -Last $Last | ForEach-Object {
    $l = $_ -replace '\b\d{1,3}(\.\d{1,3}){3}\b', '<ip>'
    $l = $l -replace '(?i)\b[0-9a-f]{0,4}(:[0-9a-f]{0,4}){3,7}\b', '<ip>'
    $l = $l -replace 'postgres\.[A-Za-z0-9]+', 'postgres.<ref>'
    $l = $l -replace '(?i)[a-z0-9.-]+\.supabase\.(com|co)', '<host>'
    "  $l"
  }
}
function Get-ProjectRefFromUrl {
  param([string]$Text)
  try {
    $x = [uri]$Text
    $user = [uri]::UnescapeDataString($x.UserInfo.Split(":", 2)[0])
    if ($user.StartsWith("postgres.")) { return $user.Substring(9) }
  } catch { }
  return $null
}

# The dev project's ref(s), read from the repo's .env (never printed), to refuse a pasted DEV url.
$devRefs = @()
$devEnv = Join-Path $Root ".env"
if (Test-Path $devEnv) {
  foreach ($line in (Get-Content $devEnv)) {
    if ($line -match '^\s*(DATABASE_URL|DIRECT_URL)\s*=\s*"?([^"\s]+)') {
      $r = Get-ProjectRefFromUrl $Matches[2]
      if ($r) { $devRefs += $r }
    }
  }
}

$secure = Read-Host "Production DIRECT_URL (SESSION pooler, port 5432), hidden" -AsSecureString
$raw = ([System.Net.NetworkCredential]::new("", $secure).Password).Trim()
$stdout = Join-Path $env:TEMP ("dump-prod-" + [guid]::NewGuid().ToString("N") + ".out")
$stderr = Join-Path $env:TEMP ("dump-prod-" + [guid]::NewGuid().ToString("N") + ".err")
$out = $null
$ok = $false
try {
  try { $u = [uri]$raw } catch { throw "that is not a URL" }
  if ($u.Scheme -ne "postgresql" -and $u.Scheme -ne "postgres") { throw "the URL must start with postgresql://" }
  if ($u.Host -match '^db\.[a-z0-9]+\.supabase\.co$') { throw "that is the DIRECT host (can be IPv6-only). Paste the SESSION pooler URL (aws-<n>-<region>.pooler.supabase.com, port 5432)" }
  if ($u.Port -eq 6543) { throw "port 6543 is the TRANSACTION pooler; pg_dump needs the SESSION pooler (port 5432)" }
  if ($u.Port -ne 5432) { throw "the URL must name port 5432 explicitly (session pooler)" }
  if (-not $u.Host.EndsWith(".pooler.supabase.com")) { throw "the host must be a Supabase pooler (*.pooler.supabase.com)" }
  $parts = $u.UserInfo.Split(":", 2)
  if ($parts.Count -ne 2 -or $parts[1] -eq "") { throw "the URL has no password" }
  $ref = Get-ProjectRefFromUrl $raw
  if (-not $ref) { throw "the user name must look like postgres.<project-ref> (session pooler)" }
  if ($devRefs -contains $ref) { throw "this is the DEV project (its ref equals the one in .env). Paste PRODUCTION's URL" }
  $db = $u.AbsolutePath.TrimStart("/"); if ($db -eq "") { $db = "postgres" }
  $region = $u.Host.Split(".")[0]

  Write-Host ("Target: project " + $ref.Substring(0, [Math]::Min(4, $ref.Length)) + "... (" + $ref.Length + " chars), pooler " + $region + ", database " + $db)
  Write-Host "Mode: READ ONLY dump of schema public (owners and privileges kept)."
  if ((Read-Host 'Is this PRODUCTION? Type "yes" to dump') -ne "yes") { Write-Host "Cancelled, nothing was done."; return }

  $env:PGHOST = $u.Host; $env:PGPORT = "5432"; $env:PGUSER = [uri]::UnescapeDataString($parts[0])
  $env:PGPASSWORD = [uri]::UnescapeDataString($parts[1]); $env:PGDATABASE = $db
  $env:PGSSLMODE = "require"; $env:PGCONNECT_TIMEOUT = "20"

  $rc = Invoke-Native $Psql @("-X", "-w", "-At", "-c", '"SELECT version()"') $stdout $stderr
  if ($rc -ne 0) { Write-Host "Could not connect (exit $rc):"; Write-Scrubbed $stderr; exit 1 }
  $version = (Get-Content $stdout | Select-Object -First 1)
  Write-Host ("server: " + $version)
  if ($version -notmatch '^PostgreSQL (\d+)') { throw "unexpected server answer" }
  if ([int]$Matches[1] -gt 17) { throw "the server is newer than the pg_dump 17 used here" }

  if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force $OutDir | Out-Null }
  $stamp = Get-Date -Format "yyyyMMdd-HHmm"
  $out = Join-Path $OutDir "prod-public-$stamp.dump"
  $toc = Join-Path $OutDir "prod-public-$stamp.toc.txt"
  if (Test-Path $out) { throw "$out already exists; wait a minute or move it" }

  $sw = [Diagnostics.Stopwatch]::StartNew()
  $rc = Invoke-Native $PgDump @("-Fc", "--schema=public", "-w", "-f", ('"' + $out + '"')) $stdout $stderr
  $sw.Stop()
  if ($rc -ne 0) {
    Write-Host "pg_dump failed (exit $rc):"; Write-Scrubbed $stderr
    if (Test-Path $out) { Remove-Item $out -Force }
    exit 1
  }
  $rc = Invoke-Native $PgRestore @("--list", ('"' + $out + '"')) $toc $stderr
  if ($rc -ne 0) { Write-Host "pg_restore --list failed (exit $rc):"; Write-Scrubbed $stderr; exit 1 }

  $size = (Get-Item $out).Length
  $dataEntries = @(Select-String -Path $toc -SimpleMatch "TABLE DATA public ").Count
  $hasMig = [bool](Select-String -Path $toc -SimpleMatch "TABLE DATA public _prisma_migrations" -Quiet)
  if ($size -le 0 -or $dataEntries -eq 0 -or -not $hasMig) { throw "the archive looks incomplete (size $size, table-data entries $dataEntries, _prisma_migrations present: $hasMig)" }
  Write-Host ("dump OK in {0:N1} s: {1:N2} MB, {2} table-data entries, _prisma_migrations included" -f $sw.Elapsed.TotalSeconds, ($size / 1MB), $dataEntries)
  Write-Host "  file: $out"
  Write-Host "  list: $toc"
  Write-Host "It holds password hashes and live session tokens: never commit it; delete old ones."
  $ok = $true
} catch {
  Write-Host ("STOP: " + $_.Exception.Message)
  if ($out -and (Test-Path $out) -and -not $ok) { Remove-Item $out -Force -ErrorAction SilentlyContinue }
  exit 1
} finally {
  Remove-Item Env:PGHOST, Env:PGPORT, Env:PGUSER, Env:PGPASSWORD, Env:PGDATABASE, Env:PGSSLMODE, Env:PGCONNECT_TIMEOUT -ErrorAction SilentlyContinue
  Remove-Item $stdout, $stderr -Force -ErrorAction SilentlyContinue
  $raw = $null; $secure = $null; $u = $null; $parts = $null
}
